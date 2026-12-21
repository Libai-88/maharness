import type { ResearchFixture } from '../core/academic/tests/research-fixture';
import { researchFixtures } from '../core/academic/tests/research-fixture';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const academicJobs = researchFixtures.flatMap((fixture) => {
  const job = { id: fixture.id, name: fixture.name, files: fixture.files.map((file) => file.name), prompt: fixture.prompt };
  return fixture.id === 103 || fixture.id === 104 ? [job, { ...job, id: fixture.id + 100 }] : [job];
});

export function academicFixture(caseId: number): ResearchFixture | undefined {
  return researchFixtures.find((fixture) => fixture.id === (caseId >= 200 ? caseId - 100 : caseId));
}

export function checkAcademicEvidence(
  enabled: boolean,
  caseId: number,
  evidence: string,
  artifacts: number,
  check: (name: string, passed: boolean) => void,
) {
  if (!enabled) {
    check('generated artifact registered', artifacts > 0);
    return;
  }
  const fixture = academicFixture(caseId);
  if (!fixture) throw new Error('ACADEMIC_FIXTURE_NOT_FOUND');
  for (const expected of fixture.checks) check(expected.name, expected.pattern.test(evidence));
  const anchors = (evidence.match(/(?:#material=|material:\/\/)/g) ?? []).length;
  check('source material anchors present', anchors >= fixture.files.length);
}

export function writeAcademicFixtures(workspace: string, caseId: number) {
  const fixture = academicFixture(caseId);
  if (!fixture) throw new Error('ACADEMIC_FIXTURE_NOT_FOUND');
  mkdirSync(workspace, { recursive: true });
  for (const file of fixture.files) writeFileSync(join(workspace, file.name), file.content);
}

export function writeAcademicSnapshot(enabled: boolean, caseDir: string, hashes: Record<string, string>) {
  if (enabled) writeFileSync(join(caseDir, 'source-snapshots.json'), JSON.stringify(hashes, null, 2));
}

export async function runAcademicJobs<T extends { id: number }>(
  jobs: T[],
  isAcademic: boolean,
  stopped: () => boolean,
  execute: (job: T) => Promise<void>,
  report: (job: T, error: unknown) => void,
) {
  for (const job of jobs) {
    if (stopped()) break;
    try {
      await execute(job);
    } catch (error) {
      if (!isAcademic) throw error;
      report(job, error);
    }
  }
}

export function hashAcademicVendor(root: string) {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', 'vendor/academic-research-skills'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean);
  const hash = createHash('sha256');
  for (const file of [...new Set(files)].sort()) if (existsSync(join(root, file))) hash.update(file).update(readFileSync(join(root, file)));
  return hash.digest('hex');
}

export function hashWorkbenchSource(root: string) {
  const files = execFileSync(
    'git',
    [
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '-z',
      'core',
      'kernel',
      'server',
      'scripts',
      'package.json',
      'package-lock.json',
      'ui/src',
      'ui/package.json',
      'ui/package-lock.json',
    ],
    { cwd: root, encoding: 'utf8' },
  )
    .split('\0')
    .filter(Boolean);
  const hash = createHash('sha256');
  for (const file of [...new Set(files)].sort()) if (existsSync(join(root, file))) hash.update(file).update(readFileSync(join(root, file)));
  return hash.digest('hex');
}
