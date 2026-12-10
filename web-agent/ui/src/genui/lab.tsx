import { useState } from 'react';
import { Moon, Sun, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { cn } from 'cn';
import type { ViewAction } from '@/generated/ui';
import { View } from './View';
import { BROKEN_FIXTURES, VALID_FIXTURES } from './fixtures';
import { validateViewPayload } from './spec';

type Theme = 'light' | 'dark';

function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.classList.toggle('dark', theme === 'dark');
}

function json(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return '[无法序列化]';
  }
}

/**
 * `?view=ui-lab`（仅 dev）：12 个 fixture 的画廊。
 * 不是产品页面，是 P0 的验收台：正常/损坏、深浅色、窄屏、动作出口。
 */
export default function ViewLab() {
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'));
  const [narrow, setNarrow] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    applyTheme(next);
  };

  const onAction = (action: ViewAction, values?: Record<string, unknown>) => {
    setNotice(`${action.kind} · ${action.label}${values ? ` · ${JSON.stringify(values)}` : ''}`);
    window.setTimeout(() => setNotice(null), 2600);
  };

  return (
    <div className="min-h-screen bg-background text-foreground">
      <LabHeader theme={theme} narrow={narrow} onTheme={toggleTheme} onNarrow={() => setNarrow((value) => !value)} />
      <main className={cn('mx-auto flex flex-col gap-10 px-4 pb-24 sm:px-8', narrow ? 'max-w-[390px]' : 'max-w-5xl')}>
        <ValidFixtures onAction={onAction} />
        <BrokenFixtures onAction={onAction} />
      </main>

      {notice ? (
        <div className="fixed bottom-5 left-1/2 z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-start gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs text-foreground/85 shadow-lg">
          <span className="rounded-full border border-[color-mix(in_oklab,var(--brand-moss)_35%,var(--border))] px-1.5 py-0.5 text-[9px] tracking-wide text-[var(--brand-moss)] uppercase">
            来自视图
          </span>
          <span className="min-w-0 break-words">{notice}</span>
        </div>
      ) : null}
    </div>
  );
}

function LabHeader({ theme, narrow, onTheme, onNarrow }: { theme: Theme; narrow: boolean; onTheme: () => void; onNarrow: () => void }) {
  return (
    <header className="mx-auto flex max-w-5xl flex-col gap-4 px-5 py-8 sm:px-8">
      <div className="flex items-center gap-2 text-[10px] tracking-[0.16em] text-muted-foreground uppercase">
        <span className="size-1.5 rounded-full bg-[var(--brand-moss)]" />
        GenUI Lab / P2
      </div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-2xl">
          <h1 className="font-heading text-2xl leading-tight font-medium">生成式 UI 样张</h1>
          <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
            {VALID_FIXTURES.length} 个正常 fixture + {BROKEN_FIXTURES.length} 个损坏用例。数据走{' '}
            <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">$state</code>，组件只来自 20 个白名单。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onNarrow}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-xs text-foreground/80 hover:bg-muted"
            aria-pressed={narrow}
          >
            {narrow ? <PanelLeftOpen className="size-3.5" /> : <PanelLeftClose className="size-3.5" />}
            {narrow ? '全宽' : '窄屏 390'}
          </button>
          <button
            type="button"
            onClick={onTheme}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-xs text-foreground/80 hover:bg-muted"
          >
            {theme === 'dark' ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
            {theme === 'dark' ? '浅色' : '深色'}
          </button>
        </div>
      </div>
    </header>
  );
}

function ValidFixtures({ onAction }: { onAction: (action: ViewAction, values?: Record<string, unknown>) => void }) {
  return (
    <section className="flex flex-col gap-5">
      <div className="flex items-center justify-between gap-3 border-b border-border/70 pb-2">
        <h2 className="text-xs font-medium tracking-[0.14em] text-muted-foreground uppercase">正常用例 / {VALID_FIXTURES.length}</h2>
        <span className="text-[11px] text-muted-foreground">校验通过 → 渲染</span>
      </div>
      {VALID_FIXTURES.map((fixture, index) => {
        const validation = validateViewPayload(fixture.payload);
        return (
          <article key={fixture.id} className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <div className="flex items-baseline gap-2">
                <span className="font-mono text-[10px] text-muted-foreground">{String(index + 1).padStart(2, '0')}</span>
                <h3 className="text-sm font-medium">{fixture.title}</h3>
                <span className="font-mono text-[10px] text-muted-foreground">{fixture.id}</span>
              </div>
              <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
                <span>{validation.stats.elements} elements</span>
                <span>·</span>
                <span>{validation.stats.specBytes} B</span>
                {validation.warnings.length ? (
                  <span className="text-[var(--brand-gold)]">· {validation.warnings.length} warning</span>
                ) : null}
              </div>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">{fixture.description}</p>
            <View payload={fixture.payload} onAction={onAction} />
            <details className="group">
              <summary className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground">查看 spec / state</summary>
              <pre className="mt-2 max-h-72 overflow-auto rounded-xl border border-border/60 bg-muted/20 p-3 font-mono text-[10.5px] leading-relaxed text-muted-foreground">
                {json({ spec: fixture.payload.spec, state: fixture.payload.state, actions: fixture.payload.actions })}
              </pre>
            </details>
          </article>
        );
      })}
    </section>
  );
}

function BrokenFixtures({ onAction }: { onAction: (action: ViewAction, values?: Record<string, unknown>) => void }) {
  return (
    <section className="flex flex-col gap-5">
      <div className="flex items-center justify-between gap-3 border-b border-border/70 pb-2">
        <h2 className="text-xs font-medium tracking-[0.14em] text-muted-foreground uppercase">损坏用例 / {BROKEN_FIXTURES.length}</h2>
        <span className="text-[11px] text-muted-foreground">校验失败 → 降级，不吃正文</span>
      </div>
      {BROKEN_FIXTURES.map((fixture) => {
        const validation = validateViewPayload(fixture.payload);
        return (
          <article key={fixture.id} className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <div className="flex items-baseline gap-2">
                <span className="font-mono text-[10px] text-muted-foreground">!!</span>
                <h3 className="text-sm font-medium">{fixture.title}</h3>
                <span className="font-mono text-[10px] text-muted-foreground">{fixture.id}</span>
              </div>
              <div className="flex flex-wrap gap-1">
                {validation.issues.map((issue) => (
                  <span
                    key={`${issue.code}-${issue.path}`}
                    className="rounded-full border border-[color-mix(in_oklab,var(--brand-gold)_35%,var(--border))] px-2 py-0.5 font-mono text-[9.5px] text-[var(--brand-gold)]"
                  >
                    {issue.code}
                  </span>
                ))}
                {validation.ok ? <span className="text-[10px] text-destructive">预期失败但通过了</span> : null}
              </div>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">{fixture.description}</p>
            <View payload={fixture.payload} onAction={onAction} />
          </article>
        );
      })}
    </section>
  );
}
