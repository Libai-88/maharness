/**
 * 全供应商适配（六模块联动中的模型请求/工具层）：离线协议测试，无需真实模型。
 * 覆盖画像推断与覆盖、工具名稳定映射/反向还原、schema 清洗、历史消息同步、客户端字段降级。
 */
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { after, test } from 'node:test';
import type { AddressInfo } from 'node:net';
import { resolveCompatProfile, validateCompatProfile } from '../../../contracts/compat-profile';
import type { ChatOptions, LLMChunk, LLMMessage, ToolDef } from '../../../kernel/plugin-api';
import { openAIRequestBody } from '../openai-body';
import { createProvider } from '../provider';
import { postWithCacheRetry } from '../cache/provider-request';
import { clearDisabledHints } from '../cache/request-hints';
import {
  adaptMessagesForCompat,
  adaptToolsForCompat,
  pickRejectedBodyField,
  restoreToolCallNames,
  sanitizeToolSchema,
} from '../tool-schema-compat';

after(() => clearDisabledHints());

function fakeTool(overrides: Partial<ToolDef> = {}): ToolDef {
  return {
    version: '2.0.0',
    permissions: [],
    name: 'demo_tool',
    description: 'demo',
    parameters: { type: 'object', properties: {} },
    sideEffect: 'none',
    outputSchema: {},
    handler: async () => ({ ok: true }),
    ...overrides,
  } as ToolDef;
}

test('兼容画像：协议默认值保守收敛，模型级覆盖优先且拒绝非法字段', () => {
  const openaiReason = resolveCompatProfile('openai', 'openai', 'o3-mini');
  assert.equal(openaiReason.maxTokensField, 'max_completion_tokens');
  assert.equal(openaiReason.supportsReasoningEffort, true);
  assert.equal(openaiReason.schemaMode, 'full');

  const gateway = resolveCompatProfile('openai', 'my-gateway', 'custom-model');
  assert.equal(gateway.maxTokensField, 'max_tokens');
  assert.equal(gateway.supportsStreamUsage, false);
  assert.equal(gateway.supportsReasoningEffort, true);
  assert.equal(gateway.responseFormat, 'json_object');
  assert.equal(gateway.schemaMode, 'portable');

  const gemini = resolveCompatProfile('gemini', 'google', 'gemini-2.5-flash');
  assert.equal(gemini.schemaMode, 'minimal');
  assert.equal(gemini.toolNameMaxLength, 64);

  const overridden = resolveCompatProfile('openai', 'my-gateway', 'custom-model', {
    supportsStreamUsage: true,
    maxTokensField: 'max_completion_tokens',
    responseFormat: 'json_schema',
  });
  assert.equal(overridden.source, 'override');
  assert.equal(overridden.supportsStreamUsage, true);
  assert.equal(overridden.maxTokensField, 'max_completion_tokens');
  assert.equal(overridden.responseFormat, 'json_schema');

  assert.equal(validateCompatProfile(null).ok, true);
  assert.deepEqual(validateCompatProfile({}), { ok: true, value: null });
  assert.equal(validateCompatProfile({ schemaMode: 'weird' }).ok, false);
  assert.equal(validateCompatProfile({ supportsStreamUsage: 'yes' }).ok, false);
  assert.equal(validateCompatProfile({ toolNameMaxLength: 5 }).ok, false);
  assert.equal(validateCompatProfile({ unknownField: true }).ok, false);
});

test('工具适配：非法/超长名稳定截断、重名去冲突、schema 按画像清洗、历史工具名同步', () => {
  const gateway = resolveCompatProfile('openai', 'my-gateway', 'custom-model');
  const longName = `mcp.${'very_long_server_name_'.repeat(3)}.read file`;
  const tools = [
    fakeTool({
      name: longName,
      description: '长描述'.repeat(400),
      parameters: {
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', description: '文件路径', pattern: '/.*/' },
          maybe: { type: ['string', 'null'] },
          tags: { type: 'array', items: [{ type: 'string' }] },
          choice: { anyOf: [{ type: 'number' }, { type: 'null' }] },
        },
        required: ['path', 'ghost'],
      },
    }),
    fakeTool({ name: 'mcp.a.b' }),
    fakeTool({ name: 'mcp_a_b' }),
  ];
  const adapted = adaptToolsForCompat(tools, gateway);
  const mappedLong = adapted.originalToExposed.get(longName)!;
  assert.match(mappedLong, /^[A-Za-z_][A-Za-z0-9_-]*$/);
  assert.ok(mappedLong.length <= 64);
  assert.ok(adapted.exposedToOriginal.get(mappedLong) === longName);
  assert.notEqual(adapted.originalToExposed.get('mcp.a.b'), adapted.originalToExposed.get('mcp_a_b'));
  assert.equal(new Set(adapted.tools.map((tool) => tool.name)).size, tools.length);

  const schema = adapted.tools[0].parameters as Record<string, any>;
  assert.equal(schema.$schema, undefined);
  assert.equal(schema.additionalProperties, undefined);
  assert.equal(schema.properties.maybe.type, 'string');
  assert.equal(schema.properties.maybe.nullable, true);
  assert.equal(schema.properties.tags.items.type, 'string');
  assert.equal(schema.properties.choice.type, 'number');
  assert.equal(schema.properties.path.pattern, '/.*/');
  assert.deepEqual(schema.required, ['path']);
  assert.ok(adapted.tools[0].description.length <= 1024);

  const geminiSchema = sanitizeToolSchema(tools[0].parameters, 'minimal');
  assert.equal((geminiSchema.properties as Record<string, any>).path.pattern, undefined);

  const messages: LLMMessage[] = [
    { role: 'user', content: '读文件' },
    {
      role: 'assistant',
      content: '',
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: longName, arguments: '{}' } }],
    },
    { role: 'tool', tool_call_id: 'call_1', content: 'ok' },
  ];
  const synced = adaptMessagesForCompat(messages, adapted.originalToExposed);
  assert.equal(synced[1].tool_calls?.[0]?.function.name, mappedLong);
  assert.equal((messages[1].tool_calls?.[0]?.function.name ?? '').includes('.'), true, '原消息不被就地修改');
});

test('流式名称还原 + 被拒可选字段降级与记忆', async () => {
  const compat = resolveCompatProfile('openai', 'my-gateway', 'custom-model');
  const tool = fakeTool({ name: 'mcp.fs.read file' });
  const adapted = adaptToolsForCompat([tool], compat);
  const exposed = adapted.originalToExposed.get(tool.name)!;
  const restored: LLMChunk[] = [];
  for await (const chunk of restoreToolCallNames(
    (async function* () {
      yield { type: 'tool_call', toolCall: { id: 'c1', type: 'function', function: { name: exposed, arguments: '{}' } } } as LLMChunk;
      yield { type: 'delta', text: 'hi' } as LLMChunk;
    })(),
    adapted.exposedToOriginal,
  )) {
    restored.push(chunk);
  }
  assert.equal((restored[0] as Extract<LLMChunk, { type: 'tool_call' }>).toolCall.function.name, tool.name);

  const bodies: Record<string, unknown>[] = [];
  let failFirst = true;
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>;
      bodies.push(body);
      if (failFirst) {
        failFirst = false;
        res.writeHead(422, { 'Content-Type': 'application/json' });
        res.end('{"error":"unknown field tool_choice"}');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    const dropped: string[] = [];
    const opts: ChatOptions = { model: 'custom-model' };
    const res = await postWithCacheRetry(opts, {
      url: `http://127.0.0.1:${port}/v1/chat/completions`,
      headers: { 'Content-Type': 'application/json' },
      signal: new AbortController().signal,
      providerId: 'gateway',
      model: 'custom-model',
      buildBody: () => ({ model: 'custom-model', tool_choice: 'none', temperature: 0.2 }),
      degrade: () => null,
      repairBody: (body, text) => pickRejectedBodyField(body as Record<string, unknown>, text),
      onFieldDropped: (field) => dropped.push(field),
    });
    assert.equal(res.ok, true);
    assert.deepEqual(dropped, ['tool_choice']);
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0].tool_choice, 'none');
    assert.equal(Object.hasOwn(bodies[1], 'tool_choice'), false);
    assert.equal(bodies[1].temperature, 0.2);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('OpenAI 请求体按画像下发字段：网关收敛、覆盖放开、官方保留原口径', () => {
  const gateway = resolveCompatProfile('openai', 'my-gateway', 'custom-model');
  const body = openAIRequestBody(
    [{ role: 'user', content: 'hi' }],
    {
      model: 'custom-model',
      maxTokens: 256,
      tools: [fakeTool()],
      toolChoice: 'none',
      responseFormat: { type: 'json_schema', name: 'demo', schema: {} },
    },
    { modelId: 'custom-model', reasoning: false, tools: true } as never,
    gateway,
  );
  assert.equal(body.max_tokens, 256);
  assert.equal(body.stream_options, undefined);
  assert.equal(body.reasoning_effort, undefined);
  assert.deepEqual(body.response_format, { type: 'json_object' });

  const permissive = resolveCompatProfile('openai', 'my-gateway', 'custom-model', {
    supportsStreamUsage: true,
    supportsTemperature: false,
    supportsToolChoice: false,
    responseFormat: 'none',
    maxTokensField: 'max_completion_tokens',
  });
  const custom = openAIRequestBody(
    [{ role: 'user', content: 'hi' }],
    {
      model: 'custom-model',
      maxTokens: 99,
      temperature: 0.9,
      tools: [fakeTool()],
      toolChoice: 'none',
      responseFormat: { type: 'json_object' },
    },
    { modelId: 'custom-model', reasoning: false, tools: true } as never,
    permissive,
  );
  assert.deepEqual(custom.stream_options, { include_usage: true });
  assert.equal(custom.max_completion_tokens, 99);
  assert.equal(custom.temperature, undefined);
  assert.equal(custom.tool_choice, undefined);
  assert.equal(custom.response_format, undefined);
});

test('未知 OpenAI 兼容网关走完真实 provider 链路：字段收敛、工具名映射、流式还原原名', async () => {
  const seen: Record<string, unknown>[] = [];
  const originalName = 'mcp.fs.read file';
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>;
      seen.push(body);
      const sentName = ((body.tools as Array<{ function: { name: string } }>) ?? [])[0]?.function.name ?? '';
      const frame = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(
        frame({
          choices: [
            {
              delta: { tool_calls: [{ index: 0, id: 'call_x', function: { name: sentName, arguments: '{"path":"a.txt"}' } }] },
              finish_reason: 'tool_calls',
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 4 },
        }),
      );
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  clearDisabledHints();
  try {
    const provider = createProvider({ id: 'my-gateway', baseUrl: base, apiKey: 'sk-x', model: 'custom-model', protocol: 'openai' });
    const messages: LLMMessage[] = [
      { role: 'user', content: '读文件' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'old', type: 'function', function: { name: originalName, arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'old', content: 'previous' },
    ];
    const tool = fakeTool({
      name: originalName,
      parameters: {
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        additionalProperties: false,
        properties: { path: { type: 'string' }, flag: { type: ['boolean', 'null'] } },
        required: ['path'],
      },
    });
    const chunks: LLMChunk[] = [];
    for await (const chunk of provider.chat(messages, {
      model: 'custom-model',
      maxTokens: 128,
      tools: [tool],
      responseFormat: {
        type: 'json_schema',
        name: 'demo',
        schema: { type: 'object', properties: { x: { type: 'string' } } },
        strict: true,
      },
    }))
      chunks.push(chunk);
    assert.equal(seen.length, 1);
    const body = seen[0];
    assert.equal(body.stream_options, undefined);
    assert.equal(body.max_tokens, 128);
    assert.deepEqual(body.response_format, { type: 'json_object' });
    const sentTools = body.tools as Array<{ function: { name: string; parameters: Record<string, any> } }>;
    const exposed = sentTools[0].function.name;
    assert.notEqual(exposed, originalName);
    assert.ok(exposed.length <= 64);
    assert.equal(sentTools[0].function.parameters.$schema, undefined);
    assert.equal(sentTools[0].function.parameters.additionalProperties, undefined);
    assert.equal(sentTools[0].function.parameters.properties.flag.nullable, true);
    const sentMessages = body.messages as Array<{ role: string; tool_calls?: Array<{ function: { name: string } }> }>;
    assert.equal(sentMessages[1].tool_calls?.[0]?.function.name, exposed);
    const call = chunks.find((chunk) => chunk.type === 'tool_call') as Extract<LLMChunk, { type: 'tool_call' }>;
    assert.equal(call.toolCall.function.name, originalName);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
