/** Windows 原生 OS 沙箱“手”层公共契约（顶层共享包，不依赖 kernel 冻结导出）。 */

export type SandboxLevel = 'L0' | 'L1' | 'L2';
export type SandboxShellKind = 'powershell' | 'pwsh' | 'cmd' | 'bash';
export type SandboxEnvMode = 'scrub-secrets' | 'strict-allowlist';

export interface SandboxLimits {
  maxJobMemoryBytes?: number;
  maxProcessMemoryBytes?: number;
  maxActiveProcesses?: number;
  maxCpuTimeMs?: number;
  cpuRatePercent?: number;
}

export interface NetworkPolicySpec {
  mode: 'allow' | 'proxy' | 'deny';
  allowedHosts?: string[];
  allowedLocalPorts?: number[];
  requireHardNetworkIsolation?: boolean;
}

export interface SandboxSpec {
  kind: 'process' | 'shell';
  command: string;
  argv?: string[];
  shellKind?: SandboxShellKind;
  cwd: string;
  env?: Record<string, string>;
  envAllowlist?: string[];
  envMode?: SandboxEnvMode;
  allowSecretEnv?: boolean;
  timeoutMs?: number;
  sandboxLevel?: SandboxLevel;
  writableDirs?: string[];
  limits?: SandboxLimits;
  network?: NetworkPolicySpec;
  maxOutputBytes?: number;
  sessionKey?: string;
  signal?: AbortSignal;
}

export interface DeniedResource {
  kind: 'path' | 'network' | 'process';
  value: string;
  operation: string;
}

export interface SandboxDeniedInfo {
  code: 'SANDBOX_DENIED';
  deniedResource: DeniedResource;
  hint?: string;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  truncated?: boolean;
  timedOut?: boolean;
  cancelled?: boolean;
  sandboxLevel: SandboxLevel;
  durationMs: number;
  peakJobMemoryBytes?: number;
  lowIntegrityApplied?: boolean;
  jobAssigned?: boolean;
  setupElapsedUs?: number;
  denied?: SandboxDeniedInfo;
  networkEnforcement?: 'none' | 'proxy-env';
}

export interface OutputChunk {
  stream: 'stdout' | 'stderr';
  text: string;
}

export type SandboxExecution = AsyncIterable<OutputChunk> & Promise<ExecResult> & { cancel(reason?: string): void };

export interface SandboxedExecutor {
  execute(spec: SandboxSpec): SandboxExecution;
}

export interface ActiveSandboxInfo {
  id: string;
  pid?: number;
  level: SandboxLevel;
  command: string;
  startedAt: number;
  rssBytes?: number;
}

export interface SandboxBlockStats {
  totalStarted: number;
  totalDenied: number;
  byKind: Record<'path' | 'network' | 'process', number>;
}

export interface SandboxEscalation {
  id: string;
  sessionKey: string;
  deniedResource: DeniedResource;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: number;
  decidedAt?: number;
}
