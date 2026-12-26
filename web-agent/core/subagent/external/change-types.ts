export type ExternalChangeStatus = 'added' | 'modified' | 'deleted';

export interface ExternalChangeFile {
  path: string;
  status: ExternalChangeStatus;
  hash: string | null;
}

/** 返回给父任务的只读变更摘要：应用需要用户审批后再调用 apply_external_changes。 */
export interface ExternalAgentChange {
  changeId: string;
  digest: string;
  files: ExternalChangeFile[];
  diff: string;
  diffTruncated: boolean;
  filesTruncated: boolean;
  /** 文件数未超限时才能由 apply_external_changes 应用。 */
  applyable: boolean;
}

export interface ExternalApplyResult {
  changeId: string;
  digest: string;
  applied: true;
  files: string[];
}
