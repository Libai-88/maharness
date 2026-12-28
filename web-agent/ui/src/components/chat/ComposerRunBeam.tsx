import { useEffect, useState, type CSSProperties } from 'react';
import { BorderBeam } from 'border-beam';

function useDarkTheme() {
  const [dark, setDark] = useState(() => typeof document !== 'undefined' && document.documentElement.classList.contains('dark'));
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setDark(root.classList.contains('dark'));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['class', 'data-theme'] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReduced(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);
  return reduced;
}

/**
 * 运行态流光描边（LeiBox border-beam · MIT，上游 border-beam@1.4.1）。
 * 只在真实 streaming 阶段出现，贴在输入卡片底边，不拦截指针事件；减弱动效下完全不渲染动画。
 */
export default function ComposerRunBeam() {
  const dark = useDarkTheme();
  const reducedMotion = usePrefersReducedMotion();
  if (reducedMotion) return null;
  return (
    <BorderBeam
      size="line"
      colorVariant="forest"
      theme={dark ? 'dark' : 'light'}
      strength={1}
      duration={2.8}
      borderRadius={19}
      className="chat-run-beam"
      style={
        {
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          // 输入卡片 20px 外圆角 + 1px 边框，流光贴在卡片内可绘制区域（19px 内圆角）。
          borderRadius: 19,
          // 上游 line 尺寸在浅色主题下描边很淡；按主题微调强度，保持克制但清晰可见。
          '--beam-stroke-opacity': dark ? 0.9 : 2.4,
          '--beam-inner-opacity': dark ? 1.1 : 1.7,
          '--beam-bloom-opacity': dark ? 1 : 1.8,
        } as CSSProperties
      }
      data-testid="composer-run-beam"
      aria-hidden="true"
    >
      <span className="chat-run-beam-fill" />
    </BorderBeam>
  );
}
