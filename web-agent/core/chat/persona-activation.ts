export interface PersonaActivation {
  tools?: string[];
  toolPrefixes?: string[];
  keywords?: string[];
}

export interface PersonaActivationContext {
  objective?: string;
  activeTools?: readonly string[];
}

/**
 * 功能型 persona 的激活条件集中登记。
 * 它们各自挂在几百行的插件文件里，条件写回插件会让复杂度基线继续恶化；
 * 统一放在 chat 层也便于审计“哪些规则默认不注入”。
 *
 * 原则：只有跨任务必须的运行时规则常驻；插件功能规则跟随任务关键词或该工具
 * 真正进入工具面后再注入。这样默认首轮不会为未启用的能力付 token。
 */
const CORE_PERSONA_ACTIVATION: Record<string, PersonaActivation> = {
  'academic-routing': {
    keywords: [
      '论文',
      '文献',
      '学术',
      '综述',
      '审稿',
      '投稿',
      '参考文献',
      '这篇文章',
      'paper',
      'arxiv',
      'doi',
      'literature',
      'survey',
      'citation',
      'academic',
    ],
  },
  'self-extend-rules': {
    tools: ['create_plugin', 'plugin_status', 'propose_skill'],
    keywords: ['插件', '技能', '沉淀', '复用', 'plugin', 'skill'],
  },
  'evolve-rules': {
    tools: ['propose_skill'],
    keywords: ['进化', '沉淀', '提案', '复盘', 'evolve', 'proposal'],
  },
  'personal-items-rules': {
    toolPrefixes: ['item_'],
    keywords: ['记下', '记一下', '帮我记', '安排', '改期', '日程', '提醒', '个人事项', '待办事项'],
  },
  'subagent-rules': {
    tools: ['run_subagent', 'run_review'],
    keywords: ['子代理', '子 agent', '多代理', '委派', '分工', 'subagent', 'delegate'],
  },
  'search-rules': {
    tools: ['web_search', 'web_fetch', 'web_crawl'],
    keywords: ['搜索', '搜一下', '联网', '查一下', '最新', '网页', '资料', 'web search', 'web_search'],
  },
  'parallel-rules': {
    tools: ['run_parallel'],
    keywords: ['并行', '同时', '多任务', 'parallel'],
  },
  'todo-rules': {
    tools: ['todo_add', 'todo_update', 'todo_list'],
    keywords: ['待办', 'todo', '任务清单', '清单'],
  },
  'blackboard-rules': {
    tools: ['blackboard_put', 'blackboard_get', 'blackboard_list', 'blackboard_delete'],
    keywords: ['黑板', '共享', '协作', 'blackboard'],
  },
  'workbench-rules': {
    toolPrefixes: ['item_', 'workbench_'],
    keywords: ['工作台', '个人事项', '待办', '安排', '日程', '笔记', '日记'],
  },
  'document-rules': {
    tools: [
      'read_document',
      'read_document_content',
      'ocr_image',
      'ocr_pdf',
      'create_document',
      'patch_document',
      'begin_document_draft',
      'read_document_draft',
      'update_document_draft',
      'finalize_document_draft',
    ],
    keywords: ['PDF', 'DOCX', 'XLSX', 'CSV', 'PPTX', 'Word', 'Excel', 'PPT', '文档', '表格', '幻灯片', 'OCR', '扫描件', '附件'],
  },
  'mcp-rules': {
    tools: ['mcp_status', 'mcp_reconnect', 'mcp_registry_search', 'mcp_registry_install'],
    toolPrefixes: ['mcp_'],
    keywords: ['MCP', 'MCP server', '外部工具'],
  },
  'vision-rules': {
    tools: ['read_image', 'analyze_image'],
    keywords: ['图片', '图像', '截图', '照片', '看图', '视觉', 'OCR', '扫描件'],
  },
};

/** 是否声明了条件激活（工具/关键词）——常驻人设不随任务变化，可进入稳定头。 */
export function isConditionalPersona(persona: { id?: string; activation?: PersonaActivation }): boolean {
  const activation = persona.activation ?? (persona.id ? CORE_PERSONA_ACTIVATION[persona.id] : undefined);
  return Boolean(activation && (activation.tools?.length || activation.toolPrefixes?.length || activation.keywords?.length));
}

/** 未声明激活条件，或调用方还没有运行上下文时，保持旧行为：始终注入。 */
export function isPersonaActive(persona: { id?: string; activation?: PersonaActivation }, context?: PersonaActivationContext): boolean {
  if (!isConditionalPersona(persona)) return true;
  const activation = persona.activation ?? (persona.id ? CORE_PERSONA_ACTIVATION[persona.id] : undefined);
  if (!activation) return true;
  if (!context) return true;

  const activeTools = context.activeTools ?? [];
  if (activation.tools?.some((name) => activeTools.includes(name))) return true;
  if (activation.toolPrefixes?.some((prefix) => activeTools.some((name) => name.startsWith(prefix)))) return true;

  const objective = (context.objective ?? '').toLowerCase();
  if (objective && activation.keywords?.some((keyword) => objective.includes(keyword.toLowerCase()))) return true;
  return false;
}
