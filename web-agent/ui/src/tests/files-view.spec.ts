import { describe, expect, it } from 'vitest';
import {
  fileKind,
  fileStats,
  fileTypeLabel,
  formatFileSize,
  gitChangeLabel,
  gitChangeTone,
  isMaterialPath,
  pathSegments,
  sortTreeEntries,
  splitMatch,
} from '../files-view';

describe('文件类型与大小', () => {
  it('按扩展名识别文件类型与展示标签', () => {
    expect(fileKind('docs/计划.md')).toBe('markdown');
    expect(fileKind('analysis.py')).toBe('code');
    expect(fileKind('data/MEK.csv')).toBe('data');
    expect(fileKind('报告.PDF')).toBe('document');
    expect(fileKind('figure.png')).toBe('image');
    expect(fileKind('archive.tar.gz')).toBe('archive');
    expect(fileKind('notes.txt')).toBe('text');
    expect(fileKind('README')).toBe('other');
    expect(fileTypeLabel('README.md')).toBe('MD');
    expect(fileTypeLabel('a/b/archive.tar.gz')).toBe('GZ');
    expect(fileTypeLabel('.gitignore')).toBe('FILE');
  });

  it('把字节数格式化为 B / KB / MB', () => {
    expect(formatFileSize(0)).toBe('0 B');
    expect(formatFileSize(-1)).toBe('0 B');
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(1024)).toBe('1.0 KB');
    expect(formatFileSize(15 * 1024)).toBe('15 KB');
    expect(formatFileSize(1024 * 1024)).toBe('1.0 MB');
    expect(formatFileSize(1.5 * 1024 * 1024)).toBe('1.5 MB');
  });

  it('统计行数与字符数', () => {
    expect(fileStats('')).toEqual({ lines: 0, chars: 0 });
    expect(fileStats('a\nb')).toEqual({ lines: 2, chars: 3 });
    expect(fileStats('你好🙂')).toEqual({ lines: 1, chars: 3 });
  });
});

describe('路径与搜索高亮', () => {
  it('拆分 posix 与 Windows 路径', () => {
    expect(pathSegments('outputs/报告.md')).toEqual(['outputs', '报告.md']);
    expect(pathSegments('D:\\DEEPSEEK\\maharness')).toEqual(['D:', 'DEEPSEEK', 'maharness']);
    expect(pathSegments('/')).toEqual([]);
  });

  it('大小写不敏感地切出命中片段', () => {
    expect(splitMatch('MEK_特征_mek.md', 'mek')).toEqual([
      { text: 'MEK', match: true },
      { text: '_特征_', match: false },
      { text: 'mek', match: true },
      { text: '.md', match: false },
    ]);
    expect(splitMatch('报告.md', '  ')).toEqual([{ text: '报告.md', match: false }]);
    expect(splitMatch('报告.md', 'xyz')).toEqual([{ text: '报告.md', match: false }]);
    expect(splitMatch('报告.md', '报告')).toEqual([
      { text: '报告', match: true },
      { text: '.md', match: false },
    ]);
  });
});

describe('目录排序与 Git 状态', () => {
  it('目录优先、同级按自然顺序排序且不修改入参', () => {
    const input = [
      { name: 'file10.md', type: 'file' as const },
      { name: 'file2.md', type: 'file' as const },
      { name: 'zeta', type: 'dir' as const },
      { name: 'alpha', type: 'dir' as const },
    ];
    const sorted = sortTreeEntries(input);
    expect(sorted.map((item) => item.name)).toEqual(['alpha', 'zeta', 'file2.md', 'file10.md']);
    expect(input.map((item) => item.name)).toEqual(['file10.md', 'file2.md', 'zeta', 'alpha']);
  });

  it('翻译 Git 状态并给出克制语义色', () => {
    expect(gitChangeLabel('M')).toBe('修改');
    expect(gitChangeLabel('D')).toBe('删除');
    expect(gitChangeLabel('??')).toBe('未跟踪');
    expect(gitChangeLabel('R')).toBe('重命名');
    expect(gitChangeLabel('X')).toBe('X');
    expect(gitChangeTone('M')).toBe('attention');
    expect(gitChangeTone('A')).toBe('success');
    expect(gitChangeTone('D')).toBe('danger');
    expect(gitChangeTone('??')).toBe('muted');
  });
});

describe('资料预览路径判断', () => {
  it('Office / PDF / CSV / Bib 走资料预览，文本文件走阅读编辑', () => {
    expect(isMaterialPath('论文章节.docx')).toBe(true);
    expect(isMaterialPath('slides.PPTX')).toBe(true);
    expect(isMaterialPath('data/mek.csv')).toBe(true);
    expect(isMaterialPath('refs.bib')).toBe(true);
    expect(isMaterialPath('README.md')).toBe(false);
    expect(isMaterialPath('analysis.py')).toBe(false);
  });
});
