import WorkspacePermissions from './WorkspacePermissions';
import GettingStarted from './GettingStarted';
import DocumentSettings from './DocumentSettings';
import ProvidersSection from './SettingsProviders';
import { Notice, SettingsHeading } from './settings-common';
import ExperienceSettings from './ExperienceSettings';
import SettingsRulesSection from './SettingsRulesSection';
import SettingsSecuritySection from './SettingsSecuritySection';
// ui/src/components/SettingsView.tsx —— 设置面板（Screen 7/8/6）：导航 + Provider 配置 + 上下文管理 + 技能系统
import { useEffect, useState } from 'react';
import { configApi, metaApi, statsApi, type RuntimeConfig } from '../api';
import type { PluginNavItem, ProviderInfo, StatsInfo } from '../types';
import type { Brand, Theme } from '../app-shell';
import { toast } from 'sonner';
import SettingsSkillsSection from './SettingsSkillsSection';
import PersonaPanel from './PersonaPanel';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldTitle } from '@/components/ui/field';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useIsMobile } from '@/hooks/use-mobile';

interface Props {
  skillsWorkspace?: { id?: string; name?: string };
  onStartTask?: () => void;
  onOpenPlugins?: () => void;
  onOpenRuns?: () => void;
  onOpenStats?: () => void;
  pluginNav?: PluginNavItem[];
  onOpenPluginNav?: (key: string) => void;
  providers: ProviderInfo[];
  onChanged: () => void;
  theme: Theme;
  onThemeChange: (t: Theme) => void;
  brand: Brand;
  onBrandChange: (b: Brand) => void;
}

type SettingTab = 'general' | 'providers' | 'context' | 'routing' | 'personas' | 'rules' | 'skills' | 'advanced';

function ContextSection() {
  const [stats, setStats] = useState<StatsInfo | null>(null);
  const [cfg, setCfg] = useState<RuntimeConfig | null>(null);
  const [savedTip, setSavedTip] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const loadStats = async () => {
      try {
        const s = await statsApi.get();
        if (alive) setStats(s);
      } catch {
        /* 忽略 */
      }
    };
    const loadCfg = async () => {
      try {
        const c = await configApi.get();
        if (alive) {
          setCfg(c);
          setError(null);
        }
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      }
    };
    void loadStats();
    void loadCfg();
    const t = setInterval(loadStats, 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const patch = async (p: Parameters<typeof configApi.patch>[0], tip: string) => {
    if (saving) return;
    setSaving(true);
    try {
      await configApi.patch(p);
      const c = await configApi.get();
      setCfg(c);
      setSavedTip(tip);
      setTimeout(() => setSavedTip(null), 2500);
    } catch (err) {
      toast.error(`这项设置没保存上：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  // E3：后端默认值由 kernel/config.ts 的 DEFAULT_CONTEXT_TOKENS 单点提供；
  // UI 保留 60000 兜底，避免首屏 stats/config 未返回时闪成旧值。
  const maxTokens = cfg?.context.maxTokens ?? stats?.context.maxTokens ?? 60000;
  const maxTurns = cfg?.agent.maxTurns ?? 30;
  const truncations = stats?.overview.truncations ?? 0;
  // E1：兜底优先用后端真实生效阈值（statsApi 已带出），其次 0.58（代码默认）——
  // 此前兜底 0.85 恰是缓存体系设计文档实测否决的值（中文同义改写 0.85 永不命中）。
  const l2TtlMin = cfg?.cache.l2TtlMin ?? stats?.cache.l2TtlMin ?? 30;

  return (
    <>
      <SettingsHeading title="上下文管理" description="管理模型输入容量、历史压缩和缓存。" />
      {savedTip && <Notice>{savedTip}</Notice>}
      {error && <Notice ok={false}>{error}</Notice>}
      {!cfg && !error && <Skeleton className="h-32" />}
      <Card>
        <CardHeader>
          <CardTitle>输入与执行上限</CardTitle>
          <CardDescription>控制每轮对话可使用的历史消息量与单次任务的模型轮数。</CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <Field orientation="responsive">
              <FieldContent>
                <FieldLabel htmlFor="context-max-tokens">context.maxTokens</FieldLabel>
                <FieldDescription>按模型窗口与输出预留计算可用容量；压缩保留明确约束，原始材料仍可检索。</FieldDescription>
              </FieldContent>
              <Input
                id="context-max-tokens"
                className="@md/field-group:w-36"
                type="number"
                min={1}
                key={maxTokens}
                defaultValue={maxTokens}
                disabled={!cfg || saving}
                onBlur={(e) => {
                  const v = Number(e.target.value);
                  if (v && v !== maxTokens) void patch({ context: { maxTokens: v } }, `maxTokens → ${v}`);
                }}
              />
            </Field>
            <Field orientation="responsive">
              <FieldContent>
                <FieldLabel htmlFor="agent-max-turns">agent.maxTurns</FieldLabel>
                <FieldDescription>单次任务最多推进的模型轮数，超限后保留断点可继续；范围 1–200。</FieldDescription>
              </FieldContent>
              <Input
                id="agent-max-turns"
                className="@md/field-group:w-36"
                type="number"
                min={1}
                max={200}
                key={maxTurns}
                defaultValue={maxTurns}
                disabled={!cfg || saving}
                onBlur={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isInteger(v) && v >= 1 && v <= 200 && v !== maxTurns)
                    void patch({ agent: { maxTurns: v } }, `maxTurns → ${v}`);
                }}
              />
            </Field>
            <Field orientation="horizontal">
              <FieldContent>
                <FieldTitle>累计截断次数</FieldTitle>
                <FieldDescription>所有会话因超限被截断的总次数。</FieldDescription>
              </FieldContent>
              <Badge variant="secondary">{truncations}</Badge>
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>三层缓存</CardTitle>
          <CardDescription>工具缓存保留状态范围；Provider 可复用稳定前缀。</CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <Field orientation="horizontal">
              <FieldContent>
                <FieldTitle>L1 · 相似答案缓存</FieldTitle>
                <FieldDescription>
                  运行时始终可用；文件高级配置 cache.semanticAnswers 控制是否参与对话（默认关闭，本页不提供开关）。
                </FieldDescription>
              </FieldContent>
              <Badge variant="outline">{stats?.cache.l1Enabled ? '可用' : '不可用'}</Badge>
            </Field>
            <Field orientation="responsive">
              <FieldContent>
                <FieldLabel htmlFor="l2-ttl">L2 · 工具结果 TTL</FieldLabel>
                <FieldDescription>缓存有效期（分钟），文件变更立即失效。</FieldDescription>
              </FieldContent>
              <Input
                id="l2-ttl"
                className="@md/field-group:w-36"
                type="number"
                min={1}
                key={l2TtlMin}
                defaultValue={l2TtlMin}
                disabled={!cfg || saving}
                onBlur={(e) => {
                  const m = Number(e.target.value.replace(/[^\d.]/g, ''));
                  if (m && m !== l2TtlMin) void patch({ cache: { l2TtlMin: m } }, `L2 TTL → ${m} min`);
                }}
              />
            </Field>
            <Field orientation="horizontal">
              <FieldContent>
                <FieldTitle>L3 · prompt 前缀复用</FieldTitle>
                <FieldDescription>由 Provider 自动处理，命中情况见统计面板。</FieldDescription>
              </FieldContent>
              <Badge variant="outline">自动</Badge>
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>
    </>
  );
}

function RoutingSection({ providers }: { providers: ProviderInfo[] }) {
  const [cfg, setCfg] = useState<RuntimeConfig | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void configApi
      .get()
      .then(setCfg)
      .catch((error) => toast.error(String(error)));
  }, []);
  const selected = cfg?.agent.fallbackProviders ?? [];
  const save = async (ids: string[]) => {
    if (!cfg) return;
    setBusy(true);
    try {
      await configApi.patch({ agent: { fallbackProviders: ids } });
      setCfg(await configApi.get());
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy(false);
    }
  };
  const ids = [...new Set([...providers.filter((provider) => provider.enabled).map((provider) => provider.id), ...selected])];
  return (
    <>
      <SettingsHeading title="备用线路" description="任务使用当前所选模型；只有明确列出的备用 Provider 才能在主线路不可用时接替。" />
      <Card>
        <CardHeader>
          <CardTitle>调用顺序</CardTitle>
          <CardDescription>
            按开启顺序尝试备用线路。关闭后重新开启可调整顺序；备用线路使用各自的默认模型，费用计入当前任务。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            {!ids.length && <p className="text-sm text-muted-foreground">配置 Provider 后可在此选择备用线路。</p>}
            {ids.map((id) => (
              <Field orientation="horizontal" key={id}>
                <FieldContent>
                  <FieldLabel htmlFor={`fallback-${id}`}>{providers.find((provider) => provider.id === id)?.label ?? id}</FieldLabel>
                  <FieldDescription>{selected.includes(id) ? `备用顺序 ${selected.indexOf(id) + 1}` : '未启用备用'}</FieldDescription>
                </FieldContent>
                <Switch
                  id={`fallback-${id}`}
                  checked={selected.includes(id)}
                  disabled={!cfg || busy || (!providers.find((provider) => provider.id === id)?.enabled && !selected.includes(id))}
                  onCheckedChange={(checked) => void save(checked ? [...selected, id] : selected.filter((value) => value !== id))}
                />
              </Field>
            ))}
          </FieldGroup>
        </CardContent>
      </Card>
    </>
  );
}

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

function GeneralSection({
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
  const [autoScroll, setAutoScroll] = useState(readAutoScroll);
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>外观</CardTitle>
          <CardDescription>明暗主题与品牌强调色独立组合。</CardDescription>
        </CardHeader>
        <CardContent>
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
                onValueChange={(next) => {
                  if (next === 'doodle' || next === 'ink' || next === 'moss') onBrandChange(next);
                }}
              >
                {BRANDS.map((b) => (
                  <ToggleGroupItem key={b.key} value={b.key} aria-label={b.label}>
                    {b.label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>
      <Card>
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
    </>
  );
}

export default function SettingsView({
  skillsWorkspace,
  providers,
  onChanged,
  theme,
  onThemeChange,
  brand,
  onBrandChange,
  onStartTask,
  onOpenPlugins,
  onOpenRuns,
  onOpenStats,
  pluginNav = [],
  onOpenPluginNav,
}: Props) {
  const [tab, setTab] = useState<SettingTab>('general');
  const mobile = useIsMobile();
  const navs: { key: SettingTab; label: string; badge?: string }[] = [
    { key: 'general', label: '通用' },
    { key: 'providers', label: '模型与 Provider' },
    { key: 'context', label: '上下文管理' },
    { key: 'routing', label: '备用线路' },
    { key: 'personas', label: '人设与提示词' },
    { key: 'rules', label: '用户规则' },
    { key: 'skills', label: '技能系统' },
    { key: 'advanced', label: '高级' },
  ];

  return (
    <Tabs
      value={tab}
      onValueChange={(value) => setTab(value as SettingTab)}
      orientation={mobile ? 'horizontal' : 'vertical'}
      className="min-h-0 min-w-0 flex-1 gap-0"
    >
      <nav
        aria-label="设置分类"
        className="shrink-0 overflow-x-auto border-b p-3 md:w-48 md:overflow-y-auto md:border-r md:border-b-0 md:p-4"
      >
        <TabsList variant="line" aria-label="设置分类" className="md:w-full">
          {navs.map((nav) => (
            <TabsTrigger key={nav.key} value={nav.key} className="md:min-h-10">
              <span>{nav.label}</span>
              {nav.badge && <Badge variant="secondary">{nav.badge}</Badge>}
            </TabsTrigger>
          ))}
        </TabsList>
      </nav>
      <ScrollArea className="min-h-0 min-w-0 flex-1">
        <div className="mx-auto w-full max-w-3xl p-5 md:p-8">
          <TabsContent value="general" className="flex flex-col gap-5">
            <SettingsHeading title="通用" description="外观、对话偏好与工作区状态。" />
            <GettingStarted providers={providers} onModels={() => setTab('providers')} onChanged={onChanged} onStart={onStartTask} />
            <DocumentSettings />
            <GeneralSection theme={theme} onThemeChange={onThemeChange} brand={brand} onBrandChange={onBrandChange} />
          </TabsContent>
          <TabsContent value="providers" className="flex flex-col gap-5">
            <ProvidersSection providers={providers} onChanged={onChanged} />
          </TabsContent>
          <TabsContent value="context" className="flex flex-col gap-5">
            <ContextSection />
          </TabsContent>
          <TabsContent value="routing" className="flex flex-col gap-5">
            <RoutingSection providers={providers} />
          </TabsContent>
          <TabsContent value="personas" className="flex flex-col gap-5">
            <SettingsHeading title="人设与提示词" description="设定助手是谁、怎么说话，以及每次对话的底层提示。" />
            <PersonaPanel />
          </TabsContent>
          <TabsContent value="rules" className="flex flex-col gap-5">
            <SettingsRulesSection />
          </TabsContent>
          <SettingsSkillsSection workspace={skillsWorkspace} />
          <TabsContent value="advanced" className="flex flex-col gap-5">
            <SettingsHeading title="高级" description="审计日志、本地存储与安全。" />
            <ExperienceSettings onOpenRuns={onOpenRuns} />
            <Card>
              <CardHeader>
                <CardTitle>扩展与诊断</CardTitle>
                <CardDescription>插件页面、运行记录和成本统计保留在高级入口。</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={onOpenPlugins}>
                  插件管理
                </Button>
                {pluginNav
                  .filter((item) => item.pluginId !== 'workbench')
                  .map((item) => (
                    <Button key={item.key} variant="outline" onClick={() => onOpenPluginNav?.(item.key)}>
                      {item.pluginName} · {item.label}
                    </Button>
                  ))}
                <Button variant="outline" onClick={onOpenRuns}>
                  运行记录
                </Button>
                <Button variant="outline" onClick={onOpenStats}>
                  缓存与成本
                </Button>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>审计与存储</CardTitle>
                <CardDescription>打开本地数据、配置及工作区。</CardDescription>
              </CardHeader>
              <CardContent>
                <FieldGroup>
                  {[
                    ['traces', 'JSONL 审计日志', 'data/traces'],
                    ['db', '数据存储', 'data/agent.db'],
                    ['sandbox', '沙箱根目录', '文件工具与文件 API 的可访问范围'],
                    ['config', '用户配置', 'config.json'],
                  ].map(([kind, label, description]) => (
                    <Field key={kind} orientation="horizontal">
                      <FieldContent>
                        <FieldTitle>{label}</FieldTitle>
                        <FieldDescription>{description}</FieldDescription>
                      </FieldContent>
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`打开${label}`}
                        onClick={() => {
                          void metaApi.open(kind).catch((error) => toast.error(String(error)));
                        }}
                      >
                        打开
                      </Button>
                    </Field>
                  ))}
                </FieldGroup>
              </CardContent>
            </Card>
            <WorkspacePermissions />
            <SettingsSecuritySection />
          </TabsContent>
        </div>
      </ScrollArea>
    </Tabs>
  );
}
