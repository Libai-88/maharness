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
 * core 三条专业规则的激活条件集中登记。
 * 它们各自挂在几百行的插件文件里，条件写回插件会让复杂度基线继续恶化；
 * 统一放在 chat 层也便于审计“哪些规则默认不注入”。
 */
const CORE_PERSONA_ACTIVATION: Record<string, PersonaActivation> = {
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

/** 未声明激活条件，或调用方还没有运行上下文时，保持旧行为：始终注入。 */
export function isPersonaActive(persona: { id?: string; activation?: PersonaActivation }, context?: PersonaActivationContext): boolean {
  const activation = persona.activation ?? (persona.id ? CORE_PERSONA_ACTIVATION[persona.id] : undefined);
  if (!activation) return true;
  if (!activation.tools?.length && !activation.toolPrefixes?.length && !activation.keywords?.length) return true;
  if (!context) return true;

  const activeTools = context.activeTools ?? [];
  if (activation.tools?.some((name) => activeTools.includes(name))) return true;
  if (activation.toolPrefixes?.some((prefix) => activeTools.some((name) => name.startsWith(prefix)))) return true;

  const objective = (context.objective ?? '').toLowerCase();
  if (objective && activation.keywords?.some((keyword) => objective.includes(keyword.toLowerCase()))) return true;
  return false;
}
