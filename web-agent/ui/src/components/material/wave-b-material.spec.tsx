import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Material } from '../../material-api';
import { materialApi } from '../../material-api';
import OcrBuiltinModels from '../settings/OcrBuiltinModels';
import DocxLayoutPreview from './DocxLayoutPreview';
import { buildDocxLayoutSrcDoc, sanitizeDocxCss } from './docx-layout-sanitize';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('docx-preview', () => ({
  renderAsync: vi.fn(async (_data: ArrayBuffer, body: HTMLElement, styles: HTMLElement) => {
    body.innerHTML =
      '<article><h1>红外光谱实验报告</h1><img src="https://tracker.test/beacon.png"><img src="data:image/png;base64,AAAA"><a href="javascript:alert(1)">点我</a></article><script>window.top.location="https://evil"</script>';
    styles.innerHTML =
      '<style>.docx { color: #111; background: url(https://tracker.test/bg.png); } @import "https://tracker.test/x.css";</style>';
  }),
}));

vi.mock('../../material-api', () => ({
  materialApi: {
    blob: vi.fn(async () => new Blob(['fake-docx'])),
    installOcrModels: vi.fn(),
    preview: vi.fn(async () => ({
      version: 'v1',
      format: 'docx',
      blocks: [{ id: 'b1', type: 'paragraph', text: '分块正文', anchor: { version: 'v1', blockId: 'b1' } }],
      total: 1,
      warnings: [],
      editable: true,
    })),
  },
}));

const docxMat: Material = {
  id: 'm-docx',
  version: 'sha256:1',
  name: '报告.docx',
  path: '/imports/报告.docx',
  format: 'docx',
  size: 1024,
  workspace: 'default',
  createdAt: 1,
};

afterEach(() => vi.clearAllMocks());

describe('Wave B DOCX 原版式预览安全清洗', () => {
  test('剥离脚本、外链追踪图片、javascript 链接与远程 CSS 资源，保留内联图片和锚点', () => {
    const srcDoc = buildDocxLayoutSrcDoc(
      '<section><p>正文</p><img src="https://evil.test/t.png"><img src="data:image/png;base64,QQ=="><a href="https://evil.test" target="_blank">外链</a><a href="#note1">脚注</a></section>',
      '@import "https://evil.test/x.css"; .a{background:url("https://evil.test/bg.png")} .b{background:url(data:image/png;base64,QQ==)}',
    );
    expect(srcDoc).not.toContain('https://evil.test');
    expect(srcDoc).not.toContain('target="_blank"');
    expect(srcDoc).toContain('src="data:image/png;base64,QQ=="');
    expect(srcDoc).toContain('href="#note1"');
    expect(srcDoc).toContain('Content-Security-Policy');
    expect(srcDoc).toContain("script-src 'none'");
    expect(sanitizeDocxCss('.a{background:url(#grad)}')).toBe('.a{background:url(#grad)}');
  });

  test('DocxLayoutPreview 在无脚本权限的 sandbox iframe 中渲染清洗后页面', async () => {
    const { container } = render(<DocxLayoutPreview material={docxMat} />);
    const frame = (await screen.findByTitle('DOCX 原版式预览')) as HTMLIFrameElement;
    expect(frame.getAttribute('sandbox')).toBe('allow-same-origin');
    expect(frame.getAttribute('sandbox')).not.toContain('allow-scripts');
    expect(frame.getAttribute('srcdoc') ?? '').toContain('红外光谱实验报告');
    expect(frame.getAttribute('srcdoc') ?? '').not.toContain('https://tracker.test');
    expect(materialApi.blob).toHaveBeenCalledWith(docxMat);
    expect(container.querySelector('script')).toBeNull();
  });
});

describe('Wave B 内置 OCR 设置卡片', () => {
  test('一键下载调用安装接口并刷新状态，本地目录导入传递 sourceDir，失败展示错误', async () => {
    const installedCap = {
      document: true,
      search: false,
      maxBytes: 1,
      maxAttachments: 5,
      ocr: {
        image: true,
        pdf: true,
        status: 'ready',
        builtin: { installed: true, modelDir: 'D:/data/ocr-models' },
        config: {},
      },
    };
    const onRefresh = vi.fn(async () => {});
    (materialApi.installOcrModels as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ ok: true, status: { installed: true, modelDir: 'D:/data/ocr-models' } })
      .mockRejectedValueOnce(new Error('SHA-256 不匹配'))
      .mockResolvedValueOnce({ ok: true, status: { installed: true, modelDir: 'D:/models' } });

    const { rerender } = render(<OcrBuiltinModels onRefresh={onRefresh} />);
    expect(screen.getByText('未安装')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /一键下载内置模型/ }));
    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
    expect(materialApi.installOcrModels).toHaveBeenNthCalledWith(1, undefined);

    rerender(<OcrBuiltinModels state={installedCap} onRefresh={onRefresh} />);
    expect(screen.getByText('已就绪')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '校验并补全模型' }));
    await screen.findByRole('alert');
    expect(screen.getByRole('alert').textContent).toContain('SHA-256 不匹配');

    fireEvent.change(screen.getByLabelText('本地模型目录'), { target: { value: 'D:/offline-models' } });
    fireEvent.click(screen.getByRole('button', { name: '从本地导入' }));
    await waitFor(() => expect(materialApi.installOcrModels).toHaveBeenLastCalledWith('D:/offline-models'));
  });
});
