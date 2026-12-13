/**
 * MCP stdio 启动计划（缺陷 B18：Windows 上 npx 是 .cmd 垫片）。
 *
 * 该模块只处理“怎么启动进程”，不碰连接与协议；taskkill 参数也放在这里，
 * 让 Windows 进程树回收逻辑与 spawn 计划保持同一处维护。
 */

/** cmd.exe / CreateProcess 层的参数引号：含空格或命令分隔符的参数必须整体加引号，
 *  内部双引号按 CreateProcess 语义转义（`\"`）。 */
function quoteCmdArg(s: string): string {
  return /["\s&|^<>)]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s;
}

export interface SpawnPlan {
  file: string;
  args: string[];
  shell: boolean;
}

/**
 * win32 下杀进程树所需的 taskkill 参数；非 win32 或无 pid → null（维持 proc.kill() 现状）。
 * 与 core/powershell/index.ts 超时回收用的是同一做法：`npx`→`node` 的孙进程不随父退出。
 * 导出仅为可测性（测试不真实 spawn）。
 */
export function taskkillArgs(platform: NodeJS.Platform | string, pid: number | undefined): string[] | null {
  if (platform !== 'win32' || !pid || pid <= 0) return null;
  return ['/PID', String(pid), '/T', '/F'];
}

/** 决定如何 spawn 一个 stdio MCP server（缺陷 B18）。
 *
 * 真实故障：Windows 上 `npx` / `npm` / `yarn` 都是 `.cmd` 垫片，而 Node 自 CVE-2024-27980
 * 起**禁止不带 shell 启动 .bat/.cmd**——实测 `spawn('npx')` → ENOENT（PATH 上只有 .cmd 没有
 * .exe）、`spawn('npx.cmd')` → EINVAL。于是 `config.example.json` 里推荐的
 * `npx -y @modelcontextprotocol/server-filesystem` 在 Windows 上**根本起不来**，
 * 报错还只是笼统一句"进程启动失败"。
 *
 * 对策：Windows 上非 `.exe` 的命令一律经 cmd.exe 解析（`shell:true`），且由我们**自己**
 * 组装命令行（args 传空数组）——不把用户参数交给 Node 去拼，引号规则可控。
 * 安全边界：命令行内容全部来自用户自己写的 `mcp.servers` 配置（非模型可控），
 * 因此不构成注入面；配置他人 server 的命令本身就是一个"允许它在你机器上跑"的决定。 */
export function buildSpawnPlan(cmd: string, args: string[], platform: NodeJS.Platform = process.platform): SpawnPlan {
  if (platform !== 'win32') return { file: cmd, args, shell: false };
  if (/\.exe$/i.test(cmd)) return { file: cmd, args, shell: false };
  return { file: [cmd, ...args].map(quoteCmdArg).join(' '), args: [], shell: true };
}
