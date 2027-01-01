#!/usr/bin/env node
/**
 * .release/sign-release.mjs —— 桌面安装包独立发布签名 CLI。
 *
 * 用法：
 *   node .release/sign-release.mjs keygen
 *   node .release/sign-release.mjs sign <file> [--key <base64>] [--out <sigPath>] [--timestamp <unix>]
 *   node .release/sign-release.mjs verify <file> <sigFile> --public-key <base64>
 *
 * 私钥也可经环境变量 MAHARNESS_RELEASE_SIGNING_KEY 提供（CI Secret）。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateSigningKeyPair, signContent, verifyContent } from './lib/minisign.mjs';

function parseArgs(argv) {
  const args = { positional: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      args.positional.push(token);
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`参数缺少值：${token}`);
    i += 1;
    if (token === '--key') args.key = value;
    else if (token === '--out') args.out = value;
    else if (token === '--public-key') args.publicKey = value;
    else if (token === '--timestamp') args.timestamp = Number(value);
    else throw new Error(`未知参数：${token}`);
  }
  return args;
}

export function runCli(argv) {
  const args = parseArgs(argv);
  const [command, ...rest] = args.positional;
  if (command === 'keygen') {
    console.log(JSON.stringify(generateSigningKeyPair(), null, 2));
    return;
  }
  if (command === 'sign') {
    const [file] = rest;
    const key = args.key || process.env.MAHARNESS_RELEASE_SIGNING_KEY || '';
    if (!file) throw new Error('用法：sign <file>');
    if (!key) throw new Error('缺少签名私钥（--key 或 MAHARNESS_RELEASE_SIGNING_KEY）');
    const content = readFileSync(file);
    const signature = signContent(content, key, {
      fileName: basename(file),
      ...(Number.isFinite(args.timestamp) ? { timestamp: args.timestamp } : {}),
    });
    const out = args.out || `${file}.sig`;
    writeFileSync(out, signature, 'utf8');
    console.log(`已签名 ${file} -> ${out}`);
    return;
  }
  if (command === 'verify') {
    const [file, sigFile] = rest;
    if (!file || !sigFile || !args.publicKey) throw new Error('用法：verify <file> <sigFile> --public-key <base64>');
    const result = verifyContent(readFileSync(file), readFileSync(sigFile, 'utf8'), args.publicKey);
    if (!result.ok) {
      console.error(`签名校验失败：${result.reason}`);
      process.exit(1);
    }
    console.log(`签名校验通过：${result.trustedComment}`);
    return;
  }
  throw new Error(`未知命令：${command ?? '(空)'}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2));
}
