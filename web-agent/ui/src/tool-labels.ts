/** 工具展示标签与活动文案（从 ui/src/types.ts 拆出，Wave 6.6）。 */

export function subagentLabel(name: string, args: unknown): string | null {
  const a = (args ?? {}) as { objective?: string; target?: string; mode?: string };
  if (name === 'run_subagent') {
    const obj = String(a.objective ?? '').trim();
    return obj ? `子代理 · ${obj.slice(0, 12)}${obj.length > 12 ? '…' : ''}` : '子代理';
  }
  if (name === 'run_review') return '独立审查者';
  if (name === 'run_parallel') return '并行小队';
  return null;
}

export function isSubagentTool(name: string): boolean {
  return name === 'run_subagent' || name === 'run_review' || name === 'run_parallel';
}

const TOOL_ACTIVITY_LABELS: Record<string, string> = {
  read_document: '正在读取资料…',
  read_document_content: '正在读取资料…',
  ocr_image: '正在识别文字…',
  ocr_pdf: '正在识别文字…',
  create_document: '正在生成文件…',
  patch_document: '正在修改并另存文件…',
  search_papers: '正在检索文献…',
  verify_reference: '正在核验题录…',
  list_dir: '正在翻文件…',
  glob: '正在翻文件…',
  read_file: '正在细看文件…',
  grep: '正在逐行翻找…',
  web_search: '正在查资料…',
  web_fetch: '正在打开网页…',
  write_file: '正在动笔写…',
  edit_file: '正在动笔写…',
  powershell_execute: '正在敲命令…',
  run_subagent: '正在等帮手干完活…',
  run_review: '审查者正在把关…',
  run_parallel: '小队正在分头行动…',
  remember_fact: '正在翻记忆…',
  recall_facts: '正在翻记忆…',
  list_memory_blocks: '正在翻记忆…',
  list_skills: '正在翻技能手册…',
  get_skill: '正在翻技能手册…',
  get_skill_file: '正在翻技能手册…',
};

export function toolActivityLabel(name: string): string {
  return TOOL_ACTIVITY_LABELS[name] ?? '正在忙…';
}
