export const AGENT_PROTOCOL_VERSION = '2026-12-20.1';

export interface CapabilitiesSnapshot {
  protocolVersion: string;
  useCases: Record<string, 'supported' | 'unsupported'>;
  host: Record<string, string | boolean>;
  unsupported: string[];
}

/** 能力握手：只声明已存在的高层用例；未实现的能力显式写 unsupported，不静默降级。 */
export function capabilitiesSnapshot(): CapabilitiesSnapshot {
  return {
    protocolVersion: AGENT_PROTOCOL_VERSION,
    useCases: {
      createSession: 'supported',
      startRun: 'supported',
      getRun: 'supported',
      events: 'supported',
      cancelRun: 'supported',
      resumeRun: 'supported',
      approve: 'supported',
      answerUserInput: 'supported',
      result: 'supported',
    },
    host: {
      streamCursor: 'Last-Event-ID',
      approvals: true,
      automations: true,
      evidencePacks: true,
      externalAgents: 'conditional-config',
      mcpLoopbackBridge: 'conditional-flag',
      desktopNotifications: 'unsupported',
    },
    unsupported: ['python-sdk', 'multi-device-relay'],
  };
}
