import { useCallback, useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import { getMutationToken, getTenantId, securityApi, setMutationToken, setTenantId, type SecurityPosture } from '../api';
import { Notice } from './settings-common';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldTitle } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';

function SecurityBinding({ posture }: { posture: SecurityPosture }) {
  return (
    <Field orientation="responsive">
      <FieldContent>
        <FieldTitle>监听地址</FieldTitle>
        <FieldDescription>服务地址及 Host/Origin 访问校验。</FieldDescription>
      </FieldContent>
      <Badge variant="outline" className="settings-mono-badge">
        {posture.bind}
      </Badge>
    </Field>
  );
}

function TenantField() {
  const [tenantDraft, setTenantDraft] = useState(() => getTenantId());
  const saveTenant = () => {
    const next = tenantDraft.trim();
    if (next && !/^[A-Za-z0-9_-]{1,64}$/.test(next)) {
      toast.error('租户 id 仅支持字母/数字/下划线/连字符，长度 1-64');
      return;
    }
    setTenantId(tenantDraft);
    toast.success(next ? `已切换到租户 ${next}` : '已恢复默认租户');
    window.location.reload();
  };
  return (
    <Field>
      <FieldContent>
        <FieldTitle>当前租户</FieldTitle>
        <FieldDescription>
          每次 API 请求携带 <code>x-maharness-tenant</code>；留空使用服务端默认租户。切换后页面会重载。
        </FieldDescription>
      </FieldContent>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">当前 {getTenantId() || 'default'}</Badge>
        <Input
          className="min-w-40 flex-1"
          aria-label="当前租户"
          placeholder="default"
          value={tenantDraft}
          onChange={(event) => setTenantDraft(event.target.value)}
        />
        <Button variant="outline" onClick={saveTenant}>
          切换
        </Button>
      </div>
    </Field>
  );
}

function MutationPolicy({ posture }: { posture: SecurityPosture }) {
  return (
    <Field orientation="responsive">
      <FieldContent>
        <FieldTitle>变更类操作显式授权</FieldTitle>
        <FieldDescription>
          服务端 {posture.mutationAuthRequired ? '已要求' : '未要求'} <code>{posture.mutationTokenHeader}</code> 头
          （挡无意图的本机进程一次调用就批准危险命令 / 切沙箱根 / 注入 allow 策略； 不是进程隔离边界——同用户身份的代码本就能改 data/
          下的文件）
        </FieldDescription>
      </FieldContent>
      <Badge variant={posture.mutationAuthRequired ? 'secondary' : 'outline'}>{posture.mutationAuthRequired ? '已启用' : '未启用'}</Badge>
    </Field>
  );
}

function MutationTokenField({ posture, onSaved }: { posture: SecurityPosture; onSaved: () => void }) {
  const [tokenDraft, setTokenDraft] = useState(() => getMutationToken());
  const saveToken = () => {
    setMutationToken(tokenDraft);
    toast.success(tokenDraft.trim() ? '变更凭据已存入本浏览器，之后所有修改类操作都会带上它' : '已清除本机变更凭据');
    setTokenDraft(getMutationToken());
    onSaved();
  };
  if (!posture.mutationAuthRequired) return null;
  return (
    <Field>
      <FieldContent>
        <FieldLabel htmlFor="mutation-token">录入变更凭据</FieldLabel>
        <FieldDescription>
          填服务端 <code>MAHARNESS_API_TOKEN</code> 的值（只存这台浏览器，不从服务端取—— 服务端下发等于对本机所有进程公开）。 留空并保存 =
          本机不再自动带凭据。
        </FieldDescription>
      </FieldContent>
      <div className="flex gap-2">
        <Input
          id="mutation-token"
          className="min-w-0 flex-1"
          type="password"
          autoComplete="off"
          aria-label="变更凭据"
          placeholder="与服务端 env 一致"
          value={tokenDraft}
          onChange={(e) => setTokenDraft(e.target.value)}
        />
        <Button variant="outline" onClick={saveToken}>
          保存
        </Button>
      </div>
    </Field>
  );
}

function SecurityAuxFields({ posture }: { posture: SecurityPosture }) {
  return (
    <>
      <Field orientation="responsive">
        <FieldContent>
          <FieldTitle>审批一次性凭据</FieldTitle>
          <FieldDescription>凭据随审批卡下发并自动回带，单次有效。</FieldDescription>
        </FieldContent>
        <Badge variant={posture.approvalTokenRequired ? 'secondary' : 'outline'}>
          {posture.approvalTokenRequired ? '强制' : '已下发但未强制'}
        </Badge>
      </Field>

      <Field orientation="responsive">
        <FieldContent>
          <FieldTitle>主密钥</FieldTitle>
          <FieldDescription className="break-all">
            {posture.masterKey.message || posture.masterKey.state}
            {posture.masterKey.backupPath ? `（原文件已备份为 ${posture.masterKey.backupPath}）` : ''}
          </FieldDescription>
        </FieldContent>
        <Badge variant={posture.masterKey.available ? 'secondary' : 'destructive'}>{posture.masterKey.available ? '可用' : '异常'}</Badge>
      </Field>
    </>
  );
}

function SecurityAlerts({ posture }: { posture: SecurityPosture }) {
  const blanket = posture.policy.blanketAllow ?? [];
  return (
    <>
      {posture.credentials.broken.length > 0 && (
        <Alert variant="destructive">
          <ShieldAlert />
          <AlertTitle>密钥不可解的供应商 · {posture.credentials.broken.length} 个</AlertTitle>
          <AlertDescription>
            {posture.credentials.broken
              .map((b) => `${b.label || b.id}（${b.reason === 'no-master-key' ? '没有主密钥' : '密文损坏或密钥已换'}）`)
              .join('、')}
            —— 请在「模型与 Provider」里重新录入 Key；这不是你按错了什么
          </AlertDescription>
        </Alert>
      )}

      {blanket.length > 0 && (
        <Alert variant="destructive">
          <ShieldAlert />
          <AlertTitle>审批门已被整体放行</AlertTitle>
          <AlertDescription>
            策略里有对全部工具放行的 allow 规则（{blanket.map((b) => `${b.tool} ← ${b.file}`).join('、')}）。
            这意味着高危调用不再逐个询问你——如果不是你本意，请到「用户规则」删掉它。
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}

/**
 * 安全姿态（A6/A7 的前端侧）：把「哪些门开着、主密钥是否可用、审批门是否被策略整体放行」
 * 如实摆在界面上——这些状态此前只存在于服务端日志与 401 的报错里，用户看不见。
 *
 * 变更凭据为什么由人录入、不让服务端下发：本服务只监听 127.0.0.1，浏览器相对其它本机
 * 进程没有任何额外特权，页面能读到的通道本机进程都读得到。所以 token 只能由**人**从
 * 服务端的 env 抄进来（存在本浏览器 localStorage）；服务端下发等于对攻击者公开。
 */
export default function SettingsSecuritySection() {
  const [posture, setPosture] = useState<SecurityPosture | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setPosture(await securityApi.get());
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Card className="settings-card settings-security-card">
      <CardHeader>
        <p className="settings-form-kicker">安全姿态</p>
        <CardTitle className="flex items-center gap-2">
          <span className="settings-state-dot" data-on={!!posture && !err} aria-hidden="true" />
          安全
        </CardTitle>
        <CardDescription>凭据、审批与密钥状态。</CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          {err && <Notice ok={false}>安全状态读取失败：{err}</Notice>}
          {!posture && !err && <Skeleton className="h-32" />}
          {posture && (
            <>
              <SecurityBinding posture={posture} />
              <MutationPolicy posture={posture} />
              <SecurityAuxFields posture={posture} />
              <SecurityAlerts posture={posture} />
              <details
                className="settings-security-expert rounded-lg border border-border/70 bg-secondary/15 px-3 py-2"
                data-testid="security-expert-settings"
              >
                <summary className="cursor-pointer select-none text-xs text-muted-foreground">
                  开发者 / 专家设置：当前租户与变更凭据（一般不用改）
                </summary>
                <div className="flex flex-col gap-4 pt-4">
                  <TenantField />
                  {posture.mutationAuthRequired ? (
                    <MutationTokenField posture={posture} onSaved={() => void load()} />
                  ) : (
                    <p className="text-xs text-muted-foreground">当前服务端未要求变更凭据，无需填写。</p>
                  )}
                </div>
              </details>
            </>
          )}
        </FieldGroup>
      </CardContent>
    </Card>
  );
}
