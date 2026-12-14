export type ProviderBusy = 'save' | 'test' | 'pull' | null;

export type ProviderNotice = { ok: boolean; text: string };

export type ProviderTestResult = { ok: boolean; ms: number; pending?: boolean };
