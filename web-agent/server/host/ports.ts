import type { ToolDef } from '../../kernel/types';
import type { AutomationService } from '../automations';
import type { ExperienceService } from '../experience';
import type { MemoryAdminService } from './adapters/memory';

/**
 * Narrow host-service ports consumed by HTTP routes and read-only projections.
 *
 * These are deliberately smaller than the service classes: routes validate and
 * map HTTP, while durable Run facts remain owned by the host services. New
 * route code must extend a port here instead of importing a concrete service
 * implementation.
 */
export type ExperienceReviewReadPort = Pick<ExperienceService, 'list' | 'review' | 'audits'>;

export type ExperienceReviewWritePort = Pick<
  ExperienceService,
  'estimate' | 'create' | 'cancel' | 'deepen' | 'audit' | 'calibrate' | 'adoptSuggestion'
>;

export type ExperienceFindingPort = Pick<
  ExperienceService,
  'findings' | 'updateFinding' | 'reproduceFinding' | 'recordRegressionResult' | 'evolveFinding'
>;

export type ExperiencePort = ExperienceReviewReadPort & ExperienceReviewWritePort & ExperienceFindingPort;

export type AutomationReadPort = Pick<AutomationService, 'list' | 'occurrences' | 'get'>;

export type AutomationWritePort = Pick<AutomationService, 'create' | 'update' | 'confirm' | 'pause' | 'resume' | 'cancel'>;

export type AutomationGovernancePort = Pick<
  AutomationService,
  | 'listAlerts'
  | 'alertPolicy'
  | 'ackAlert'
  | 'resolveAlert'
  | 'updateAlertPolicy'
  | 'exportAutomations'
  | 'previewAutomationImport'
  | 'importAutomations'
>;

export type AutomationRunPort = Pick<AutomationService, 'runNow' | 'cancelRun'>;

export type AutomationDeliveryPort = Pick<AutomationService, 'deliveries' | 'markDeliveryRead'>;

export type AutomationPort = AutomationReadPort &
  AutomationWritePort &
  AutomationGovernancePort &
  AutomationRunPort &
  AutomationDeliveryPort;

export interface HostPorts {
  automations?: AutomationPort;
  experience?: ExperiencePort;
  memory?: MemoryAdminService;
}

export interface HostToolPorts {
  runTools: () => ToolDef[];
}
