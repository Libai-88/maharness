/** 新任务使用的执行模式；只影响之后创建的 run，不改变已有任务。 */
export type AgentMode = 'minimal' | 'standard' | 'full';
/** 兼容旧命名：guided 等价 standard，freehand 等价 minimal。 */
export type HarnessProfile = 'guided' | 'freehand';

const STORAGE_KEY = 'maharness-agent-mode';
const LEGACY_KEY = 'maharness-harness-profile';
const FULL_RISK_KEY = 'maharness-full-access-risk';
export const FULL_ACCESS_NOTICE_VERSION = 'full-access-2026-12-15';
export const FULL_ACCESS_WARNING =
  '完全访问会关闭审批、只读、工作区沙箱、密钥/授权配置/发布/插件开发/子代理限制。Agent 可以直接读取、修改、删除本机文件，执行任意命令，访问网络并读取密钥。由此造成的文件丢失、数据泄露、服务中断、费用和法律责任由你自行承担。若会话处于计划模式，发送 full 任务会退出计划模式。请先备份数据，仅在隔离、可恢复的环境中使用。';

export function fullAccessRiskAccepted(): boolean {
  try {
    return localStorage.getItem(FULL_RISK_KEY) === FULL_ACCESS_NOTICE_VERSION;
  } catch {
    return false;
  }
}

export function acceptFullAccessRisk(accepted: boolean): void {
  try {
    if (accepted) localStorage.setItem(FULL_RISK_KEY, FULL_ACCESS_NOTICE_VERSION);
    else localStorage.removeItem(FULL_RISK_KEY);
  } catch {
    /* 隐私模式下按本次会话处理 */
  }
}

export function readAgentMode(): AgentMode {
  try {
    const current = localStorage.getItem(STORAGE_KEY);
    if (current === 'minimal' || current === 'standard' || current === 'full') return current;
    const legacy = localStorage.getItem(LEGACY_KEY);
    return legacy === 'freehand' ? 'minimal' : 'standard';
  } catch {
    return 'standard';
  }
}

export function writeAgentMode(mode: AgentMode): void {
  try {
    localStorage.setItem(STORAGE_KEY, mode);
    localStorage.removeItem(LEGACY_KEY);
  } catch {
    /* 隐私模式下只影响本次页面，不阻塞任务 */
  }
}

export function harnessProfileOf(mode: AgentMode): HarnessProfile {
  return mode === 'minimal' ? 'freehand' : 'guided';
}

/** 旧代码入口保留；新代码直接用 readAgentMode。 */
export function readHarnessProfile(): HarnessProfile {
  return harnessProfileOf(readAgentMode());
}

export function writeHarnessProfile(profile: HarnessProfile): void {
  writeAgentMode(profile === 'freehand' ? 'minimal' : 'standard');
}
