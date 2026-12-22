import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { RunRecord } from '../../kernel/run';
import { Store } from '../db';
import { ExperienceError } from '../experience-error';
import { registerEvolveRoutes } from '../routes/evolve';
import { assertProposalVerification, assertRegressionPass, evolutionVerification, verifyRunForSociety } from '../society/verification';

function addRun(
  store: Store,
  input: { status?: RunRecord['status']; verification?: unknown; parentId?: string; rootId?: string; depth?: number } = {},
): RunRecord {
  const session = store.createSession('fixture-model', 'fixture', 'default');
  const run: RunRecord = {
    id: `run-${randomUUID()}`,
    sessionId: session.id,
    tenantId: 'default',
    rootId: input.rootId ?? 'root',
    ...(input.parentId ? { parentId: input.parentId } : {}),
    depth: input.depth ?? 0,
    objective: '验证代理社会回归',
    providerId: 'fixture',
    model: 'fixture-model',
    status: 'running',
    createdAt: 1_000,
    updatedAt: 2_000,
    cost: 0,
    tokensIn: 0,
    tokensOut: 0,
    authorization: { workspace: process.cwd(), profile: 'standard', readOnly: false, revision: 0 },
  };
  store.runs.create(run);
  store.runs.update(run, {
    status: input.status ?? 'completed',
    ...(input.verification === undefined ? {} : { verification: input.verification }),
  });
  return store.runs.get(run.id, 'default')!;
}

function passedVerification() {
  return { status: 'passed', objective: '验证', checks: [{ ok: true, reason: '问题消失' }], evidence: [] };
}

describe('可验证的代理社会回归校验', () => {
  test('已完成且验收通过的运行可验证，兼容 passed 验收状态', () => {
    const store = new Store(':memory:');
    try {
      const run = addRun(store, { verification: passedVerification() });
      const result = verifyRunForSociety(store, run);
      assert.equal(result.verified, true);
      assert.equal(result.goal.status, 'verified');
      assert.deepEqual(result.reasons, []);
      assert.doesNotThrow(() => assertRegressionPass(store, run, 'passed'));
    } finally {
      store.close();
    }
  });

  test('产物失效、验收缺失和失败运行不能登记为回归通过', () => {
    const store = new Store(':memory:');
    try {
      const staleRun = addRun(store, { verification: passedVerification() });
      store.runs.startTool(staleRun.id, 'missing-artifact', 'write_file', '{}');
      store.runs.finishTool(staleRun.id, 'missing-artifact', {
        ok: true,
        evidence: [
          {
            artifact: true,
            kind: 'file',
            label: '缺失报告',
            ref: `outputs/missing-${staleRun.id}.md`,
            value: { version: 'a'.repeat(64) },
          },
        ],
      });
      const stale = verifyRunForSociety(store, staleRun);
      assert.equal(stale.verified, false);
      assert.equal(stale.goal.status, 'stale');
      assert.ok(stale.reasons.some((line) => line.includes('stale')));
      assert.throws(
        () => assertRegressionPass(store, staleRun, 'passed'),
        (error: unknown) => error instanceof ExperienceError && error.code === 'REGRESSION_PASS_CONFLICTS_WITH_GOAL_CLOSURE',
      );

      const unknownEffect = addRun(store, { verification: passedVerification() });
      store.runs.startTool(unknownEffect.id, 'unknown-effect', 'write_file', '{}', { sideEffect: 'write' });
      store.runs.finishTool(unknownEffect.id, 'unknown-effect', {
        ok: false,
        failure: { code: 'E_UNKNOWN', retryable: false, outcome: 'unknown' },
      });
      const risky = verifyRunForSociety(store, unknownEffect);
      assert.equal(risky.verified, false);
      assert.ok(risky.reasons.some((line) => line.includes('高风险')));
      assert.throws(
        () => assertRegressionPass(store, unknownEffect, 'passed'),
        (error: unknown) => error instanceof ExperienceError && error.code === 'REGRESSION_PASS_CONFLICTS_WITH_GOAL_CLOSURE',
      );

      const missingVerification = addRun(store);
      assert.throws(
        () => assertRegressionPass(store, missingVerification, undefined),
        (error: unknown) => error instanceof ExperienceError && error.code === 'REGRESSION_PASS_CONFLICTS_WITH_GOAL_CLOSURE',
      );

      const failedVerification = addRun(store, {
        verification: { status: 'failed', objective: '验证', checks: [{ ok: false }], evidence: [] },
      });
      assert.throws(
        () => assertRegressionPass(store, failedVerification, 'failed'),
        (error: unknown) => error instanceof ExperienceError && error.code === 'REGRESSION_PASS_CONFLICTS_WITH_VERIFICATION',
      );

      const running = addRun(store, { status: 'running', verification: passedVerification() });
      assert.throws(
        () => assertRegressionPass(store, running, 'passed'),
        (error: unknown) => error instanceof ExperienceError && error.code === 'REGRESSION_PASS_REQUIRES_COMPLETED_RUN',
      );

      const parent = addRun(store, { verification: passedVerification() });
      addRun(store, {
        status: 'failed',
        parentId: parent.id,
        rootId: parent.rootId,
        depth: 1,
        verification: { status: 'failed', objective: '子任务', checks: [{ ok: false }], evidence: [] },
      });
      const tree = verifyRunForSociety(store, parent);
      assert.equal(tree.verified, false);
      assert.ok(tree.reasons.some((line) => line.includes('子任务未完成')));
    } finally {
      store.close();
    }
  });

  test('自进化提案记录验证快照，采纳前复验回归运行与签名', async () => {
    const store = new Store(':memory:');
    try {
      const run = addRun(store, { verification: passedVerification() });
      const regression = { verificationRunId: run.id, tenantId: 'default', evidenceRefs: [`run:${run.id}:verification`] };
      const snapshot = evolutionVerification(store, regression, []);
      assert.equal(snapshot.status, 'verified');
      assert.equal(snapshot.runId, run.id);
      assert.ok(snapshot.signature);
      assert.doesNotThrow(() => assertProposalVerification(store, 'default', JSON.stringify({ verification: snapshot })));
      const reviewOnly = evolutionVerification(store, undefined, ['run:source:goal']);
      assert.equal(reviewOnly.status, 'review-only');
      assert.doesNotThrow(() => assertProposalVerification(store, 'default', JSON.stringify({ verification: reviewOnly })));

      const routes = new Map<string, (req: unknown, res: unknown) => unknown>();
      const app = {
        get: (path: string, handler: (req: unknown, res: unknown) => unknown) => routes.set(`GET ${path}`, handler),
        post: (path: string, handler: (req: unknown, res: unknown) => unknown) => routes.set(`POST ${path}`, handler),
      };
      let accepted = 0;
      const service = {
        list: () => [{ id: 'proposal-1', evidence: JSON.stringify({ verification: snapshot }) }],
        accept: () => {
          accepted++;
          return { ok: true, name: 'verified-skill' };
        },
        reject: () => ({ ok: true }),
        remove: () => ({ ok: true }),
        toolStats: () => ({}),
      };
      registerEvolveRoutes(
        app as never,
        {
          store,
          kernel: { plugins: { resolveService: () => service, reload: async () => undefined } },
        } as never,
      );
      const accept = routes.get('POST /api/evolve/:id/accept');
      assert.ok(accept);
      const callAccept = async () => {
        const res = {
          statusCode: 200,
          body: undefined as unknown,
          status(code: number) {
            this.statusCode = code;
            return this;
          },
          json(body: unknown) {
            this.body = body;
            return this;
          },
        };
        await accept({ params: { id: 'proposal-1' }, tenantId: 'default' }, res);
        return res;
      };
      const ok = await callAccept();
      assert.equal(ok.statusCode, 200);
      assert.equal(accepted, 1);
      assert.throws(
        () =>
          assertProposalVerification(store, 'default', JSON.stringify({ verification: { ...snapshot, signature: 'tampered-signature' } })),
        (error: unknown) => error instanceof ExperienceError && error.code === 'EVOLUTION_VERIFICATION_STALE',
      );

      store.runs.startTool(run.id, 'missing-artifact', 'write_file', '{}');
      store.runs.finishTool(run.id, 'missing-artifact', {
        ok: true,
        evidence: [
          {
            artifact: true,
            kind: 'file',
            label: '缺失报告',
            ref: `outputs/missing-${run.id}.md`,
            value: { version: 'a'.repeat(64) },
          },
        ],
      });
      assert.throws(
        () => evolutionVerification(store, regression, []),
        (error: unknown) => error instanceof ExperienceError && error.code === 'EVOLUTION_VERIFICATION_STALE',
      );
      assert.throws(
        () => assertProposalVerification(store, 'default', JSON.stringify({ verification: snapshot })),
        (error: unknown) => error instanceof ExperienceError && error.code === 'EVOLUTION_VERIFICATION_STALE',
      );
      const rejected = await callAccept();
      assert.equal(rejected.statusCode, 409);
      assert.equal((rejected.body as { code?: string }).code, 'EVOLUTION_VERIFICATION_STALE');
      assert.equal(accepted, 1);
    } finally {
      store.close();
    }
  });
});
