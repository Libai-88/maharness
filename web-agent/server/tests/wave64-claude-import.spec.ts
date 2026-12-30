import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderArgumentTemplate, safeImportSlug } from '../claude-import/template';
import { previewClaudeImport, runApprovedClaudeHook } from '../claude-import/service';

const tmp = mkdtempSync(join(tmpdir(), 'mh-w64-claude-'));
const dataDir = join(tmp, 'data');
const pluginsDir = join(tmp, 'plugins');
const workspaceDir = join(tmp, 'project');
const outsideDir = join(tmp, 'outside-secret');
const markerFile = join(tmp, 'hook-marker.txt');
mkdirSync(join(workspaceDir, '.claude', 'agents'), { recursive: true });
mkdirSync(join(workspaceDir, '.claude', 'commands'), { recursive: true });
mkdirSync(outsideDir, { recursive: true });
mkdirSync(pluginsDir, { recursive: true });

const agentMd = `---
name: Code Reviewer
description: 严格代码审查
tools: Read, Grep, Bash
model: sonnet
---
你是资深审查员，请逐行检查缺陷。`;
const cmdMd = `---
name: review-pr
description: 审查指定 PR
argument-hint: <pr号>
---
请审查 PR $ARGUMENTS（编号 $1）并给出结论。`;
const helpCmdMd = `---
name: help
---
自定义帮助模板 $ARGUMENTS`;

writeFileSync(join(workspaceDir, '.claude', 'agents', 'reviewer.md'), agentMd);
writeFileSync(join(workspaceDir, '.claude', 'commands', 'review-pr.md'), cmdMd);
writeFileSync(join(workspaceDir, '.claude', 'commands', 'help.md'), helpCmdMd);
const posixMarker = markerFile.replace(/\\/g, '/');
const hookHelper = join(tmp, 'hook-helper.cjs').replace(/\\/g, '/');
writeFileSync(hookHelper, "require('node:fs').writeFileSync(process.argv[2], 'ran');\n");
const hookCmd = `node ${hookHelper} ${posixMarker}`;
writeFileSync(
  join(workspaceDir, '.claude', 'settings.json'),
  JSON.stringify({
    hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: hookCmd }] }] },
  }),
);

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const p = (s.address() as { port: number }).port;
  await new Promise<void>((r) => s.close(() => r()));
  return p;
}
const port = await freePort();
Object.assign(process.env, {
  AGENT_ROOT: join(import.meta.dirname, '..', '..'),
  PORT: String(port),
  AGENT_DATA_DIR: dataDir,
  AGENT_USER_PLUGINS_DIR: pluginsDir,
  SANDBOX_ROOT: workspaceDir,
  MAHARNESS_SECRET_KEY_ACL: '0',
  AGENT_ALLOW_PRIVATE_URLS: '1',
});

const { startServer } = await import('../index');
const base = `http://127.0.0.1:${port}`;
let started: Awaited<ReturnType<typeof startServer>> | undefined;

before(async () => {
  started = await startServer();
});
after(async () => {
  started?.server.close();
  started?.closeEnvWatcher();
  await started?.runs.shutdown();
  started?.store.close();
  try {
    await started?.kernel.stop();
  } catch {
    /* 清理忽略 */
  }
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('Wave 6.4 Claude Code 导入器', () => {
  test('模板参数展开与 slug 安全边界', () => {
    assert.equal(renderArgumentTemplate('审查 $1 和 $2', '"src/a.ts" src/b.ts'), '审查 src/a.ts 和 src/b.ts');
    assert.equal(renderArgumentTemplate('全部参数：$ARGUMENTS', 'a b c'), '全部参数：a b c');
    assert.ok(renderArgumentTemplate('无占位模板', '补充上下文').includes('补充上下文'));
    assert.equal(safeImportSlug('../../etc/passwd', 'fallback'), 'etc-passwd');
    assert.ok(!safeImportSlug('中文标题', 'fallback').includes('..'));
  });

  test('纯扫描只读解析 frontmatter（逗号分隔 tools）与 hooks 默认未批准', () => {
    const scan = previewClaudeImport(workspaceDir, dataDir);
    assert.equal(scan.agents[0]?.name, 'Code Reviewer');
    assert.deepEqual(scan.agents[0]?.tools, ['Read', 'Grep', 'Bash']);
    assert.equal(scan.agents[0]?.model, 'sonnet');
    assert.equal(scan.commands.length, 2);
    assert.equal(scan.hooks.length, 1);
    assert.equal(scan.hooks[0]?.autoExecute, false);
    assert.equal(scan.hooks[0]?.approved, false);
    assert.equal(existsSync(markerFile), false, '仅扫描绝不执行外部 hook');
  });

  test('HTTP 路由：未登记目录拒绝，已登记工作区可预览与导入，persona 默认停用且源哈希不变', async () => {
    const bad = await fetch(`${base}/api/claude-import/preview?workspace=${encodeURIComponent(outsideDir)}`);
    assert.equal(bad.status, 400, '未登记工作区路径必须拒绝防任意扫描');

    const wsParam = `workspace=${encodeURIComponent(workspaceDir)}`;
    const prev = (await (await fetch(`${base}/api/claude-import/preview?${wsParam}`)).json()) as {
      ok: boolean;
      scan: { agents: unknown[] };
    };
    assert.equal(prev.ok, true);
    assert.equal(prev.scan.agents.length, 1);

    const imported = (await (
      await fetch(`${base}/api/claude-import/import`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspace: workspaceDir }),
      })
    ).json()) as { ok: boolean; result: { personaIds: string[]; sourceHashesUnchanged: boolean } };
    assert.equal(imported.ok, true);
    assert.equal(imported.result.sourceHashesUnchanged, true);
    assert.equal(imported.result.personaIds.length, 1);
    const persona = started?.store.listPersonas().find((p) => p.id === imported.result.personaIds[0]) as { enabled?: number } | undefined;
    assert.ok(persona, 'persona 应写入本地 personas 表');
    assert.equal(persona?.enabled, 0, '导入的子代理 persona 必须默认停用，不静默改全局提示词');
  });

  test('导入命令出现在命令列表并经 /api/commands 渲染为 send_prompt 文本，内置名冲突加前缀', async () => {
    const list = (await (await fetch(`${base}/api/commands/list`)).json()) as { commands: Array<{ name: string; source?: string }> };
    const names = list.commands.map((c) => c.name);
    assert.ok(names.includes('review-pr'), `导入命令应在命令列表中：${names.join(',')}`);
    assert.ok(!names.includes('help') || names.includes('c-help'), '与内置 help 冲突的命令名不得直接覆盖内置 help');

    const r = (await (
      await fetch(`${base}/api/commands`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ input: '/review-pr 1042 --fast' }),
      })
    ).json()) as { ok: boolean; type: string; data: { action: string; text: string } };
    assert.equal(r.ok, true);
    assert.equal(r.type, 'action');
    assert.equal(r.data.action, 'send_prompt');
    assert.ok(r.data.text.includes('1042 --fast'), `占位符应替换为实参：${r.data.text}`);
    assert.ok(r.data.text.includes('编号 1042'), `位置参数 $1 应正确替换：${r.data.text}`);
  });

  test('外部 hook：未批准拒绝执行，批准仅登记哈希，沙箱试运行成功且命令篡改后失效', async () => {
    const hookId = previewClaudeImport(workspaceDir, dataDir).hooks[0]?.id as string;
    const unapproved = await runApprovedClaudeHook({ workspaceDir, dataDir, hookId });
    assert.equal(unapproved.ok, false);
    assert.equal(existsSync(markerFile), false);

    const approveRes = (await (
      await fetch(`${base}/api/claude-import/hooks/approve`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspace: workspaceDir, hookId }),
      })
    ).json()) as { ok: boolean };
    assert.equal(approveRes.ok, true);
    assert.equal(existsSync(markerFile), false, '批准动作本身不得立即执行外部命令');

    const ran = await runApprovedClaudeHook({ workspaceDir, dataDir, hookId, timeoutMs: 30_000 });
    assert.equal(ran.ok, true, `沙箱执行应成功：${ran.stderr || ran.error}`);
    assert.equal(existsSync(markerFile), true);

    // 篡改 settings.json 中的 hook 命令：旧哈希不应匹配新命令
    writeFileSync(
      join(workspaceDir, '.claude', 'settings.json'),
      JSON.stringify({
        hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: `${hookCmd} & echo tampered` }] }] },
      }),
    );
    rmSync(markerFile, { force: true });
    const afterTamper = await runApprovedClaudeHook({ workspaceDir, dataDir, hookId });
    assert.equal(afterTamper.ok, false, '命令被篡改后旧批准哈希不得放行新命令');
    assert.equal(existsSync(markerFile), false);
  });
});
