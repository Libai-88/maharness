/**
 * server/tests/skills-market.spec.ts —— 在线技能市场（ModelScope）查询与安装
 *
 * 覆盖：搜索映射/错误映射、下载解压校验（越界路径、绝对路径、符号链接、缺 SKILL.md、
 * 名称非法、大小写重名）、正常落盘与路由状态码。网络用本地 mock 服务与注入 fetch 代替。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import express from 'express';
import JSZip from 'jszip';
import { installMarketSkill, searchMarketSkills, SkillMarketError } from '../skills-market';
import { registerSkillInstallRoutes } from '../routes/skills-manage';
import { registerSkillMarketRoutes } from '../routes/skills-market';
import type { RouteDeps } from '../routes/shared';

const root = mkdtempSync(join(tmpdir(), 'mh-skill-market-'));
const dataDir = join(root, 'data');
const skillsDir = join(dataDir, 'skills');

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function guide(name: string, description = 'demo skill'): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;
}

async function buildZip(entries: Record<string, string>, opts: { unix?: Record<string, number> } = {}): Promise<Buffer> {
  const zip = new JSZip();
  for (const [path, content] of Object.entries(entries)) {
    const unix = opts.unix?.[path];
    zip.file(path, content, unix ? { unixPermissions: unix } : undefined);
  }
  const platform = opts.unix ? 'UNIX' : 'DOS';
  return (await zip.generateAsync({ type: 'nodebuffer', platform })) as Buffer;
}

function mockFetch(handler: (url: string, init?: RequestInit) => Promise<Response> | Response): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => handler(String(input), init)) as typeof fetch;
}

describe('在线技能市场（纯函数）', () => {
  test('搜索映射：优先中文描述、过滤非法 id、下载量兜底', async () => {
    const fetchImpl = mockFetch((url) => {
      assert.match(url, /\/openapi\/v1\/skills\?/);
      assert.match(url, /search=pdf/);
      assert.match(url, /page_number=2/);
      return jsonResponse({
        success: true,
        data: {
          total: 42,
          skills: [
            {
              id: '@alice/pdf-tool',
              display_name: 'PDF 工具',
              description: 'english desc',
              downloads: 123,
              locales: { zh: { description: '处理 PDF 的中文说明' } },
            },
            { id: 'bad id/../../evil', display_name: 'evil' },
            { id: 'bob/no-name', description: '没有中文描述' },
          ],
        },
      });
    });
    const result = await searchMarketSkills('pdf', 2, 10, fetchImpl);
    assert.equal(result.total, 42);
    assert.equal(result.page, 2);
    assert.equal(result.pageSize, 10);
    assert.equal(result.items.length, 2);
    assert.deepEqual(result.items[0], { id: '@alice/pdf-tool', name: 'PDF 工具', description: '处理 PDF 的中文说明', downloads: 123 });
    assert.equal(result.items[1]?.name, 'no-name');
    assert.equal(result.items[1]?.description, '没有中文描述');
  });

  test('搜索错误映射：网络失败/非 200/非 JSON/格式异常均为 502 市场错误', async () => {
    const cases: [string, typeof fetch][] = [
      ['network', mockFetch(() => Promise.reject(new Error('boom')))],
      ['http', mockFetch(() => new Response('nope', { status: 500 }))],
      ['json', mockFetch(() => new Response('not-json', { status: 200 }))],
      ['shape', mockFetch(() => jsonResponse({ success: false }))],
    ];
    for (const [label, fetchImpl] of cases) {
      await assert.rejects(
        () => searchMarketSkills('x', 1, 5, fetchImpl),
        (error: unknown) => error instanceof SkillMarketError && error.status === 502,
        label,
      );
    }
  });

  test('安装成功：剥离单层根目录并写入 data/skills/<name>', async () => {
    const zip = await buildZip({
      'demo-skill-master/SKILL.md': guide('demo-skill'),
      'demo-skill-master/scripts/run.ts': 'console.log(1)\n',
    });
    const fetchImpl = mockFetch((url) => {
      assert.match(url, /\/skills\/@demo\/demo-skill\/archive\/zip\/master$/);
      return new Response(zip, { status: 200 });
    });
    const result = await installMarketSkill('@demo/demo-skill', skillsDir, dataDir, fetchImpl);
    assert.equal(result.name, 'demo-skill');
    assert.equal(result.files, 2);
    assert.equal(result.source, 'modelscope:@demo/demo-skill');
    assert.equal(readFileSync(join(skillsDir, 'demo-skill', 'scripts', 'run.ts'), 'utf8'), 'console.log(1)\n');
  });

  test('技能包安全边界：越界路径/绝对路径/符号链接/缺 SKILL.md/名称非法均拒绝且不落盘', async () => {
    const before = existsSync(skillsDir) ? readFileSync(join(skillsDir, 'demo-skill', 'SKILL.md'), 'utf8') : '';
    const cases: [string, Promise<Buffer>][] = [
      ['traversal', buildZip({ '../evil.txt': 'x', 'SKILL.md': guide('evil-one') })],
      ['absolute', buildZip({ '/evil.txt': 'x', 'SKILL.md': guide('abs-one') })],
      ['symlink', buildZip({ 'SKILL.md': guide('link-one'), 'root/link': '/etc/passwd' }, { unix: { 'root/link': 0o120777 } })],
      ['missing-guide', buildZip({ 'root/readme.md': 'no skill here' })],
      ['bad-name', buildZip({ 'SKILL.md': guide('bad/name') })],
    ];
    for (const [label, zipPromise] of cases) {
      const zip = await zipPromise;
      const fetchImpl = mockFetch(() => new Response(zip, { status: 200 }));
      await assert.rejects(() => installMarketSkill('@demo/case-skill', skillsDir, dataDir, fetchImpl), SkillMarketError, label);
    }
    assert.equal(existsSync(join(skillsDir, 'evil-one')), false);
    assert.equal(existsSync(join(skillsDir, 'abs-one')), false);
    assert.equal(existsSync(join(skillsDir, 'link-one')), false);
    assert.equal(readFileSync(join(skillsDir, 'demo-skill', 'SKILL.md'), 'utf8'), before, '既有技能不受失败安装影响');
  });

  test('中文技能名可以安装（国内市场常见）', async () => {
    const zip = await buildZip({ 'cn-skill-master/SKILL.md': guide('代码审查工具') });
    const fetchImpl = mockFetch(() => new Response(zip, { status: 200 }));
    const result = await installMarketSkill('@demo/cn-skill', skillsDir, dataDir, fetchImpl);
    assert.equal(result.name, '代码审查工具');
    assert.equal(existsSync(join(skillsDir, '代码审查工具', 'SKILL.md')), true);
  });

  test('重名（含大小写差异）与非法 ID 拒绝', async () => {
    await assert.rejects(
      () =>
        installMarketSkill(
          '../etc/passwd',
          skillsDir,
          dataDir,
          mockFetch(() => new Response('x')),
        ),
      (error: unknown) => error instanceof SkillMarketError && /ID 格式无效/.test(error.message),
    );
    const zip = await buildZip({ 'SKILL.md': guide('DEMO-SKILL') });
    const fetchImpl = mockFetch(() => new Response(zip, { status: 200 }));
    await assert.rejects(
      () => installMarketSkill('@demo/case', skillsDir, dataDir, fetchImpl),
      (error: unknown) => error instanceof SkillMarketError && /已安装/.test(error.message),
    );
  });

  test('下载失败映射：404 保留 404，其它为 502', async () => {
    await assert.rejects(
      () =>
        installMarketSkill(
          '@demo/missing',
          skillsDir,
          dataDir,
          mockFetch(() => new Response('', { status: 404 })),
        ),
      (error: unknown) => error instanceof SkillMarketError && error.status === 404,
    );
    await assert.rejects(
      () =>
        installMarketSkill(
          '@demo/broken',
          skillsDir,
          dataDir,
          mockFetch(() => new Response('', { status: 500 })),
        ),
      (error: unknown) => error instanceof SkillMarketError && error.status === 502,
    );
  });
});

describe('在线技能市场（路由）', () => {
  let server: Server;
  let market: Server;
  let base = '';
  let marketBase = '';
  let invalidated = 0;
  let lastQuery = '';
  let zipBody: Buffer;

  before(async () => {
    mkdirSync(dataDir, { recursive: true });
    zipBody = await buildZip({ 'route-skill-master/SKILL.md': guide('route-skill') });
    market = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/openapi/v1/skills') {
        lastQuery = url.search;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            success: true,
            data: { total: 1, skills: [{ id: '@route/route-skill', display_name: '路由技能', description: 'desc', downloads: 1 }] },
          }),
        );
        return;
      }
      if (url.pathname === '/skills/@route/route-skill/archive/zip/master') {
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        res.end(zipBody);
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => market.listen(0, '127.0.0.1', resolve));
    marketBase = `http://127.0.0.1:${(market.address() as { port: number }).port}`;
    process.env.MAHARNESS_SKILL_MARKET_URL = marketBase;

    const app = express();
    app.use(express.json());
    const marketDeps = { kernel: { rootDir: root, paths: { data: dataDir }, plugins: { reload: async () => {} } } } as unknown as RouteDeps;
    const ctx = { getSkillsService: () => ({ invalidateCache: () => (invalidated += 1) }) };
    registerSkillMarketRoutes(app, marketDeps, ctx);
    registerSkillInstallRoutes(app, marketDeps, ctx);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  after(async () => {
    delete process.env.MAHARNESS_SKILL_MARKET_URL;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => market.close(() => resolve()));
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  test('GET /api/skills/market/search 透传查询并返回条目', async () => {
    const res = await fetch(`${base}/api/skills/market/search?q=${encodeURIComponent('路由 技能')}&page=1&pageSize=5`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; total: number; items: { id: string; name: string }[] };
    assert.equal(body.ok, true);
    assert.equal(body.total, 1);
    assert.equal(body.items[0]?.id, '@route/route-skill');
    assert.equal(body.items[0]?.name, '路由技能');
    assert.match(lastQuery, /page_size=5/);
    assert.match(lastQuery, /page_number=1/);
  });

  test('GET /api/skills/market/search 参数越界被收敛', async () => {
    const res = await fetch(`${base}/api/skills/market/search?page=-3&pageSize=9999`);
    assert.equal(res.status, 200);
    assert.match(lastQuery, /page_number=1/);
    assert.match(lastQuery, /page_size=50/);
  });

  test('POST /api/skills/market/install 安装成功、失效缓存并回报名称', async () => {
    const res = await fetch(`${base}/api/skills/market/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: '@route/route-skill' }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; name: string; files: number };
    assert.equal(body.ok, true);
    assert.equal(body.name, 'route-skill');
    assert.equal(body.files, 1);
    assert.equal(existsSync(join(skillsDir, 'route-skill', 'SKILL.md')), true);
    assert.equal(invalidated, 1);
  });

  test('中文名技能可卸载（名称清洗不吞掉中文）', async () => {
    mkdirSync(join(skillsDir, '中文技能'), { recursive: true });
    writeFileSync(join(skillsDir, '中文技能', 'SKILL.md'), guide('中文技能'));
    const res = await fetch(`${base}/api/skills/${encodeURIComponent('中文技能')}/uninstall`, { method: 'POST' });
    assert.equal(res.status, 200);
    assert.equal(existsSync(join(skillsDir, '中文技能')), false);
  });

  test('POST /api/skills/market/install 缺 id 返回 400', async () => {
    const res = await fetch(`${base}/api/skills/market/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { error?: string };
    assert.match(String(body.error), /ID 格式无效/);
  });
});
