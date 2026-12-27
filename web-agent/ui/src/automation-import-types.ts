export type AutomationImportStrategy = 'skip' | 'overwrite' | 'copy';
export type AutomationImportAction = 'add' | 'skip' | 'replace' | 'copy';

export interface AutomationImportPlanItem {
  sourceId: string;
  name: string;
  kind: 'new' | 'conflict';
  action: AutomationImportAction;
  existingId?: string;
  existingName?: string;
  warnings: string[];
}

export interface AutomationImportPlan {
  format: string;
  version: number;
  strategy: AutomationImportStrategy;
  items: AutomationImportPlanItem[];
  counts: { add: number; replace: number; copy: number; skip: number };
  warnings: string[];
  requiresConfirmation: true;
}

export interface AutomationImportResult {
  summary: { added: number; replaced: number; copied: number; skipped: number };
  automations: { id: string; sourceId: string; name: string; action: AutomationImportAction }[];
  warnings: string[];
  requiresConfirmation: true;
}

export interface AutomationImportRequest {
  bundle: unknown;
  strategy?: AutomationImportStrategy;
  resolutions?: Record<string, AutomationImportAction>;
}

export interface AutomationExportFile {
  filename: string;
  content: string;
  contentType: string;
}
