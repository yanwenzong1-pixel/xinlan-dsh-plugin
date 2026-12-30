# dev 证据 — dsh-dialogue-alert-message v0.4.0（弹窗 75vh + 「即将执行」区块）

- 任务：team task-1（按 `atomic-plan.md` 的 S1–S7，TDD 红→绿）
- 目标插件：`<repo>\dsh-dialogue-alert-message`
- 完成时间：2026-12-30 02:1x（Asia/Shanghai）；Node v24.21.0
- 构建环境：`DSH_CHECKOUT=<dsh-checkout>`；
  `PW_PATH=<repo>\node_modules\.pnpm\node_modules\playwright\index.js`；
  live 另设 `DSH_AUTH_HELPER=<sibling-repo>\scripts\lib\dsh-auth-cookie.mjs`（`DSH_HOME` 已指向 staging-home）
- 原始日志（本目录）：`e2e-red-before-impl.log`、`e2e-green-run1.log`、`e2e-green-run2.log`、`e2e-deterministic-final.log`、`e2e-live.log`、`unit-final.log`、`build.log`、`integration-check.log`；
  读数/截图：`e2e/e2e-readings.json`、`e2e/harness-*.png`、`e2e/live-open.png`（均在本次证据目录，**未覆盖** `docs/queue-overview-20261223/` 旧证据）

## 0. 基线（Lead 冻结）

`node --test` 91/91；确定性 E2E 19/19；`npm run typecheck` 基线记为可用（本机复跑见「偏差 D4」）。

## 1. S1 纯函数叶子（`test/upcoming-schedules.test.mjs` → `src/lib/upcoming-schedules.ts`）

**RED**（先写测试，实现文件不存在）：

```
$ node --test test/upcoming-schedules.test.mjs
Error [ERR_MODULE_NOT_FOUND]: Cannot find module .../src/lib/upcoming-schedules.ts
✖ test\upcoming-schedules.test.mjs
ℹ tests 1  ℹ pass 0  ℹ fail 1
EXIT=1
```

**GREEN**（实现后；中间修正 2 处测试期望按实际码点排序，非实现问题）：

```
✔ 常量：文案与窗口固定（用户已确认口径）
✔ U1 窗口过滤：仅 0 < dueAt-now <= 600000
✔ U2 状态过滤：仅 active 纳入；kind 未知/缺失不丢数据
✔ U3 排序稳定：dueAt 升序 → title 升序 → id 升序；输入顺序不影响结果
✔ U4 倒计时：向上取整到秒，mm:ss；非正/非法 → 00:00
✔ U5 边界：dueAt-now===600000 纳入；600001 排除；dueAt===now 排除；dueAt<now 排除
✔ U6 绝对时间/时区：同一 UTC 瞬间的不同写法数值一致；非法日期跳过
✔ U7 坏数据防御：非数组/坏条目/坏字段/重复 id/坏 now 一律不抛错且无 NaN
✔ U7b 不修改输入：entries 及其条目在调用前后深度相等
✔ U8 parseScheduleCatalog：只接受 {ok:true,value:数组}
✔ U8b 解析后直接喂给过滤：ok:false 与空数组语义可区分（调用方决定失败/空态）
ℹ tests 11  ℹ pass 11  ℹ fail 0  EXIT=0
```

覆盖计划 §3 U1–U8 + 常量/不修改输入/解析语义；边界含 `dueAt===now`、`dueAt-now===600000/600001`、`now` 非有限、`ok:false`、`value` 非数组、缺字段、重复 id、时区表示、倒计时取整（含 60000.0001→01:01、3600000→60:00）。

## 2. S2–S4 接线门禁 + 确定性 E2E（先红后绿）

**新增门禁 RED**（测试先写，客户端未接线）：

```
$ node --test test/upcoming-wiring.test.mjs
✖ test\upcoming-wiring.test.mjs (missing source marker: function createScheduleSource()
ℹ tests 1  ℹ pass 0  ℹ fail 1  EXIT=1
```

**E2E RED**（`e2e-red-before-impl.log`，旧构建产物；新断言在旧客户端上失败/超时）：

```
✖ H6  ... openSched:{"calls":0,"changed":0,"reset":0,"active1s":0,"created1s":0}
✖ H19 跨会话/过滤/排序 ... {"ids":[],"countdowns":[],"calls":[0,0]}
✖ H20 行与标题契约 ... {"section":null,...}
✖ H21 刷新保留旧快照 ... {"during":{"rows":0,"state":null},"errored":{"state":null,...}}
✖ H22 单一 1s 时钟 ... {"a":[null,null],"timers":{"created1s":0,"active1s":0}}
✖ H23 首次加载态 ... {"loading":{"state":null,...}}
✖ H24 无 schedule 来源 ... {"state":null,...}
... H16 等待 20 条 upcoming 超时：page.waitForFunction: Timeout 5000ms exceeded（旧产物无该区块）
EXIT=1
```

**实现后 GREEN**：

- `node --test test/queue-overview-wiring.test.mjs test/upcoming-wiring.test.mjs` → 19/19（W1–W9 9 例 + U9a–U9j 10 例；既有 W3/W4/W5/W8 只读/唯一开关/无按钮/无外部关闭监听断言全部保留，仅按新布局补 W6/W7/W8/W9 结构断言）
- 确定性 E2E：`e2e-green-run2.log` / `e2e-deterministic-final.log` → **28/28**（H0–H18 原 19 项按新规格修订 H16 并扩展 H1/H6/H7/H8，新增 H19–H27）
- 构建产物：`lib/client.js` 含新文案/钩子/订阅/布局（U9j + W9）；`lib/index.js`（宿主半）未改

### 2.1 实测发现并修正的布局问题（重要）

首轮 GREEN（`e2e-green-run1.log`）按**计划字面** `upcoming flex: 0 1 auto` + 运行中 `flex: 1 1 auto` 时，400 行运行中数据下：

```
"running":[596,12160],"upcoming":{"h":28.546875,"maxHeight":"160px","list":[7,560]}
```

即 upcoming 区块被 flex-shrink 按比例压到 28.5px、列表仅 7px 高（行不可用，仅标题可见），不满足用户「有任务按行增长至区块上限后内部滚动」。

**修正**：upcoming 区块改 `flex: 0 0 auto`（固定不收缩，maxHeight 仍 `min(160px,35vh)`），由运行中滚动区吸收压缩；并在 E2E 增加强断言（H16/H20：section 高 ≈160、list clientHeight ≥100、running clientHeight >100；H25–H27：section 高 ≈ min(160, 35vh)）。修正后读数：

```
"panelH":675,"expectH":675,"runningScroll":[465,12160],"upcomingSectionH":160,"upcomingList":[138,560]
```

其余计划要求的样式/结构均按计划实现（panel flex column + overflow hidden；标题 `flex:0 0 auto` 共享；运行中滚动区 `1 1 auto/minHeight:0/overflowY:auto`；upcoming `min-height:0/overflow:hidden/max-height:min(160px,35vh)`、列表 `1 1 auto/minHeight:0/overflowY:auto`；窄屏宽 `min(288, max(0, vw-16))`；保留圆角 12/内边距 10/边框/z-index 300/fixed/上下留白）。

## 3. 测试/门禁结果（S5）

- 既有 `test/queue-overview-wiring.test.mjs` 仅必要修订：W6 增 panel flex column/overflow hidden/`flex:1 1 auto`/`minHeight:0`/`data-dsh-queue-scroll`；W7 增窄屏宽度夹紧与旧 320 上限移除；W8 增 upcoming 挂载与位置顺序；W9 增 v0.4.0 文案/钩子。**未删除任何既有断言**（只读、唯一开关、常驻、无按钮、关闭态零订阅均保留）。
- `test/client-shape.test.mjs` **未改**仍 12/12（`inject` 保持 `['slots','connection']`；旧 1s 轮询禁止断言保留）。
- `test/upcoming-wiring.test.mjs` 10 例：叶子导入/文案不硬编码、只读数据面（无 fetch/写方法/@Remote/新路由）、双事件订阅与卸载释放、单一 1s 时钟与清理、刷新保留快照/序号/取消标记、panel 与双滚动结构、75vh/宽度夹紧公式、共享标题/行样式令牌与两列行/无点击、状态分支与 28px 占位、构建产物。
- `test/upcoming-schedules.test.mjs` 11 例（见 §1）。

## 4. S7 全量验证（最终一次）

| 门禁 | 命令 | 结果 |
|---|---|---|
| 单元测试 | `node --test` | **112/112**（`unit-final.log`；= 原 91 + upcoming 11 + upcoming-wiring 10） |
| 集成检查 | `node integration-check.mjs` | **5/5 PASS**（`integration-check.log`） |
| 类型检查 | `node <DSH_CHECKOUT>/node_modules/typescript/bin/tsc -p tsconfig.json --noEmit`（TS 6.0.3） | **exit 0**（无输出） |
| 构建 | `$env:DSH_CHECKOUT=<repo>; powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build.ps1` | **exit 0**（`build.log`；`lib/client.js` 42490B，ModuleLoader factory OK；`lib/index.js` 宿主半无变化） |
| 确定性 E2E | `node scripts/e2e-queue-overview.mjs` | **28/28**（`e2e-deterministic-final.log`） |
| 真机只读冒烟 | `node scripts/e2e-queue-overview.mjs --live` | **9/9**（`e2e-live.log`；同次运行合计 **37/37**） |

## 5. E2E 读数摘要（`e2e/e2e-readings.json` + 日志）

- 1400×900，400 运行中 + 20 upcoming：打开 66ms；panel **675**（`expectH=675`，= min(75vh=675, 100dvh-32=868, 锚点空间 812)）；panel `overflow:hidden`、`clientHeight=scrollHeight=673`；
  运行中滚动区 465/12160；upcoming 区块 160（`maxHeight:160px`）、列表 138/560；标题栏在 panel 内可见；文档 `scrollHeight=900=innerHeight`、`scrollWidth=1400`、`scrollY=0`；打开不新增 fetch。
- 360×480：panel 288×360（x=12,y=41）；320×400：288×300（x=12,y=21）；160×400（触发器宽 100，紧凑图标）：144×300（x=8,y=20）；三者均：弹窗在视口内、宽 ≤ vw-16、标题栏可见、两列不溢出（倒计时距 panel 右 9–22px）、运行中/upcoming 各自滚动、无横向溢出、文档无全页滚动、区块无按钮/链接。
- H19：跨会话 `sess-A/B/C` 合并；`kind` 覆盖 `at/weekly/daily/every/cron`；`too-far(+900s)`、`expired(-1s)`、`inactive`、`canceled`、`deleted` 全部排除；排序 `early-a < tie-0(任务A) < tie-a < tie-b(任务B) < late-c < edge-window(+590s)` 与 `dueAt→title→id` 一致；倒计时 `00:31/01:01/01:01/01:01/01:31/09:51`（delta 0–2s 容差）。
- H20：两列（cells=2）、名称 `ellipsis`+`title` 全名、超长名确实截断、倒计时 `text-align:right`+`tabular-nums`+`nowrap`、行右 padding 0–10px；标题样式与「运行中会话」逐字段相等（fontSize 12px、fontWeight 600、color rgb(154,163,178)、lineHeight 18px、padding 0/8/4/8）；区块在运行中滚动区之下、panel 内底部（距底 9–15px）；区块内 interactive=0。
- H21：刷新 hold 期间旧 6 行仍在、无 loading 文案；release 后换成 2 行；`mode:error` → 区块 `error`/「定时任务暂不可用」/0 行而运行中 3 行仍在；`ok:true,value:'not-an-array'` 同样 error；`connection/reset` 触发重读（catalog +1）恢复 2 行。
- H22：`tick-a` 00:07→00:05、`tick-b` 00:41→00:39；再等 6s 后 `tick-a` 到期消失、仅剩 `tick-b`；`created1s=1, active1s=1`；tick 期间 catalog 读取数不变（7→7）、fetch 数不变（3→3）。
- H23：打开时 `state=loading`/「正在读取定时任务…」/高 28px/0 行；release 后出 1 行且倒计时合法（loading 仅首次）。
- H24：`available:false` → `state=empty`/「暂无 10 分钟内即将执行的任务」/28px/0 行。
- H8：关闭后 1.5s：`active1s=0`、`changed=0`、`reset=0`、catalog 读取不增长、未新建 1s 时钟；hooks 不增长。
- H1：关闭态 `catalog` 0 次、两订阅 0、1s 时钟 0；H6：打开后首读 1 次、两订阅各 1、1s 时钟 1（created=1）；H7：空闲 700ms hooks/fetch/catalog/created1s 均不增长。
- 真机 live（只读 3090）：打开 90ms；panel 288×288（内容高，< 75vh 上限）、位于触发器上方、视口内；运行中 4 行/2 分组；upcoming 真实读到 2 条：
  `U 门禁健康检查`（due 2026-12-29T18:07:30.155Z，00:57）与 `15分钟U回函门禁巡检`（due 2026-12-29T18:07:31.406Z，00:58），
  均两列、`cells=2`、标题/位置/无按钮断言通过、无本插件 JS 错误。未创建/编辑/删除任何定时任务、未发送消息、未重启服务。

## 6. 改动文件清单

- 新增：`src/lib/upcoming-schedules.ts`、`test/upcoming-schedules.test.mjs`、`test/upcoming-wiring.test.mjs`
- 修改：`src/client/index.ts`（共享样式常量、`createScheduleSource`、`UpcomingSchedules`、Surface 75vh/双滚动/窄屏宽度、`apply` 包装传参、`scheduleSource` 贯通 Popover/Live/Bar）、`test/queue-overview-wiring.test.mjs`（仅必要修订）、`scripts/e2e-queue-overview.mjs`（增强 harness（fakeCtx.get/on、1s 时钟埋点、schedule 假件）、H1/H6/H7/H8 扩展、H16 修订、新增 H19–H27、live L9、读数 JSON、docsDir 改本次证据目录）、`package.json`、`SPEC.md`、`README.md`、构建产物 `lib/client.js`/`lib/client.js.map`、`lib/lib/upcoming-schedules.js`/`.map`、`lib/types/lib/upcoming-schedules.d.ts`（后三者由 `scripts/build.ps1` 的 host tsc 按既有 `lib/lib/*` 布局生成；`lib/index.js` 宿主半未变）
- 证据：`docs/dialogue-alert-upcoming-20261230/dev-evidence.md`、`e2e/` 下读数与截图、各 `.log`
- 未改：`src/index.ts`（宿主半）、`docs/queue-overview-20261223/`、其它插件、DSH checkout、3090 服务、`atomic-plan.md`

## 7. 与计划的偏差（按磁盘/实测为准，均已在 SPEC/README/测试中写明）

- **D1 布局**：upcoming 区块 `flex: 0 0 auto`（计划字面 `0 1 auto`）。原因与读数见 §2.1：字面写法在 400 行运行中数据下把区块压到 28.5px/列表 7px。用户确认口径（位于最下方、上限 160/35vh、内部滚动、空/加载/错误 28px、随行增长）全部满足。
- **D2 `data-dsh-upcoming-due`**：输出 `scheduledAt` 解析后的规范 ISO（`new Date(dueAt).toISOString()`），不是原始字符串；`+08:00` 输入会规范化为 `Z`。叶子只返回 `{id,title,dueAt}`（按计划），DOM 由 `dueAt` 还原；E2E 用 ISO 夹具验证，单测 U6 覆盖多种时区写法解析等价。
- **D3 E2E 输出目录**：`docsDir` 由 `docs/queue-overview-20261223` 改为 `docs/dialogue-alert-upcoming-20261230/e2e`，避免覆盖既有 `live-open.png` 等旧证据（计划允许并说明）。
- **D4 `npm run typecheck` 在本机不可直接跑**（**已被修复轮 F5 取代，见 §9**）：插件 `node_modules` 无 `typescript`（`.bin` 仅 `tsdown.cmd`；`build.ps1` 的链接清单也不含 typescript），`npm run typecheck` 报 `'tsc' is not recognized`；基线「可用」未能复现。改用 DSH checkout 自带 `typescript@6.0.3`：`node <repo>/node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` → **exit 0**（TS 6.0.3 跑 TS 5.9 项目，无诊断输出）。未改 `package.json` scripts / 依赖。→ 修复轮已让 `npm run typecheck` 本机可用并覆盖 client（见 §9 F5）。
- **D5 新增稳定钩子**：运行中滚动区加 `data-dsh-queue-scroll="1"`、标题加 `data-dsh-upcoming-title`（放标题 div 上以便 E2E 比较计算样式）；为既有测试保留 `data-dsh-upcoming-list`/`state`/`row`/`due`/`countdown` 与 `data-dsh-upcoming="section"`。
- **D6 E2E 小修订**：H16 的 fetch 基线改为「打开前一刻」的计数（保持「打开不新增请求」意图，避免整套用例跨过 45s 兜底时误报）；H16 原 320 上限/panel overflowY 断言按新规格改为 75vh + panel 不滚 + 运行中区滚动；H1/H6/H7/H8 扩展为含 catalog/订阅/1s 时钟断言；新增 H24（无来源空态）、H25–H27（360×480/320×400/160×400）。
- **D7 其他实现细节**：upcoming 区块 `marginTop: 6`；共享样式常量放在 `apply` 与 `RunningIcon` 之间（现有接线切片保持有效）；`UpcomingSchedules`/`createScheduleSource` 追加在 `DialogueAlertBar` 之后（既有 barBody 断言仍成立）；标题 `data-dsh-upcoming-title` 在标题容器上。

## 8. 遗留风险 / 未验证项

- **事件实时性（R2）**：live 只读冒烟验证了「打开时读取」真实路径（读到 2 条真实 imminent 任务）；因禁止创建/编辑/删除定时任务，**未在真机改动任务来验证 `schedule/changed` 的端到端送达**（确定性 E2E H21 用同形假件验证了回调→重读→保留旧快照/恢复；`connection/reset` 同样仅用假件验证）。若宿主事件未送达，仅影响实时刷新，打开时读取与到期本地移除不受影响。
- **计时器漂移（R4）**：`setInterval(1000)` 不保证毫秒对齐；到期行在 `dueAt` 后 ≤1s 消失；倒计时向上取整避免提前归零。已验证 `tick-a` 在 6.5s 到期、8.4s 时已移除。
- **极小锚点空间（R3 相关）**（**修复轮 F1–F3 已处理，见 §9**）：upcoming 固定不收缩（D1）；若弹窗安全上限小于「标题+upcoming 160+内边距」（例如触发器贴顶且视口极矮，锚点空间 < ~210px），panel 的 `overflow:hidden` 可能裁掉 upcoming 底部。实测 360×480（360）、320×400（300）、160×400（300）均远大于该阈值，未触发；状态栏在底部时正常不受影响。
- **空态→有任务高度增长（R5）**：初始 28px 占位，首次出现多条任务时区块增长到上限，属用户确认的预期行为；E2E 未把该增长判为回归。
- **TS 版本偏差（D4）**：typecheck 用的是 checkout 的 TS 6.0.3，而非 package.json 声明的 `^5.9.0`；未发现诊断差异，但严格来说不是声明版本的编译器。
- **live 环境**：3090 为当前运行服务（未重启），测试以只读方式点击开/关弹窗、读取 DOM；未验证宿主重载/重新挂载后行为；未验证多标签页/断线重连的真机事件时序。
- **未做**：未增加虚拟列表（计划明确不做）；未对 `scheduledAt` 非 RFC3339 的特殊格式做兼容（按 `Date.parse` 结果处理，非法跳过）。

---

## 9. 修复轮（F1–F5，2026-12-30 02:2x–02:3x，task-3）

> 依据独立验收报告 §4.4/§4.5 的 F1–F5；先补/改测试并留 RED，再改实现转 GREEN。**未改** verifier 的 `verify-report.md`、`verifier-*` 产物与旧证据目录 `docs/queue-overview-20261223/`。

### 9.1 修复内容与公式

1. **F1/F2 极小视口裁切/运行中区被压到 0**（`src/client/index.ts` `UpcomingSchedules` section 样式）：
   - 旧：`maxHeight: 'min(160px, 35vh)'`；新：**`maxHeight: 'min(160px, 35vh, max(50px, calc(100dvh - 186px)))'`**。
   - 含义：`50px` = 标题 22 + 一行/空态 28；`186px` = 视口预算。底部触发器（行 bottom:40、高 32）时 panel 高 `P(h)=min(0.75h, h-32, h-88)`（h≥352 为 0.75h，否则 h-88），内容可用 `P-22`（边框 2 + 上下 padding 20）；
     固定占用 = 标题 22 + 区块 `S(h)=min(160, 0.35h, max(50, h-186))` + 上边距 6 = `28+S`；运行中区 = `P - 50 - S`。
   - 推导校验：h=190 → S=50、P=102、运行中 2（实测 panel 103/运行中 3，因夹具 trigger top 偏移 1px）；h=200 → S=50、P=112、运行中 12（实测 13）；
     h=240 → S=54、P=152、运行中 48（实测 49）；h=300 → S=105、P=212、运行中 57；h=400 → S=140、P=300、运行中 110；h=480 → S=160、P=360、运行中 150；
     h=900 → S=160、P=675、运行中 465。对 h≥190 有 `28+S ≤ h-110+22` 恒成立（分段验证：S≤h-186 于 190–286、S=0.35h 于 286–457、S=160 于 ≥457），故 panel 无溢出裁切且运行中区 ≥ h-188 > 0。
   - **最小支持视口高度：底部触发器 ≥190px；<190 不保证**（例：h=180 → P≈92–93、内容可用 70–71、固定占用 78 → 内容盒溢出约 7–8px；实测**无可见裁切**、运行中=0、底部 padding 被占 7–8px，可见裁切约 ≤177px——精确口径见 §10）。
2. **F3 极小锚点空间裁切**（`QUEUE_OVERVIEW_MIN_ABOVE`）：160 → **240**（≥ 弹窗最小内容高：标题 22 + upcoming 上限 160 + 上边距 6 + 运行中一行 28 + 上下 padding 20 + 边框 2 ≈ 238）。
   - 1400×900、400 运行中 + 8 upcoming：触发器 top=180（上方空间 165）→ 向下展开：panel 673（y=219..892）、运行中 463、区块 160、列表 138；
     top=200（上方空间 185）→ 向下展开：panel 653（y=239..892）、运行中 443；top=260（上方空间 245 ≥240）→ 仍向上：panel 245（y=8..253）、运行中 35；三者 `panel.scrollHeight = clientHeight`、不越视口。
3. **F4 README 逐文件测试数**：改为实际值（本次逐文件实测）：usage-stats 22、interruption 27、client-shape 12、host-integration 3、alarm-replay 2、footer-fit 7、host-loader-topology 1、queue-overview 8、queue-overview-wiring 9、upcoming-schedules 11、upcoming-wiring 10（合计 112）。
4. **F5 类型检查门禁**：
   - `scripts/build.ps1` 的 `$links` 增：`node_modules\typescript` → `$Checkout\node_modules\typescript`、`node_modules\@types\react` → `$Checkout\node_modules\@types\react`、`node_modules\@types\react-dom` → `$Checkout\node_modules\@types\react-dom`（三处 checkout 下均存在）。
   - 新增 `tsconfig.client.json`：target ES2023、module/moduleResolution NodeNext、lib [ES2023, DOM]、strict、jsx react、noEmit、skipLibCheck、esModuleInterop、forceConsistentCasingInFileNames、include `src/client`（带出 `src/lib`）；未用 any 绕过新代码类型，未发现客户端类型错误。
   - `package.json` `typecheck`：`node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit && node node_modules/typescript/bin/tsc -p tsconfig.client.json --noEmit`（本地 `node_modules/typescript` = checkout 的 6.0.3，与声明 `^5.9.0` 仍有版本偏差，如实记录）。
   - 修复过程中发现：编辑工具重写 `scripts/build.ps1` 后丢失 UTF-8 BOM，Windows PowerShell 5.1 按 ANSI 解析中文注释/字符串报 `The string is missing the terminator`（首次 build 失败 `fix-build.log` 初版）；已用 UTF-8 **BOM**（`EF BB BF`）重写该文件，之后 `npm run build` 成功。后续改 `scripts/build.ps1` 务必保留 BOM。

### 9.2 RED 证据（修复前）

- **接线/产物门禁 RED**（`fix-red-unit.log`，`node --test test/upcoming-wiring.test.mjs test/queue-overview-wiring.test.mjs`，旧源码/旧产物）：
  `✖ W9`（bundle 缺 `min(160px, 35vh, max(50px, calc(100dvh - 186px)))`）、`✖ U9f`（maxHeight 公式）、`✖ U9g`（`QUEUE_OVERVIEW_MIN_ABOVE = 240` 与 `openBelow` 阈值）、`✖ U9j`；`tests 19 / pass 15 / fail 4`，EXIT=1。
- **E2E RED**（`fix-red-e2e.log`，旧 `lib/client.js`，新增 9 例）：
  `❌ 28/37 通过` EXIT=1；`tiny-320x240`、`tiny-320x200`、`tiny-320x190`、`tiny-360x200`、`tiny-360x190`、`tiny-160x200` 全部失败（旧区块 `maxHeight=min(160,35vh)`：240 高 → 区块 84/运行中 18；200 高 → 区块 70/运行中 0/panel scrollHeight 118>110；190 高 → 区块 66.5/运行中 0/裁切）；
  `anchor-top-180`、`anchor-top-200`、`anchor-top-260` 在此次 RED 日志中因 harness 新字段写错（`rectOf` 返回 `y` 而非 `top`，`info.trigger.top` 为 undefined → 断言 `trigger.top>=0` 失败，日志中 `above=NaN`）而一并失败——已修正 harness 为 `info.trigger.y`；
  其中 **anchor-top-180/200 在旧实现下确为真实失败**（旧阈值 160：上方空间 165/185 ≥160 → 仍向上展开，panel 高 165/185，小于最小内容高，verifier 报告 F3 实测裁 35px/15px；新断言期望向下展开 panel 673/653），**anchor-top-260 是边界对照**（上方空间 245 ≥240 → 向上；旧实现同样向上，修正 harness 后在旧/新实现均应通过）。
- **F5 RED**：修复前 `npm run typecheck` = `'tsc' is not recognized`（exit 1；verifier 报告 §4.2 与旧 D4 记录），`tsconfig.json` `exclude: src/client` 不覆盖客户端源码。

### 9.3 GREEN 证据（修复后）

- 确定性 E2E（`fix-green-e2e.log`，新 `lib/client.js`）：**37/37** EXIT=0；新增 9 例全部通过；原 28 例（H0–H18 + H19–H27）全部通过（H16 读数不变：675 / 465/12160 / 160 / 138/560）。
- 单测（`fix-green-unit.log`）：**112/112**（未新增用例数；W9/U9f/U9g/U9j 为既有例内断言更新）。
- `npm run typecheck`（`fix-typecheck.log`）：**exit 0**（host + client 两次 tsc，无诊断输出）。
- `npm run build`（`fix-build.log`）：**exit 0**；`lib/client.js` 42937B；建好 typescript/@types/react/@types/react-dom junction。
- `node integration-check.mjs`（`fix-integration.log`）：**5/5 PASS**。
- live 只读冒烟（`fix-live.log`）：**46/46**（确定性 37 + live 9），EXIT=0；3090 PID 12088 未变，未创建/修改/删除定时任务、未发送消息、未重启。
- 极小视口读数（`e2e/e2e-readings.json` → `tiny`）：
  | 视口 | panel 高 | panel 溢出 | 运行中 clientHeight | 区块高 | 列表 clientHeight |
  |---|---|---|---|---|---|
  | 320×240 | 153 | 0 | 49 | 54 | 32 |
  | 320×200 | 113 | 0 | 13 | 50 | 28 |
  | 320×190 | 103 | 0 | 3 | 50 | 28 |
  | 360×200 | 113 | 0 | 13 | 50 | 28 |
  | 360×190 | 103 | 0 | 3 | 50 | 28 |
  | 160×200 | 112 | 0 | 12 | 50 | 28 |
  均：panel 在视口内、宽 ≤ vw-16、标题栏/区块可见、区块底距 panel 底 11px、列表可滚（scrollHeight 224 > clientHeight）、无全页滚动/横向溢出、无按钮。
- 锚点上移读数（`e2e/e2e-readings.json` → `anchors`）：top=180 → `openBelow:true`、panel 673、y=219、bottom=892、区块 160、运行中 463；top=200 → `openBelow:true`、panel 653、y=239、bottom=892、运行中 443；top=260 → `openBelow:false`、panel 245、y=8、bottom=253、运行中 35；均 scrollHeight=clientHeight、列表 138 可滚、标题栏可见、无全页滚动。
- 真机 live 读数（`e2e-readings.json` → `live`）：打开 105ms；panel 288×264（内容高，<75vh）；运行中 3 行/1 分组；upcoming 真实 3 条：`15分钟U回函门禁巡检` 01:13、`CPU 过高检查` 02:47、`02:30 日 K 与白皮书复查` 08:42（两列、单元格 2、atBottom/insideViewport、interactive 0）；L9 通过；无本插件 JS 错误。
- 证据日志（本目录）：`fix-red-unit.log`、`fix-red-e2e.log`、`fix-green-unit.log`、`fix-green-e2e.log`、`fix-typecheck.log`、`fix-build.log`、`fix-integration.log`、`fix-live.log`；读数/截图 `e2e/e2e-readings.json`、`e2e/harness-tiny-*.png`、`e2e/harness-anchor-top-*.png`。

### 9.4 修复轮改动文件

- 修改：`src/client/index.ts`（`QUEUE_OVERVIEW_MIN_ABOVE` 160→240；upcoming `maxHeight` 三项公式；注释/说明）、`test/upcoming-wiring.test.mjs`（U9f/U9g/U9j 公式与阈值断言）、`test/queue-overview-wiring.test.mjs`（W9 bundle 文案）、`scripts/e2e-queue-overview.mjs`（harness `setTriggerTop`、`readUpcoming.trigger`、极小视口 6 例、锚点上移 3 例、`readings.tiny`/`readings.anchors`）、`scripts/build.ps1`（+3 个 junction；恢复 UTF-8 BOM）、`package.json`（typecheck 脚本）、`SPEC.md`、`README.md`、构建产物 `lib/client.js`/`.map`
- 新增：`tsconfig.client.json`
- 证据：`dev-evidence.md` §9、`fix-*.log`、`e2e/harness-tiny-*.png`、`e2e/harness-anchor-top-*.png`、`e2e/e2e-readings.json`
- 未改：`src/index.ts`/`lib/index.js`（宿主半）、`src/lib/upcoming-schedules.ts`、`test/upcoming-schedules.test.mjs`、`test/client-shape.test.mjs`、旧证据目录、`verify-report.md` 与 `verifier-*` 产物、其它插件/DSH checkout/3090 服务

### 9.5 最终计数与剩余风险（修复轮后）

- `node --test` **112/112**（逐文件 22/27/12/3/2/7/1/8/9/11/10）；`npm run typecheck` **exit 0**（host+client）；`integration-check.mjs` **5/5**；`npm run build` **exit 0**；确定性 E2E **37/37**；live **9/9**（合计 **46/46**）；`lib/client.js` 42937B。
- 仍不保证：底部触发器视口高 **<190px**；触发器位于中部且**上下两侧空间都 < 约 238px** 的极端锚点场景（可能被 `overflow:hidden` 裁切）；`schedule/changed` 真机实时送达（禁改任务，仅打开时读取真机验证、事件/重连由假件验证）；`requestSeq` 乱序响应未构造 E2E；本地 tsc 6.0.3 与声明 `^5.9.0` 的版本偏差。
- 最小支持视口高度已写入 SPEC §4.2.3/§4.2.4 与 README 布局段：**190px（底部触发器）**，并删除了旧「贴顶且上下都窄」的不准确表述（改为「上下两侧空间都 < 约 238px 的极端锚点场景」）。

---

## 10. 文档/注释收尾（task-4，2026-12-30 02:3x；纯注释+文档，不重建、不改代码/产物）

> 依据 verifier 最终判定后的两处轻微项；**未改**任何代码、`lib/*` 产物、`scripts/build.ps1`（BOM 保持）、`test` 断言逻辑与旧证据目录。

### 10.1 改动

1. `test/upcoming-wiring.test.mjs` 注释同步为当前口径（仅注释，断言未动）：
   - 文件头布局段：改为 `flex:0 0 auto`、`maxHeight:min(160px, 35vh, max(50px, calc(100dvh - 186px)))`、`QUEUE_OVERVIEW_MIN_ABOVE = 240`，并写明 min 视口安全项含义（50=标题22+一行/空态28，186=视口预算，底部触发器 ≥190px）与负向对照（`0 1 auto` 为曾试过/已弃用）；
   - U9f 段注释：同步当前口径；保留「计划字面 `0 1 auto` 在 400 行运行中数据下被压到 28px/列表 7px」的历史注记。
2. SPEC §4.2.4「最小支持视口高度」示例改为实测可见口径：
   - 仍为 **最小支持 190px（底部触发器）**、`<190px` 不保证；
   - **180px：无可见裁切，但运行中列表 `clientHeight = 0`、底部 padding 被占约 7–8px（内容盒溢出约 7–8px）；可见裁切约从 `≤177px` 开始**（320×176 起约 1px；320×170 裁约 6–7px；320×160 裁约 16–17px）；
   - 同步 README 布局段与注意事项 15 的同句表述（README 原先无「180 时溢出约 8px」旧句，补充同一实测口径）。
3. `dev-evidence.md` §9.1 中「180 时溢出约 8px」补注指向 §10 的可见裁切口径；新增本节 §10。

### 10.2 实测探针（只读，不改插件）

- 探针：`_dev_probe_below190.mjs`（本目录；复用真实 `lib/client.js` + React 18 UMD + 同形快照：320 宽、400 运行中 + 8 upcoming、footer 行 `bottom:40/高 32`、触发器高 30；点击打开后读 DOM）；读数：`below-190-probe.json`（stdout）。
- 关键读数（`panel` 为弹窗高；`内容溢出` = `panel.scrollHeight - clientHeight`；`可见裁切` = section 底 − (panel 底 − 1)；`padding 被占` = section 底 − 内容盒底）：

  | 视口高 | panel 高 | 内容溢出 | 运行中 clientHeight | 区块高 / maxHeight | 可见裁切 | 底部 padding 被占 |
  |---|---|---|---|---|---|---|
  | 180 | 93 | 7 | 0 | 50 / 50px | **0** | 7 |
  | 179 | 92 | 8 | 0 | 50 / 50px | 0 | 8 |
  | 178 | 91 | 9 | 0 | 50 / 50px | 0 | 9 |
  | 177 | 90 | 10 | 0 | 50 / 50px | 0 | 10 |
  | 176 | 89 | 11 | 0 | 50 / 50px | **1** | 11 |
  | 175 | 88 | 12 | 0 | 50 / 50px | 2 | 12 |
  | 170 | 83 | 17 | 0 | 50 / 50px | **7** | 17 |
  | 160 | 73 | 27 | 0 | 50 / 50px | **17** | 27 |

  所有高度：`doc.scrollHeight = innerHeight`（无全页滚动）、`scrollWidth = 320`（无横向溢出）；区块高恒 50（标题 22 + 一行 28），列表/状态内部可见。
- 与 verifier 读数（170→6px、160→16px、180→8px）差 1px 系触发器几何（触发器高 30 vs 行高 32 的 1px 偏移）所致；文档按「约 6–7px / 16–17px、约 7–8px」双向表述，并同时列出两套实测值。

### 10.3 验证与未改动确认

- `node --test test/upcoming-wiring.test.mjs` → **10/10 pass，exit 0**（`task4-wiring-test.log`）；注释修改不影响门禁。
- **未重建、未改代码/产物**：`lib/client.js` sha16 仍 `8DE91A4EC1FAA23C`（与修复轮结束一致）、`src/client/index.ts` 仍 `1DA0C8DFAF34D640`、`scripts/build.ps1` 仍 `DC8F374D99D90510` 且首字节 `EF BB BF`（UTF-8 BOM 保持）；本轮仅改 `test/upcoming-wiring.test.mjs`（注释）、`SPEC.md`、`README.md`、`dev-evidence.md`（+ 新增只读探针两个文件）。
- 未重跑 build/typecheck/E2E/live（无代码/产物变化，避免无意义重建）；task-3 的全量门禁结果（typecheck exit 0、unit 112/112、integration 5/5、build exit 0、确定性 E2E 37/37、live 9/9=46/46）仍为代表当前代码/产物的读数。
- 未改 `verify-report.md`、verifier 产物、`docs/queue-overview-20261223/`、3090 服务；未创建/修改/删除任何定时任务。
