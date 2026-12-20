import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyToolCheck, buildModelToolCheck, modelCheckFingerprint } from '../model-tool-check';
import { Store } from '../db';

for (const protocol of ['openai', 'anthropic', 'gemini', 'ollama']) {
  test(`${protocol}: capability confirmation requires a native call with matching arguments`, () => {
    const probe = buildModelToolCheck('https://model.example/v1', protocol, 'test-key', 'test-model');
    const request = JSON.parse(probe.init.body);
    const prompt = request.messages?.[0]?.content ?? request.contents?.[0]?.parts?.[0]?.text;
    const nonce = prompt.match(/nonce ([\da-f-]+)/)[1];
    const native =
      protocol === 'anthropic'
        ? { content: [{ type: 'tool_use', name: 'confirm_tool_support', input: { nonce } }] }
        : protocol === 'gemini'
          ? { candidates: [{ content: { parts: [{ functionCall: { name: 'confirm_tool_support', args: { nonce } } }] } }] }
          : protocol === 'ollama'
            ? { message: { tool_calls: [{ function: { name: 'confirm_tool_support', arguments: { nonce } } }] } }
            : {
                choices: [
                  { message: { tool_calls: [{ function: { name: 'confirm_tool_support', arguments: JSON.stringify({ nonce }) } }] } },
                ],
              };
    assert.equal(probe.confirm(native), true);
    assert.equal(probe.confirm({ choices: [{ message: { content: `confirm_tool_support(${nonce})` } }] }), false);
    assert.equal(probe.confirm(JSON.parse(JSON.stringify(native).replaceAll(nonce, 'wrong'))), false);
    assert.equal(probe.confirm(null), false);
  });
}

test('observed model capability is scoped to endpoint, protocol, credentials and model', () => {
  const provider = { baseUrl: 'https://model.example', protocol: 'openai', apiKey: 'test-key' };
  const fingerprint = modelCheckFingerprint(provider);
  const store = new Store(':memory:');
  try {
    store.runs.saveModelToolCheck('p', 'm', { status: 'confirmed', checkedAt: 1, fingerprint });
    assert.equal(store.runs.modelToolCheck('p', 'm')?.status, 'confirmed');
    assert.equal(store.runs.modelToolCheck('p', 'other'), undefined);
    assert.notEqual(modelCheckFingerprint({ ...provider, apiKey: 'changed' }), fingerprint);
    assert.notEqual(modelCheckFingerprint({ ...provider, protocol: 'anthropic' }), fingerprint);
    assert.notEqual(modelCheckFingerprint({ ...provider, baseUrl: 'https://other.example' }), fingerprint);
  } finally {
    store.close();
  }
});

test('tool checks drive runtime tools unless the model row is manual', () => {
  assert.equal(applyToolCheck('inferred', true, 'not_confirmed'), false);
  assert.equal(applyToolCheck('pulled', false, 'confirmed'), true);
  assert.equal(applyToolCheck('inferred', true, 'unknown'), true);
  assert.equal(applyToolCheck('manual', false, 'confirmed'), false);
  assert.equal(applyToolCheck('manual', true, 'not_confirmed'), true);
});

test('一次工具结果里的多条 artifact 只读取一次既有产物表', () => {
  const store = new Store(':memory:');
  try {
    let artifactScans = 0;
    const scan = store.runs.artifacts.bind(store.runs);
    store.runs.artifacts = (runId: string) => {
      artifactScans += 1;
      return scan(runId);
    };
    store.runs.finishTool('run', 'call-many', {
      ok: true,
      evidence: [
        { kind: 'file', label: '一', ref: 'a.md', artifact: true },
        { kind: 'file', label: '二', ref: 'b.md', artifact: true },
        { kind: 'file', label: '三', ref: 'c.md', artifact: true },
      ],
    });
    assert.equal(artifactScans, 1);
    assert.deepEqual(
      scan('run').map((item) => item.ref),
      ['a.md', 'b.md', 'c.md'],
    );
  } finally {
    store.close();
  }
});

test('artifact identities survive updates and full tool results remain paged', () => {
  const store = new Store(':memory:');
  try {
    store.runs.startTool('run', 'call-1', 'write_file', 'report.md', { version: '2.1.0', sideEffect: 'write' });
    const result = {
      ok: true,
      data: { text: 'a'.repeat(20000) },
      evidence: [{ kind: 'file' as const, label: '报告', ref: 'report.md', artifact: true }],
    };
    store.runs.finishTool('run', 'call-1', result);
    const [first] = store.runs.artifacts('run');
    store.runs.startTool('run', 'call-2', 'edit_file', 'report.md');
    store.runs.finishTool('run', 'call-2', result);
    const [updated] = store.runs.artifacts('run');
    assert.equal(first.id, updated.id);
    assert.equal(updated.callId, 'call-2');
    const [tool] = store.runs.toolCalls('run');
    assert.equal(tool?.version, '2.1.0');
    assert.equal(tool?.sideEffect, 'write');
    assert.equal(tool?.sideEffectOutcome, 'applied');
    assert.deepEqual(store.runs.artifacts('another-run'), []);
    const page = store.runs.readTool('run', 'call-1', 0, 8000)!;
    assert.equal(page.truncated, true);
    assert.equal(page.content.length, 8000);
    assert.equal(store.runs.readTool('run', 'call-1', page.nextOffset, 16000)?.truncated, false);
  } finally {
    store.close();
  }
});
