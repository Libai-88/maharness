import { Component, type ErrorInfo, type ReactNode, useMemo } from 'react';
import { cn } from 'cn';
import type { ViewPayload } from '@/generated/ui';
import { ViewActionContext, type ViewActionRunner } from './actions';
import { ActionProvider, Renderer, StateProvider, VisibilityProvider, toEngineSpec, VIEW_ENGINE } from './engine';
import { ViewFallback } from './fallback';
import { registry, UnknownComponent } from './registry';
import { validateViewPayload } from './spec';

class RenderBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // 视图失败不能吃掉回答；只把错误留在控制台，正文仍由上层渲染。
    console.warn('[genui] 视图渲染失败', error, info.componentStack);
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export interface ViewProps {
  /** 未信任的线上 payload；先校验再渲染。 */
  payload: unknown;
  /** 动作出口；缺省时动作按钮禁用。 */
  onAction?: ViewActionRunner;
  className?: string;
}

/**
 * 唯一渲染入口：校验 → Provider → Renderer。
 * 所有视图都必须经过这里，禁止在聊天里直接内联 HTML/iframe。
 */
export function View({ payload, onAction, className }: ViewProps) {
  const validation = useMemo(() => validateViewPayload(payload), [payload]);
  if (!validation.ok) {
    return <ViewFallback payload={payload} issues={validation.issues} />;
  }

  const view = payload as ViewPayload;
  const actions = view.actions ?? [];
  const run: ViewActionRunner = (action, values) => {
    onAction?.(action, values);
  };

  return (
    <ViewActionContext.Provider value={{ actions, run }}>
      <div className={cn('min-w-0', className)} data-genui="view" data-genui-engine={VIEW_ENGINE.name}>
        <RenderBoundary
          key={`${view.meta.createdAt}:${view.spec.root}:${view.meta.sourceToolCallId ?? ''}`}
          fallback={<ViewFallback payload={payload} issues={[]} reason="视图渲染失败，已保留文字回答" />}
        >
          <StateProvider initialState={view.state ?? {}}>
            <VisibilityProvider>
              <ActionProvider handlers={{}}>
                <Renderer spec={toEngineSpec(view.spec)} registry={registry} fallback={UnknownComponent} />
              </ActionProvider>
            </VisibilityProvider>
          </StateProvider>
        </RenderBoundary>
      </div>
    </ViewActionContext.Provider>
  );
}
