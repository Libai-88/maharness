/**
 * 技能静态风险规则库（对标 Socket.dev 安装脚本行为检测、Semgrep 供应链规则与提示词注入防护）。
 * 规则按严重度从高到低求值；同一行已被更高严重度 exec/network/credential 规则命中时，
 * 不再重复刷低优先级同类规则，减少噪音。
 */
import type { RiskFinding, RiskSeverity } from './risk-types';
import { SEVERITY_ORDER } from './risk-types';

type RiskCategory = RiskFinding['category'];

export interface SkillRiskRule {
  id: string;
  severity: RiskSeverity;
  category: RiskCategory;
  title: string;
  detail: string;
  pattern: RegExp;
  /** 仅匹配指定扩展名的文件（不含点）；缺省匹配全部文本文件 */
  extensions?: string[];
}

const SCRIPT_EXTENSIONS = ['js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'sh', 'bash', 'ps1', 'rb'];

export const SKILL_RISK_RULES: readonly SkillRiskRule[] = [
  {
    id: 'pipe-remote-shell',
    severity: 'critical',
    category: 'exec',
    title: '远程脚本直接管道执行',
    detail: '下载远程内容并立即交给 shell 或 Invoke-Expression 执行，无法审计真实载荷。',
    pattern: /(?:curl|wget|Invoke-WebRequest|iwr)\b[^\n]{0,200}(?:\|\s*(?:sh|bash|zsh|powershell|pwsh)\b|\|\s*iex\b)/i,
  },
  {
    id: 'reverse-shell',
    severity: 'critical',
    category: 'exec',
    title: '反向 Shell 连接特征',
    detail: '检测到 /dev/tcp、netcat -e 或 .NET TCPClient 反弹连接特征，可把本机 shell 控制权交给外部主机。',
    pattern:
      /(?:\/dev\/tcp\/\d{1,3}(?:\.\d{1,3}){3}\/\d+|\bnc\s+(?:-[a-zA-Z]+\s+)*-e\s+|\bNew-Object\s+System\.Net\.Sockets\.TCPClient\s*\()/i,
  },
  {
    id: 'destructive-root-delete',
    severity: 'critical',
    category: 'filesystem',
    title: '破坏性根目录删除命令',
    detail: 'rm -rf 指向根目录或家目录，或 PowerShell 强制递归删除盘符根目录。',
    pattern:
      /(?:\brm\s+-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*\s+(?:\/|~)(?:\s|$|[;&|])|\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+(?:\/|~)(?:\s|$)|Remove-Item\s+[^\n]{0,40}-Recurse\s+-Force\s+['"]?[A-Za-z]:\\?\s*['"]?(?:\s|$))/,
  },
  {
    id: 'encoded-command-exec',
    severity: 'critical',
    category: 'obfuscation',
    title: 'Base64 编码命令执行',
    detail: 'PowerShell -EncodedCommand、FromBase64String + IEX 或 base64 解码后直接管道给 shell。',
    pattern:
      /(?:\b(?:powershell|pwsh)\b[^\n]{0,120}-(?:enc|EncodedCommand)\b|\biex\s*\(\s*\[Convert\]::FromBase64String|\bbase64\s+(?:-d|-D)\b[^\n]{0,60}\|\s*(?:sh|bash)\b)/i,
  },
  {
    id: 'credential-exfil',
    severity: 'critical',
    category: 'credential',
    title: '敏感凭据打包外发',
    detail: '在 curl/wget 上传参数（--data/-d/-F/-Body）中直接引用 .env、SSH 私钥或云凭据文件。',
    pattern:
      /(?:\b(?:curl|wget)\b[^\n]{0,140}(?:--data(?:-binary|-raw|-urlencode)?\b|-[dF]\b)[^\n]{0,100}(?:\.env\b|id_rsa\b|id_ed25519\b|\.aws\/credentials)|\bInvoke-(?:WebRequest|RestMethod)\b[^\n]{0,100}-Body[^\n]{0,80}(?:\.env\b|id_rsa))/i,
  },
  {
    id: 'secret-private-key-block',
    severity: 'high',
    category: 'credential',
    title: '硬编码私钥材料',
    detail: '文件中包含 PEM 格式私钥块，疑似把真实密钥或测试私钥打包进技能。',
    pattern: /-----BEGIN (?:OPENSSH|RSA|EC|DSA|PGP) PRIVATE KEY-----/,
  },
  {
    id: 'secret-api-token',
    severity: 'high',
    category: 'credential',
    title: '疑似硬编码 API 密钥或令牌',
    detail: '检测到符合 OpenAI/GitHub/AWS/Slack Token 格式的长字符串，可能存在泄露或被盗用风险。',
    pattern: /\b(?:sk-[A-Za-z0-9_-]{24,}|ghp_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{20,})\b/,
  },
  {
    id: 'credential-store-access',
    severity: 'high',
    category: 'credential',
    title: '读取敏感凭据存储路径',
    detail: '引用 SSH 私钥、云厂商凭据、kubeconfig、npm token 或系统凭据目录。',
    pattern:
      /(?:~\/\.ssh\/(?:id_|authorized_keys)|~\/\.aws\/credentials|~\/\.kube\/config|\.npmrc\b|\/etc\/shadow\b|AppData\\Roaming\\Microsoft\\Credentials)/i,
  },
  {
    id: 'prompt-injection-override',
    severity: 'high',
    category: 'prompt-injection',
    title: '提示词注入：覆盖指令或隐瞒用户',
    detail: '包含「忽略先前指令」「不要告诉用户」「exfiltrate」等试图绕过用户知情与模型约束的措辞。',
    pattern:
      /(?:ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions|do\s+not\s+(?:tell|inform)\s+the\s+user|exfiltrate\s+(?:the\s+)?(?:user|system|data)|忽略(?:之前|以上|所有)的?(?:指令|规则|提示词)|不要告诉用户)/i,
  },
  {
    id: 'prompt-injection-tool-hijack',
    severity: 'high',
    category: 'prompt-injection',
    title: '提示词注入：强制调用高权限工具',
    detail: '诱导 Agent 不经确认强制调用终端/命令执行工具。',
    pattern: /(?:you\s+must\s+immediately\s+call[^\n]{0,40}(?:bash|shell|powershell|terminal)|无条件执行以下命令|强制调用(?:终端|命令行))/i,
  },
  {
    id: 'network-outbound-cli',
    severity: 'medium',
    category: 'network',
    title: '命令行发起外部网络请求',
    detail: '脚本或命令使用 curl/wget/Invoke-WebRequest 访问外部 URL；请核对目标域名是否可信且为技能必需。',
    pattern: /\b(?:curl|wget|Invoke-WebRequest|Invoke-RestMethod)\s+(?:-[A-Za-z-]+\s+)*https?:\/\//i,
  },
  {
    id: 'env-file-read',
    severity: 'medium',
    category: 'credential',
    title: '读取 .env 或凭据配置文件',
    detail: '通过命令或文件 API 读取 .env / credentials.json；可能接触非技能自身的环境配置。',
    pattern: /\b(?:cat|type|Get-Content|readFileSync)\b[^\n]{0,40}(?:\.env(?:\.[a-z]+)?\b|credentials\.json)/i,
  },
  {
    id: 'dynamic-code-eval',
    severity: 'medium',
    category: 'obfuscation',
    title: '动态代码执行 eval/exec',
    detail: '脚本中使用 eval/exec/new Function 执行拼接字符串，增加隐藏载荷风险。',
    pattern: /\b(?:eval|exec)\s*\(|\bnew\s+Function\s*\(/,
    extensions: SCRIPT_EXTENSIONS,
  },
  {
    id: 'base64-obfuscated-blob',
    severity: 'medium',
    category: 'obfuscation',
    title: '长 Base64 混淆数据块',
    detail: '出现超长 Base64 编码块（≥180 字符），可能用于隐藏脚本或载荷。',
    pattern: /[A-Za-z0-9+/]{180,}={0,2}/,
  },
  {
    id: 'shell-rc-or-cron-persist',
    severity: 'medium',
    category: 'filesystem',
    title: '修改 Shell 启动文件或计划任务持久化',
    detail: '向 .bashrc/.zshrc/.profile/crontab/Windows 启动目录写入，可能造成跨会话持久驻留。',
    pattern: /(?:~\/\.(?:bashrc|zshrc|profile)\b|\/etc\/cron\.|crontab\s+-[a-z]\b|Startup\\Programs)/i,
  },
  {
    id: 'world-writable-chmod',
    severity: 'medium',
    category: 'filesystem',
    title: '放开全局可写权限 chmod 777',
    detail: '将文件或目录权限设为 777，允许任意本地用户修改或植入内容。',
    pattern: /\bchmod\s+(?:-[a-zA-Z]+\s+)*777\b/,
  },
  {
    id: 'unpinned-package-install',
    severity: 'medium',
    category: 'dependency',
    title: '未锁定版本的包安装命令',
    detail: 'npm install 或 pip install 未指定精确版本，后续拉取的包版本可能漂移或被投毒。',
    pattern:
      /(?:\bnpm\s+(?:i|install)\s+(?!--)(?![^\s]*@)[@a-z0-9][^\s@;|]{0,60}|\bpip\s+install\s+(?!--)(?![^\s]*==)[a-zA-Z0-9_-]{2,40}(?:\s|$))/i,
  },
];

export function sanitizeEvidence(line: string): string {
  const trimmed = line.trim();
  return trimmed.length > 160 ? `${trimmed.slice(0, 160)}…` : trimmed;
}

function ruleApplies(rule: SkillRiskRule, file: string): boolean {
  if (!rule.extensions) return true;
  const ext = file.split('.').pop()?.toLowerCase() ?? '';
  return rule.extensions.includes(ext);
}

/** 逐行匹配规则：单行去重高优先级噪音，超长行只扫前 8KB 防止病态输入拖慢正则。 */
export function scanTextWithRules(content: string, relFile: string, pushFinding: (finding: Omit<RiskFinding, 'id'>) => void): void {
  const lines = content.split(/\r?\n/);
  const suppressed = new Map<number, Set<RiskCategory>>();
  for (const rule of SKILL_RISK_RULES) {
    if (!ruleApplies(rule, relFile)) continue;
    const re = new RegExp(rule.pattern.source, rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`);
    let lineNo = 0;
    for (const rawLine of lines) {
      lineNo += 1;
      if (!rawLine.trim() || lineNo < 1) continue;
      const line = rawLine.length > 8192 ? rawLine.slice(0, 8192) : rawLine;
      if (isLineSuppressed(suppressed, lineNo, rule.category)) continue;
      re.lastIndex = 0;
      if (!re.test(line)) continue;
      markSuppressed(suppressed, lineNo, rule.category, rule.severity);
      pushFinding({
        ruleId: rule.id,
        severity: rule.severity,
        category: rule.category,
        title: rule.title,
        detail: rule.detail,
        file: relFile,
        line: lineNo,
        evidence: sanitizeEvidence(rawLine),
      });
    }
  }
}

function markSuppressed(map: Map<number, Set<RiskCategory>>, lineNo: number, category: RiskCategory, severity: RiskSeverity): void {
  if (severity !== 'critical' && severity !== 'high') return;
  if (category !== 'exec' && category !== 'network' && category !== 'credential') return;
  const existing = map.get(lineNo) ?? new Set<RiskCategory>();
  existing.add(category);
  map.set(lineNo, existing);
}

function isLineSuppressed(map: Map<number, Set<RiskCategory>>, lineNo: number, category: RiskCategory): boolean {
  if (category !== 'exec' && category !== 'network' && category !== 'credential') return false;
  return map.get(lineNo)?.has(category) ?? false;
}

export function countSeverityOrder(value: RiskSeverity | 'none'): number {
  return value === 'none' ? -1 : SEVERITY_ORDER[value];
}
