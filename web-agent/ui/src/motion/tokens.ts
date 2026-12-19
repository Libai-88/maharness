import type { Transition, Variants } from 'motion/react';

/** 与 index.css 的 --motion-fast/base/slow 保持同一套节奏，JS 侧只负责状态驱动的落位。 */
export const DURATION = {
  fast: 0.12,
  peek: 0.14,
  base: 0.18,
  slow: 0.26,
} as const;

/** 与 --ease-snappy / --ease-glide 对齐的贝塞尔曲线。 */
export const EASE_SNAPPY: [number, number, number, number] = [0.23, 1, 0.32, 1];
export const EASE_GLIDE: [number, number, number, number] = [0.32, 0.72, 0, 1];

/** 列表让位用高阻尼弹簧：有分量，但看不到回弹。 */
export const SPRING_SETTLE: Transition = { type: 'spring', stiffness: 420, damping: 38, mass: 0.9 };
export const SPRING_SOFT: Transition = { type: 'spring', stiffness: 260, damping: 30, mass: 0.9 };

export const rise: Variants = {
  hidden: { opacity: 0, y: 4 },
  visible: { opacity: 1, y: 0, transition: { duration: DURATION.base, ease: EASE_SNAPPY } },
  exit: { opacity: 0, y: 4, transition: { duration: DURATION.fast, ease: EASE_SNAPPY } },
};

export const settle: Variants = {
  hidden: { opacity: 0, y: 6 },
  visible: { opacity: 1, y: 0, transition: { duration: DURATION.base, ease: EASE_SNAPPY } },
  exit: { opacity: 0, y: 4, transition: { duration: DURATION.fast, ease: EASE_SNAPPY } },
};

export const settleX: Variants = {
  hidden: { opacity: 0, x: 4 },
  visible: { opacity: 1, x: 0, transition: { duration: DURATION.peek, ease: EASE_SNAPPY } },
  exit: { opacity: 0, x: 4, transition: { duration: DURATION.fast, ease: EASE_SNAPPY } },
};

export const pushIn: Variants = {
  hidden: { opacity: 0, x: -6 },
  visible: { opacity: 1, x: 0, transition: { duration: DURATION.base, ease: EASE_SNAPPY } },
  exit: { opacity: 0, x: -4, transition: { duration: DURATION.fast, ease: EASE_SNAPPY } },
};

export const fade: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { duration: DURATION.base, ease: EASE_SNAPPY } },
  exit: { opacity: 0, transition: { duration: DURATION.fast, ease: EASE_SNAPPY } },
};

export const collapse: Variants = {
  hidden: { height: 0, opacity: 0 },
  visible: {
    height: 'auto',
    opacity: 1,
    transition: { height: { duration: DURATION.base, ease: EASE_SNAPPY }, opacity: { duration: DURATION.base, ease: EASE_SNAPPY } },
  },
  exit: {
    height: 0,
    opacity: 0,
    transition: { height: { duration: DURATION.fast, ease: EASE_SNAPPY }, opacity: { duration: DURATION.fast, ease: EASE_SNAPPY } },
  },
};
