/**
 * material-redesign.spec.ts —— 资料预览「引文笺」验收（2026-12-18）
 *
 * 1) 出处条（版式字标 + 路径 + 幽灵下载 / 主引用按钮）、选中读数「已选 N 字」；
 * 2) 连续引文块：左缘类别墨条、块符、同出处连笺 data-cont、三线表、警语边注；
 * 3) 续页进度线 + 继续读取合并；
 * 4) PDF 影印台：页码游标、翻页按钮与画布；
 * 5) 1440 浅 / 深定妆照、axe、reduced-motion、390 错误态与无横向溢出。
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { DocumentBlock, Material } from '../src/material-api';
import { setupTaskPage } from './run-fixture';

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const SHOT_DIR = 'D:/Temp/shared-acceptance-2026-12-18';
mkdirSync(SHOT_DIR, { recursive: true });

const VERSION = 'b'.repeat(64);
const material: Material = {
  id: 'material-1',
  version: VERSION,
  name: '课程资料.docx',
  path: 'imports/material-1/课程资料.docx',
  format: 'docx',
  size: 2048,
  workspace: 'fixture',
  createdAt: 0,
};

type AxeNode = { html: string; failureSummary?: string };
type AxeViolation = { id: string; impact: string | null; nodes: AxeNode[] };

async function axeSerious(page: Page, target: Locator): Promise<AxeViolation[]> {
  await page.addScriptTag({ content: axeSource });
  const element = await target.elementHandle();
  if (!element) throw new Error('axe target missing');
  return page.evaluate(async (node) => {
    const axe = (window as unknown as { axe: { run: (el: Element) => Promise<{ violations: AxeViolation[] }> } }).axe;
    const result = await axe.run(node);
    return result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  }, element);
}

function block(id: string, type: string, text: string, anchor: DocumentBlock['anchor'] & { page?: number }): DocumentBlock {
  return { id, type, text, anchor: { version: VERSION, blockId: id, ...anchor } };
}

const firstPage: DocumentBlock[] = [
  block('b1', 'paragraph', '第一段引文：样本对比结果。', { page: 1 }),
  block('b2', 'paragraph', '第二段引文：延续同一页的讨论。', { page: 1 }),
  {
    ...block('b3', 'table', '', { page: 2 }),
    rows: [
      ['指标', '数值'],
      ['R²', '0.87'],
      ['MEK', '12'],
    ],
  },
];
const secondPage: DocumentBlock[] = [
  block('b4', 'heading', '第二章 结果与讨论', { page: 2 }),
  { ...block('b5', 'paragraph', '公式块', { page: 3 }), formula: 'E = mc²' },
  block('b6', 'listItem', '要点：保留原始分页说明。', {}),
];

function preview(offset: number) {
  if (offset === 0) {
    return {
      format: 'docx',
      version: VERSION,
      editable: true,
      warnings: ['内容预览，不代表原始分页或完整版式'],
      total: 6,
      nextOffset: 3,
      blocks: firstPage,
    };
  }
  return { format: 'docx', version: VERSION, editable: true, warnings: [], total: 6, blocks: secondPage };
}

async function setupMaterialPage(page: Page, theme: 'light' | 'dark' = 'light') {
  await page.addInitScript((value) => {
    localStorage.setItem('maharness-theme', value);
    localStorage.setItem('maharness-brand', 'moss');
  }, theme);
  await setupTaskPage(page);
  await page.route('**/api/materials/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/capabilities'))
      return route.fulfill({
        json: {
          document: true,
          search: true,
          maxBytes: 1,
          maxAttachments: 10,
          ocr: { image: false, pdf: false, status: 'not_configured', config: {} },
        },
      });
    if (url.pathname.endsWith('/preview')) return route.fulfill({ json: preview(Number(url.searchParams.get('offset') ?? 0)) });
    if (url.pathname.endsWith('/content')) return route.fulfill({ body: Buffer.from('fixture'), contentType: 'application/octet-stream' });
    return route.fulfill({ json: material });
  });
}

async function openViewer(page: Page) {
  await page.evaluate(
    ({ id, version }) => {
      location.hash = `material=${id}&version=${version}`;
    },
    { id: material.id, version: VERSION },
  );
  const paper = page.getByTestId('material-viewer');
  await expect(paper).toBeVisible();
  await expect(paper.locator('.mat-block')).toHaveCount(3);
  return paper;
}

test.describe('引文笺 · 资料预览', () => {
  test('1440 浅色：出处条、连笺、三线表、警语、续页与选中读数', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setupMaterialPage(page);
    await page.evaluate(
      ({ id, version }) => {
        location.hash = `material=${id}&version=${version}`;
      },
      { id: material.id, version: VERSION },
    );
    const paper = page.getByTestId('material-viewer');
    await expect(paper.locator('.mat-block')).toHaveCount(3);

    // 外貌作用域与令牌
    expect(await paper.evaluate((el) => getComputedStyle(el).getPropertyValue('--mat-moss').trim())).toBe('#47654b');
    await expect(paper.locator('.mat-format')).toHaveText('内容预览');
    await expect(paper.locator('.mat-path')).toHaveText(material.path);
    await expect(paper.locator('.mat-warn')).toHaveText('内容预览，不代表原始分页或完整版式');

    // 引文块：同出处连笺、类别墨条与块符
    await expect(paper.locator('.mat-block[data-cont="1"]')).toHaveCount(1);
    await expect(paper.locator('.mat-block').nth(0).locator('.mat-block-head')).toContainText('第 1 页');
    await expect(paper.locator('.mat-block').nth(2)).toHaveAttribute('data-kind', 'table');
    await expect(paper.locator('.mat-block').nth(2).locator('.mat-mark')).toHaveText('▦');
    const markWidth = await paper
      .locator('.mat-block')
      .nth(0)
      .evaluate((el) => getComputedStyle(el, '::before').width);
    expect(markWidth).toBe('2px');

    // 续页条：进度 3 / 6 = 50%
    await expect(paper.locator('.mat-more-ratio')).toHaveText('3 / 6');
    await expect(paper.locator('.mat-more-fill')).toHaveAttribute('style', /width:\s*50%/);
    await page.screenshot({ path: path.join(SHOT_DIR, 'material-1440-light.png') });
    await paper.screenshot({ path: path.join(SHOT_DIR, 'material-1440-light-paper.png') });
    const lightViolations = await axeSerious(page, paper);
    expect(lightViolations.map((v) => `${v.id}:${v.nodes.map((n) => n.html).join(' ; ')}`)).toEqual([]);

    // 继续读取 → 合并第二页后不再显示续页条
    await paper.getByRole('button', { name: /继续读取（已显示 3 \/ 6 块）/ }).click();
    await expect(paper.locator('.mat-block')).toHaveCount(6);
    await expect(paper.locator('.mat-more')).toHaveCount(0);
    await expect(paper.locator('.mat-block').nth(3).locator('.mat-mark')).toHaveText('§');
    await expect(paper.locator('.mat-formula')).toHaveText('公式：E = mc² · 显示缓存值');
    await expect(paper.locator('.mat-block').nth(5).locator('.mat-block-head')).toContainText('列表项');

    // 选中读数：在首段内建立选区后出现「已选 N 字」
    const selected = await paper
      .locator('.mat-text')
      .first()
      .evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
        return range.toString().length;
      });
    await expect(paper.locator('.mat-sel')).toHaveText(`已选 ${selected} 字`);
    await page.screenshot({ path: path.join(SHOT_DIR, 'material-1440-light-selected.png') });
    await paper.getByRole('button', { name: '用此文件提问 / 引用选中文字' }).click();
    await expect(page.getByRole('button', { name: '移除附件 课程资料.docx' })).toBeVisible();
  });

  test('PDF 影印台：翻页按钮与页码游标', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setupMaterialPage(page);
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    for (const value of ['First page', 'Second page']) {
      const stream = `BT /F1 18 Tf 20 350 Td (${value}) Tj ET`;
      objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    }
    let pdf = '%PDF-1.4\n';
    const offsets = [0];
    objects.forEach((object, index) => {
      offsets.push(Buffer.byteLength(pdf));
      pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    });
    const start = Buffer.byteLength(pdf);
    pdf += `xref\n0 8\n0000000000 65535 f \n${offsets
      .slice(1)
      .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
      .join('')}trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
    const source = { ...material, name: '原页.pdf', format: 'pdf' };
    await page.route('**/api/materials/**', (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/content')) return route.fulfill({ body: Buffer.from(pdf), contentType: 'application/pdf' });
      if (url.pathname.endsWith('/preview'))
        return route.fulfill({
          json: {
            format: 'pdf',
            version: VERSION,
            warnings: [],
            editable: false,
            total: 1,
            blocks: [{ id: 'page:2', type: 'page', text: 'Second page', anchor: { version: VERSION, blockId: 'page:2', page: 2 } }],
          },
        });
      if (url.pathname.endsWith('/capabilities'))
        return route.fulfill({
          json: {
            document: true,
            search: true,
            maxBytes: 1,
            maxAttachments: 10,
            ocr: { image: false, pdf: false, status: 'not_configured', config: {} },
          },
        });
      return route.fulfill({ json: source });
    });
    await page.evaluate(
      ({ id, version }) => {
        location.hash = `material=${id}&version=${version}&block=page%3A2&page=2`;
      },
      { id: source.id, version: VERSION },
    );
    const previewSection = page.getByLabel('PDF 原页预览');
    await expect(previewSection).toContainText('2 / 2');
    await expect(page.getByLabel('PDF 第 2 页')).toBeVisible();
    const pdfStage = page.locator('.mat-pdf');
    await expect(pdfStage).toBeVisible();
    await expect(page.locator('.mat-pdf-cursor')).toHaveAttribute('style', /left:\s*50%/);
    await expect(page.locator('.mat-format')).toHaveText('PDF 原页');
    await page.screenshot({ path: path.join(SHOT_DIR, 'material-pdf-1440-light.png') });
    await page.getByRole('button', { name: '上一页', exact: true }).click();
    await expect(previewSection).toContainText('1 / 2');
    await expect(page.locator('.mat-pdf-cursor')).toHaveAttribute('style', /left:\s*0%/);
    await expect(page.getByRole('button', { name: '上一页', exact: true })).toBeDisabled();
  });

  test('1440 深色：令牌、axe 与减少动效', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setupMaterialPage(page, 'dark');
    const paper = await openViewer(page);
    expect(await paper.evaluate((el) => getComputedStyle(el).getPropertyValue('--mat-paper').trim())).toBe('#211f1b');
    await page.screenshot({ path: path.join(SHOT_DIR, 'material-1440-dark.png') });
    const violations = await axeSerious(page, paper);
    expect(violations.map((v) => `${v.id}:${v.nodes.map((n) => n.html).join(' ; ')}`)).toEqual([]);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const duration = await paper.locator('.mat-use').evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(duration.split(',').every((value) => value.trim() === '0s')).toBe(true);
  });

  test('390 窄屏：预览失败显示故障笺且无横向溢出', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupMaterialPage(page);
    await page.route('**/api/materials/*/preview?*', (route) =>
      route.fulfill({ status: 409, json: { error: '文件版本已变化，请重新选择文件' } }),
    );
    await page.evaluate(
      ({ id, version }) => {
        location.hash = `material=${id}&version=${version}`;
      },
      { id: material.id, version: VERSION },
    );
    const alert = page.getByTestId('material-viewer').locator('.mat-error');
    await expect(alert).toContainText('文件预览失败');
    await expect(page.getByRole('alert').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: path.join(SHOT_DIR, 'material-390-error.png') });
  });
});
