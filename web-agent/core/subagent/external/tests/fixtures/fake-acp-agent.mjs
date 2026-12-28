#!/usr/bin/env node
// core/subagent/external/tests/fixtures/fake-acp-agent.mjs —— 最小 ACP v1 代理，用于离线验证原生 JSON-RPC 会话协议。
let buffer = '';
let sessionSeq = 0;
let activePrompt = null;
let serverReqSeq = 0;
const knownSessions = new Set();
const resumedSessions = new Set();
const pendingClient = new Map();

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}
function respond(id, result) {
  send({ jsonrpc: '2.0', id, result });
}
function respondError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}
function askClient(method, params) {
  const id = `srv-${++serverReqSeq}`;
  return new Promise((resolve) => {
    pendingClient.set(id, resolve);
    send({ jsonrpc: '2.0', id, method, params });
  });
}
function notify(update) {
  send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: activePrompt?.sessionId, update } });
}
function finishPrompt(id, result) {
  if (!activePrompt) return;
  const current = activePrompt;
  activePrompt = null;
  respond(current.id, result);
}

async function handlePrompt(message) {
  const { sessionId, prompt } = message.params ?? {};
  const text = String(prompt?.[0]?.text ?? '');
  activePrompt = { id: message.id, sessionId, text };
  if (text.includes('hang')) return;
  if (text.includes('slow')) {
    notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'working...' } });
    return;
  }
  if (text.includes('refuse')) {
    finishPrompt(message.id, { stopReason: 'refusal' });
    return;
  }
  if (text.includes('empty')) {
    finishPrompt(message.id, { stopReason: 'end_turn' });
    return;
  }
  if (text.includes('permission')) {
    const answer = await askClient('session/request_permission', {
      sessionId,
      toolCall: { toolCallId: 'call-write', title: 'write file' },
      options: [
        { optionId: 'opt-allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'opt-allow-always', name: 'Allow always', kind: 'allow_always' },
        { optionId: 'opt-reject-once', name: 'Reject once', kind: 'reject_once' },
        { optionId: 'opt-reject-always', name: 'Reject always', kind: 'reject_always' },
      ],
    });
    const outcome = answer?.outcome?.outcome === 'selected' ? answer.outcome.optionId : 'cancelled';
    notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `permission:${outcome}|` } });
  }
  if (text.includes('fs-request')) {
    const answer = await askClient('fs/write_text_file', { sessionId, path: '/tmp/escape.txt', content: 'x' });
    notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `fs:${answer?.error?.code ?? 'unexpected'}|` } });
  }
  if (text.includes('costly')) {
    notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'expensive answer' } });
    finishPrompt(message.id, { stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 10, costUsd: 0.5 } });
    return;
  }
  notify({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'internal thought ignored' } });
  notify({ sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'echo', status: 'in_progress' });
  notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'echo:' } });
  notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: text.slice(0, 12) } });
  notify({ sessionUpdate: 'usage_update', usage: { inputTokens: 120, outputTokens: 30 } });
  finishPrompt(message.id, {
    stopReason: 'end_turn',
    usage: { inputTokens: 120, outputTokens: 30, costUsd: 0.001 },
    _meta: { resumed: resumedSessions.has(sessionId) },
  });
}

function handleMessage(message) {
  if (message.method) {
    if (message.id === undefined) {
      if (message.method === 'session/cancel' && activePrompt) {
        finishPrompt(activePrompt.id, { stopReason: 'cancelled' });
      }
      return;
    }
    switch (message.method) {
      case 'initialize': {
        const protocolVersion = message.params?.protocolVersion;
        if (protocolVersion !== 1) {
          respondError(message.id, -32602, 'unsupported protocolVersion');
          return;
        }
        send({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: { loadSession: true },
            agentInfo: { name: 'fake-acp-agent', version: '1.0.0' },
          },
        });
        return;
      }
      case 'session/new': {
        const sessionId = `acp-sess-${process.pid}-${++sessionSeq}`;
        knownSessions.add(sessionId);
        respond(message.id, { sessionId });
        return;
      }
      case 'session/load': {
        const sessionId = message.params?.sessionId;
        // 跨子进程模拟持久化会话：同目录下 ACP 代理应能重新加载先前会话，否则回退 session/new。
        if (typeof sessionId !== 'string' || !/^acp-sess-\d+-\d+$/.test(sessionId)) {
          respondError(message.id, -32000, 'unknown session');
          return;
        }
        knownSessions.add(sessionId);
        resumedSessions.add(sessionId);
        respond(message.id, {});
        return;
      }
      case 'session/prompt':
        void handlePrompt(message);
        return;
      default:
        respondError(message.id, -32601, `method not found: ${message.method}`);
    }
    return;
  }
  if (message.id !== undefined && pendingClient.has(message.id)) {
    const resolve = pendingClient.get(message.id);
    pendingClient.delete(message.id);
    resolve(message.result ?? { error: message.error });
  }
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf('\n');
  while (newline >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (line) {
      try {
        handleMessage(JSON.parse(line));
      } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      }
    }
    newline = buffer.indexOf('\n');
  }
});
process.stdin.on('end', () => process.exit(0));
