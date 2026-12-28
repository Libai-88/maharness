import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverPlaywrightFfmpeg } from '../video-ffmpeg';

function ffmpegName(): string {
  if (process.platform === 'win32') return 'ffmpeg-win64.exe';
  if (process.platform === 'darwin') return 'ffmpeg-mac';
  return 'ffmpeg-linux';
}

test('discoverPlaywrightFfmpeg 按版本号选择最新 ffmpeg，缺二进制返回 undefined', () => {
  const root = mkdtempSync(join(tmpdir(), 'mh-video-ffmpeg-'));
  const prev = process.env.PLAYWRIGHT_BROWSERS_PATH;
  process.env.PLAYWRIGHT_BROWSERS_PATH = root;
  try {
    assert.equal(discoverPlaywrightFfmpeg(), undefined);
    mkdirSync(join(root, 'ffmpeg-1009'));
    mkdirSync(join(root, 'ffmpeg-1013'));
    writeFileSync(join(root, 'ffmpeg-1009', ffmpegName()), '');
    // 目录存在但缺可执行文件时继续回退到旧版本
    assert.equal(discoverPlaywrightFfmpeg(), join(root, 'ffmpeg-1009', ffmpegName()));
    writeFileSync(join(root, 'ffmpeg-1013', ffmpegName()), '');
    assert.equal(discoverPlaywrightFfmpeg(), join(root, 'ffmpeg-1013', ffmpegName()));
  } finally {
    if (prev === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH;
    else process.env.PLAYWRIGHT_BROWSERS_PATH = prev;
    rmSync(root, { recursive: true, force: true });
  }
});
