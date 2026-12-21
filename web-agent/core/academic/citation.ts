export interface Citation {
  doi?: string;
  title?: string;
  authors?: string[];
  year?: number;
  journal?: string;
  type?: string;
  volume?: string;
  issue?: string;
  pages?: string;
  publisher?: string;
  url?: string;
}
export interface Reference extends Citation {
  source: string;
  retrievedAt: string;
  verification: 'metadata_retrieved' | 'not_checked';
  abstract?: string;
  evidenceLevel?: 'metadata' | 'abstract';
  publicationYears?: Record<string, number>;
}
const citationFields = ['doi', 'title', 'authors', 'year', 'journal'] as const;
const invalidRecord = () => Object.assign(new Error('题录服务返回的数据结构无效'), { code: 'invalid_response' });
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function text(value: unknown, multiple = false): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (Array.isArray(value)) {
    if (!multiple || !value.every((item) => typeof item === 'string')) throw invalidRecord();
    return value.find((item) => item.trim())?.trim();
  }
  if (typeof value !== 'string') throw invalidRecord();
  return value.trim() || undefined;
}
function authorName(value: unknown): string {
  if (!object(value)) throw invalidRecord();
  return text(value.name) ?? text(value.literal) ?? [text(value.given), text(value.family)].filter(Boolean).join(' ');
}
function publicationYears(raw: Record<string, unknown>): Record<string, number> {
  const years: Record<string, number> = {};
  for (const field of ['issued', 'published', 'published-online', 'published-print']) {
    const date = raw[field];
    if (date === undefined || date === null) continue;
    if (!object(date)) throw invalidRecord();
    const parts = date['date-parts'];
    if (parts === undefined || parts === null) continue;
    if (!Array.isArray(parts)) throw invalidRecord();
    if (!parts.length) continue;
    if (!Array.isArray(parts[0])) throw invalidRecord();
    const year = parts[0][0];
    if (year === undefined || year === null) continue;
    if (!Number.isInteger(year) || year < 1 || year > 9999) throw invalidRecord();
    years[field] = year;
  }
  return years;
}
export function normalizeRecord(raw: unknown, source: string): Reference {
  if (!object(raw)) throw invalidRecord();
  const years = publicationYears(raw);
  if (raw.author !== undefined && raw.author !== null && !Array.isArray(raw.author)) throw invalidRecord();
  const abstract = text(raw.abstract)?.replace(/<[^>]*>/g, '');
  let doi: string | undefined;
  try {
    const value = text(raw.DOI);
    doi = value ? normalizeDoi(value) : undefined;
  } catch {
    throw invalidRecord();
  }
  return {
    doi,
    title: text(raw.title, true),
    journal: text(raw['container-title'], true),
    authors: ((raw.author ?? []) as unknown[]).map(authorName),
    year: years.issued ?? years.published ?? years['published-online'] ?? years['published-print'],
    publicationYears: years,
    type: text(raw.type),
    volume: text(raw.volume),
    issue: text(raw.issue),
    pages: text(raw.page),
    publisher: text(raw.publisher),
    url: text(raw.URL),
    abstract,
    evidenceLevel: abstract ? 'abstract' : 'metadata',
    source,
    retrievedAt: new Date().toISOString(),
    verification: 'metadata_retrieved',
  };
}
export function normalizeDoi(input: string): string {
  const doi = input
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .toLowerCase();
  // biome-ignore lint/suspicious/noControlCharactersInRegex: DOI 拒绝控制字符与空白
  if (!/^10\.\d{4,9}\/\S+$/.test(doi) || doi.length > 1000 || /[<>"\x00-\x20]/.test(doi)) throw new Error('DOI 格式无效');
  return doi;
}
export function citationInputError(input: unknown): string | undefined {
  if (!object(input)) return '题录必须是对象';
  for (const field of ['doi', 'title', 'journal']) {
    const value = input[field];
    if (value !== undefined && (typeof value !== 'string' || !value.trim() || value.length > 2000)) return `${field} 应为 1–2000 字符`;
  }
  if (input.year !== undefined && (!Number.isInteger(input.year) || Number(input.year) < 1 || Number(input.year) > 9999))
    return '年份应为 1–9999 的整数';
  return authorInputError(input.authors);
}
function authorInputError(authors: unknown): string | undefined {
  if (authors === undefined) return undefined;
  if (!Array.isArray(authors) || authors.length === 0 || authors.length > 200) return '作者应为 1–200 项的有序列表';
  if (authors.some((name) => typeof name !== 'string' || !name.trim() || name.length > 500)) return '每位作者应为 1–500 字符';
  return undefined;
}
const comparable = (value: string) =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/gu, ' ')
    .trim();
function fieldMatches(field: (typeof citationFields)[number], expected: unknown, actual: Reference): boolean {
  if (field === 'doi') return normalizeDoi(String(expected)) === actual.doi;
  if (field === 'year') return [actual.year, ...Object.values(actual.publicationYears ?? {})].includes(Number(expected));
  if (field === 'authors') {
    const supplied = expected as string[];
    const registered = actual.authors ?? [];
    return (
      supplied.length === registered.length && supplied.every((name, index) => comparable(name) === comparable(registered[index] ?? ''))
    );
  }
  return comparable(String(expected)) === comparable(String(actual[field]));
}
export function compareCitation(input: Citation, actual: Reference) {
  const fields = citationFields
    .filter((field) => input[field] !== undefined)
    .map((field) => {
      const registered = actual[field];
      const missing =
        registered === undefined ||
        registered === '' ||
        (Array.isArray(registered) && registered.some((name) => !name.trim())) ||
        (Array.isArray(registered) && registered.length === 0);
      return {
        field,
        supplied: input[field],
        registered,
        status: missing ? 'unavailable' : fieldMatches(field, input[field], actual) ? 'match' : 'different',
        ...(field === 'year' ? { publicationYears: actual.publicationYears } : {}),
      };
    });
  const incomplete = !fields.length || !actual.title?.trim() || fields.some((field) => field.status === 'unavailable');
  return {
    status: fields.some((field) => field.status === 'different') ? 'differences_found' : incomplete ? 'incomplete' : 'matched',
    fields,
  };
}
const bibtexTypes: Record<string, string> = {
  'article-journal': 'article',
  'journal-article': 'article',
  article: 'article',
  book: 'book',
  monograph: 'book',
  'edited-book': 'book',
  'book-chapter': 'incollection',
  chapter: 'incollection',
  'paper-conference': 'inproceedings',
  'proceedings-article': 'inproceedings',
  proceedings: 'proceedings',
  dissertation: 'phdthesis',
  thesis: 'phdthesis',
  report: 'techreport',
  'posted-content': 'misc',
  dataset: 'misc',
};
export function bibtex(reference: Citation, index = 1): string {
  const escaped = (value: unknown) =>
    String(value ?? '')
      .replace(/[\\{}%&#_$]/g, (char) => `\\${char}`)
      .replace(/[\r\n]+/g, ' ');
  const key = reference.doi ? `ref_${reference.doi.replace(/[^a-zA-Z0-9_-]/g, '_')}` : `ref${index}`;
  const type = bibtexTypes[reference.type ?? ''] ?? 'misc';
  const container = type === 'incollection' || type === 'inproceedings' ? 'booktitle' : 'journal';
  const fields = [
    ['title', reference.title],
    ['author', reference.authors?.join(' and ')],
    ['year', reference.year],
    [container, ['article', 'incollection', 'inproceedings', 'proceedings'].includes(type) ? reference.journal : undefined],
    ['volume', reference.volume],
    ['number', reference.issue],
    ['pages', reference.pages],
    ['publisher', reference.publisher],
    ['url', reference.url],
    ['doi', reference.doi],
  ];
  return `@${type}{${key},\n${fields
    .filter(([, value]) => value !== undefined && value !== '')
    .map(
      ([name, value]) =>
        `  ${name} = {${
          name === 'doi' || name === 'url'
            ? String(value)
                .replace(/[\\{}]/g, (char) => `\\${char}`)
                .replace(/[\r\n]+/g, ' ')
            : escaped(value)
        }}`,
    )
    .join(',\n')}\n}`;
}
