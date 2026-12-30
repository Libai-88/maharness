/**
 * server/claude-import/service.ts —— Claude Code 资产受管导入（agents/commands）与外部 hooks 显式审批沙箱执行
 *
 * 安全铁律：
 *  - 绝不修改或删除用户 `.claude/` 源文件（导入后逐文件复核 SHA-256）；
 *  - `.claude/settings.json` 的 hooks 默认 externalShell + autoExecute=false，未经逐条显式批准绝不执行；
 *  - 批准后的外部命令若内容哈希变化须重新批准，执行走 runSandboxedProcess（L1 优先 + 环境密钥脱敏）。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Kernel } from '../../kernel';
import { runSandboxedProcess } from '../../sandbox/process-runner';
import { refreshChatPersonas } from '../http/chat-service';
import type { PersonaChatSource } from '../store/ports';
import { scanClaudeWorkspace, sha256Of, type ClaudeScanResult } from './sources';
import { BUILTIN_COMMAND_NAMES, isValidCommandName, renderArgumentTemplate, safeImportSlug } from './template';

type ImportStorePort = PersonaChatSource & {
  upsertPersona(input: { id: string; name: string; content: string; sortOrder: number; enabled?: number }): void;
};

interface ImportManifest {
  sources: Record<string, string>;
}

export interface ImportedCommandRecord {
  slug: string;
  name: string;
  description: string;
  argumentHint: string;
  template: string;
  enabled: boolean;
  sourceRel: string;
  sourceSha256: string;
}

export function importRootOf(dataDir: string): string {
  return join(dataDir, 'claude-import');
}

function readJsonFile<T>(file: string, fallback: T): T {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function writeJsonFile(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function loadManifest(dataDir: string): ImportManifest {
  return readJsonFile<ImportManifest>(join(importRootOf(dataDir), 'manifest.json'), { sources: {} });
}

function loadApprovedHashes(dataDir: string): Set<string> {
  return new Set(readJsonFile<string[]>(join(importRootOf(dataDir), 'approved-hooks.json'), []));
}

/** 扫描工作区并附带与已导入副本的差异状态、hooks 批准状态。 */
export function previewClaudeImport(workspaceDir: string, dataDir: string): ClaudeScanResult {
  return scanClaudeWorkspace(workspaceDir, loadManifest(dataDir).sources, loadApprovedHashes(dataDir));
}

/** 命令记录文件名与斜杠命令名分离：文件名用 slug 防穿越，斜杠命令名保证合法。 */
function commandFileName(slug: string): string {
  return `${slug}.json`;
}

export function listImportedCommands(dataDir: string): ImportedCommandRecord[] {
  const dir = join(importRootOf(dataDir), 'commands');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => readJsonFile<ImportedCommandRecord | null>(join(dir, f), null))
    .filter((r): r is ImportedCommandRecord => !!r && r.enabled && isValidCommandName(r.name));
}

/** 命中已导入命令时渲染为提示词文本，由主对话链路发送（不弹系统消息）。 */
export function renderImportedCommand(dataDir: string, name: string, args: string): string | null {
  const hit = listImportedCommands(dataDir).find((c) => c.name === name);
  return hit ? renderArgumentTemplate(hit.template, args) : null;
}

function importOneAgent(
  dataDir: string,
  store: ImportStorePort,
  workspace: string,
  agent: ClaudeScanResult['agents'][number],
  sortOrder: number,
): string {
  writeJsonFile(join(importRootOf(dataDir), 'agents', `${agent.slug}.json`), {
    ...agent,
    sourceWorkspace: workspace,
    importedAt: new Date().toISOString(),
  });
  const personaId = `claude-agent-${agent.slug}`;
  store.upsertPersona({
    id: personaId,
    name: `Claude: ${agent.name}`.slice(0, 100),
    content: agent.body || `（导入自 ${agent.sourceRel}，正文为空）`,
    sortOrder,
    enabled: 0, // 默认停用，需用户在「人设」中显式启用，避免静默改写系统提示
  });
  return personaId;
}

function resolveCommandName(templateName: string, slug: string): string {
  const direct = isValidCommandName(templateName) && !BUILTIN_COMMAND_NAMES.has(templateName) ? templateName : '';
  if (direct) return direct;
  const withPrefix = `c-${slug}`.replace(/[^a-z0-9_-]/g, '');
  return isValidCommandName(withPrefix) && !BUILTIN_COMMAND_NAMES.has(withPrefix) ? withPrefix : 'claude-imported';
}

function importOneCommand(dataDir: string, cmd: ClaudeScanResult['commands'][number]): string {
  const name = resolveCommandName(cmd.name, cmd.slug);
  const record: ImportedCommandRecord = {
    slug: cmd.slug,
    name,
    description: cmd.description,
    argumentHint: cmd.argumentHint,
    template: cmd.template,
    enabled: true,
    sourceRel: cmd.sourceRel,
    sourceSha256: cmd.sha256,
  };
  writeJsonFile(join(importRootOf(dataDir), 'commands', commandFileName(cmd.slug)), record);
  return name;
}

export interface ImportResult {
  agentsImported: string[];
  commandsImported: string[];
  personaIds: string[];
  sourceHashesUnchanged: boolean;
  sourceRelHashBefore: Record<string, string>;
  sourceRelHashAfter: Record<string, string>;
}

/** 导入所选（缺省全部）agents 与 commands；同步 manifest 并核验源文件哈希前后完全一致。 */
export function importClaudeAssets(opts: {
  workspaceDir: string;
  dataDir: string;
  store: ImportStorePort;
  kernel?: Kernel;
  agentSlugs?: string[];
  commandSlugs?: string[];
}): ImportResult {
  const { workspaceDir, dataDir, store, kernel } = opts;
  const scan = previewClaudeImport(workspaceDir, dataDir);
  const agents = opts.agentSlugs ? scan.agents.filter((a) => opts.agentSlugs?.includes(a.slug)) : scan.agents;
  const commands = opts.commandSlugs ? scan.commands.filter((c) => opts.commandSlugs?.includes(c.slug)) : scan.commands;
  const sourceRelHashBefore: Record<string, string> = {};
  for (const item of [...agents, ...commands])
    sourceRelHashBefore[item.sourceRel] = sha256Of(readFileSync(join(workspaceDir, item.sourceRel), 'utf8'));

  const personaIds: string[] = [];
  const personaBase = store.listPersonas().length;
  agents.forEach((agent, idx) => {
    if (!agent.body.trim()) return;
    personaIds.push(importOneAgent(dataDir, store, workspaceDir, agent, personaBase + idx));
  });
  const agentsImported = agents.filter((a) => a.body.trim()).map((a) => a.slug);
  const commandsImported = commands.map((c) => importOneCommand(dataDir, c));

  const manifest = loadManifest(dataDir);
  for (const item of [...agents, ...commands]) manifest.sources[item.sourceRel] = item.sha256;
  writeJsonFile(join(importRootOf(dataDir), 'manifest.json'), manifest);
  if (kernel) refreshChatPersonas(kernel, store);

  const sourceRelHashAfter: Record<string, string> = {};
  for (const rel of Object.keys(sourceRelHashBefore)) sourceRelHashAfter[rel] = sha256Of(readFileSync(join(workspaceDir, rel), 'utf8'));
  const sourceHashesUnchanged = Object.keys(sourceRelHashBefore).every((k) => sourceRelHashBefore[k] === sourceRelHashAfter[k]);
  return { agentsImported, commandsImported, personaIds, sourceHashesUnchanged, sourceRelHashBefore, sourceRelHashAfter };
}

/** 逐条显式批准 hook（仅登记批准哈希，绝不立即自动执行）。 */
export function approveClaudeHook(
  workspaceDir: string,
  dataDir: string,
  hookId: string,
): { ok: boolean; command?: string; error?: string } {
  const scan = previewClaudeImport(workspaceDir, dataDir);
  const hit = scan.hooks.find((h) => h.id === hookId);
  if (!hit) return { ok: false, error: '未找到该 hook 或 settings.json 已变更，请重新扫描预览' };
  const hashes = loadApprovedHashes(dataDir);
  hashes.add(hit.sha256);
  writeJsonFile(join(importRootOf(dataDir), 'approved-hooks.json'), [...hashes]);
  return { ok: true, command: hit.command };
}

function scrubbedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['PATH', 'SystemRoot', 'windir', 'TEMP', 'TMP', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'COMSPEC', 'PATHEXT', 'LANG']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

/** 执行已批准的 hook：命令哈希必须与批准时一致，且在沙箱进程与脱敏环境下运行。 */
export async function runApprovedClaudeHook(opts: {
  workspaceDir: string;
  dataDir: string;
  hookId: string;
  timeoutMs?: number;
}): Promise<{ ok: boolean; exitCode: number; stdout: string; stderr: string; sandboxLevel: string; error?: string }> {
  const hashes = loadApprovedHashes(opts.dataDir);
  const scan = previewClaudeImport(opts.workspaceDir, opts.dataDir);
  const hit = scan.hooks.find((h) => h.id === opts.hookId);
  if (!hit) return { ok: false, exitCode: -1, stdout: '', stderr: '', sandboxLevel: 'none', error: 'hook 不存在' };
  if (!hit.approved || !hashes.has(hit.sha256)) {
    return {
      ok: false,
      exitCode: -1,
      stdout: '',
      stderr: '',
      sandboxLevel: 'none',
      error: '外部 shell hook 未经显式批准或内容已变更，拒绝执行',
    };
  }
  const shell = process.platform === 'win32' ? process.env.ComSpec || 'cmd.exe' : '/bin/sh';
  const argv = process.platform === 'win32' ? ['/d', '/s', '/c', hit.command] : ['-c', hit.command];
  const res = await runSandboxedProcess({
    command: shell,
    argv,
    cwd: opts.workspaceDir,
    timeoutMs: opts.timeoutMs ?? 30_000,
    level: 'L1',
    envMode: 'scrub-secrets',
    legacyEnv: scrubbedEnv,
    maxStdoutChars: 32_000,
    maxStderrChars: 16_000,
  });
  return { ok: res.code === 0, exitCode: res.code, stdout: res.stdout, stderr: res.stderr, sandboxLevel: res.sandboxLevel };
}

/** 供 UI 列出受管 agents 元数据（不含完整正文全文也可单独查询）。 */
export function listImportedAgents(
  dataDir: string,
): Array<{ slug: string; name: string; description: string; tools: string[]; model: string }> {
  const dir = join(importRootOf(dataDir), 'agents');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) =>
      readJsonFile<{ slug: string; name: string; description?: string; tools?: string[]; model?: string } | null>(join(dir, f), null),
    )
    .filter((r): r is NonNullable<typeof r> => !!r)
    .map((r) => ({ slug: r.slug, name: r.name, description: r.description ?? '', tools: r.tools ?? [], model: r.model ?? '' }));
}

export { safeImportSlug };
