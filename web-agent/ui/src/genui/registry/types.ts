import type { ReactNode } from 'react';

/** registry 的统一 props：目录已声明字段，运行时仍按 unknown 防御式读取。 */
export type GenUiProps = Record<string, unknown>;

/** 组件作者只关心 props + children；引擎的 element/emit 由 registry 适配层接住。 */
export interface GenUiViewProps {
  props: GenUiProps;
  children?: ReactNode;
}

export type GenUiComponent = (ctx: GenUiViewProps) => ReactNode;
