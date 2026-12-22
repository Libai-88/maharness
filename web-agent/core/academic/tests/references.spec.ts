import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bibtex, compareCitation, normalizeDoi, normalizeRecord, type Reference } from '../citation';
import { registerReferenceTools, searchPapers, verifyCitation } from '../references';
import { READ_ONLY_TOOL_NAMES, shouldJournalToolEffect, toolsForRoleScope } from '../../../kernel/tool-contract';
import type { ToolDef } from '../../../kernel/types';
const actual: Reference = {
  doi: '10.1234/test',
  title: 'A study',
  authors: ['Alice Zhang', 'Bob Li'],
  journal: 'Example Journal',
  year: 2024,
  source: 'https://doi.org/10.1234/test',
  retrievedAt: '2026-11-15',
  verification: 'metadata_retrieved',
};
test('Reference metadata comparison reports every field and preserves author order', () => {
  const result = compareCitation(
    { doi: actual.doi, title: 'A Study', authors: ['Bob Li', 'Alice Zhang'], year: 2025, journal: actual.journal },
    actual,
  );
  assert.equal(result.status, 'differences_found');
  assert.equal(result.fields.length, 5);
  assert.equal(result.fields.find((field) => field.field === 'year')?.status, 'different');
  assert.equal(result.fields.find((field) => field.field === 'authors')?.status, 'different');
});
test('Unavailable registration metadata is not reported as an incorrect citation', () => {
  assert.equal(compareCitation({ year: 2024 }, { ...actual, year: undefined }).status, 'incomplete');
});
test('Crossref discovery retains source, time, candidates and abstract boundaries', async () => {
  const results = await searchPapers('example', 2, undefined, async (url) => ({
    finalUrl: url,
    body: JSON.stringify({
      message: {
        items: [
          { DOI: '10.1234/a', title: ['First'], abstract: '<p>Abstract only</p>' },
          { DOI: '10.1234/b', title: ['Second'] },
        ],
      },
    }),
  }));
  assert.equal(results.length, 2);
  const first = results[0];
  assert.ok(first);
  assert.match(first.source, /api.crossref.org/);
  assert.equal(first.abstract, 'Abstract only');
  assert.equal(first.evidenceLevel, 'abstract');
  assert.equal(first.verification, 'metadata_retrieved');
  assert.equal(results[1]?.evidenceLevel, 'metadata');
});
test('DOI verification negotiates CSL JSON and detects a deliberately wrong year', async () => {
  let accept: string | undefined;
  const result = await verifyCitation({ doi: actual.doi, year: 2025 }, undefined, async (url, _signal, _max, _deps, header) => {
    accept = header;
    return { finalUrl: url, body: JSON.stringify({ DOI: actual.doi, title: actual.title, issued: { 'date-parts': [[2024]] } }) };
  });
  assert.equal(result.status, 'differences_found');
  assert.equal(accept, 'application/vnd.citationstyles.csl+json');
});
test('Missing DOI, failed network and mismatched DOI remain unverified', async () => {
  assert.equal((await verifyCitation({ title: 'unknown' })).status, 'unverified');
  assert.equal(
    (
      await verifyCitation({ doi: actual.doi }, undefined, async () => {
        throw new Error('429 limited');
      })
    ).status,
    'unverified',
  );
  assert.equal(
    (await verifyCitation({ doi: actual.doi }, undefined, async (url) => ({ finalUrl: url, body: '{"DOI":"10.9999/other"}' }))).status,
    'unverified',
  );
});
test('DOI normalization and BibTeX escaping preserve literal user data', () => {
  assert.equal(normalizeDoi('https://doi.org/10.1234/TEST'), '10.1234/test');
  assert.throws(() => normalizeDoi('file:///private'));
  assert.match(bibtex({ title: 'A {B} & C', year: 2024 }), /A \\\{B\\\} \\& C/);
});
test('Crossref authors, literal names, Unicode and publication-year evidence remain exact', () => {
  const record = normalizeRecord(
    {
      DOI: 'https://doi.org/10.5555/ABC',
      title: ['量子—方法：研究 “再現”'],
      author: [{ given: 'Ana María', family: 'de la Cruz' }, { literal: 'World Health Organization' }],
      type: 'proceedings-article',
      'container-title': ['Proceedings & Systems'],
      'published-online': { 'date-parts': [[2021, 3]] },
      'published-print': { 'date-parts': [[2022]] },
    },
    'https://example.test/record',
  );
  assert.deepEqual(record.authors, ['Ana María de la Cruz', 'World Health Organization']);
  assert.equal(record.title, '量子—方法：研究 “再現”');
  assert.equal(record.year, 2021);
  assert.deepEqual(record.publicationYears, { 'published-online': 2021, 'published-print': 2022 });
  assert.equal(compareCitation({ year: 2022 }, record).fields[0]?.status, 'match');
  assert.equal(compareCitation({ year: 2023 }, record).fields[0]?.status, 'different');
  assert.equal(compareCitation({ authors: ['World Health Organization', 'Ana María de la Cruz'] }, record).fields[0]?.status, 'different');
});
test('Comma-bearing institutional names do not match reversed arbitrary names', () => {
  const institutional: Reference = { ...actual, authors: ['University, College'] };
  assert.equal(compareCitation({ authors: ['College University'] }, institutional).fields[0]?.status, 'different');
  assert.equal(compareCitation({ authors: ['University, College'] }, institutional).fields[0]?.status, 'match');
  const unicode: Reference = { ...actual, authors: ['García, María-José'] };
  assert.equal(compareCitation({ authors: ['García, María–José'] }, unicode).fields[0]?.status, 'match');
});
test('Book and conference BibTeX types and destinations are retained', () => {
  assert.match(bibtex({ doi: '10.1234/book', type: 'book', title: 'Book', journal: 'Press' }), /^@book\{/);
  const conference = bibtex({ type: 'paper-conference', title: 'Talk', journal: 'Proceedings' });
  assert.match(conference, /^@inproceedings\{/);
  assert.match(conference, /booktitle = \{Proceedings\}/);
  assert.doesNotMatch(conference, /journal =/);
});
test('Malformed metadata and service DOI reject as invalid response', async () => {
  assert.throws(() => normalizeRecord({ DOI: 'not-a-doi', title: ['x'] }, 'source'));
  assert.throws(() => normalizeRecord({ DOI: '10.1234/x', title: ['x'], author: { family: 'No array' } }, 'source'));
  assert.throws(() => normalizeRecord({ DOI: '10.1234/x', title: ['x'], issued: { 'date-parts': [['2024']] } }, 'source'));
  const malformed = await verifyCitation({ doi: actual.doi }, undefined, async (url) => ({
    finalUrl: url,
    body: JSON.stringify({ DOI: 'bad-doi', title: ['Malformed'] }),
  }));
  assert.equal(malformed.status, 'unverified');
  assert.ok('reasonCode' in malformed);
  assert.equal(malformed.reasonCode, 'invalid_response');
  await assert.rejects(searchPapers('query', 1, undefined, async (url) => ({ finalUrl: url, body: '{' })));
  await assert.rejects(searchPapers('query', 1, undefined, async (url) => ({ finalUrl: url, contentType: 'text/html', body: '{}' })));
  await assert.rejects(
    searchPapers('query', 1, undefined, async (url) => ({ finalUrl: url, body: '{"message":{"items":[{"DOI":"10.1234/x","title":42}]}}' })),
  );
});
test('Verification preserves the original user DOI and Chinese rate limits are retryable', async () => {
  const supplied = { doi: 'https://doi.org/10.1234/TEST', title: 'A study' };
  const result = await verifyCitation(supplied, undefined, async (url) => ({
    finalUrl: url,
    body: JSON.stringify({ DOI: '10.1234/test', title: ['A study'] }),
  }));
  assert.deepEqual(result.supplied, supplied);
  assert.equal(result.status, 'matched');
  const limited = await verifyCitation({ doi: actual.doi }, undefined, async () => {
    throw new Error('请求被限流');
  });
  assert.ok('reasonCode' in limited);
  assert.ok('retryable' in limited);
  assert.equal(limited.reasonCode, 'rate_limited');
  assert.equal(limited.retryable, true);
});
test('reference tools emit traceable evidence without copying raw citation inputs', async () => {
  const tools: ToolDef[] = [];
  registerReferenceTools(
    {
      register(value: { kind?: string; tool?: ToolDef }) {
        if (value.kind === 'tool' && value.tool) tools.push(value.tool);
      },
    } as never,
    async (url) =>
      url.includes('api.crossref.org')
        ? {
            finalUrl: url,
            body: JSON.stringify({ message: { items: [{ DOI: '10.1234/test', title: ['A study'] }] } }),
          }
        : {
            finalUrl: url,
            body: JSON.stringify({
              DOI: '10.1234/test',
              title: ['A study'],
              issued: { 'date-parts': [[2024]] },
            }),
          },
  );
  const verify = tools.find((tool) => tool.name === 'verify_reference')!;
  const result = (await verify.handler({ doi: 'https://doi.org/10.1234/TEST', title: 'Secret supplied title', year: 2099 }, {
    signal: new AbortController().signal,
  } as never)) as {
    ok: boolean;
    evidence: { kind: string; label: string; ref?: string; value: Record<string, unknown> }[];
  };
  assert.equal(result.ok, true);
  const proof = result.evidence[0];
  assert.equal(proof?.kind, 'content');
  assert.equal(proof?.ref, 'https://doi.org/10.1234/test');
  assert.match(proof?.label ?? '', /题录核验发现差异/);
  assert.deepEqual(proof?.value.differentFields, ['title', 'year']);
  assert.ok(!JSON.stringify(result.evidence).includes('Secret supplied title'));

  const missing = (await verify.handler({ title: 'Unknown' }, { signal: new AbortController().signal } as never)) as {
    evidence: { label: string; value: Record<string, unknown> }[];
  };
  assert.match(missing.evidence[0]?.label ?? '', /题录未核验/);
  assert.equal(missing.evidence[0]?.value.reasonCode, 'missing_doi');

  const search = tools.find((tool) => tool.name === 'search_papers')!;
  const found = (await search.handler({ query: 'example' }, { signal: new AbortController().signal } as never)) as {
    evidence: { label: string; value: Record<string, unknown> }[];
  };
  assert.match(found.evidence[0]?.label ?? '', /Crossref 检索候选 1 条/);
});

test('both reference tools are scoped read-only and excluded from the recovery journal', () => {
  const tools: ToolDef[] = [];
  registerReferenceTools(
    {
      register(value: { kind?: string; tool?: ToolDef }) {
        if (value.kind === 'tool' && value.tool) tools.push(value.tool);
      },
    } as never,
    async (url) => ({ finalUrl: url, body: '{"message":{"items":[]}}' }),
  );
  const names = ['search_papers', 'verify_reference'];
  assert.deepEqual(
    tools.map((tool) => tool.name),
    names,
  );
  for (const tool of tools) {
    assert.equal(tool.sideEffect, 'read');
    assert.equal(tool.idempotent, true);
    assert.deepEqual(tool.retry, { maxAttempts: 2 });
    assert.equal(shouldJournalToolEffect(tool), false);
    assert.equal(READ_ONLY_TOOL_NAMES.has(tool.name), true);
  }
  assert.deepEqual(
    toolsForRoleScope(
      names.map((name) => ({ name })),
      'readonly',
    ).map((tool) => tool.name),
    names,
  );
});

test('empty CSL dates preserve known metadata and leave requested year unavailable', async () => {
  for (const parts of [[], [[]], [[null]]]) {
    const result = await verifyCitation({ doi: actual.doi, year: 2024 }, undefined, async (url) => ({
      finalUrl: url,
      body: JSON.stringify({ DOI: actual.doi, title: 'A study', issued: { 'date-parts': parts } }),
    }));
    assert.equal(result.status, 'incomplete');
  }
});
test('HTTP client errors and invalid searches do not become temporary service failures', async () => {
  for (const status of [400, 401, 403]) {
    const result = await verifyCitation({ doi: actual.doi }, undefined, async () => {
      throw Object.assign(new Error('HTTP ' + status), { status });
    });
    assert.ok('reasonCode' in result && 'retryable' in result);
    assert.equal(result.reasonCode, 'request_rejected');
    assert.equal(result.retryable, false);
  }
  await assert.rejects(searchPapers('   '), { code: 'invalid_input' });
});
test('DOI URL delimiters remain encoded path data and BibTeX keeps identifier punctuation', async () => {
  const doi = '10.1234/item_1#part?x=2';
  await verifyCitation({ doi }, undefined, async (url) => {
    assert.equal(new URL(url).hash, '');
    assert.equal(new URL(url).search, '');
    assert.ok(url.includes('%23part%3Fx%3D2'));
    return { finalUrl: url, body: JSON.stringify({ DOI: doi, title: 'Example' }) };
  });
  assert.ok(bibtex({ doi, type: 'book', journal: 'Unused container' }).includes('doi = {' + doi + '}'));
  assert.doesNotMatch(bibtex({ type: 'book', journal: 'Unused container' }), /journal =/);
});

test('verification receipts carry bounded retry delays from numeric and dated rate limits', async () => {
  for (const [header, expected] of [
    ['0.02', 20],
    ['17', 17000],
    ['999999', 300000],
    ['invalid-date', 1200],
  ] as const) {
    const receipt = await verifyCitation({ doi: actual.doi }, undefined, async () => {
      throw Object.assign(new Error('HTTP 429'), { status: 429, retryAfter: header });
    });
    assert.ok('retryDelayMs' in receipt);
    assert.equal(receipt.retryDelayMs, expected, header);
  }
  const receipt = await verifyCitation({ doi: actual.doi }, undefined, async () => {
    throw Object.assign(new Error('HTTP 503'), { status: 503, retryAfter: new Date(Date.now() + 60000).toUTCString() });
  });
  assert.ok('retryDelayMs' in receipt);
  assert.ok(receipt.retryDelayMs > 58000 && receipt.retryDelayMs <= 60000);
});

test('DOI-only receipts cover exactly the supplied fields and preserve incorrect inputs for full verification', async () => {
  const fetcher = async (url: string) => ({
    finalUrl: url,
    body: JSON.stringify({ DOI: actual.doi, title: actual.title, issued: { 'date-parts': [[2024]] } }),
  });
  const doiOnly = await verifyCitation({ doi: actual.doi }, undefined, fetcher);
  assert.ok('fields' in doiOnly);
  assert.deepEqual(
    doiOnly.fields.map((field) => field.field),
    ['doi'],
  );
  const supplied = { doi: actual.doi, title: actual.title, year: 2099 };
  const complete = await verifyCitation(supplied, undefined, fetcher);
  assert.ok('fields' in complete);
  assert.deepEqual(complete.supplied, supplied);
  assert.equal(complete.status, 'differences_found');
  assert.deepEqual(
    complete.fields.map((field) => [field.field, field.status]),
    [
      ['doi', 'match'],
      ['title', 'match'],
      ['year', 'different'],
    ],
  );
});
