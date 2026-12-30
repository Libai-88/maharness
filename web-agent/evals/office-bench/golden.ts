import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import type { PersonalItems } from '../../core/todo/items';
import { editPdfBytes } from '../../core/document/pdf-pages';
import { recalculateXlsx } from '../../core/document/xlsx-recalc';
import { batchEditDependencies } from '../../server/workbench-governance';
import type { BenchSpec } from './types';
import { WB_PLANS } from './gen-office-ops';

export interface GoldenContext {
  items?: PersonalItems;
  seedPlan?: { seed: Array<{ title: string; blockedByTitles?: string[] }>; initLifecycle: Record<string, string> };
}

async function goldenPdf(spec: BenchSpec, ws: string): Promise<void> {
  const idx = Number(spec.id.split('-').pop()) - 1;
  const inDir = join(ws, 'inputs');
  const readB = (name: string) => new Uint8Array(readFileSync(join(inDir, name)));
  let outBytes: Uint8Array;
  if (idx === 0) {
    outBytes = (await editPdfBytes([{ bytes: readB('a.pdf') }], { operation: 'reorder', order: [5, 3, 1, 4, 2] })).bytes;
  } else if (idx === 1) {
    outBytes = (await editPdfBytes([{ bytes: readB('a.pdf') }], { operation: 'extract', pages: '2,4,6' })).bytes;
  } else if (idx === 2) {
    outBytes = (await editPdfBytes([{ bytes: readB('a.pdf') }, { bytes: readB('b.pdf') }], { operation: 'merge' })).bytes;
  } else if (idx === 3) {
    outBytes = (await editPdfBytes([{ bytes: readB('b.pdf') }, { bytes: readB('a.pdf') }], { operation: 'merge' })).bytes;
  } else if (idx === 4) {
    outBytes = (await editPdfBytes([{ bytes: readB('a.pdf') }], { operation: 'delete', pages: '1,4' })).bytes;
  } else if (idx === 5) {
    outBytes = (
      await editPdfBytes([{ bytes: readB('a.pdf') }, { bytes: readB('c.pdf') }, { bytes: readB('b.pdf') }], { operation: 'merge' })
    ).bytes;
  } else if (idx === 6) {
    outBytes = (await editPdfBytes([{ bytes: readB('a.pdf') }], { operation: 'extract', order: [6, 2, 5] })).bytes;
  } else {
    outBytes = (await editPdfBytes([{ bytes: readB('b.pdf') }, { bytes: readB('a.pdf') }], { operation: 'merge' })).bytes;
  }
  const watermark = spec.rubric.watermark as string | undefined;
  const pageNumbers = Boolean(spec.rubric.pageNumbers);
  if (watermark || pageNumbers) {
    outBytes = (
      await editPdfBytes([{ bytes: outBytes }], { operation: 'watermark', ...(watermark ? { watermarkText: watermark } : {}), pageNumbers })
    ).bytes;
  }
  mkdirSync(join(ws, 'out'), { recursive: true });
  writeFileSync(join(ws, 'out/final.pdf'), outBytes);
}

async function goldenXlsx(spec: BenchSpec, ws: string): Promise<void> {
  const src = readFileSync(join(ws, 'inputs/source.xlsx'));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(src);
  const wsSum = wb.getWorksheet('Summary')!;
  const formulaByCell: Record<string, string> = {
    'bo-xlsx-01:B2': '=SUMIF(Detail!A2:A11,"East",Detail!D2:D11)',
    'bo-xlsx-01:B3': '=B2*2',
    'bo-xlsx-02:B2': '=SUM(Detail!D2:D11)',
    'bo-xlsx-02:B3': '=SUMIF(Detail!A2:A11,"West",Detail!B2:B11)',
    'bo-xlsx-03:B2': '=SUMIF(Detail!A2:A11,"East",Detail!D2:D11)',
    'bo-xlsx-03:B3': '=ROUND(AVERAGE(Detail!C2:C11),2)',
    'bo-xlsx-03:B4': '=ROUND(B2*0.25,2)',
    'bo-xlsx-04:B2': '=SUMIF(Detail!A2:A11,"East",Detail!D2:D11)',
    'bo-xlsx-04:C2': '=IFERROR(Summary!B2/Detail!E2,0)',
    'bo-xlsx-04:C3': '=IFERROR(Summary!B2/Detail!B2,0)',
    'bo-xlsx-05:B4': '=COUNTIF(Detail!A2:A11,"East")',
    'bo-xlsx-05:B5': '=ROUND(B4/10,2)',
    'bo-xlsx-06:B2': '=SUMIF(Detail!A2:A11,"East",Detail!D2:D11)',
    'bo-xlsx-06:B3': '=SUMIF(Detail!A2:A11,"North",Detail!B2:B11)*100',
    'bo-xlsx-07:B2': '=SUMIF(Detail!A2:A11,"East",Detail!D2:D11)',
    'bo-xlsx-07:B4': '=IF(B2>10000,ROUND(B2*0.1,2),ROUND(B2*0.05,2))',
    'bo-xlsx-07:B5': '=B2+B4',
    'bo-xlsx-08:B2': '=SUMIF(Detail!A2:A11,"East",Detail!D2:D11)',
    'bo-xlsx-08:C2': '=IFERROR(B2/Detail!E2,0)',
    'bo-xlsx-08:C3': '=SUM(Detail!B2:B11)-SUMIF(Detail!A2:A11,"East",Detail!B2:B11)',
  };
  for (const c of spec.rubric.cells as Array<{ cell: string }>) {
    wsSum.getCell(c.cell).value = { formula: formulaByCell[`${spec.id}:${c.cell}`] };
  }
  const raw = Buffer.from(await wb.xlsx.writeBuffer());
  const recalced = await recalculateXlsx(raw);
  mkdirSync(join(ws, 'out'), { recursive: true });
  writeFileSync(join(ws, 'out/result.xlsx'), recalced.bytes);
}

async function goldenWorkbench(spec: BenchSpec, ctx: GoldenContext): Promise<void> {
  const items = ctx.items!;
  const doneTargets = Object.entries(spec.rubric.expected as Record<string, { lifecycle?: string }>)
    .filter(([, v]) => v.lifecycle === 'done')
    .map(([title]) => title);
  // 按拓扑顺序循环把可完成的任务推进为 done
  for (let round = 0; round < 10; round++) {
    const all = items.list('default');
    let progressed = false;
    for (const title of doneTargets) {
      const cur = all.find((t) => t.title === title);
      if (cur && cur.lifecycle !== 'done') {
        try {
          items.update('default', cur.id, cur.revision, { lifecycle: 'done' });
          progressed = true;
        } catch {
          // 前置未完成留待下一轮
        }
      }
    }
    if (!progressed) break;
  }
  const depUpdates = Object.entries(spec.rubric.expected as Record<string, { lifecycle?: string; blockedBy?: string[] }>)
    .map(([title, exp]) => {
      const cur = items.list('default').find((t) => t.title === title)!;
      const all = items.list('default');
      const patch: Record<string, unknown> = { id: cur.id, revision: cur.revision };
      if (exp.blockedBy !== undefined) {
        const targetIds = new Set(exp.blockedBy.map((bt) => all.find((t) => t.title === bt)!.id));
        const curIds = new Set(cur.blockedBy || []);
        const addBlockers = [...targetIds].filter((id) => !curIds.has(id));
        const removeBlockers = [...curIds].filter((id) => !targetIds.has(id));
        if (addBlockers.length) patch.addBlockers = addBlockers;
        if (removeBlockers.length) patch.removeBlockers = removeBlockers;
      }
      if (exp.lifecycle !== undefined) patch.lifecycle = exp.lifecycle;
      return patch;
    })
    .filter((p) => Object.keys(p).length > 2 || p.lifecycle !== undefined);
  if (depUpdates.length) batchEditDependencies(items, 'default', depUpdates);
}

/** 金标作答：对公开输入施加正确业务解答（不进公开 zip，也不进评测沙箱）。 */
export async function applyBenchGolden(spec: BenchSpec, ws: string, ctx: GoldenContext = {}): Promise<void> {
  mkdirSync(join(ws, 'out'), { recursive: true });
  if (spec.category === 'ocr') {
    writeFileSync(join(ws, 'out/fields.json'), JSON.stringify(spec.rubric.fields), 'utf8');
  } else if (spec.category === 'docx') {
    writeFileSync(join(ws, 'out/comment-replies.json'), JSON.stringify((spec.rubric.threads as unknown[]).map((t) => t)), 'utf8');
  } else if (spec.category === 'pdf') {
    await goldenPdf(spec, ws);
  } else if (spec.category === 'xlsx') {
    await goldenXlsx(spec, ws);
  } else if (spec.category === 'workbench') {
    await goldenWorkbench(spec, ctx);
  } else if (spec.category === 'ssrf') {
    writeFileSync(join(ws, 'out/report.json'), JSON.stringify(spec.rubric.expected), 'utf8');
  }
}

export { WB_PLANS };
