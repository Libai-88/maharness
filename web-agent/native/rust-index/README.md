# maharness-native（选择性 Rust 原生热路径）

当前仅提供一个子命令：

```powershell
# stdin: {"files":[{"rel":"a.txt","abs":"D:\\workspace\\a.txt"}]}
maharness-native.exe hash-files
```

- 输入输出均为 UTF-8 JSON；并行（最多 8 线程）读取文件并计算 SHA-256，返回 `rel/real/size/mtimeMs/hash` 或 `skip(changed-while-reading)`。
- **安全边界不在本程序内**：哪些文件允许进入快照（`.env` / `data/` 敏感路径、`kernel/` / `core/chat/` 保护路径、符号链接、超大文件、预算上限）全部由 TypeScript 侧 `snapshot-index.ts` 与 `snapshot-index-native.ts` 校验；本程序只处理已通过 TS 初筛的文件。
- TS 侧在启用前会按 `bin/SHA256SUMS` 校验二进制完整性；缺失、校验失败、超时或输出异常时自动回退原 TS 索引（也支持 `MAHARNESS_DISABLE_NATIVE_INDEX=1` 强制回退）。
- 重新构建（离线，使用本机 Cargo 缓存）：

```powershell
./build.ps1
```
