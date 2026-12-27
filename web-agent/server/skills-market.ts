/**
 * server/skills-market.ts —— 在线技能市场（ModelScope 技能中心）查询与安装
 *
 * 目录查询走开放接口（免登录、`MAHARNESS_SKILL_MARKET_URL` 可换站点）；安装下载 zip 后
 * 按与「本机导入」同一口径落盘：校验名称、禁止重名（含大小写冲突）、先 staging 再 rename。
 * 技能包来自外部：zip 条目逐项校验路径（含 JSZip 清洗前的原始名）、符号链接与解压体积，
 * 只接受普通文件；任何不合法条目整包拒绝，不落半成品。
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import JSZip from 'jszip';
import { fmString, parseFrontMatter } from '../kernel/frontmatter';

export interface MarketSkillItem {
  id: string;
  name: string;
  description: string;
  downloads: number;
}

export interface MarketSearchResult {
  total: number;
  page: number;
  pageSize: number;
  items: MarketSkillItem[];
}

export interface MarketInstallResult {
  name: string;
  files: number;
  bytes: number;
  source: string;
}

export class SkillMarketError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const DEFAULT_ENDPOINT = 'https://www.modelscope.cn';
const MARKET_ID_RE = /^@?[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const SAFE_NAME_RE = /^[\w\u4e00-\u9fa5-]+$/;
const MAX_ZIP_BYTES = 25 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 50 * 1024 * 1024;
const MAX_FILES = 2_000;
const SEARCH_TIMEOUT_MS = 8_000;
const DOWNLOAD_TIMEOUT_MS = 30_000;

export function marketEndpoint(): string {
  return (process.env.MAHARNESS_SKILL_MARKET_URL?.trim() || DEFAULT_ENDPOINT).replace(/\/+$/, '');
}

function toItem(raw: Record<string, unknown>): MarketSkillItem | null {
  const id = typeof raw?.id === 'string' ? raw.id : '';
  if (!MARKET_ID_RE.test(id)) return null;
  const localized = (raw.locales as { zh?: { description?: unknown } } | undefined)?.zh?.description;
  const description =
    typeof localized === 'string' && localized.trim() ? localized : typeof raw.description === 'string' ? raw.description : '';
  const displayName = typeof raw.display_name === 'string' ? raw.display_name.trim() : '';
  const downloads = typeof raw.downloads === 'number' && Number.isFinite(raw.downloads) ? raw.downloads : 0;
  return { id, name: displayName || id.split('/').pop() || id, description: description.trim().slice(0, 240), downloads };
}

export async function searchMarketSkills(
  query: string,
  page = 1,
  pageSize = 20,
  fetchImpl: typeof fetch = fetch,
): Promise<MarketSearchResult> {
  const url = new URL(`${marketEndpoint()}/openapi/v1/skills`);
  url.searchParams.set('page_number', String(page));
  url.searchParams.set('page_size', String(pageSize));
  const keyword = query.trim();
  if (keyword) url.searchParams.set('search', keyword);
  let res: Response;
  try {
    res = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS) });
  } catch (error) {
    throw new SkillMarketError(`技能市场无法访问：${error instanceof Error ? error.message : String(error)}`, 502);
  }
  if (!res.ok) throw new SkillMarketError(`技能市场请求失败（HTTP ${res.status}）`, 502);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new SkillMarketError('技能市场返回的不是合法 JSON', 502);
  }
  const payload = body as { success?: unknown; data?: { total?: unknown; skills?: unknown } } | null;
  if (payload?.success !== true || !Array.isArray(payload.data?.skills)) {
    throw new SkillMarketError('技能市场返回格式异常', 502);
  }
  const items = (payload.data.skills as Record<string, unknown>[]).map(toItem).filter((item): item is MarketSkillItem => item !== null);
  const total = typeof payload.data.total === 'number' && Number.isFinite(payload.data.total) ? payload.data.total : items.length;
  return { total, page, pageSize, items };
}

async function readLimited(res: Response, maxBytes: number, label: string): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new SkillMarketError(`${label}超过大小上限（${maxBytes} 字节）`, 413);
  }
  if (!res.body) return Buffer.from(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new SkillMarketError(`${label}超过大小上限（${maxBytes} 字节）`, 413);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

function isSymlinkMode(mode: unknown): boolean {
  return typeof mode === 'number' && (mode & 0o170000) === 0o120000;
}

/** 包内路径必须相对、无空段、无 `..`；同时检查 JSZip 清洗前的原始名，防止被静默改名后漏判。 */
function zipPathOf(entry: JSZip.JSZipObject): string {
  if (isSymlinkMode(entry.unixPermissions)) throw new SkillMarketError(`技能包不能包含符号链接: ${entry.name}`);
  for (const candidate of [entry.unsafeOriginalName, entry.name]) {
    if (candidate === undefined) continue;
    const raw = candidate.replace(/\\/g, '/');
    const segments = raw.split('/');
    if (
      !raw ||
      raw.startsWith('/') ||
      raw.includes('\0') ||
      /^[a-zA-Z]:/.test(raw) ||
      segments.some((s) => !s || s === '.' || s === '..')
    ) {
      throw new SkillMarketError(`技能包内路径不合法: ${candidate}`);
    }
  }
  return entry.name.replace(/\\/g, '/');
}

/** Markdown 技能包通常整包套一层版本目录（如 `<name>-master/`），全部同根时剥掉。 */
function stripCommonRoot(paths: string[]): string[] {
  const first = paths[0];
  if (!first.includes('/')) return paths;
  const prefix = `${first.split('/')[0]}/`;
  return paths.every((path) => path.startsWith(prefix)) ? paths.map((path) => path.slice(prefix.length)) : paths;
}

function unpackedSizeOf(entry: JSZip.JSZipObject): number | undefined {
  const size = (entry as unknown as { _data?: { uncompressedSize?: unknown } })._data?.uncompressedSize;
  return typeof size === 'number' && Number.isFinite(size) ? size : undefined;
}

async function extractZipFiles(zip: JSZip): Promise<Map<string, Buffer>> {
  const entries = Object.values(zip.files).filter((entry) => !entry.dir);
  if (!entries.length) throw new SkillMarketError('技能包为空');
  if (entries.length > MAX_FILES) throw new SkillMarketError(`技能包文件数超过上限（${MAX_FILES} 个）`);
  const paths = stripCommonRoot(entries.map((entry) => zipPathOf(entry)));
  const contents = new Map<string, Buffer>();
  let total = 0;
  for (let i = 0; i < entries.length; i++) {
    const declared = unpackedSizeOf(entries[i]);
    if (declared !== undefined && declared > MAX_UNPACKED_BYTES - total) {
      throw new SkillMarketError(`技能包解压后超过大小上限（${MAX_UNPACKED_BYTES} 字节）`, 413);
    }
    const content = await entries[i].async('nodebuffer');
    total += content.length;
    if (total > MAX_UNPACKED_BYTES) {
      throw new SkillMarketError(`技能包解压后超过大小上限（${MAX_UNPACKED_BYTES} 字节）`, 413);
    }
    contents.set(paths[i], content);
  }
  if (!contents.has('SKILL.md')) throw new SkillMarketError('技能包根目录缺少 SKILL.md');
  return contents;
}

function skillNameOf(contents: Map<string, Buffer>, skillId: string): string {
  const guide = contents.get('SKILL.md');
  const declared = guide ? fmString(parseFrontMatter(guide.toString('utf8')).data, 'name') : '';
  const name = declared || skillId.split('/').pop() || '';
  if (!SAFE_NAME_RE.test(name)) throw new SkillMarketError(`技能名称不合法（仅支持中文、字母、数字、连字符和下划线）: ${name || '(空)'}`);
  return name;
}

function assertNotInstalled(userSkillsDir: string, name: string): void {
  const exists =
    existsSync(join(userSkillsDir, name)) ||
    (existsSync(userSkillsDir) && readdirSync(userSkillsDir).some((entry) => entry.toLowerCase() === name.toLowerCase()));
  if (exists) throw new SkillMarketError(`技能已安装: ${name}`);
}

function writeSkillTree(
  contents: Map<string, Buffer>,
  name: string,
  userSkillsDir: string,
  dataDir: string,
  reviewStaging?: (stagingSkillDir: string) => void,
): { files: number; bytes: number } {
  mkdirSync(userSkillsDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  const staging = mkdtempSync(join(dataDir, 'skill-market-'));
  try {
    const root = join(staging, name);
    let bytes = 0;
    for (const [rel, content] of contents) {
      const target = join(root, ...rel.split('/'));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
      bytes += content.length;
    }
    reviewStaging?.(root);
    renameSync(root, join(userSkillsDir, name));
    return { files: contents.size, bytes };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export interface MarketSkillArchive {
  id: string;
  name: string;
  contents: Map<string, Buffer>;
}

/** 下载并安全解压 ModelScope 技能包（不写 skills 目录），供安装与安装前预检共用。 */
export async function downloadMarketSkillArchive(rawId: string, fetchImpl: typeof fetch = fetch): Promise<MarketSkillArchive> {
  const id = String(rawId ?? '').trim();
  if (!MARKET_ID_RE.test(id)) throw new SkillMarketError('技能 ID 格式无效（形如 @作者/技能名）');
  let res: Response;
  try {
    res = await fetchImpl(`${marketEndpoint()}/skills/${id}/archive/zip/master`, {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
  } catch (error) {
    throw new SkillMarketError(`技能下载失败：${error instanceof Error ? error.message : String(error)}`, 502);
  }
  if (res.status === 404) throw new SkillMarketError('市场中不存在该技能', 404);
  if (!res.ok) throw new SkillMarketError(`技能下载失败（HTTP ${res.status}）`, 502);
  const buffer = await readLimited(res, MAX_ZIP_BYTES, '技能包');
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new SkillMarketError('技能包不是有效的 zip 文件');
  }
  const contents = await extractZipFiles(zip);
  return { id, name: skillNameOf(contents, id), contents };
}

export async function installMarketSkill(
  rawId: string,
  userSkillsDir: string,
  dataDir: string,
  fetchImpl: typeof fetch = fetch,
  opts?: { reviewStaging?: (stagingSkillDir: string) => void },
): Promise<MarketInstallResult> {
  const archive = await downloadMarketSkillArchive(rawId, fetchImpl);
  assertNotInstalled(userSkillsDir, archive.name);
  return {
    name: archive.name,
    ...writeSkillTree(archive.contents, archive.name, userSkillsDir, dataDir, opts?.reviewStaging),
    source: `modelscope:${archive.id}`,
  };
}
