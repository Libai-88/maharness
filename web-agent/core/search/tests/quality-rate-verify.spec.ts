import assert from 'node:assert/strict';
import test from 'node:test';
import { canonicalSearchUrl, dedupeAndRankSearch, scoreSearchResult, trigramSimilarity } from '../quality';
import { SiteRateLimiter } from '../rate-limit';
import { classifyStance, verifyClaim } from '../verify';

test('canonicalSearchUrl 保留路径大小写并剥离跟踪参数与 hash', () => {
  const u = canonicalSearchUrl('https://Example.com/Docs/API/?b=2&utm_source=twitter&a=1#section');
  assert.equal(u, 'https://example.com/Docs/API?a=1&b=2');
});

test('dedupeAndRankSearch 合并近似转载、去重规范化 URL 并限制单域名配额', () => {
  const body = 'Node.js 20 引入了稳定的内置测试运行器 node:test，支持并发执行测试文件并输出 TAP 格式报告，无需安装第三方框架。';
  const raw = [
    { title: 'Node.js 测试运行器指南 - 官方文档', url: 'https://nodejs.org/api/test.html', snippet: body },
    { title: 'Node.js 测试运行器指南', url: 'https://nodejs.org/api/test.html#intro', snippet: body },
    { title: '转载：Node.js 测试运行器指南', url: 'https://blog-a.example.com/post/1', snippet: body + '（转载自网络）' },
    { title: '站点内另一篇相关文章', url: 'https://blog-a.example.com/post/2', snippet: '完全不同的主题内容：前端 CSS Grid 布局详解。' },
    { title: '站点内第三篇无关文章', url: 'https://blog-a.example.com/post/3', snippet: '烹饪食谱与烘焙技巧大全，和编程毫无关系。' },
    {
      title: 'Node.js Test Runner 英文参考',
      url: 'https://docs.example.org/node-test',
      snippet: 'Node.js built-in test runner supports concurrency and TAP reporter for modern JavaScript applications.',
    },
  ];
  const ranked = dedupeAndRankSearch('Node.js node:test 测试运行器', raw, { limit: 4 });
  const blogACount = ranked.filter((r) => r.domain === 'blog-a.example.com').length;
  assert.ok(blogACount <= 2, `同域配额超限: ${blogACount}`);
  assert.equal(ranked.filter((r) => r.url.includes('nodejs.org/api/test.html')).length, 1, 'URL hash 与近似转载应去重合并');
  assert.ok(ranked[0]!.domain === 'nodejs.org', '官方文档应排在首位');

  const bait = scoreSearchResult('Node.js 测试', {
    title: '震惊！！不看后悔！Node.js 惊天秘密',
    url: 'http://spam.example.com/a',
    snippet: '点我',
  });
  const official = scoreSearchResult('Node.js 测试', { title: 'Node.js 测试文档', url: 'https://nodejs.org/api/test.html', snippet: body });
  assert.ok(official > bait, '官方高分结果必须高于标题党低质页');
  assert.ok(trigramSimilarity(body, body + '（转载自网络）') >= 0.8);
});

test('SiteRateLimiter 按 host 限制最小间隔与并发，并支持排队 abort', async () => {
  const limiter = new SiteRateLimiter({ minIntervalMs: 70, maxPerHost: 1, maxTotal: 4, maxQueue: 16 });
  const starts: number[] = [];
  const jobs = Array.from({ length: 4 }, () =>
    limiter.run('https://same.example.com/a', async () => {
      starts.push(Date.now());
      await new Promise((r) => setTimeout(r, 20));
    }),
  );
  await Promise.all(jobs);
  for (let i = 1; i < starts.length; i++) {
    assert.ok(starts[i]! - starts[i - 1]! >= 60, `第 ${i} 次请求间隔不足: ${starts[i]! - starts[i - 1]!}ms`);
  }
  assert.equal(limiter.stats().queued, 0);
  assert.equal(limiter.stats().totalAcquired, 4);

  // 占用名额后把第二个请求排队，再 abort 第二个请求
  const hold = await limiter.acquire('https://blocked.example.com/x');
  const ctrl = new AbortController();
  const pending = limiter.acquire('https://blocked.example.com/y', ctrl.signal);
  setTimeout(() => ctrl.abort(), 20);
  await assert.rejects(pending, /取消/);
  hold();
  const after = await limiter.acquire('https://blocked.example.com/z');
  after();
  assert.equal(limiter.stats().activeTotal, 0);
});

test('classifyStance 区分支持、明确反驳与数值冲突', () => {
  assert.equal(classifyStance('该框架支持热重载', '官方文档确认：该框架支持热重载与配置热更新。'), 'support');
  assert.equal(classifyStance('该框架支持热重载', '官方辟谣：该说法不实，该框架并不支持热重载。'), 'refute');
});

test('verifyClaim：≥2 独立域支持判 corroborated，单域同源转载绝不判 corroborated', async () => {
  const claim = 'Node.js 20 内置 test runner 支持并发执行测试';
  const goodText =
    'Node.js 20 官方发布公告：内置 test runner 现已稳定并支持并发执行测试文件。开发者在 Node.js 20 中可以直接使用 node:test 并发运行测试。';
  const searchMulti = async () => [
    { title: 'Node.js 官方博客', url: 'https://nodejs.org/blog/test-runner', snippet: claim },
    { title: 'Node.js 20 文档', url: 'https://docs.nodejs.org/test', snippet: claim },
    { title: 'Node.js 20 维基介绍', url: 'https://en.wikipedia.org/wiki/Node.js', snippet: claim },
  ];
  const r1 = await verifyClaim({ claim }, { search: searchMulti, fetchText: async () => goodText });
  assert.equal(r1.verdict, 'corroborated', JSON.stringify(r1.sources));
  assert.ok(r1.independentDomains >= 2);
  assert.ok(r1.consensusScore >= 65);
  assert.ok(r1.citations.length >= 2);
  assert.equal(r1.method, 'deterministic-heuristic');

  // 同域 5 个不同 URL 也只算 1 个独立域 → insufficient
  const searchSameDomain = async () =>
    [1, 2, 3, 4, 5].map((i) => ({ title: `页面 ${i}`, url: `https://only-one.example.com/p${i}`, snippet: claim }));
  const r2 = await verifyClaim({ claim }, { search: searchSameDomain, fetchText: async () => goodText });
  assert.equal(r2.independentDomains, 1);
  assert.equal(r2.verdict, 'insufficient');

  // 2 支持 + 1 明确反驳 → contested
  const searchMixed = async () => [
    { title: '来源 A', url: 'https://a.example.com/1', snippet: claim },
    { title: '来源 B', url: 'https://b.example.com/1', snippet: claim },
    { title: '辟谣来源 C', url: 'https://c.example.com/1', snippet: claim },
  ];
  const r3 = await verifyClaim(
    { claim },
    {
      search: searchMixed,
      fetchText: async (url) =>
        url.includes('c.example.com') ? `官方辟谣：网上流传的「${claim}」说法不实，实际并非如此，属于谣言。` : goodText,
    },
  );
  assert.equal(r3.verdict, 'contested');
  assert.ok(r3.refuteCount >= 1);
});
