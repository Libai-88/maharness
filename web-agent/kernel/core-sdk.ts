/**
 * kernel/core-sdk.ts —— 第一方 core 插件的运行时 SDK。
 *
 * core 与 kernel 由同一仓库、同一版本发布，core 可以使用内核机制；但第三方插件
 * 不应依赖这个文件。用户插件只允许 import `kernel/plugin-api`。
 *
 * 这不是“更宽的公共 API”，而是“第一方实现层”：新增导出只服务 core，不承诺
 * 对第三方稳定。kernel/tests/dependency-boundary.spec.ts 会拒绝 plugins/ 导入它。
 *
 * 实现按机制域收在 `core-sdk/` 下；本文件只保留 6 个域入口，避免继续摊成
 * 40 条平铺导出。域内模块仍是第一方实现，不是公共契约。
 */
export * from './plugin-api';
export * from './core-sdk/runtime';
export * from './core-sdk/model';
export * from './core-sdk/content';
export * from './core-sdk/tools';
export * from './core-sdk/plugins';
