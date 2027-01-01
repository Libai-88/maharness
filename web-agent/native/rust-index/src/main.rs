//! maharness-native —— 选择性 Rust 原生热路径 helper。
//!
//! 子命令 `hash-files`：从 stdin 读取 `{ "files": [{ "rel", "abs" }] }`，
//! 并行读取并计算 SHA-256，stdout 返回逐文件结果；路径沙箱/敏感策略仍由 TS 侧校验。
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Read;
use std::path::Path;
use std::time::UNIX_EPOCH;

#[derive(Deserialize)]
struct Job {
    rel: String,
    abs: String,
}

#[derive(Deserialize)]
struct Request {
    files: Vec<Job>,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
enum Outcome {
    Ok {
        rel: String,
        real: String,
        size: u64,
        #[serde(rename = "mtimeMs")]
        mtime_ms: f64,
        hash: String,
    },
    Skip {
        rel: String,
        reason: &'static str,
    },
}

#[derive(Serialize)]
struct Response {
    results: Vec<Outcome>,
}

fn skip(rel: &str, reason: &'static str) -> Outcome {
    Outcome::Skip {
        rel: rel.to_owned(),
        reason,
    }
}

fn display_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_owned()
    } else {
        raw.into_owned()
    }
}

fn hex_digest(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

fn process_one(job: &Job) -> Outcome {
    let real = match fs::canonicalize(&job.abs) {
        Ok(path) => path,
        Err(_) => return skip(&job.rel, "changed-while-reading"),
    };
    let data = match fs::read(&real) {
        Ok(bytes) => bytes,
        Err(_) => return skip(&job.rel, "changed-while-reading"),
    };
    let meta = match fs::metadata(&real) {
        Ok(metadata) => metadata,
        Err(_) => return skip(&job.rel, "changed-while-reading"),
    };
    if meta.len() != data.len() as u64 {
        return skip(&job.rel, "changed-while-reading");
    }
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs_f64() * 1000.0)
        .unwrap_or(0.0);
    Outcome::Ok {
        rel: job.rel.clone(),
        real: display_path(&real),
        size: data.len() as u64,
        mtime_ms,
        hash: hex_digest(&data),
    }
}

fn hash_files() -> Result<(), String> {
    let mut input = String::new();
    std::io::stdin()
        .read_to_string(&mut input)
        .map_err(|error| format!("读取 stdin 失败: {error}"))?;
    let request: Request = serde_json::from_str(&input).map_err(|error| format!("解析请求失败: {error}"))?;
    if request.files.is_empty() {
        println!("{{\"results\":[]}}");
        return Ok(());
    }
    let threads = std::thread::available_parallelism()
        .map(|value| value.get())
        .unwrap_or(4)
        .clamp(1, 8)
        .min(request.files.len());
    let chunk_size = request.files.len().div_ceil(threads);
    let results: Vec<Outcome> = std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for chunk in request.files.chunks(chunk_size) {
            handles.push(scope.spawn(move || chunk.iter().map(process_one).collect::<Vec<_>>()));
        }
        let mut all = Vec::with_capacity(request.files.len());
        for handle in handles {
            match handle.join() {
                Ok(part) => all.extend(part),
                Err(_) => return Vec::new(),
            }
        }
        all
    });
    if results.len() != request.files.len() {
        return Err("worker 线程异常，拒绝返回不完整结果".to_owned());
    }
    let output = serde_json::to_string(&Response { results }).map_err(|error| format!("序列化失败: {error}"))?;
    println!("{output}");
    Ok(())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let result = match args.get(1).map(String::as_str) {
        Some("hash-files") => hash_files(),
        _ => Err("用法: maharness-native hash-files".to_owned()),
    };
    if let Err(error) = result {
        eprintln!("[maharness-native] {error}");
        std::process::exit(2);
    }
}
