// ui/src/components/settings-common.tsx —— 设置面板共用的小构件与常量
import { Check, ShieldAlert } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import type { ProviderForm } from '../types';

export function SettingsHeading({
  title,
  description,
  index,
  children,
}: {
  title: string;
  description: string;
  index?: string;
  children?: React.ReactNode;
}) {
  return (
    <header className="settings-heading">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="settings-heading-kicker">
            <span className="settings-heading-index">{index ?? '设置'}</span>
            <span className="settings-heading-rule" aria-hidden="true" />
            <span>工作间</span>
          </p>
          <h1 className="settings-heading-title">{title}</h1>
        </div>
        {children}
      </div>
      <p className="settings-heading-desc">{description}</p>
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
  { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', protocol: 'openai' },
  { label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', protocol: 'openai' },
  { label: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'kimi-k2-turbo-preview', protocol: 'openai' },
  { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1-mini', protocol: 'openai' },
  { label: 'Anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-4-5', protocol: 'anthropic' },
  { label: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-2.5-flash', protocol: 'gemini' },
  { label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini', protocol: 'openai' },
  { label: 'Ollama 本地', baseUrl: 'http://localhost:11434/v1', model: 'llama3.2', protocol: 'ollama' },
];
