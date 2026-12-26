// server/coding/coding-service.ts —— 本地持久 CodingSession：linked worktree、轮次提交、变更审阅与审批动作。
// 范围仅本机（无多主机/配对/Team Room）；worktree 固定在 maharness 数据目录 data/coding/<id>/worktree。
import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Kernel } from '../../kernel';
import type { Store } from '../db';
import type { CardsService } from '../cards/cards-service';
import type { ApprovalCardDecision, CardView } from '../cards/cards-types';
import type { CodingRoundRow, CodingSessionRow } from '../store/coding-repo';
import { assessWorkspaceRoot, workspaceRealPath } from '../workspace-path';
import { CodingError } from './errors';
import { GitWorkspace } from './git-workspace';
import { computeChangeState, matchesApprovedState, type ChangeState } from './diff';
import { executeApprovedAction, type ActionPayload } from './coding-action-executor';
import {
  type ActionInput,
  type CodingAction,
  type LocalEnginePort,
  assertRepoRoot,
  isCodingAction,
  safeReal,
  textField,
  validateBaseBranch,
} from './coding-actions';
import { cleanupCodingSession } from './coding-cleanup';
import { prepareCodingActionRequest } from './coding-request';

export interface StartCodingSessionInput {
  workspaceId?: string;
  workspacePath?: string;
  title?: string;
  baseBranch?: string;
  sessionId?: string;
}

export interface StartRoundInput {
  objective?: string;
  engineId?: string;
  timeoutMinutes?: number;
}

export class CodingService {
  private readonly git: GitWorkspace;
  private readonly codingRoot: string;
  private readonly fetchImpl: typeof fetch;
  private readonly roundPromises = new Map<string, Promise<CodingRoundRow>>();
  private readonly actionPromises = new Map<string, Promise<void>>();

  constructor(
    private readonly kernel: Kernel,
    private readonly store: Store,
    private readonly cards: CardsService,
    opts: { fetchImpl?: typeof fetch } = {},
  ) {
    this.codingRoot = join(kernel.paths.data, 'coding');
    this.git = new GitWorkspace(this.codingRoot, join(this.codingRoot, '.nohooks'));
    this.fetchImpl = opts.fetchImpl ?? fetch;
    const failed = store.coding.failRunningRounds();
    if (failed) console.log(`[coding] 重启清理 ${failed} 个未完成轮次`);
  }

  listSessions(tenantId: string): CodingSessionRow[] {
    return this.store.coding.listSessions(tenantId);
  }

  getSession(tenantId: string, id: string): CodingSessionRow {
    const session = this.store.coding.getSession(id);
    if (!session || session.tenantId !== tenantId) throw new CodingError(404, 'CODING_SESSION_NOT_FOUND', '编码会话不存在');
    return session;
  }

  getRounds(tenantId: string, id: string): CodingRoundRow[] {
    this.getSession(tenantId, id);
    return this.store.coding.listRounds(id);
  }

  startSession(tenantId: string, input: StartCodingSessionInput): CodingSessionRow {
    const workspace = this.resolveWorkspace(input);
    const repoReal = safeReal(workspace.path);
    assertRepoRoot(repoReal, this.git);
    const requested = textField(input.baseBranch);
    const ref = requested ? validateBaseBranch(requested) : 'HEAD';
    const base = this.git.run(['-C', repoReal, 'rev-parse', '--verify', `${ref}^{commit}`]);
    if (!base.ok) throw new CodingError(400, 'INVALID_BASE_BRANCH', `基准分支不存在：${requested || 'HEAD'}`);
    const baseBranch = requested || this.git.currentBranch(repoReal) || 'HEAD';
    const id = `cs_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const branch = `maharness/coding-${id}`;
    const { worktreePath } = this.git.createWorktree(repoReal, id, branch, base.stdout.trim());
    const now = Date.now();
    try {
      return this.store.coding.createSession({
        id,
        tenantId,
        workspaceId: workspace.id,
        workspacePath: repoReal,
        title: textField(input.title).slice(0, 120) || `${workspace.name} 编码会话`,
        branch,
        worktreePath,
        baseBranch,
        baseSha: base.stdout.trim(),
        headSha: base.stdout.trim(),
        status: 'active',
        ...(textField(input.sessionId) ? { chatSessionId: textField(input.sessionId) } : {}),
        createdAt: now,
        updatedAt: now,
      });
    } catch (error) {
      try {
        this.git.removeWorktree({
          id,
          workspacePath: repoReal,
          worktreePath,
          branch,
        });
      } catch {
        /* best-effort */
      }
      throw error;
    }
  }

  private resolveWorkspace(input: StartCodingSessionInput): { id?: string; path: string; name: string } {
    const workspaces = this.store.listWorkspaces();
    const byId = textField(input.workspaceId);
    const byPath = textField(input.workspacePath);
    let match = byId ? workspaces.find((item) => item.id === byId) : undefined;
    if (!match && byPath) {
      const real = workspaceRealPath(byPath);
      match = workspaces.find((item) => workspaceRealPath(item.path) === real);
    }
    if (!match) throw new CodingError(400, 'WORKSPACE_NOT_REGISTERED', '请先登记并选择一个已保存的工作区');
    const real = workspaceRealPath(match.path);
    const verdict = assessWorkspaceRoot(real);
    if (!verdict.ok) throw new CodingError(400, 'UNSAFE_WORKSPACE', verdict.message ?? '工作区路径不安全');
    if (!existsSync(real) || !statSync(real).isDirectory()) throw new CodingError(400, 'WORKSPACE_MISSING', '工作区目录不存在');
    return { id: match.id, path: real, name: match.name || real };
  }

  /** 当前相对 base 的审阅状态（含统一 diff、numstat 与 digest）；已合并会话仍可查看审阅记录。 */
  getDiff(tenantId: string, id: string): ChangeState & { session: CodingSessionRow } {
    const session = this.getSession(tenantId, id);
    if (session.status === 'deleted') throw new CodingError(410, 'CODING_SESSION_CLOSED', '编码会话已删除');
    const state = computeChangeState(this.git, session);
    if (state.headSha !== session.headSha) {
      this.store.coding.updateSession(id, { headSha: state.headSha, updatedAt: Date.now() });
      session.headSha = state.headSha;
    }
    return { ...state, session };
  }

  private requireActive(tenantId: string, id: string): CodingSessionRow {
    const session = this.getSession(tenantId, id);
    if (session.status !== 'active') throw new CodingError(410, 'CODING_SESSION_CLOSED', '编码会话已关闭');
    return session;
  }

  private runningRound(sessionId: string): CodingRoundRow | undefined {
    return this.store.coding.listRounds(sessionId).find((round) => round.status === 'running');
  }

  private emitUpdated(tenantId: string, codingSessionId: string): void {
    this.kernel.bus.emit({ type: 'coding.updated', ts: Date.now(), data: { tenantId, codingSessionId } });
  }

  startRound(tenantId: string, id: string, input: StartRoundInput): CodingRoundRow {
    const session = this.requireActive(tenantId, id);
    const objective = textField(input.objective);
    if (!objective) throw new CodingError(400, 'OBJECTIVE_REQUIRED', '请填写本轮目标');
    if (objective.length > 2000) throw new CodingError(400, 'OBJECTIVE_TOO_LONG', '本轮目标过长（≤2000 字）');
    const running = this.runningRound(id);
    if (running) throw new CodingError(409, 'ROUND_RUNNING', '当前已有进行中的轮次，请先提交或放弃本轮');
    this.git.assertWorktree(session);
    const snapshot = this.git.commitIfDirty(session.worktreePath, 'chore(coding): snapshot leftover changes');
    if (snapshot && snapshot !== session.headSha) {
      this.store.coding.updateSession(id, { headSha: snapshot, updatedAt: Date.now() });
      session.headSha = snapshot;
    }
    const baseSha = this.git.headSha(session.worktreePath);
    const engineId = textField(input.engineId);
    const round = this.store.coding.createRound({
      id: `cr_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
      codingSessionId: id,
      tenantId,
      agent: engineId || 'host',
      objective,
      status: 'running',
      baseSha,
      filesChanged: 0,
      createdAt: Date.now(),
    });
    this.store.coding.updateSession(id, { headSha: baseSha, updatedAt: Date.now() });
    this.emitUpdated(tenantId, id);
    if (engineId) {
      const minutes = Math.min(30, Math.max(1, Math.floor(Number(input.timeoutMinutes) || 10)));
      const promise = this.runEngineRound(session, round, engineId, minutes).finally(() => this.roundPromises.delete(round.id));
      this.roundPromises.set(round.id, promise);
    }
    return round;
  }

  private async runEngineRound(
    session: CodingSessionRow,
    round: CodingRoundRow,
    engineId: string,
    minutes: number,
  ): Promise<CodingRoundRow> {
    const port = this.kernel.plugins.resolveService('service:local-engines') as LocalEnginePort | undefined;
    if (!port?.run) return this.failRunningRound(session, round, '本地引擎服务未就绪');
    try {
      const result = await port.run(engineId, {
        objective: round.objective,
        mode: 'write',
        workspace: session.worktreePath,
        timeoutMs: minutes * 60_000 + 5_000,
      });
      if (!result.ok) {
        this.rollbackWorktree(session.worktreePath, round.baseSha);
        return this.failRunningRound(session, round, result.error || `本地引擎执行失败（${result.failure || 'unknown'}）`);
      }
      return this.commitRound(session, round, result.answer?.trim().slice(0, 1000));
    } catch (error) {
      this.rollbackWorktree(session.worktreePath, round.baseSha);
      return this.failRunningRound(session, round, error instanceof Error ? error.message : String(error));
    }
  }

  private rollbackWorktree(worktree: string, baseSha: string): void {
    try {
      this.git.run(['-C', worktree, 'reset', '--hard', baseSha]);
      this.git.run(['-C', worktree, 'clean', '-fd']);
    } catch {
      /* best-effort */
    }
  }

  private failRunningRound(session: CodingSessionRow, round: CodingRoundRow, error: string): CodingRoundRow {
    const updated = this.store.coding.finishRound(round.id, { status: 'failed', error, finishedAt: Date.now() });
    this.emitUpdated(session.tenantId, session.id);
    return updated ?? { ...round, status: 'failed', error, finishedAt: Date.now() };
  }

  finishRound(tenantId: string, id: string, roundId: string, input: { summary?: string } = {}): CodingRoundRow {
    const session = this.requireActive(tenantId, id);
    const round = this.store.coding.getRound(roundId);
    if (!round || round.codingSessionId !== id || round.tenantId !== tenantId) {
      throw new CodingError(404, 'CODING_ROUND_NOT_FOUND', '编码轮次不存在');
    }
    if (round.status !== 'running') throw new CodingError(409, 'ROUND_NOT_RUNNING', '该轮次已经结束');
    if (this.roundPromises.has(roundId)) throw new CodingError(409, 'ROUND_ENGINE_RUNNING', '本地引擎仍在执行本轮，请等待完成');
    try {
      return this.commitRound(session, round, textField(input.summary));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.failRunningRound(session, round, message);
      if (error instanceof CodingError) throw error;
      throw new CodingError(500, 'ROUND_COMMIT_FAILED', message);
    }
  }

  private commitRound(session: CodingSessionRow, round: CodingRoundRow, summary?: string): CodingRoundRow {
    this.git.assertWorktree(session);
    const before = this.git.headSha(session.worktreePath);
    const dirty = !this.git.isClean(session.worktreePath);
    const head = dirty ? this.git.commitAll(session.worktreePath, round.objective) : before;
    if (head === round.baseSha) {
      const finished = this.store.coding.finishRound(round.id, {
        status: 'no_changes',
        headSha: head,
        filesChanged: 0,
        summary: summary || '本轮没有文件变更',
        finishedAt: Date.now(),
      });
      this.store.coding.updateSession(session.id, { headSha: head, updatedAt: Date.now() });
      this.emitUpdated(session.tenantId, session.id);
      return finished ?? { ...round, status: 'no_changes', headSha: head, finishedAt: Date.now() };
    }
    const liveSession = { ...session, headSha: head };
    const state = computeChangeState(this.git, liveSession);
    const finished = this.store.coding.finishRound(round.id, {
      status: 'completed',
      headSha: state.headSha,
      commitSha: state.headSha,
      changeId: state.changeId,
      digest: state.digest,
      filesChanged: state.filesChanged,
      summary: (summary || round.objective).slice(0, 1000),
      finishedAt: Date.now(),
    });
    this.store.coding.updateSession(session.id, { headSha: state.headSha, updatedAt: Date.now() });
    this.emitUpdated(session.tenantId, session.id);
    return finished ?? { ...round, status: 'completed', headSha: state.headSha, digest: state.digest };
  }

  cancelRound(tenantId: string, id: string, roundId: string): CodingRoundRow {
    const session = this.requireActive(tenantId, id);
    const round = this.store.coding.getRound(roundId);
    if (!round || round.codingSessionId !== id || round.tenantId !== tenantId) {
      throw new CodingError(404, 'CODING_ROUND_NOT_FOUND', '编码轮次不存在');
    }
    if (round.status !== 'running') throw new CodingError(409, 'ROUND_NOT_RUNNING', '该轮次已经结束');
    if (this.roundPromises.has(roundId)) throw new CodingError(409, 'ROUND_ENGINE_RUNNING', '本地引擎仍在执行本轮，无法取消');
    this.git.assertWorktree(session);
    this.rollbackWorktree(session.worktreePath, round.baseSha);
    const finished = this.store.coding.finishRound(roundId, {
      status: 'failed',
      error: '本轮已放弃',
      headSha: round.baseSha,
      finishedAt: Date.now(),
    });
    this.store.coding.updateSession(id, { headSha: round.baseSha, updatedAt: Date.now() });
    this.emitUpdated(tenantId, id);
    return finished ?? { ...round, status: 'failed', error: '本轮已放弃' };
  }

  /** 发起审批卡：push / pr / delete_branch / merge 均绑定当前 headSha + 全量 diff digest + branch。 */
  requestAction(tenantId: string, id: string, action: CodingAction, input: ActionInput = {}): { cardId: string; card: CardView } {
    const session = this.requireActive(tenantId, id);
    if (!isCodingAction(action)) throw new CodingError(400, 'INVALID_ACTION', '未知的编码动作');
    if (this.runningRound(id)) throw new CodingError(409, 'ROUND_RUNNING', '请先提交或放弃当前轮次再发起动作');
    const state = computeChangeState(this.git, session);
    if (state.dirtyFiles > 0) throw new CodingError(409, 'WORKTREE_DIRTY', '工作树有未提交变更，请先提交或放弃本轮');
    if (state.headSha !== session.headSha) this.store.coding.updateSession(id, { headSha: state.headSha, updatedAt: Date.now() });
    const { payload, cardCopy } = prepareCodingActionRequest(this.git, tenantId, session, state, action, input);
    const { cardId, decision } = this.cards.createApprovalCard({
      tenantId,
      title: cardCopy.title,
      body: cardCopy.body,
      payload: payload as unknown as Record<string, unknown>,
      codingSessionId: session.id,
      ...(session.chatSessionId ? { sessionId: session.chatSessionId } : {}),
    });
    this.trackAction(cardId, decision, payload, tenantId, id);
    const card = this.cards.get(tenantId, cardId);
    if (!card) throw new CodingError(500, 'CARD_NOT_PERSISTED', '审批卡片创建失败');
    return { cardId, card };
  }

  /** 清理会话：复述分支名确认后移除 worktree/分支并标记 deleted（运行中轮次拒绝）。 */
  cleanupSession(tenantId: string, id: string, confirmBranch: unknown): CodingSessionRow {
    const session = this.getSession(tenantId, id);
    return cleanupCodingSession(
      { git: this.git, store: this.store, emit: (updated) => this.emitUpdated(updated.tenantId, updated.id) },
      session,
      confirmBranch,
    );
  }

  /** 审批决策落地后执行动作并回写卡片终态；失败只标记 failed，不抛出未处理拒绝。 */
  private trackAction(cardId: string, decision: Promise<ApprovalCardDecision>, payload: ActionPayload, tenantId: string, id: string): void {
    const execution = decision
      .then(async (result) => {
        if (!result.approved) {
          this.emitUpdated(tenantId, id);
          return;
        }
        const outcome = await executeApprovedAction(payload, {
          git: this.git,
          store: this.store,
          vault: this.cards.getVault(),
          fetchImpl: this.fetchImpl,
        });
        this.cards.finalizeApprovalCard(cardId, outcome.status, outcome.result, outcome.error);
        this.emitUpdated(tenantId, id);
      })
      .catch((error: unknown) => {
        this.cards.finalizeApprovalCard(cardId, 'failed', undefined, error instanceof Error ? error.message : String(error));
        this.emitUpdated(tenantId, id);
      })
      .finally(() => this.actionPromises.delete(cardId));
    this.actionPromises.set(cardId, execution);
  }

  /** 测试/诊断：等待某轮本地引擎执行完成（返回最新轮次记录）。 */
  async waitRound(roundId: string): Promise<CodingRoundRow | undefined> {
    await this.roundPromises.get(roundId);
    return this.store.coding.getRound(roundId);
  }

  /** 测试/诊断：等待某张审批卡对应动作执行完成。 */
  async waitAction(cardId: string): Promise<CardView | undefined> {
    await this.actionPromises.get(cardId);
    const row = this.store.cards.get(cardId);
    if (!row) return undefined;
    return this.cards.get(row.tenantId, cardId);
  }
}

/** 供测试/调用方判断审批是否仍匹配（导出纯函数便于复用）。 */
export function isActionStillMatching(state: ChangeState, payload: ActionPayload): boolean {
  return matchesApprovedState(state, payload);
}
