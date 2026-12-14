/**
 * core/self-extend/shared.ts —— 自扩展模块共用的常量。
 *
 * 只放纯字面量、不引入任何依赖：既让 runtime.ts 专注生命周期，也不会改变 kernel 依赖面的计数。
 */
export const kinds = ['tool', 'service', 'context', 'listener', 'command', 'role', 'provider', 'persona', 'api'];
export const reserved =
  /^(service:)?(runner|chat|task-plugins|authorization|approvals?|secrets?|budget|cache|trace|runs?|persistence|model-call|scheduler|provider-gateway|tool-executor|config)$/;
export const lifecycle = new Set(['create_plugin', 'plugin_status', 'enable_plugin', 'disable_plugin', 'invoke_plugin']);
export const validId = /^[a-z0-9][a-z0-9-]{0,31}$/;
