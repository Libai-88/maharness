/**
 * 组装 Windows 便携版桌面端：exe + node.exe + 精简的后端运行时（web-agent）。
 * 产物目录：desktop/dist-portable/maharness-desktop-<version>-win-x64
 * 运行前需先完成：npm run tauri build -- --no-bundle
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, cpSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const desktopRoot = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(desktopRoot, "..");
const webAgent = path.join(repoRoot, "web-agent");
const pkg = JSON.parse(readFileSync(path.join(desktopRoot, "package.json"), "utf8"));
const version = pkg.version;
const outRoot = path.join(desktopRoot, "dist-portable");
const finalDir = path.join(outRoot, `maharness-desktop-${version}-win-x64`);
const exeSrc = path.join(desktopRoot, "src-tauri", "target", "release", "maharness-desktop.exe");
const nodeExe = process.env.MAHARNESS_NODE_EXE || process.execPath;

function assertSafeTarget(target) {
  const resolved = path.resolve(target);
  if (!resolved.startsWith(path.resolve(outRoot) + path.sep)) {
    throw new Error(`拒绝清理越界目录: ${resolved}`);
  }
}

function robocopy(src, dest, excludeDirs = []) {
  mkdirSync(dest, { recursive: true });
  const args = [src, dest, "/E", "/NFL", "/NDL", "/NJH", "/NJS", "/NP", "/R:1", "/W:1"];
  if (excludeDirs.length > 0) args.push("/XD", ...excludeDirs);
  const r = spawnSync("robocopy", args, { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
  if (r.status === null || r.status >= 8) {
    throw new Error(`robocopy 失败 (${r.status}): ${src} -> ${dest}\n${r.stderr || r.stdout}`);
  }
}

function dirBytes(dir) {
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const name of readdirSync(dir)) {
    const entry = path.join(dir, name);
    const stat = statSync(entry, { throwIfNoEntry: false });
    if (!stat) continue;
    total += stat.isDirectory() ? dirBytes(entry) : stat.size;
  }
  return total;
}

if (!existsSync(exeSrc)) {
  throw new Error(`找不到桌面端可执行文件，请先运行 npm run tauri build -- --no-bundle：${exeSrc}`);
}
if (!existsSync(nodeExe)) {
  throw new Error(`找不到 Node 可执行文件：${nodeExe}`);
}
assertSafeTarget(finalDir);
rmSync(finalDir, { recursive: true, force: true });
mkdirSync(finalDir, { recursive: true });

console.log(`[stage] 组装 ${finalDir}`);
cpSync(exeSrc, path.join(finalDir, "maharness-desktop.exe"));
// Windows GNU 构建的 Tauri exe 动态导入 WebView2Loader.dll，必须与 exe 同级放置。
const loaderDll = path.join(desktopRoot, "src-tauri", "target", "release", "WebView2Loader.dll");
if (!existsSync(loaderDll)) throw new Error(`找不到 WebView2Loader.dll：${loaderDll}`);
cpSync(loaderDll, path.join(finalDir, "WebView2Loader.dll"));
cpSync(nodeExe, path.join(finalDir, "node.exe"));

const runtimeRoot = path.join(finalDir, "web-agent");
const runtimeDirs = ["server", "kernel", "core", "plugins", "contracts", "sdk", "sandbox", "native", "vendor", "market", "bin", "scripts"];
for (const dir of runtimeDirs) {
  const src = path.join(webAgent, dir);
  if (existsSync(src)) robocopy(src, path.join(runtimeRoot, dir));
}
robocopy(path.join(webAgent, "ui", "dist"), path.join(runtimeRoot, "ui", "dist"));
for (const file of ["package.json", "plugins-lock.json", "skills-evals.json", "config.example.json", "tsconfig.json", "bundle-budget.json"]) {
  const src = path.join(webAgent, file);
  if (existsSync(src)) cpSync(src, path.join(runtimeRoot, file));
}

console.log("[stage] 复制运行时依赖（剔除仅开发/非 Windows 平台文件）");
const nmSrc = path.join(webAgent, "node_modules");
const nmDest = path.join(runtimeRoot, "node_modules");
const onnxBin = path.join(nmSrc, "onnxruntime-node", "bin", "napi-v6");
robocopy(nmSrc, nmDest, [
  path.join(nmSrc, "@biomejs"),
  path.join(nmSrc, "@types"),
  path.join(nmSrc, "pdfjs-dist"),
  path.join(nmSrc, ".bin"),
  path.join(nmSrc, ".cache"),
  path.join(onnxBin, "darwin"),
  path.join(onnxBin, "linux"),
  path.join(onnxBin, "win32", "arm64"),
]);

const readme = [
  "maharness 桌面端（Windows x64 便携版）",
  "",
  "双击 maharness-desktop.exe 即可启动，无需命令行、无需浏览器、无需本机安装 Node.js。",
  "首次启动会在本目录生成 data/ 保存日志与用户数据；关闭窗口时自动回收后端进程。",
  "",
  "可选环境变量：",
  "  MAHARNESS_DESKTOP_DATA_DIR  自定义数据目录（默认：exe 同级 data/）",
  "  MAHARNESS_WORKSPACE         自定义默认工作区/沙箱根目录（默认：data/workspace；可在界面设置里切换）",
  "  MAHARNESS_SERVER_ROOT       自定义后端运行时目录（默认：exe 同级 web-agent/）",
  "  MAHARNESS_NODE_BIN          自定义 node.exe 路径（默认：exe 同级 node.exe）",
  "",
  `版本：${version}`,
];
writeFileSync(path.join(finalDir, "README.txt"), `${readme.join("\r\n")}\r\n`, "utf8");

const totalMb = dirBytes(finalDir) / (1024 * 1024);
const exeMb = statSync(path.join(finalDir, "maharness-desktop.exe")).size / (1024 * 1024);
console.log(`[stage] 完成：${finalDir}`);
console.log(`[stage] 体积：${totalMb.toFixed(1)} MB（其中桌面壳 exe ${exeMb.toFixed(1)} MB）`);
