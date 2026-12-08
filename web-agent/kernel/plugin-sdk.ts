/**
 * kernel/plugin-sdk.ts —— 旧版插件 SDK 入口（兼容层，deprecated）。
 *
 * 新代码：
 * - 用户插件只允许 `kernel/plugin-api`；
 * - 第一方 core 插件使用 `kernel/core-sdk`。
 *
 * 保留本文件只为已存在的第三方插件不立即断裂。它不再扩大公共契约；
 * 依赖边界测试会拒绝 core/ 与 plugins/ 的新代码继续 import 它。
 */
export * from './core-sdk';
