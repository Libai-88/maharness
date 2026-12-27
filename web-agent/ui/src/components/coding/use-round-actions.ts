// ui/src/components/coding/use-round-actions.ts —— 轮次结束/放弃/回滚的串行动作状态。
import { useState } from 'react';
import { codingApi } from '../../coding-api';
import { errorText } from './coding-format';

export function useRoundActions(sessionId: string, onChanged: () => void) {
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');

  const finishOrCancel = async (roundId: string, action: 'finish' | 'cancel') => {
    setBusyId(roundId);
    setError('');
    try {
      if (action === 'finish') await codingApi.finishRound(sessionId, roundId);
      else await codingApi.cancelRound(sessionId, roundId);
      onChanged();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusyId('');
    }
  };

  const rollback = async (roundId: string): Promise<boolean> => {
    setBusyId(roundId);
    setError('');
    try {
      await codingApi.rollbackRound(sessionId, roundId);
      onChanged();
      return true;
    } catch (reason) {
      setError(errorText(reason));
      return false;
    } finally {
      setBusyId('');
    }
  };

  return { busyId, error, finishOrCancel, rollback };
}
