// ui/src/components/chat/WelcomeHero.tsx —— 空会话首屏
// 只保留三件事：一句问候、当前能力、可以立刻开始的入口。
// 贴纸仍可换图，但收成页眉旁边的小照片，不再和标题争视觉重心。
import { ArrowUpRight } from 'lucide-react';
import HeroSticker from '../HeroSticker';
import { AGENT_NAME } from '../../voice';
import type { MaterialCapabilities } from '../../material-api';
import { Button } from '@/components/ui/button';

const SUGGESTIONS = [
  '总结文件并标注来源',
  '整理表格并生成汇总',
  '把资料制作成汇报演示',
  '读懂并对比论文',
  '把会议记录整理成纪要',
  '批量整理工作区文件',
];

function CapabilityStates({ hasModels, capabilities }: { hasModels: boolean; capabilities: MaterialCapabilities | null }) {
  const states: [string, boolean][] = [
    ['模型', hasModels],
    ['文件处理', capabilities?.document ?? false],
    ['联网', capabilities?.search ?? false],
    ['OCR', Boolean(capabilities?.ocr?.status && capabilities.ocr.status !== 'disabled')],
  ];
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px] text-muted-foreground sm:gap-x-5 sm:gap-y-2">
      {states.map(([label, available]) => (
        <span key={label} className="inline-flex items-center gap-2">
          <span className={available ? 'size-1.5 rounded-full bg-[var(--brand-secondary)]' : 'size-1.5 rounded-full bg-border'} />
          {label}
          <span className="text-muted-foreground">{available ? '可用' : '未配置'}</span>
        </span>
      ))}
    </div>
  );
}

function StarterList({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="grid w-full gap-x-8 gap-y-0.5 sm:grid-cols-2">
      {SUGGESTIONS.map((text, index) => (
        <div
          key={text}
          className="group flex w-full items-center rounded-lg transition-colors hover:bg-secondary focus-within:ring-2 focus-within:ring-ring/30"
        >
          <span aria-hidden className="w-10 shrink-0 pl-3 font-mono text-[11px] tabular-nums text-muted-foreground">
            {String(index + 1).padStart(2, '0')}
          </span>
          <button
            type="button"
            onClick={() => onPick(text)}
            className="flex min-w-0 flex-1 items-center gap-3 py-2.5 pr-3 text-left text-[14px] text-foreground focus:outline-none sm:py-3"
          >
            <span className="min-w-0 flex-1 truncate">{text}</span>
            <ArrowUpRight className="size-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100" />
          </button>
        </div>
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
    <section data-testid="chat-welcome" className="flex min-h-[min(60dvh,34rem)] w-full flex-col justify-center gap-7 py-6 sm:gap-10 sm:py-12">
      <div className="flex items-start justify-between gap-6">
        <div className="min-w-0">
          <p className="mb-3.5 font-mono text-[11px] tracking-[0.16em] text-muted-foreground uppercase">maharness · workspace</p>
          <h1 className="text-[28px] leading-[1.18] font-medium tracking-[-0.035em] text-balance text-foreground sm:text-[34px]">
            {greet}，我是 {AGENT_NAME}
          </h1>
          <p className="mt-3.5 max-w-lg text-[14.5px] leading-6 text-muted-foreground sm:mt-4 sm:text-[15px] sm:leading-7">
            把文件丢进来，说清你想完成的事——看资料、整表格、写文档、跑轻量自动化都行。
          </p>
        </div>
        <HeroSticker />
      </div>

      <CapabilityStates hasModels={hasModels} capabilities={capabilities} />

      {hasModels ? (
        <div>
          <p className="mb-1.5 px-3 text-[11px] font-medium tracking-[0.12em] text-muted-foreground uppercase sm:mb-2">从这里开始</p>
          <StarterList onPick={onPick} />
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3 border-t border-border pt-6 text-[14px] text-muted-foreground">
          <span>还没给我配模型——在「设置」里加上就能开始。</span>
          <Button size="sm" variant="outline" onClick={onOpenSettings}>
            配置模型
          </Button>
        </div>
      )}
    </section>
  );
}
