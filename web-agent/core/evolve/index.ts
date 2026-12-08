/**
 * core/evolve/index.ts —— 自进化：任务后技能提案
 * 触发（agent.run.finished 的三个信号）：
 *   1. 用户强调：问题里出现「记住/以后都/不要再/必须/约定」等规则性表述 → 值得固化为技能；
 *   2. 高失败环节：本次 run 工具失败 ≥N 次，或同一工具跨 run 累计失败超阈值；
 *   3. 重复任务：与历史问题高度相似（bigram Dice）的问题再次出现。
 * 产出：data/skill-proposals/<id>.md（SKILL.md 形状草稿 + 提案元数据），
 *      等用户「采纳」才写入 data/skills/（skills 插件的 user 源），拒绝则归档。
 * 边界：只写 proposals/skills 目录，绝不自动改写任何既有技能或代码。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentRunSummary, Plugin } from '../../kernel/plugin-api';
import { contentWords, bigramSet, dice } from '../../kernel/core-sdk/runtime';
import { parseFrontMatter, fmString, fmList } from '../../kernel/core-sdk/content';

const EMPHASIS_PATTERNS: { re: RegExp; why: string }[] = [
  { re: /(记住|记一下|以后(都|每次|再也?不|一定|务必)|下次(也|记得|一定))/, why: '用户给出了需要长期遵守的指示' },
  { re: /(不要(再|要|得)|别再|禁止|不准|不许|务必不要|千万别)/, why: '用户划定了禁止事项' },
  { re: /(必须|一定要|务必|规范|约定|标准做法|按.*(流程|规范|约定))/, why: '用户强调了做法的强制性' },
  { re: /(每次.*(都要|都必须|记得)|总是(要|记得))/, why: '用户描述了应每次都执行的步骤' },
];

const STOPWORDS_SKILL = /^(好的|谢谢|继续|然后呢|嗯)+[。！!？?]*$/;

export interface ProposalMeta {
  id: string;
  tenantId?: string;
  name: string;
  description: string;
  reason: string;
  signals: string[];
  status: 'pending' | 'accepted' | 'rejected';
  createdAt: number;
  updatedAt: number;
  seen: number;
  question?: string;
  evidence?: string;
}

export default {
  id: 'evolve',
  name: '自进化提案',
  version: '0.1.0',
  onLoad(ctx) {
    const enabled = ctx.config.get<boolean>('evolve.enabled', true);
    const auto = ctx.config.get<boolean>('evolve.autoProposals', true);
    const minFailures = Math.max(2, ctx.config.get<number>('evolve.minToolFailures', 2));
    const dir = join(ctx.paths.data, 'skill-proposals');
    const stateFile = join(ctx.paths.data, 'evolve-state.json');
    mkdirSync(dir, { recursive: true });

    interface State {
      toolStats: Record<string, { calls: number; fails: number; lastFailTs: number }>;
      questions: { text: string; ts: number }[];
    }
    let state: State = { toolStats: {}, questions: [] };
    try {
      const parsed = JSON.parse(readFileSync(stateFile, 'utf-8')) as State;
      if (parsed && typeof parsed === 'object') state = { toolStats: parsed.toolStats ?? {}, questions: parsed.questions ?? [] };
    } catch {
      /* 首次运行无状态文件 */
    }
    let dirty = false;
    const save = () => {
      if (!dirty) return;
      dirty = false;
      try {
        writeFileSync(stateFile, JSON.stringify(state), 'utf-8');
      } catch {
        /* 状态写盘失败不影响主流程 */
      }
    };
    const timer = setInterval(save, 20_000);
    (timer as { unref?: () => void }).unref?.();

    const slug = (s: string): string =>
      s
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'skill';
    const newId = (): string => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    /** 提案 id 同时是文件名：只允许字母数字，杜绝 ../ 目录穿越。 */
    const proposalFile = (id: string): string | null => {
      const safe = String(id ?? '').trim();
      return /^[a-z0-9]{1,64}$/.test(safe) ? join(dir, `${safe}.md`) : null;
    };

    function loadProposals(tenantId?: string): ProposalMeta[] {
      if (!existsSync(dir)) return [];
      const out: ProposalMeta[] = [];
      for (const f of readdirSync(dir)) {
        if (!f.endsWith('.md')) continue;
        try {
          const fm = parseFrontMatter(readFileSync(join(dir, f), 'utf-8'));
          const name = fmString(fm.data, 'name');
          if (!name) continue;
          const owner = fmString(fm.data, 'tenant-id') || 'default';
          if (tenantId && owner !== tenantId) continue;
          out.push({
            id: f.replace(/\.md$/, ''),
            tenantId: owner,
            name,
            description: fmString(fm.data, 'description'),
            reason: fmString(fm.data, 'reason'),
            signals: fmList(fm.data, 'signals'),
            status: (fmString(fm.data, 'status') || 'pending') as ProposalMeta['status'],
            createdAt: Number(fmString(fm.data, 'created-at')) || Date.now(),
            updatedAt: Number(fmString(fm.data, 'updated-at')) || Date.now(),
            seen: Number(fmString(fm.data, 'seen')) || 1,
            question: fmString(fm.data, 'question') || undefined,
            evidence: fmString(fm.data, 'evidence') || undefined,
          });
        } catch {
          /* 坏文件跳过 */
        }
      }
      return out.sort((a, b) => b.updatedAt - a.updatedAt);
    }

    function writeProposal(p: ProposalMeta, body: string): void {
      const file = join(dir, `${p.id}.md`);
      const scalar = (value: string): string => `"${value.replace(/\r?\n/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
      const md = [
        '---',
        `name: ${scalar(p.name)}`,
        `tenant-id: ${scalar(p.tenantId ?? 'default')}`,
        `description: ${scalar(p.description)}`,
        `reason: ${scalar(p.reason)}`,
        `signals: ${p.signals.join(', ')}`,
        `status: ${p.status}`,
        `created-at: ${p.createdAt}`,
        `updated-at: ${p.updatedAt}`,
        `seen: ${p.seen}`,
        `question: ${scalar((p.question ?? '').slice(0, 200))}`,
        '---',
        '',
        body,
      ].join('\n');
      writeFileSync(file, md, 'utf-8');
    }

    const skillsHandle = ctx.inject('service:skills');
    const skillsSvc = () => skillsHandle.value as { invalidateCache?: () => void } | undefined;

    /** 读回提案正文（frontmatter 之后的部分） */
    function proposalBody(id: string): string | null {
      const file = proposalFile(id);
      if (!file) return null;
      if (!existsSync(file)) return null;
      try {
        return parseFrontMatter(readFileSync(file, 'utf-8')).body;
      } catch {
        return null;
      }
    }

    /** 命中同名待确认提案则累加次数，否则新建 */
    function upsert(
      signals: string[],
      name: string,
      description: string,
      reason: string,
      body: string,
      question: string,
      evidence?: string,
      tenantId = 'default',
    ): ProposalMeta | null {
      const pending = loadProposals(tenantId).filter((p) => p.status === 'pending');
      if (pending.length >= 12) return null; // 待确认积压过多时不再打扰
      const dup = pending.find((p) => p.name === name || (p.signals.length > 0 && p.signals.join() === signals.join()));
      if (dup) {
        dup.seen++;
        dup.updatedAt = Date.now();
        writeProposal(dup, proposalBody(dup.id) ?? body);
        ctx.bus.emit({
          type: 'evolve.proposal',
          data: { id: dup.id, name: dup.name, seen: dup.seen, updated: true, tenantId },
          ts: Date.now(),
        });
        return dup;
      }
      const p: ProposalMeta = {
        id: newId(),
        tenantId,
        name,
        description,
        reason,
        signals,
        status: 'pending',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        seen: 1,
        question: question.slice(0, 300),
        evidence,
      };
      writeProposal(p, body);
      ctx.bus.emit({ type: 'evolve.proposal', data: { id: p.id, name: p.name, seen: 1, updated: false, tenantId }, ts: Date.now() });
      return p;
    }

    const draftBody = (p: { name: string; description: string; reason: string }, question: string): string =>
      [
        `# ${p.name}`,
        '',
        `> 由 maharness 在任务后自动起草（${p.reason}）。采纳前请核对内容。`,
        '',
        '## 何时使用',
        '',
        p.description || `用户提出与下列表述同类的需求时使用：「${question.slice(0, 120)}」`,
        '',
        '## 步骤',
        '',
        '1. 先复述目标与约束，确认与用户一致；',
        '2. 按下列固定做法执行（把失败点写成显式步骤，而不是靠临场回忆）：',
        '   - （把本次任务里被验证有效的操作序列写在这里，含具体命令/路径/参数）',
        '3. 完成后自检：逐条核对用户强调的要求是否全部满足。',
        '',
        '## 禁止事项',
        '',
        '- （把本次任务里踩过的坑、被用户纠正过的点写在这里）',
        '',
        '## 来源',
        '',
        `- 触发问题：${question.slice(0, 300)}`,
        `- 起草时间：${new Date().toLocaleString('zh-CN')}`,
        '',
      ].join('\n');

    function proposeFromFinding(
      input: {
        name: string;
        description: string;
        reason: string;
        findingId: string;
        severity: string;
        evidenceRefs: string[];
        sourceRunIds: string[];
        regressionId?: string;
      },
      tenantId = 'default',
    ): ProposalMeta | undefined {
      const name = input.name.replace(/[^\w.\u4e00-\u9fa5-]/g, '').slice(0, 60);
      if (!name) return undefined;
      const description = input.description.trim().slice(0, 300);
      const reason = input.reason.trim().slice(0, 300);
      const body = [
        `# ${name}`,
        '',
        '## 何时使用',
        '',
        `当任务再次出现以下体验摩擦时使用：${description}`,
        '',
        '## 执行要求',
        '',
        '1. 先确认当前用户目标、授权工作区和工具能力，不沿用旧运行中的过时状态。',
        `2. 按本技能处理该 ${input.severity} 体验问题；采纳前由人类补全可执行步骤，模型不得自行将提案视为已修复。`,
        '3. 完成前核对运行事实、产物可用性、来源定位和实际副作用。',
        '',
        '## 回归要求',
        '',
        `- 体验问题：${input.findingId}`,
        ...(input.regressionId ? [`- 回归案例：${input.regressionId}`] : []),
        `- 来源运行：${input.sourceRunIds.join(', ') || '未记录'}`,
        `- 证据：${input.evidenceRefs.join(', ') || '未记录'}`,
        '',
        '## 禁止事项',
        '',
        '- 不自动批准副作用、不篡改事实、不把本提案当作已采纳规则。',
        '- 未经过回归或人工验证，不宣称问题已经修复。',
        '',
      ].join('\n');
      return (
        upsert(
          ['AI用户体验', input.severity],
          name,
          description,
          reason,
          body,
          description,
          JSON.stringify({
            findingId: input.findingId,
            sourceRunIds: input.sourceRunIds,
            evidenceRefs: input.evidenceRefs,
            regressionId: input.regressionId,
          }),
          tenantId,
        ) ?? undefined
      );
    }

    function onRunFinished(summary: AgentRunSummary): void {
      if (!enabled || !auto) return;
      const tenantId = summary.tenantId ?? 'default';
      for (const [tool, n] of Object.entries(summary.failedTools)) {
        let row = state.toolStats[tool];
        if (!row) {
          row = { calls: 0, fails: 0, lastFailTs: 0 };
          state.toolStats[tool] = row;
        }
        row.fails += n;
        row.lastFailTs = Date.now();
        dirty = true;
      }
      const calls = state.toolStats as State['toolStats'];
      const q = String(summary.question ?? '').trim();
      if (!q || STOPWORDS_SKILL.test(q)) return;

      const emphasis = EMPHASIS_PATTERNS.find((e) => e.re.test(q));
      const signals: string[] = [];
      let name = '';
      let description = '';
      let reason = '';
      if (emphasis) {
        signals.push('用户强调');
        name = `rule-${slug(q.slice(0, 24))}`;
        description = `固化用户强调的做法：${q.slice(0, 120)}`;
        reason = emphasis.why;
      } else if (summary.toolFailures >= minFailures) {
        const worst = Object.entries(summary.failedTools).sort((a, b) => b[1] - a[1])[0];
        signals.push('高失败环节');
        name = `fix-${slug(worst?.[0] ?? 'tool')}-failures`;
        description = `把「${worst?.[0] ?? '工具'}」反复失败后摸索出的正确路径固化为技能`;
        reason = `本次任务工具失败 ${summary.toolFailures} 次`;
      } else {
        const hist = state.questions.find(
          (x) => Date.now() - x.ts < 30 * 864e5 && dice(bigramSet(contentWords(x.text)), bigramSet(contentWords(q))) >= 0.55,
        );
        if (!hist) {
          state.questions.push({ text: q.slice(0, 200), ts: Date.now() });
          if (state.questions.length > 200) state.questions.shift();
          dirty = true;
          return;
        }
        signals.push('重复任务');
        name = `flow-${slug(q.slice(0, 24))}`;
        description = `重复出现的任务流程，沉淀后可直接套用：${q.slice(0, 100)}`;
        reason = '近 30 天内出现相似问题';
      }
      for (const t of Object.keys(summary.failedTools))
        if (calls[t]?.fails >= minFailures * 2 && !signals.includes('历史高失败')) signals.push('历史高失败');
      const body = draftBody({ name, description, reason }, q);
      upsert(
        signals,
        name,
        description,
        reason,
        body,
        q,
        Object.keys(summary.failedTools).length ? `失败统计: ${JSON.stringify(summary.failedTools)}` : undefined,
        tenantId,
      );
    }

    // 自动退订：卸载/停用时随 EffectScope 回收（无需手工持有 off 句柄）
    ctx.on('agent.run.finished', (e) => {
      try {
        onRunFinished((e as { data: AgentRunSummary }).data);
      } catch {
        /* 进化失败绝不影响对话 */
      }
    });

    ctx.register({
      kind: 'persona',
      persona: {
        id: 'evolve-rules',
        name: '自进化规则',
        description: '任务完成后何时提议沉淀技能',
        priority: 8,
        content: [
          '自进化规则：',
          '1. 任务完成时，如果本次有用户特别强调的要求、或某个工具反复失败后才摸索出正确做法、或这是重复出现的流程——主动用一句话询问用户是否沉淀为技能；',
          '2. 用户同意后才调用 propose_skill 产出提案（草稿写清楚「何时使用/步骤/禁止事项」），并告知用户提案可在「技能」页采纳；',
          '3. 不要为一次性、上下文特殊的问答提提案；同一类信号合并，避免刷屏；',
          '4. 提案只是草稿：不得直接改 data/skills 下已有技能，不得把提案当作已生效规则。',
        ].join('\n'),
      },
    });

    ctx.register({
      kind: 'tool',
      tool: {
        version: '2.0.0',
        permissions: ['workspace.read', 'workspace.write'],
        name: 'propose_skill',
        risk: 'low',
        costHint: 'low',
        sideEffect: 'write',
        limits: '只写 data/skill-proposals/，采纳由用户在界面确认',
        output: '{id, name, status}',
        outputSchema: {
          type: 'object',
          required: ['id', 'name', 'status'],
          properties: { id: { type: 'string' }, name: { type: 'string' }, status: { type: 'string' } },
        },
        description:
          '产出一份「可复用技能」提案草稿（等用户采纳）。当用户表示"以后都这样做/把这个流程固化"时使用；正文按「何时使用 / 步骤 / 禁止事项」组织。',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '技能名（小写短横线，如 weekly-report-flow）' },
            description: { type: 'string', description: '一句话描述（索引会展示给未来的自己）' },
            body: { type: 'string', description: 'SKILL.md 正文（Markdown）' },
            reason: { type: 'string', description: '为什么要固化（用户强调过什么 / 哪个环节易错）' },
          },
          required: ['name', 'description', 'body'],
        },
        async handler(args: { name?: string; description?: string; body?: string; reason?: string }, tctx: { tenantId?: string }) {
          const name = String(args.name ?? '')
            .trim()
            .replace(/[^\w.\u4e00-\u9fa5-]/g, '')
            .slice(0, 60);
          if (!name) return { ok: false, error: 'name 不合法（用小写短横线或中文）' };
          const p = upsert(
            ['模型主动提议'],
            name,
            String(args.description ?? '').slice(0, 300),
            String(args.reason ?? '模型判断值得复用').slice(0, 300),
            String(args.body ?? ''),
            String(args.reason ?? ''),
            undefined,
            tctx?.tenantId ?? 'default',
          );
          return p
            ? { ok: true, data: { id: p.id, name: p.name, status: p.status } }
            : { ok: false, error: '待确认提案已达上限（12 条），请先到技能页处理' };
        },
      },
    });

    ctx.register({
      kind: 'service',
      service: {
        id: 'evolve',
        instance: {
          list: (tenantId?: string) => loadProposals(tenantId),
          toolStats: () => state.toolStats,
          proposeFromFinding,
          /** 采纳：写入 data/skills/<name>/SKILL.md 并标记 accepted（skills 插件 user 源生效） */
          accept(id: string, tenantId = 'default'): { ok: boolean; error?: string; name?: string } {
            const file = proposalFile(id);
            if (!file) return { ok: false, error: '提案 id 非法' };
            if (!existsSync(file)) return { ok: false, error: '提案不存在' };
            const md = readFileSync(file, 'utf-8');
            const fm = parseFrontMatter(md);
            if ((fmString(fm.data, 'tenant-id') || 'default') !== tenantId) return { ok: false, error: '提案不属于当前租户' };
            const name = fmString(fm.data, 'name').replace(/[^\w.\u4e00-\u9fa5-]/g, '');
            if (!name) return { ok: false, error: '提案缺少 name' };
            const userDir = join(ctx.paths.data, 'skills', name);
            if (existsSync(join(userDir, 'SKILL.md'))) return { ok: false, error: `同名技能已存在: ${name}` };
            mkdirSync(userDir, { recursive: true });
            const description = fmString(fm.data, 'description').replace(/\r?\n/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
            writeFileSync(join(userDir, 'SKILL.md'), `---\nname: "${name}"\ndescription: "${description}"\n---\n\n${fm.body}`, 'utf-8');
            const meta = loadProposals(tenantId).find((p) => p.id === id);
            if (meta) {
              meta.status = 'accepted';
              meta.updatedAt = Date.now();
              writeProposal(meta, fm.body);
            }
            skillsSvc()?.invalidateCache?.();
            ctx.bus.emit({ type: 'evolve.accepted', data: { id, name, tenantId }, ts: Date.now() });
            return { ok: true, name };
          },
          reject(id: string, tenantId = 'default'): { ok: boolean; error?: string } {
            const file = proposalFile(id);
            if (!file) return { ok: false, error: '提案 id 非法' };
            if (!existsSync(file)) return { ok: false, error: '提案不存在' };
            const meta = loadProposals(tenantId).find((p) => p.id === id);
            if (!meta) return { ok: false, error: '提案不属于当前租户' };
            if (meta) {
              meta.status = 'rejected';
              meta.updatedAt = Date.now();
              writeProposal(meta, parseFrontMatter(readFileSync(file, 'utf-8')).body);
            }
            return { ok: true };
          },
          remove(id: string, tenantId = 'default'): { ok: boolean } {
            const file = proposalFile(id);
            if (!file) return { ok: false };
            if (!loadProposals(tenantId).some((p) => p.id === id)) return { ok: false };
            rmSync(file, { force: true });
            return { ok: true };
          },
        },
      },
    });

    const pending = loadProposals().filter((p) => p.status === 'pending').length;
    ctx.logger.info(`自进化就绪：${auto ? 'run 结束自动提案' : '自动提案已关闭'}，待确认提案 ${pending} 条（${dir}）`);
  },
} satisfies Plugin;
