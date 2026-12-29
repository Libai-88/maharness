import DOMPurify from 'dompurify';

/** 剥离 CSS 中的远程 @import 与非 data: 图片/字体 url()，防止预览时向外发起请求。 */
export function sanitizeDocxCss(css: string): string {
  const withoutImports = css.replace(/@import\s+[^;]+;?/gi, '');
  return withoutImports.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (_match, _q, url: string) => {
    const value = url.trim();
    return value.startsWith('data:') || value.startsWith('#') ? `url(${value})` : 'none';
  });
}

const FORBID_TAGS = ['script', 'iframe', 'object', 'embed', 'link', 'meta', 'form', 'input', 'button', 'base'];

/**
 * 将 docx-preview 渲染出的 HTML 与 CSS 清洗为可放进 sandbox iframe 的 srcDoc。
 * 仅放行内联 data: 图片、内部锚点跳转与内联样式，并通过 CSP 彻底禁用脚本/外网连接。
 */
export function buildDocxLayoutSrcDoc(rawHtml: string, rawCss: string): string {
  const cleanBody = DOMPurify.sanitize(rawHtml, {
    USE_PROFILES: { html: true },
    FORBID_TAGS,
    FORBID_ATTR: ['srcset', 'style-src', 'ping', 'formaction'],
  });
  const doc = new DOMParser().parseFromString(`<div>${cleanBody}</div>`, 'text/html');
  for (const img of Array.from(doc.querySelectorAll('img'))) {
    const src = img.getAttribute('src') ?? '';
    if (!src.startsWith('data:image/') && !src.startsWith('blob:')) img.removeAttribute('src');
  }
  for (const a of Array.from(doc.querySelectorAll('a'))) {
    const href = a.getAttribute('href') ?? '';
    if (!href.startsWith('#')) a.removeAttribute('href');
    a.removeAttribute('target');
  }
  const css = sanitizeDocxCss(rawCss);
  const safeInner = doc.body.firstElementChild?.innerHTML ?? '';
  const csp =
    "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; script-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'";
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${csp}">`,
    `<style>${css}</style>`,
    '<style>html,body{margin:0;padding:0;background:#f4f4f5;} .docx-wrapper{background:#f4f4f5!important;padding:12px!important;} a[href]{color:#1d4ed8;}</style>',
    `</head><body>${safeInner}</body></html>`,
  ].join('');
}
