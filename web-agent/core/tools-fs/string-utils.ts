/** 纯字符串与 EOL/正则辅助函数（从 fssearch.ts 拆出，Wave 6.6）。 */

function isValidRegex(src: string): boolean {
  try {
    new RegExp(src);
    return true;
  } catch {
    return false;
  }
}

function countOccurrences(hay: string, needle: string): number {
  if (!needle) return 0;
  let n = 0;
  let i = hay.indexOf(needle);
  while (i !== -1) {
    n++;
    i = hay.indexOf(needle, i + needle.length);
  }
  return n;
}

function detectEol(text: string): '\n' | '\r\n' {
  const lf = text.indexOf('\n');
  if (lf === -1) return '\n';
  return lf > 0 && text[lf - 1] === '\r' ? '\r\n' : '\n';
}

function convertEol(s: string, eol: '\n' | '\r\n'): string {
  const lf = s.replace(/\r\n/g, '\n');
  return eol === '\n' ? lf : lf.replace(/\n/g, '\r\n');
}

export { isValidRegex, countOccurrences, detectEol, convertEol };
