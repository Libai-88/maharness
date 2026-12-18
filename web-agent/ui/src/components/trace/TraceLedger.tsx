import { ChevronRight as IconCaret } from 'lucide-react';
import type { RunInfo } from '../../run-api';
import RunDiagnostics from '../RunDiagnostics';

interface Props {
  run: RunInfo;
  open: boolean;
  onToggle: (open: boolean) => void;
}

/** ⑥ 底账折子：打开才挂 RunDiagnostics，折叠状态由上层记住 */
export default function TraceLedger({ run, open, onToggle }: Props) {
  return (
    <details className="rt-ledger" onToggle={(event) => onToggle(event.currentTarget.open)}>
      <summary className="rt-ledger-sum">
        <IconCaret className="rt-ledger-caret" aria-hidden="true" />
        任务输入、权限与执行结果
      </summary>
      {open && (
        <div className="rt-ledger-body">
          <RunDiagnostics run={run} />
        </div>
      )}
    </details>
  );
}
