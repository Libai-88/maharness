/**
 * ui/src/workspace-types.ts —— 工作区/项目（ProjectPicker、FilesView、App 共享）
 *
 * 单独成文件，避免 types.ts 继续膨胀；与 `server/routes/workspaces.ts` 的响应形状保持一致。
 */
export interface WorkspaceInfo {
  name?: string | null;
  dangerous?: boolean;
  id: string;
  path: string;
  current: boolean;
}
