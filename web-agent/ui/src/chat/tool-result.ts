import type { ChatHandlers } from '../api';
import type { ChatMessage } from '../types';

type ToolResultArgs = Parameters<NonNullable<ChatHandlers['onToolResult']>>;

export function applyToolResult(messages: ChatMessage[], assistantId: string, args: ToolResultArgs): ChatMessage[] {
  const [id, name, summary, ok, stored, evidence, warnings, view] = args;
  return messages.map((message) =>
    message.id === assistantId
      ? {
          ...message,
          view: view === undefined ? message.view : view,
          tools: (message.tools ?? []).map((tool) =>
            tool.status === 'running' && (tool.id ? tool.id === id : tool.name === name)
              ? {
                  ...tool,
                  summary,
                  ok,
                  stored,
                  evidence,
                  warnings,
                  status: ok ? ('done' as const) : ('error' as const),
                  durationMs: Date.now() - (tool.startedAt ?? Date.now()),
                }
              : tool,
          ),
        }
      : message,
  );
}
