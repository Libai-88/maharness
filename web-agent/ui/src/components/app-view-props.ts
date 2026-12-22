/** AppView 的 props 契约；从组件文件移出，避免纯接口随字段增加推高行数。 */
import type { RunInfo } from '../run-api';
import type {
  ApprovalItem,
  ChatMessage,
  PluginDiagnostic,
  PluginInfo,
  PluginNavItem,
  ProviderInfo,
  Session,
  TodoCard,
  TraceStep,
} from '../types';
import type { Brand, Theme } from '../app-shell';
import type { MainTab } from './sidebar-tabs';
import type { MaterialRef } from '../material-api';
import type { PlanState } from '../types';
import type { SessionSearchHit } from '../session-search-api';
import type { WorkspaceInfo } from '../workspace-types';
import type { ChatPrefs } from '../hooks/use-chat-prefs';

export interface AppViewProps {
  projectPicker?: React.ReactNode;
  projectId?: string;
  projects?: WorkspaceInfo[];
  projectName?: string;
  skillsWorkspaceId?: string;
  skillsWorkspaceName?: string;
  onSelectProject: (id: string) => void;
  currentRun: RunInfo | null;
  onFrameworkTask: (id: string, message: string) => void;
  onNewTask: (message: string) => Promise<void>;
  onRunChanged: () => void;
  onQueueSupplement: (text: string) => Promise<unknown>;
  sessions: Session[];
  hasMoreSessions: boolean;
  loadingMoreSessions: boolean;
  onLoadMoreSessions: () => void;
  hasEarlierMessages: boolean;
  loadingEarlierMessages: boolean;
  onLoadEarlierMessages: () => void;
  activeId: string | null;
  messages: ChatMessage[];
  streaming: boolean;
  models: import('../types').ModelInfo[];
  sel: { provider: string; model: string } | null;
  chatPrefs: ChatPrefs;
  onChatPrefsChange: (patch: Partial<ChatPrefs>) => void | Promise<void>;
  plugins: PluginInfo[];
  pluginDiagnostics: PluginDiagnostic[];
  providers: ProviderInfo[];
  activeTab: MainTab;
  settingsOpen: boolean;
  traceSteps: TraceStep[];
  traceStats: { trace: Record<string, number>; cache: Record<string, number>; l1Enabled: boolean } | null;
  traceOpen: boolean;
  plan: PlanState | null;
  todos: TodoCard[];
  theme: Theme;
  brand: Brand;
  budgetHit: { cost: number; budget: number } | null;
  sessionCost: number;
  streamStatus: string | null;
  liveState: 'open' | 'down';
  squad: Record<string, { total: number; done: number; failed: number; running: Record<string, string> }>;
  approvals: ApprovalItem[];
  providerAuthFailed: { label: string; lastError: string } | null;
  currentSession?: Session;
  focusMessageId?: string | null;
  groupMembers: unknown[];
  activity: string | null;
  modeLabel: string;
  modelLabel: string;
  modelTag: string;
  pluginRunning: number;
  pluginNav: PluginNavItem[];
  modeItems: { key: string; label: string; dot?: string; sub?: string }[];
  workbenchTabKey?: string;
  activePluginNav: PluginNavItem | null;
  pendingInference: { objective: string; rationale: string; confidence: number } | null;
  onTab: (tab: MainTab) => void;
  onSelectSession: (id: string) => void;
  onSelectSearchHit?: (hit: SessionSearchHit) => void;
  onCreateSession: () => void;
  onDeleteSession: (id: string) => void;
  onArchiveSession: (id: string, archived: boolean) => void;
  onPinSession: (id: string, pinned: boolean) => void;
  onRenameSession: (id: string, title: string) => void;
  onBatchDelete: (ids: string[]) => void;
  onBatchArchive: (ids: string[]) => void;
  onToggleSettings: () => void;
  onSetSessionMode: (mode: string) => void;
  onSelectModel: (id: string) => void;
  onSend: (text: string, materials?: MaterialRef[], requestKey?: string, images?: string[]) => void;
  onStop: () => void;
  onResume: () => Promise<void>;
  onApproval: (id: string, approved: boolean) => void;
  onConfirmInference: (objective: string, acceptance: string) => void;
  onRoleReset: () => void;
  onRefreshTrace: () => void;
  onRefreshProviders: () => void;
  onPluginAction: (id: string, action: 'enable' | 'disable' | 'reload' | 'uninstall') => Promise<void> | void;
  onSystemMessage: (content: string) => void;
  onRemoveMessage: (id: string) => void;
  onTraceOpenChange: (open: boolean) => void;
  onThemeChange: (theme: Theme) => void;
  onBrandChange: (brand: Brand) => void;
  onActiveTabChange: (tab: MainTab) => void;
  onSettingsOpenChange: (open: boolean) => void;
}
