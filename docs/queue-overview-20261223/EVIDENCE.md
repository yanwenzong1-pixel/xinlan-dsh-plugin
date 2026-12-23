# 运行中会话队列概览（v0.3.0 / v0.3.1）验收证据 — 2026-12-23

对应任务：`SPEC — dsh-external/dsh-dialogue-alert-message` 增补「运行中会话队列概览」扩展（用户参考图：点击左下角「对话: N，余额: Y.YY元」这一行弹出监控小弹窗）。
v0.3.1（用户指令 2026-12-23）：**只有点击 message（触发器）才能打开/关闭弹窗；点击其它任何位置、按 Esc 均不关闭（弹窗常驻）**；仅当侧栏切到窄轨、触发器消失时自动关闭。

## 命令与结果（2026-12-23 22:35 +08:00）

| 命令 | 结果 |
|---|---|
| `node --test`（插件目录） | **91/91 通过**（既有 74 + `queue-overview` 8 + `queue-overview-wiring` 9） |
| `node integration-check.mjs` | **ALL INTEGRATION SCENARIOS PASS**（5/5，宿主链路不变） |
| `node scripts/e2e-queue-overview.mjs --live` | **27/27 通过**（A 确定性组件 19 + B 真机只读冒烟 8）；完整日志见 `e2e-20261223.txt` |
| `node scripts/build.ps1` | tsc 0、tsdown 0；`lib/client.js` 29,552 B；新增 `lib/lib/queue-overview.js` 等 |

环境变量：`PW_PATH`（playwright 1.61.1）、`DSH_CHECKOUT`、`DSH_AUTH_HELPER`、`DSH_HOME`（staging-home）。

## 真机实测读数（dev 3090，只读；末次 22:35）

- 状态栏触发器：`对话: 68079，余额: 57.15元`（宽 169.1px，位于侧栏底部）；点击弹窗：
  - portal 到 `body`，宽 **288px**、高 176px、位于触发器上方 **8px**，`z-index: 300`，`role="dialog"`；
  - 打开耗时 **53ms**（阈值 < 1500ms）；打开时触发器 `title` 移除、`aria-expanded=true`；
  - 数据快照：2 个工作区分组、多个运行中会话（首行示例：`⌛️-20-待办维护 排队 14`；会话与排队数随宿主运行态实时变化）。
- 再次点击触发器关闭：✔；点击触发器与弹窗之外：**不关闭（常驻）**✔；弹窗内点击：不关闭 ✔；`Esc`：**不关闭（常驻）**✔；再次点击触发器：关闭 ✔。
- 弹窗内无按钮/链接（只读）✔；无本插件相关 JS 错误 ✔。

## 确定性组件 E2E 覆盖（真实 `lib/client.js` + React 18 UMD + 受控同形快照）

- 打开 / 再次点击关闭 / 点击外部与 Esc **不关闭**（常驻）/ 弹窗内点击不关闭 / 只有触发器能关 / 触发器 title 抑制 / aria / portal / 定位 / 宽 288 / 层级；
- 空态「暂无运行中的会话」、加载态「正在读取会话状态…」、错误态「会话状态暂不可用」；
- 队列数量动态 0→3→1；运行态消失 → 空态；新运行会话出现 → 行出现；跨工作区重复只算第一次；`next-step` 不计入排队；
- 400 行 / 40 工作区大量数据：**打开至 400 行 60ms**、弹窗高度 320 内部滚动、无新增请求；
- 关闭态：`useSessions`/`useWorkspaces` hook 调用 **0**、无弹窗 DOM；
- 打开态空闲 700ms：hook 调用与 fetch 数不增长（无轮询）；
- 紧凑图标（宽侧栏但空间不足）同样可点击打开；单行 nowrap + ellipsis。

## 截图

- [live-open.png](live-open.png)：dev 3090 真机打开态（真实会话分组与排队数，浅色主题）。
- [harness-open.png](harness-open.png)：确定性夹具（项目甲/乙、排队 2/1/0）。
- [harness-empty.png](harness-empty.png)：空态。
- [harness-large-400.png](harness-large-400.png)：400 行压力场景。

## 关键文件

- 规格：[SPEC.md](../../dsh-dialogue-alert-message/SPEC.md)（§2.1/§2.2/§4.2 为本次扩展；§6 验收项、§7 变更记录含 v0.3.1 交互调整）。
- 纯函数叶子：`dsh-dialogue-alert-message/src/lib/queue-overview.ts` + `test/queue-overview.test.mjs`。
- 客户端接线：`dsh-dialogue-alert-message/src/client/index.ts` + `test/queue-overview-wiring.test.mjs`。
- 端到端：`dsh-dialogue-alert-message/scripts/e2e-queue-overview.mjs`。
- 说明：[README.md](../../dsh-dialogue-alert-message/README.md)（v0.3.1）。
