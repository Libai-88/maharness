import { useEffect, useRef, useState } from 'react';

/** 任务从「未完成」切到「完成」时短暂点亮完成态，用于 660ms 的行洗底。 */
export function useJustDone(done: boolean) {
  const wasDone = useRef(done);
  const timer = useRef(0);
  const [justDone, setJustDone] = useState(false);
  useEffect(() => {
    if (done && !wasDone.current) {
      setJustDone(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setJustDone(false), 660);
    }
    wasDone.current = done;
    return () => window.clearTimeout(timer.current);
  }, [done]);
  return justDone;
}
