/**
 * kernel/cache.ts —— 三层缓存
 *
 * 第一性原理：重复计算是浪费的本质——同一问题的答案、同一工具的结果、同一段 prompt，
 * 都是已被观察过的现实，不值得再次付出代价。缓存不是优化，是「不重复劳动」的纪律。
 * 三层各司其职，因为「重复」有三种本质不同的形态：
 *  - L1 语义缓存：问题的重复（同一含义的提问，无需再问 LLM）——内容词 bigram Dice（轻量语义归一化），免外部 API 始终可用；
 *  - L2 工具结果缓存：观察的重复（同一工具+同一参数+文件未变 = 同一事实）——hash(工具名+参数)+mtime/size 校验；
 *  - L3 prompt 前缀缓存：token 的重复（多轮对话前缀不变，吃 provider KV cache 折扣）——无显式键，靠消息组装策略。
 *
 * 真实命中原则：provider 侧前缀缓存是逐 token 精确匹配（非语义匹配），命中率完全由
 * 请求序列稳定性决定；其真实命中数只能从 usage 字段读取（DeepSeek prompt_cache_hit_tokens /
 * OpenAI·智谱 prompt_tokens_details.cached_tokens / Anthropic cache_read_input_tokens），
 * 本地估算（sharedPrefixTokens）仅作无反馈时的降级度量。
 *
 * 持久化：L1/L2 落盘 data/cache.json（防抖 5s 保存、启动加载）——跨重启保留，
 * 命中率不因进程重启归零（逼近 100% 的前提：缓存必须比进程活得久）。
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  createCacheCounter,
  hydrateL3Ledger,
  type PersistedL3,
  recordCacheHit,
  serializeL3Ledger,
  snapshotL3Providers,
} from './cache-ledger';
import type { CacheStats, CacheUsageMeta } from './types';
type EmbeddingFn = (text: string) => Promise<number[]>;

interface L2Entry {
  value: unknown;
  createdAt: number;
  expiresAt: number;
  hits: number;
  lastAccess: number; // LRU：淘汰最久未访问
  tenantId?: string; // 租户标记：按租户清理时无需反解哈希键
}

interface L2Flight {
  key: string;
  promise: Promise<unknown>;
  controller: AbortController;
  waiters: number;
  tenantId: string;
}

interface L1Entry {
  vector?: number[];
  bigrams: Set<string>; // 内容词 bigram 特征（语义归一化后）
  actions: string[]; // 动作类别（query/write/delete/execute）：方向不一致不串答案
  answer: string;
  hits: number;
  createdAt: number;
  promptKey: string; // systemPrompt 指纹：答案依赖完整输入（人设/插件规则不同则不串用）
  scope?: string; // 会话级隔离：undefined=全局（纯问答产物，所有会话可见）；
  // 有值=会话自产（答案依赖本会话工具观察，仅本会话可见，防跨会话串陈旧答案）
  tenantId?: string; // 非 default 租户的条目只对同租户可见
  expiresAt: number; // TTL：时效性内容（天气/新闻/用户数据）不永久缓存
}

const L1_THRESHOLD = 0.95; // 向量余弦相似度命中阈值
const L1_TTL = 24 * 3600_000; // L1 答案 TTL 24h：时效性内容（天气/新闻/用户数据）不永久缓存
const MAX_L1_ANSWER = 4000; // 超过该长度的答案不进 L1 缓存
const MIN_L1_ANSWER = 4; // 低于该长度的答案不进 L1（"好的""完成"等无信息量）
/**
 * L1 入队质量过滤：低质量/不确定/无信息量的答案不进缓存，避免污染语义空间。
 * 返回 true = 允许入队，false = 拒绝。
 */
function isAnswerCacheable(answer: string, question: string): boolean {
  const trimmed = answer.trim();
  // 1. 长度门槛：过短无信息量，过长可能包含大量工具输出（不适合语义匹配）
  if (trimmed.length < MIN_L1_ANSWER || trimmed.length > MAX_L1_ANSWER) return false;
  // 2. 不确定性模式：LLM 承认不确定/无法完成的回答不缓存
  const uncertainPatterns = [
    /我不(确定|知道|清楚|了解)/,
    /抱歉.{0,10}(无法|不能|没办法|做不到)/,
    /抱歉.{0,10}(我|暂时|目前)/,
    /无法(完成|执行|处理|访问|读取)/,
    /没有(权限|足够的|足够)/,
    /出错[了]?:/,
    /error[:\s]/i,
    /失败[了]?:/,
    /超时/,
    /请(重新|再次|稍后)/,
    /建议.{0,15}(尝试|检查|确认)/,
  ];
  for (const p of uncertainPatterns) {
    if (p.test(trimmed)) return false;
  }
  // 3. 纯工具输出不缓存（包含 JSON 代码块或大量技术日志）
  const toolOutputPatterns = [
    /^\s*```/, // 以代码块开头
    /\{[\s\S]{50,}\}/, // 大段 JSON
    /^\s*</, // 以 HTML/XML 开头
    /exit code[:\s]/i,
    /stack trace/i,
  ];
  for (const p of toolOutputPatterns) {
    if (p.test(trimmed)) return false;
  }
  // 4. 问答对质量比对：答案应该比问题长（纯重复问题的无信息量回答不缓存）
  if (trimmed.length < question.length * 0.3) return false;
  return true;
}

/** 租户可见性：显式租户只能读同租户条目；default 额外兼容旧的无租户全局条目。 */
function tenantEntryVisible(entryTenant: string | undefined, tenantId: string | undefined): boolean {
  if (!tenantId) return true;
  if (entryTenant === tenantId) return true;
  return tenantId === 'default' && entryTenant === undefined;
}

/** 条目独立键：租户与 scope 都参与键空间，同一问题的全局答案与会话自产答案并存不互相覆盖。 */
function l1EntryKey(promptKey: string, norm: string, tenantId?: string, scope?: string): string {
  const base = tenantId ? `${promptKey}|tenant:${tenantId}|${norm}` : `${promptKey}|${norm}`;
  return scope ? `${base}|scope:${scope}` : base;
}
/**
 * 中文功能词（虚词/祈使词）：语义缓存的「内容词过滤」——忽略表面措辞，保留内容词。
 * 借鉴 GPTCache 的归一化思想：同一含义的提问在措辞上差异大，但在内容词上高度重合；
 * 动词与名词保留（「写文件」≠「读文件」，动作词是语义的一部分）。
 * 多字词单独成组：单字剔除按字符、多字词按整词剔除（否则永远匹配不上）。
 */
const STOPWORDS_SINGLE = new Set([
  '的',
  '了',
  '吗',
  '呢',
  '吧',
  '啊',
  '呀',
  '哦',
  '噢',
  '嗯',
  '在',
  '是',
  '有',
  '和',
  '与',
  '及',
  '或',
  '把',
  '被',
  '给',
  '对',
  '从',
  '向',
  '到',
  '于',
  '着',
  '过',
  '请',
  '帮',
  '我',
  '你',
  '他',
  '她',
  '它',
  '们',
  '什',
  '么',
  '怎',
  '哪',
  '些',
  '个',
  '可',
  '以',
  '要',
  '会',
  '该',
  '能',
  '用',
  '之',
  '其',
  '这',
  '那',
  '很',
  '也',
  '都',
  '就',
  '才',
  '再',
  '还',
  '又',
  '更',
  '最',
  '只',
  '但',
  '而',
  '且',
  '并',
  '下',
  '中',
  '里',
  '内',
  '上',
]);
const STOPWORDS_MULTI = [
  '我们',
  '你们',
  '他们',
  '她们',
  '一个',
  '一下',
  '当前',
  '现在',
  '这个',
  '那个',
  '什么',
  '怎么',
  '为什么',
  '如何',
  '哪些',
  '哪个',
  '可以',
  '应该',
  '需要',
  '因为',
  '所以',
  '如果',
  '然后',
  '请问',
  '给我',
  '或者',
];

/** 内容词提取：去标点空格 → 去停用词（先整词后单字）→ 内容词序列（用于 bigram 特征） */
export function contentWords(text: string): string {
  let norm = text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  for (const w of STOPWORDS_MULTI) norm = norm.split(w).join('');
  let out = '';
  for (const ch of norm) {
    if (!STOPWORDS_SINGLE.has(ch)) out += ch;
  }
  return out;
}

/** 归一化（精确匹配用）：小写 + 去空白标点 */
export function normalizeText(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

/**
 * 动作方向校验：内容相似但动作不同（写 vs 读）绝不能串答案。
 * 动词是任务方向的本质：过滤后长文本会让单字动词差异被稀释（bigram 相似度虚高），
 * 故命中前必须比对动作类别。动词先归一到语义类别（列出≈查看≈读），再比较类别集合。
 */
const ACTION_GROUPS: [string, string[]][] = [
  ['query', ['读', '查看', '列出', '查询', '搜索', '查', '打开', '统计', '分析', '比较', '解释', '显示', '浏览', '获取']],
  [
    'write',
    [
      '写',
      '创建',
      '新建',
      '生成',
      '设计',
      '实现',
      '修改',
      '改',
      '编辑',
      '更新',
      '添加',
      '重命名',
      '转换',
      '下载',
      '上传',
      '复制',
      '移动',
      '安装',
      '重构',
    ],
  ],
  ['delete', ['删', '删除', '卸载', '移除', '清理', '关闭']],
  ['execute', ['运行', '执行', '修复', '测试']],
];

/** 提取文本的动作类别集合（写/读/删/执行），用于命中前的方向校验 */
export function actionGroups(text: string): Set<string> {
  const norm = contentWords(text);
  const out = new Set<string>();
  for (const [group, words] of ACTION_GROUPS) {
    if (words.some((w) => norm.includes(w))) out.add(group);
  }
  return out;
}

/** bigram 集合（对内容词序列） */
export function bigramSet(text: string): Set<string> {
  const norm = text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const set = new Set<string>();
  for (let i = 0; i < norm.length - 1; i++) set.add(norm.slice(i, i + 2));
  return set;
}

/** Dice 系数：2×|A∩B| / (|A|+|B|)，0~1 */
export function dice(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return (2 * inter) / (a.size + b.size);
}

/** 稳定缓存键：sha256(parts) 前 32 位，前缀 parts[0] 作命名空间（支持按工具批量失效）。
 *  用 JSON.stringify 而非分隔符拼接：part 内含分隔符时不会撞键（["a|b","c"] vs ["a","b|c"]）。
 *  主进程 Cache 与子进程宿主共用这一份；键必须逐字节一致，否则跨进程读写永远 miss。 */
export function makeCacheKey(parts: string[], scope?: { tenantId?: string }): string {
  const ns = parts[0] ?? '';
  const scoped = scope?.tenantId ? [ns, `tenant:${scope.tenantId}`, ...parts.slice(1)] : parts;
  return `${ns}:${createHash('sha256').update(JSON.stringify(scoped)).digest('hex').slice(0, 32)}`;
}

export interface CacheConfig {
  /** 内容词 bigram Dice 命中阈值（默认 0.58，可经 config.json 调整） */
  l1TextThreshold?: number;
  /** L2 工具结果默认 TTL 毫秒（默认 30 分钟） */
  l2TtlMs?: number;
  /** L1 语义缓存最大条目数（默认 500） */
  maxL1?: number;
  /** L2 工具结果缓存最大条目数（默认 2000） */
  maxL2?: number;
}

export interface CacheHitMeta {
  key: string;
  namespace: string;
  createdAt: number;
  ageMs: number;
  ttlRemainingMs: number;
  hits: number;
}

export interface L1HitMeta extends CacheHitMeta {
  promptKey: string;
  scope?: string;
  match: 'exact' | 'vector' | 'dice';
}

export class Cache {
  private l2 = new Map<string, L2Entry>();
  private l2Inflight = new Map<string, L2Flight>();
  private l1 = new Map<string, L1Entry>(); // key = 归一化文本
  private l1TextThreshold = 0.58;
  private l2TtlMs = 30 * 60_000;
  private maxL1 = 500;
  private maxL2 = 2000;
  private saveTimer: NodeJS.Timeout | null = null;
  /** 同一类告警只说一次（B9：向量召回失败 / 维度不一致都属于"配置问题"，
   *  刷屏没有价值，但完全静默又会让人以为缓存在正常工作） */
  private readonly warned = new Set<string>();
  private counter: CacheStats = createCacheCounter();

  constructor(
    private embeddingFn?: EmbeddingFn,
    cfg: CacheConfig = {},
    private persistFile?: string,
  ) {
    if (cfg.l1TextThreshold !== undefined) this.l1TextThreshold = cfg.l1TextThreshold;
    if (cfg.l2TtlMs !== undefined) this.l2TtlMs = cfg.l2TtlMs;
    if (cfg.maxL1 !== undefined) this.maxL1 = cfg.maxL1;
    if (cfg.maxL2 !== undefined) this.maxL2 = cfg.maxL2;
    if (persistFile) this.load();
  }
  /** 同类告警只打印一次 */
  private warnOnce(kind: string, msg: string): void {
    if (this.warned.has(kind)) return;
    this.warned.add(kind);
    console.warn(msg);
  }

  /** 运行时更新缓存参数（配置热更新入口） */
  setConfig(cfg: CacheConfig): void {
    if (cfg.l1TextThreshold !== undefined) this.l1TextThreshold = cfg.l1TextThreshold;
    if (cfg.l2TtlMs !== undefined) this.l2TtlMs = cfg.l2TtlMs;
    if (cfg.maxL1 !== undefined) this.maxL1 = cfg.maxL1;
    if (cfg.maxL2 !== undefined) this.maxL2 = cfg.maxL2;
    if (this.trimCaches()) this.scheduleSave();
  }

  /** 容量不变量：无论来自启动加载、热更新还是写入，L1/L2 都不得超过配置上限。 */
  private trimCaches(): boolean {
    let trimmed = false;
    while (this.l1.size > this.maxL1) {
      const oldest = this.l1.keys().next().value;
      if (oldest === undefined) break;
      this.l1.delete(oldest);
      trimmed = true;
    }
    while (this.l2.size > this.maxL2) {
      const oldest = this.l2.keys().next().value;
      if (oldest === undefined) break;
      this.l2.delete(oldest);
      trimmed = true;
    }
    return trimmed;
  }
  // ---------- 持久化（防抖落盘 / 启动加载） ----------

  /** 立即落盘（进程退出前调用；常规写入走防抖） */
  save(): void {
    if (!this.persistFile) return;
    try {
      mkdirSync(dirname(this.persistFile), { recursive: true });
      const payload = JSON.stringify({
        v: 3, // 版本号：升级时可做迁移（v3 起 L1/L2 显式保存 tenantId/lastAccess）
        l1: [...this.l1.entries()].map(([k, e]) => ({
          k,
          answer: e.answer,
          hits: e.hits,
          promptKey: e.promptKey,
          scope: e.scope,
          tenantId: e.tenantId,
          createdAt: e.createdAt,
          expiresAt: e.expiresAt,
          bigrams: [...e.bigrams],
          actions: e.actions,
          vector: e.vector ? [...e.vector] : undefined,
        })),
        l2: [...this.l2.entries()].map(([k, e]) => ({ k, value: e.value, createdAt: e.createdAt, expiresAt: e.expiresAt, hits: e.hits })),
        l2Meta: [...this.l2.entries()].map(([k, e]) => [k, e.lastAccess ?? 0, e.tenantId ?? ''] as const),
        l3: serializeL3Ledger(this, this.counter),
      });
      // 写入临时文件再原子替换，防止写入中途崩溃导致文件损坏
      const tmp = this.persistFile + '.tmp';
      writeFileSync(tmp, payload, 'utf8');
      renameSync(tmp, this.persistFile);
    } catch (err) {
      console.warn('[cache] 持久化失败（不影响运行）:', err instanceof Error ? err.message : String(err));
    }
  }

  /** 启动加载：恢复未过期的 L1/L2 条目（跨重启命中）。
   *  v8 改进：逐条 try/catch——单条损坏不丢失其余；文件损坏时降级为空缓存而非崩溃。 */
  load(): void {
    if (!this.persistFile) return;
    try {
      if (!existsSync(this.persistFile)) return;
      const raw = readFileSync(this.persistFile, 'utf8');
      let data: {
        v?: number;
        l1?: {
          k: string;
          answer: string;
          hits: number;
          promptKey: string;
          scope?: string;
          tenantId?: string;
          createdAt?: number;
          expiresAt: number;
          bigrams: string[];
          actions?: string[];
          vector?: number[];
        }[];
        l2?: { k: string; value: unknown; createdAt?: number; expiresAt: number; hits: number }[];
        l2Meta?: [string, number, string][];
        l3?: PersistedL3;
      };
      try {
        data = JSON.parse(raw) as typeof data;
      } catch {
        // 主文件损坏：尝试恢复 .tmp 备份
        const tmpFile = this.persistFile + '.tmp';
        if (existsSync(tmpFile)) {
          console.warn('[cache] 主缓存文件损坏，尝试从 .tmp 备份恢复');
          data = JSON.parse(readFileSync(tmpFile, 'utf8')) as typeof data;
        } else {
          console.warn('[cache] 缓存文件损坏且无备份，从空缓存开始');
          return;
        }
      }
      // Cache keys and entry metadata are versioned together. Unknown formats
      // cold-start instead of risking a cross-version false hit.
      if (data.v !== 3) {
        console.warn(`[cache] 忽略不兼容的缓存 schema v${String(data.v ?? 'unknown')}，从空缓存开始`);
        return;
      }
      hydrateL3Ledger(this, this.counter, data.l3);
      const now = Date.now();
      let l1Restored = 0,
        l2Restored = 0,
        l1Skipped = 0,
        l2Skipped = 0;
      for (const item of data.l1 ?? []) {
        try {
          if (item.expiresAt < now) {
            l1Skipped++;
            continue;
          }
          if (!item.k || !item.answer || !item.bigrams) {
            l1Skipped++;
            continue;
          } // 必填字段缺失
          // 旧版作用域条目 key 未编码 scope：加载时就地迁移，保留命中并避免与新版全局条目碰撞。
          const migratedKey = item.scope && !item.k.endsWith(`|scope:${item.scope}`) ? `${item.k}|scope:${item.scope}` : item.k;
          this.l1.set(migratedKey, {
            answer: item.answer,
            hits: item.hits ?? 0,
            promptKey: item.promptKey ?? '',
            scope: item.scope,
            tenantId: item.tenantId,
            createdAt: item.createdAt ?? now,
            expiresAt: item.expiresAt,
            bigrams: new Set(item.bigrams),
            actions: item.actions ?? [],
            vector: item.vector,
          });
          l1Restored++;
        } catch {
          l1Skipped++;
        }
      }
      const l2Meta = new Map((data.l2Meta ?? []).map(([k, a, t]) => [k, { a, t }] as const));
      for (const item of data.l2 ?? []) {
        try {
          if (item.expiresAt < now) {
            l2Skipped++;
            continue;
          }
          if (!item.k) {
            l2Skipped++;
            continue;
          }
          this.l2.set(item.k, {
            value: item.value,
            createdAt: item.createdAt ?? now,
            expiresAt: item.expiresAt,
            hits: item.hits ?? 0,
            lastAccess: l2Meta.get(item.k)?.a || now,
            tenantId: l2Meta.get(item.k)?.t || undefined,
          });
          l2Restored++;
        } catch {
          l2Skipped++;
        }
      }
      this.trimCaches();
      const parts = [];
      if (l1Restored) parts.push(`L1 ${l1Restored} 条`);
      if (l2Restored) parts.push(`L2 ${l2Restored} 条`);
      if (parts.length)
        console.log(
          `[cache] 已从磁盘恢复缓存：${parts.join(' / ')}${l1Skipped + l2Skipped ? `（跳过 ${l1Skipped + l2Skipped} 条过期/损坏）` : ''}`,
        );
    } catch (err) {
      console.warn('[cache] 缓存加载失败（从空开始）:', err instanceof Error ? err.message : String(err));
    }
  }

  private scheduleSave(): void {
    if (!this.persistFile) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.save();
    }, 5000);
    // 防抖落盘不应阻止 CLI/脚本/测试进程退出。
    this.saveTimer.unref?.();
  }

  /** L1 始终可用（自研文本相似度）；配置 embedding 后自动升级为向量语义匹配 */
  get l1Enabled(): boolean {
    return true;
  }

  /** 运行时注入 embedding 函数（由 LLM provider 插件检测到配置后调用，激活向量语义匹配） */
  setEmbeddingFn(fn: EmbeddingFn): void {
    this.embeddingFn = fn;
  }

  makeKey(parts: string[], scope?: { tenantId?: string }): string {
    return makeCacheKey(parts, scope);
  }

  // ---------- L2 工具结果缓存 ----------

  l2Get(key: string): { hit: boolean; value?: unknown; meta?: CacheHitMeta } {
    const e = this.l2.get(key);
    if (!e) {
      this.counter.l2Misses++;
      return { hit: false };
    }
    if (e.expiresAt < Date.now()) {
      this.l2.delete(key);
      this.counter.l2Misses++;
      return { hit: false };
    }
    e.hits++;
    this.counter.l2Hits++;
    // LRU O(1)：delete + set 将条目移到 Map 尾部（最新访问位）
    // 淘汰时 keys().next() 取队首 = 最久未访问
    this.l2.delete(key);
    this.l2.set(key, e);
    const now = Date.now();
    return {
      hit: true,
      value: e.value,
      meta: {
        key,
        namespace: key.split(':', 1)[0] ?? '',
        createdAt: e.createdAt,
        ageMs: Math.max(0, now - e.createdAt),
        ttlRemainingMs: Math.max(0, e.expiresAt - now),
        hits: e.hits,
      },
    };
  }

  l2Set(key: string, value: unknown, ttlMs = this.l2TtlMs, tenantId?: string): void {
    const now = Date.now();
    // LRU O(1)：已有 key 先 delete 再 set（移到尾部）；新 key 直接 set。
    // 隔离兜底：同 key 已属于其他租户时拒绝覆盖，避免跨租户挤掉/污染条目。
    if (this.l2.has(key) && (this.l2.get(key)?.tenantId ?? 'default') !== (tenantId || 'default')) return;
    if (this.l2.has(key)) this.l2.delete(key);
    this.l2.set(key, {
      value,
      createdAt: now,
      expiresAt: now + ttlMs,
      hits: 0,
      lastAccess: now,
      ...(tenantId ? { tenantId } : {}),
    });
    // LRU 淘汰：超容量时删除队首（最久未访问）
    this.trimCaches();
    this.scheduleSave();
  }

  async l2GetOrLoad<T>(
    key: string,
    load: (signal: AbortSignal) => Promise<T>,
    opts: { ttlMs?: number; tenantId?: string; signal?: AbortSignal } = {},
  ): Promise<{ hit: boolean; value: T; meta?: CacheHitMeta }> {
    opts.signal?.throwIfAborted();
    const tenantId = opts.tenantId || 'default';
    const cached = this.l2GetForTenant(key, tenantId);
    if (cached.hit) return cached as { hit: true; value: T; meta?: CacheHitMeta };

    const flightId = JSON.stringify([tenantId, key]);
    let flight = this.l2Inflight.get(flightId);
    if (!flight) {
      const controller = new AbortController();
      let promise: Promise<unknown>;
      promise = Promise.resolve()
        .then(() => load(controller.signal))
        .then((value) => {
          if (!controller.signal.aborted) this.l2Set(key, value, opts.ttlMs, tenantId);
          return value;
        })
        .finally(() => {
          if (this.l2Inflight.get(flightId)?.promise === promise) this.l2Inflight.delete(flightId);
        });
      flight = { key, promise, controller, waiters: 0, tenantId };
      this.l2Inflight.set(flightId, flight);
      void promise.catch(() => undefined);
    }

    const current = flight;
    current.waiters++;
    try {
      return { hit: false, value: (await abortable(current.promise, opts.signal)) as T };
    } finally {
      current.waiters--;
      if (current.waiters === 0 && this.l2Inflight.get(flightId) === current) {
        this.l2Inflight.delete(flightId);
        current.controller.abort();
      }
    }
  }

  l2Delete(key: string): void {
    for (const [flightId, flight] of this.l2Inflight) {
      if (flight.key === key) this.cancelL2Flight(flightId);
    }
    this.l2.delete(key);
    this.scheduleSave();
  }

  /**
   * 按命名空间批量失效（key 前缀 = parts[0]，惯例为工具名）：
   * 如写操作后失效 list_dir/read_file 的缓存，而不误伤 web_search 等其他工具的缓存。
   */
  l2DeleteNamespace(ns: string): void {
    if (!ns) return;
    const prefix = `${ns}:`;
    let changed = false;
    for (const key of this.l2.keys()) {
      if (key.startsWith(prefix)) {
        this.l2.delete(key);
        changed = true;
      }
    }
    for (const [flightId, flight] of this.l2Inflight) {
      if (flight.key.startsWith(prefix)) this.cancelL2Flight(flightId);
    }
    if (changed) this.scheduleSave();
  }

  /** 按租户清理 L2；旧条目无 tenantId 时只随全量清理移除。 */
  l2DeleteTenant(tenantId: string): number {
    if (!tenantId) return 0;
    let removed = 0;
    for (const [key, entry] of this.l2) {
      if (entry.tenantId === tenantId) {
        this.l2.delete(key);
        removed++;
      }
    }
    for (const [flightId, flight] of this.l2Inflight) {
      if (flight.tenantId === tenantId) this.cancelL2Flight(flightId);
    }
    if (removed) this.scheduleSave();
    return removed;
  }

  // ---------- L1 语义缓存 ----------

  private l1Meta(key: string, entry: L1Entry, match: L1HitMeta['match']): L1HitMeta {
    const now = Date.now();
    const separator = key.lastIndexOf('|');
    return {
      key,
      namespace: 'l1',
      createdAt: entry.createdAt,
      ageMs: Math.max(0, now - entry.createdAt),
      ttlRemainingMs: Math.max(0, entry.expiresAt - now),
      hits: entry.hits,
      promptKey: entry.promptKey || (separator > 0 ? key.slice(0, separator) : ''),
      ...(entry.scope ? { scope: entry.scope } : {}),
      match,
    };
  }

  /**
   * 查询语义缓存：相同/近似问题命中直接返回缓存答案（跳过 LLM 调用）
   *  promptKey：systemPrompt 指纹。LLM 输出依赖完整输入（system + 历史），
   *  人设/插件规则变更后 systemPrompt 不同 → 按 promptKey 隔离缓存空间，不串用旧答案。
   *  scope：会话级隔离键（如 traceId）。作用域规则——全局条目（scope 为空）对所有
   *  会话可见（纯问答产物，不依赖工具观察）；会话条目只对本会话可见（答案依赖本会话
   *  工具结果，跨会话复用会串「看过的东西」，即陈旧事实）。
   *  返回 hitScope：命中条目的作用域，供命中学习回填时沿用（保持同域扩展）。 */
  async l1Get(
    question: string,
    promptKey = '',
    scope?: string,
    tenantId?: string,
  ): Promise<{ hit: boolean; answer?: string; key?: string; hitScope?: string; meta?: L1HitMeta }> {
    const norm = question.replace(/\s+/g, ' ').trim();
    if (!norm || norm.length < 8) {
      // 短问题（"继续/你好"等）不参与语义匹配，避免跨上下文误命中
      this.counter.l1Misses++;
      return { hit: false };
    }
    // 动作方向集合：语义匹配与向量匹配都必须过这一关（B5）
    const qActions = actionGroups(norm);
    if (this.embeddingFn) {
      // B9 修复①：向量召回失败（未配 key / 401 / 超时）**不得掀翻本轮对话**。
      // 旧实现既不 try/catch，调用点（agent.ts 的 L1 查询）也不在 try 内，
      // 一个 embedding HTTP 异常会穿出 run()。现在降级为文本相似度路径。
      let vec: number[] | null = null;
      try {
        vec = await this.embeddingFn(norm);
      } catch (err) {
        this.warnOnce(
          'embedding-failed',
          `[cache] L1 向量召回失败，本轮降级为文本相似度：${err instanceof Error ? err.message : String(err)}`,
        );
      }
      if (vec && vec.length) {
        let best: { key: string; score: number; scope?: string; entry: L1Entry } | null = null;
        for (const [key, entry] of this.l1) {
          if (entry.promptKey !== promptKey) continue;
          if (!tenantEntryVisible(entry.tenantId, tenantId)) continue;
          if (entry.scope && entry.scope !== scope) continue; // 会话自产答案：仅本会话可见
          if (entry.expiresAt < Date.now()) {
            this.l1.delete(key);
            continue;
          }
          const a1 = new Set(entry.actions);
          if (a1.size !== qActions.size || [...qActions].some((x) => !a1.has(x))) continue;
          const ev = entry.vector ?? [];
          if (!ev.length) continue;
          if (ev.length !== vec.length) {
            // B9 修复②：换了 embedding 模型后维度不一致，cosine 会算出 NaN →
            // `NaN >= 阈值` 恒 false，于是**静默永不命中**且毫无告警。显式跳过并告警一次。
            this.warnOnce(
              'embedding-dim',
              `[cache] L1 向量维度不一致（查询 ${vec.length} vs 存量 ${ev.length}）：疑似换了 embedding 模型，旧向量已失效，请 clear 语义缓存`,
            );
            continue;
          }
          const score = cosine(vec, ev);
          if (score > (best?.score ?? 0)) best = { key, score, scope: entry.scope, entry };
        }
        if (best && best.score >= L1_THRESHOLD) {
          const entry = best.entry;
          entry.hits++;
          this.l1.delete(best.key);
          this.l1.set(best.key, entry);
          this.counter.l1Hits++;
          return { hit: true, answer: entry.answer, key: best.key, hitScope: best.scope, meta: this.l1Meta(best.key, entry, 'vector') };
        }
        this.counter.l1Misses++;
        return { hit: false };
      }
    }
    // 自研文本相似度：内容词 bigram Dice（轻量语义归一化——忽略表面措辞，保留内容词）
    // 精确匹配优先：归一化后全等（同句重复提问）直接命中，不走相似度
    const exactKey = l1EntryKey(promptKey, norm, tenantId, scope);
    const entry = this.l1.get(exactKey);
    if (entry) {
      if (entry.scope && entry.scope !== scope) {
        // 精确键存在但作用域不匹配：会话自产答案不串用，继续相似度扫描
      } else if (tenantEntryVisible(entry.tenantId, tenantId) && entry.expiresAt >= Date.now()) {
        entry.hits++;
        // LRU：命中重插到尾部
        this.l1.delete(exactKey);
        this.l1.set(exactKey, entry);
        this.counter.l1Hits++;
        return { hit: true, answer: entry.answer, key: exactKey, hitScope: entry.scope, meta: this.l1Meta(exactKey, entry, 'exact') };
      } else {
        this.l1.delete(exactKey);
      }
    }
    const qBigrams = bigramSet(contentWords(norm));
    let best: { key: string; score: number; scope?: string; entry: L1Entry } | null = null;
    for (const [key, entry] of this.l1) {
      if (entry.promptKey !== promptKey) continue;
      if (!tenantEntryVisible(entry.tenantId, tenantId)) continue;
      if (entry.scope && entry.scope !== scope) continue; // 会话自产答案：仅本会话可见
      if (entry.expiresAt < Date.now()) {
        // TTL 过期：删除并按未命中处理
        this.l1.delete(key);
        continue;
      }
      // 动作方向不一致的条目先排除，避免被高分异类条目遮蔽真正可命中的同类条目。
      const a1 = new Set(entry.actions);
      if (a1.size !== qActions.size || [...qActions].some((x) => !a1.has(x))) continue;
      const score = dice(qBigrams, entry.bigrams);
      if (score > (best?.score ?? 0)) best = { key, score, scope: entry.scope, entry };
    }
    if (best && best.score >= this.l1TextThreshold) {
      const entry = best.entry;
      entry.hits++;
      // LRU：命中重插到尾部
      this.l1.delete(best.key);
      this.l1.set(best.key, entry);
      this.counter.l1Hits++;
      return { hit: true, answer: entry.answer, key: best.key, hitScope: best.scope, meta: this.l1Meta(best.key, entry, 'dice') };
    }
    this.counter.l1Misses++;
    return { hit: false };
  }

  /**
   * 回填语义缓存。scope 语义：
   *  - 不传 scope（默认）：答案不依赖工具观察（纯问答），全局可见——任何会话都可复用；
   *  - 传 scope：答案依赖本会话的工具结果/观察，仅本会话可命中（防止跨会话复用
   *    陈旧的工具观察——同一问题在文件变更后应重新观察，而不是复用旧答案）。
   */
  async l1Set(question: string, answer: string, promptKey = '', scope?: string, tenantId?: string): Promise<void> {
    const norm = question.replace(/\s+/g, ' ').trim();
    if (!norm || norm.length < 8) return;
    // 质量门槛：低质量/不确定/无信息量的答案不入队
    if (!isAnswerCacheable(answer, norm)) return;
    const entryKey = l1EntryKey(promptKey, norm, tenantId, scope);
    const createdAt = Date.now();
    const entry: L1Entry = {
      bigrams: bigramSet(contentWords(norm)),
      actions: [...actionGroups(norm)],
      answer,
      hits: 0,
      promptKey,
      scope: scope || undefined,
      tenantId: tenantId || undefined,
      createdAt,
      expiresAt: createdAt + L1_TTL,
    };
    if (this.embeddingFn) {
      try {
        entry.vector = await this.embeddingFn(norm);
      } catch (err) {
        // 写入侧与读取侧同样降级：embedding 故障不能让 void l1Set 变成未处理 rejection，文本条目仍可精确/Dice 命中。
        this.warnOnce(
          'embedding-write-failed',
          `[cache] L1 向量写入失败，降级为纯文本缓存：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    // LRU 修复：已有 key 必须先 delete 再 set，否则 Map 保留原位置（频繁写入的条目
    // 停在队首，被误认为最久未访问而淘汰——这是高频问答命中率下降的根因）
    if (this.l1.has(entryKey)) this.l1.delete(entryKey);
    this.l1.set(entryKey, entry);
    // LRU：超容量淘汰队首（最久未访问）
    this.trimCaches();
    this.scheduleSave();
  }

  /** 失效指定会话的全部 L1 条目（scope 隔离键 = sessionId）：会话内写入文件成功后调用——
   *  依赖旧文件观察的"会话自产"答案一并过期，同一问题重新观察而非复用陈旧事实 */
  l1InvalidateSession(sessionId: string): void {
    if (!sessionId) return;
    let changed = false;
    for (const [key, e] of this.l1) {
      if (e.scope === sessionId) {
        this.l1.delete(key);
        changed = true;
      }
    }
    if (changed) this.scheduleSave();
  }

  /** 按租户清理 L1；无 tenantId 的旧全局条目只随全量清理移除。 */
  l1InvalidateTenant(tenantId: string): number {
    if (!tenantId) return 0;
    let removed = 0;
    for (const [key, entry] of this.l1) {
      if (entry.tenantId === tenantId) {
        this.l1.delete(key);
        removed++;
      }
    }
    if (removed) this.scheduleSave();
    return removed;
  }

  /** 按租户 + 层清理；不传 tenantId 时保持历史全量清理行为。 */
  clearScope(opts: { tenantId?: string; l1?: boolean; l2?: boolean } = {}): { l1: number; l2: number } {
    const includeL1 = opts.l1 !== false;
    const includeL2 = opts.l2 !== false;
    if (opts.tenantId) {
      return {
        l1: includeL1 ? this.l1InvalidateTenant(opts.tenantId) : 0,
        l2: includeL2 ? this.l2DeleteTenant(opts.tenantId) : 0,
      };
    }
    const l1 = this.l1.size;
    const l2 = this.l2.size;
    if (includeL1) this.l1.clear();
    if (includeL2) {
      for (const flightId of this.l2Inflight.keys()) this.cancelL2Flight(flightId);
      this.l2.clear();
    }
    this.scheduleSave();
    return { l1: includeL1 ? l1 : 0, l2: includeL2 ? l2 : 0 };
  }

  clear(): void {
    this.clearScope();
  }

  /** L3 prompt 前缀复用统计（估算口径）：由 Agent 循环在每次 LLM 调用前记录与上一轮公共前缀的 token 数。
   *  这是无 provider 反馈时的降级度量；真实命中以 recordProviderCacheHit 为准。 */
  recordPrefixRepeat(tokens: number): void {
    if (tokens <= 0) return;
    this.counter.l3Hits++;
    this.counter.l3Tokens += tokens;
  }

  /**
   * L3 真实命中统计（唯一权威口径）：provider usage 归一化后的缓存命中/未命中 token。
   *  - hitTokens：本次请求被前缀缓存命中的输入 token（省下的 prefill 计算）；
   *  - missTokens：本次请求未命中、实际重算的输入 token。
   *  真实命中率 = hit / (hit + miss)。本地估算（recordPrefixRepeat）只用于预测与对照。
   */
  recordProviderCacheHit(hitTokens: number, missTokens: number, meta?: CacheUsageMeta): void {
    recordCacheHit(this, this.counter, hitTokens, missTokens, meta);
    this.scheduleSave();
  }

  /** 累计缓存节省成本（按 provider 价格 × 估算 token；由命中方报告） */
  recordSavedCost(cost: number): void {
    if (cost > 0) this.counter.savedCost += cost;
  }

  stats(): CacheStats {
    return { ...this.counter, byProvider: snapshotL3Providers(this) };
  }

  statsSnapshot(): CacheStats {
    return this.stats();
  }

  private l2GetForTenant(key: string, tenantId: string): { hit: boolean; value?: unknown; meta?: CacheHitMeta } {
    const entry = this.l2.get(key);
    if (entry && entry.expiresAt >= Date.now()) {
      const entryTenant = entry.tenantId ?? (tenantId === 'default' ? 'default' : undefined);
      if (entryTenant !== tenantId) {
        this.counter.l2Misses++;
        return { hit: false };
      }
    }
    return this.l2Get(key);
  }

  private cancelL2Flight(flightId: string): void {
    const flight = this.l2Inflight.get(flightId);
    if (!flight) return;
    this.l2Inflight.delete(flightId);
    flight.controller.abort();
  }
}

function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      finish();
    };
    const abort = () => settle(() => reject(signal.reason ?? new DOMException('Aborted', 'AbortError')));
    signal.addEventListener('abort', abort, { once: true });
    promise.then(
      (value) => settle(() => resolve(value)),
      (error) => settle(() => reject(error)),
    );
  });
}

function cosine(a: number[], b: number[]): number {
  let dot = 0,
    na = 0,
    nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}
