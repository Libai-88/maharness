/**
 * server/startup/bootstrap.ts —— 启动期资源装配（Kernel / Store / 密钥 / 种子）。
 *
 * 只负责「把运行时建起来并接入 lifecycle 释放链」，不注册任何 HTTP 路由或中间件。
 * 从 server/index.ts 拆出，保证入口文件只保留编排顺序。
 */
import { join } from 'node:path';
import { Kernel } from '../../kernel';
import { Store, hasEncryptedProviderKeys } from '../db';
import { createSecretBox } from '../../kernel/secret-box';
import { seedDefaultPersona } from '../seed-defaults';
import { discoverProviders } from '../host/adapters/chat';
import { installApprovalAudit } from '../approval-recovery';
import { resolveSecretKey } from '../secrets';
import { resolveDeployMode, type DeployConfig } from '../deploy-mode';
import { assertTenantStorage, invalidateTenantStorage } from '../tenant-quota';
import { assertTenantToolCall } from '../tenant-limits';
import { isSafeWorkspaceRoot } from '../routes/workspaces';
import type { ServerLifecycle } from '../lifecycle';
import { startupMark, startupSpan } from './profile';

export interface RuntimeBootstrap {
  rootDir: string;
  port: number;
  deployConfig: DeployConfig;
  kernel: Kernel;
  store: Store;
  keyInfo: ReturnType<typeof resolveSecretKey>;
}

/** 首次启动把 .env 中发现的供应商导入数据库；之后 DB 为唯一来源。 */
function seedProvidersFromEnv(store: Store): void {
  if (store.listProviders().length !== 0) return;
  const envCfgs = discoverProviders();
  for (const c of envCfgs) {
    store.upsertProvider({
      id: c.id,
      label: c.id.toUpperCase(),
      baseUrl: c.baseUrl,
      apiKey: c.apiKey,
      model: c.model,
      priceIn: c.inputPrice,
      priceOut: c.outputPrice,
    });
  }
  if (envCfgs.length) console.log(`[seed] 已从 .env 导入 ${envCfgs.length} 个供应商到本地数据库`);
}

/** A7-2：把「密钥不可解」的既成事实打出来，避免用户只在请求 401 时才发现。 */
function reportKeyStatus(store: Store): void {
  const ks = store.keyStatus();
  if (!ks.hasMasterKey && ks.hasCiphertext) {
    console.error(
      `[secret] 本次运行没有可用主密钥：${ks.broken.length} 个供应商的密钥无法解密，` +
        '请在设置页重新录入，或恢复 data/secret.key 后重启（详见 /api/security）',
    );
  } else if (ks.broken.length) {
    console.error(
      `[secret] ${ks.broken.length} 个供应商的 api_key 不可解：` +
        ks.broken.map((b) => `${b.id}(${b.reason})`).join(', ') +
        ' —— 请在设置页重新录入',
    );
  }
}

/** A6-2：危险根（盘符根/家目录及其祖先/系统目录）不作为工作区登记。 */
function seedWorkspace(store: Store, sandbox: string): void {
  if (store.listWorkspaces().some((w) => w.path === sandbox)) return;
  if (isSafeWorkspaceRoot(sandbox)) store.addWorkspace(sandbox);
  else console.warn(`[seed] 已跳过危险的 SANDBOX_ROOT 工作区登记：${sandbox}（文件系统根/家目录/系统目录不可作为工作区）`);
}

/** 用主密钥策略创建 Store（含凭据加密与检查点保留期），并回报密钥状态。 */
function openStore(
  kernel: Kernel,
  secretBox: ReturnType<typeof createSecretBox>,
): { store: Store; keyInfo: ReturnType<typeof resolveSecretKey> } {
  // 凭据加密：data/secret.key 主密钥；api_key 加密落库，读取时解密。
  // A7-3：主密钥缺失/异常时不再静默重建——有密文时按 resolveSecretKey 策略处理并显式告警。
  const keyInfo = resolveSecretKey(kernel.paths.data, {
    hasExistingCiphertext: () => hasEncryptedProviderKeys(kernel.paths.dbFile),
  });
  secretBox.configure(keyInfo.key);
  if (keyInfo.state !== 'ok') {
    const line = `[secret] ${keyInfo.path}：${keyInfo.message}`;
    if (keyInfo.state === 'created') console.log(line);
    else console.error(`[secret] 主密钥异常（${keyInfo.state}）—— ${line}`);
  }
  Store.autoMaintain(kernel.paths.dbFile);
  const store = new Store(kernel.paths.dbFile, {
    secretKey: keyInfo.key,
    masterKey: keyInfo,
    migrationSources: {
      configFile: kernel.paths.configFile,
      pluginDirs: [join(kernel.paths.root, 'core'), process.env.AGENT_USER_PLUGINS_DIR || join(kernel.paths.root, 'plugins')],
    },
    checkpointRetentionMs: kernel.config.get<number>('checkpoint.retentionDays', 30) * 24 * 60 * 60 * 1000,
  });
  return { store, keyInfo };
}

function configureTenantQuota(kernel: Kernel, store: Store): void {
  kernel.tenantQuota = {
    assertWritable(tenantId: string, additionalBytes: number): void {
      assertTenantStorage({
        base: kernel.config.get<string>('sandboxRoot', kernel.rootDir),
        tenantId,
        limitBytes: store.getTenant(tenantId)?.maxStorageBytes ?? 0,
        additionalBytes,
      });
    },
    assertToolCall(tenantId: string): void {
      assertTenantToolCall(tenantId, store.getTenant(tenantId)?.maxToolCallsPerMinute ?? 0);
    },
    invalidate(tenantId: string): void {
      invalidateTenantStorage(tenantId);
    },
  };
}

/** 解析部署模式并创建 Kernel/Store；返回前完成密钥配置、种子与审计安装。 */
export async function bootstrapRuntime(lifecycle: ServerLifecycle): Promise<RuntimeBootstrap> {
  startupMark('bootstrap:begin');
  const rootDir = process.env.AGENT_ROOT ?? process.cwd();
  const port = Number(process.env.PORT ?? 3000);
  // API-02：部署模式解析与启动自检——local/trusted/remote；安全前置不满足时 fail-closed 拒绝启动。
  const deploy = resolveDeployMode();
  if (!deploy.ok) {
    for (const e of deploy.errors) console.error(`[deploy] ${e}`);
    throw new Error(`部署模式配置未通过启动自检（MAHARNESS_MODE=${process.env.MAHARNESS_MODE ?? 'local'}）`);
  }
  const deployConfig = deploy.config;
  // AGENT_DATA_DIR 与 AGENT_USER_PLUGINS_DIR 支持嵌入测试使用临时目录。
  const secretBox = createSecretBox();
  const kernel = new Kernel(
    rootDir,
    { sandboxRoot: process.env.SANDBOX_ROOT ?? rootDir },
    {
      dataDir: process.env.AGENT_DATA_DIR || undefined,
      userPluginsDir: process.env.AGENT_USER_PLUGINS_DIR || undefined,
      secrets: secretBox,
    },
  );
  let ownedStore: Store | undefined;
  let stopApprovalAudit: (() => void) | undefined;
  lifecycle.defer(async () => {
    try {
      await kernel.stop();
    } finally {
      try {
        stopApprovalAudit?.();
      } finally {
        ownedStore?.close();
      }
    }
  });
  const { store, keyInfo } = await startupSpan('bootstrap:open-store', async () => openStore(kernel, secretBox));
  ownedStore = store;
  await startupSpan('bootstrap:kernel-start', () => kernel.start());
  stopApprovalAudit = installApprovalAudit(kernel.bus, store);
  configureTenantQuota(kernel, store);
  seedProvidersFromEnv(store);
  seedDefaultPersona(store);
  reportKeyStatus(store);
  seedWorkspace(store, kernel.config.get<string>('sandboxRoot', rootDir));
  startupMark('bootstrap:end');
  return { rootDir, port, deployConfig, kernel, store, keyInfo };
}
