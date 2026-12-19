import { m } from 'motion/react';
import { Button } from '@/components/ui/button';
import type { Ref } from 'react';
import { settleX } from '../../motion/tokens';
import RunDiagnostics from '../RunDiagnostics';
import type { RunInfo } from '../../run-api';

interface Props {
  run: RunInfo | null;
  onClose: () => void;
  onInspect: (run: RunInfo) => void;
  dockRef?: Ref<HTMLElement>;
}

function IdleDock() {
  return (
    <div className="runs-dock-idle" data-testid="run-inspector-idle">
      <p className="runs-eyebrow">检视台</p>
      <div className="runs-dock-scale" aria-hidden="true">
        <span />
        <span />
        <span />
        <span />
        <span />
      </div>
      <p className="runs-dock-idle-title">待检视</p>
      <p className="runs-dock-idle-desc">从左侧挑一条运行，或点卡片上的「诊断与子任务」，在这里展开运行检查器、工具、文件与模型输入。</p>
    </div>
  );
}

export default function RunInspectorDock({ run, onClose, onInspect, dockRef }: Props) {
  return (
    <aside ref={dockRef} className="runs-dock" data-testid="run-inspector-dock" data-active={run ? 'true' : 'false'} aria-label="检视台">
      {run ? (
        <m.div key={run.id} className="runs-dock-card" data-motion="run-dock-enter" variants={settleX} initial="hidden" animate="visible">
          <header className="runs-dock-head">
            <div className="runs-dock-head-copy">
              <p className="runs-eyebrow runs-dock-eyebrow">检视台 · {run.id}</p>
              <p className="runs-dock-objective">{run.objective}</p>
            </div>
            <Button variant="outline" size="sm" className="runs-dock-close" onClick={onClose}>
              关闭详情
            </Button>
          </header>
          <div className="runs-dock-body">
            <RunDiagnostics run={run} onInspect={onInspect} />
          </div>
        </m.div>
      ) : (
        <IdleDock />
      )}
    </aside>
  );
}
