/**
 * outcome 基准入口：固定真实任务集 + 机器可验证断言 + 成功率/耗时/成本对比。
 *
 *   npm run outcome:list
 *   npm run outcome:check                  # 不调用模型，自检题面与断言
 *   npm run outcome:eval -- --targets evals/targets.json [--repeat 1] [--baseline-report ...]
 */
import { runOutcomeCli } from '../evals/outcome/cli';

try {
  process.exit(await runOutcomeCli(process.argv.slice(2)));
} catch (error) {
  console.error(`[outcome:eval] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}
