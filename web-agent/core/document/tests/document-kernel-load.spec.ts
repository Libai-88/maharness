/**
 * 真实 Kernel 加载防回归：document 插件必须通过 plugin.json 权限白名单在真实 Kernel 中加载成功，
 * 并暴露全部文档工具与 service:document。此前单测全部 mock ctx.onLoad，漏掉了 plugin-manifest.ts
 * 的 capability 校验，导致新增工具（edit_pdf_pages / recalc_xlsx / pdf_template）未写入 plugin.json
 * 时整个 document 插件在真实服务端启动即加载失败。
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Kernel } from '../../../kernel';

const WEB_AGENT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const EXPECTED_DOCUMENT_TOOLS = [
  'read_document',
  'ocr_image',
  'ocr_pdf',
  'read_document_content',
  'create_document',
  'patch_document',
  'begin_document_draft',
  'read_document_draft',
  'update_document_draft',
  'finalize_document_draft',
  'validate_documents',
  'edit_pdf_pages',
  'recalc_xlsx',
  'pdf_template',
];

describe('document 插件在真实 Kernel 中加载与能力授权', () => {
  let rootDir = '';
  let kernel: Kernel;

  before(async () => {
    rootDir = mkdtempSync(join(tmpdir(), 'mh-doc-kernel-'));
    const dataDir = join(rootDir, 'data');
    const userPluginsDir = join(rootDir, 'plugins');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(userPluginsDir, { recursive: true });
    writeFileSync(join(rootDir, 'config.json'), JSON.stringify({ sandboxRoot: rootDir }));
    kernel = new Kernel(rootDir, {}, { dataDir, userPluginsDir, corePluginsDir: join(WEB_AGENT_ROOT, 'core') });
    await kernel.plugins.loadAll();
  });

  after(async () => {
    if (kernel) await kernel.stop().catch(() => {});
    if (rootDir) {
      try {
        rmSync(rootDir, { recursive: true, force: true, maxRetries: 5 });
      } catch {
        // Windows 偶发句柄延迟释放不掩盖断言结果
      }
    }
  });

  it('service:document 已注册且全部 14 个文档工具真实进入内核能力表', () => {
    const service = kernel.plugins.resolveService('service:document');
    assert.ok(service, '真实 Kernel 中必须能解析到 service:document（document 插件不得因 capability 越权被拒载）');
    const names = kernel.plugins.capabilities('tool').map(({ tool }) => tool.name);
    const missing = EXPECTED_DOCUMENT_TOOLS.filter((name) => !names.includes(name));
    assert.deepEqual(missing, [], '以下文档工具未进入真实 Kernel 能力表');
  });

  it('plugin.json 的 permissions.tool 与 capabilityIndex 完整覆盖全部 14 个工具', () => {
    const manifest = JSON.parse(readFileSync(join(WEB_AGENT_ROOT, 'core', 'document', 'plugin.json'), 'utf8')) as {
      permissions: { capabilities: { tool: string[] } };
      capabilityIndex: { tools: string[] }[];
    };
    const allowed = [...manifest.permissions.capabilities.tool].sort();
    assert.deepEqual(allowed, [...EXPECTED_DOCUMENT_TOOLS].sort(), 'plugin.json permissions.capabilities.tool 必须与实际工具一致');
    const indexed = [...new Set(manifest.capabilityIndex.flatMap((group) => group.tools))].sort();
    assert.deepEqual(indexed, [...EXPECTED_DOCUMENT_TOOLS].sort(), 'capabilityIndex 必须完整收录所有已注册工具');
  });
});
