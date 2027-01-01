use serde::Serialize;
use std::ffi::OsString;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::PageLoadEvent;
use tauri::window::Color;
use tauri::{AppHandle, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};

mod updater;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const HEALTH_TIMEOUT: Duration = Duration::from_secs(45);
/// 启动期以 50ms 轻量轮询缩短「后端已就绪 → 桌面跳转」的空等；超窗后退避到 500ms。
const HEALTH_FAST_INTERVAL: Duration = Duration::from_millis(50);
const HEALTH_FAST_WINDOW: Duration = Duration::from_secs(6);
const HEALTH_SLOW_INTERVAL: Duration = Duration::from_millis(500);
const SHUTDOWN_GRACE: Duration = Duration::from_millis(2500);
const SPLASH_NAV_FALLBACK: Duration = Duration::from_millis(1500);
const WINDOW_BACKGROUND: Color = Color(7, 10, 18, 255);

static START: OnceLock<Instant> = OnceLock::new();
static SPLASH_LOADED: AtomicBool = AtomicBool::new(false);
static NAV_STARTED: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopStatus {
    state: String,
    detail: String,
    url: Option<String>,
    log_path: String,
    data_dir: String,
}

struct RuntimeState {
    generation: u64,
    child: Option<Child>,
    status: DesktopStatus,
}

struct SidecarManager {
    state: Mutex<RuntimeState>,
    start_lock: Mutex<()>,
    data_dir: PathBuf,
    workspace_dir: PathBuf,
    log_path: PathBuf,
    server_root: PathBuf,
    node_bin: PathBuf,
}

struct SpawnSpec {
    port: u16,
    node_bin: PathBuf,
    server_root: PathBuf,
    data_dir: PathBuf,
    workspace_dir: PathBuf,
    log_path: PathBuf,
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn trace(message: &str) {
    if let Ok(path) = std::env::var("MAHARNESS_DESKTOP_TRACE") {
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
            let elapsed = START.get().map(|start| start.elapsed().as_millis()).unwrap_or(0);
            let _ = writeln!(file, "[+{elapsed}ms] {message}");
        }
    }
}

fn sanitize_mark(label: &str) -> String {
    label
        .chars()
        .filter(|ch| !ch.is_control())
        .take(64)
        .collect::<String>()
}

fn append_log(path: &Path, message: &str) {
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "[desktop {}] {}", now_secs(), message);
    }
}

fn read_log_tail(path: &Path, max_chars: usize) -> String {
    let Ok(bytes) = fs::read(path) else {
        return String::new();
    };
    let text = String::from_utf8_lossy(&bytes);
    let mut tail: Vec<char> = text.chars().rev().take(max_chars).collect();
    tail.reverse();
    tail.into_iter().collect::<String>().trim().to_string()
}

fn compiled_sidecar(server_root: &Path) -> PathBuf {
    server_root
        .join("scripts")
        .join("dist")
        .join("desktop-sidecar.mjs")
}

fn is_server_root(path: &Path) -> bool {
    compiled_sidecar(path).is_file()
        || (path.join("scripts").join("desktop-sidecar.ts").is_file()
            && path.join("node_modules").join("tsx").join("dist").join("loader.mjs").is_file())
}

/// 优先运行预编译 sidecar（内置插件共享 chunk，无 tsx 转译）；开发/未构建时回退到
/// 单个 Node 进程 `node --import tsx scripts/desktop-sidecar.ts`。
fn sidecar_args(server_root: &Path) -> Vec<OsString> {
    let bundled = compiled_sidecar(server_root);
    if bundled.is_file() {
        return vec![bundled.into_os_string()];
    }
    vec![
        OsString::from("--import"),
        OsString::from("tsx"),
        server_root.join("scripts").join("desktop-sidecar.ts").into_os_string(),
    ]
}

fn executable_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf))
        .unwrap_or_else(|| PathBuf::from("."))
}

fn resolve_server_root(app: &AppHandle) -> PathBuf {
    if let Ok(configured) = std::env::var("MAHARNESS_SERVER_ROOT") {
        let path = PathBuf::from(configured);
        if is_server_root(&path) {
            return path;
        }
    }
    // 便携包布局优先：exe 同级的 web-agent/ 才是随包运行时，避免开发机上误用仓库源码。
    let exe_dir = executable_dir();
    let mut packaged = vec![exe_dir.join("web-agent"), exe_dir.join("runtime").join("web-agent")];
    if let Ok(resource_dir) = app.path().resource_dir() {
        packaged.push(resource_dir.join("web-agent"));
        packaged.push(resource_dir.join("runtime").join("web-agent"));
    }
    if let Some(found) = packaged.into_iter().find(|p| is_server_root(p)) {
        return found;
    }
    let dev_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("..").join("web-agent");
    dev_root.canonicalize().unwrap_or(dev_root)
}

fn resolve_node_bin() -> PathBuf {
    if let Ok(configured) = std::env::var("MAHARNESS_NODE_BIN") {
        let path = PathBuf::from(configured);
        if path.is_file() {
            return path;
        }
    }
    let exe_dir = executable_dir();
    let mut candidates = vec![exe_dir.join("node.exe"), exe_dir.join("runtime").join("node.exe")];
    if let Ok(program_files) = std::env::var("ProgramFiles") {
        candidates.push(Path::new(&program_files).join("nodejs").join("node.exe"));
    }
    candidates.push(PathBuf::from(r"D:\NodeJS\node.exe"));
    candidates.into_iter().find(|p| p.is_file()).unwrap_or_else(|| PathBuf::from("node"))
}

fn build_status(state: &str, detail: impl Into<String>, url: Option<String>, data_dir: &Path, log_path: &Path) -> DesktopStatus {
    DesktopStatus {
        state: state.to_string(),
        detail: detail.into(),
        url,
        log_path: log_path.to_string_lossy().into_owned(),
        data_dir: data_dir.to_string_lossy().into_owned(),
    }
}

fn resolve_data_dir(app: &AppHandle) -> PathBuf {
    if let Ok(configured) = std::env::var("MAHARNESS_DESKTOP_DATA_DIR") {
        if !configured.trim().is_empty() {
            return PathBuf::from(configured);
        }
    }
    let exe_dir = executable_dir();
    // 便携版：用户数据放 exe 同级 data/；NSIS 安装版：安装目录带 marker，数据改写系统 AppData，卸载不删用户数据。
    if exe_dir.join("web-agent").is_dir() && !exe_dir.join("maharness-installed.txt").is_file() {
        let portable = exe_dir.join("data");
        if fs::create_dir_all(&portable).is_ok() {
            return portable;
        }
    }
    app.path()
        .app_data_dir()
        .ok()
        .map(|p| p.join("data"))
        .unwrap_or_else(|| std::env::temp_dir().join("maharness-desktop-data"))
}

impl SidecarManager {
    fn new(app: &AppHandle) -> Result<Self, String> {
        let data_dir = resolve_data_dir(app);
        let log_dir = data_dir.join("logs");
        fs::create_dir_all(&log_dir).map_err(|e| format!("无法创建桌面数据目录 {}: {e}", data_dir.display()))?;
        let workspace_dir = std::env::var("MAHARNESS_WORKSPACE")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| data_dir.join("workspace"));
        fs::create_dir_all(&workspace_dir).map_err(|e| format!("无法创建工作区目录 {}: {e}", workspace_dir.display()))?;
        let log_path = log_dir.join("maharness-desktop.log");
        let server_root = resolve_server_root(app);
        let node_bin = resolve_node_bin();
        let detail = format!("正在启动本地服务（端口自动选择）…");
        let status = build_status("starting", detail, None, &data_dir, &log_path);
        Ok(Self {
            state: Mutex::new(RuntimeState {
                generation: 0,
                child: None,
                status,
            }),
            start_lock: Mutex::new(()),
            data_dir,
            workspace_dir,
            log_path,
            server_root,
            node_bin,
        })
    }

    fn status(&self) -> DesktopStatus {
        self.state.lock().map(|s| s.status.clone()).unwrap_or_else(|_| build_status("error", "桌面壳状态已损坏", None, &self.data_dir, &self.log_path))
    }

    fn update_status(&self, generation: u64, state: &str, detail: impl Into<String>, url: Option<String>) {
        if let Ok(mut guard) = self.state.lock() {
            if guard.generation == generation {
                guard.status = build_status(state, detail, url, &self.data_dir, &self.log_path);
            }
        }
    }

    fn generation(&self) -> u64 {
        self.state.lock().map(|s| s.generation).unwrap_or(0)
    }

    fn shutdown(&self) {
        if let Ok(mut guard) = self.state.lock() {
            guard.generation += 1;
            let child = guard.child.take();
            drop(guard);
            if let Some(mut child) = child {
                terminate_child(&mut child);
            }
        }
    }

    /// 最小化到托盘时回收本地 Node 后端（保持零闲置开销）；从托盘恢复时再按需重启。
    fn suspend(&self) {
        trace("suspend: to tray, stopping sidecar");
        if let Ok(mut guard) = self.state.lock() {
            guard.generation += 1;
            let child = guard.child.take();
            guard.status = build_status(
                "suspended",
                "已最小化到系统托盘，本地服务已休眠；点击托盘图标或再次启动即可恢复。",
                None,
                &self.data_dir,
                &self.log_path,
            );
            drop(guard);
            if let Some(mut child) = child {
                terminate_child(&mut child);
            }
        }
    }
}

fn pick_free_port() -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| format!("无法分配本地端口: {e}"))?;
    listener.local_addr().map(|a| a.port()).map_err(|e| format!("无法读取本地端口: {e}"))
}

fn health_ok(port: u16) -> bool {
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(350)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(900)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(600)));
    let request = format!(
        "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nAccept: application/json\r\n\r\n"
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let mut response = String::new();
    let _ = stream.read_to_string(&mut response);
    response.starts_with("HTTP/1.1 200") && (response.contains("\"ok\":true") || response.contains("\"ok\": true"))
}

#[cfg(windows)]
fn hide_console(cmd: &mut Command) -> &mut Command {
    cmd.creation_flags(CREATE_NO_WINDOW)
}

#[cfg(not(windows))]
fn hide_console(cmd: &mut Command) -> &mut Command {
    cmd
}

fn spawn_sidecar(spec: &SpawnSpec) -> Result<Child, String> {
    let log_file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&spec.log_path)
        .map_err(|e| format!("无法打开桌面日志 {}: {e}", spec.log_path.display()))?;
    let log_err = log_file.try_clone().map_err(|e| format!("无法复制日志句柄: {e}"))?;
    let mut cmd = Command::new(&spec.node_bin);
    cmd.args(sidecar_args(&spec.server_root))
        .current_dir(&spec.server_root)
        .env("PORT", spec.port.to_string())
        .env("MAHARNESS_NO_OPEN", "1")
        .env("MAHARNESS_DESKTOP", "1")
        .env("AUTO_STOP_IDLE_MS", "0")
        .env("AGENT_DATA_DIR", &spec.data_dir)
        .env("SANDBOX_ROOT", &spec.workspace_dir)
        .env("NODE_COMPILE_CACHE", spec.data_dir.join("cache").join("node-compile"))
        .stdin(Stdio::piped())
        .stdout(Stdio::from(log_file))
        .stderr(Stdio::from(log_err));
    hide_console(&mut cmd);
    cmd.spawn().map_err(|e| {
        format!(
            "无法启动 Node 后端（{}）：{e}。请确认已安装 Node.js，或设置 MAHARNESS_NODE_BIN。",
            spec.node_bin.display()
        )
    })
}

fn terminate_child(child: &mut Child) {
    if let Some(mut stdin) = child.stdin.take() {
        let _ = writeln!(stdin, "shutdown");
        let _ = stdin.flush();
    }
    let deadline = Instant::now() + SHUTDOWN_GRACE;
    while Instant::now() < deadline {
        if matches!(child.try_wait(), Ok(Some(_))) {
            return;
        }
        thread::sleep(Duration::from_millis(60));
    }
    #[cfg(windows)]
    {
        let mut cmd = Command::new("taskkill");
        cmd.args(["/PID", &child.id().to_string(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        hide_console(&mut cmd);
        let _ = cmd.status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn navigate_to_app(app: &AppHandle, url: &str) {
    if let Some(window) = app.get_webview_window("main") {
        if let Ok(literal) = serde_json::to_string(url) {
            NAV_STARTED.store(true, Ordering::Release);
            let result = window.eval(&format!("window.location.replace({literal})"));
            trace(&format!("nav: eval requested url={url} ok={}", result.is_ok()));
        }
    }
}

/// sidecar 就绪后等待 splash 完成首次加载再跳转；若窗口/页面迟迟未就绪，回退直接跳转。
fn wait_and_navigate(app: &AppHandle, manager: &Arc<SidecarManager>, generation: u64, port: u16, url: &str) {
    let started = Instant::now();
    let deadline = started + HEALTH_TIMEOUT;
    while Instant::now() < deadline {
        if manager.generation() != generation {
            return;
        }
        let window_ready = app.get_webview_window("main").is_some();
        let splash_ready = SPLASH_LOADED.load(Ordering::Acquire) || started.elapsed() >= SPLASH_NAV_FALLBACK;
        if window_ready && splash_ready {
            trace(&format!(
                "monitor: navigate dispatch port={port} splashLoaded={}",
                SPLASH_LOADED.load(Ordering::Acquire)
            ));
            navigate_to_app(app, url);
            return;
        }
        thread::sleep(Duration::from_millis(10));
    }
    trace("monitor: navigate wait timeout");
}

fn monitor_start(app: AppHandle, manager: Arc<SidecarManager>, generation: u64, port: u16) {
    let started = Instant::now();
    let deadline = started + HEALTH_TIMEOUT;
    let fast_until = started + HEALTH_FAST_WINDOW;
    let url = format!("http://127.0.0.1:{port}");
    while Instant::now() < deadline {
        if manager.generation() != generation {
            return;
        }
        if health_ok(port) {
            manager.update_status(generation, "ready", "本地服务已就绪，正在进入工作台…", Some(url.clone()));
            append_log(&manager.log_path, &format!("sidecar ready at {url}"));
            trace(&format!("sidecar: ready at {url}"));
            wait_and_navigate(&app, &manager, generation, port, &url);
            return;
        }
        let exited = {
            match manager.state.lock() {
                Ok(mut guard) if guard.generation == generation => {
                    guard.child.as_mut().and_then(|c| c.try_wait().ok()).flatten()
                }
                _ => return,
            }
        };
        if let Some(status) = exited {
            let tail = read_log_tail(&manager.log_path, 2600);
            let detail = format!("本地服务提前退出（{status}）。\n{tail}");
            manager.update_status(generation, "error", detail, None);
            return;
        }
        let interval = if Instant::now() < fast_until {
            HEALTH_FAST_INTERVAL
        } else {
            HEALTH_SLOW_INTERVAL
        };
        thread::sleep(interval);
    }
    if manager.generation() != generation {
        return;
    }
    let tail = read_log_tail(&manager.log_path, 2600);
    let detail = format!("本地服务在 {} 秒内没有就绪。\n{}", HEALTH_TIMEOUT.as_secs(), tail);
    append_log(&manager.log_path, "sidecar health check timeout");
    manager.update_status(generation, "error", detail, None);
}

fn start_sidecar(app: &AppHandle, manager: &Arc<SidecarManager>) {
    let Ok(_guard) = manager.start_lock.lock() else {
        return;
    };
    let (generation, old_child) = match manager.state.lock() {
        Ok(mut guard) => {
            guard.generation += 1;
            let next_generation = guard.generation;
            guard.status = build_status("starting", "正在启动本地服务…", None, &manager.data_dir, &manager.log_path);
            (next_generation, guard.child.take())
        }
        Err(_) => return,
    };
    if let Some(mut child) = old_child {
        terminate_child(&mut child);
    }
    let port = match pick_free_port() {
        Ok(port) => port,
        Err(error) => {
            manager.update_status(generation, "error", error, None);
            return;
        }
    };
    trace(&format!("sidecar: spawn requested port={port}"));
    append_log(
        &manager.log_path,
        &format!(
            "launch sidecar: node={} root={} port={} data={} workspace={}",
            manager.node_bin.display(),
            manager.server_root.display(),
            port,
            manager.data_dir.display(),
            manager.workspace_dir.display()
        ),
    );
    let spec = SpawnSpec {
        port,
        node_bin: manager.node_bin.clone(),
        server_root: manager.server_root.clone(),
        data_dir: manager.data_dir.clone(),
        workspace_dir: manager.workspace_dir.clone(),
        log_path: manager.log_path.clone(),
    };
    let mut child = match spawn_sidecar(&spec) {
        Ok(child) => child,
        Err(error) => {
            append_log(&manager.log_path, &format!("spawn failed: {error}"));
            manager.update_status(generation, "error", error, None);
            return;
        }
    };
    trace(&format!("sidecar: spawned pid={}", child.id()));
    match manager.state.lock() {
        Ok(mut guard) if guard.generation == generation => {
            guard.child = Some(child);
            guard.status = build_status(
                "starting",
                format!("正在唤醒 maharness 内核（端口 {port}）…"),
                None,
                &manager.data_dir,
                &manager.log_path,
            );
        }
        _ => {
            terminate_child(&mut child);
            return;
        }
    }
    drop(_guard);
    let app_handle = app.clone();
    let manager_handle = manager.clone();
    trace("monitor: thread start");
    thread::spawn(move || monitor_start(app_handle, manager_handle, generation, port));
}

#[tauri::command]
fn desktop_trace_mark(label: String) {
    trace(&format!("mark: {}", sanitize_mark(&label)));
}

#[tauri::command]
fn desktop_status(manager: State<'_, Arc<SidecarManager>>) -> DesktopStatus {
    manager.status()
}

#[tauri::command]
fn desktop_retry_start(app: AppHandle, manager: State<'_, Arc<SidecarManager>>) -> Result<(), String> {
    let manager = manager.inner().clone();
    thread::spawn(move || start_sidecar(&app, &manager));
    Ok(())
}

#[tauri::command]
fn desktop_open_logs(manager: State<'_, Arc<SidecarManager>>) -> Result<(), String> {
    let path = manager.log_path.clone();
    open_logs_path(&path)
}

fn open_logs_path(path: &Path) -> Result<(), String> {
    if !path.is_file() {
        append_log(path, "log opened before any output");
    }
    #[cfg(windows)]
    {
        let selector = format!("/select,{}", path.display());
        let mut cmd = Command::new("explorer");
        cmd.arg(selector);
        hide_console(&mut cmd);
        cmd.spawn().map_err(|e| format!("无法打开日志目录: {e}"))?;
    }
    #[cfg(not(windows))]
    {
        let _ = path;
    }
    Ok(())
}

/// 显示主窗口；若此前因最小化到托盘而休眠，则按需重新拉起本地后端。
fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        let manager = app.state::<Arc<SidecarManager>>().inner().clone();
        if manager.status().state == "suspended" {
            trace("resume: show_main_window restarting sidecar");
            let app_handle = app.clone();
            thread::spawn(move || start_sidecar(&app_handle, &manager));
        }
    }
}

fn suspend_to_tray(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
    let manager = app.state::<Arc<SidecarManager>>();
    manager.suspend();
}

fn setup_tray(app: &tauri::App, exit_allowed: Arc<AtomicBool>) -> Result<(), Box<dyn std::error::Error>> {
    let show = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
    let hide = MenuItem::with_id(app, "hide", "隐藏并休眠", true, None::<&str>)?;
    let logs = MenuItem::with_id(app, "logs", "打开日志", true, None::<&str>)?;
    let check_update = MenuItem::with_id(app, "check-update", "检查更新", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出 maharness", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &hide, &logs, &check_update, &quit])?;
    let mut builder = TrayIconBuilder::with_id("maharness-tray")
        .menu(&menu)
        .show_menu_on_left_click(false);
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "show" => show_main_window(app),
            "hide" => suspend_to_tray(app),
            "logs" => {
                let manager = app.state::<Arc<SidecarManager>>();
                let _ = open_logs_path(&manager.log_path);
            }
            "check-update" => {
                let manager = app.state::<Arc<SidecarManager>>().inner().clone();
                updater::run_update_check(app.clone(), manager.data_dir.clone(), manager.log_path.clone());
            }
            "quit" => {
                exit_allowed.store(true, Ordering::SeqCst);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = START.set(Instant::now());
    trace("run: enter");
    let should_exit = Arc::new(AtomicBool::new(false));
    let exit_flag = should_exit.clone();
    let exit_allowed = Arc::new(AtomicBool::new(false));
    let setup_exit_allowed = exit_allowed.clone();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .invoke_handler(tauri::generate_handler![
            desktop_status,
            desktop_retry_start,
            desktop_open_logs,
            desktop_trace_mark
        ])
        .setup(move |app| {
            trace("setup: enter");
            let handle = app.handle().clone();
            let manager = Arc::new(
                SidecarManager::new(&handle)
                    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?,
            );
            trace(&format!("setup: manager ready data={}", manager.data_dir.display()));
            let serial_start = std::env::var("MAHARNESS_DESKTOP_SERIAL_START").ok().as_deref() == Some("1");
            if !serial_start {
                trace("setup: early sidecar start (overlap window build)");
                let start_handle = handle.clone();
                let start_manager = manager.clone();
                thread::spawn(move || start_sidecar(&start_handle, &start_manager));
            }
            let webview_dir = manager.data_dir.join("webview");
            fs::create_dir_all(&webview_dir)
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, format!("无法创建 WebView 数据目录: {e}")))?;
            trace("setup: building window");
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("maharness")
                .inner_size(1440.0, 900.0)
                .min_inner_size(1080.0, 720.0)
                .center()
                .resizable(true)
                .background_color(WINDOW_BACKGROUND)
                .data_directory(webview_dir)
                .on_page_load(|_window, payload| {
                    let phase = match payload.event() {
                        PageLoadEvent::Started => "started",
                        PageLoadEvent::Finished => "finished",
                    };
                    trace(&format!("page: {phase} url={}", payload.url()));
                    if matches!(payload.event(), PageLoadEvent::Finished) && !NAV_STARTED.load(Ordering::Acquire) {
                        SPLASH_LOADED.store(true, Ordering::Release);
                    }
                })
                .build()
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, format!("无法创建主窗口: {e}")))?;
            app.manage(manager.clone());
            app.manage(setup_exit_allowed.clone());
            setup_tray(app, setup_exit_allowed.clone())?;
            if let Some(window) = app.get_webview_window("main") {
                let close_handle = handle.clone();
                let close_exit_allowed = setup_exit_allowed.clone();
                window.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        if !close_exit_allowed.load(Ordering::SeqCst) {
                            api.prevent_close();
                            suspend_to_tray(&close_handle);
                        }
                    }
                });
            }
            trace("setup: window built, tray ready");
            if serial_start {
                trace("setup: serial sidecar start after window build");
                let start_handle = handle.clone();
                let start_manager = manager.clone();
                thread::spawn(move || start_sidecar(&start_handle, &start_manager));
            }
            trace("setup: done");
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building maharness desktop");
    trace("run: builder finished");
    app.run(move |app_handle, event| {
        if let RunEvent::Exit = event {
            if !exit_flag.swap(true, Ordering::SeqCst) {
                let manager = app_handle.state::<Arc<SidecarManager>>();
                manager.shutdown();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_a_listening_port() {
        let port = pick_free_port().expect("free port");
        assert!(port > 0);
    }

    #[test]
    fn health_check_rejects_closed_port() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        drop(listener);
        assert!(!health_ok(port));
    }

    #[test]
    fn sidecar_prefers_precompiled_bundle() {
        let dir = std::env::temp_dir().join(format!("maharness-desktop-bundle-test-{}", now_secs()));
        fs::create_dir_all(dir.join("scripts").join("dist")).expect("mkdir");
        fs::write(compiled_sidecar(&dir), "").expect("write");
        assert!(is_server_root(&dir));
        let args = sidecar_args(&dir);
        assert_eq!(args.len(), 1);
        assert!(args[0].to_string_lossy().ends_with("desktop-sidecar.mjs"));
        assert!(!args.iter().any(|arg| arg.to_string_lossy().contains("tsx")));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sidecar_uses_single_process_tsx_loader() {
        let dir = std::env::temp_dir().join(format!("maharness-desktop-tsx-test-{}", now_secs()));
        fs::create_dir_all(dir.join("scripts")).expect("mkdir scripts");
        fs::create_dir_all(dir.join("node_modules").join("tsx").join("dist")).expect("mkdir tsx");
        fs::write(dir.join("scripts").join("desktop-sidecar.ts"), "").expect("write");
        fs::write(dir.join("node_modules").join("tsx").join("dist").join("loader.mjs"), "").expect("write");
        assert!(is_server_root(&dir));
        let args = sidecar_args(&dir);
        assert_eq!(args[0], OsString::from("--import"));
        assert_eq!(args[1], OsString::from("tsx"));
        assert!(args[2].to_string_lossy().ends_with("desktop-sidecar.ts"));
        assert!(!args.iter().any(|arg| arg.to_string_lossy().contains("cli.mjs")));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn trace_mark_sanitizes_control_chars_and_caps_length() {
        assert_eq!(sanitize_mark("a\nb\tc\rd"), "abcd");
        assert_eq!(sanitize_mark(&"x".repeat(200)).len(), 64);
    }

    #[test]
    fn log_tail_keeps_last_characters() {
        let dir = std::env::temp_dir().join(format!("maharness-desktop-test-{}", now_secs()));
        fs::create_dir_all(&dir).expect("mkdir");
        let file = dir.join("tail.log");
        fs::write(&file, "abcdefg").expect("write");
        assert_eq!(read_log_tail(&file, 3), "efg");
        let _ = fs::remove_dir_all(&dir);
    }
}
