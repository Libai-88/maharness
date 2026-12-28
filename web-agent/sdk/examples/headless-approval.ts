/**
 * 示例 02：headless 回调处理审批与通用卡片（question/secret/approval）。
 * 运行：tsx sdk/examples/headless-approval.ts http://localhost:3000 <model> <provider>
 */
import { MaharnessClient } from '../client';
import { runHeadless } from '../headless';

const [baseUrl = 'http://localhost:3000', model = 'm', provider = 'p'] = process.argv.slice(2);

async function main(): Promise<void> {
  const client = new MaharnessClient({ baseUrl });
  const result = await runHeadless(client, {
    prompt: '在隔离工作区创建并验证一个文件',
    model,
    provider,
    budgetUsd: 1,
    budgetPolicy: 'enforce',
    // 非交互 CI：默认拒绝高风险审批；仅对明确列出的工具放行。
    onApproval: (request) => (request.name === 'write_file' ? 'approve' : 'deny'),
    onCard: (card) => {
      if (card.kind === 'question') return { action: 'answer', optionId: card.payload.options?.[0]?.id };
      if (card.kind === 'approval') return { action: 'approve' };
      return 'wait';
    },
  });
  console.log(JSON.stringify({ status: result.status, pendingApprovals: result.pendingApprovals.length }, null, 2));
}

void main();
