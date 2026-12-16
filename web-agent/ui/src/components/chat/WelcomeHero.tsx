// ui/src/components/chat/WelcomeHero.tsx —— 空会话首屏
// 先给品牌一个完整的呼吸位，再给能力与入口。贴纸仍可换图。
import { ArrowUpRight } from 'lucide-react';
import BrandStroke from '@/brand/BrandStroke';
import BrandWordmark from '@/brand/BrandWordmark';
import HeroSticker from '../HeroSticker';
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
    ['OCR', Boolean(capabilities?.document && capabilities.ocr.image)],
  ];
  return (
    <div className="chat-capabilities flex flex-wrap items-center justify-center gap-1.5 sm:gap-2">
      {states.map(([label, available]) => (
        <span
          key={label}
          className="chat-cap-chip inline-flex items-center gap-1.5 rounded-full border border-border/75 bg-card/65 px-2.5 py-1 font-mono text-[10.5px] tracking-[0.02em] text-muted-foreground"
          data-available={available ? 'true' : 'false'}
        >
          <span
            aria-hidden="true"
            className={
              available
                ? 'size-1.5 rounded-full bg-[var(--brand-secondary)]'
                : 'size-1.5 rounded-full border border-muted-foreground/50 bg-transparent'
            }
          />
          <span>{label}</span>
          <span className={available ? 'text-foreground/75' : 'text-muted-foreground/65'}>{available ? '可用' : '未配置'}</span>
        </span>
      ))}
    </div>
  );
}

function StarterList({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="chat-starters grid w-full gap-2 sm:grid-cols-2 sm:gap-2.5">
      {SUGGESTIONS.map((text, index) => (
        <button
          key={text}
          type="button"
          onClick={() => onPick(text)}
          className="chat-starter group flex w-full items-center gap-2.5 rounded-[14px] border border-border/75 bg-card/70 px-3 py-2.5 text-left text-[13.5px] leading-snug text-foreground transition-[transform,border-color,background-color,box-shadow] duration-[var(--motion-fast)] ease-[var(--ease-snappy)] hover:-translate-y-px hover:border-border hover:bg-card hover:shadow-[0_10px_26px_-24px_rgb(30_28_24_/_0.35)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30 sm:px-3.5 sm:py-3"
        >
          <span aria-hidden="true" className="font-mono text-[10px] tabular-nums text-muted-foreground/65">
            {String(index + 1).padStart(2, '0')}
          </span>
          <span className="min-w-0 flex-1">{text}</span>
          <ArrowUpRight
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground/50 opacity-0 transition-[opacity,transform,color] duration-[var(--motion-fast)] ease-[var(--ease-snappy)] group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-[var(--brand-secondary)] group-hover:opacity-100 group-focus-visible:opacity-100"
          />
        </button>
      ))}
    </div>
  );
}

function BrushUnderline() {
  return (
    <svg
      width="124"
      height="10"
      viewBox="0 0 124 10"
      fill="none"
      aria-hidden="true"
      className="chat-hero-underline mt-1.5 h-2.5 w-28 sm:w-32"
    >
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
        <h1 className="text-foreground">
          <BrandWordmark className="text-[54px] sm:text-[84px]" />
        </h1>
      </div>
      <p className="chat-hero-tagline mt-3 font-hand text-[16px] leading-6 text-muted-foreground sm:mt-4 sm:text-[18px]">
        把事交给我，剩下的时间留给自己。
      </p>
      <BrushUnderline />
      <div className="mt-4 sm:mt-5">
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
      className="chat-welcome relative isolate flex min-h-[min(60dvh,34rem)] w-full flex-col justify-center gap-6 overflow-hidden py-5 sm:gap-8 sm:py-8"
    >
      <div
        aria-hidden
        className="hero-halo pointer-events-none absolute left-1/2 top-[42%] -z-10 h-80 w-[min(44rem,115%)] -translate-x-1/2 -translate-y-1/2"
      />

      <div className="relative flex items-start justify-between gap-4">
        <p className="chat-greeting pt-1 font-hand text-[19px] leading-7 text-foreground/90 sm:text-[23px]">{greet}，今天想做点什么？</p>
        <HeroSticker />
      </div>

      <HeroBrand hasModels={hasModels} capabilities={capabilities} />

      <div className="relative mx-auto w-full max-w-2xl">
        <div className="chat-starter-divider mb-2 flex items-center gap-3 text-muted-foreground sm:mb-2.5">
          <span aria-hidden="true" className="h-px flex-1 bg-border/65" />
          <p className="font-hand text-[12px] tracking-[0.1em] text-muted-foreground/85">从这里开始</p>
          <span aria-hidden="true" className="h-px flex-1 bg-border/65" />
        </div>
        {hasModels ? (
          <StarterList onPick={onPick} />
        ) : (
          <div className="chat-empty-model surface-sheet flex flex-wrap items-center gap-3 rounded-2xl border border-border/70 px-4 py-3.5 text-[13.5px] text-muted-foreground">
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
