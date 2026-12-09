/**
 * scripts/probe-surface.ts —— 模型面预算探针（只读，不写业务数据）
 * 用法：npm run probe:surface
 * 输出：授权工具数、首轮可见工具数与其 schema token 开销、persona 条数与字符数。
 * 判定：见 docs/CAPABILITY-BUDGET.md（首轮工具 ≤ 12；persona 总池 ≤ 4,200 字符；
 * 默认注入 persona ≤ 600 tokens）。
 */
import { Kernel } from '../kernel';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createToolCatalog, DEFAULT_SURFACE, toolCatalogBudget } from '../kernel/tool-discovery';
import { isPersonaActive } from '../core/chat/persona-activation';
import { estimateTokens } from '../kernel/tokens';
import { createResultTool } from '../core/chat/result-tool';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = mkdtempSync(join(tmpdir(), 'mh-surface-'));
const userPluginsDir = join(dataDir, 'plugins');
mkdirSync(userPluginsDir, { recursive: true });
process.env.AGENT_ROOT = rootDir;

const profileArg = process.argv.indexOf('--profile') >= 0 ? process.argv[process.argv.indexOf('--profile') + 1] : 'guided';
const freehand = profileArg === 'freehand';

const kernel = new Kernel(rootDir, {}, { dataDir, userPluginsDir });
await kernel.start();

const authorized = kernel.plugins.capabilities('tool').map((cap) => cap.tool);
const tools = freehand ? authorized.filter((tool) => tool.name === 'powershell_execute') : authorized;
const schemaTokens = (tool: (typeof tools)[number]) =>
  estimateTokens(JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters }));
const contextWindow = 60_000;
const budget = toolCatalogBudget(contextWindow);
const active = freehand ? [...tools, createResultTool()] : createToolCatalog(tools, [], budget);

const personae = freehand ? [] : kernel.plugins.capabilities('persona').map((cap) => cap.persona);
const personaChars = personae.reduce((sum, persona) => sum + (persona.content ?? '').length, 0);
const activePersonae = freehand
  ? []
  : personae.filter((persona) => isPersonaActive(persona, { activeTools: active.map((tool) => tool.name) }));
const activePersonaChars = activePersonae.reduce((sum, persona) => sum + (persona.content ?? '').length, 0);
const activePersonaTokens = activePersonae.reduce((sum, persona) => sum + estimateTokens(persona.content ?? ''), 0);
const personaBudget = 4200;
const activePersonaBudget = 600;

const surfaceNames = active.map((tool) => tool.name).sort();
const maxTools = freehand ? 2 : 12;
const report = {
  profile: freehand ? 'freehand' : 'guided',
  defaultSurface: [...DEFAULT_SURFACE],
  authorizedTools: tools.length,
  authorizedSchemaTokens: tools.reduce((sum, tool) => sum + schemaTokens(tool), 0),
  budgetTokens: budget,
  activeTools: active.length,
  activeSchemaTokens: active.reduce((sum, tool) => sum + schemaTokens(tool), 0),
  exceededBudget: active.length > maxTools,
  personaCount: personae.length,
  personaChars,
  activePersonaCount: activePersonae.length,
  activePersonaChars,
  activePersonaTokens,
  personaBudget,
  exceededPersonaBudget: personaChars > personaBudget,
  activePersonaBudget,
  exceededActivePersonaBudget: activePersonaTokens > activePersonaBudget,
  surfaceNames,
};

console.log(JSON.stringify(report, null, 1));
await kernel.stop?.();
rmSync(dataDir, { recursive: true, force: true });
process.exit(report.exceededBudget || report.exceededPersonaBudget || report.exceededActivePersonaBudget ? 1 : 0);
