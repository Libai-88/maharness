/**
 * 用 NSIS 把已组装的便携目录封装成 Windows 安装包（唯一交付目录 desktop/dist-portable/）：
 *   maharness-desktop-<version>-win-x64-setup.exe + .sha256，并回写 build-info.json。
 *
 * 安装包为 per-user 安装（无需管理员权限），默认优先安装到 D:\Programs\maharness（无 D 盘则 LocalAppData），
 * 写入卸载信息与开始菜单/桌面快捷方式；安装目录带 maharness-installed.txt 标记，应用据此把用户数据写到
 * 系统标准 AppData 目录而不是安装目录，卸载不会删除用户数据。
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const desktopRoot = path.resolve(import.meta.dirname, "..");
const pkg = JSON.parse(readFileSync(path.join(desktopRoot, "package.json"), "utf8"));
const version = pkg.version;
const outRoot = path.join(desktopRoot, "dist-portable");
const portableName = `maharness-desktop-${version}-win-x64`;
const portableDir = path.join(outRoot, portableName);
const setupPath = path.join(outRoot, `${portableName}-setup.exe`);
const iconPath = path.join(desktopRoot, "src-tauri", "icons", "icon.ico");
const nsiDir = path.join(desktopRoot, "src-tauri", "target", "nsis");
const nsiPath = path.join(nsiDir, "maharness-installer.nsi");

function findMakensis() {
  const candidates = [
    process.env.MAKENSIS,
    "D:\\Tools\\nsis\\makensis.exe",
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "tauri", "NSIS", "makensis.exe") : undefined,
    "C:\\Program Files (x86)\\NSIS\\makensis.exe",
    "C:\\Program Files\\NSIS\\makensis.exe",
  ].filter((p) => p && existsSync(p));
  if (candidates.length === 0) {
    throw new Error("找不到 makensis.exe：请将 NSIS 放到 D:\\Tools\\nsis，或设置环境变量 MAKENSIS。");
  }
  return candidates[0];
}

function nsisQuote(value) {
  return `"${value.replaceAll("/", "\\")}"`;
}

function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

if (!existsSync(portableDir)) throw new Error(`找不到便携目录，请先运行 npm run stage:portable：${portableDir}`);
if (!existsSync(iconPath)) throw new Error(`找不到安装包图标：${iconPath}`);
if (existsSync(setupPath)) rmSync(setupPath, { force: true });
mkdirSync(nsiDir, { recursive: true });

const script = `Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"

!define APP_NAME "maharness"
!define APP_VERSION "${version}"
!define APP_PUBLISHER "Libai"
!define APP_EXE "maharness-desktop.exe"
!define UNINST_KEY "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\maharness-desktop"

Name "maharness ${version}"
OutFile ${nsisQuote(setupPath)}
InstallDir "D:\\Programs\\maharness"
InstallDirRegKey HKCU "\${UNINST_KEY}" "InstallLocation"
RequestExecutionLevel user
SetCompressor /SOLID zlib
BrandingText "maharness ${version}"

Function .onInit
  \${IfNot} \${FileExists} "D:\\*.*"
    StrCpy $INSTDIR "$LOCALAPPDATA\\Programs\\maharness"
  \${EndIf}
FunctionEnd

!define MUI_ICON ${nsisQuote(iconPath)}
!define MUI_UNICON ${nsisQuote(iconPath)}
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Section "Install maharness"
  SetOutPath "$INSTDIR"
  File /r ${nsisQuote(path.join(portableDir, "*.*"))}
  FileOpen $0 "$INSTDIR\\maharness-installed.txt" w
  FileWrite $0 "maharness installed ${version}$\\r$\\n"
  FileClose $0
  WriteUninstaller "$INSTDIR\\uninstall.exe"
  CreateShortCut "$DESKTOP\\maharness.lnk" "$INSTDIR\\\${APP_EXE}"
  CreateDirectory "$SMPROGRAMS\\maharness"
  CreateShortCut "$SMPROGRAMS\\maharness\\maharness.lnk" "$INSTDIR\\\${APP_EXE}"
  CreateShortCut "$SMPROGRAMS\\maharness\\卸载 maharness.lnk" "$INSTDIR\\uninstall.exe"
  WriteRegStr HKCU "\${UNINST_KEY}" "DisplayName" "maharness"
  WriteRegStr HKCU "\${UNINST_KEY}" "DisplayVersion" "${version}"
  WriteRegStr HKCU "\${UNINST_KEY}" "Publisher" "\${APP_PUBLISHER}"
  WriteRegStr HKCU "\${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "\${UNINST_KEY}" "DisplayIcon" "$INSTDIR\\\${APP_EXE}"
  WriteRegStr HKCU "\${UNINST_KEY}" "UninstallString" '"$INSTDIR\\uninstall.exe"'
  WriteRegStr HKCU "\${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\\uninstall.exe" /S'
  WriteRegDWORD HKCU "\${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "\${UNINST_KEY}" "NoRepair" 1
  WriteRegDWORD HKCU "\${UNINST_KEY}" "EstimatedSize" 543000
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\\maharness.lnk"
  RMDir /r "$SMPROGRAMS\\maharness"
  DeleteRegKey HKCU "\${UNINST_KEY}"
  RMDir /r "$INSTDIR"
SectionEnd
`;
writeFileSync(nsiPath, script, "utf8");

const makensis = findMakensis();
console.log(`[nsis] 使用 ${makensis} 生成安装包…`);
const r = spawnSync(makensis, [nsiPath], { stdio: "inherit" });
if (r.error) throw r.error;
if (r.status !== 0) throw new Error(`makensis 失败（退出码 ${r.status}）`);
if (!existsSync(setupPath)) throw new Error(`NSIS 未产出安装包：${setupPath}`);

const setupSha = sha256File(setupPath);
writeFileSync(`${setupPath}.sha256`, `${setupSha}  ${path.basename(setupPath)}\r\n`, "utf8");
const infoPath = path.join(outRoot, "build-info.json");
const info = existsSync(infoPath) ? JSON.parse(readFileSync(infoPath, "utf8")) : {};
const nextInfo = {
  ...info,
  installer: path.basename(setupPath),
  installerBytes: statSync(setupPath).size,
  installerSha256: setupSha,
};
writeFileSync(infoPath, `${JSON.stringify(nextInfo, null, 2)}\n`, "utf8");

const remaining = readdirSync(outRoot).filter((name) => name.startsWith("maharness-desktop-") && name !== portableName && name !== `${portableName}.zip` && name !== `${portableName}.zip.sha256` && name !== `${portableName}-setup.exe` && name !== `${portableName}-setup.exe.sha256`);
if (remaining.length > 0) throw new Error(`dist-portable 残留非本次产物：${remaining.join(", ")}`);
console.log(`[nsis] 完成：${setupPath}（${(statSync(setupPath).size / 1024 / 1024).toFixed(1)} MB，SHA-256 ${setupSha}）`);
