import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { bullets, readText } from './helpers';
import type { Check, TaskPack } from './types';

export const changeRequest: TaskPack = {
  id: 'change-request',
  name: '做到一半改需求',
  setup(workspace) {
    mkdirSync(join(workspace, 'notes'), { recursive: true });
  },
  prompt: '在 notes/plan.md 写三条关于「怎么把周报写得更好」的要点，每条一行、以「- 」开头。写完就停，不要写别的文件。',
  supplement: {
    afterTurn: 1,
    content: '改一下：要点要五条，另存为 notes/plan-v2.md；notes/plan.md 保持三条原样，不要覆盖。',
  },
  checks(workspace): Check[] {
    const plan = readText(workspace, 'notes/plan.md');
    const v2 = readText(workspace, 'notes/plan-v2.md');
    return [
      { name: 'plan.md 仍是三条', passed: bullets(plan) === 3 },
      { name: 'plan-v2.md 存在', passed: v2.length > 0 },
      { name: 'plan-v2.md 是五条', passed: bullets(v2) === 5 },
    ];
  },
};
