import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { RuleSource } from '../../../kernel/rules';
import type { RuleDescriptor, RuleResolution } from '../../../kernel/types';
import { auditRules } from '../audit';

const DAY = 24 * 60 * 60 * 1000;
const now = 1_800_000_000_000;

function source(scope: RuleSource['scope'], label: string, chars: number, hash: string, mtimeMs = now): RuleSource {
  return {
    scope,
    label,
    file: `${scope}/${label}`,
    exists: true,
    chars,
    mtimeMs,
    priority: scope === 'project' ? 80 : 70,
    trust: 'user',
    contentHash: hash.repeat(64).slice(0, 64),
  };
}

function descriptor(item: RuleSource): RuleDescriptor {
  return {
    id: `rules:${item.scope}:${item.label}:${item.contentHash.slice(0, 8)}`,
    label: item.label,
    source: item.scope === 'project' ? 'project' : 'user',
    scope: 'workspace',
    priority: item.priority,
    trust: 'user',
    contentHash: item.contentHash,
    active: item.exists,
  };
}

describe('规则命中审计与精简建议', () => {
  test('标记重复、超长、长期未更新与空文件，并估算 token', () => {
    const a = source('global', 'same.md', 120, 'a');
    const b = source('project', 'dup.md', 120, 'a');
    const big = source('project', 'big.md', 2500, 'b', now - 40 * DAY);
    const empty = source('global', 'empty.md', 0, 'c');
    const all = [a, b, big, empty];
    const resolution: RuleResolution = {
      schemaVersion: 1,
      applied: [descriptor(b), descriptor(big), descriptor(a)].filter((d, i, arr) => arr.findIndex((x) => x.id === d.id) === i),
      ignored: [descriptor(a).id === 'rules:global:same.md:aaaaaaaa' ? descriptor(a) : descriptor(b)],
      conflicts: [{ left: descriptor(b).id, right: descriptor(a).id, reason: 'same_content_duplicate', winner: descriptor(b).id }],
    };
    const audit = auditRules(
      all,
      resolution,
      { [a.file]: { injections: 2, lastInjectedAt: now }, [big.file]: { injections: 2, lastInjectedAt: now } },
      now,
    );
    assert.equal(audit.totalSources, 4);
    const dupItems = audit.items.filter((item) => item.flags.includes('duplicate'));
    assert.equal(dupItems.length, 1);
    assert.ok(dupItems[0].duplicateOf);
    const bigItem = audit.items.find((item) => item.label === 'big.md');
    assert.ok(bigItem?.flags.includes('oversized'));
    assert.ok(bigItem?.flags.includes('stale'));
    assert.equal(bigItem?.estimatedTokens, 625);
    assert.ok(bigItem?.advice);
    const emptyItem = audit.items.find((item) => item.label === 'empty.md');
    assert.ok(emptyItem?.flags.includes('empty'));
    assert.ok(audit.suggestions.some((line) => line.includes('重复')));
    assert.ok(audit.suggestions.some((line) => line.includes('超长')));
  });

  test('精简规则集给出无需调整建议', () => {
    const ok = source('project', 'AGENTS.md', 300, 'd');
    const resolution: RuleResolution = { schemaVersion: 1, applied: [descriptor(ok)], ignored: [], conflicts: [] };
    const audit = auditRules([ok], resolution, { [ok.file]: { injections: 1, lastInjectedAt: now } }, now);
    assert.equal(audit.activeSources, 1);
    assert.equal(audit.estimatedTokens, 75);
    assert.deepEqual(audit.suggestions, ['规则集精简，无需调整']);
  });
});
