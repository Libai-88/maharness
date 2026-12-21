---
name: skill-authoring
description: 如何编写一个 maharness skill。需要给 Agent 增加可复用的能力指南/知识包时使用（含格式规范、质量要求、使用场景）。
triggers:
  - 编写技能
  - 新增知识包
  - 固化可复用流程
applies-when:
  - 需要新增或修改 SKILL.md
  - 需要为 Agent 沉淀方法论
reject-when:
  - 任务只需要修改可执行代码
  - 已有技能完全覆盖当前需求
input: 技能名称、适用任务、流程规范和质量要求
output: 带 frontmatter 的 SKILL.md、正例和拒绝条件
---

# Skill 编写指南

## 什么是 skill
skill 是给 Agent 的可复用能力指南：一个目录 + 一份 `SKILL.md`（带 frontmatter）。它不是代码插件，而是"知识包"——Agent 在需要时通过 `list_skills` / `get_skill` 按需读取。适合：重复性任务流程、领域知识、自我改造规范。

## 何时创建 skill
- 用户反复做同一类任务（如"写周报""代码审查"）；
- 需要特定领域知识才能做好（如 Windows 批处理规范）；
- 你（Agent）发现自己重复犯同类错误——写一条 skill 固化修正规则；
- 自我改造前先看 `agent-self-design`，写插件前先看 `plugin-authoring`。

## 格式规范

技能 frontmatter 应声明 `triggers`、`applies-when`、`reject-when`、`input` 和 `output`；索引会校验这五项并对缺失字段返回 `contractWarnings`，旧技能仍可被发现。

```
skill-name/
└── SKILL.md
```
SKILL.md：
```markdown
---
name: skill-name            # 小写连字符，与目录同名
description: 一句话描述触发场景（Agent 据此判断何时读取）
---

正文：给 Agent 的可执行指导，含步骤、规则、示例。
```

## 质量要求
1. **description 精确**：写清"何时用"，宁可具体不可宽泛；
2. **正文可执行**：步骤化、给示例，避免空泛原则；
3. **小而专注**：一个 skill 只解决一个问题。`get_skill` 会返回正文全文（不截断），正文越长越占模型上下文，建议控制在 3000 字符内；附带的长资料放 `references/`，用 `get_skill_file` 按需读取；
4. **可验证**：包含自查清单或验收点。

## 安装与分发
- 本地分发：放入 `market/` 目录（web 端「设置 → Skills」一键安装）；
- 在线安装：在「设置 → Skills → 在线技能市场」搜索并安装（ModelScope 技能中心，需联网）；
- 已安装的存于 `data/skills/`，随插件热加载即时可用。
