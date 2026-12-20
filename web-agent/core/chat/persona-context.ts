/**
 * persona-context.ts —— 人设上下文的最小净化规则，以及「常驻 / 条件激活」拆分。
 *
 * 默认人设允许 content 为空（用户未填写时不该影响模型），但空字符串一旦作为
 * `role=user` 消息发给 OpenAI 兼容 provider，会被严格实现判为 invalid_request。
 * 过滤放在消息生成入口，避免每个调用方各自记这条协议约束。
 *
 * 缓存前缀约定：
 * - stable：配置人设 + 未声明条件激活的插件人设 → 进入请求头部，同会话字节稳定；
 * - activated：条件人设且本轮命中关键词/工具 → 只放尾部临时上下文，不写历史。
 */
import type { LLMMessage, PersonaDef } from '../../kernel/plugin-api';
import { isConditionalPersona, isPersonaActive, type PersonaActivationContext } from './persona-activation';

export interface ConfiguredPersona {
  name: string;
  content: string;
}

export interface PersonaContextParts {
  stable: LLMMessage[];
  activated: LLMMessage[];
}

export type PersonaContextPartition = 'all' | 'stable' | 'activated';

export function hasPersonaContent(persona: { content: string }): boolean {
  return persona.content.trim().length > 0;
}

interface ResolvedPersona {
  id: string;
  content: string;
  source: string;
  trust: 'user' | 'reference';
  conditional: boolean;
  active: boolean;
}

function resolvePersonas(
  configuredPersonas: readonly ConfiguredPersona[],
  pluginPersonas: readonly PersonaDef[],
  activation?: PersonaActivationContext,
): ResolvedPersona[] {
  const configured: ResolvedPersona[] = configuredPersonas
    .map((persona, index) => ({ persona, index }))
    .filter(({ persona }) => hasPersonaContent(persona))
    .map(({ persona, index }) => ({
      id: `user-persona:${index}`,
      content: persona.content,
      source: `user-persistent:${persona.name}`,
      trust: 'user' as const,
      conditional: false,
      active: true,
    }));
  const plugins: ResolvedPersona[] = pluginPersonas
    .filter((persona) => persona.id !== 'user-rules' && hasPersonaContent(persona))
    .sort((left, right) => (right.priority ?? 0) - (left.priority ?? 0) || left.id.localeCompare(right.id))
    .map((persona) => ({
      id: persona.id,
      content: persona.content,
      source: `${persona.id === 'skills-rules' ? 'skill-guidance' : 'plugin-persona'}:${persona.name}`,
      trust: 'reference' as const,
      conditional: isConditionalPersona(persona),
      active: isPersonaActive(persona, activation),
    }));
  return [...configured, ...plugins];
}

function toMessage(persona: ResolvedPersona): LLMMessage {
  return {
    role: 'user',
    content: persona.content,
    context: {
      id: persona.id,
      source: persona.source,
      scope: 'workspace',
      trust: persona.trust,
      retention: persona.conditional ? 'ephemeral' : 'required',
    },
  };
}

/** 拆分常驻人设（稳定头）与条件激活人设（尾部临时上下文）；未激活的条件人设两边都不出现。 */
export function personaContextParts(
  configuredPersonas: readonly ConfiguredPersona[],
  pluginPersonas: readonly PersonaDef[],
  activation?: PersonaActivationContext,
): PersonaContextParts {
  const resolved = resolvePersonas(configuredPersonas, pluginPersonas, activation);
  return {
    stable: resolved.filter((persona) => !persona.conditional).map(toMessage),
    activated: resolved.filter((persona) => persona.conditional && persona.active).map(toMessage),
  };
}

/** 把配置人设与插件人设合并成模型上下文（全量，兼容旧调用方）；空白人设不产生消息。 */
export function personaContextMessages(
  configuredPersonas: readonly ConfiguredPersona[],
  pluginPersonas: readonly PersonaDef[],
  activation?: PersonaActivationContext,
): LLMMessage[] {
  return resolvePersonas(configuredPersonas, pluginPersonas, activation)
    .filter((persona) => persona.active)
    .map(toMessage);
}
