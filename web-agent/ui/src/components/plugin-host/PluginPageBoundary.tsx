import { Component, type ReactNode } from 'react';
import { ShieldAlert } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

/** 插件页面的错误边界：插件提供的页面/片段出问题时只坏这一页，不连累整个界面 */
export default class PluginPageBoundary extends Component<{ children: ReactNode; pluginId: string }, { error: string | null }> {
  state: { error: string | null } = { error: null };
  static getDerivedStateFromError(err: unknown): { error: string } {
    return { error: err instanceof Error ? err.message : String(err) };
  }
  render() {
    if (this.state.error) {
      return (
        <div className="pl-bay-fault flex min-h-0 min-w-0 flex-1 flex-col">
          <Alert variant="destructive" className="pl-fault m-4 w-auto">
            <ShieldAlert />
            <AlertTitle>插件页面渲染失败</AlertTitle>
            <AlertDescription>
              {this.props.pluginId}：{this.state.error}
            </AlertDescription>
          </Alert>
        </div>
      );
    }
    return this.props.children;
  }
}
