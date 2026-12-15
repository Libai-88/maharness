import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Copy, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { APP_VERSION } from '../voice';

type Scope = 'app' | 'view';

interface Props {
  children: ReactNode;
  scope?: Scope;
  /** 切换页面/会话时自动清掉旧的错误，避免一个坏页面把后面的页面一起卡住 */
  resetKey?: string;
  onBack?: () => void;
}

interface State {
  error: Error | null;
  componentStack: string;
}

function diagnosticText(error: Error, componentStack: string): string {
  return [
    `maharness ${APP_VERSION}`,
    `时间：${new Date().toISOString()}`,
    `地址：${typeof location === 'undefined' ? '' : location.href}`,
    `错误：${error.name}: ${error.message}`,
    error.stack ?? '',
    componentStack,
  ].join('\n');
}

/** 应用壳层与懒加载页面的错误边界：一个页面坏掉时，至少用户还能看懂、还能回去。 */
export class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null, componentStack: '' };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ui] 页面渲染异常:', error, info.componentStack);
    this.setState({ componentStack: info.componentStack ?? '' });
  }

  componentDidUpdate(previous: Props): void {
    if (previous.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null, componentStack: '' });
    }
  }

  private reset = (): void => {
    this.setState({ error: null, componentStack: '' });
  };

  private copy = (): void => {
    const { error, componentStack } = this.state;
    if (!error) return;
    const text = diagnosticText(error, componentStack);
    if (!navigator.clipboard?.writeText) {
      toast.error('当前浏览器不允许复制，请手动截图给开发者');
      return;
    }
    void navigator.clipboard
      .writeText(text)
      .then(() => toast.success('诊断信息已复制'))
      .catch(() => toast.error('复制失败，请手动截图给开发者'));
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;

    const view = this.props.scope === 'view';
    return (
      <div
        role="alert"
        className={
          view
            ? 'flex min-h-40 flex-1 flex-col items-center justify-center gap-3 p-6 text-center'
            : 'flex h-[100dvh] w-full items-center justify-center bg-background p-6'
        }
      >
        <div className="flex w-full max-w-md flex-col items-center gap-3 rounded-2xl border border-border bg-card p-6 text-center shadow-sm">
          <AlertTriangle className="size-7 text-destructive" aria-hidden />
          <h1 className="text-base font-semibold text-foreground">{view ? '这个页面没有加载出来' : '页面遇到了一个错误'}</h1>
          <p className="text-sm leading-6 text-muted-foreground">
            {view ? '其他页面和会话不受影响，可以回到对话继续。' : '会话记录还在本地。可以先重新加载；如果反复出现，把诊断信息发给开发者。'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <Button size="sm" onClick={() => location.reload()}>
              <RotateCcw data-icon="inline-start" />
              重新加载
            </Button>
            {view && this.props.onBack && (
              <Button size="sm" variant="outline" onClick={this.props.onBack}>
                回到对话
              </Button>
            )}
            {!view && (
              <Button size="sm" variant="outline" onClick={this.reset}>
                再试一次
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={this.copy}>
              <Copy data-icon="inline-start" />
              复制诊断信息
            </Button>
          </div>
          <details className="w-full text-left text-xs text-muted-foreground">
            <summary className="cursor-pointer select-none">查看错误摘要</summary>
            <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted p-3">
              {error.name}: {error.message}
            </pre>
          </details>
        </div>
      </div>
    );
  }
}
