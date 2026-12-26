import type { ToolEvidence } from '../../../kernel/plugin-api';
import type { ExternalApplyResult } from './change-types';
import type { ExternalAgentMode, ExternalAgentResult } from './types';

export interface ExternalRunMeta {
  agentId: string;
  mode: ExternalAgentMode;
}

function answerSummary(answer?: string): string {
  return (answer ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
}

/** 证据只保留摘要/指纹，不把外部代理大段输出或完整 diff 塞进 RunEvidencePack。 */
export function externalRunEvidence(meta: ExternalRunMeta, result: ExternalAgentResult): ToolEvidence {
  const change = result.change;
  const suffix = change ? `，${change.files.length} 个文件${change.applyable ? '待确认' : ''}` : '';
  const value = {
    type: 'external_agent_result',
    source: 'external_agent',
    agentId: meta.agentId,
    mode: meta.mode,
    ok: result.ok,
    costStatus: result.costStatus,
    durationMs: result.durationMs,
    ...(result.failure ? { failure: result.failure } : {}),
    ...(result.externalSessionId ? { externalSessionId: result.externalSessionId } : {}),
    ...(result.usage ? { usage: result.usage } : {}),
    answerSummary: answerSummary(result.answer),
    ...(change
      ? {
          change: {
            changeId: change.changeId,
            digest: change.digest,
            files: change.files.map((file) => ({ path: file.path, status: file.status })),
            diffChars: change.diff.length,
            diffTruncated: change.diffTruncated,
            filesTruncated: change.filesTruncated,
            applyable: change.applyable,
          },
        }
      : {}),
  };
  return {
    kind: 'custom',
    label: `外部代理 ${meta.agentId}（${meta.mode}${suffix}）`,
    ...(change ? { ref: `external:${change.digest.slice(0, 16)}` } : {}),
    value,
  };
}

export function externalApplyEvidence(result: ExternalApplyResult): ToolEvidence {
  return {
    kind: 'custom',
    label: `外部代理变更已应用（${result.files.length} 个文件）`,
    ref: `external:${result.digest.slice(0, 16)}`,
    value: {
      type: 'external_agent_apply',
      source: 'external_agent',
      changeId: result.changeId,
      digest: result.digest,
      files: result.files,
      ok: true,
    },
  };
}
