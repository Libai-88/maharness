import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const serverRoot = fileURLToPath(new URL('../', import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name === 'test-results' || entry.name === 'tests') return [];
    const full = join(dir, entry.name);
    return entry.isDirectory() ? files(full) : entry.isFile() && entry.name.endsWith('.ts') ? [full] : [];
  });
}

const ALLOWED_ADAPTERS = [
  'host/adapters/chat.ts',
  'host/adapters/document.ts',
  'host/adapters/goal-plan.ts',
  'host/adapters/items.ts',
  'host/adapters/mcp.ts',
  'host/adapters/memory.ts',
  'host/adapters/skills.ts',
  'host/adapters/terminal.ts',
];

test('server reaches core only through explicit host adapters', () => {
  const allowed = new Set(ALLOWED_ADAPTERS);
  for (const file of files(serverRoot)) {
    const rel = relative(serverRoot, file).replaceAll('\\', '/');
    if (allowed.has(rel)) continue;
    const tree = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (ts.isStringLiteral(node) && /^(?:\.\.\/)+core\//.test(node.text)) {
        assert.fail(`${rel} imports core directly: ${node.text}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(tree);
  }
});

test('host adapters are the only server files allowed to import core internals', () => {
  const adapters = files(join(serverRoot, 'host', 'adapters'));
  assert.deepEqual(adapters.map((file) => relative(serverRoot, file).replaceAll('\\', '/')).sort(), [...ALLOWED_ADAPTERS].sort());
});

// 顶层归属门禁：新增服务默认放入 http / usecases / run / store / routes / services，
// 不再往 server/ 顶层堆文件；存量兼容文件只减不增（架构审计 P2 / S7）。
const TOP_LEVEL_ALLOWLIST = [
  'api-contract-lsp.ts',
  'api-contract-sandbox.ts',
  'api-contract.ts',
  'approval-recovery.ts',
  'automation-alerts.ts',
  'automation-bundle.ts',
  'automation-errors.ts',
  'automation-idempotency.ts',
  'automation-portability.ts',
  'automation-resilience.ts',
  'automation-schedule.ts',
  'automation-tools.ts',
  'automation-trigger.ts',
  'automations.ts',
  'cancel-observability.ts',
  'capabilities.ts',
  'client-tracker.ts',
  'context.ts',
  'db-maintenance.ts',
  'db-schema.ts',
  'db.ts',
  'deploy-mode.ts',
  'experience-error.ts',
  'experience-store.ts',
  'experience.ts',
  'framework-changes.ts',
  'index.ts',
  'lifecycle.ts',
  'materials.ts',
  'message-cursor.ts',
  'model-cost-estimator.ts',
  'model-tool-capabilities.ts',
  'model-tool-check.ts',
  'provider-key-probe.ts',
  'review-rubric.ts',
  'run-history-archive.ts',
  'run-service.ts',
  'run-store.ts',
  'run-types.ts',
  'runtime-context.ts',
  'schedule-store.ts',
  'scheduler.ts',
  'secrets.ts',
  'security-policy.ts',
  'seed-defaults.ts',
  'session-archive.ts',
  'session-cursor.ts',
  'session-lineage.ts',
  'skills-import.ts',
  'skills-install-review.ts',
  'skills-market.ts',
  'tenant-backup-archive.ts',
  'tenant-backup-scheduler.ts',
  'tenant-backup.ts',
  'tenant-limits.ts',
  'tenant-quota.ts',
  'tenant-workspace.ts',
  'ui-static.ts',
  'workbench-governance.ts',
  'workbench-templates.ts',
  'workspace-path.ts',
];

test('server top-level files stay within the frozen allowlist', () => {
  const top = readdirSync(serverRoot, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => entry.name)
    .sort();
  assert.deepEqual(
    top,
    [...TOP_LEVEL_ALLOWLIST].sort(),
    'server/ 顶层新增文件请归位到 http/ usecases/ run/ store/ routes/；如确需调整存量清单，请同步 docs/ARCHITECTURE.md 的归属表',
  );
});
