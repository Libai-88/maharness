// ui/src/components/settings-common.tsx —— 设置面板共用的小构件与常量
import { Check, ShieldAlert } from 'lucide-react';
import BrandStroke from '@/brand/BrandStroke';
import { Alert, AlertDescription } from '@/components/ui/alert';
import type { ProviderForm } from '../types';

export function SettingsHeading({ title, description, children }: { title: string; description: string; children?: React.ReactNode }) {
  return (
    <header className="border-b border-border/60 pb-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <BrandStroke size={15} />
            <p className="font-display text-[12px] italic tracking-[0.08em] text-muted-foreground">Settings</p>
          </div>
          <h1 className="mt-1.5 text-[24px] leading-tight font-medium tracking-[-0.025em]">{title}</h1>
        </div>
        {children}
      </div>
      <p className="mt-2 max-w-2xl text-[13px] leading-6 text-muted-foreground">{description}</p>
    </header>
  );
}

export function Notice({ ok = true, children }: { ok?: boolean; children: React.ReactNode }) {
  return (
    <Alert variant={ok ? 'default' : 'destructive'} role="status">
      {ok ? <Check /> : <ShieldAlert />}
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

export const EMPTY: ProviderForm = { label: '', baseUrl: '', apiKey: '', model: '', protocol: 'openai', priceIn: '', priceOut: '' };

export const PROVIDER_PRESETS: { label: string; baseUrl: string; model: string; protocol: string }[] = [
  { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1-mini', protocol: 'openai' },
  { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', protocol: 'openai' },
  { label: 'Anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-4-5', protocol: 'anthropic' },
  { label: 'Ollama 本地', baseUrl: 'http://localhost:11434/v1', model: 'llama3.2', protocol: 'ollama' },
];
