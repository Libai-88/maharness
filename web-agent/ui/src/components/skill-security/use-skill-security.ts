import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { type BlockThreshold, skillSecurityApi, type SkillSecurityPolicy } from '../../skill-security-api';
import type { KeyFormState } from './SkillSecurityKeysPanel';

export type SecFormState = KeyFormState & {
  blockThreshold: BlockThreshold;
  ackThreshold: SkillSecurityPolicy['ackThreshold'];
  signatureMode: SkillSecurityPolicy['signatureMode'];
  scanPath: string;
};

type ScanResult = Awaited<ReturnType<typeof skillSecurityApi.scan>> | null;

const INITIAL_FORM: Omit<SecFormState, 'generated'> & { generated: SecFormState['generated'] } = {
  blockThreshold: 'critical',
  ackThreshold: 'high',
  signatureMode: 'warn',
  label: '',
  pubKey: '',
  scanPath: '',
  signPath: '',
  signKey: '',
  keyId: '',
  generated: null,
};

function buildKeyAndPolicyActions(ctx: {
  form: SecFormState;
  run: (k: string, f: () => Promise<void>) => Promise<void>;
  applyPolicy: (p: SkillSecurityPolicy) => void;
  set: (p: Partial<SecFormState>) => void;
  setScanResult: (r: Awaited<ReturnType<typeof skillSecurityApi.scan>> | null) => void;
}) {
  const { form, run, applyPolicy, set, setScanResult } = ctx;
  return {
    savePolicy: () =>
      void run('policy', async () => {
        const res = await skillSecurityApi.savePolicy({
          blockThreshold: form.blockThreshold,
          ackThreshold: form.ackThreshold,
          signatureMode: form.signatureMode,
        });
        applyPolicy(res.policy);
        toast.success('技能安全策略已保存并即时生效');
      }),
    scanLocal: () =>
      void run('scan', async () => {
        setScanResult(await skillSecurityApi.scan({ target: 'path', path: form.scanPath.trim() }));
      }),
    addTrustedKey: () =>
      void run('addKey', async () => {
        const res = await skillSecurityApi.addTrustedKey({ label: form.label.trim() || '自定义发布者', publicKeyPem: form.pubKey });
        applyPolicy(res.policy);
        set({ label: '', pubKey: '' });
        toast.success('受信公钥已添加');
      }),
  };
}

function buildSignActions(ctx: {
  form: SecFormState;
  run: (k: string, f: () => Promise<void>) => Promise<void>;
  applyPolicy: (p: SkillSecurityPolicy) => void;
  set: (p: Partial<SecFormState>) => void;
}) {
  const { form, run, applyPolicy, set } = ctx;
  return {
    removeTrustedKey: (keyId: string) =>
      void run(`rmKey:${keyId}`, async () => {
        const res = await skillSecurityApi.removeTrustedKey(keyId);
        applyPolicy(res.policy);
        toast.success('已移除受信公钥');
      }),
    genKeypair: () =>
      void run('genKey', async () => {
        const kp = await skillSecurityApi.generateKeypair();
        set({ generated: kp, signKey: kp.privateKeyPem, keyId: kp.keyId });
        toast.success('密钥对已在内存生成，私钥不会写入服务端磁盘');
      }),
    signDirectory: () =>
      void run('sign', async () => {
        const res = await skillSecurityApi.sign({ path: form.signPath.trim(), privateKeyPem: form.signKey, keyId: form.keyId.trim() });
        toast.success(`目录签名完成：${res.fingerprint}`);
      }),
  };
}

export function useSkillSecurityState() {
  const [policy, setPolicy] = useState<SkillSecurityPolicy | null>(null);
  const [form, setFormState] = useState<SecFormState>(INITIAL_FORM);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scanResult, setScanResult] = useState<ScanResult>(null);

  const set = useCallback((p: Partial<SecFormState>) => setFormState((prev) => ({ ...prev, ...p })), []);
  const applyPolicy = useCallback((p: SkillSecurityPolicy) => {
    if (!p || typeof p !== 'object') return;
    setPolicy(p);
    setFormState((prev) => ({
      ...prev,
      blockThreshold: p.blockThreshold ?? prev.blockThreshold,
      ackThreshold: p.ackThreshold ?? prev.ackThreshold,
      signatureMode: p.signatureMode ?? prev.signatureMode,
    }));
  }, []);

  useEffect(() => {
    skillSecurityApi
      .policy()
      .then((res) => applyPolicy(res.policy))
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, [applyPolicy]);

  async function run(key: string, fn: () => Promise<void>) {
    if (busy) return;
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  const ctx = { form, run, applyPolicy, set, setScanResult };
  return { policy, form, busy, error, scanResult, set, ...buildKeyAndPolicyActions(ctx), ...buildSignActions(ctx) };
}
