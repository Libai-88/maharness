/**
 * 桌面端唯一推荐构建入口（桌面壳 + 启动页 + 便携版组装一次完成）。
 *
 * 流程：
 *   1. 清理旧构建产物：desktop/dist、desktop/dist-portable、target/release/bundle
 *   2. 运行 Tauri release 构建（自动执行启动页 vite build，--no-bundle 不生成内置 bundle）
 *   3. 运行 stage-portable.mjs：重新清空 dist-portable，组装便携目录、zip、.sha256、build-info.json
 *   4. 运行 package-nsis.mjs：基于便携目录生成 NSIS 安装包 + .sha256 并回写 build-info.json
 *   5. 复核唯一产物目录只保留本次最新版本，且版本号与 desktop/package.json 一致
 *
 * 唯一交付目录：desktop/dist-portable/
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const desktopRoot = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(desktopRoot, "..");
const webAgentRoot = path.join(repoRoot, "web-agent");
const pkg = JSON.parse(readFileSync(path.join(desktopRoot, "package.json"), "utf8"));
const version = pkg.version;
const distDir = path.join(desktopRoot, "dist");
const portableRoot = path.join(desktopRoot, "dist-portable");
const releaseDir = path.join(desktopRoot, "src-tauri", "target", "release");
const bundleDir = path.join(releaseDir, "bundle");

function assertInsideDesktop(target) {
  const resolved = path.resolve(target);
  if (!resolved.startsWith(path.resolve(desktopRoot) + path.sep)) {
    throw new Error(`拒绝清理越界路径: ${resolved}`);
  }
}

function buildEnv() {
  const env = { ...process.env };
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

function run(label, command, args, env, cwd = desktopRoot) {
  console.log(`[build:desktop] ${label}`);
  const explicitExe = path.isAbsolute(command) || command.toLowerCase().endsWith(".exe");
  const r = spawnSync(command, args, {
    cwd,
    env,
    stdio: "inherit",
    // Windows 上只有 npm 这类命令需要借 shell 解析 .cmd；带空格的绝对 exe 路径必须直接 spawn，避免被 shell 拆断。
    shell: process.platform === "win32" && !explicitExe,
  });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${label}失败（退出码 ${r.status}）`);
}

function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

assertInsideDesktop(distDir);
assertInsideDesktop(portableRoot);
assertInsideDesktop(bundleDir);
for (const target of [distDir, portableRoot, bundleDir]) {
  if (!existsSync(target)) continue;
  rmSync(target, { recursive: true, force: true });
  console.log(`[build:desktop] 已清理旧产物：${path.relative(desktopRoot, target)}`);
}

const startedAt = Date.now();
const env = buildEnv();
const webUiDist = path.join(webAgentRoot, "ui", "dist");
const webUiHtml = path.join(webUiDist, "index.html");
const skipWebBuild = process.env.MAHARNESS_SKIP_WEB_BUILD === "1";
const webStartedAt = Date.now();
// 桌面便携版内置预编译 sidecar（scripts/dist），避免启动时逐个文件 tsx 转译。
run("构建 sidecar 预编译产物", "npm", ["run", "build:sidecar"], env, webAgentRoot);
if (!skipWebBuild) {
  // 桌面便携版内置 web-agent/ui/dist，构建桌面端前强制重编 Web 端，避免把旧前端打进桌面包。
  run("构建 Web 端（清理旧 ui/dist 后重建）", "npm", ["run", "build"], env, webAgentRoot);
}
if (!existsSync(webUiHtml)) throw new Error(`找不到 Web 端构建产物：${webUiHtml}`);
if (!skipWebBuild && statSync(webUiHtml).mtimeMs < webStartedAt - 2000) {
  throw new Error(`Web 端 ui/dist 不是本次构建产物：${webUiHtml}`);
}
run("Tauri release 构建", "npm", ["run", "tauri", "--", "build", "--no-bundle"], env);
run("组装 Windows 便携版", process.execPath, [path.join(desktopRoot, "scripts", "stage-portable.mjs")], env);
run("封装 NSIS 安装包", process.execPath, [path.join(desktopRoot, "scripts", "package-nsis.mjs")], env);

const portableDirName = `maharness-desktop-${version}-win-x64`;
const portableDir = path.join(portableRoot, portableDirName);
const exePath = path.join(portableDir, "maharness-desktop.exe");
const zipPath = path.join(portableRoot, `${portableDirName}.zip`);
const shaPath = `${zipPath}.sha256`;
const setupPath = path.join(portableRoot, `${portableDirName}-setup.exe`);
const setupShaPath = `${setupPath}.sha256`;
const infoPath = path.join(portableRoot, "build-info.json");
const htmlPath = path.join(distDir, "index.html");
const requiredFiles = [
  exePath,
  path.join(portableDir, "node.exe"),
  htmlPath,
  zipPath,
  shaPath,
  setupPath,
  setupShaPath,
  infoPath,
];
// GNU 工具链动态链接 WebView2Loader.dll；MSVC 静态链接 WebView2LoaderStatic.lib，不产出该文件。
if (existsSync(path.join(releaseDir, "WebView2Loader.dll"))) {
  requiredFiles.push(path.join(portableDir, "WebView2Loader.dll"));
}
for (const required of requiredFiles) {
  if (!existsSync(required)) throw new Error(`构建产物缺失：${required}`);
}
const info = JSON.parse(readFileSync(infoPath, "utf8"));
if (info.version !== version) throw new Error(`build-info 版本不一致: ${info.version} != ${version}`);
if (info.zipSha256 !== sha256File(zipPath)) throw new Error("build-info 中 zip SHA-256 与文件不一致");
if (info.executableSha256 !== sha256File(exePath)) throw new Error("build-info 中 exe SHA-256 与文件不一致");
if (info.installerSha256 !== sha256File(setupPath)) throw new Error("build-info 中安装包 SHA-256 与文件不一致");
if (statSync(htmlPath).mtimeMs < startedAt - 2000) throw new Error(`启动页 dist 不是本次构建产物：${htmlPath}`);

const entries = readdirSync(portableRoot).sort();
const expected = [
  portableDirName,
  `${portableDirName}.zip`,
  `${portableDirName}.zip.sha256`,
  `${portableDirName}-setup.exe`,
  `${portableDirName}-setup.exe.sha256`,
  "build-info.json",
].sort();
if (JSON.stringify(entries) !== JSON.stringify(expected)) {
  throw new Error(`dist-portable 残留非本次产物：${entries.join(", ")}`);
}

console.log(`[build:desktop] 完成：v${version}`);
console.log(`[build:desktop] 便携目录：${portableDir}`);
console.log(`[build:desktop] 压缩包：${zipPath}（${(statSync(zipPath).size / 1024 / 1024).toFixed(1)} MB，SHA-256 ${info.zipSha256}）`);
console.log(`[build:desktop] 安装包：${setupPath}（${(statSync(setupPath).size / 1024 / 1024).toFixed(1)} MB，SHA-256 ${info.installerSha256}）`);
