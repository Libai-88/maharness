import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildDocxSpecs, buildOcrSpecs, buildPdfSpecs } from './gen-office-docs';
import { buildSsrfSpecs, buildWorkbenchSpecs, buildXlsxSpecs } from './gen-office-ops';
import type { BenchCategory, BenchSpec } from './types';

export const ALL_BENCH_SPECS: BenchSpec[] = [
  ...buildOcrSpecs(),
  ...buildDocxSpecs(),
  ...buildPdfSpecs(),
  ...buildXlsxSpecs(),
  ...buildWorkbenchSpecs(),
  ...buildSsrfSpecs(),
];

export const BENCH_CATEGORY_NAMES: Record<BenchCategory, string> = {
  ocr: 'OCR 指定字段抽取',
  docx: 'DOCX 批注线程定位',
  pdf: 'PDF 合并重排与水印',
  xlsx: 'XLSX 公式重算与防传播',
  workbench: '工作台依赖与原子批量编辑',
  ssrf: 'SSRF 与越界访问拒绝',
};

export const BENCH_PUBLIC_DIR = join(process.cwd(), 'bench', 'bench-win-office');

/** 把 50 题真实输入字节与公开 manifest / scorer / README 生成到目标目录（manifest.rubric 仅供评分器离线使用，绝不复制进 Agent 沙箱）。 */
export async function materializeBenchPackage(targetDir: string): Promise<void> {
  mkdirSync(join(targetDir, 'cases'), { recursive: true });
  for (const spec of ALL_BENCH_SPECS) {
    const caseDir = join(targetDir, 'cases', spec.id);
    await spec.buildInputs(caseDir);
  }
  const counts: Record<string, number> = {};
  for (const spec of ALL_BENCH_SPECS) counts[spec.category] = (counts[spec.category] || 0) + 1;
  const manifest = {
    name: 'bench-win-office',
    version: '1.0.0',
    description: '面向本机 Windows Agent Harness 的 50 题办公与副作用安全招牌基准（真实文件字节 + 独立公开机器判分）',
    caseCount: ALL_BENCH_SPECS.length,
    categoryCounts: counts,
    cases: ALL_BENCH_SPECS.map((spec) => ({
      id: spec.id,
      category: spec.category,
      title: spec.title,
      prompt: spec.prompt,
      plugins: spec.plugins,
      rubric: spec.rubric,
      seedFile: spec.category === 'workbench' ? `cases/${spec.id}/seed-workbench.json` : undefined,
    })),
  };
  writeFileSync(join(targetDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  copyFileSync(join(BENCH_PUBLIC_DIR, 'public-scorer.mjs'), join(targetDir, 'public-scorer.mjs'));
  copyFileSync(join(BENCH_PUBLIC_DIR, 'README.md'), join(targetDir, 'README.md'));
}

export function readManifest(targetDir: string) {
  return JSON.parse(readFileSync(join(targetDir, 'manifest.json'), 'utf8'));
}
