import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AGENT_PROTOCOL_VERSION, capabilitiesSnapshot } from '../capabilities';

test('能力握手显式声明确实用例与未支持能力，不静默降级', () => {
  const snapshot = capabilitiesSnapshot();
  assert.equal(snapshot.protocolVersion, AGENT_PROTOCOL_VERSION);
  for (const useCase of [
    'createSession',
    'startRun',
    'getRun',
    'events',
    'cancelRun',
    'resumeRun',
    'approve',
    'answerUserInput',
    'result',
  ]) {
    assert.equal(snapshot.useCases[useCase], 'supported');
  }
  assert.equal(snapshot.host.streamCursor, 'Last-Event-ID');
  assert.equal(snapshot.host.approvals, true);
  assert.equal(snapshot.host.evidencePacks, true);
  assert.equal(snapshot.host.externalAgents, 'conditional-config');
  assert.equal(snapshot.host.mcpLoopbackBridge, 'conditional-flag');
  assert.equal(snapshot.host.desktopNotifications, 'unsupported');
  assert.deepEqual(snapshot.unsupported, ['python-sdk', 'multi-device-relay']);
});
