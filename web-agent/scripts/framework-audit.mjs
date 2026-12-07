#!/usr/bin/env node
/**
 * 框架边界审计（框架宪章的执行底座）。
 *
 * 复杂度门禁只能回答“文件大不大”，不能回答“这个文件该不该在 kernel”。
 * 本脚本把三个概念的边界变成可重复计量的数字：
 *   - 内核体量与 SDK 面：kernel 文件/行数、plugin-sdk 导出的模块数、core 的 SDK 进口数；
 *   - 宿主端口：ChatService 成员数、host ports 方法数；
 *   - 死领域残留：已下线的 organization / workOrder / teamCycle 字段与表；
 *   - 文档口径：README/ARCHITECTURE/AI-NATIVE/HANDOFF 是否还在说已不存在的东西。
 *
 * 基线只降不升：新增边界成本必须显式改基线并写进 ADR，而不是悄悄增长。
 *
 * 用法：
 *   node scripts/framework-audit.mjs                 # 打印报告
 *   node scripts/framework-audit.mjs --json          # 机器可读
 *   node scripts/framework-audit.mjs --check         # CI 校验（超出基线即失败）
 *   node scripts/framework-audit.mjs --update-baseline
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const BASELINE_PATH = resolve(ROOT, '../plan/framework-baseline.json');
const SKIP_DIRS = new Set(['node_modules', 'dist', 'vendor', 'data', 'build', 'coverage', 'generated', 'test-results']);
const SOURCE_RE = /\.(ts|tsx|mts)$/;
const TEST_RE = /\.(spec|test|bench)\.(ts|tsx|mts)$/;
const SNAPSHOT_RE = /@[0-9a-f]{8,}$/;

const args = process.argv.slice(2);
const jsonMode = args.includes('--json');
const checkMode = args.includes('--check');
const updateBaseline = args.includes('--update-baseline');

function collect(dir, out = []) {
  const abs = join(ROOT, dir);
  if (!existsSync(abs)) return out;
  for (const entry of readdirSync(abs)) {
    if (SKIP_DIRS.has(entry) || entry.startsWith('.')) continue;
    const full = join(abs, entry);
    const info = statSync(full);
    if (info.isDirectory()) {
      if (SNAPSHOT_RE.test(entry) || entry === 'tests' || entry === '__tests__') continue;
      collect(relative(ROOT, full), out);
      continue;
    }
    if (!SOURCE_RE.test(entry) || entry.endsWith('.d.ts') || TEST_RE.test(entry)) continue;
    out.push(full);
  }
  return out;
}

function lineCount(file) {
  const text = readFileSync(file, 'utf8');
  if (!text) return 0;
  return text.split(/\r?\n/).length - (text.endsWith('\n') ? 1 : 0);
}

function areaMetrics(dir) {
  const files = collect(dir);
  return {
    files: files.length,
    lines: files.reduce((sum, file) => sum + lineCount(file), 0),
  };
}

function read(file) {
  const abs = join(ROOT, file);
  return existsSync(abs) ? readFileSync(abs, 'utf8') : '';
}

function countMatches(text, regex) {
  return [...text.matchAll(regex)].length;
}

function uniqueMatches(text, regex) {
  return [...new Set([...text.matchAll(regex)].map((match) => match[1]))];
}

function interfaceBody(file, name) {
  const text = read(file);
  const marker = `export interface ${name} {`;
  const start = text.indexOf(marker);
  if (start < 0) return '';
  let depth = 0;
  for (let index = start + marker.length - 1; index < text.length; index += 1) {
    if (text[index] === '{') depth += 1;
    if (text[index] === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start + marker.length, index);
    }
  }
  return '';
}

/** 只数接口顶层的成员，忽略返回对象里的嵌套字段。 */
function topLevelMembers(block) {
  const members = [];
  let depth = 0;
  let parenDepth = 0;
  for (const line of block.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (depth === 0 && parenDepth === 0 && trimmed && !trimmed.startsWith('//') && !trimmed.startsWith('*')) {
      const name = trimmed.match(/^(?:readonly\s+)?([A-Za-z_$][\w$]*)\??\s*[:(]/)?.[1];
      if (name) members.push(name);
    }
    depth += countMatches(line, /\{/g) - countMatches(line, /\}/g);
    parenDepth += countMatches(line, /\(/g) - countMatches(line, /\)/g);
  }
  return [...new Set(members)];
}

function typeAliasBody(file, name) {
  const text = read(file);
  const start = text.indexOf(`export type ${name} =`);
  if (start < 0) return '';
  return text.slice(start, text.indexOf(';', start));
}

function pickMembers(block) {
  return uniqueMatches(block, /'([^']+)'/g);
}

const kernel = areaMetrics('kernel');
const core = areaMetrics('core');
const server = areaMetrics('server');
const ui = areaMetrics('ui/src');
const plugins = areaMetrics('plugins');

function exportStats(file) {
  const text = read(file);
  return {
    exportStatements: text.split(/\r?\n/).filter((line) => /^export\s+(?:type\s+)?(?:\*|\{)/.test(line.trim())).length,
    exportModules: uniqueMatches(text, /export\s+(?:type\s+)?(?:\*|\{[\s\S]*?\})\s+from\s+['"]([^'"]+)['"]/g),
  };
}

const publicApi = exportStats('kernel/plugin-api.ts');
const coreSdk = exportStats('kernel/core-sdk.ts');
const legacySdk = exportStats('kernel/plugin-sdk.ts');

const coreFiles = collect('core');
const pluginFiles = collect('plugins');
const coreSdkImporters = coreFiles.filter((file) => readFileSync(file, 'utf8').includes('kernel/core-sdk')).length;
const coreSdkFlatImporters = coreFiles.filter((file) =>
  /from\s+['"][^'"]*kernel\/core-sdk(?:\.ts)?['"]/.test(readFileSync(file, 'utf8')),
).length;
const pluginApiImporters = pluginFiles.filter((file) => readFileSync(file, 'utf8').includes('kernel/plugin-api')).length;
const legacySdkImporters = [...coreFiles, ...pluginFiles].filter((file) => readFileSync(file, 'utf8').includes('kernel/plugin-sdk')).length;

const chatRuntimeBody = interfaceBody('server/http/chat-service.ts', 'ChatRuntimePort');
const chatRuntimeMembers = topLevelMembers(chatRuntimeBody);
const chatAdminBody = interfaceBody('server/http/chat-service.ts', 'ChatAdminPort');
const chatAdminMembers = topLevelMembers(chatAdminBody);

const experienceReviewRead = pickMembers(typeAliasBody('server/host/ports.ts', 'ExperienceReviewReadPort'));
const experienceReviewWrite = pickMembers(typeAliasBody('server/host/ports.ts', 'ExperienceReviewWritePort'));
const experienceFindings = pickMembers(typeAliasBody('server/host/ports.ts', 'ExperienceFindingPort'));
const automationRead = pickMembers(typeAliasBody('server/host/ports.ts', 'AutomationReadPort'));
const automationWrite = pickMembers(typeAliasBody('server/host/ports.ts', 'AutomationWritePort'));
const automationRun = pickMembers(typeAliasBody('server/host/ports.ts', 'AutomationRunPort'));

const stalePattern = /\b(?:workOrderId|assignmentContractId|organizationRoleId|teamCycleId)\b|organization_[a-z0-9_]+/g;
// db.ts 为已发布迁移保留一张 replay 兼容表；它不是领域读写者，单独按 schema 债务统计。
const legacySchemaCompat = new Set(['server/db.ts']);
const staleDomain = {};
for (const area of ['kernel', 'core', 'server', 'ui', 'plugins']) {
  const dir = area === 'ui' ? 'ui/src' : area;
  staleDomain[area] = collect(dir).reduce((sum, file) => {
    const rel = relative(ROOT, file).split(sep).join('/');
    const text = legacySchemaCompat.has(rel)
      ? readFileSync(file, 'utf8').replaceAll('organization_society_tasks_v1', '')
      : readFileSync(file, 'utf8');
    return sum + countMatches(text, stalePattern);
  }, 0);
}
const staleDomainTotal = Object.values(staleDomain).reduce((sum, value) => sum + value, 0);

const organizationTables = uniqueMatches(
  read('server/migrations/001_v15_baseline.sql'),
  /CREATE TABLE IF NOT EXISTS (organization_[a-z0-9_]+)/g,
).length;

const complexity = existsSync(resolve(ROOT, '../plan/complexity-baseline.json'))
  ? Object.keys(JSON.parse(readFileSync(resolve(ROOT, '../plan/complexity-baseline.json'), 'utf8'))).length
  : 0;

const readme = read('README.md');
const rootReadme = read('../README.md');
const architecture = read('docs/ARCHITECTURE.md');
const aiNative = read('docs/AI-NATIVE-V2.md');
const handoff = read('../HANDOFF.md');
const docOverclaims = [
  ['web-agent README 仍用「薄内核」', /薄内核/.test(readme)],
  ['web-agent README 仍用「万物都是插件」', /万物都是插件/.test(readme)],
  ['根 README 仍用「薄内核」', /薄内核/.test(rootReadme)],
  ['根 README 仍用「万物都是插件」', /万物都是插件/.test(rootReadme)],
  ['ARCHITECTURE 仍链接不存在的 AI-SOCIETY.md', /\(AI-SOCIETY\.md\)/.test(architecture)],
  ['ARCHITECTURE 仍链接不存在的 AI-ORGANIZATION.md', /\(AI-ORGANIZATION\.md\)/.test(architecture)],
  ['AI-NATIVE 仍写 schema 15', /数据库 schema 为 15/.test(aiNative)],
  ['HANDOFF 仍把 ?view=society 当入口', /AI 社会（`\?view=society`）/.test(handoff)],
].filter(([, hit]) => hit);

const routeText = read('server/routes/index.ts');
const routeIntentHeuristics = ['simpleObservation', 'documentPath'].filter((name) => routeText.includes(name)).length;

const report = {
  kernel,
  core,
  server,
  ui,
  plugins,
  sdk: {
    exportStatements: publicApi.exportStatements,
    exportModules: publicApi.exportModules.length,
    modules: publicApi.exportModules,
  },
  coreSdk: {
    exportStatements: coreSdk.exportStatements,
    exportModules: coreSdk.exportModules.length,
    modules: coreSdk.exportModules,
  },
  legacySdk: {
    exportStatements: legacySdk.exportStatements,
    importers: legacySdkImporters,
  },
  pluginApi: { importers: pluginApiImporters },
  coreSdkImporters,
  coreSdkFlatImporters,
  chatPorts: {
    runtime: chatRuntimeMembers.length,
    admin: chatAdminMembers.length,
    total: chatRuntimeMembers.length + chatAdminMembers.length,
    max: Math.max(chatRuntimeMembers.length, chatAdminMembers.length),
    names: { runtime: chatRuntimeMembers, admin: chatAdminMembers },
  },
  hostPorts: {
    experience: {
      reviewRead: experienceReviewRead.length,
      reviewWrite: experienceReviewWrite.length,
      findings: experienceFindings.length,
      max: Math.max(experienceReviewRead.length, experienceReviewWrite.length, experienceFindings.length),
    },
    automation: {
      read: automationRead.length,
      write: automationWrite.length,
      run: automationRun.length,
      max: Math.max(automationRead.length, automationWrite.length, automationRun.length),
    },
    max: Math.max(
      experienceReviewRead.length,
      experienceReviewWrite.length,
      experienceFindings.length,
      automationRead.length,
      automationWrite.length,
      automationRun.length,
    ),
  },
  staleDomain: { total: staleDomainTotal, byArea: staleDomain },
  schema: { organizationTables },
  complexity: { baselineFiles: complexity },
  aiNative: { routeIntentHeuristics },
  docs: { overclaims: docOverclaims.map(([name]) => name) },
};

const checks = [
  ['kernel.files', 'kernel 文件数', report.kernel.files],
  ['kernel.lines', 'kernel 行数', report.kernel.lines],
  ['sdk.exportStatements', 'plugin-api 导出语句数', report.sdk.exportStatements],
  ['sdk.exportModules', 'plugin-api 导出模块数', report.sdk.exportModules],
  ['coreSdk.exportModules', 'core-sdk 导出模块数', report.coreSdk.exportModules],
  ['coreSdkImporters', 'core 中依赖 core-sdk（含域入口）的文件数', report.coreSdkImporters],
  ['coreSdkFlatImporters', 'core 中 import 扁平 core-sdk 的文件数', report.coreSdkFlatImporters],
  ['pluginApi.importers', 'plugins 中 import plugin-api 的文件数', report.pluginApi.importers],
  ['legacySdk.importers', 'legacy plugin-sdk 的 importer 数', report.legacySdk.importers],
  ['chatPorts.runtime', 'ChatRuntimePort 成员数', report.chatPorts.runtime],
  ['chatPorts.admin', 'ChatAdminPort 成员数', report.chatPorts.admin],
  ['chatPorts.total', '对话端口成员总数', report.chatPorts.total],
  ['chatPorts.max', '单个对话端口最大成员数', report.chatPorts.max],
  ['hostPorts.experience.reviewRead', 'ExperienceReviewReadPort 方法数', report.hostPorts.experience.reviewRead],
  ['hostPorts.experience.reviewWrite', 'ExperienceReviewWritePort 方法数', report.hostPorts.experience.reviewWrite],
  ['hostPorts.experience.findings', 'ExperienceFindingPort 方法数', report.hostPorts.experience.findings],
  ['hostPorts.automation.read', 'AutomationReadPort 方法数', report.hostPorts.automation.read],
  ['hostPorts.automation.write', 'AutomationWritePort 方法数', report.hostPorts.automation.write],
  ['hostPorts.automation.run', 'AutomationRunPort 方法数', report.hostPorts.automation.run],
  ['hostPorts.max', '单个 host 端口最大方法数', report.hostPorts.max],
  ['staleDomain.total', '已下线领域引用数', report.staleDomain.total],
  ['schema.organizationTables', 'organization_* 表数', report.schema.organizationTables],
  ['complexity.baselineFiles', '复杂度基线超标文件数', report.complexity.baselineFiles],
  ['aiNative.routeIntentHeuristics', '路由层意图正则数', report.aiNative.routeIntentHeuristics],
  ['docs.overclaims', '文档过时口径数', report.docs.overclaims.length],
];

function plain(report) {
  const rows = [
    ['kernel', `${report.kernel.files} 文件 / ${report.kernel.lines} 行`],
    ['core', `${report.core.files} 文件 / ${report.core.lines} 行`],
    ['server', `${report.server.files} 文件 / ${report.server.lines} 行`],
    ['ui/src', `${report.ui.files} 文件 / ${report.ui.lines} 行`],
    ['plugins', `${report.plugins.files} 文件 / ${report.plugins.lines} 行`],
    ['plugin-api 公共面', `${report.sdk.exportStatements} 条语句 / ${report.sdk.exportModules} 个模块`],
    ['core-sdk 第一方面', `${report.coreSdk.exportStatements} 条语句 / ${report.coreSdk.exportModules} 个模块`],
    ['core 中依赖 core-sdk（含域入口）', `${report.coreSdkImporters} 文件`],
    ['core 中 import 扁平 core-sdk', `${report.coreSdkFlatImporters} 文件`],
    ['plugins 中 import plugin-api', `${report.pluginApi.importers} 文件`],
    ['legacy plugin-sdk importer', `${report.legacySdk.importers}`],
    ['ChatRuntimePort 成员', `${report.chatPorts.runtime}`],
    ['ChatAdminPort 成员', `${report.chatPorts.admin}`],
    ['对话端口总数 / 单口最大', `${report.chatPorts.total} / ${report.chatPorts.max}`],
    [
      'host ports 方法',
      `experience ${report.hostPorts.experience.reviewRead}+${report.hostPorts.experience.reviewWrite}+${report.hostPorts.experience.findings} / automation ${report.hostPorts.automation.read}+${report.hostPorts.automation.write}+${report.hostPorts.automation.run}`,
    ],
    ['单个 host 端口最大方法', `${report.hostPorts.max}`],
    [
      '已下线领域引用',
      `${report.staleDomain.total}（kernel ${report.staleDomain.byArea.kernel} / core ${report.staleDomain.byArea.core} / server ${report.staleDomain.byArea.server} / ui ${report.staleDomain.byArea.ui}）`,
    ],
    ['organization_* 表', `${report.schema.organizationTables}`],
    ['复杂度基线超标文件', `${report.complexity.baselineFiles}`],
    ['路由层意图正则', `${report.aiNative.routeIntentHeuristics}`],
    ['文档过时口径', report.docs.overclaims.length ? report.docs.overclaims.join('；') : '无'],
  ];
  const width = Math.max(...rows.map(([key]) => key.length));
  return rows.map(([key, value]) => `${key.padEnd(width)}  ${value}`).join('\n');
}

if (jsonMode) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log('框架审计');
  console.log('========');
  console.log(plain(report));
  console.log('\n最大的 10 个 kernel 文件：');
  const largest = collect('kernel')
    .map((file) => ({ file: relative(ROOT, file).replaceAll('\\', '/'), lines: lineCount(file) }))
    .sort((left, right) => right.lines - left.lines)
    .slice(0, 10);
  for (const { file, lines } of largest) console.log(`  ${String(lines).padStart(5)}  ${file}`);
}

if (checkMode) {
  if (!existsSync(BASELINE_PATH)) {
    console.error(`\n缺少基线：${relative(ROOT, BASELINE_PATH)}；先运行 --update-baseline 并把结果写进框架宪章。`);
    process.exit(1);
  }
  const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
  const failures = [];
  const lower = [];
  for (const [key, label, value] of checks) {
    const expected = baseline[key];
    if (typeof expected !== 'number') continue;
    if (value > expected) failures.push(`${label}: ${value} > 基线 ${expected}`);
    if (value < expected) lower.push(`${label}: ${value} < 基线 ${expected}（可下调基线）`);
  }
  if (lower.length) console.log(`\n可收紧：\n${lower.map((line) => `  - ${line}`).join('\n')}`);
  if (failures.length) {
    console.error(`\n框架边界回归：\n${failures.map((line) => `  - ${line}`).join('\n')}`);
    process.exit(1);
  }
  console.log('\n框架边界未超出基线。');
}

if (updateBaseline) {
  const baseline = Object.fromEntries(checks.map(([key, , value]) => [key, value]));
  writeFileSync(BASELINE_PATH, `${JSON.stringify(baseline, null, 2)}\n`, 'utf8');
  console.log(`\n框架基线已写入 ${relative(ROOT, BASELINE_PATH)}（只降不升）。`);
}
