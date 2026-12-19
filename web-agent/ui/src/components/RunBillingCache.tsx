import type { RunInfo } from '../run-info';
import RunCacheLedger from './RunCacheLedger';

/** 运行检修台：计费提示与缓存账本。 */
export default function RunBillingCache({ run }: { run: RunInfo }) {
  return (
    <>
      {run.billingNotice && (
        <p role="status" className="text-sm">
          {run.billingNotice}
        </p>
      )}
      <RunCacheLedger run={run} />
    </>
  );
}
