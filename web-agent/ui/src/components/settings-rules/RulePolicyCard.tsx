import { Plus, Trash2 } from 'lucide-react';
import type { PolicyDryRunView, RulesView } from '../../api';
import { Notice } from '../settings-common';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Field, FieldContent, FieldDescription, FieldGroup, FieldTitle } from '@/components/ui/field';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';

interface Props {
  scope: 'global' | 'project';
  policy: RulesView['policy'];
  dirty: boolean;
  preview: PolicyDryRunView | null;
  busy: boolean;
  togglePolicy: (idx: number, patch: Record<string, unknown>) => void;
  addPolicy: () => void;
  removePolicy: (idx: number) => void;
  previewPolicy: () => Promise<void>;
  savePolicy: () => Promise<void>;
}

function PolicyRow({
  rule,
  index,
  togglePolicy,
  removePolicy,
}: {
  rule: Props['policy'][number];
  index: number;
  togglePolicy: Props['togglePolicy'];
  removePolicy: Props['removePolicy'];
}) {
  return (
    <Field orientation="responsive" className="settings-policy-row">
      <FieldContent className="min-w-0 break-all">
        <FieldTitle>{rule.tool}</FieldTitle>
        <FieldDescription>
          {rule.argPattern ? `/${rule.argPattern}/ · ` : ''}
          {rule.reason || '无说明'}
        </FieldDescription>
      </FieldContent>
      <div className="flex items-center gap-3">
        <Select value={rule.effect} onValueChange={(value) => togglePolicy(index, { effect: value })}>
          <SelectTrigger className="w-32" aria-label={`${rule.tool} 策略效果`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="allow">allow</SelectItem>
              <SelectItem value="deny">deny</SelectItem>
              <SelectItem value="require-approval">需审批</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
        <Switch
          checked={rule.enabled !== false}
          aria-label="启用策略"
          onCheckedChange={() => togglePolicy(index, { enabled: rule.enabled === false })}
        />
        <Button variant="ghost" size="icon-sm" aria-label={`删除策略 ${rule.tool}`} onClick={() => removePolicy(index)}>
          <Trash2 />
        </Button>
      </div>
    </Field>
  );
}

function PolicyPreview({ preview }: { preview: PolicyDryRunView }) {
  const count = (change: string) => preview.diff.filter((item) => item.change === change).length;
  return (
    <div className="settings-policy-preview flex flex-col gap-2 rounded-md border p-4 text-sm">
      <div className="font-medium">
        {preview.changed ? '策略判定将发生变化' : '判定结果不变'}
        {' · '}新增 {count('added')}
        {' · '}修改 {count('changed')}
        {' · '}删除 {count('removed')}
      </div>
      {preview.probes.map((probe) => (
        <div key={probe.tool} className="text-muted-foreground">
          {probe.tool}：{probe.current.decision} → {probe.candidate.decision}
        </div>
      ))}
      {preview.issues.map((issue) => (
        <div
          key={`${issue.code}|${issue.message}`}
          className={issue.level === 'error' ? 'text-destructive' : 'text-amber-600 dark:text-amber-400'}
        >
          {issue.level === 'error' ? '错误' : '提示'}：{issue.message}
        </div>
      ))}
    </div>
  );
}

function PolicyFooter({
  busy,
  dirty,
  addPolicy,
  previewPolicy,
  savePolicy,
}: Omit<Props, 'scope' | 'policy' | 'preview' | 'togglePolicy' | 'removePolicy'>) {
  return (
    <CardFooter className="settings-rule-footer flex flex-wrap gap-2">
      <Button variant="outline" onClick={addPolicy} disabled={busy}>
        <Plus data-icon="inline-start" />
        添加策略（npm run test 免审批）
      </Button>
      <Button variant="outline" onClick={() => void previewPolicy()} disabled={busy}>
        {busy && <Spinner data-icon="inline-start" />}预览影响
      </Button>
      <Button onClick={() => void savePolicy()} disabled={busy || !dirty}>
        {busy && <Spinner data-icon="inline-start" />}保存策略
      </Button>
    </CardFooter>
  );
}

export default function RulePolicyCard({
  scope,
  policy,
  dirty,
  preview,
  busy,
  togglePolicy,
  addPolicy,
  removePolicy,
  previewPolicy,
  savePolicy,
}: Props) {
  return (
    <Card className="settings-card settings-rule-sheet settings-policy-sheet">
      <CardHeader className="settings-rule-header">
        <div className="settings-rule-heading">
          <p className="settings-form-kicker">策略稿纸 · P-01</p>
          <CardTitle>策略规则</CardTitle>
          <CardDescription>
            allow 免审批，deny 拒绝。写入{scope === 'project' ? '项目 .maharness/rules.json' : '全局 data/rules.json'}。
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          {policy.length === 0 && (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>暂无策略规则</EmptyTitle>
                <EmptyDescription>按内置白名单判定，只读命令免审批。</EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
          {policy.map((rule, index) => (
            <PolicyRow key={rule.id ?? index} rule={rule} index={index} togglePolicy={togglePolicy} removePolicy={removePolicy} />
          ))}
          {dirty ? <Notice>策略有未保存的修改。保存前可先预览变化，确认后再写入。</Notice> : null}
          {preview ? <PolicyPreview preview={preview} /> : null}
        </FieldGroup>
      </CardContent>
      <PolicyFooter busy={busy} dirty={dirty} addPolicy={addPolicy} previewPolicy={previewPolicy} savePolicy={savePolicy} />
    </Card>
  );
}
