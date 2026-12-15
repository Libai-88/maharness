import { bigramSet } from '../../kernel/core-sdk/runtime';
import { cosineSimilarity } from '../../kernel/core-sdk/content';
import type { Fact } from './runtime';

const RELATED_BIGRAM_MIN = 3;

export { cosineSimilarity };

export function memoryScore(task: string, fact: Fact, queryVector?: number[], factVector?: number[]): number {
  const ageDays = Math.max(0, Date.now() - fact.ts) / 86_400_000;
  const recency = 1 / (1 + ageDays / 30);
  if (queryVector?.length && factVector?.length === queryVector.length) {
    return Math.max(0, cosineSimilarity(queryVector, factVector)) + fact.confidence * 0.1 + recency * 0.1;
  }
  const tb = bigramSet(task);
  const fb = bigramSet(fact.text);
  let inter = 0;
  for (const x of tb) if (fb.has(x)) inter++;
  if (inter < RELATED_BIGRAM_MIN) return 0;
  const similarity = inter / Math.max(1, Math.sqrt(tb.size * fb.size));
  return similarity + fact.confidence * 0.1 + recency * 0.1;
}
