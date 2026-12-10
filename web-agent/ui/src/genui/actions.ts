import { createContext, useContext } from 'react';
import type { ViewAction } from '@/generated/ui';

export type ViewActionRunner = (action: ViewAction, values?: Record<string, unknown>) => void;

export interface ViewActionContextValue {
  actions: ViewAction[];
  run: ViewActionRunner;
}

const noop: ViewActionRunner = () => {};

export const ViewActionContext = createContext<ViewActionContextValue>({ actions: [], run: noop });

export function useViewAction(): ViewActionContextValue {
  return useContext(ViewActionContext);
}
