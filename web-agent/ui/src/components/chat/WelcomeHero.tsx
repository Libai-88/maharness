// ui/src/components/chat/WelcomeHero.tsx —— 空会话首屏
// 先给品牌一个完整的呼吸位，再给能力与入口。贴纸仍可换图。
import { ArrowUpRight } from 'lucide-react';
import BrandStroke from '@/brand/BrandStroke';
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
    <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 font-mono text-[11px] tracking-[0.02em] text-muted-foreground sm:gap-x-5 sm:gap-y-2">
      {states.map(([label, available]) => (
        <span key={label} className="inline-flex items-center gap-2">
          <span
            className={
              available
                ? 'size-1.5 rounded-full bg-[var(--brand-secondary)] ring-2 ring-[var(--brand-secondary)]/10'
                : 'size-1.5 rounded-full bg-border'
            }
          />
          {label}
          <span className="text-muted-foreground">{available ? '可用' : '未配置'}</span>
        </span>
      ))}
    </div>
  );
}

function StarterList({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="grid w-full gap-x-7 gap-y-0.5 sm:grid-cols-2">
      {SUGGESTIONS.map((text, index) => (
        <div
          key={text}
          className="group flex w-full items-center rounded-lg transition-colors hover:bg-secondary/65 focus-within:ring-2 focus-within:ring-ring/30"
        >
          <span
            aria-hidden
            className="w-9 shrink-0 pl-2.5 font-display text-[12px] italic tabular-nums text-muted-foreground transition-colors group-hover:text-foreground/70 sm:w-10 sm:pl-3"
          >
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

function BrushUnderline() {
  return (
    <svg width="124" height="10" viewBox="0 0 124 10" fill="none" aria-hidden="true" className="mt-1.5 h-2.5 w-28 sm:w-32">
      <defs>
        <linearGradient id="hero-brush-underline" x1="3" y1="5" x2="121" y2="5" gradientUnits="userSpaceOnUse">
          <stop stopColor="var(--brand-coral)" />
          <stop offset="0.46" stopColor="var(--brand-gold)" />
          <stop offset="0.78" stopColor="var(--brand-moss)" />
          <stop offset="1" stopColor="var(--brand-slate)" />
        </linearGradient>
      </defs>
      <path
        d="M3 6.2C22 2.6 39 7.7 58 4.8c18-2.8 42 1.2 63-1.3"
        stroke="url(#hero-brush-underline)"
        strokeWidth="2.2"
        strokeLinecap="round"
        opacity="0.9"
      />
    </svg>
  );
}

function HeroBrand({ hasModels, capabilities }: { hasModels: boolean; capabilities: MaterialCapabilities | null }) {
  return (
    <div className="relative flex flex-col items-center text-center">
      <div className="flex items-center justify-center gap-2.5 sm:gap-3">
        <BrandStroke size={44} className="sm:h-[54px] sm:w-[54px]" />
        <h1 className="font-display text-[46px] leading-[0.82] tracking-[-0.045em] text-foreground sm:text-[68px]">
          {AGENT_NAME.toLowerCase()}
        </h1>
      </div>
      <p className="mt-4 font-hand text-[17px] leading-7 text-foreground/75 sm:mt-5 sm:text-[20px]">
        把事交给我，剩下的时间留给自己。
      </p>
      <BrushUnderline />
      <div className="mt-5 sm:mt-6">
        <CapabilityStates hasModels={hasModels} capabilities={capabilities} />
      </div>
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
    <section
      data-testid="chat-welcome"
      className="relative isolate flex min-h-[min(62dvh,36rem)] w-full flex-col justify-center gap-7 overflow-hidden py-7 sm:gap-9 sm:py-10"
    >
      <div aria-hidden className="hero-halo pointer-events-none absolute left-1/2 top-[42%] -z-10 h-80 w-[min(44rem,115%)] -translate-x-1/2 -translate-y-1/2" />

      <div className="relative flex items-start justify-between gap-5">
        <p className="pt-1 font-hand text-[14px] leading-6 text-muted-foreground sm:text-[15px]">
          {greet}，今天想做点什么？
        </p>
        <HeroSticker />
      </div>

      <HeroBrand hasModels={hasModels} capabilities={capabilities} />

      <div className="relative mx-auto w-full max-w-2xl">
        <div className="mb-1.5 flex items-center gap-3 text-muted-foreground sm:mb-2">
          <span className="h-px flex-1 bg-border/70" />
          <p className="font-hand text-[13px] tracking-[0.06em]">从这里开始</p>
          <span className="h-px flex-1 bg-border/70" />
        </div>
        {hasModels ? (
          <StarterList onPick={onPick} />
        ) : (
          <div className="surface-sheet flex flex-wrap items-center gap-3 rounded-2xl border border-border/70 px-4 py-3.5 text-[14px] text-muted-foreground">
            <span>还没给我配模型——在「设置」里加上就能开始。</span>
            <Button size="sm" variant="outline" onClick={onOpenSettings}>
              配置模型
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
