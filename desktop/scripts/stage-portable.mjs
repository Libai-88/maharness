/**
 * 组装 Windows 便携版桌面端：exe + node.exe + 精简的后端运行时（web-agent）。
 *
 * 唯一产物目录：desktop/dist-portable/
 *   - maharness-desktop-<version>-win-x64/     可直接运行的便携目录
 *   - maharness-desktop-<version>-win-x64.zip  便携压缩包
 *   - maharness-desktop-<version>-win-x64.zip.sha256
 *   - build-info.json                          版本、构建时间、exe 与 zip 的 SHA-256
 *
 * 每次组装前清空整个 dist-portable/（历史版本目录、旧 zip、旧校验文件一并清理），确保只留下本次最新产物。
 * 运行前需先完成：npm run tauri build -- --no-bundle（或直接运行 npm run build:desktop）。
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, cpSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const desktopRoot = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(desktopRoot, "..");
const webAgent = path.join(repoRoot, "web-agent");
const pkg = JSON.parse(readFileSync(path.join(desktopRoot, "package.json"), "utf8"));
const version = pkg.version;
const outRoot = path.join(desktopRoot, "dist-portable");
const finalName = `maharness-desktop-${version}-win-x64`;
const finalDir = path.join(outRoot, finalName);
const zipPath = path.join(outRoot, `${finalName}.zip`);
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
  const systemRobocopy = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "robocopy.exe");
  const robocopyBin = existsSync(systemRobocopy) ? systemRobocopy : "robocopy";
  const r = spawnSync(robocopyBin, args, { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
  if (r.error || r.status === null || r.status >= 8) {
    throw new Error(`robocopy 失败 (${r.status ?? r.error?.message}): ${src} -> ${dest}\n${r.stderr || r.stdout || ""}`);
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

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(file);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function createZip(folderPath, zipFile) {
  if (process.platform !== "win32") {
    const r = spawnSync("zip", ["-qr", zipFile, path.basename(folderPath)], {
      cwd: path.dirname(folderPath),
      stdio: "inherit",
    });
    if (r.status !== 0) throw new Error(`zip 打包失败 (${r.status}): ${zipFile}`);
    return;
  }
  const quote = (value) => `'${value.replaceAll("'", "''")}'`;
  const script = `$ErrorActionPreference = 'Stop'; Compress-Archive -LiteralPath ${quote(folderPath)} -DestinationPath ${quote(zipFile)} -CompressionLevel Optimal -Force`;
  const r = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
    { stdio: "inherit" },
  );
  if (r.status !== 0) throw new Error(`Compress-Archive 打包失败 (${r.status}): ${zipFile}`);
}

function cleanPortableRoot() {
  const resolvedOut = path.resolve(outRoot);
  if (path.basename(resolvedOut) !== "dist-portable" || path.dirname(resolvedOut) !== path.resolve(desktopRoot)) {
    throw new Error(`拒绝清理非预期产物目录: ${resolvedOut}`);
  }
  if (existsSync(outRoot)) {
    for (const name of readdirSync(outRoot)) {
      const target = path.join(outRoot, name);
      assertSafeTarget(target);
      rmSync(target, { recursive: true, force: true });
    }
  }
  mkdirSync(outRoot, { recursive: true });
}

if (!existsSync(exeSrc)) {
  throw new Error(`找不到桌面端可执行文件，请先运行 npm run build:desktop 或 npm run tauri build -- --no-bundle：${exeSrc}`);
}
if (!existsSync(nodeExe)) {
  throw new Error(`找不到 Node 可执行文件：${nodeExe}`);
}
const uiDist = path.join(webAgent, "ui", "dist");
if (!existsSync(path.join(uiDist, "index.html"))) {
  throw new Error(`找不到 Web UI 构建产物，请先运行 npm run build（web-agent）：${uiDist}`);
}

cleanPortableRoot();
console.log(`[stage] 已清空历史便携产物：${outRoot}`);
mkdirSync(finalDir, { recursive: true });

console.log(`[stage] 组装 ${finalDir}`);
cpSync(exeSrc, path.join(finalDir, "maharness-desktop.exe"));
// Windows GNU 构建的 Tauri exe 动态导入 WebView2Loader.dll，必须与 exe 同级放置；
// MSVC 构建静态链接 WebView2LoaderStatic.lib，不会也不需要在产物目录生成该 DLL。
const loaderDll = path.join(desktopRoot, "src-tauri", "target", "release", "WebView2Loader.dll");
if (existsSync(loaderDll)) {
  cpSync(loaderDll, path.join(finalDir, "WebView2Loader.dll"));
} else {
  console.log("[stage] 未发现 WebView2Loader.dll：按静态链接 WebView2 loader 的构建产物处理");
}
cpSync(nodeExe, path.join(finalDir, "node.exe"));

const runtimeRoot = path.join(finalDir, "web-agent");
const runtimeDirs = ["server", "kernel", "core", "plugins", "contracts", "sdk", "sandbox", "native", "vendor", "market", "bin", "scripts"];
for (const dir of runtimeDirs) {
  const src = path.join(webAgent, dir);
  if (!existsSync(src)) continue;
  const excludes = dir === 'native' ? [path.join(webAgent, 'native', 'rust-index', 'target')] : [];
  robocopy(src, path.join(runtimeRoot, dir), excludes);
}
robocopy(uiDist, path.join(runtimeRoot, "ui", "dist"));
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
  "首次启动会在本目录生成 data/ 保存日志与用户数据（NSIS 安装版则保存到用户 AppData）。",
  "关闭窗口会最小化到系统托盘并休眠本地服务（零闲置开销）；点击托盘图标恢复并重新拉起后端。",
  "如需彻底退出并回收全部进程，请使用托盘菜单“退出 maharness”。",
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

console.log("[stage] 生成便携压缩包与 SHA-256");
createZip(finalDir, zipPath);
const exeSha256 = await sha256File(path.join(finalDir, "maharness-desktop.exe"));
const zipSha256 = await sha256File(zipPath);
writeFileSync(`${zipPath}.sha256`, `${zipSha256}  ${path.basename(zipPath)}\r\n`, "utf8");

const totalMb = dirBytes(finalDir) / (1024 * 1024);
const exeMb = statSync(path.join(finalDir, "maharness-desktop.exe")).size / (1024 * 1024);
const zipMb = statSync(zipPath).size / (1024 * 1024);
const buildInfo = {
  product: "maharness-desktop",
  version,
  builtAt: new Date().toISOString(),
  portableDir: finalName,
  executable: `${finalName}/maharness-desktop.exe`,
  executableSha256: exeSha256,
  zip: path.basename(zipPath),
  zipBytes: statSync(zipPath).size,
  zipSha256,
  portableBytes: dirBytes(finalDir),
};
writeFileSync(path.join(outRoot, "build-info.json"), `${JSON.stringify(buildInfo, null, 2)}\n`, "utf8");

console.log(`[stage] 完成：${finalDir}`);
console.log(`[stage] 体积：${totalMb.toFixed(1)} MB（其中桌面壳 exe ${exeMb.toFixed(1)} MB）`);
console.log(`[stage] 压缩包：${path.basename(zipPath)}（${zipMb.toFixed(1)} MB，SHA-256 ${zipSha256}）`);
