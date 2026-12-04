// ui/src/components/chat/WelcomeHero.tsx —— 空会话首屏
// 首屏决定「这软件像不像 2026 年的产品」，所以单独成件：
// 品牌徽记做成浮起的白瓷片，标题走页面主标题规格，能力状态收成低调小徽章，
// 建议入口从一条飘着的按钮改为两列起始卡（点一下就是一句可以直接发的话）。
import { ArrowUpRight, Sparkles } from 'lucide-react';
import BrandMark from '@/brand/BrandMark';
import HeroSticker from '../HeroSticker';
import { AGENT_NAME } from '../../voice';
import type { MaterialCapabilities } from '../../material-api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';

const SUGGESTIONS = ['总结文件并标注来源', '整理表格并生成汇总', '把资料制作成汇报演示', '读懂并对比论文', '把会议记录整理成纪要', '批量整理工作区文件'];

function CapabilityStates({ hasModels, capabilities }: { hasModels: boolean; capabilities: MaterialCapabilities | null }) {
  const states: [string, boolean][] = [
    ['模型', hasModels],
    ['文件处理', capabilities?.document ?? false],
    ['联网', capabilities?.search ?? false],
    ['OCR', Boolean(capabilities?.ocr?.status && capabilities.ocr.status !== 'disabled')],
  ];
  return (
    <div className="flex flex-wrap gap-1.5">
      {states.map(([label, available]) => (
        <Badge key={label} variant={available ? 'secondary' : 'outline'} className="gap-1.5">
          <span className={available ? 'size-1.5 rounded-full bg-primary' : 'size-1.5 rounded-full bg-muted-foreground/40'} />
          {label}
          <span className="text-muted-foreground">{available ? '可用' : '未配置'}</span>
        </Badge>
      ))}
    </div>
  );
}

function StarterCards({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="grid w-full gap-2 sm:grid-cols-2">
      {SUGGESTIONS.map((text) => (
        <Button
          key={text}
          variant="outline"
          className="h-auto justify-start gap-2 rounded-xl px-3 py-2 text-left text-[13px] font-normal shadow-2xs transition-shadow hover:shadow-sm"
          onClick={() => onPick(text)}
        >
          <Sparkles className="size-3.5 shrink-0 text-primary/70" />
          <span className="min-w-0 flex-1 truncate">{text}</span>
          <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground/50" />
        </Button>
      ))}
    </div>
  );
}

export default function WelcomeHero({
  greet,
  hasModels,
  capabilities,
  onPick,
  onOpenSettings,
}: {
  greet: string;
  hasModels: boolean;
  capabilities: MaterialCapabilities | null;
  onPick: (text: string) => void;
  onOpenSettings?: () => void;
}) {
  return (
    <div
      data-testid="chat-welcome"
      className="flex min-h-[min(58dvh,32rem)] flex-col-reverse items-center justify-center gap-6 py-6 sm:flex-row sm:items-center sm:justify-center sm:gap-10 sm:py-10"
    >
      <Empty className="min-w-0 max-w-lg flex-none border-0 px-0 sm:items-start sm:text-left">
        <EmptyHeader className="sm:items-start">
          <EmptyMedia variant="icon" className="size-14 rounded-2xl bg-card shadow-sm ring-1 ring-border/60">
            <BrandMark size={44} />
          </EmptyMedia>
          <EmptyTitle className="text-2xl font-semibold tracking-[-0.02em] text-balance sm:text-[28px]">
            {greet}，我是 {AGENT_NAME}
          </EmptyTitle>
          <EmptyDescription className="max-w-md text-[13px] leading-relaxed">
            把文件丢进来，说清你想完成的事——看资料、整表格、写文档、跑轻量自动化都行。
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent className="items-start gap-4 sm:max-w-lg">
          <CapabilityStates hasModels={hasModels} capabilities={capabilities} />
          {hasModels ? (
            <StarterCards onPick={onPick} />
          ) : (
            <div className="flex flex-col items-start gap-2 rounded-xl bg-muted/50 px-3.5 py-3">
              <p className="text-[13px] text-muted-foreground">还没给我配模型——在「设置」里加上就能开始。</p>
              <Button size="sm" onClick={onOpenSettings}>
                配置模型
              </Button>
            </div>
          )}
        </EmptyContent>
      </Empty>
      <HeroSticker />
    </div>
  );
}
