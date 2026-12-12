/**
 * ui/src/components/WorkbenchProjectsCard.tsx —— 工作台“项目”卡片
 *
 * 从 WorkbenchView 拆出：完整工作台插件未运行时，这里负责把入口置灰并给出原因。
 */
import { ArrowRight, FolderKanban } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';

export default function WorkbenchProjectsCard({
  projects,
  onOpenWorkbench,
}: {
  projects: { id: string; name: string }[];
  onOpenWorkbench?: () => void;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>项目</CardTitle>
        <CardDescription>{onOpenWorkbench ? '工作台项目' : '完整工作台插件未运行'}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {projects.slice(0, 6).map((project) => (
          <button
            key={project.id}
            type="button"
            disabled={!onOpenWorkbench}
            className="flex items-center gap-2 rounded-md p-2 text-left hover:bg-muted"
            onClick={onOpenWorkbench}
          >
            <FolderKanban className="size-4 text-muted-foreground" />
            <span className="truncate text-sm">{project.name}</span>
            <ArrowRight className="ml-auto size-4 text-muted-foreground" />
          </button>
        ))}
        {!projects.length && <p className="text-sm text-muted-foreground">暂无项目，可在完整工作台中创建。</p>}
      </CardContent>
    </Card>
  );
}
