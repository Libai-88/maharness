#!/usr/bin/env node
/**
 * 发布时同步版本号到所有版本事实源，避免 tag 与代码/文档漂移。
 * 由 semantic-release 的 @semantic-release/exec prepareCmd 调用。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SEMVER_RE } from './lib/release-utils.mjs';

export function validateVersion(version) {
  if (typeof version !== 'string' || !SEMVER_RE.test(version)) {
    throw new Error(`非法版本号：${String(version)}`);
  }
  return version;
}

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

export function syncVersion(rootDir, version) {
  validateVersion(version);
  const changed = [];
  const unchanged = [];

  const readmePath = join(rootDir, 'README.md');
  const readme = readFileSync(readmePath, 'utf8');
  if (!/当前版本\s*`[^`]+`/.test(readme)) {
    throw new Error('README.md 缺少“当前版本 `x.y.z`”标记，拒绝发布以避免版本文档漂移');
  }
  const nextReadme = readme.replace(/(当前版本\s*`)[^`]+(`)/, `$1${version}$2`);

  const updateJson = (relPath, mutate) => {
    const file = join(rootDir, relPath);
    if (!existsSync(file)) return;
    const data = JSON.parse(readFileSync(file, 'utf8'));
    const didChange = mutate(data) === true;
    if (didChange) {
      writeJson(file, data);
      changed.push(relPath);
    } else {
      unchanged.push(relPath);
    }
  };

  const updateText = (relPath, pattern, replace) => {
    const file = join(rootDir, relPath);
    if (!existsSync(file)) return;
    const before = readFileSync(file, 'utf8');
    const after = before.replace(pattern, replace);
    if (after !== before) {
      writeFileSync(file, after, 'utf8');
      changed.push(relPath);
    } else {
      unchanged.push(relPath);
    }
  };

  updateJson('web-agent/package.json', (data) => {
    if (data.version === version) return false;
    data.version = version;
    return true;
  });

  updateJson('web-agent/package-lock.json', (data) => {
    let didChange = false;
    if (data.version !== version) {
      data.version = version;
      didChange = true;
    }
    if (data.packages?.[''] && data.packages[''].version !== version) {
      data.packages[''].version = version;
      didChange = true;
    }
    return didChange;
  });

  updateJson('web-agent/ui/package.json', (data) => {
    if (data.version === version) return false;
    data.version = version;
    return true;
  });

  updateJson('web-agent/ui/package-lock.json', (data) => {
    let didChange = false;
    if (data.version !== version) {
      data.version = version;
      didChange = true;
    }
    if (data.packages?.[''] && data.packages[''].version !== version) {
      data.packages[''].version = version;
      didChange = true;
    }
    return didChange;
  });

  // 桌面端版本事实源：安装包版本、托盘/自动更新显示的当前版本都来自这里。
  updateJson('desktop/package.json', (data) => {
    if (data.version === version) return false;
    data.version = version;
    return true;
  });

  updateJson('desktop/package-lock.json', (data) => {
    let didChange = false;
    if (data.version !== version) {
      data.version = version;
      didChange = true;
    }
    if (data.packages?.[''] && data.packages[''].version !== version) {
      data.packages[''].version = version;
      didChange = true;
    }
    return didChange;
  });

  updateJson('desktop/src-tauri/tauri.conf.json', (data) => {
    if (data.version === version) return false;
    data.version = version;
    return true;
  });

  updateText(
    'desktop/src-tauri/Cargo.toml',
    /(\[package\][\s\S]*?\nversion = ")[^"]+(")/,
    `$1${version}$2`,
  );
  updateText(
    'desktop/src-tauri/Cargo.lock',
    /(name = "maharness-desktop"\r?\nversion = ")[^"]+(")/,
    `$1${version}$2`,
  );

  if (nextReadme !== readme) {
    writeFileSync(readmePath, nextReadme, 'utf8');
    changed.push('README.md');
  } else {
    unchanged.push('README.md');
  }

  return { version, changed, unchanged };
}

function main() {
  const version = process.argv[2];
  if (!version) {
    throw new Error('用法：node .release/sync-version.mjs <version>');
  }
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const result = syncVersion(repoRoot, version);
  console.log(`版本已同步为 ${result.version}；变更 ${result.changed.length} 个文件：${result.changed.join(', ') || '无'}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}