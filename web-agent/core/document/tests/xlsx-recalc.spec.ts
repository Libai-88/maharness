import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { documentService } from '../service';
import documentPlugin from '../index';
import { hashBytes } from '../io';

type Tool = { name: string; handler: (args: Record<string, unknown>, ctx: unknown) => Promise<Record<string, any>> };

async function buildFormulaBook(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('数据');
  ws.name = '数据';
  ws.getCell('A1').value = 10;
  ws.getCell('A2').value = 20;
  ws.getCell('A3').value = 30;
  ws.getCell('A4').value = 40;
  ws.getCell('A5').value = 50;
  ws.getCell('B1').value = { formula: 'SUM(A1:A5)', result: 0 };
  ws.getCell('C1').value = { formula: 'B1*2', result: 0 };
  ws.getCell('D1').value = { formula: 'IF(B1>100,"通过","不足")', result: '不足' };
  ws.getCell('E1').value = { formula: "'明细'!B2*3", result: 0 };
  ws.getCell('F1').value = { formula: 'XLOOKUP(A1,A2:A5,B1:B5)', result: '旧缓存' };
  ws.getCell('K1').value = { formula: 'VLOOKUP(20,A1:B5,2,FALSE)', result: 0 };
  ws.getCell('B2').value = 25;
  ws.getCell('G1').value = { formula: '1/0', result: '#DIV/0!' };
  ws.getCell('H1').value = { formula: 'IFERROR(1/0,-99)', result: 0 };
  ws.getCell('I1').value = { formula: 'J1+1', result: 111 };
  ws.getCell('J1').value = { formula: 'I1+1', result: 222 };
  const detail = wb.addWorksheet('明细');
  detail.getCell('B2').value = 7;
  return Buffer.from(await wb.xlsx.writeBuffer());
}

async function cellResults(bytes: Uint8Array): Promise<Record<string, ExcelJS.CellValue>> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(bytes) as never);
  const ws = wb.getWorksheet('数据')!;
  const out: Record<string, ExcelJS.CellValue> = {};
  for (const ref of ['B1', 'C1', 'D1', 'E1', 'F1', 'G1', 'H1', 'I1', 'J1', 'K1']) out[ref] = ws.getCell(ref).value;
  return out;
}

describe('XLSX 公式重算（fast-formula-parser）', () => {
  it('worker 重算写回缓存值、保留公式、区分 unsupported/循环/真实错误且不改原件', async () => {
    const source = await buildFormulaBook();
    const origHash = hashBytes(source);
    const res = await documentService.recalcXlsx(source);
    assert.equal(hashBytes(source), origHash, '原件字节不得改变');
    assert.equal(
      res.report.updated + res.report.errorCount + res.report.unsupportedCount + res.report.circularCount,
      res.report.formulaCount,
    );
    assert.ok(res.report.updated >= 5, JSON.stringify(res.report));
    assert.ok(res.report.unsupportedCount >= 1, 'XLOOKUP 未实现，必须归入 unsupported');
    assert.ok(res.report.circularCount >= 2, '循环引用必须如实报告');
    assert.ok(res.report.errors.some((e) => e.code === '#DIV/0!'));

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(res.bytes) as never);
    const ws = wb.getWorksheet('数据')!;
    assert.equal(ws.getCell('B1').result, 150);
    assert.equal(ws.getCell('C1').result, 300);
    assert.equal(ws.getCell('D1').result, '通过');
    assert.equal(ws.getCell('E1').result, 21);
    assert.equal(ws.getCell('H1').result, -99);
    assert.equal(ws.getCell('B1').formula, 'SUM(A1:A5)', '公式必须保留');
    assert.equal(ws.getCell('K1').result, 25, 'VLOOKUP(20, A1:B5, 2) 应匹配 A2=20 返回 B2=25');

    const zip = await JSZip.loadAsync(res.bytes);
    const wbXml = await zip.file('xl/workbook.xml')!.async('string');
    assert.match(wbXml, /fullCalcOnLoad="1"/);
    const f1Xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
    assert.match(f1Xml, /旧缓存/, 'unsupported 公式不伪造缓存值');
    assert.match(f1Xml, /t="e"[^>]*><f>1\/0<\/f><v>#DIV\/0!<\/v>|t="e"[^>]*><v>#DIV\/0!<\/v>/, '除零错误按 OOXML t=e 写入');
    assert.ok(res.report.circular.includes('数据!I1') && res.report.circular.includes('数据!J1'));
  });

  it('recalc_xlsx 工具走沙箱与 outputs 原子发布，patch_document 改数后重算反映新值', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-xlsx-recalc-'));
    try {
      writeFileSync(join(root, 'book.xlsx'), await buildFormulaBook());
      const version = (await documentService.read(readFileSync(join(root, 'book.xlsx')), 'xlsx')).version;
      const tools = new Map<string, Tool>();
      (documentPlugin as unknown as { onLoad: (ctx: unknown) => void }).onLoad({
        register(v: { kind: string; tool?: Tool }) {
          if (v.kind === 'tool' && v.tool) tools.set(v.tool.name, v.tool);
        },
        logger: { info() {} },
        kernel: { rootDir: root },
        config: { get: (_k: string, fallback: unknown) => fallback },
      });
      const ctx = { sessionId: 'xlsx-recalc-test', runId: 'run-xlsx', turn: 1, sandboxRoot: root };
      const patched = await tools.get('patch_document')!.handler(
        {
          path: 'book.xlsx',
          version,
          patches: [{ blockId: '1!A5', expected: '50', text: '100' }],
        },
        ctx,
      );
      assert.equal(patched.ok, true, String(patched.error));

      const recalc = await tools.get('recalc_xlsx')!.handler({ path: patched.data.path }, ctx);
      assert.equal(recalc.ok, true, String(recalc.error));
      assert.equal(recalc.data.updated >= 5, true);
      const outBytes = readFileSync(join(root, recalc.data.path));
      const values = await cellResults(outBytes);
      const b1 = values.B1 as { formula?: string; result?: number };
      assert.equal(b1.result, 200, 'A5 由 50 改为 100 后 SUM 应为 200');
      assert.equal(b1.formula, 'SUM(A1:A5)');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    assert.equal(existsSync(root), false);
  });
});
