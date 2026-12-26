import type { LLMMessage } from '../../../kernel/types';
import type { AIUserReview, EvidenceSlice, ReviewSuggestion } from '../../experience-store';
import { rubricFromPolicy } from './facts';

export const SUGGESTION_CATEGORIES = new Set<ReviewSuggestion['category']>([
  'capability',
  'tool-contract',
  'result-feedback',
  'state',
  'recovery',
  'context',
  'authorization',
  'performance',
  'artifact',
  'organization',
]);

export function buildReviewMessages(
  review: Pick<AIUserReview, 'evaluationPolicy' | 'facts'>,
  evidence: EvidenceSlice[],
  hypotheses: string[] | undefined,
  focused: boolean,
): LLMMessage[] {
  const rubric = rubricFromPolicy(review.evaluationPolicy);
  return [
    { role: 'system', content: rubric.systemPrompt },
    {
      role: 'user',
      content: JSON.stringify({
        kind: 'review_input',
        facts: review.facts,
        evidence,
        ...(hypotheses?.length ? { hypotheses } : {}),
        rubric: rubric.dimensions,
        ...(focused ? { priorStep: '已根据异常和冲突主动取证；现在完成评分。' } : { priorStep: '事实清楚时直接复盘。' }),
        outputLimits: `scores 恰好 ${rubric.dimensions.length} 项；observations 最多 4 项；suggestions 最多 3 项；不输出额外键或解释。`,
        output: {
          scores: rubric.dimensions.map((id) => ({ id, score: '1..5 或 null', reason: 'string', evidenceRefs: ['valid evidence id'] })),
          observations: [{ kind: 'positive|friction', summary: 'string', cost: 'optional', evidenceRefs: ['valid evidence id'] }],
          suggestions: [
            {
              title: 'string',
              detail: 'string',
              category: [...SUGGESTION_CATEGORIES],
              impact: 'high|medium|low',
              confidence: '0..1',
              evidenceRefs: ['valid evidence id'],
            },
          ],
          reuseIntent: '1..5 或 null',
          confidence: '0..1',
          evidenceGaps: ['string'],
        },
      }),
    },
  ];
}
