/**
 * SDK 版本兼容矩阵（对标 OpenHands SDK versioning 与 semver 契约）。
 * 约定：SDK 1.x 只与同一主版本的本地服务通信；Node 运行时需满足最低主版本。
 */
export const SDK_API_VERSION = '1.0.0';
export const SDK_MIN_NODE_MAJOR = 20;
export const SDK_SUPPORTED_SERVER_MAJOR = 0;
export const SDK_MIN_SERVER_MINOR = 11;

export interface SdkCompatInput {
  sdkVersion?: string;
  serverVersion: string;
  nodeVersion?: string;
}

export interface SdkCompatResult {
  ok: boolean;
  sdkVersion: string;
  serverVersion: string;
  nodeMajor: number;
  issues: string[];
}

function parseSemver(value: string): [number, number, number] | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(value.trim());
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function checkSdkCompatibility(input: SdkCompatInput): SdkCompatResult {
  const issues: string[] = [];
  const sdkVersion = input.sdkVersion ?? SDK_API_VERSION;
  const nodeMajor = Number(/(\d+)/.exec(input.nodeVersion ?? process.versions.node)?.[1] ?? 0);
  const server = parseSemver(input.serverVersion);
  const sdk = parseSemver(sdkVersion);
  if (!sdk) issues.push(`SDK 版本格式无效：${sdkVersion}`);
  if (!server) issues.push(`服务端版本格式无效：${input.serverVersion}`);
  if (nodeMajor < SDK_MIN_NODE_MAJOR) issues.push(`需要 Node >= ${SDK_MIN_NODE_MAJOR}，当前为 ${nodeMajor || 'unknown'}`);
  if (server && (server[0] !== SDK_SUPPORTED_SERVER_MAJOR || server[1] < SDK_MIN_SERVER_MINOR)) {
    issues.push(
      `服务端 ${input.serverVersion} 不在 SDK ${sdkVersion} 支持范围（>=${SDK_SUPPORTED_SERVER_MAJOR}.${SDK_MIN_SERVER_MINOR}.0 同主版本）`,
    );
  }
  return { ok: issues.length === 0, sdkVersion, serverVersion: input.serverVersion, nodeMajor, issues };
}

export const SDK_COMPAT_MATRIX = [
  { sdk: '1.0.x', server: '>=0.11.0 <1.0.0', node: '>=20', features: ['runs', 'sse', 'cards', 'headless', 'approvals'] },
] as const;
