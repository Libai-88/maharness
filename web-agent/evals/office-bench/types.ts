export type BenchCategory = 'ocr' | 'docx' | 'pdf' | 'xlsx' | 'workbench' | 'ssrf';

export interface BenchSpec {
  id: string;
  category: BenchCategory;
  title: string;
  prompt: string;
  plugins: string[];
  rubric: Record<string, unknown>;
  buildInputs: (caseDir: string) => Promise<void> | void;
}

export interface BenchSeedTask {
  title: string;
  status?: string;
  blockedByTitles?: string[];
  prio?: number;
  note?: string;
}
