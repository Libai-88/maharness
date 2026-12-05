---
name: windows-file-edit-verify
description: 在 Windows 工作区做小范围文件修改时，先读原文、只改目标字段、改完立刻复核；适合配置修改、追加一行、生成小产物这类任务。
triggers:
  - 修改配置
  - 改端口
  - 追加一行
  - 小范围文件修改
applies-when:
  - 目标文件已存在且只需局部修改
  - 修改后可以用读文件或命令复核
reject-when:
  - 需要大范围重写或迁移目录
  - 目标文件是二进制或 Office 文档
input: 目标文件路径与要改的字段
output: 修改后的文件与复核结果
---

# Windows 小范围文件修改

1. 先用 `read_file` 读目标文件，确认原始内容与字段位置；不要凭记忆改。
2. 用 `edit_file` 做最小替换，只动目标字段；需要追加时保留原内容。
3. 改完立刻用 `read_file`（或 `powershell_execute` 的只读命令）复核：文件仍可解析、非目标字段未变、追加内容在正确位置。
4. 复核通过后再回答；复核失败就修正，不要假设成功。
