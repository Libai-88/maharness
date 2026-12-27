import { KeyRound, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { SkillSecurityPolicy } from '../../skill-security-api';

export type KeyFormState = {
  label: string;
  pubKey: string;
  signPath: string;
  signKey: string;
  keyId: string;
  generated: { publicKeyPem: string; privateKeyPem: string; fingerprint: string; keyId: string } | null;
};

interface KeyPanelProps {
  form: KeyFormState;
  policy: SkillSecurityPolicy | null;
  busy: string | null;
  set: (p: Partial<KeyFormState>) => void;
  onAddKey: () => void;
  onRemoveKey: (keyId: string) => void;
  onGenKey: () => void;
  onSign: () => void;
}

function AddKeyForm({ form, busy, set, onAddKey }: Pick<KeyPanelProps, 'form' | 'busy' | 'set' | 'onAddKey'>) {
  return (
    <div className="flex flex-col gap-2.5">
      <Input
        aria-label="发布者名称"
        placeholder="发布者名称，如：官方团队"
        value={form.label}
        onChange={(e) => set({ label: e.target.value })}
      />
      <Textarea
        aria-label="受信公钥 PEM"
        rows={4}
        placeholder="粘贴 Ed25519 公钥 PEM（-----BEGIN PUBLIC KEY-----）"
        value={form.pubKey}
        onChange={(e) => set({ pubKey: e.target.value })}
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="self-start"
        disabled={busy !== null || !form.pubKey.trim()}
        onClick={onAddKey}
      >
        添加受信公钥
      </Button>
    </div>
  );
}

function TrustedKeyList({
  keys,
  busy,
  onRemoveKey,
}: {
  keys: SkillSecurityPolicy['trustedPublishers'];
  busy: string | null;
  onRemoveKey: (id: string) => void;
}) {
  return (
    <ul className="flex flex-col gap-2">
      {keys.map((p) => (
        <li key={p.keyId} className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs">
          <div className="min-w-0">
            <p className="font-medium text-sm">{p.label}</p>
            <code className="block break-all text-muted-foreground">{p.fingerprint}</code>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`移除公钥 ${p.label}`}
            disabled={busy !== null}
            onClick={() => onRemoveKey(p.keyId)}
          >
            <Trash2 className="size-3.5" />
          </Button>
        </li>
      ))}
    </ul>
  );
}

function GeneratedKeyBox({ generated }: { generated: KeyFormState['generated'] }) {
  if (!generated) return null;
  return (
    <div className="rounded-md border bg-muted/30 p-2.5 text-xs">
      <Badge variant="outline" className="mb-1.5">
        指纹 {generated.fingerprint}
      </Badge>
      <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px]">{generated.privateKeyPem}</pre>
      <p className="mt-1 text-muted-foreground">请妥善保存私钥；上方公钥可直接点左侧「添加受信公钥」加入信任库。</p>
    </div>
  );
}

function TrustedKeysPanel({
  form,
  policy,
  busy,
  set,
  onAddKey,
  onRemoveKey,
}: Pick<KeyPanelProps, 'form' | 'policy' | 'busy' | 'set' | 'onAddKey' | 'onRemoveKey'>) {
  return (
    <div className="flex flex-col gap-3">
      <h4 className="font-medium text-sm">受信发布者公钥（{policy?.trustedPublishers.length ?? 0}）</h4>
      <AddKeyForm form={form} busy={busy} set={set} onAddKey={onAddKey} />
      <TrustedKeyList keys={policy?.trustedPublishers ?? []} busy={busy} onRemoveKey={onRemoveKey} />
    </div>
  );
}

function SignForm({ form, busy, set, onSign }: Pick<KeyPanelProps, 'form' | 'busy' | 'set' | 'onSign'>) {
  const canSign = busy === null && Boolean(form.signPath.trim() && form.signKey.trim() && form.keyId.trim());
  return (
    <div className="flex flex-col gap-2.5">
      <Input
        aria-label="待签名技能目录"
        placeholder="待签名的本机技能目录绝对路径…"
        value={form.signPath}
        onChange={(e) => set({ signPath: e.target.value })}
      />
      <Textarea
        aria-label="签名私钥 PEM"
        rows={3}
        placeholder="粘贴签名私钥 PEM"
        value={form.signKey}
        onChange={(e) => set({ signKey: e.target.value })}
      />
      <Input
        aria-label="签名 Key ID"
        placeholder="Key ID（如 team-2026）"
        value={form.keyId}
        onChange={(e) => set({ keyId: e.target.value })}
      />
      <Button type="button" variant="outline" size="sm" className="self-start" disabled={!canSign} onClick={onSign}>
        生成目录签名文件
      </Button>
    </div>
  );
}

export default function SkillSecurityKeysPanel(props: KeyPanelProps) {
  return (
    <div className="grid gap-4 border-t pt-4 lg:grid-cols-2">
      <TrustedKeysPanel
        form={props.form}
        policy={props.policy}
        busy={props.busy}
        set={props.set}
        onAddKey={props.onAddKey}
        onRemoveKey={props.onRemoveKey}
      />
      <div className="flex flex-col gap-3">
        <h4 className="font-medium text-sm">发布者签名工具（Ed25519 目录树签名）</h4>
        <Button type="button" variant="outline" size="sm" className="self-start" disabled={props.busy !== null} onClick={props.onGenKey}>
          <KeyRound className="size-3.5" />
          生成新密钥对
        </Button>
        <GeneratedKeyBox generated={props.form.generated} />
        <SignForm form={props.form} busy={props.busy} set={props.set} onSign={props.onSign} />
      </div>
    </div>
  );
}
