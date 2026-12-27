import { ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import type { BlockThreshold } from '../../skill-security-api';
import { Notice } from '../settings-common';
import { RiskReportView } from './RiskReportView';
import SkillSecurityKeysPanel from './SkillSecurityKeysPanel';
import { type SecFormState, useSkillSecurityState } from './use-skill-security';

function PolicyFields({ form, set }: { form: SecFormState; set: (p: Partial<SecFormState>) => void }) {
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="skill-sec-block">直接阻断阈值</Label>
        <Select value={form.blockThreshold} onValueChange={(v) => set({ blockThreshold: v as BlockThreshold })}>
          <SelectTrigger id="skill-sec-block">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="critical">仅严重（默认）</SelectItem>
            <SelectItem value="high">高危及以上</SelectItem>
            <SelectItem value="medium">中危及以上</SelectItem>
            <SelectItem value="low">低危及以上</SelectItem>
            <SelectItem value="never">永不阻断（仅审计）</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="skill-sec-ack">需用户确认阈值</Label>
        <Select value={form.ackThreshold} onValueChange={(v) => set({ ackThreshold: v as SecFormState['ackThreshold'] })}>
          <SelectTrigger id="skill-sec-ack">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="high">高危（默认弹确认）</SelectItem>
            <SelectItem value="medium">中危及以上弹确认</SelectItem>
            <SelectItem value="low">低危及以上弹确认</SelectItem>
            <SelectItem value="never">不弹确认</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="skill-sec-sig">签名强制策略</Label>
        <Select value={form.signatureMode} onValueChange={(v) => set({ signatureMode: v as SecFormState['signatureMode'] })}>
          <SelectTrigger id="skill-sec-sig">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="off">关闭签名校验</SelectItem>
            <SelectItem value="warn">记录警告（默认）</SelectItem>
            <SelectItem value="enforce-trusted">强制要求受信签名</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

function ScanPanel({
  scanPath,
  busy,
  result,
  onPathChange,
  onScan,
}: {
  scanPath: string;
  busy: string | null;
  result: ReturnType<typeof useSkillSecurityState>['scanResult'];
  onPathChange: (v: string) => void;
  onScan: () => void;
}) {
  return (
    <div className="border-t pt-4">
      <h4 className="mb-2 font-medium text-sm">本地目录安全体检</h4>
      <div className="flex flex-wrap gap-2">
        <Input
          className="min-w-64 flex-1"
          aria-label="技能目录路径"
          placeholder="输入本机含 SKILL.md 的目录绝对路径…"
          value={scanPath}
          onChange={(e) => onPathChange(e.target.value)}
        />
        <Button type="button" variant="outline" size="sm" disabled={busy !== null || !scanPath.trim()} onClick={onScan}>
          {busy === 'scan' ? <Spinner data-icon="inline-start" /> : null}
          扫描目录
        </Button>
      </div>
      {result ? (
        <div className="mt-3">
          <RiskReportView report={result.report} decision={result.decision} />
        </div>
      ) : null}
    </div>
  );
}

export default function SkillSecuritySection() {
  const s = useSkillSecurityState();
  return (
    <Card data-testid="skill-security-section">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="size-4" />
          技能供应链安全
        </CardTitle>
        <CardDescription>
          对标 Snyk / skill-shield：本地市场、本机导入、在线市场与锁文件同步四条安装链路均在落盘前做静态扫描与签名校验，命中阈值原子阻断。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {s.error ? <Notice ok={false}>安全策略读取失败：{s.error}</Notice> : null}
        <PolicyFields form={s.form} set={s.set} />
        <div>
          <Button type="button" size="sm" disabled={s.busy !== null} onClick={s.savePolicy}>
            {s.busy === 'policy' ? <Spinner data-icon="inline-start" /> : null}
            保存安全策略
          </Button>
        </div>
        <ScanPanel
          scanPath={s.form.scanPath}
          busy={s.busy}
          result={s.scanResult}
          onPathChange={(v) => s.set({ scanPath: v })}
          onScan={s.scanLocal}
        />
        <SkillSecurityKeysPanel
          form={s.form}
          policy={s.policy}
          busy={s.busy}
          set={s.set}
          onAddKey={s.addTrustedKey}
          onRemoveKey={s.removeTrustedKey}
          onGenKey={s.genKeypair}
          onSign={s.signDirectory}
        />
      </CardContent>
    </Card>
  );
}
