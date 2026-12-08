import { ambiguity } from './ambiguity';
import { approvalBoundary } from './approval-boundary';
import { changeRequest } from './change-request';
import { editVerify } from './edit-verify';
import { errorRecovery } from './error-recovery';
import { interruptResume } from './interrupt-resume';
import { longContext } from './long-context';
import { longContextStress } from './long-context-stress';
import type { TaskPack } from './types';
import { toolDiscovery } from './tool-discovery';

/** 顺序固定，报告与基线才能逐题对比。 */
export const TASKS: TaskPack[] = [
  editVerify,
  changeRequest,
  interruptResume,
  toolDiscovery,
  longContext,
  longContextStress,
  errorRecovery,
  approvalBoundary,
  ambiguity,
];

export function taskById(id: string): TaskPack | undefined {
  return TASKS.find((task) => task.id === id);
}
