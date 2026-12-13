/**
 * 浏览器侧的控制序列兜底。服务端已在 PowerShell 输出与 SSE 写入时清洗；
 * 这里覆盖历史 API / 旧 trace 里已经落库的脏数据。
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: 清洗对象就是终端控制序列
const OSC = /\u001b\][\s\S]*?(?:\u0007|\u001b\\|$)/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: 清洗对象就是终端控制序列
const DCS = /\u001b[P^_][\s\S]*?(?:\u001b\\|$)/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: 清洗对象就是终端控制序列
const CSI = /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: 清洗对象就是终端控制序列
const CHARSET = /\u001b[()#][0-9A-Za-z]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: 清洗对象就是终端控制序列
const ESC = /\u001b[@-_]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: 清洗对象就是终端控制序列
const C0 = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u0080-\u009f]/g;

export function stripTerminalControls(input: string): string {
  if (!input) return input;
  return input
    .replace(/\r\n?/g, '\n')
    .replace(OSC, '')
    .replace(DCS, '')
    .replace(CSI, '')
    .replace(CHARSET, '')
    .replace(ESC, '')
    .replace(C0, '');
}
