#!/usr/bin/env node
/**
 * maharness 统一构建入口：
 *   node scripts/build-all.mjs             # 先 Web 端，再桌面端
 *   node scripts/build-all.mjs --web       # 仅 Web 端
 *   node scripts/build-all.mjs --desktop   # 仅桌面端（会先重编 Web 端，确保打进桌面包的是最新前端）
 *
 * 固定构建产物路径（唯一口径）：
 *   Web 端：web-agent/ui/dist/
 *   桌面端：desktop/dist-portable/maharness-desktop-<version>-win-x64/ + .zip + .zip.sha256 + build-info.json
 *   中间产物：desktop/dist/（启动页）、desktop/src-tauri/target/release/（Rust 构建）
 * 注意：仓库根 dist/ 仅用于 benchmarks 基准包，不属于 Web/桌面构建目录，本脚本不会触碰。
 *
 * 每次构建前都会自动清理对应旧产物，并在构建后校验产物来自本次最新源码。
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const repoRoot = path.resolve(import.meta.dirname, "..");
const webAgentRoot = path.join(repoRoot, "web-agent");
const desktopRoot = path.join(repoRoot, "desktop");

function parseModes(argv) {
  const flags = argv.filter((arg) => arg.startsWith("-"));
  const unknown = flags.filter((arg) => !["--web", "--desktop", "--all"].includes(arg));
  if (unknown.length > 0) throw new Error(`未知参数：${unknown.join(" ")}（可用：--web / --desktop / --all）`);
  const web = flags.includes("--web") || flags.includes("--all") || flags.length === 0;
  const desktop = flags.includes("--desktop") || flags.includes("--all") || flags.length === 0;
  return { web, desktop };
}

function buildEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  const localToolchain = [
    path.dirname(process.execPath),
    "D:\\Tools\\cargo\\bin",
    "D:\\Tools\\msys64\\mingw64\\bin",
    "D:\\NodeJS",
    path.join(process.env.SystemRoot || "C:\\Windows", "System32"),
  ].filter((dir) => existsSync(dir));
  // Windows 上 process.env 展开后的键可能是 Path 而不是 PATH，必须沿用原键名，避免丢掉系统目录。
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") || "PATH";
  env[pathKey] = [...new Set([...localToolchain, process.env[pathKey] || ""].filter(Boolean))].join(path.delimiter);
  if (!env.RUSTUP_HOME && existsSync("D:\\Tools\\rustup")) env.RUSTUP_HOME = "D:\\Tools\\rustup";
  if (!env.CARGO_HOME && existsSync("D:\\Tools\\cargo")) env.CARGO_HOME = "D:\\Tools\\cargo";
  return env;
}

function runNpm(label, cwd, args, env) {
  console.log(`\n[build] ${label}`);
  const r = spawnSync("npm", args, {
    cwd,
    env,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${label}失败（退出码 ${r.status}）`);
}

function verifyWebFresh(startedAt) {
  const outDir = path.join(webAgentRoot, "ui", "dist");
  const indexHtml = path.join(outDir, "index.html");
  if (!existsSync(indexHtml)) throw new Error(`Web 构建产物缺失：${indexHtml}`);
  if (statSync(indexHtml).mtimeMs < startedAt - 2000) throw new Error(`Web 构建产物不是本次构建：${indexHtml}`);
  const stale = readdirSync(path.join(webAgentRoot, "ui")).filter((name) => /^(dist_old.*|dist-old.*|dist_ssr|dist-ssr)$/i.test(name));
  if (stale.length > 0) throw new Error(`Web UI 目录仍有旧产物残留：${stale.join(", ")}`);
  console.log(`[build] Web 产物已更新：${outDir}`);
}

function printDesktopSummary() {
  const infoPath = path.join(desktopRoot, "dist-portable", "build-info.json");
  if (!existsSync(infoPath)) throw new Error(`桌面端构建信息缺失：${infoPath}`);
  const info = JSON.parse(readFileSync(infoPath, "utf8"));
  console.log(`[build] 桌面端产物已更新：v${info.version}`);
  console.log(`[build]   便携目录：${path.join(desktopRoot, "dist-portable", info.portableDir)}`);
  console.log(`[build]   压缩包：${path.join(desktopRoot, "dist-portable", info.zip)}`);
  console.log(`[build]   SHA-256：${info.zipSha256}`);
}

const modes = parseModes(process.argv.slice(2));
const env = buildEnv();
if (modes.web) {
  const startedAt = Date.now();
  runNpm("Web 端构建（先清理 web-agent/ui/dist 再重建）", webAgentRoot, ["run", "build"], env);
  verifyWebFresh(startedAt);
}
if (modes.desktop) {
  // 若本次已先构建 Web 端，桌面端直接复用刚生成的 ui/dist，避免重复构建；仅构建桌面端时由 build-desktop 自己重建 Web 端。
  const desktopEnv = modes.web ? buildEnv({ MAHARNESS_SKIP_WEB_BUILD: "1" }) : env;
  runNpm("桌面端构建（清理旧 dist/dist-portable → Tauri → 便携版 + zip + SHA-256）", desktopRoot, ["run", "build:desktop"], desktopEnv);
  printDesktopSummary();
}
console.log(`\n[build] 全部完成${modes.web ? "：Web → web-agent/ui/dist" : ""}${modes.desktop ? "；桌面 → desktop/dist-portable" : ""}`);
