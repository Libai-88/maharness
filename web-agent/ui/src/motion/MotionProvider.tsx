import type { ReactNode } from 'react';
import { LazyMotion, MotionConfig } from 'motion/react';
import { SPRING_SETTLE } from './tokens';

const loadFeatures = () => import('./features').then((mod) => mod.default);

/**
 * 全站动效基座：
 * - LazyMotion 异步装布局特性包，不把整套 motion 塞进主入口；
 * - MotionConfig 跟随系统「减少动态效果」，并给全站一个高阻尼弹簧默认值。
 * CSS 动效（Radix 浮层、hover/focus、呼吸点、shimmer）保持原样，不在这里接管。
 */
export function MotionProvider({ children }: { children: ReactNode }) {
  return (
    <LazyMotion features={loadFeatures}>
      <MotionConfig reducedMotion="user" transition={SPRING_SETTLE}>
        {children}
      </MotionConfig>
    </LazyMotion>
  );
}
