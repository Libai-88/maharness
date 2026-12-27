import { parseEmbeddingPatch } from './embedding-config';
import type { MemoryEmbeddingView } from './embedding-types';
import { memoryFail as fail } from './errors';
import { testEmbeddingConnection } from './runtime-embedding';
import type { MemoryRuntime } from './runtime';

export function applyEmbeddingPatch(runtime: MemoryRuntime, tenantId: string, patch: unknown, now: number): MemoryEmbeddingView {
  const next = parseEmbeddingPatch(runtime.embeddingConfig, patch);
  runtime.transaction(() => runtime.setEmbeddingConfig(next));
  return runtime.embeddingView(tenantId, now);
}

export async function testEmbeddingDraft(
  runtime: MemoryRuntime,
  patch: unknown,
): Promise<{
  ok: boolean;
  latencyMs: number;
  dimensions?: number;
  model: string;
  error?: string;
}> {
  if (patch !== undefined && patch !== null && patch !== '') {
    if (typeof patch !== 'object' || Array.isArray(patch)) {
      throw fail(400, 'MEMORY_EMBEDDING_INVALID', 'Embedding 配置格式无效');
    }
  }
  const draft =
    patch && typeof patch === 'object' && !Array.isArray(patch)
      ? parseEmbeddingPatch(runtime.embeddingConfig, patch)
      : runtime.embeddingConfig;
  return testEmbeddingConnection(draft);
}

export function embeddingViewOf(runtime: MemoryRuntime, tenantId: string, now: number): MemoryEmbeddingView {
  return runtime.embeddingView(tenantId, now);
}
