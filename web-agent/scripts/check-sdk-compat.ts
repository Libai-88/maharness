#!/usr/bin/env tsx
/** scripts/check-sdk-compat.ts —— 校验 SDK 兼容矩阵与当前服务端/Node 版本是否匹配。 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SDK_API_VERSION, SDK_COMPAT_MATRIX, SDK_MIN_NODE_MAJOR } from '../sdk/compat';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8')) as { version: string };
const nodeMajor = Number(process.versions.node.split('.')[0]);
const [major, minor] = pkg.version.split('.').map(Number);
const issues: string[] = [];
if (nodeMajor < SDK_MIN_NODE_MAJOR) issues.push(`Node ${process.versions.node} < ${SDK_MIN_NODE_MAJOR}`);
if (major !== 0 || minor < 11) issues.push(`server ${pkg.version} 低于 SDK ${SDK_API_VERSION} 支持线 0.11.0`);
console.log(
  JSON.stringify(
    { sdk: SDK_API_VERSION, server: pkg.version, node: process.versions.node, matrix: SDK_COMPAT_MATRIX, ok: issues.length === 0, issues },
    null,
    2,
  ),
);
if (issues.length) process.exit(1);
