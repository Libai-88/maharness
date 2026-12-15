/**
 * persona-context.ts —— 人设上下文的最小净化规则。
 *
 * 默认人设允许 content 为空（用户未填写时不该影响模型），但空字符串一旦作为
 * `role=user` 消息发给 OpenAI 兼容 provider，会被严格实现判为 invalid_request。
 * 过滤放在消息生成入口，避免每个调用方各自记这条协议约束。
 */
import type { LLMMessage, PersonaDef } from '../../kernel/plugin-api';
import { isPersonaActive, type PersonaActivationContext } from './persona-activation';

export interface ConfiguredPersona {
  name: string;
  content: string;
}

export function hasPersonaContent(persona: { content: string }): boolean {
  return persona.content.trim().length > 0;
}

/** 把配置人设与插件人设合并成模型上下文；空白人设不产生消息。 */
export function personaContextMessages(
  configuredPersonas: readonly ConfiguredPersona[],
  pluginPersonas: readonly PersonaDef[],
  activation?: PersonaActivationContext,
): LLMMessage[] {
  const configured = configuredPersonas
    .map((persona, index) => ({ persona, index }))
    .filter(({ persona }) => hasPersonaContent(persona))
    .map(({ persona, index }) => ({
      id: `user-persona:${index}`,
      content: persona.content,
      source: `user-persistent:${persona.name}`,
      trust: 'user' as const,
    }));
  const plugins = pluginPersonas
    .filter((persona) => persona.id !== 'user-rules' && hasPersonaContent(persona) && isPersonaActive(persona, activation))
    .sort((left, right) => (right.priority ?? 0) - (left.priority ?? 0) || left.id.localeCompare(right.id))
    .map((persona) => ({
      id: persona.id,
      content: persona.content,
      source: `${persona.id === 'skills-rules' ? 'skill-guidance' : 'plugin-persona'}:${persona.name}`,
      trust: 'reference' as const,
    }));
  return [...configured, ...plugins].map((persona) => ({
    role: 'user' as const,
    content: persona.content,
    context: {
      id: persona.id,
      source: persona.source,
      scope: 'workspace' as const,
      trust: persona.trust,
      retention: 'required' as const,
    },
  }));
}
