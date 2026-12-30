/** 从本地不入库的原始 JSON 记录重建统计与 docs/PROVIDER-COMPATIBILITY.md（不重新请求模型，不丢历史证据）。 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_TARGETS } from './provider-compat-runtime';
import { buildFullMarkdown, type TargetRowLike } from './provider-compat-markdown';
import { computeTargetStats } from './provider-compat-stats';

async function main() {
  const date = new Date().toISOString().slice(0, 10);
  const dir = join(process.cwd(), 'evals', 'reports');
  const files = process.argv.slice(2);
  if (!files.length) throw new Error('用法：node --import tsx scripts/provider-compat-rebuild-md.ts <input1.json> [input2.json ...]');
  const merged = new Map<string, Record<string, unknown>>();
  for (const f of files) {
    const list = JSON.parse(readFileSync(join(dir, f), 'utf8')) as { spec: { id: string } }[];
    for (const item of list) merged.set(item.spec.id, item as Record<string, unknown>);
  }
  const reports = [...merged.values()]
    .map((r) => {
      const cases = r.cases as Parameters<typeof computeTargetStats>[0];
      const s = computeTargetStats(cases);
      return {
        spec: r.spec,
        baseUrl: r.baseUrl,
        date: r.date ?? date,
        ...s,
      } as unknown as Parameters<typeof buildFullMarkdown>[0][number];
    })
    .sort((a, b) => {
      const order = (id: string) => DEFAULT_TARGETS.findIndex((t) => t.id === id);
      const ia = order(a.spec.id);
      const ib = order(b.spec.id);
      return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
    });
  const { runProtocolReplayBaselines } = await import('./provider-compat-runtime');
  const baselines = await runProtocolReplayBaselines({ name: 'lookup_doc', arguments: '{"docId":"DOC-101"}' });
  const appendix: TargetRowLike[] = [];
  if (process.env.COMPAT_APPENDIX_JSON) {
    const rawApp = JSON.parse(readFileSync(join(dir, process.env.COMPAT_APPENDIX_JSON), 'utf8')) as Record<string, unknown>[];
    for (const r of rawApp)
      appendix.push({
        spec: r.spec,
        baseUrl: r.baseUrl,
        ...computeTargetStats(r.cases as Parameters<typeof computeTargetStats>[0]),
      } as unknown as TargetRowLike);
  }
  const baseUrl = process.env.COMPAT_BASE_URL || 'http://127.0.0.1:3425/v1';
  writeFileSync(
    join(process.cwd(), 'docs', 'PROVIDER-COMPATIBILITY.md'),
    buildFullMarkdown(reports, baselines, baseUrl, date, appendix),
    'utf8',
  );
  console.log(`已重建 docs/PROVIDER-COMPATIBILITY.md：${reports.length} 个真实目标`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
