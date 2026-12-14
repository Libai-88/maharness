/**
 * core/tools-fs/index.ts —— 文件与检索工具插件
 * 工具：list_dir / read_file / write_file / edit_file / delete_file / glob / grep。
 * Windows 原生：路径沙箱（大小写不敏感防穿越）、编码自动识别（UTF-8/UTF-16/GBK）、二进制防护。
 * 安全：内核硬保护（kernel/、core/chat/ 禁写，C-R4）；密钥黑名单（.env、data/ 禁读，C-S4/H10）；
 *      写类工具审批由执行器侧 assessApproval 动态判定（默认沙箱内免审批，tools.writeRequiresApproval=true 可恢复强制审批）；
 *      config.json 与项目规则文件（AGENTS/CLAUDE/.maharness/rules）写入始终需要审批。
 * 缓存：读类工具按「路径 + mtime + size + 参数」做 L2；写/编辑/删除成功后清空文件类读缓存并失效会话 L1。
 */
import type { Plugin } from '../../kernel/plugin-api';
import { createWritePolicy } from './write-policy';
import { readTools } from './read-tools';
import { writeTools } from './write-tools';

export { runRipgrep, type RgOut } from './ripgrep';
export { resolveInSandbox, isProtectedWritePath, isDeniedReadPath, readTextSmart } from '../../kernel/core-sdk/content';
export type { ReadResult } from '../../kernel/core-sdk/content';

export default {
  id: 'tools-fs',
  name: '文件工具',
  version: '0.2.0',
  onLoad(ctx) {
    const policy = createWritePolicy(ctx);

    ctx.register({
      kind: 'persona',
      persona: {
        id: 'tools-fs-rules',
        name: '文件工具使用规则',
        description: '约束 LLM 正确使用文件与检索工具',
        priority: 10,
        content: [
          '文件与检索工具使用规则：',
          '路径相对沙箱根目录；找文件用 glob，找代码用 grep；编辑前先 read_file 获取准确文本，局部修改优先 edit_file。',
          '不要读取 .env、密钥等敏感内容，除非用户明确要求。',
        ].join('\n'),
      },
    });

    for (const tool of readTools(ctx.paths.root)) ctx.register({ kind: 'tool', tool });
    for (const tool of writeTools(ctx.paths.root, policy)) ctx.register({ kind: 'tool', tool });

    ctx.logger.info(
      '工具就绪: list_dir / read_file / glob / grep / write_file / edit_file / delete_file（沙箱内；普通写默认免审批，.env/data/config/规则写入需批准，kernel/ 与 core/chat/ 硬拒）',
    );
  },
} satisfies Plugin;
