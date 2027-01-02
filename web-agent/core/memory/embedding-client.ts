import { createEmbeddingClient as createUniversalEmbeddingClient } from '../shared/embedding-client';
import type { EmbeddingService } from './embedding-service';
import type { MemoryEmbeddingConfig } from './embedding-types';

export function createEmbeddingClient(
  config: MemoryEmbeddingConfig,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
  apiKeyOverride?: string,
): EmbeddingService {
  const apiKey = apiKeyOverride !== undefined ? apiKeyOverride : config.apiKeyEnv ? env[config.apiKeyEnv] : undefined;
  return createUniversalEmbeddingClient(
    {
      baseUrl: config.baseUrl,
      model: config.model,
      ...(apiKey ? { apiKey } : {}),
      timeoutMs: config.timeoutMs,
      dimensions: config.dimensions,
    },
    fetchImpl,
  );
}
