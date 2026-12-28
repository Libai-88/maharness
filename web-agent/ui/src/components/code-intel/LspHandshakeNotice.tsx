// ui/src/components/code-intel/LspHandshakeNotice.tsx —— 握手 / 命令探测结果展示。
import type { LspHandshakeResponse } from '../../generated/contracts';
import { Notice } from '../settings-common';

export default function LspHandshakeNotice({ result, testId }: { result: LspHandshakeResponse; testId: string }) {
  const caps = result.capabilities.slice(0, 8);
  const capText = caps.length
    ? `${caps.join(', ')}${result.capabilities.length > caps.length ? ` 等 ${result.capabilities.length} 项` : ''}`
    : '无';
  const okText = [
    `握手成功：${result.serverInfo?.name ?? 'language server'}${result.serverInfo?.version ? ` ${result.serverInfo.version}` : ''}`,
    `${result.durationMs}ms`,
    `能力 ${capText}`,
    result.resolvedPath ? `命令路径 ${result.resolvedPath}` : '命令未在 PATH 中定位（若握手成功可能由 shell 解析）',
  ].join(' · ');
  const failText = `握手失败：${result.error ?? '未知错误'} · ${result.durationMs}ms · ${
    result.resolvedPath ? `命令路径 ${result.resolvedPath}` : 'PATH 中未找到该命令'
  }`;
  return (
    <div data-testid={testId}>
      <Notice ok={result.ok}>{result.ok ? okText : failText}</Notice>
    </div>
  );
}
