//! 桌面端自动更新：检查 GitHub Release → 下载 NSIS 安装包 → 校验 SHA-256 与独立发布签名 → 退出后静默覆盖安装并重启。
//!
//! 仅对 NSIS 安装版执行自动覆盖安装（安装目录存在 maharness-installed.txt 标记）；便携版只提示并打开 Release 页面，
//! 避免把便携版偷偷装进系统目录。发布资产需要提供 `maharness-desktop-<version>-win-x64-setup.exe` 及同名
//! `.sha256` 与 `.sig`（由 `.release/sign-release.mjs` 用离线 Ed25519 私钥生成，公钥内置在下方常量里）。
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use tauri::{AppHandle, Manager};

use super::{append_log, executable_dir, hide_console, resolve_node_bin, resolve_server_root};

const RELEASE_API: &str = "https://api.github.com/repos/Libai-88/maharness/releases/latest";
/// 发布签名公钥（base64("Ed" + keyId + publicKey)）；私钥只存于 GitHub Actions Secret
/// `MAHARNESS_RELEASE_SIGNING_KEY` 与本地 `D:\DEEPSEEK\.secrets\`，不进入仓库。
const UPDATE_PUBLIC_KEY: &str = "RWTqRz6zmJntqZdHyoLW4HQOzC1qlEBd2J7EerOzdVzrrvPEqCd5J1Zm";

#[derive(Debug, Deserialize)]
struct ReleaseAsset {
    name: String,
    browser_download_url: String,
}

#[derive(Debug, Deserialize)]
struct ReleaseInfo {
    tag_name: String,
    #[serde(default)]
    body: String,
    #[serde(default)]
    html_url: String,
    #[serde(default)]
    assets: Vec<ReleaseAsset>,
}

pub(crate) fn parse_version(tag: &str) -> Option<(u64, u64, u64)> {
    let trimmed = tag.trim().trim_start_matches(['v', 'V']);
    let core = trimmed.split(['-', '+']).next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next().unwrap_or("0").parse().ok()?;
    Some((major, minor, patch))
}

pub(crate) fn is_newer(latest: &str, current: &str) -> bool {
    match (parse_version(latest), parse_version(current)) {
        (Some(latest), Some(current)) => latest > current,
        _ => false,
    }
}

fn pick_setup_asset<'a>(release: &'a ReleaseInfo, latest: &str) -> Option<&'a ReleaseAsset> {
    let version = latest.trim_start_matches(['v', 'V']);
    let preferred = format!("maharness-desktop-{version}-win-x64-setup.exe");
    release
        .assets
        .iter()
        .find(|asset| asset.name == preferred)
        .or_else(|| {
            release.assets.iter().find(|asset| {
                asset.name.starts_with("maharness-desktop-") && asset.name.ends_with("-win-x64-setup.exe")
            })
        })
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let file = File::open(path).map_err(|e| format!("无法打开待校验文件：{e}"))?;
    let mut reader = BufReader::new(file);
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 1024 * 1024];
    loop {
        let read = reader.read(&mut buffer).map_err(|e| format!("读取待校验文件失败：{e}"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn parse_sha256_text(text: &str) -> Option<String> {
    text.split_whitespace().next().filter(|value| value.len() == 64).map(|value| value.to_ascii_lowercase())
}

/// 用随包 node.exe 运行 `scripts/verify-updater-signature.mjs` 校验独立发布签名（Ed25519，内置公钥）。
fn verify_release_signature(
    app: &AppHandle,
    setup: &Path,
    sig_path: &Path,
    log_path: &Path,
) -> Result<(), String> {
    let script = resolve_server_root(app).join("scripts").join("verify-updater-signature.mjs");
    if !script.is_file() {
        return Err(format!("找不到发布签名校验脚本：{}", script.display()));
    }
    let node = resolve_node_bin();
    let mut cmd = Command::new(&node);
    cmd.arg(&script)
        .arg(setup)
        .arg(sig_path)
        .arg(UPDATE_PUBLIC_KEY)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_console(&mut cmd);
    let output = cmd
        .output()
        .map_err(|e| format!("无法启动发布签名校验（{}）：{e}", node.display()))?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    append_log(
        log_path,
        &format!("[updater] signature verify: {} {}", stdout.trim(), stderr.trim()),
    );
    if output.status.success() && stdout.trim_start().starts_with("ok") {
        Ok(())
    } else {
        Err(if stderr.trim().is_empty() {
            "发布签名校验未通过".to_string()
        } else {
            stderr.trim().to_string()
        })
    }
}

#[cfg(windows)]
fn message_box(text: &str, title: &str, yes_no: bool) -> bool {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn MessageBoxW(hwnd: *mut core::ffi::c_void, text: *const u16, caption: *const u16, utype: u32) -> i32;
    }
    let wide = |value: &str| value.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let text_w = wide(text);
    let title_w = wide(title);
    let flags = if yes_no { 0x0000_0004 | 0x0000_0020 } else { 0x0000_0000 | 0x0000_0040 };
    let result = unsafe { MessageBoxW(std::ptr::null_mut(), text_w.as_ptr(), title_w.as_ptr(), flags) };
    result == 6
}

#[cfg(not(windows))]
fn message_box(text: &str, _title: &str, _yes_no: bool) -> bool {
    eprintln!("{text}");
    false
}

fn forced_answer() -> Option<bool> {
    match std::env::var("MAHARNESS_UPDATE_TEST_ANSWER").ok()?.as_str() {
        "yes" => Some(true),
        "no" => Some(false),
        _ => None,
    }
}

fn notify(text: &str, title: &str, log_path: &Path) {
    append_log(log_path, &format!("[updater] {text}"));
    if forced_answer().is_none() {
        let _ = message_box(text, title, false);
    }
}

fn confirm(text: &str, title: &str, log_path: &Path) -> bool {
    append_log(log_path, &format!("[updater] confirm: {text}"));
    if let Some(answer) = forced_answer() {
        return answer;
    }
    message_box(text, title, true)
}

fn curl_bin() -> PathBuf {
    let system_curl = std::env::var("SystemRoot")
        .map(|root| Path::new(&root).join("System32").join("curl.exe"))
        .unwrap_or_else(|_| PathBuf::from("curl.exe"));
    if system_curl.is_file() { system_curl } else { PathBuf::from("curl.exe") }
}

fn run_curl(args: &[&str]) -> Result<std::process::Output, String> {
    let mut cmd = Command::new(curl_bin());
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    hide_console(&mut cmd);
    cmd.output().map_err(|e| format!("无法调用 curl.exe：{e}"))
}

fn fetch_release(log_path: &Path) -> Result<ReleaseInfo, String> {
    let api = std::env::var("MAHARNESS_UPDATE_API").unwrap_or_else(|_| RELEASE_API.to_string());
    append_log(log_path, &format!("[updater] check release: {api}"));
    let output = run_curl(&[
        "-fsSL",
        "--connect-timeout",
        "15",
        "--max-time",
        "30",
        "-H",
        "User-Agent: maharness-desktop",
        "-H",
        "Accept: application/vnd.github+json",
        &api,
    ])?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("查询更新信息失败：{}", stderr.trim()));
    }
    let text = String::from_utf8_lossy(&output.stdout);
    serde_json::from_str::<ReleaseInfo>(&text).map_err(|e| format!("更新信息解析失败：{e}"))
}

fn open_url(url: &str, log_path: &Path) {
    append_log(log_path, &format!("[updater] open url: {url}"));
    if forced_answer().is_some() {
        return;
    }
    #[cfg(windows)]
    {
        let mut cmd = Command::new("rundll32.exe");
        cmd.args(["url.dll,FileProtocolHandler", url]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        hide_console(&mut cmd);
        let _ = cmd.spawn();
    }
}

fn build_update_script(pid: u32, setup: &Path, exe: &Path) -> String {
    let escape = |value: &str| value.replace('%', "%%");
    format!(
        "@echo off\r\nsetlocal\r\n:wait\r\ntasklist /FI \"PID eq {pid}\" 2>nul | find \"{pid}\" >nul\r\nif not errorlevel 1 (\r\n  timeout /t 1 /nobreak >nul\r\n  goto wait\r\n)\r\n\"{}\" /S\r\nstart \"\" \"{}\"\r\n",
        escape(&setup.to_string_lossy()),
        escape(&exe.to_string_lossy())
    )
}

fn schedule_install_and_exit(app: &AppHandle, setup: &Path, exe: &Path, log_path: &Path) -> Result<(), String> {
    let dir = setup.parent().ok_or_else(|| "安装包路径缺少父目录".to_string())?;
    let script_path = dir.join("apply-update.cmd");
    let script = build_update_script(std::process::id(), setup, exe);
    fs::write(&script_path, script).map_err(|e| format!("无法写入更新脚本：{e}"))?;
    let mut cmd = Command::new("cmd.exe");
    cmd.args(["/C", "start", "", "/B", &script_path.to_string_lossy()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    hide_console(&mut cmd);
    cmd.spawn().map_err(|e| format!("无法启动更新脚本：{e}"))?;
    append_log(log_path, &format!("[updater] scheduled install and exit: {}", setup.display()));
    if let Some(exit_allowed) = app.try_state::<std::sync::Arc<std::sync::atomic::AtomicBool>>() {
        exit_allowed.store(true, std::sync::atomic::Ordering::SeqCst);
    }
    app.exit(0);
    Ok(())
}

pub(crate) fn run_update_check(app: AppHandle, data_dir: PathBuf, log_path: PathBuf) {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let log_for_thread = log_path.clone();
    thread::spawn(move || {
        let release = match fetch_release(&log_for_thread) {
            Ok(release) => release,
            Err(error) => {
                notify(&format!("检查更新失败：{error}\n\n如果是网络/代理问题，可设置 HTTPS_PROXY 后重试。"), "maharness 自动更新", &log_for_thread);
                return;
            }
        };
        if !is_newer(&release.tag_name, &current) {
            notify(&format!("当前已是最新版本 v{current}。"), "maharness 自动更新", &log_for_thread);
            return;
        }
        let latest = release.tag_name.trim_start_matches(['v', 'V']).to_string();
        append_log(&log_for_thread, &format!("[updater] new version available: {latest} (current {current})"));
        let Some(asset) = pick_setup_asset(&release, &release.tag_name) else {
            let question = format!("发现新版本 v{latest}（当前 v{current}），但该版本未附带 Windows 安装包。\n是否打开 Release 页面查看？");
            if confirm(&question, "maharness 自动更新", &log_for_thread) && !release.html_url.is_empty() {
                open_url(&release.html_url, &log_for_thread);
            }
            return;
        };
        let asset_name = asset.name.clone();
        let asset_url = asset.browser_download_url.clone();
        let sha_asset = release.assets.iter().find(|item| item.name == format!("{asset_name}.sha256"));
        let Some(sha_asset) = sha_asset else {
            notify(&format!("发现新版本 v{latest}，但发布资产缺少 {asset_name}.sha256，已拒绝自动安装。"), "maharness 自动更新", &log_for_thread);
            return;
        };
        let sha_url = sha_asset.browser_download_url.clone();
        let Some(sig_asset) = release.assets.iter().find(|item| item.name == format!("{asset_name}.sig")) else {
            notify(&format!("发现新版本 v{latest}，但发布资产缺少 {asset_name}.sig 独立签名，已拒绝自动安装。"), "maharness 自动更新", &log_for_thread);
            return;
        };
        let sig_url = sig_asset.browser_download_url.clone();
        let exe_dir = executable_dir();
        let installed = exe_dir.join("maharness-installed.txt").is_file();
        if !installed {
            let question = format!("发现新版本 v{latest}（当前 v{current}）。\n当前是便携版，自动覆盖安装仅支持 NSIS 安装版。\n是否打开 Release 页面手动下载新版便携包？");
            if confirm(&question, "maharness 自动更新", &log_for_thread) && !release.html_url.is_empty() {
                open_url(&release.html_url, &log_for_thread);
            }
            return;
        }
        let notes = if release.body.trim().is_empty() { String::new() } else { format!("\n\n{}", release.body.lines().take(8).collect::<Vec<_>>().join("\n")) };
        let question = format!("发现新版本 v{latest}（当前 v{current}）{notes}\n\n是否现在下载并安装？下载完成后会校验 SHA-256 与独立发布签名，再退出应用静默安装并自动重启。");
        if !confirm(&question, "maharness 自动更新", &log_for_thread) {
            return;
        }
        let updates_dir = data_dir.join("updates");
        if let Err(error) = fs::create_dir_all(&updates_dir) {
            notify(&format!("无法创建更新目录 {}：{error}", updates_dir.display()), "maharness 自动更新", &log_for_thread);
            return;
        }
        let setup_path = updates_dir.join(&asset_name);
        let _ = fs::remove_file(&setup_path);
        append_log(&log_for_thread, &format!("[updater] downloading {asset_url}"));
        let output = match run_curl(&[
            "-fL",
            "--retry",
            "2",
            "--connect-timeout",
            "20",
            "--max-time",
            "900",
            "-o",
            &setup_path.to_string_lossy(),
            &asset_url,
        ]) {
            Ok(output) => output,
            Err(error) => {
                notify(&format!("下载更新失败：{error}"), "maharness 自动更新", &log_for_thread);
                return;
            }
        };
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            notify(&format!("下载更新失败：{}", stderr.trim()), "maharness 自动更新", &log_for_thread);
            return;
        }
        let sha_output = match run_curl(&[
            "-fsSL",
            "--connect-timeout",
            "15",
            "--max-time",
            "30",
            "-H",
            "User-Agent: maharness-desktop",
            &sha_url,
        ]) {
            Ok(output) if output.status.success() => output,
            _ => {
                let _ = fs::remove_file(&setup_path);
                notify("下载 SHA-256 校验文件失败，已取消安装。", "maharness 自动更新", &log_for_thread);
                return;
            }
        };
        let expected = parse_sha256_text(String::from_utf8_lossy(&sha_output.stdout).trim());
        let Some(expected) = expected else {
            let _ = fs::remove_file(&setup_path);
            notify("SHA-256 校验文件格式不正确，已取消安装。", "maharness 自动更新", &log_for_thread);
            return;
        };
        let actual = match sha256_file(&setup_path) {
            Ok(actual) => actual,
            Err(error) => {
                notify(&error, "maharness 自动更新", &log_for_thread);
                return;
            }
        };
        if actual != expected {
            let _ = fs::remove_file(&setup_path);
            notify("更新包 SHA-256 校验不通过，已删除下载文件并取消安装。", "maharness 自动更新", &log_for_thread);
            return;
        }
        let sig_path = updates_dir.join(format!("{asset_name}.sig"));
        let _ = fs::remove_file(&sig_path);
        let sig_downloaded = matches!(
            run_curl(&[
                "-fL",
                "--retry",
                "2",
                "--connect-timeout",
                "15",
                "--max-time",
                "60",
                "-H",
                "User-Agent: maharness-desktop",
                "-o",
                &sig_path.to_string_lossy(),
                &sig_url,
            ]),
            Ok(output) if output.status.success()
        );
        if !sig_downloaded {
            let _ = fs::remove_file(&setup_path);
            let _ = fs::remove_file(&sig_path);
            notify("下载发布签名文件失败，已取消安装。", "maharness 自动更新", &log_for_thread);
            return;
        }
        if let Err(reason) = verify_release_signature(&app, &setup_path, &sig_path, &log_for_thread) {
            let _ = fs::remove_file(&setup_path);
            let _ = fs::remove_file(&sig_path);
            notify(&format!("发布签名校验不通过（{reason}），已删除下载文件并取消安装。"), "maharness 自动更新", &log_for_thread);
            return;
        }
        let exe_path = exe_dir.join("maharness-desktop.exe");
        if !confirm("更新包下载完成且 SHA-256 与发布签名校验通过。\n现在将退出应用并静默安装，安装完成后自动重新打开 maharness。", "maharness 自动更新", &log_for_thread) {
            return;
        }
        if let Err(error) = schedule_install_and_exit(&app, &setup_path, &exe_path, &log_for_thread) {
            notify(&format!("启动自动安装失败：{error}\n可手动运行：{}", setup_path.display()), "maharness 自动更新", &log_for_thread);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_comparison_handles_tags() {
        assert_eq!(parse_version("v0.22.2"), Some((0, 22, 2)));
        assert_eq!(parse_version("0.22.2-rc.1"), Some((0, 22, 2)));
        assert!(is_newer("v0.22.2", "0.22.1"));
        assert!(!is_newer("v0.22.1", "0.22.1"));
        assert!(is_newer("v0.23.0", "0.22.9"));
        assert!(!is_newer("bad", "0.22.1"));
    }

    #[test]
    fn picks_matching_setup_asset_and_parse_sha() {
        let release = ReleaseInfo {
            tag_name: "v0.22.2".into(),
            body: String::new(),
            html_url: String::new(),
            assets: vec![
                ReleaseAsset { name: "maharness-desktop-0.22.2-win-x64.zip".into(), browser_download_url: "zip".into() },
                ReleaseAsset { name: "maharness-desktop-0.22.2-win-x64-setup.exe".into(), browser_download_url: "setup".into() },
            ],
        };
        let asset = pick_setup_asset(&release, "v0.22.2").expect("setup asset");
        assert_eq!(asset.browser_download_url, "setup");
        assert_eq!(parse_sha256_text("ABCDEF0123456789abcdef0123456789ABCDEF0123456789abcdef0123456789  setup.exe"), Some("abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789".into()));
        assert_eq!(parse_sha256_text("not-a-hash"), None);
    }

    #[test]
    fn update_script_waits_for_pid_and_installs_silently() {
        let script = build_update_script(4321, Path::new(r"D:\Temp\updates\setup.exe"), Path::new(r"D:\Apps\maharness\maharness-desktop.exe"));
        assert!(script.contains("PID eq 4321"));
        assert!(script.contains(r#""D:\Temp\updates\setup.exe" /S"#));
        assert!(script.contains(r#"start "" "D:\Apps\maharness\maharness-desktop.exe""#));
    }

    #[test]
    fn bundled_signature_verifier_accepts_fixture_and_rejects_tamper() {
        const TEST_PUBLIC_KEY: &str = "RWRBT6HrRftvrWB0Bd9t7H0Mx3pnOArLdJPjxwMhXiBc4LXY465yE54R";
        let script = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("web-agent")
            .join("scripts")
            .join("verify-updater-signature.mjs");
        let dir = std::env::temp_dir().join(format!("maharness-sig-test-{}", std::process::id()));
        fs::create_dir_all(&dir).expect("temp dir");
        let file = dir.join("fixture.exe");
        let sig = dir.join("fixture.exe.sig");
        fs::write(&file, b"maharness updater test fixture\n").expect("fixture file");
        fs::write(
            &sig,
            "untrusted comment: maharness release signature\n\
             RURBT6HrRftvrR96Pm+pKvjZtJl4OMo0yLVTyg7ifipEjexn+JDhzjlNlehV4kAkdFyANoaEOXk/PjqqjFDe68v2QPWpcsoo/g8=\n\
             trusted comment: timestamp:1767225600\tfile:fixture.exe\n\
             GiW9dTIh60VV2hoFlQpjbl4oDU5FbeG6pRPSNr4Ih/g1LNXoanDXddXx3qgKJ77R2N7AzlPrYOkrai5NcDSzCQ==\n",
        )
        .expect("sig file");
        let run = |target: &Path| {
            Command::new("node")
                .arg(&script)
                .arg(target)
                .arg(&sig)
                .arg(TEST_PUBLIC_KEY)
                .output()
                .expect("node should be available for signature verifier test")
        };
        let ok = run(&file);
        assert!(ok.status.success(), "valid fixture rejected: {}", String::from_utf8_lossy(&ok.stderr));
        assert!(String::from_utf8_lossy(&ok.stdout).trim_start().starts_with("ok"));
        fs::write(&file, b"tampered fixture\n").expect("tamper file");
        let bad = run(&file);
        assert!(!bad.status.success(), "tampered fixture must be rejected");
        let _ = fs::remove_dir_all(&dir);
    }
}
