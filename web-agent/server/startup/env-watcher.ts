/**
 * server/startup/env-watcher.ts —— .env 热更新监听。
 *
 * 与插件文件同一心智模型：.env 改动 → 刷新 process.env → bumpEnv 依赖版本 → 只重载 watchEnv 插件。
 * L3：监听所在目录而非单文件，兼容 Windows 编辑器「临时文件 + 重命名」保存方式。
 */
import dotenv from 'dotenv';
import { readFileSync, watch } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Kernel } from '../../kernel';
import type { ServerLifecycle } from '../lifecycle';

/** 计算 .env 前后快照中发生变化的 key（含新增/删除）。 */
function diffEnvKeys(parsed: Record<string, string>, previous: Record<string, string>): string[] {
  return [...new Set([...Object.keys(parsed), ...Object.keys(previous)])].filter((key) => parsed[key] !== previous[key]);
}

/** 持有 .env 解析快照与串行重载队列；apply() 在防抖触发时执行。 */
class EnvReloader {
  lastEnv: Record<string, string> = {};
  reload: Promise<void> = Promise.resolve();
  constructor(private readonly kernel: Kernel) {
    try {
      this.lastEnv = dotenv.parse(readFileSync(join(process.cwd(), '.env'), 'utf-8'));
    } catch {
      /* .env 尚不存在：以空快照起步 */
    }
  }

  apply(): void {
    let parsed: Record<string, string>;
    try {
      parsed = dotenv.parse(readFileSync(join(process.cwd(), '.env'), 'utf-8'));
    } catch {
      parsed = {}; // .env 被删除/暂不可读：视为全部 key 清空
    }
    const changed = diffEnvKeys(parsed, this.lastEnv);
    this.lastEnv = parsed;
    if (!changed.length) return;
    dotenv.config({ override: true }); // 重新读取 .env 覆盖旧值
    console.log(`[env] .env 已变更（${changed.join(', ')}），刷新环境变量并热重载受影响插件`);
    // v3.1 依赖驱动智能重载：env 依赖版本递增 → 只重载声明了 watchEnv 的插件
    this.kernel.plugins.bumpEnv(changed);
    this.reload = this.reload
      .then(() => this.kernel.plugins.reloadChanged())
      .then((changedIds) => {
        if (changedIds.length) console.log(`[env] 已重载依赖变化的插件: ${changedIds.join(', ')}`);
      })
      .catch(() => undefined);
  }
}

/** 在 .env 所在目录挂 watcher；返回关闭函数。 */
function attachEnvWatcher(envDir: string, reloader: EnvReloader): () => void {
  let envTimer: NodeJS.Timeout | null = null;
  let envWatcher: ReturnType<typeof watch> | null = null;
  let watchingEnv = true;
  const close = () => {
    watchingEnv = false;
    if (envTimer) {
      clearTimeout(envTimer);
      envTimer = null;
    }
    try {
      envWatcher?.close();
    } catch {
      /* 忽略 */
    }
    envWatcher = null;
  };
  try {
    envWatcher = watch(envDir, (_event, filename) => {
      if (!watchingEnv || filename !== '.env') return;
      if (envTimer) clearTimeout(envTimer);
      envTimer = setTimeout(() => reloader.apply(), 500);
    });
    console.log(`[env] 监听 ${envDir}（.env 变更将热重载插件）`);
    // 监听句柄不钉住事件循环（B16 防御）：嵌入方忘记 closeEnvWatcher 也不会退不出去。
    envWatcher?.unref?.();
  } catch (err) {
    console.warn('[env] .env 监听不可用（改动后需重启生效）:', err instanceof Error ? err.message : String(err));
  }
  return close;
}

/** 开始监听 .env；返回显式关闭函数，并接入 lifecycle 释放链。 */
export function watchEnvFile(kernel: Kernel, lifecycle: ServerLifecycle): () => void {
  const reloader = new EnvReloader(kernel);
  const closeEnvWatcher = attachEnvWatcher(dirname(join(process.cwd(), '.env')), reloader);
  lifecycle.defer(async () => {
    closeEnvWatcher();
    await reloader.reload;
  });
  return closeEnvWatcher;
}
