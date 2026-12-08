/** 新任务使用的执行档位；只影响之后创建的 run，不改变已有任务。 */
export type HarnessProfile = 'guided' | 'freehand';

const STORAGE_KEY = 'maharness-harness-profile';

export function readHarnessProfile(): HarnessProfile {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'freehand' ? 'freehand' : 'guided';
  } catch {
    return 'guided';
  }
}

export function writeHarnessProfile(profile: HarnessProfile): void {
  try {
    localStorage.setItem(STORAGE_KEY, profile);
  } catch {
    /* 隐私模式下只影响本次页面，不阻塞任务 */
  }
}
