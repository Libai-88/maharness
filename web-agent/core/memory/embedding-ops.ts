import { DEFAULT_EMBEDDING_KEY_REF, EMBEDDING_KEY_REF, parseEmbeddingPatch } from './embedding-config';
import type { MemoryEmbeddingView } from './embedding-types';
import { memoryFail as fail } from './errors';
import { testEmbeddingConnection } from './runtime-embedding';
import type { MemoryRuntime } from './runtime';

function patchBody(patch: unknown, allowEmpty: boolean): Record<string, unknown> {
  if ((patch === undefined || patch === null || patch === '') && allowEmpty) return {};
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw fail(400, 'MEMORY_EMBEDDING_INVALID', 'Embedding 配置格式无效');
  }
  return patch as Record<string, unknown>;
}

function secretInput(body: Record<string, unknown>): { plaintext: string; clear: boolean; refInput?: string } {
  if (body.apiKey !== undefined && typeof body.apiKey !== 'string') {
    throw fail(400, 'MEMORY_EMBEDDING_INVALID', 'API Key 必须是字符串');
  }
  if (body.clearApiKey !== undefined && typeof body.clearApiKey !== 'boolean') {
    throw fail(400, 'MEMORY_EMBEDDING_INVALID', 'clearApiKey 必须是布尔值');
  }
  const plaintext = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
  if (plaintext.length > 4096) throw fail(400, 'MEMORY_EMBEDDING_INVALID', 'API Key 过长');
  const clear = body.clearApiKey === true;
  if (clear && plaintext) throw fail(400, 'MEMORY_EMBEDDING_INVALID', '不能同时保存并清除 API Key');
  const refInput = typeof body.apiKeyRef === 'string' && body.apiKeyRef.trim() ? body.apiKeyRef.trim() : undefined;
  return { plaintext, clear, ...(refInput ? { refInput } : {}) };
}

function storeSecret(runtime: MemoryRuntime, tenantId: string, ref: string, plaintext: string): void {
  if (!EMBEDDING_KEY_REF.test(ref)) throw fail(400, 'MEMORY_EMBEDDING_INVALID', '保管库密钥引用格式无效');
  const vault = runtime.embeddingVault();
  if (!vault?.set) throw fail(503, 'MEMORY_SECRET_VAULT_UNAVAILABLE', '本机加密保管库尚未就绪，无法保存 API Key');
  vault.set(tenantId, ref, plaintext);
}

function assertSecretExists(runtime: MemoryRuntime, tenantId: string, ref: string): void {
  if (!EMBEDDING_KEY_REF.test(ref)) throw fail(400, 'MEMORY_EMBEDDING_INVALID', '保管库密钥引用格式无效');
  const vault = runtime.embeddingVault();
  if (!vault) throw fail(503, 'MEMORY_SECRET_VAULT_UNAVAILABLE', '本机加密保管库尚未就绪，无法校验 API Key 引用');
  const exists = vault.has ? vault.has(tenantId, ref) : !!vault.get(tenantId, ref);
  if (!exists) throw fail(400, 'MEMORY_EMBEDDING_SECRET_NOT_FOUND', `保管库中未找到密钥引用 ${ref}`);
}

function removeSecretQuietly(runtime: MemoryRuntime, tenantId: string, ref: string): void {
  const vault = runtime.embeddingVault();
  if (!vault?.remove) return;
  try {
    vault.remove(tenantId, ref);
  } catch {
    /* 清除引用失败不回滚配置；密钥条目保留但不再被引用 */
  }
}

export function applyEmbeddingPatch(runtime: MemoryRuntime, tenantId: string, patch: unknown, now: number): MemoryEmbeddingView {
  const body = patchBody(patch, false);
  const secret = secretInput(body);
  const base = parseEmbeddingPatch(runtime.embeddingConfig, body);
  let next = base;
  let savedRef: string | undefined;
  if (secret.clear) {
    const currentRef = runtime.embeddingConfig.apiKeyRef;
    if (currentRef) removeSecretQuietly(runtime, tenantId, currentRef);
    next = { ...base, apiKeyRef: '' };
  } else if (secret.plaintext) {
    const ref = secret.refInput || runtime.embeddingConfig.apiKeyRef || DEFAULT_EMBEDDING_KEY_REF;
    storeSecret(runtime, tenantId, ref || DEFAULT_EMBEDDING_KEY_REF, secret.plaintext);
    savedRef = ref;
    next = { ...base, apiKeyRef: savedRef };
  } else if (secret.refInput) {
    assertSecretExists(runtime, tenantId, secret.refInput);
    next = { ...base, apiKeyRef: secret.refInput };
  }
  try {
    runtime.transaction(() => runtime.setEmbeddingConfig(next));
  } catch (error) {
    if (savedRef) removeSecretQuietly(runtime, tenantId, savedRef);
    throw error;
  }
  return runtime.embeddingView(tenantId, now);
}

export async function testEmbeddingDraft(
  runtime: MemoryRuntime,
  patch: unknown,
  tenantId = 'default',
): Promise<{
  ok: boolean;
  latencyMs: number;
  dimensions?: number;
  model: string;
  error?: string;
}> {
  const raw = patchBody(patch, true);
  const apiKeyOverride = typeof raw.apiKey === 'string' && raw.apiKey.trim() ? raw.apiKey.trim().slice(0, 4096) : undefined;
  const draft = patch && typeof patch === 'object' ? parseEmbeddingPatch(runtime.embeddingConfig, raw) : runtime.embeddingConfig;
  return testEmbeddingConnection(draft, 'maharness embedding connectivity check', {
    ...(apiKeyOverride !== undefined ? { apiKeyOverride } : {}),
    vault: runtime.embeddingVault(),
    tenantId,
  });
}

export function embeddingViewOf(runtime: MemoryRuntime, tenantId: string, now: number): MemoryEmbeddingView {
  return runtime.embeddingView(tenantId, now);
}
