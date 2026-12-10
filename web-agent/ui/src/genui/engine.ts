/**
 * engine.ts —— 生成式 UI 的渲染引擎适配层。
 *
 * 选型：@json-render/react 0.24.0（Apache-2.0）。
 * 全项目只有这一层直接依赖引擎；View.tsx 与 registry 不 import 引擎实现细节。
 * 如果 P0 bake-off 推翻选型，替换本文件即可，IR 与目录不动。
 */
import { Renderer, StateProvider, VisibilityProvider, ActionProvider } from '@json-render/react';
import type { Spec } from '@json-render/core';

export { Renderer, StateProvider, VisibilityProvider, ActionProvider };

/** 引擎自己的 Spec 类型；适配层负责把线上 ViewSpec 转过去。 */
export type EngineSpec = Spec;

export function toEngineSpec(spec: unknown): EngineSpec {
  return spec as EngineSpec;
}

export const VIEW_ENGINE = {
  name: '@json-render/react',
  version: '0.24.0',
  license: 'Apache-2.0',
} as const;

export type ViewEngineName = (typeof VIEW_ENGINE)['name'];
