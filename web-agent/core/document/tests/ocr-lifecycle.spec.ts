import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import express from 'express';
import { registerMaterialRoutes } from '../../../server/routes/materials';
import { registerOcrRuntimeRoutes } from '../../../server/routes/ocr-models';
import type { RouteDeps } from '../../../server/http/scope';
import plugin from '../index';
import { closeBuiltinOcr, getBuiltinOcrRuntime, resolveOcrIdleMs, runBuiltinOcr } from '../ocr-host';
import { inspectOcrModels, uninstallBuiltinOcrModels } from '../ocr-models';
import { documentService } from '../service';

const MODEL_SRC = process.env.MAHARNESS_OCR_TEST_MODEL_DIR || 'D:/Temp/ocr-models';
const TMP_ROOT = existsSync('D:/Temp') ? 'D:/Temp' : process.cwd();
const HAS_MODELS = inspectOcrModels(MODEL_SRC).installed;

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(TMP_ROOT, prefix));
}

after(() => closeBuiltinOcr());

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function makeSamplePng(): Promise<Buffer> {
  const { createCanvas } = await import('@napi-rs/canvas');
  const canvas = createCanvas(720, 120);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 720, 120);
  ctx.fillStyle = '#111111';
  ctx.font = '40px "Microsoft YaHei"';
  ctx.fillText('性能测试报告', 40, 80);
  return canvas.toBuffer('image/png');
}

describe('内置 OCR 按需启停与资源治理', () => {
  it('resolveOcrIdleMs 校验边界并安全回退默认 120s', () => {
    assert.equal(resolveOcrIdleMs(0), 0);
    assert.equal(resolveOcrIdleMs(30_000), 30_000);
    assert.equal(resolveOcrIdleMs(600_000), 600_000);
    assert.equal(resolveOcrIdleMs(-1), 120_000);
    assert.equal(resolveOcrIdleMs(600_001), 120_000);
    assert.equal(resolveOcrIdleMs(1.5), 120_000);
    assert.equal(resolveOcrIdleMs(undefined), 120_000);
  });

  it('卸载模型只删除 4 个官方文件，保留目录内用户自建文件与目录本身', { skip: !HAS_MODELS }, async () => {
    const dir = makeTempDir('mh-ocr-uninstall-');
    try {
      for (const f of inspectOcrModels(MODEL_SRC).files) copyFileSync(join(MODEL_SRC, f.name), join(dir, f.name));
      const keepPath = join(dir, 'user-notes.txt');
      writeFileSync(keepPath, 'keep me');
      const before = inspectOcrModels(dir);
      assert.equal(before.installed, true);
      const status = await uninstallBuiltinOcrModels(dir);
      assert.equal(status.installed, false);
      assert.equal(existsSync(keepPath), true, '不得误删用户其它文件');
      assert.equal(existsSync(dir), true, '不得删除目录本身');
      const missing = await uninstallBuiltinOcrModels(join(dir, 'not-exist'));
      assert.equal(missing.installed, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('子进程懒启动、并发排队 idleMs=0 用完即停不误杀队列、RSS 回传、onUnload 与空闲计时器回收', { skip: !HAS_MODELS }, async () => {
    const png = await makeSamplePng();
    closeBuiltinOcr();
    assert.equal(getBuiltinOcrRuntime().state, 'stopped');
    assert.equal(getBuiltinOcrRuntime().rssBytes, 0);

    // 1) 两个并发任务同时进入队列，idleMs=0：第一个完成时 activeTasks 仍 >0，不得误杀第二个；队列耗尽后立即退出。
    const [r1, r2] = await Promise.all([
      runBuiltinOcr<{ lines: string[] }>(MODEL_SRC, 'image', png, { timeoutMs: 90_000, idleMs: 0 }),
      runBuiltinOcr<{ lines: string[] }>(MODEL_SRC, 'image', png, { timeoutMs: 90_000, idleMs: 0 }),
    ]);
    assert.ok(r1.lines.length > 0, '排队第 1 个任务必须成功返回文本');
    assert.ok(r2.lines.length > 0, '排队第 2 个任务也必须成功返回文本');
    assert.equal(getBuiltinOcrRuntime().running, false, 'idleMs=0 队列结束后子进程应立即关闭');

    // 2) 常驻模式：任务完成后子进程存活，回包捎带真实 RSS（rssMb > 0），无新增 IPC 条数
    const r3 = await runBuiltinOcr<{ lines: string[] }>(MODEL_SRC, 'image', png, { timeoutMs: 90_000, idleMs: 60_000 });
    assert.ok(r3.lines.length > 0);
    const live = getBuiltinOcrRuntime();
    assert.equal(live.running, true);
    assert.equal(live.state, 'idle');
    assert.equal(live.activeJobs, 0);
    assert.ok(live.rssMb > 50, `子进程 RSS 应真实回传（实测 ${live.rssMb} MB）`);
    assert.ok(live.idleRemainingMs !== null && live.idleRemainingMs > 0 && live.idleRemainingMs <= 60_000);
    assert.ok(live.jobsCompleted >= 1);

    // 3) service.stopOcrProcess 立即回收
    assert.ok(documentService.stopOcrProcess);
    const stopped = documentService.stopOcrProcess();
    assert.equal(stopped.running, false);
    assert.equal(stopped.state, 'stopped');
    assert.equal(getBuiltinOcrRuntime().pid, null);

    // 4) 插件 onUnload 立即回收
    await runBuiltinOcr<{ lines: string[] }>(MODEL_SRC, 'image', png, { timeoutMs: 90_000, idleMs: 60_000 });
    assert.equal(getBuiltinOcrRuntime().running, true);
    (plugin as unknown as { onUnload(): void }).onUnload();
    assert.equal(getBuiltinOcrRuntime().running, false);

    // 5) 短空闲时长自动回收
    await runBuiltinOcr<{ lines: string[] }>(MODEL_SRC, 'image', png, { timeoutMs: 90_000, idleMs: 1_000 });
    assert.equal(getBuiltinOcrRuntime().running, true);
    await sleep(1_800);
    assert.equal(getBuiltinOcrRuntime().running, false, '空闲计时器到期后应自动 SIGKILL 回收');
  });

  it('HTTP 部分更新 engine/idleMs、保留外部命令字段、新 stop/uninstall 路由与 capabilities.runtime', { skip: !HAS_MODELS }, async () => {
    const root = makeTempDir('mh-ocr-http-');
    const modelDir = join(root, 'ocr-models');
    mkdirSync(modelDir, { recursive: true });
    for (const f of inspectOcrModels(MODEL_SRC).files) copyFileSync(join(MODEL_SRC, f.name), join(modelDir, f.name));
    writeFileSync(join(modelDir, 'keep.txt'), 'user file');

    const app = express();
    app.use(express.json({ limit: '1mb' }));
    const config = new Map<string, unknown>();
    config.set('document.ocr', { command: '/opt/tess', args: ['{file}', 'stdout'], engine: 'auto' });
    const deps = {
      store: null,
      kernel: {
        rootDir: root,
        paths: { data: root },
        config: {
          get: (k: string, f: unknown) => (config.has(k) ? config.get(k) : f),
          setPersistent: (k: string, v: unknown) => config.set(k, v),
        },
        plugins: { resolveService: (id: string) => (id === 'service:document' ? documentService : undefined), list: () => [] },
      },
    } as unknown as RouteDeps;
    registerMaterialRoutes(app, deps);
    registerOcrRuntimeRoutes(app, deps);
    const server = await new Promise<ReturnType<typeof app.listen>>((r) => {
      const s = app.listen(0, '127.0.0.1', () => r(s));
    });
    try {
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const put = (body: unknown) =>
        fetch(`${base}/api/document/ocr`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });

      const rIdle = await put({ idleMs: 0 });
      assert.equal(rIdle.status, 200, await rIdle.clone().text());
      const idleBody = (await rIdle.json()) as { config: { idleMs: number; command?: string; args?: string[] } };
      assert.equal(idleBody.config.idleMs, 0);
      assert.equal(idleBody.config.command, '/opt/tess', '部分更新 idleMs 必须保留原有 command');
      assert.deepEqual(idleBody.config.args, ['{file}', 'stdout']);

      assert.equal((await put({ idleMs: 700_000 })).status, 400);
      assert.equal((await put({ idleMs: 12.5 })).status, 400);
      assert.equal((await put({ engine: 'unknown-engine' })).status, 400);

      // 切 external 触发后端立即停子进程（此处子进程未启动也应幂等成功）
      const rExt = await put({ engine: 'external' });
      assert.equal(rExt.status, 200);
      const extBody = (await rExt.json()) as { config: { engine: string; idleMs: number } };
      assert.equal(extBody.config.engine, 'external');
      assert.equal(extBody.config.idleMs, 0);

      const rStop = await fetch(`${base}/api/document/ocr/process/stop`, { method: 'POST' });
      assert.equal(rStop.status, 200);
      const stopBody = (await rStop.json()) as { ok: boolean; runtime: { running: boolean; state: string } };
      assert.equal(stopBody.ok, true);
      assert.equal(stopBody.runtime.running, false);
      assert.equal(stopBody.runtime.state, 'stopped');

      const cap = (await (await fetch(`${base}/api/materials/capabilities`)).json()) as {
        ocr: { runtime: { running: boolean; state: string } | null; config: { idleMs?: number } };
      };
      assert.ok(cap.ocr.runtime, 'capabilities.ocr 必须返回 runtime 快照');
      assert.equal(cap.ocr.runtime?.running, false);
      assert.equal(cap.ocr.config.idleMs, 0);

      const rUn = await fetch(`${base}/api/document/ocr/models/uninstall`, { method: 'POST' });
      assert.equal(rUn.status, 200, await rUn.clone().text());
      const unBody = (await rUn.json()) as { ok: boolean; status: { installed: boolean } };
      assert.equal(unBody.status.installed, false);
      assert.equal(existsSync(join(modelDir, 'keep.txt')), true, 'HTTP 卸载同样不得误删用户文件');
    } finally {
      await new Promise((r) => server.close(() => r(null)));
      closeBuiltinOcr();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
