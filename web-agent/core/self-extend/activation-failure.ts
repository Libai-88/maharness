import type { ToolResult } from '../../kernel/plugin-api';

/** 激活失败的统一返回体：错误码、副作用结论、结构化诊断与回滚证据。 */
export function activationFailure(plugin: { error?: string }, error: unknown): ToolResult {
  const message = plugin.error ?? String(error);
  const diagnosticCode = /^[A-Z_]+/.exec(error instanceof Error ? error.message : String(error))?.[0] ?? 'PLUGIN_ACTIVATION_FAILED';
  return {
    ok: false,
    error: message,
    failure: {
      code: 'PLUGIN_ACTIVATION_FAILED',
      retryable: false,
      outcome: /PLUGIN_(TYPE_ERROR|DEPENDENCY_|PERMISSION_|VERSION_|DEVELOPMENT_|FILE_PATH)/.test(message) ? 'not_started' : 'unknown',
    },
    data: {
      diagnostics: (error as { diagnostics?: unknown }).diagnostics ?? [{ stage: 'activation', code: diagnosticCode, message }],
      rollback: (error as { rollback?: unknown }).rollback ?? {
        stage: 'activation',
        loaderDisposed: false,
        activePreserved: true,
        files: 'retained_for_diagnosis',
        previousVersionIntact: true,
      },
    },
  };
}
