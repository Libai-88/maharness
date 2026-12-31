import { api } from './api';
import type {
  FindingStatus,
  ReviewDimensionScore,
  AIUserReview,
  ExperienceAudit,
  ExperienceFinding,
  ExperienceRegressionCase,
  AIUserReviewEstimate,
} from './experience-types';
export type {
  ExperienceReviewStatus,
  ExperienceVerdict,
  FindingStatus,
  FindingSeverity,
  FactAnomaly,
  FactLedger,
  ReviewEvidenceRef,
  ReviewDimensionScore,
  ReviewObservation,
  ReviewSuggestion,
  AIUserReview,
  ExperienceAudit,
  ExperienceFinding,
  ExperienceRegressionCase,
  AIUserReviewEstimate,
  ExperienceSourceRun,
} from './experience-types';

export const experienceApi = {
  estimate: (runIds: string[], alternative?: { providerId: string; model: string }) =>
    api<AIUserReviewEstimate>('/api/experience/reviews/estimate', {
      method: 'POST',
      body: JSON.stringify({ runIds, ...alternative }),
    }),
  create: (runIds: string[], alternative?: { providerId: string; model: string }) =>
    api<{ review: AIUserReview }>('/api/experience/reviews', {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({ runIds, ...alternative }),
    }),
  list: (runId?: string) =>
    api<{ reviews: AIUserReview[] }>(`/api/experience/reviews?limit=100${runId ? `&runId=${encodeURIComponent(runId)}` : ''}`),
  detail: (id: string) =>
    api<{ review: AIUserReview; audits: ExperienceAudit[]; findings: ExperienceFinding[] }>(
      `/api/experience/reviews/${encodeURIComponent(id)}`,
    ),
  cancel: (id: string) => api<{ review: AIUserReview }>(`/api/experience/reviews/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  deepen: (id: string) => api<{ review: AIUserReview }>(`/api/experience/reviews/${encodeURIComponent(id)}/deepen`, { method: 'POST' }),
  audit: (id: string, alternative?: { providerId: string; model: string }) =>
    api<{ audit: ExperienceAudit }>(`/api/experience/reviews/${encodeURIComponent(id)}/audit`, {
      method: 'POST',
      body: JSON.stringify(alternative ?? {}),
    }),
  calibrate: (id: string, body: { verdict: string; summary: string; dimensions?: ReviewDimensionScore[] }) =>
    api<{ audit: ExperienceAudit }>(`/api/experience/reviews/${encodeURIComponent(id)}/calibrate`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  adopt: (reviewId: string, suggestionId: string) =>
    api<{ finding: ExperienceFinding }>(
      `/api/experience/reviews/${encodeURIComponent(reviewId)}/suggestions/${encodeURIComponent(suggestionId)}/adopt`,
      { method: 'POST' },
    ),
  models: () => api<Array<{ provider: string; model: string }>>('/api/models'),
  findings: (status?: FindingStatus) =>
    api<{ findings: ExperienceFinding[] }>(`/api/experience/findings?limit=100${status ? `&status=${status}` : ''}`),
  updateFinding: (id: string, status: FindingStatus, statusNote?: string) =>
    api<{ finding: ExperienceFinding }>(`/api/experience/findings/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status, statusNote }),
    }),
  reproduceFinding: (id: string, expected?: string) =>
    api<{ finding: ExperienceFinding; regression: ExperienceRegressionCase }>(
      `/api/experience/findings/${encodeURIComponent(id)}/reproduce`,
      {
        method: 'POST',
        body: JSON.stringify({ expected }),
      },
    ),
  verifyFinding: (id: string, body: { outcome: 'passed' | 'failed'; runId: string; summary: string }) =>
    api<{ finding: ExperienceFinding; regression: ExperienceRegressionCase }>(`/api/experience/findings/${encodeURIComponent(id)}/verify`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  evolveFinding: (id: string) =>
    api<{ finding: ExperienceFinding }>(`/api/experience/findings/${encodeURIComponent(id)}/evolve`, {
      method: 'POST',
    }),
};
