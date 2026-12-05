/**
 * kernel/plugin-api.ts —— 稳定的插件公共契约（唯一允许用户插件依赖的内核入口）。
 *
 * 这里只放“插件作者需要知道的形状”：插件清单、生命周期上下文、工具/结果契约、
 * 循环钩子、任务契约、模型消息与能力描述。运行时实现（cache、budget、loader、
 * snapshot、sandbox、process host、skillsSync、fssearch 等）不属于公共契约，
 * 由 core-sdk.ts 提供给第一方 core 插件。
 *
 * 判断新导出是否该进这里：如果删掉它，第三方插件还能不能正常编写和加载？
 * 如果答案是“不能”，它才是公共契约；否则放回 core-sdk 或内核实现。
 */

export type * from './types';
export type * from './loop';
export type * from './task-contract';
export type * from './model-schema';
export type * from './plugin-manifest';

export { SERVICE_KEYS } from './loop';
export { PLUGIN_API_VERSION } from './plugin-manifest';
export { Service } from './service';
