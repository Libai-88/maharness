import { useState } from 'react';
import type { Brand, Theme } from '../../app-shell';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldTitle } from '@/components/ui/field';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

function readAutoScroll(): boolean {
  try {
    return localStorage.getItem('maharness-auto-scroll') !== 'off';
  } catch {
    return true;
  }
}

const BRANDS: { key: Brand; label: string }[] = [
  { key: 'doodle', label: '素白' },
  { key: 'ink', label: '墨灰' },
  { key: 'moss', label: '苔绿' },
];

function ThemePreview() {
  return (
    <div className="settings-theme-preview" aria-hidden="true">
      <span className="settings-theme-preview-bar">
        <i />
        <i />
        <i />
      </span>
      <span className="settings-theme-preview-line" />
      <span className="settings-theme-preview-line short" />
      <span className="settings-theme-preview-dots">
        <i />
        <i />
        <i />
      </span>
    </div>
  );
}

function BrandPicker({ brand, onBrandChange }: { brand: Brand; onBrandChange: (b: Brand) => void }) {
  return (
    <Field orientation="responsive">
      <FieldContent>
        <FieldTitle id="brand-label">品牌色板</FieldTitle>
        <FieldDescription>素白、墨灰与苔绿。</FieldDescription>
      </FieldContent>
      <ToggleGroup
        type="single"
        variant="outline"
        aria-labelledby="brand-label"
        value={brand}
        className="settings-brand-group"
        onValueChange={(next) => {
          if (next === 'doodle' || next === 'ink' || next === 'moss') onBrandChange(next);
        }}
      >
        {BRANDS.map((b) => (
          <ToggleGroupItem key={b.key} value={b.key} aria-label={b.label} className="settings-brand-option">
            <span className="settings-brand-dot" data-brand={b.key} aria-hidden="true" />
            {b.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </Field>
  );
}

function AppearanceCard({
  theme,
  onThemeChange,
  brand,
  onBrandChange,
}: {
  theme: Theme;
  onThemeChange: (t: Theme) => void;
  brand: Brand;
  onBrandChange: (b: Brand) => void;
}) {
  return (
    <Card className="settings-card">
      <CardHeader>
        <CardTitle>外观</CardTitle>
        <CardDescription>明暗主题与品牌强调色独立组合，改动即时生效。</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <ThemePreview />
        <FieldGroup>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="dark-theme">深色主题</FieldLabel>
              <FieldDescription>{theme === 'dark' ? '当前使用深色外观。' : '当前使用浅色外观。'}</FieldDescription>
            </FieldContent>
            <Switch
              id="dark-theme"
              checked={theme === 'dark'}
              onCheckedChange={() => onThemeChange(theme === 'dark' ? 'light' : 'dark')}
              aria-label="切换深色主题"
            />
          </Field>
          <BrandPicker brand={brand} onBrandChange={onBrandChange} />
        </FieldGroup>
      </CardContent>
    </Card>
  );
}

function DialogueCard() {
  const [autoScroll, setAutoScroll] = useState(readAutoScroll);
  return (
    <Card className="settings-card">
      <CardHeader>
        <CardTitle>对话</CardTitle>
        <CardDescription>消息输出与阅读偏好。</CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldTitle>流式输出</FieldTitle>
              <FieldDescription>SSE 逐字呈现回复，由服务端控制。</FieldDescription>
            </FieldContent>
            <Badge variant="secondary">已开启</Badge>
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="auto-scroll">自动滚动</FieldLabel>
              <FieldDescription>新消息自动跟随，阅读历史时暂停。</FieldDescription>
            </FieldContent>
            <Switch
              id="auto-scroll"
              checked={autoScroll}
              aria-label="自动滚动"
              onCheckedChange={() => {
                const next = !autoScroll;
                setAutoScroll(next);
                try {
                  localStorage.setItem('maharness-auto-scroll', next ? 'on' : 'off');
                } catch {
                  /* 忽略 */
                }
              }}
            />
          </Field>
        </FieldGroup>
      </CardContent>
    </Card>
  );
}

export default function GeneralSection({
  theme,
  onThemeChange,
  brand,
  onBrandChange,
}: {
  theme: Theme;
  onThemeChange: (t: Theme) => void;
  brand: Brand;
  onBrandChange: (b: Brand) => void;
}) {
  return (
    <div className="settings-general-pair">
      <AppearanceCard theme={theme} onThemeChange={onThemeChange} brand={brand} onBrandChange={onBrandChange} />
      <DialogueCard />
    </div>
  );
}
