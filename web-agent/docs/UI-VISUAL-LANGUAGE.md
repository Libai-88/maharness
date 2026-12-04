# 界面视觉语言（v1）

一句话：**浅色是暖纸上的白瓷，深色是墨色里的玻璃。** 层次靠投影与折射产生，不靠描边围出格子。

改任何页面前先读这篇。它只写「不这么做就一定跑偏」的部分，具体数值以 `ui/src/index.css` 为准（那里是唯一真源）。

## 三条原则

1. **面靠投影浮起，不靠边框圈住。** 卡片默认无感边框 + 柔投影；只有需要「可交互的输入面」时才用实边框。
2. **选中态是白底小药丸（浅色）/ 玻璃亮片（深色）**，不是深色块、不是左侧竖条。见 `.nav-pill[data-active="true"]`。
3. **深色必须有光晕可折射。** 主内容区挂着 `.app-canvas`（`--ambient` 三层径向渐变）；把背景做成近纯黑，玻璃就退化成灰块。

## Token

| 令牌 | 用途 | 说明 |
| --- | --- | --- |
| `--radius` = `0.875rem` | 全局圆角基准 | `rounded-xl`≈控件、`rounded-2xl`≈卡片/浮层 |
| `--elev-2xs…xl` | 全部阴影 | 已映射到 `shadow-2xs…xl`，**不要写裸 `shadow-[...]`** |
| `--glass-bg / --glass-border / --glass-highlight` | 玻璃面三件套 | 配合 `backdrop-blur-xl backdrop-saturate-150` |
| `--ambient` | 环境光 | 只挂在 `.app-canvas` 与 `body` |
| `--brand-primary/secondary/accent` | 品牌三色 | 由 `maharness-brand` 切换（暖砂 / 墨灰 / 苔绿） |

改主题只碰 `index.css` 的 `:root` 与 `.dark` 两块；组件里禁止写死十六进制颜色（品牌图除外）。

## 字号阶梯

| 位置 | 规格 |
| --- | --- |
| 页面主标题 | `text-2xl font-semibold tracking-[-0.02em]` |
| 分节标题 | `text-[13px] font-semibold` + 细线分隔（见 `SettingsHeading`） |
| 正文 / 对话 | `text-[15px] leading-[1.7~1.75]` |
| 次要说明 | `text-[13px]` 或 `text-xs` + `text-muted-foreground` |
| 表头 | `text-[11px] uppercase tracking-wide text-muted-foreground` |

## 组件配方

- **卡片**：`rounded-2xl border-border/70 shadow-sm`，深色叠 `backdrop-blur-xl`。
- **主按钮**：`rounded-xl` + `.primary-glow`，按下 `active:scale-[0.98]`。次级操作一律 `outline`。
- **输入**：`h-9 rounded-xl bg-background/70 shadow-2xs`，聚焦时边框转 `ring` 并加 `ring-3 ring-ring/25`。
- **浮层**（弹窗/下拉/命令面板）：`rounded-2xl border-border/70 shadow-lg backdrop-blur-xl backdrop-saturate-150`。
- **空态**：`EmptyHint`（`components/ui/empty.tsx`）——圆角卡片 + 图标 + 一句话；页面级空态用 `Empty` 再套 `rounded-2xl bg-card/40`。
- **列表行**：`h-8 rounded-lg text-[13px] font-normal`，hover 才起底色；禁止每行自带边框。
- **可展开的推理/过程行**：圆角胶囊 + hover 底色（见 `ui/trace.tsx`）。

## 禁忌

- **不要紫色**。`--purple` 只为图表第 4 色保留，界面元素一律不用。
- **不要印章、复古徽记、拟物金属质感图标**。图标只用 `lucide-react`，线性、`size-4` 起。
- **不要硬边方框**：`rounded-md` 以下的面在正文区一律视为跑偏。
- **不要深色近纯黑**：底色 `#0f0f11` 起，面板靠半透明与 1px 高光分层。
- **不要用大段说明文字填空**：空态最多两行。

## 新增页面的检查清单

1. 页面主标题走「`text-2xl` 标题 + 一行 `text-[13px]` 描述」，不要裸 `<h1>`。
2. 列表/卡片用 `Card`，不要自己拼 `border + rounded`。
3. 空态用 `EmptyHint`，不要 `<p>暂无…</p>`。
4. 深浅两套都截一次图（`localStorage['maharness-theme']` 设 `light` / `dark`），确认深色里玻璃仍能读出层次。
5. 无紫色、无印章风图标、无写死颜色。
6. 开着 dev server 跑一次 `npm --prefix ui run sweep`：它会遍历 8 个主视图和 3 个插件页，任何 console error、页面异常或失败请求都会打出来。

## 改完怎么验（顺序别弄反）

1. `node ./node_modules/typescript/bin/tsc --noEmit -p ui/tsconfig.json`（在 `web-agent` 下）。
2. `npm --prefix ui run build` —— **e2e 跑的是 `ui/dist`，不 build 就是在验上一版**。这一条吃过亏：九批改完直接跑 e2e，10 个失败里有 3 个是旧包里的颜色，新的反而没被测到。
3. `node node_modules/@playwright/test/cli.js test --reporter=line --workers=1`（在 `ui` 下），125 项。
4. 单测与门禁：`node scripts/run-tests.mjs`（1,529 项）、`node scripts/check-complexity.mjs`。
