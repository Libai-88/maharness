/** server/store/sqlite/key-vault.ts —— Provider 密钥加解密与 keyBroken 状态账本（ADR 0007） */
import { decryptSecret, encryptSecret } from '../../secrets';
import type { SecretKeyInfo } from '../../secrets';
import { decryptPurposeSecret, encryptPurposeSecret, isPurposeEncrypted } from '../../../kernel/secret-box';
import { providerPurpose, type ProviderRow, type StoreKeyStatus } from '../../db-schema';
import { isEncrypted } from '../../secrets';

export class ProviderKeyVault {
  private seenCiphertext = false;
  private readonly brokenKeys = new Map<string, string>();
  private readonly warnedKeys = new Set<string>();

  constructor(
    private readonly secretKey: Buffer | undefined,
    private readonly masterKey: SecretKeyInfo | undefined,
  ) {}

  markCiphertext(): void {
    this.seenCiphertext = true;
  }

  hasSecretKey(): boolean {
    return !!this.secretKey;
  }

  forget(providerId: string): void {
    this.brokenKeys.delete(providerId);
    this.warnedKeys.delete(providerId);
  }

  decryptKey(blob: string, providerId?: string): string {
    if (isEncrypted(blob) || isPurposeEncrypted(blob)) this.seenCiphertext = true;
    if (!this.secretKey || !blob) {
      // 库里是密文而本次运行没有主密钥（secret.key 丢失/异常被保留）：返回值口径
      // 保持历史行为（密文原样透传，见 server/tests/db.spec.ts 对无密钥 Store 的断言），
      // 但**必须记账**：否则调用方只看 apiKey 时又回到「看起来已配置」的假象。
      if ((isEncrypted(blob) || isPurposeEncrypted(blob)) && providerId) this.brokenKeys.set(providerId, 'no-master-key');
      return blob;
    }
    try {
      const plain = isPurposeEncrypted(blob)
        ? decryptPurposeSecret(blob, this.secretKey, providerId ? providerPurpose(providerId) : undefined)
        : decryptSecret(blob, this.secretKey);
      if (providerId) this.brokenKeys.delete(providerId); // 修好了就摘掉故障标记，不留残余
      return plain;
    } catch (err) {
      if (providerId) {
        // 同一行同一原因只报一次：状态接口/列表轮询不该把日志刷满
        if (!this.warnedKeys.has(providerId)) {
          this.warnedKeys.add(providerId);
          console.warn(
            `[store] provider ${providerId} 的 api_key 解密失败（密钥变更或密文损坏），该供应商不可用:`,
            err instanceof Error ? err.message : String(err),
          );
        }
        this.brokenKeys.set(providerId, 'decrypt-failed');
      }
      return '';
    }
  }

  encryptKey(plain: string, providerId?: string): string {
    if (!this.secretKey || !plain) return plain;
    return providerId ? encryptPurposeSecret(plain, this.secretKey, providerPurpose(providerId)) : encryptSecret(plain, this.secretKey);
  }

  withKeyState(r: ProviderRow): ProviderRow {
    const reason = this.brokenKeys.get(r.id);
    if (!reason) return r;
    return { ...r, keyBroken: true, keyBrokenReason: reason };
  }

  isKeyBroken(id: string): boolean {
    return this.brokenKeys.has(id);
  }

  keyStatus(rows: ProviderRow[]): StoreKeyStatus {
    return {
      hasMasterKey: this.masterKey ? !!this.masterKey.key : !!this.secretKey,
      hasCiphertext: this.seenCiphertext || rows.some((r) => r.keyBroken),
      broken: rows.filter((r) => r.keyBroken).map((r) => ({ id: r.id, label: r.label, reason: r.keyBrokenReason ?? 'decrypt-failed' })),
    };
  }
}
