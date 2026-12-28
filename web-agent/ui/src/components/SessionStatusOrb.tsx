// ui/src/components/SessionStatusOrb.tsx —— 会话头状态球：随运行状态平滑变形，完成后短暂亮起对勾
import { useEffect, useRef, useState } from 'react';
import AgentStatusOrb from './chat/AgentStatusOrb';
import { sessionOrbState } from '../chat/status-orb';

const DONE_PULSE_MS = 1800;

export default function SessionStatusOrb({
  liveState,
  streaming,
  activity,
  awaitingUser,
}: {
  liveState: 'open' | 'down';
  streaming: boolean;
  activity: string | null;
  awaitingUser?: boolean;
}) {
  const base = sessionOrbState({ liveState, streaming, activity, awaitingUser });
  const active = liveState === 'open' && (streaming || Boolean(awaitingUser));
  const [completed, setCompleted] = useState(false);
  const wasActive = useRef(false);
  useEffect(() => {
    if (active) {
      wasActive.current = true;
      setCompleted(false);
      return;
    }
    if (liveState === 'open' && wasActive.current) {
      wasActive.current = false;
      setCompleted(true);
      const timer = window.setTimeout(() => setCompleted(false), DONE_PULSE_MS);
      return () => window.clearTimeout(timer);
    }
    wasActive.current = false;
    setCompleted(false);
    return undefined;
  }, [active, liveState]);
  return <AgentStatusOrb state={completed ? 'done' : base} size={22} dots={140} dotSize={1} interactive className="chat-session-orb" />;
}
