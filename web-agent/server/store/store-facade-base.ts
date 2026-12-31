/** server/store/store-facade-base.ts —— Store 纯仓储薄委托基类（ADR 0007） */
import type Database from 'better-sqlite3';
import type { PersonaRow, ProviderRow, StoreKeyStatus } from '../db-schema';
import { SqlitePersonaRepo } from './sqlite/personas';
import { SqliteApiTokenRepo } from './sqlite/api-tokens';
import { SqliteApprovalRepo } from './sqlite/approvals-repo';
import { SqliteWorkspaceRepo } from './sqlite/workspaces';
import { SqliteCheckpointRepo, type CheckpointStep } from './sqlite/checkpoints';
import { ProviderKeyVault } from './sqlite/key-vault';

export abstract class StoreFacadeBase {
  protected keyVault!: ProviderKeyVault;
  protected checkpointRetentionMs = 0;
  protected personaRepo!: SqlitePersonaRepo;
  protected apiTokenRepo!: SqliteApiTokenRepo;
  protected approvalRepo!: SqliteApprovalRepo;
  protected workspaceRepo!: SqliteWorkspaceRepo;
  protected checkpointRepo!: SqliteCheckpointRepo;

  abstract listProviders(): ProviderRow[];

  protected initFacadeRepos(db: Database.Database): void {
    this.personaRepo = new SqlitePersonaRepo(db);
    this.apiTokenRepo = new SqliteApiTokenRepo(db);
    this.approvalRepo = new SqliteApprovalRepo(db);
    this.workspaceRepo = new SqliteWorkspaceRepo(db);
    this.checkpointRepo = new SqliteCheckpointRepo(db, () => this.checkpointRetentionMs);
  }

  isKeyBroken(id: string): boolean {
    return this.keyVault.isKeyBroken(id);
  }

  keyStatus(): StoreKeyStatus {
    return this.keyVault.keyStatus(this.listProviders());
  }

  listPersonas(): PersonaRow[] {
    return this.personaRepo.listPersonas();
  }

  getPersona(id: string): PersonaRow | undefined {
    return this.personaRepo.getPersona(id);
  }

  upsertPersona(p: Parameters<SqlitePersonaRepo['upsertPersona']>[0]): void {
    this.personaRepo.upsertPersona(p);
  }

  deletePersona(id: string): void {
    this.personaRepo.deletePersona(id);
  }

  createApiToken(input: Parameters<SqliteApiTokenRepo['createApiToken']>[0]) {
    return this.apiTokenRepo.createApiToken(input);
  }

  findApiToken(token: string) {
    return this.apiTokenRepo.findApiToken(token);
  }

  listApiTokens(tenantId?: string) {
    return this.apiTokenRepo.listApiTokens(tenantId);
  }

  revokeApiToken(id: string): boolean {
    return this.apiTokenRepo.revokeApiToken(id);
  }

  saveApprovalRequest(input: Parameters<SqliteApprovalRepo['saveApprovalRequest']>[0]): void {
    this.approvalRepo.saveApprovalRequest(input);
  }

  decideApprovalRequest(id: string, decision: Parameters<SqliteApprovalRepo['decideApprovalRequest']>[1], reason?: string): void {
    this.approvalRepo.decideApprovalRequest(id, decision, reason);
  }

  expireOrphanedApprovalRequests(now = Date.now()) {
    return this.approvalRepo.expireOrphanedApprovalRequests(now);
  }

  listApprovalRequests(tenantId: string, sessionId?: string) {
    return this.approvalRepo.listApprovalRequests(tenantId, sessionId);
  }

  listWorkspaces() {
    return this.workspaceRepo.listWorkspaces();
  }

  addWorkspace(path: string, name?: string) {
    return this.workspaceRepo.addWorkspace(path, name);
  }

  countSessionsForWorkspace(workspaceId: string): number {
    return this.workspaceRepo.countSessionsForWorkspace(workspaceId);
  }

  removeWorkspace(id: string, force = false): boolean {
    return this.workspaceRepo.removeWorkspace(id, force);
  }

  setCheckpointRetentionMs(value: number): void {
    if (Number.isFinite(value)) this.checkpointRetentionMs = Math.max(60_000, Math.floor(value));
  }

  saveCheckpoint(
    sessionId: string,
    turn: number,
    history: Parameters<SqliteCheckpointRepo['saveCheckpoint']>[2],
    runId?: string,
    task?: Parameters<SqliteCheckpointRepo['saveCheckpoint']>[4],
    toolResults?: Parameters<SqliteCheckpointRepo['saveCheckpoint']>[5],
    costUsd?: number,
    step?: CheckpointStep,
  ): void {
    this.checkpointRepo.saveCheckpoint(sessionId, turn, history, runId, task, toolResults, costUsd, step);
  }

  loadCheckpoint(sessionId: string) {
    return this.checkpointRepo.loadCheckpoint(sessionId);
  }

  clearCheckpoint(sessionId: string): void {
    this.checkpointRepo.clearCheckpoint(sessionId);
  }

  peekToolEffect(runId: string, effectKey: string) {
    return this.checkpointRepo.peekToolEffect(runId, effectKey);
  }

  releaseToolEffect(runId: string, effectKey: string): void {
    this.checkpointRepo.releaseToolEffect(runId, effectKey);
  }

  claimToolEffect(runId: string, effectKey: string) {
    return this.checkpointRepo.claimToolEffect(runId, effectKey);
  }

  completeToolEffect(runId: string, effectKey: string, result: Parameters<SqliteCheckpointRepo['completeToolEffect']>[2]): void {
    this.checkpointRepo.completeToolEffect(runId, effectKey, result);
  }

  hasPendingToolEffects(runId: string): boolean {
    return this.checkpointRepo.hasPendingToolEffects(runId);
  }
}
