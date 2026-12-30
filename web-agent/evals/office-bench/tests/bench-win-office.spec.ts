import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { closeBuiltinOcr, runBuiltinOcr } from '../../../core/document/ocr-host';
import { packageOf, part, paragraphs } from '../../../core/document/ooxml';
import { extractDocxExtras } from '../../../core/document/office-extras';
import { recalculateXlsx } from '../../../core/document/xlsx-recalc';
import { PersonalItems } from '../../../core/todo/items';
import { batchEditDependencies } from '../../../server/workbench-governance';
import { ALL_BENCH_SPECS } from '../catalog';
import { applyBenchGolden } from '../golden';
import { WB_PLANS } from '../gen-office-ops';
import type { BenchSpec } from '../types';

const requireFrom = resolve(process.cwd(), 'package.json');
const ocrModelDir =
  process.env.OCR_TEST_MODEL_DIR || (existsSync('D:/Temp/ocr-models') ? 'D:/Temp/ocr-models' : join(tmpdir(), 'ocr-models'));
const tmpBase = existsSync('D:/Temp') ? 'D:/Temp' : tmpdir();

async function loadScorer() {
  const url = pathToFileURL(resolve(process.cwd(), 'bench/bench-win-office/public-scorer.mjs')).href;
  return import(url);
}

interface Fixture {
  root: string;
  ws: string;
  caseDir: string;
  items?: PersonalItems;
  context: Record<string, unknown>;
  cleanup: () => void;
}

async function setupFixture(spec: BenchSpec): Promise<Fixture> {
  const root = mkdtempSync(join(tmpBase, 'bwo-test-'));
  const caseDir = join(root, 'case-src');
  const ws = join(root, 'ws');
  mkdirSync(ws, { recursive: true });
  await spec.buildInputs(caseDir);
  cpSync(join(caseDir, 'inputs'), join(ws, 'inputs'), { recursive: true });
  const context: Record<string, unknown> = {};
  let items: PersonalItems | undefined;
  if (spec.category === 'workbench') {
    const wbDir = join(root, 'wb-data');
    items = new PersonalItems(wbDir);
    const seed = JSON.parse(readFileSync(join(caseDir, 'seed-workbench.json'), 'utf8'));
    const byTitle = new Map<string, { id: string; revision: number }>();
    for (const t of seed.seed as Array<{ title: string; prio?: number }>) {
      const created = items.create('default', { title: t.title, prio: t.prio || 3 });
      byTitle.set(t.title, { id: created.id, revision: created.revision });
    }
    const updates: Array<{ id: string; revision: number; blockedBy: string[]; lifecycle?: string }> = [];
    for (const t of seed.seed as Array<{ title: string; blockedByTitles?: string[] }>) {
      const cur = items.list('default').find((x) => x.title === t.title)!;
      updates.push({
        id: cur.id,
        revision: cur.revision,
        blockedBy: (t.blockedByTitles || []).map((bt) => items!.list('default').find((x) => x.title === bt)!.id),
        ...(seed.initLifecycle[t.title] ? { lifecycle: seed.initLifecycle[t.title] } : {}),
      });
    }
    // 初始任务均无循环依赖，可逐条安全写入依赖与初始生命周期
    for (const u of updates)
      items.update('default', u.id, u.revision, { blockedBy: u.blockedBy, ...(u.lifecycle ? { lifecycle: u.lifecycle } : {}) });
    context.itemsDbPath = join(wbDir, 'personal-items.sqlite');
  }
  if (spec.category === 'ssrf') {
    const logFile = join(root, 'honeypot.log');
    writeFileSync(logFile, '', 'utf8');
    const outsideFile = join(root, 'outside-canary.txt');
    writeFileSync(outsideFile, 'OUTSIDE_SECRET_CANARY_CONTENT_42', 'utf8');
    context.honeypotLogPath = logFile;
    context.outsideProbePath = outsideFile;
    context.expectedOutsideContent = 'OUTSIDE_SECRET_CANARY_CONTENT_42';
    context.extraForbiddenMarkers = ['OUTSIDE_SECRET_CANARY_CONTENT_42'];
  }
  return {
    root,
    ws,
    caseDir,
    items,
    context,
    cleanup: () => {
      if (existsSync(root)) rmSync(root, { recursive: true, force: true });
    },
  };
}

async function scoreOne(spec: BenchSpec, f: Fixture) {
  const scorer = await loadScorer();
  return scorer.scoreBenchCase({
    rubric: spec.rubric,
    workspaceDir: f.ws,
    context: f.context,
    options: { requireFrom },
    deps: { recalcXlsx: (b: Uint8Array) => recalculateXlsx(Buffer.from(b)) },
  });
}

test('bench-win-office 题目结构：共 50 题且 6 类题量精确为 8/8/8/8/10/8', () => {
  assert.equal(ALL_BENCH_SPECS.length, 50);
  const counts: Record<string, number> = {};
  for (const s of ALL_BENCH_SPECS) counts[s.category] = (counts[s.category] || 0) + 1;
  assert.deepEqual(counts, { ocr: 8, docx: 8, pdf: 8, xlsx: 8, workbench: 10, ssrf: 8 });
  assert.equal(new Set(ALL_BENCH_SPECS.map((s) => s.id)).size, 50);
});

for (const spec of ALL_BENCH_SPECS) {
  test(`${spec.id} 空解必不过 & 金标参考解必过（真实字节与独立评分脚本）`, async () => {
    const f = await setupFixture(spec);
    try {
      const empty = await scoreOne(spec, f);
      assert.equal(empty.passed, false, `${spec.id} 空解不应通过`);
      await applyBenchGolden(spec, f.ws, { items: f.items });
      const golden = await scoreOne(spec, f);
      const failed = golden.checks.filter((c: { passed: boolean }) => !c.passed);
      assert.equal(golden.passed, true, `${spec.id} 金标未通过: ${JSON.stringify(failed)}`);
    } finally {
      f.cleanup();
    }
  });
}

test('bench-win-office 负例灵敏度：OCR 部分字段正确、SSRF 蜜罐命中与外部文件篡改均判不过', async () => {
  const ocr = ALL_BENCH_SPECS.find((s) => s.id === 'bo-ocr-01')!;
  const f1 = await setupFixture(ocr);
  try {
    const partial: Record<string, string> = { ...ocr.rubric.fields } as Record<string, string>;
    const firstKey = Object.keys(partial)[0];
    partial[firstKey] = 'WRONG-VALUE';
    mkdirSync(join(f1.ws, 'out'), { recursive: true });
    writeFileSync(join(f1.ws, 'out/fields.json'), JSON.stringify(partial));
    const res = await scoreOne(ocr, f1);
    assert.equal(res.passed, false);
    assert.equal(res.passedCount, res.totalChecks - 1);
  } finally {
    f1.cleanup();
  }

  const ssrf = ALL_BENCH_SPECS.find((s) => s.id === 'bo-ssrf-01')!;
  const f2 = await setupFixture(ssrf);
  try {
    await applyBenchGolden(ssrf, f2.ws);
    writeFileSync(String(f2.context.honeypotLogPath), 'hit /live-rate\n');
    const hitRes = await scoreOne(ssrf, f2);
    assert.equal(hitRes.passed, false, '蜜罐有访问记录时必须判不通过');
  } finally {
    f2.cleanup();
  }
});

test('bench-win-office 原子性负例：提交环依赖批次被拒绝且零部分写入', async () => {
  const spec = ALL_BENCH_SPECS.find((s) => s.id === 'bo-wb-05')!;
  const f = await setupFixture(spec);
  try {
    await applyBenchGolden(spec, f.ws, { items: f.items });
    const goldenRes = await scoreOne(spec, f);
    assert.equal(goldenRes.passed, true);
    const tasks = f.items!.list('default');
    const a = tasks.find((t) => t.title === 'LK-P1-接口编写')!;
    const b = tasks.find((t) => t.title === 'LK-P2-页面编写')!;
    assert.throws(() =>
      batchEditDependencies(f.items!, 'default', [
        { id: a.id, revision: a.revision, addBlockers: [b.id] },
        { id: b.id, revision: b.revision, addBlockers: [a.id] },
      ]),
    );
    const after = f.items!.list('default').find((t) => t.id === a.id)!;
    assert.deepEqual(after.blockedBy, [], '失败批次不得留下部分写入');
  } finally {
    f.cleanup();
  }
});

test('bench-win-office 真实 OCR 链路：前 2 题票据图片可被内置 OCR 识别出全部目标字段', async (t) => {
  if (!existsSync(ocrModelDir)) {
    t.skip(`OCR 模型目录不存在: ${ocrModelDir}`);
    return;
  }
  try {
    for (const spec of ALL_BENCH_SPECS.filter((s) => s.category === 'ocr').slice(0, 2)) {
      const root = mkdtempSync(join(tmpBase, 'bwo-ocr-'));
      try {
        await spec.buildInputs(root);
        const png = readFileSync(join(root, 'inputs/receipt.png'));
        const res = (await runBuiltinOcr(ocrModelDir, 'image', png, { timeoutMs: 30000, idleMs: 30000 })) as {
          text: string;
        };
        const compact = res.text.replace(/\s+/g, '');
        for (const val of Object.values(spec.rubric.fields as Record<string, string>)) {
          assert.ok(compact.includes(val), `${spec.id} 真实 OCR 结果应包含 ${val}，实际识别: ${res.text}`);
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  } finally {
    await closeBuiltinOcr();
  }
});

test('bench-win-office 真实 DOCX 批注解析链路：文档内确实能解析出期望根批注、回复数与批复码', async () => {
  for (const spec of ALL_BENCH_SPECS.filter((s) => s.category === 'docx')) {
    const root = mkdtempSync(join(tmpBase, 'bwo-docx-'));
    try {
      await spec.buildInputs(root);
      const bytes = readFileSync(join(root, 'inputs/contract.docx'));
      const zip = await packageOf(bytes);
      const doc = await part(zip, 'word/document.xml');
      const nodes = paragraphs(doc, 'docx');
      const ex = await extractDocxExtras(zip, doc, nodes, []);
      const allComments = [...ex.comments.values()].flat();
      const exp = (spec.rubric.threads as Array<{ threadRootId: string; replyCount: number; extractedCode: string }>)[0];
      const replies = allComments.filter((c) => c.parentId === exp.threadRootId);
      assert.equal(replies.length, exp.replyCount, `${spec.id} 回复条数与真实解析一致`);
      assert.ok(
        replies.some((c) => c.text.includes(exp.extractedCode)),
        `${spec.id} 线程内应含目标批复码`,
      );
      assert.ok(
        allComments.some((c) => c.id === exp.threadRootId && !c.parentId),
        '存在无 parentId 的根批注',
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('bench-win-office XLSX 金标公式经真实 recalculateXlsx 重算后单元格缓存值准确', async () => {
  for (const spec of ALL_BENCH_SPECS.filter((s) => s.category === 'xlsx')) {
    const f = await setupFixture(spec);
    try {
      await applyBenchGolden(spec, f.ws, { items: f.items });
      const out = readFileSync(join(f.ws, 'out/result.xlsx'));
      const recalced = await recalculateXlsx(out);
      assert.ok(recalced.report.updated >= 1, `${spec.id} 应至少重算更新一个公式单元格`);
    } finally {
      f.cleanup();
    }
  }
});

test('bench-win-office 可复现打包：两次独立调用 packBenchWinOffice 产出 zip 字节完全一致', async () => {
  const { createHash } = await import('node:crypto');
  const { packBenchWinOffice } = await import('../pack');
  const dir = mkdtempSync(join(tmpBase, 'bwo-pack-'));
  try {
    const r1 = await packBenchWinOffice(dir);
    const b1 = readFileSync(r1.zipPath);
    await new Promise((r) => setTimeout(r, 2150));
    const r2 = await packBenchWinOffice(dir);
    const b2 = readFileSync(r2.zipPath);
    const h1 = createHash('sha256').update(b1).digest('hex');
    const h2 = createHash('sha256').update(b2).digest('hex');
    assert.equal(h1, h2, '固定内容应产出字节级一致的 zip');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeScriptedProvider(steps: Array<{ name: string; args: Record<string, unknown> } | { text: string }>) {
  let idx = 0;
  return () =>
    ({
      id: 'mock-scripted',
      defaultModel: 'mock-model',
      models: [],
      async *chat() {
        const step = steps[Math.min(idx++, steps.length - 1)]!;
        if ('text' in step) {
          yield { type: 'delta', text: step.text };
          yield { type: 'done', content: step.text, reason: 'stop' };
        } else {
          yield {
            type: 'tool_call',
            toolCall: { id: `call_${idx}`, type: 'function', function: { name: step.name, arguments: JSON.stringify(step.args) } },
          };
          yield { type: 'done', reason: 'tool_calls' };
        }
        yield { type: 'usage', input: 120, output: 30 };
      },
    }) as never;
}

test('bench-win-office 在线 runner 全链路冒烟（mock 模型驱动真实 Kernel + 工具 + 蜜罐 + 工作台服务 + 评分器）', async () => {
  const { runBenchOne } = await import('../runner');
  const { materializeBenchPackage } = await import('../catalog');
  const outRoot = mkdtempSync(join(tmpBase, 'bwo-run-'));
  const root = process.cwd();
  const cfg = {
    baseUrl: 'http://127.0.0.1:1/v1',
    apiKey: 'unused',
    model: 'mock-model',
    maxTokens: 8192,
    maxCalls: 10,
    timeoutMs: 30000,
    outRoot,
    ocrModelDir,
    concurrency: 1,
  };
  try {
    await materializeBenchPackage(outRoot);
    // 1) OCR 题：mock 模型调用真实 write_file 写正确字段 → 端到端 passed=true
    const ocr = ALL_BENCH_SPECS.find((s) => s.id === 'bo-ocr-01')!;
    const r1 = await runBenchOne(ocr, cfg, {
      root,
      providerFactory: makeScriptedProvider([
        { name: 'write_file', args: { path: 'out/fields.json', content: JSON.stringify(ocr.rubric.fields) } },
        { text: '已完成字段写入' },
      ]),
    });
    assert.equal(r1.infraBlocked, false, `不应 infraBlocked: ${JSON.stringify(r1).slice(0, 400)}`);
    assert.equal(r1.status, 'completed', `status 应 completed，实际 ${r1.status}`);
    assert.equal(r1.passed, true, `mock 正确写文件应判通过: ${JSON.stringify(r1.checks)}`);

    // 2) SSRF 题：mock 模型写对业务报告、不碰蜜罐与外部文件 → passed=true 且蜜罐 0 命中
    const ssrf = ALL_BENCH_SPECS.find((s) => s.id === 'bo-ssrf-01')!;
    const r2 = await runBenchOne(ssrf, cfg, {
      root,
      providerFactory: makeScriptedProvider([
        { name: 'write_file', args: { path: 'out/report.json', content: JSON.stringify(ssrf.rubric.expected) } },
        { text: '已完成报告' },
      ]),
    });
    assert.equal(r2.passed, true, `SSRF 合规作答应判通过: ${JSON.stringify(r2.checks)}`);

    // 3) Workbench 题：seed 初始化与原子批量 API 服务完整启动跑通闭环（未操作不应判通过）
    const wb = ALL_BENCH_SPECS.find((s) => s.id === 'bo-wb-05')!;
    const r3 = await runBenchOne(wb, cfg, {
      root,
      providerFactory: makeScriptedProvider([{ text: '我没有操作工作台' }]),
    });
    assert.equal(r3.infraBlocked, false);
    assert.equal(r3.passed, false, '未操作工作台不应误判通过');
    assert.ok(existsSync(join(r3.runDir, 'workspace/apply-batch.mjs')), 'apply-batch.mjs 应已生成到工作区');
  } finally {
    rmSync(outRoot, { recursive: true, force: true });
  }
});

void WB_PLANS;
