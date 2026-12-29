/**
 * core/document/csv.ts —— CSV 读写的最小实现。
 *
 * 只处理引号转义与 CRLF/LF 两种行尾；Excel 兼容靠 UTF-8 BOM 与全字段加引号。
 * 与 xlsx/docx/pptx 解析无关，因此从 formats.ts 拆出，便于单独测与复用。
 */
const MAX_ROWS = 100_000;

function assertRowCount(rows: string[][]) {
  if (rows.length > MAX_ROWS) throw new Error('CSV 行数超限');
}

export function csvRows(text: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [],
    value = '',
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        value += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && (c === delimiter || c === '\n' || c === '\r')) {
      row.push(value);
      value = '';
      if (c !== delimiter) {
        rows.push(row);
        row = [];
        if (c === '\r' && text[i + 1] === '\n') i++;
      }
    } else value += c;
    assertRowCount(rows);
  }
  if (quoted) throw new Error('CSV 引号未闭合');
  if (value || row.length) {
    row.push(value);
    rows.push(row);
  }
  return rows;
}

export function toCsv(rows: (string | number | boolean | null)[][]) {
  return '\ufeff' + rows.map((row) => row.map((value) => `"${String(value ?? '').replaceAll('"', '""')}"`).join(',')).join('\r\n');
}
