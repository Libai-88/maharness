/**
 * pack.ts —— 生成 bench-win-office 公开基准目录与可复现 zip 包（固定条目时间戳保证 SHA-256 稳定）。
 * 输出目录固定放在仓库上级（maharness）dist/benchmarks/（不入 git）。
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import JSZip from 'jszip';
import { materializeBenchPackage } from './catalog';

function listFiles(root: string, cur = root): string[] {
  const out: string[] = [];
  for (const name of readdirSync(cur).sort()) {
    const full = join(cur, name);
    if (statSync(full).isDirectory()) out.push(...listFiles(root, full));
    else out.push(full);
  }
  return out;
}

export async function packBenchWinOffice(distRoot = resolve(process.cwd(), '..', 'dist', 'benchmarks')) {
  const pkgDir = join(distRoot, 'bench-win-office');
  mkdirSync(distRoot, { recursive: true });
  await materializeBenchPackage(pkgDir);
  const zip = new JSZip();
  const fixedDate = new Date('2026-12-30T00:00:00.000Z');
  for (const file of listFiles(pkgDir)) {
    const rel = relative(pkgDir, file).replace(/\\/g, '/');
    zip.file(`bench-win-office/${rel}`, readFileSync(file), {
      date: fixedDate,
      createFolders: false,
      compression: 'DEFLATE',
      compressionOptions: { level: 9 },
    });
  }
  const zipBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
  const zipPath = join(distRoot, 'bench-win-office-v1.0.0.zip');
  writeFileSync(zipPath, zipBuf);
  const sha256 = createHash('sha256').update(zipBuf).digest('hex');
  writeFileSync(`${zipPath}.sha256`, `${sha256}  bench-win-office-v1.0.0.zip\n`, 'utf8');
  return { pkgDir, zipPath, sha256, bytes: zipBuf.length };
}

if (process.argv[1] && resolve(process.argv[1]).endsWith('pack.ts')) {
  packBenchWinOffice()
    .then((r) => {
      console.log(JSON.stringify(r, null, 2));
    })
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
