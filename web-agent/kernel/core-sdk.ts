/**
 * kernel/core-sdk.ts —— 第一方 core 插件的运行时 SDK。
 *
 * core 与 kernel 由同一仓库、同一版本发布，core 可以使用内核机制；但第三方插件
 * 不应依赖这个文件。用户插件只允许 import `kernel/plugin-api`。
 *
 * 这不是“更宽的公共 API”，而是“第一方实现层”：新增导出只服务 core，不承诺
 * 对第三方稳定。kernel/tests/dependency-boundary.spec.ts 会拒绝 plugins/ 导入它。
 */
export * from './plugin-api';
export { makeRunner, resolveRunnerFactory } from './loop';
export * from './cache';
export * from './budget';
export * from './context';
export * from './model-call';
export * from './model-response';
export * from './modelCatalog';
export * from './material';
export * from './tokens';
export * from './sandbox';
export * from './tool-contract';
export * from './tool-privilege';
export * from './plugin-review';
export * from './execution-pool';
export * from './rules';
export * from './validate';
export * from './shared';
export * from './vectors';
export * from './frontmatter';
export * from './error-policy';
export * from './write-lock';
export * from './task-plugins';
export * from './run';
export * from './tool-journal';
export * from './tool-discovery';
export * from './task-verifier';
export * from './skillsSync';
export * from './plugin-snapshot';
export * from './plugin-process';
export * from './plugin-loader';
export * from './plugin-files';
export * from './input-diagnostics';
export * from './history-tools';
export * from './content-safety';
export * from './config';
export * from './capability-identity';
export * from './bus';
export * from './provider-gateway';
export * from './fssearch';
export * from './plugin-trial';
