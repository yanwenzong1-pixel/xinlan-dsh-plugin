# 独立验收报告 — dsh-dialogue-alert-message「即将执行」升级（v0.4.0）

- 角色：独立验收者（verifier；不写业务代码、不改项目文件）
- 报告日期：2026-12-30
- 状态：**最终结论：通过（Phase 2 增量复验完成，2026-12-30 02:35 +08:00）**。计划 A1–A8 通过；Phase 1 的 F1–F5 已修复并独立复验，F6 已由修复轮 RED 日志基本弥补；无未通过项（声明的边界内）。历史：Phase 0 清单/基线在 §0–§3；Phase 1 修复前判定（F1–F3 不通过）在 §4–§5，已被 §6–§7 取代；剩余边界与残余风险见 §6.5/§7。
- 计划文件：`docs/dialogue-alert-upcoming-20261230/atomic-plan.md`
- 目标插件：`dsh-dialogue-alert-message`
- 基线 commit：`3351310`（工作区干净；`git status -- dsh-dialogue-alert-message` 无改动）

## 0. Phase 0 已只读核验的事实与基线（冻结）

### 0.1 基线文件读数（sha256 前 16 位 / 字节数）

| 文件 | sha16 | 字节 |
|---|---|---|
| `src/client/index.ts` | `32b55c3fc3388eb3` | 27551 |
| `src/lib/queue-overview.ts` | `cf5aaf351c96704f` | 7839 |
| `src/index.ts`（宿主，计划不改） | `5e6f0b41719d4b38` | 29446 |
| `test/queue-overview-wiring.test.mjs` | `d877e56b910850f5` | 14523 |
| `test/client-shape.test.mjs` | `9640228b47fcca3d` | 10521 |
| `scripts/e2e-queue-overview.mjs` | `4e2c8c42fbd81dc9` | 33575 |
| `lib/client.js`（构建产物） | `e286a68132e9bd46` | 29970 |
| `lib/index.js` | `a3eaf0d8fac3bb73` | 28722 |
| `package.json` | `414f72278b5d33ff` | 2265 |
| `SPEC.md` | `6c4232200245dd1c` | 28455 |
| `README.md` | `db0bfea0253f0158` | 22619 |

### 0.2 静态计数（与计划 S0 口径一致）

- `test/*.test.mjs` 中 `test(` 合计 **91**：alarm-replay 2、client-shape 12、footer-fit 7、host-integration 3、host-loader-topology 1、interruption 27、queue-overview-wiring 9、queue-overview 8、usage-stats 22。
- `scripts/e2e-queue-overview.mjs` 的 `check(` 合计 27（A 确定性 19 + B 真机 8，与旧 EVIDENCE 27/27 一致）。
- 现有 inject：客户端 `src/client/index.ts:44` → `['slots','connection']`；宿主 `['webServer','sessions','llm']`（client-shape 的 H1 断言锁定）。`dsh.client.inject` 只列包名（`dsh-client-runtime` / `dsh-client-ui-slots` / `dsh-client-ui-sidebar`），不含 `remote.*`。
- 现有客户端只读基线：`src/client/index.ts` 用 `ctx.slots`、`ctx.connection`；**未用** `ctx.get`；弹窗内现有 0 个 timer/订阅/请求（W6 锁定）。
- 现有弹窗常量：`QUEUE_OVERVIEW_WIDTH=288`、`MAX_HEIGHT=320`、`MIN_HEIGHT=96`、`GAP=8`、`MARGIN=8`、`MIN_ABOVE=160`；面板 `overflowY:'auto'`（panel 自身滚动，S3 要改为 flex + 两个内部滚动区）。
- 现有 E2E 的 `fakeCtx`（`scripts/e2e-queue-overview.mjs:116-122`）只有 `slots` 与 `connection`，**没有 `get` / `on`**。新增的 `ctx.get('remote.schedule')` 与 `ctx.on('connection/reset', …)` 若在 `apply` 或组件路径执行，E2E 夹具必须同步补齐；否则 E2E 直接红。→ 列为 Phase 1 必查项 V0.5。

### 0.3 DSH 侧数据面事实（独立从 checkout 核对；checkout = `<dsh-checkout>`）

| 事实 | 证据位置 | 结论 |
|---|---|---|
| `catalog` 是跨所有会话的只读 Remote | `packages/schedule/schedule/src/index.ts:283-298` | `@Remote('catalog')`，无参数，返回全部 active/inactive 任务（含 `sessionId`），按 `scheduledAt` 升序、`id` 字典序。`list` 才必须带 `sessionId`。 |
| `ScheduleCatalogEntry` 形状 | `packages/schedule/schedule/src/index.ts:293-297`；`src/types.ts:213-220` | `ScheduleRecord & {sessionId, status:'active'\|'inactive', lastDelivery?}`；`scheduledAt` 为绝对 UTC 时间；周期任务的 `scheduledAt` 为下一次 occurrence（types.ts:58-59/76-77/96-97/114-115）。 |
| 任务类型 `kind` | `src/types.ts:17-116` | `after`/`at`/`every`/`daily`/`weekly`/`cron` 均带 `id/title/scheduledAt`，全部可统一按 `scheduledAt` 处理；过滤不应因 `kind` 丢数据。 |
| Remote 方法返回形状 | `packages/typert/protocol/src/types.ts:130-132` | `RemoteResult<T> = {ok:true, value:T} \| {ok:false, error}`；`catalog()` 解析为 `Promise<RemoteResult<ScheduleCatalogEntry[]>>`，不是裸数组。计划的 `parseScheduleCatalog({ok:true,value})` 与此一致。 |
| 变更事件 | `src/types.ts:475-478`；`packages/schedule/schedule/src/index.ts:382-394` | `schedule/changed` 无载荷；客户端用 `ctx.remote.$on('schedule/changed', listener)` 订阅（ui-schedule 同款，`packages/client/ui-schedule/src/client/index.ts:99`）。 |
| `remote.schedule` 是 Cordis 服务键 | `packages/api/gateway/src/client/index.ts:765-767`（`remoteServiceKey = remote.${namespace}`）、`:327-370`、`:653` | 命名空间以 `remote.schedule` 注册；ui-schedule 的 `inject` 中即含 `'remote.schedule'`（`ui-schedule/src/client/index.ts:78`）。因此 `ctx.get('remote.schedule')` 是合法的**惰性可选**读取，不加入 inject 不会让插件不启动。 |
| `ctx.get` 语义 | `vendor/cordis/src/reflect.ts:233-245` | 不带 inject 要求；服务不存在（或提供方未 ACTIVE）返回 `undefined`，不抛。`ctx.get('remote')` 同。 |
| `$on` 语义 | `packages/api/gateway/src/client/index.ts:224-229` | 返回 disposer；`events === undefined` 时**会抛**（"forwarded events require interactions=answer"）→ 必须 try/catch 降级，符合计划 S2。 |
| `connection/reset` | `packages/api/gateway/src/client/index.ts:179`；ui-schedule 的 `subscribeReset: listener => ctx.on('connection/reset', listener)`（`ui-schedule/src/client/index.ts:100`） | 客户端上下文 `ctx.on('connection/reset', listener)` 可用，返回 disposer。 |

结论：计划 §0 的数据面口径与 DSH 源码一致；**不得**新增 `@Remote`/HTTP/push/持久化，也不需要改宿主 `src/index.ts`。

### 0.4 环境可用性（只读探测，未执行任何写操作）

- `http://127.0.0.1:3090/` 当前 HTTP 200（未重启、未改动）。
- `DSH_HOME` 已为 staging-home；`PW_PATH` 默认路径与 `DSH_CHECKOUT` 默认路径、`DSH_AUTH_HELPER`（`<sibling-repo>\scripts\lib\dsh-auth-cookie.mjs`）文件均存在，但当前 shell **未导出** `DSH_CHECKOUT`/`PW_PATH`/`DSH_AUTH_HELPER`，Phase 1 运行 E2E 前需显式设置。
- 旧证据目录 `docs/queue-overview-20261223/` 的 `harness-*.png` 最后写入时间已是 `2026-12-30 01:19`（S0 基线跑 E2E 时刷新过）；`live-open.png` 仍为 `2026-12-23`。

## 1. 验收清单（Phase 1 逐条判定；初始状态全部「待验收」）

> 方法标签：`[DIFF]` 读 git diff/新文件、`[STATIC]` 源码与产物静态断言、`[UNIT]` node --test、`[TC]` npm run typecheck、`[BUILD]` 构建、`[IC]` integration-check、`[E2E]` 确定性 E2E、`[LIVE]` 真机只读冒烟、`[DOC]` 文档/版本。
> 判定规则：每条必须给出实测证据（命令输出、行号、读数）；任何一条不满足记 `F#`，**不得含糊放行**；未执行项记「未验证」并说明原因。

### V0 阶段门禁与工程纪律（先于功能项）

| ID | 检查项 | 判定标准 | 方法 | 状态 |
|---|---|---|---|---|
| V0.1 | 基线冻结 | 改动前 91/91 单测、E2E A 19/19、typecheck 通过（S0 Lead 记录）；本轮以 0.1 的 sha16 为对照 | DIFF/记录 | 待验收 |
| V0.2 | 变更范围最小 | 仅新增 `src/lib/upcoming-schedules.ts`、`test/upcoming-schedules.test.mjs`、`test/upcoming-wiring.test.mjs`；修改 `src/client/index.ts`、`test/queue-overview-wiring.test.mjs`、`test/client-shape.test.mjs`（仅形状必要项）、`scripts/e2e-queue-overview.mjs`、`SPEC.md`、`README.md`、`package.json`、`lib/*` 产物；**`src/index.ts` 宿主逻辑未改**（sha 或 diff 验证）；不改其他插件；`src/lib/queue-overview.ts` 语义不变（除非有充分理由并说明） | DIFF | 待验收 |
| V0.3 | 不新增依赖/抽象/主题色 | `package.json` 无新增依赖；无新增主题 token（仅既有 `--dsw-alias-*` 等）；未预建虚拟列表/缓存抽象 | DIFF/STATIC | 待验收 |
| V0.4 | 既有断言零弱化 | 逐条 diff 旧 `W1–W9`、`H1–H18`、`L1–L8`、client-shape 12 例、queue-overview 8 例：只允许按新需求修订（如 H16 的 320 上限→75vh、W6 的 panel overflow→列表滚动区、W6 允许 upcoming 单一 1s timer）；只读、唯一开关、无按钮、关闭态零订阅/零请求、aria、title 抑制等断言必须保留原意；不得删测试文件/跳过断言 | DIFF | 待验收 |
| V0.5 | E2E 夹具兼容 `ctx.get`/`ctx.on` | 更新后的 `scripts/e2e-queue-overview.mjs` 的 fakeCtx 提供 `get`/`on`（或等价注入），能模拟 schedule source（含 absent/ok/error/异常/延迟）；E2E 不因新增可选读取而崩 | DIFF/E2E | 待验收 |
| V0.6 | TDD 证据真实 | 有 RED→GREEN 证据（命令输出/时序/测试首次失败断言）；新测试在旧实现下确实失败（符号缺失/行为不符），实现后 GREEN；不是先写实现再补测试 | DIFF/记录 | 待验收 |
| V0.7 | 证据不污染旧目录 | 本轮新证据写入 `docs/dialogue-alert-upcoming-20261230/`；若 E2E 仍写 `docs/queue-overview-20261223/`，须先说明并保护旧 `live-open.png` 等证据（见 §2 风险 P1） | DIFF/文件时间戳 | 待验收 |
| V0.8 | 版本/文档 | `package.json` version `0.3.2 → 0.4.0`、description 追加新能力；`SPEC.md` §2.2/§4.2.3/§4.2.4/§4.2.5/§5/§6/§7 与 `README.md` 同步（含「不再无 timer」「仅 catalog 只读」「不新增 @Remote/HTTP/push/持久化」说明） | DOC | 待验收 |

### V1 弹窗高度与布局（用户：75vh 安全高度 / 标题栏固定 / 列表内部滚动）

| ID | 检查项 | 判定标准 | 方法 | 状态 |
|---|---|---|---|---|
| V1.1 | 75vh 安全上限 | 标准 1400×900：`maxHeight ≤ min(75vh=675, 100dvh-32=868, 锚点可用空间)`，即面板高 ≤ 675（若内容多时约 675，允许 ±1~2px 取整误差）；**不再出现 320 上限 / 96 下限** 的代码与读数 | STATIC/E2E | 待验收 |
| V1.2 | 标题栏固定 | 标题栏 `flex:0 0 auto`（或等价不收缩）；两个滚动区内滚动时标题栏仍可见（E2E 滚动后 rect 不变）；「运行中会话」文案不变 | STATIC/E2E | 待验收 |
| V1.3 | 运行中列表内部滚动 | 运行中列表为独立滚动区：`flex:1 1 auto; min-height:0; overflow-y:auto`（或等价）；400 行时 `scrollHeight > clientHeight` 且滚动发生在该区而非 panel | STATIC/E2E | 待验收 |
| V1.4 | 即将执行区块滚动上限 | 区块 `flex:0 1 auto; min-height:0; max-height:min(160px,35vh)`；其列表 `flex:1 1 auto; min-height:0; overflow-y:auto`；多条任务超过上限时内部滚动且不超过 160px | STATIC/E2E | 待验收 |
| V1.5 | panel 不自身滚动 | panel `display:flex; flex-direction:column; overflow:hidden`（或等价）；computed `overflow-y` 非 `auto/scroll`；无嵌套/双滚动条；`scrollHeight <= clientHeight+1` | STATIC/E2E | 待验收 |
| V1.6 | 区块位置与顺序 | 结构顺序：标题栏 → 运行中列表（滚动区）→「即将执行」区块（最下）；无新增底部操作区/按钮 | STATIC/E2E | 待验收 |
| V1.7 | 标题样式一致 | 「即将执行」标题与「运行中会话」顶层标题**同款**（同一 `sectionHeadingStyle` 令牌：12px/600、同色、同间距），文案来自叶子常量 `UPCOMING_TITLE`，不硬编码 | STATIC | 待验收 |
| V1.8 | 无全页滚动/裁切 | `document.documentElement.scrollHeight <= innerHeight`；panel rect 完全在视口内；标题栏可见 | E2E | 待验收 |

### V2 小视口回退（用户：小视口回退）

| ID | 检查项 | 判定标准 | 方法 | 状态 |
|---|---|---|---|---|
| V2.1 | 窄屏宽度夹紧 | `width = min(288, max(0, vw-16))`（等价）；360×480 → 344；320×400 → 304；**不再出现 `Math.max(160, vw-16)`**；panel `left ≥ 8` 且 `left+width ≤ vw-8`（或 0 边距内），无横向溢出 | STATIC/E2E | 待验收 |
| V2.2 | 小视口高度回退 | 360×480、320×400：面板高 ≤ `min(75vh, 100dvh-32, 锚点空间)`，可容纳即不溢出/不被裁切；标题栏可见 | E2E | 待验收 |
| V2.3 | 无全页滚动/横向溢出 | 两种小视口下 `scrollHeight <= innerHeight`、`scrollWidth <= innerWidth`（或 panel 不超界）；`documentElement` 无横向滚动 | E2E | 待验收 |

### V3 跨会话「即将执行」数据口径（用户：跨会话过滤排序）

| ID | 检查项 | 判定标准 | 方法 | 状态 |
|---|---|---|---|---|
| V3.1 | 跨会话全量 | 数据只来自 `ctx.get('remote.schedule')?.catalog()`；不按当前选中会话/当前工作区过滤；不调用 `schedule/list`；无 schedule 来源 → 空态（不报错） | STATIC/E2E | 待验收 |
| V3.2 | 过滤口径 | 仅 `status === 'active'`；`scheduledAt` 合法；`dueAt > now`；`dueAt - now <= 600000`（边界：`now+600000` 纳入、`now+600001` 排除、`dueAt === now` 排除）；inactive/缺失/非法 status 排除；已到期/取消/删除（不在 catalog）不显示；`lastDelivery` 不参与 | UNIT/STATIC | 待验收 |
| V3.3 | 全类型 | `at/after/every/daily/weekly/cron` 均按 `scheduledAt` 纳入窗口（不因 `kind` 过滤）；未知/缺失 kind 但字段合法的 active 条目按有效处理 | UNIT | 待验收 |
| V3.4 | 排序稳定 | `dueAt` 升序 → `title` 升序 → `id` 升序；同 `dueAt` 名称序、同 `dueAt`+名称 id 序；输入乱序/重复调用结果一致；不修改输入 | UNIT | 待验收 |
| V3.5 | 防御与名称 | 坏数据（非数组 entries/now；null/原始值/数组条目；缺/空/非字符串 id；非法 scheduledAt；缺 title）不抛错不出 NaN；title 非字符串/trim 空回退 id；重复 id 去重保留首个合法；不推断时区，`Date.parse` 支持 `Z`/`+08:00`/本地格式同一瞬间 | UNIT | 待验收 |
| V3.6 | U1–U8 覆盖 | `test/upcoming-schedules.test.mjs` 覆盖计划 §3 U1–U8 全部列举值（含 `600000→10:00`、`599999→10:00`、`59999→01:00`、`1500→00:02`、`999→00:01`、`0/-1/NaN/Infinity→00:00`；parseScheduleCatalog 的 ok/false/null/{} /undefined 输入） | UNIT | 待验收 |

### V4 行、倒计时与单时钟（用户：两列行 / 单一 1s 时钟 / 到期移除）

| ID | 检查项 | 判定标准 | 方法 | 状态 |
|---|---|---|---|---|
| V4.1 | 两列行 | 每行仅左名称 + 右倒计时：左 `flex:1 1 auto; min-width:0; nowrap; ellipsis`，`title`=全名；右 `flex:0 0 auto; text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap`；行高 28、左右 8、圆角 8、gap 8、12px/18px、主题 token；**无按钮/链接/onClick/hover 浮层** | STATIC/E2E | 待验收 |
| V4.2 | 稳定测试钩子 | 行 `data-dsh-upcoming-row="<id>"`、`data-dsh-upcoming-due="<scheduledAt>"`、倒计时 `data-dsh-upcoming-countdown`；区块 `data-dsh-upcoming="section"`、列表 `data-dsh-upcoming-list`；状态节点 `data-dsh-upcoming-state="loading\|error\|empty"` + `role="status"`；`key=id` | STATIC/E2E | 待验收 |
| V4.3 | 单一 1s 时钟 | 仅 `UpcomingSchedules` 内**一个** `setInterval(..., 1000)`；不按行建 timer；弹窗关闭/组件卸载即 cleanup（`clearInterval`）；无其他 1s/high-frequency 轮询；`now = Date.now()`，全行共享同一 now | STATIC/E2E | 待验收 |
| V4.4 | 倒计时行为 | 向上取整 `mm:ss`（剩余 0.4s → `00:01`）；随 1s tick 递减；不提前归零 | UNIT/E2E | 待验收 |
| V4.5 | 到期移除 | 每 tick 用最新 now 重算过滤；`dueAt <= now` 行从 DOM 消失；客户端不调用任何 schedule 写/取消/删除/执行 | E2E/STATIC | 待验收 |
| V4.6 | 行无交互 | 行不可点击、不跳转、不打开会话；弹窗内新增区块无 `button`/`a`/`[role=button]`；E2E 断言面板内可点击元素数为 0（真机同） | E2E | 待验收 |

### V5 空/加载/失败/无来源/刷新/异常隔离（用户：空加载失败无来源）

| ID | 检查项 | 判定标准 | 方法 | 状态 |
|---|---|---|---|---|
| V5.1 | 明文文案 | 加载「正在读取定时任务…」、失败「定时任务暂不可用」、空「暂无 10 分钟内即将执行的任务」；全部来自叶子常量（客户端不硬编码）；无 schedule 来源 → **空态**（非 error） | STATIC/E2E | 待验收 |
| V5.2 | 占位与高 | 状态节点高 28px（=1 行任务高）；空/加载/错误不改变区块占位；有任务按行增长至区块上限后内部滚动 | STATIC/E2E | 待验收 |
| V5.3 | 首次加载/刷新语义 | 首次未就绪显示 loading；刷新保留上次快照不闪 loading；成功替换；失败/absent 只在区块内切换状态；`error` 时运行中区块与弹窗仍可用 | E2E | 待验收 |
| V5.4 | 错误隔离 | catalog 抛异常/`{ok:false}`/`value` 非数组/`service` 无 `catalog` → 区块内 error 或 absent，不抛未捕获异常，不影响运行中区块/触发器/宿主 | STATIC/E2E | 待验收 |
| V5.5 | 订阅与刷新 | `ctx.get('remote')?.$on('schedule/changed', reload)` 与 `ctx.on('connection/reset', reload)`；全部 try/catch 降级不抛；卸载时释放两个订阅（dispose） | STATIC/E2E | 待验收 |
| V5.6 | 防竞态 | read 带请求序号/取消标记，卸载后或新请求后旧响应丢弃；不覆盖新快照 | STATIC/单测(如可) | 待验收 |
| V5.7 | 关闭态零成本 | 关闭时零 timer/零订阅/零请求/零 hook（既有 H1/H8 语义）；新增 schedule 读取只在弹窗打开挂载后发生 | E2E/STATIC | 待验收 |

### V6 既有行为零回归（用户：既有行为零回归）

| ID | 检查项 | 判定标准 | 方法 | 状态 |
|---|---|---|---|---|
| V6.1 | 唯一开关 | 只有触发器可开/关；点外/Esc/弹窗内点击不关闭；切窄轨关闭；回到宽态不自动重开 | E2E/STATIC | 待验收 |
| V6.2 | 触发器语义 | aria-haspopup/expanded/controls 正确；打开时移除 title、关闭恢复；紧凑图标可开；hover 引导文案保留 | E2E | 待验收 |
| V6.3 | 运行中列表 | 工作区分组/顺序/跨区去重/仅 running/next-turn 计数/徽标（排队 0→「运行中」、>0→「排队 N」）/空/加载/错误态/单行省略不变 | UNIT/E2E | 待验收 |
| V6.4 | 弹窗几何 | portal 到 body、fixed、z-index≥200、圆角 12、内边距 10、边框、阴影、位于触发器上方且视口内；定位 resize/scroll 监听并在 cleanup 移除 | STATIC/E2E | 待验收 |
| V6.5 | 状态栏/报警/余额 | 45s 兜底、push 订阅、a.s. 文案、紧凑降级、报警/用量/宿主链路不变；`node integration-check.mjs` 5/5 | E2E/IC | 待验收 |
| V6.6 | 旧测试计数不缩水 | 原 91 例全部仍存在且通过（允许因新语义修订的个别断言，不允许删减用例或改名掩盖）；新总数 ≥ 91 + 新增 | UNIT/DIFF | 待验收 |

### V7 纯只读与不新增数据面（用户：纯只读）

| ID | 检查项 | 判定标准 | 方法 | 状态 |
|---|---|---|---|---|
| V7.1 | 无新服务端接口 | `src/index.ts` 未改；无新增 `@Remote`、HTTP 路由、push topic、持久化/存储写入、Session 事件写入 | DIFF/STATIC | 待验收 |
| V7.2 | 只调用既有读 | 客户端仅 `catalog()` 读 + `schedule/changed`/`connection/reset` 订阅；**不出现** `schedule.delete/update/create/list`、`fetch(` 新增（新组件内零 fetch）、`sendMessage` 等写路径 | STATIC | 待验收 |
| V7.3 | 可选依赖不升级 | `inject` 仍严格 `['slots','connection']`；不把 `remote.schedule`/`remote` 加入必需 inject；schedule 缺失时既有功能仍启动 | STATIC/UNIT | 待验收 |
| V7.4 | 无任务执行/副作用 | 弹窗打开/倒计时/到期移除均不触发任务执行或宿主取消；E2E 只读断言；live 不创建/修改/删除定时任务、不发送消息、不重启 3090 | STATIC/E2E/LIVE | 待验收 |
| V7.5 | 客户端只读断言 | E2E 面板内无按钮/链接；`upcoming` 行无 onClick；闭态无 hooks/fetch；catalog mock 只被调用读方法（可在 wiring 测试中断言无写方法） | E2E/STATIC | 待验收 |

### V8 工程门禁与产物（用户：类型检查构建）

| ID | 检查项 | 判定标准 | 方法 | 状态 |
|---|---|---|---|---|
| V8.1 | typecheck | `npm run typecheck`（`tsc -p tsconfig.json --noEmit`）exit 0；客户端也需被类型检查覆盖（若 tsconfig 限宿主，至少 `build:client`/tsdown 成功且无 TS 报错；说明实际命令与覆盖范围） | TC | 待验收 |
| V8.2 | 单测 | `node --test` 全绿；记录总数（预期 91 + 新增，含 U1–U9 与 wiring） | UNIT | 待验收 |
| V8.3 | 集成 | `node integration-check.mjs` → ALL INTEGRATION SCENARIOS PASS（5/5） | IC | 待验收 |
| V8.4 | 构建 | `scripts/build.ps1`/`npm run build`（`DSH_CHECKOUT` 指向 repo）tsc 0、tsdown 0；`lib/client.js` 含新文案/区块（「即将执行」「正在读取定时任务…」「暂无 10 分钟内即将执行的任务」「定时任务暂不可用」「data-dsh-upcoming」等）；`lib/lib/upcoming-schedules.js` 存在；构建产物与源码一致（改动后确实重建，非旧产物） | BUILD/STATIC | 待验收 |
| V8.5 | 确定性 E2E | `node scripts/e2e-queue-overview.mjs`（A 部分）全绿；记录通过数（原 19 + 新增/修订）；覆盖 A1–A5：75vh、标题栏、双滚动、小视口 360×480/320×400、跨会话排序过滤、两列/倒计时递减/到期移除/单时钟、空/加载/错误/无来源/刷新保留快照、错误隔离、紧凑图标、常驻 | E2E | 待验收 |
| V8.6 | 真机只读冒烟 | 条件允许时 `--live` 全绿；只在 3090 只读点开/关闭并读 DOM；不创建/修改/删除定时任务、不发送消息、不重启 3090；条件不允许则如实记「未验证」并给原因（不得用确定性 E2E 冒充） | LIVE | 待验收 |
| V8.7 | 证据落盘 | 单测/typecheck/集成/E2E/live 输出摘要与截图保存到 `docs/dialogue-alert-upcoming-20261230/`；live 证据注明时间、环境、只读声明 | DOC/文件 | 待验收 |

## 2. Phase 1 执行步骤（按序）

1. **读 dev 交付说明 + `git status`/`git diff`**：确认变更文件清单与 V0.2 一致、未改 `src/index.ts`；记录新文件 sha16；对照 0.1 基线确认 `lib/client.js` 重新生成。
2. **静态只读核对**：V0.3/V0.4/V0.5/V7.1–V7.3；重点 grep：
   - `inject\s*=`（客户端仍 `['slots','connection']`）；
   - `@Remote|registerPushNamespace|webServer\.register|\.writeFile|\.appendFile|localStorage|sessionStorage|ctx\.emit`（新增只读违背）；
   - `schedule\.(delete|update|create|list)`、`fetch(`（新组件内）、`setInterval`（仅 1 处 1000）、`onClick`（行无）；
   - `ctx\.get\(['"]remote\.schedule['"]\)` 与 `ctx\.get\(['"]remote['"]\)\?\.\$on`、`ctx\.on\(['"]connection/reset['"]`、try/catch、dispose/cleanup。
3. **TDD 证据**：读 dev 保存的 RED/GREEN 日志（若无，记录为证据缺口）；对照测试文件断言与实现，确认测试覆盖 §3 U1–U8 与边界/异常、非只测 happy path；核对旧断言 diff（V0.4）。
4. **独立重跑门禁**（不依赖 dev 结果）：`npm run typecheck` → `node --test` → `node integration-check.mjs` → `node scripts/build.ps1`（或 `npm run build`，先设 `DSH_CHECKOUT`）→ 若构建会改产物，先确认与 dev 构建一致（比对 `lib/client.js` sha）；→ 确定性 E2E（先设 `PW_PATH`、`DSH_CHECKOUT`；**先处理 V0.7 证据路径**）。
5. **E2E 证据路径处理**：当前脚本写 `docs/queue-overview-20261223/`。若 dev 未改为新目录，先备份旧 `harness-*.png`/`live-open.png` 到安全位置并记录原 sha16，再运行（或征询 lead 同意），运行后把新证据复制到新目录并说明旧目录被刷新的事实；**不得让本轮验收悄悄覆盖旧证据**。
6. **Live 只读冒烟（条件允许）**：设 `DSH_AUTH_HELPER`、`DSH_HOME`、`PW_PATH`、`DSH_CHECKOUT`；`node scripts/e2e-queue-overview.mjs --live`；明确只做 DOM 读取/弹窗开关；运行前后可只读核对 3090 进程未重启（PID/启动时间）与无任务写操作（脚本不含写调用）；如条件不满足或风险不可控，不跑并说明。
7. **回填本报告**：逐条填「状态/证据」；失败项列 `F#`（现象、期望、实际、证据路径）；结论写「通过 / 不通过 / 有条件通过（残余风险）」；残余风险单列。
8. **回函 lead**：只报 Delta（结论 + 失败/未验证项 + 证据路径 + 下一步）。

## 3. 预置风险与重点盯防（Phase 1 复核）

- **P1 E2E 证据污染（高）**：`scripts/e2e-queue-overview.mjs:31` 写死 `docs/queue-overview-20261223/`，而计划要求本轮证据在 `docs/dialogue-alert-upcoming-20261230/`。旧目录 `harness-*.png` 已被 12-30 01:19 的基线运行刷新；`live-open.png` 仍为旧物。若 dev 未改输出目录，验收运行会再次覆盖旧证据 → V0.7 不通过，需先备份/说明。
- **P2 E2E fakeCtx 缺 `get`/`on`（高）**：见 0.2。若 `apply` 内直接 `ctx.get(...)`，旧夹具会抛 `ctx.get is not a function` 导致 H0 起全红。验收时要确认 dev 同时更新夹具（且夹具语义与真实 Cordis 一致：`ctx.get` 可返回 undefined、`ctx.on` 返回 disposer、`ctx.get('remote')?.$on` 可抛）。
- **P3 1s 时钟与旧「无轮询」断言的张力（中）**：W6 禁止 surface/live/popover 里出现 `setInterval/`setTimeout`；E2E H7 断言 700ms 空闲 hook/fetch 不增长；新增单一 1s 时钟后，必须保证：timer 只在 `UpcomingSchedules` 内、cleanup 清除；H7 的 hook/fetch 计数仍不增长（允许 1s timer 但不得触发 hook/fetch/重渲染计数误判）；关闭态 H1/H8 仍零；W6 修订只允许放行 upcoming 单一 timer，不能放宽其它禁止项（fetch/WebSocket/XHR/写方法）。
- **P4 `$on` 无 events 会抛（中）**：`ctx.remote.$on('schedule/changed')` 在 interactions 非 answer 时抛错；必须在 try/catch 内且不阻断读取/渲染。
- **P5 刷新语义与请求竞态（中）**：`schedule/changed` 高频（每次任务写入）时应合并/保留快照；旧响应晚到时不得覆盖新结果；`connection/reset` 应触发重读；卸载后不得 setState。
- **P6 `catalog()` 返回包封（中）**：确认实现按 `RemoteResult`（`{ok,value}`）解析，而不是把返回当数组；反之若把 mock 设计成旧形状会与真实 DSH 不符（0.3 已核）。
- **P7 布局回退（中）**：`maxHeight = min(75vh, 100dvh-32px, 锚点空间)` 在 320×400 下（75vh=300、100dvh-32=368）实际 ~300；若锚点上方空间不足会下翻或更矮；E2E 断言应允许「锚点可用空间」小于 75vh，不能误判为失败；同时不得再被 320/96 常量截断（标准 1400×900 应能到 >320，以证明上限确为 75vh，而非换了个 320）。
- **P8 标题栏/滚动断言指向（中）**：旧 H16 断言 `overflowY==='auto' && scrollHeight>clientHeight` 作用在 panel 上；新结构应改为运行中滚动区；W6 的 `overflowY: 'auto'` 需改为运行中列表滚动区（或保留但明确对应元素），否则静态断言可能与实现错位；panel 自身不得再 `overflowY:'auto'`。
- **P9 「即将执行」区块在有/无运行时列表时的位置（低）**：空运行中时区块仍应在标题栏下、最下方语义；E2E H12 空态断言 `el.innerText` 仍含旧空态文案，新增区块空态文案出现时不应误伤旧断言；反之旧断言需最小修订。
- **P10 live 只读边界（中）**：live 只做点击触发器/读 DOM/截图；确认脚本没有对 `schedule.*` 写方法、没有创建任务；运行前后不重启 3090（可由 lead 记录 PIDs）；若 live 环境不可用，V8.6 记未验证，不冒充。
- **P11 宿主/产物（低）**：`src/index.ts` 未改 → `lib/index.js` 应不变（sha 与 0.1 对比）；只重建 `lib/client.js` 与新增 `lib/lib/upcoming-schedules.js`；tsconfig 排除 `src/client`，客户端类型错误可能只能靠 tsdown/esbuild 暴露——typecheck 需确认是否实际检查了 `src/client/index.ts`（必要时 dev 用 `tsc --noEmit` 覆盖客户端或说明局限）。
- **P12 旧测试修订边界（中）**：`client-shape` 的 `inject` 断言、`freeze: host ctx surface`、`514-ad2b` 断言不应被改；若 dev 改了 client-shape，仅限形状必要项（例如允许的文件/导出），不得放宽 inject/只读冻结。
- **P13 版本与文案一致性（低）**：package.json 0.4.0；SPEC/README 的测试计数、E2E 数量、E2E 断言数（旧 19/27 计数将变化）需如实更新，不得留旧计数。

## 4. Phase 1 独立验收实测（2026-12-30 02:08–02:20 +08:00）

> 本节由 verifier 独立复跑与独立探针得出，不采信 dev 读数本身；dev 的原始日志作为对照保留在 `dev-evidence.md` 与 `e2e-*` 日志中。§1 各表的「待验收」为 Phase 0 初始状态，Phase 1 判定以 §4.2 为准。

### 4.1 变更范围与只读核对（读 diff / 文件哈希）

- `git status` 改动文件与计划一致：修改 `src/client/index.ts`、`test/queue-overview-wiring.test.mjs`、`scripts/e2e-queue-overview.mjs`、`SPEC.md`、`README.md`、`package.json`、`lib/client.js`(+map)；新增 `src/lib/upcoming-schedules.ts`、`test/upcoming-schedules.test.mjs`、`test/upcoming-wiring.test.mjs`、`lib/lib/upcoming-schedules.js`(+map)、`lib/types/lib/upcoming-schedules.d.ts`。**未改**：`src/index.ts`、`src/lib/queue-overview.ts`、`test/client-shape.test.mjs`、`test/queue-overview.test.mjs`、其余既有测试、`scripts/build.ps1`、`cordis.patch.yml`。
- 哈希对照（sha16）：`src/index.ts` 仍 `5e6f0b41719d4b38`；`src/lib/queue-overview.ts` 仍 `cf5aaf351c96704f`；`test/client-shape.test.mjs` 仍 `9640228b47fcca3d`；`lib/index.js` 仍 `a3eaf0d8fac3bb73`（宿主产物未变）。变更后：`src/client/index.ts` `c1cf4ff01704beda`、`src/lib/upcoming-schedules.ts` `ec0ec45da9692f26`、`lib/client.js` `f9c57c0460b62044`、`lib/lib/upcoming-schedules.js` `0e47cc5c3e4a2630`、`test/upcoming-schedules.test.mjs` `04312f8db1ec5e51`、`test/upcoming-wiring.test.mjs` `a0077bf9a5e0e673`、`test/queue-overview-wiring.test.mjs` `dec9758fb9f946b5`、`scripts/e2e-queue-overview.mjs` `c73126a4c82e54da`。
- 只读（静态）：`src/client/index.ts:64` 仍 `export const inject = ['slots', 'connection']`；全文件无 `@Remote`、无新增 HTTP 路由/`registerPush`/`webServer.register`、无 `writeFile/localStorage/sessionStorage/ctx.emit`；唯一 `schedule` 调用是 `ctx.get('remote.schedule')` → `service.catalog()`（`:829-877`），无 `schedule.delete/update/create/list/history`；新组件体无 `fetch(`（既有 `fetch` 仅在 `:552/:563` 的报警 ack 与状态/用量/报警兜底，属既有逻辑）；全文件仅 2 处 `setInterval`：既有 45s 兜底（`:607`）与 upcoming 唯一 1s 时钟（`:916`）。
- 既有断言未弱化：`test/queue-overview-wiring.test.mjs` 的 diff **只有新增行、没有删除行**（W6/W7/W8/W9 仅追加结构/产物断言）；`test/client-shape.test.mjs` 完全未改（12/12，含 `inject`/freeze/只读断言）；`queue-overview.test.mjs` 未改；E2E 旧检查 H0–H18、L1–L8 全部保留（H1/H6/H7/H8 为追加断言，H16 按新规格把 320 上限/panel 滚动改为 75vh + panel 不滚 + 运行中区滚动，旧意图保留），新增 H19–H27 与 L9。

### 4.2 独立复跑命令与结果

| 门禁 | 我实际运行的命令 | 结果 |
|---|---|---|
| 单测 | `node --test`（插件目录） | **112/112 通过，exit 0**（1.45s；原始输出 `verifier-unit.log`） |
| 集成 | `node integration-check.mjs` | **5/5 PASS，exit 0**（`ALL INTEGRATION SCENARIOS PASS`） |
| 类型检查（声明脚本） | `npm run typecheck` | **exit 1**：`'tsc' is not recognized`（见 F5；pre-existing 环境问题） |
| 类型检查（宿主） | `node <repo>/node_modules/typescript/bin/tsc -p tsconfig.json --noEmit`（TS **6.0.3**） | **exit 0**，无诊断输出 |
| 类型检查（客户端单独） | 临时 tsconfig：`include src/client/**/*.ts`，`paths` 指向 pnpm 的 `@types/react@18.3.31` / `@types/react-dom@18.3.7`，其余继承项目 strict/NodeNext/DOM | **exit 0**，无诊断输出（与 lead 结论一致） |
| 构建/产物最新性 | `npm run build:client`（tsdown → `lib/client.js`+map；postbuild 自动跑 `check:client-shape`） | **exit 0**；重建前后 `lib/client.js` sha16 均为 `f9c57c0460b62044`、map 均为 `515408c571137aaa`（逐字节一致 ⇒ 产物即当前源码）；client-shape 12/12 |
| 确定性 E2E | `node scripts/e2e-queue-overview.mjs`（`PW_PATH`/`DSH_CHECKOUT` 按 dev 说明） | **28/28 通过，exit 0**（`e2e-verifier-deterministic.log`；读数 `e2e/e2e-readings.json`） |
| 真机只读冒烟 | `node scripts/e2e-queue-overview.mjs --live`（`DSH_AUTH_HELPER`/`DSH_HOME`） | **37/37 通过（A 28 + B 9），exit 0**（`e2e-verifier-live.log`） |

关键读数（我的复跑）：
- 1400×900、400 运行中 + 20 upcoming：打开 69ms；panel 高 **675**（=min(75vh=675, 900-32=868, 锚点空间)）；panel `overflow:hidden`、clientHeight=scrollHeight=673；运行中滚动区 **465/12160**；upcoming 区块 **160**（maxHeight `160px`）、列表 **138/560**；文档 scrollHeight=900=innerHeight、scrollWidth=1400、scrollY=0；打开不新增 fetch。
- 360×480 → panel 288×360（x=12,y=41）；320×400 → 288×300；160×400（触发器宽 100）→ 144×300；三者均在视口内、宽 ≤ vw-16、标题栏可见、两列不溢出、运行中/upcoming 各自滚动、无横向溢出/全页滚动（H25–H27 通过）。
- 真机 live（只读 3090）：打开 46ms；panel 288×232（内容高，<75vh）、位于触发器上方、视口内；运行中 3 行/2 分组；upcoming 真实读到 1 条 `15分钟U回函门禁巡检`（due `2026-12-29T18:22:31.406Z`，倒计时 09:34，两列）；L9 通过；无本插件 JS 错误。**3090 进程 PID 12088（启动 2026-12-29 20:57:29）在 live 前后不变，未重启**；live 脚本无任何 schedule 写调用，仅点击触发器/弹窗内/外部与读 DOM。dev 02:0x 的 live 曾读到 2 条（含 `U 门禁健康检查` due 18:07:30Z）；我的运行在 18:13Z（02:13 +08）时该任务已到期并按口径被过滤，属正确行为，不构成矛盾。

### 4.3 逐项判定（对应 §1 的 V0–V8）

| 组 | 判定 | 说明/证据 |
|---|---|---|
| V0.1 基线冻结 | **通过** | 旧测试文件哈希未变；91→112；基线对照见 §0.1 |
| V0.2 变更范围 | **通过** | 同 4.1；宿主/旧叶子/旧门禁未改 |
| V0.3 无新依赖/主题色 | **通过** | package.json 仅 version/description；新组件体无字面 hex（U9h）；无新抽象/虚拟列表 |
| V0.4 断言零弱化 | **通过** | wiring diff 全为新增；client-shape 未改；E2E 旧检查全保留（H16 按新规格） |
| V0.5 E2E 夹具兼容 | **通过** | fakeCtx 具备 `get`/`on` 与同形 `remote.schedule`（可 absent/error/invalid/throw/hold）；28/28 实测 |
| V0.6 TDD 证据 | **通过（有缺口）** | E2E RED 有原始日志 `e2e-red-before-impl.log`：旧产物上 H6/H19–H24 失败、H16 超时，EXIT=1；单测/接线 RED 仅 dev-evidence §1–§2 引述（无 `unit-red.log` 原始文件）→ 见 F6 |
| V0.7 证据不污染旧目录 | **通过** | `docsDir` 已改 `docs/dialogue-alert-upcoming-20261230/e2e`；旧目录 `docs/queue-overview-20261223` 文件 mtime 未变（harness 01:19 系基线运行，live-open 12-23）；我的两次 E2E 只写新目录 |
| V0.8 文档/版本 | **部分通过** | version 0.4.0/description/SPEC/README 主体已更新；README 每文件测试数错误 → F4 |
| V1.1 75vh 上限 | **通过** | 代码 `:252-254` ratio 0.75、gutter 32；`Math.min(0.75h, h-32, anchorSpace)` `:309`；实测 675（900 高）；旧 320/96 常量已删（W7/U9g） |
| V1.2 标题栏固定 | **通过** | 共享 `SECTION_HEADING_STYLE` `flex:0 0 auto`；H16 标题 rect 在 panel 内；E2E 滚动区各自滚动不牵动标题 |
| V1.3 运行中内部滚动 | **通过** | H16 465/12160；`runningArea` `flex:1 1 auto; minHeight:0; overflowY:auto` |
| V1.4 upcoming 上限滚动 | **通过** | H16/H20/H25–H27：section≈160（35vh 更小时随 35vh）、list 138/560 可滚 |
| V1.5 panel 不自滚 | **通过** | `overflow:hidden`、clientHeight=scrollHeight=673；H16 |
| V1.6 位置与顺序 | **通过** | H20：section 在 running 滚动区之下、距 panel 底 11px；无按钮/链接/操作区 |
| V1.7 标题同款 | **通过** | H20 对计算样式逐字段深度相等（12px/600/rgb(154,163,178)/18px/padding 0 8 4 8）；共用 `SECTION_HEADING_STYLE` |
| V1.8 标准视口无全页滚动/裁切 | **通过** | doc 900；panel 在视口内；E2E H16 |
| V2.1 窄屏宽度夹紧 | **通过** | 公式 `min(288, max(0, vw-16))` `:298`；360→288、320→288、160→144；left≥8；旧 `Math.max(160,...)` 已删 |
| V2.2 小视口高度回退 | **通过（计划枚举视口）** | 360×480→360、320×400→300、160×400→300；标题可见、无裁切。**更小高度见 F1–F3** |
| V2.3 无全页滚动/横向溢出 | **通过（计划枚举视口）** | H25–H27 断言 doc 无滚动/无横向溢出；更小高度见 §4.4② |
| V3.1 跨会话全量 | **通过** | 仅 `catalog()`；不按 session 过滤；H19 sess-A/B/C 合并；live 读到真实任务 |
| V3.2 过滤口径 | **通过** | H19 排除 too-far/expired/inactive/canceled/deleted、纳入 edge-window；U1/U2/U5 |
| V3.3 全类型 | **通过** | H19 覆盖 at/weekly/daily/every/cron；U2（kind 未知/缺失不丢） |
| V3.4 稳定排序 | **通过** | H19 顺序 `early-a < tie-0 < tie-a < tie-b < late-c < edge-window`；U3（含乱序/重复调用） |
| V3.5 防御/名称 | **通过** | U6（Z/+08:00/本地同瞬间、非法跳过）、U7/U7b（坏数据/不修改输入/trim/回退 id） |
| V3.6 U1–U8 覆盖 | **通过** | 11 例含计划 §3 全部列举值（600000/599999/59000/60000/59999/1500/1000/999/1/0/-1/NaN/Infinity；parse 的 ok/false/null/{}/undefined 等） |
| V4.1 两列行 | **通过** | H20：cells=2、名称 ellipsis+title、倒计时 right/tabular-nums/nowrap、行高 28/圆角 8/12px；U9h |
| V4.2 稳定钩子 | **通过** | `data-dsh-upcoming-row/due/countdown/list/state/title`、`data-dsh-upcoming="section"`；key=id |
| V4.3 单一 1s 时钟 | **通过** | 全源码仅 2 个 `setInterval`（45s 既有 + 1s upcoming `:916`）；H6/H22 created1s=1、active1s=1；不按行建 timer（U9d） |
| V4.4 倒计时 | **通过** | H22 `00:07→00:05`、`00:41→00:39`；H19 deltas 1s；U4 取整全表 |
| V4.5 到期移除 | **通过** | H22 tick-a 在到期后消失、只剩 tick-b；不读 catalog/不发请求；客户端无宿主取消/删除调用 |
| V4.6 行无交互 | **通过** | H20 section interactive=0；live L9 interactive=0；U9h 无 onClick/button/a |
| V5.1 文案 | **通过** | 叶子常量唯一来源（U9a 断言源码不硬编码文案）；H23/H24/H21 精确文案 |
| V5.2 占位 28px | **通过** | H23 loading h=28、H24 empty h=28；`UPCOMING_STATE_STYLE height:28`；有行按行增长 |
| V5.3 首次/刷新语义 | **通过** | H23 首次 loading；H21 hold 期间 6 行保留、无 loading 文案，release 后换 2 行 |
| V5.4 错误隔离 | **通过** | H21 `ok:false`/value 非数组 → error 文案且运行中 3 行仍在；H18 无页面未捕获异常 |
| V5.5 订阅/释放 | **通过** | H6 changed/reset 各 1；H8 关闭后 0/0；H21 reset 触发重读；源码 try/catch（`:848-861`） |
| V5.6 防竞态 | **通过（静态+顺序场景）** | `requestSeq`/`disposed` 守卫（U9e）；E2E 未构造乱序响应；残余风险见 §5 |
| V5.7 关闭态零成本 | **通过** | H1 catalog 0/订阅 0/timer 0；H8 关闭 1.5s 后 active1s=0、无新读取 |
| V6.1 唯一开关 | **通过** | H9/H10/H11、L6/L7；点击外部/Esc/弹窗内不关闭 |
| V6.2 触发器语义 | **通过** | H2/H3/H17、L1/L2；打开时 title 移除、关闭恢复、aria 正确、紧凑图标可开 |
| V6.3 运行中列表 | **通过** | H4/H5/H12–H15、queue-overview 8 例、live L3 |
| V6.4 弹窗几何 | **通过** | H3/H25–H27：portal body、fixed、z-index 300、圆角 12、内边距 10、边框、触发器上方/视口内 |
| V6.5 状态栏/报警/余额 | **通过** | integration 5/5；client-shape 12/12；E2E H1/H2/H7；old 45s 兜底仍在 |
| V6.6 测试不缩水 | **通过** | 原 91 例全部仍在（逐文件计数 2/12/7/3/1/27/8/9/22 与基线一致）；总数 112；E2E 28（H0–H18 + H19–H27）；live 9（L1–L9） |
| V7.1 无新服务端接口 | **通过** | `src/index.ts`/`lib/index.js` 哈希不变；无 `@Remote`/新路由/push/持久化 |
| V7.2 仅既有读 | **通过** | 仅 `catalog()`；无 schedule 写/历史/list；新组件无 fetch |
| V7.3 inject 不变 | **通过** | `:64`；client-shape R2/R3 12/12；U9b |
| V7.4 无任务执行/副作用 | **通过** | 静态无写调用；live 仅点击/读 DOM；3090 PID 未变；未创建/修改/删除定时任务、未发送消息 |
| V7.5 客户端只读断言 | **通过** | H20/H8；live L9/L3；E2E 面板 interactive=0 |
| V8.1 类型检查 | **有条件通过** | 声明脚本 `npm run typecheck` exit 1（pre-existing，见 F5）；等价命令 host+client 均 exit 0（TS 6.0.3）；**tsconfig 默认不覆盖 src/client**，须单独配置；不能记作「npm run typecheck 通过」 |
| V8.2 单测 | **通过** | 112/112（独立复跑） |
| V8.3 集成 | **通过** | 5/5（独立复跑） |
| V8.4 构建/产物 | **通过** | build:client exit 0；重建前后 sha 一致（产物最新）；`lib/client.js` 含新文案/钩子（U9j/W9）；宿主半未变 |
| V8.5 确定性 E2E | **通过** | 28/28（独立复跑；`e2e-verifier-deterministic.log`） |
| V8.6 真机只读冒烟 | **通过** | 37/37（A28+B9，独立复跑；`e2e-verifier-live.log`）；3090 未重启；无写入 |
| V8.7 证据落盘 | **通过** | dev 日志 + 我的日志/读数/探针/截图均在 `docs/dialogue-alert-upcoming-20261230/`；dev 的 e2e 目录副本在 `e2e-dev-snapshot/`、读数副本 `e2e/e2e-readings.dev.json` |

### 4.4 发现项（必须明确列出）

**不通过项（补充压力检查，超出计划 A2 明列视口）**

- **F1 极小视口高度下 upcoming 底部被 panel 裁切（真实裁切）**
  - 复现：320×190（触发器 bottom:40、宽 256）：panel `y=8,h=102`（bottom=110，overflow 裁剪边=109）；upcoming section `y=47,h=66.5,bottom=113.5`，超出裁剪边 **4.5px**，最后一行只露半截（截图 `verifier-viewport/vp-w320h190.png`）；360×190 完全相同。此时运行中列表 clientHeight=0。
  - 阈值：触发器贴底（bottom 40）时，视口高 ≲197px 开始裁切（200px 恰好不裁、只占掉底部 padding）；`top` 锚点场景阈值约 <151px。
  - 证据：`verifier-viewport-probe.json` 中 `w320h190`/`w360h190`（`clippedByPanel:true`、`sectionBottomVsPanelBottom:3.5`）。
- **F2 极小视口高度（200px）时「运行中会话」列表被挤压到 0px（不可见）**
  - 复现：320×200、360×200、160×200（触发器贴底）：panel h=112；running scroll `clientHeight=0`、`scrollHeight=12160`（运行中行完全不可见）；upcoming section 70 完整可见（`list 48/224` 可滚），无 panel 溢出裁切、无全页滚动；但 section 占用了 8px 底部 padding（`sectionOverlapsPadding:true`）。240px 高度时 running 仅 18px（不足一行）。
  - 归因：panel 安全上限取锚点空间（h-88=112），而「标题+upcoming 最小内容」约需 120px，运行中区按 flex 让位到 0；不是 `0 0 auto` 单独造成，但固定不收缩的 upcoming 优先保住了自己。证据：`verifier-viewport-probe.json` `w320h200`/`w360h200`/`w160h200`；截图 `vp-w320h200.png`。
- **F3 极小锚点空间（触发器位于屏幕中上部）时 upcoming 被 panel 裁切**
  - 复现：1400×900、触发器 top=180（锚点上方空间 164 < 最小内容高约 199）→ panel h=164（y=8..172），section bottom=207，**裁 35px**；top=200（锚点 184）→ panel h=184，**裁 15px**；top=220（锚点 204）不裁但占 padding；top=230 正常；top=20（锚点 4，自动改向下展开）正常（675）。
  - 归因：既有 `QUEUE_OVERVIEW_MIN_ABOVE=160` 的翻向阈值小于新最小内容高（约 199），锚点空间在 160–199 之间时仍向上展开，导致裁切；SPEC §4.2.4 写的「贴顶且上下都窄」不准确（y=180 时下方有 672px 空间）。
  - 证据：`verifier-viewport-probe.json` 的 `anchor-top-180`/`anchor-top-200`；截图 `vp-anchor-top-180.png`、`vp-anchor-top-200.png`。

**轻微文档/工程项**

- **F4 README 每文件测试数错误**：`README.md` 测试集行写 `usage-stats 21、client-shape 9、host-loader-topology 5`，实际逐文件复跑为 **usage-stats 22、client-shape 12、host-loader-topology 1**（总数 112 正确）。这些数字在基线 README 中就错，dev 更新总数 91→112 时把错误明细带入新行。建议顺手修正。
- **F5 类型检查门禁不可用且不覆盖客户端（pre-existing，环境/工程偏差，非本次功能缺陷）**：`npm run typecheck` → exit 1（`'tsc' is not recognized`；插件 `node_modules/.bin` 只有 `tsdown.cmd`，devDependencies 声明的 `typescript ^5.9.0` 未安装，`scripts/build.ps1` 的 junction 清单也不含 typescript）；`tsconfig.json` `exclude:["src/client"]`，即使脚本可跑也不检查本次改动的 client 源码。实际可用的是 checkout 自带 **TS 6.0.3**（与声明 `^5.9.0` 有版本偏差）。我的判断：**功能验收层的「类型检查通过」成立**（host 与 client 分别 exit 0，lead 与我独立复跑一致），但交付说明不能写「`npm run typecheck` 通过」；建议后续（不阻断本次）：安装 typescript / 调整脚本、增加 client 的 tsconfig 与 typecheck 命令、把 TS 版本偏差写进 README/SPEC。
- **F6 TDD 证据缺口（轻微）**：E2E 有原始 RED 日志；`upcoming-schedules` 与 `upcoming-wiring` 的 RED 只有 dev-evidence 引述（`ERR_MODULE_NOT_FOUND` / `missing source marker`），未保存 `unit-red.log` 原始输出。不影响本次功能判定，但「TDD 证据」仅部分可独立复核。

**观察项（不构成不满足）**

- **O-1 重复 id 去重语义**：叶子在 `seen.add(id)` 之后才检查 `status`/窗口（`src/lib/upcoming-schedules.ts:66-71`）——若同 id 首条 `scheduledAt` 合法但 `inactive`/已到期，则后续同 id 的 active 窗口内条目会被丢弃。计划写「保留首个合法条目」，对「合法」是否含 status/窗口存在歧义；DSH 的 `id` 全局唯一，真实数据不受影响；单测只覆盖了「首条 scheduledAt 非法 → 保留后条」。建议（非必须）：把 `seen.add` 移到窗口/状态过滤之后，或明确文档口径。
- **O-2 `data-dsh-upcoming-due` 为规范 ISO 而非原始 `scheduledAt` 字符串**（D2）：`new Date(dueAt).toISOString()`（`:955`）。DSH 的 `scheduledAt` 本身就是 4 位年 UTC RFC3339，真实数据下等价；`+08:00` 输入会被规范化。计划字面偏离但语义（绝对瞬间）保持，已在 SPEC/dev-evidence 说明。
- **O-3 D1 `flex:0 0 auto` 偏离计划字面 `0 1 auto`**：dev 以 400 行实测证明字面写法把 upcoming 压到 28px/列表 7px；改 `0 0 auto` 后正常高度行为正确（160/138）。这是 F1/F3 的直接成因，已在 SPEC/dev-evidence 如实记录。

### 4.5 专项复核（lead 追加 5 点）

1. **typecheck**：见 F5/V8.1。结论：`npm run typecheck` exit 1（pre-existing）；client 源码确实未被项目 tsconfig 覆盖；用临时 tsconfig + pnpm 的 `@types/react@18.3.31`/`@types/react-dom@18.3.7` 单独跑 `src/client/index.ts` → **exit 0**（我独立复跑，TS 6.0.3）。验收「类型检查通过」可以成立但须限定命令与覆盖范围；建议要求 dev 后续补 client typecheck 配置/让脚本可用（只给建议，本次不作为功能阻断项）。
2. **小视口/极小高度（`flex:0 0 auto` 是否挤压/裁切）**：见 §4.4 F1–F3。明列小视口（360×480、320×400、160×400）通过；320×300/360×300/160×300 无裁切、无全页滚动（运行中可见 57px）；320×240/360×240 无裁切但运行中仅 18px（<1 行）；320×200/360×200/160×200 无溢出裁切但运行中 **0px**（F2）；320×190/360×190 起裁切（F1）；锚点空间 <199px 时裁切（F3，含 1400×900 下触发器 y=180/200）。**对照用户「在窄视口和小视口下没有裁切、没有全页滚动」：计划枚举视口与 300/240/200 高度满足字面（无裁切/无全页滚动），但 190 及以下与极小锚点不满足，且 200 高度下运行中列表不可用。故该项判定为：计划范围通过、补充边界不通过。**
3. **build.ps1/package.json/README 与现状一致性**：`scripts/build.ps1` 用 `<checkout>/node_modules/.bin/tsc.cmd`（TS 6.0.3），与 package.json 声明的 `typescript ^5.9.0` 不一致；package.json 的 `typecheck` 脚本在本机不可运行；README 已加「找不到 tsc 时改用 checkout tsc」的注记，但命令清单仍以 `npm run typecheck` 为主且未说明 client 不被覆盖；SPEC §6 未列 typecheck 门禁。**判断：应作为环境/工程偏差写入交付说明（非功能缺陷）**；建议同步 README/SPEC 的 typecheck 说明并补 client 覆盖。
4. **单一 1s 时钟/关闭释放/按秒递减/到期移除**：静态仅 2 个 `setInterval`（45s 既有 + 1s `:916`）；E2E H6 打开后 created1s=1、active1s=1、订阅 1/1；H22 `00:07→00:05`、`00:41→00:39`、到期行移除、tick 期间 catalog/fetch 不增长、仍只有 1 个 1s timer；H8 关闭后 active1s=0、订阅 0/0、无新读取、created1s 不增长；live 正常。**通过**。说明：`created1s` 每打开一次 +1（每次挂载新建一个 timer，属预期），关闭即 clear。
5. **R2 事件未送达**：SPEC §4.2.4「已知限制（可接受降级）」明确写：`schedule/changed` 依赖宿主通知，未送达时新增任务延迟到下次重开或 `connection/reset`，本地到期仍按时移除；dev-evidence §8 明确「因禁止真机改任务，未验证 `schedule/changed` 端到端送达；`connection/reset` 同样仅假件验证」。确定性 E2E H21/H22/H8 用同形假件验证了回调→重读→保留快照/恢复与释放。**已如实记录**；真机事件送达仍为未验证项（残余风险，符合计划 R2 的降级定位）。

## 5. 结论

- **计划 §2 A1–A8（含用户确认口径）：通过。** 独立复跑：等价类型检查 host+client exit 0、`node --test` 112/112、`integration-check.mjs` 5/5、`build:client` 可复现（产物 sha 与 dev 一致）、确定性 E2E 28/28、live 只读冒烟 37/37（A28+B9）；无新增 `@Remote`/HTTP/push/持久化/依赖/任务执行，`inject` 仍 `['slots','connection']`，宿主 `src/index.ts` 与旧证据未改，既有断言零弱化，旧证据未被覆盖。
- **补充极小视口/极小锚点压力检查：不通过（F1–F3）。** F1（视口高 ≤190px 出现真实裁切）、F3（锚点上方空间 160–199px 时裁切）为真实视觉缺陷；F2（200px 高时运行中列表被压至 0px）为可用性缺陷。计划 A2 明列的 360×480/320×400/160×400 通过；新增 300/240px 高度无裁切、无全页滚动；200px 起运行中列表被牺牲、190px 起裁切。
- **轻微项**：F4 README 每文件测试数错误；F5 `npm run typecheck` 不可用且不覆盖 client（pre-existing 环境/工程偏差）；F6 单测/接线 RED 原始日志缺失。
- **建议**：
  1. 若要求「任意窄/小视口无裁切」：请 dev 修复 F1/F3。可行方向（供参考）：运行中滚动区改 `flex: 1 1 0`（basis 0）+ upcoming 改 `flex: 0 1 auto`（被压时内部列表收缩而不是裁切），或把 `QUEUE_OVERVIEW_MIN_ABOVE` 提高到不小于最小内容高（约 200px）以避免 160–199px 区间的「向上展开却装不下」；同时补 320×240/200/190、极短视口与锚点上移的 E2E 断言。
  2. 若产品决定最小支持视口高度（例如 ≥240px 且触发器贴底）：在 SPEC/README/交付说明中明确写出该下限与 200px 时运行中列表不可见的限制，并把 F3 的「锚点中上部」前提写清（修正「上下都窄」表述），本次可按「通过 + 已知限制」交付。
  3. 工程债（不阻断）：安装 typescript 或改 typecheck 脚本；新增 client 的 typecheck 配置/命令；README 计数改 22/12/1；交付说明注明 TS 6.0.3 偏差。
- **残余风险**：R2 真机事件送达未验证（SPEC 已记降级；本地到期不受影响）；计时器漂移 ≤1s；`flex:0 0 auto` 极端边界 F1–F3；1s tick 只重渲染 upcoming 子组件（H7 验证 hooks/fetch/catalog 不增长）；live 仅单标签页只读冒烟（未测重连/多标签/宿主重载）；`requestSeq` 防竞态仅静态+顺序场景验证，未构造乱序响应 E2E；`innerHeight*0.75`/`innerHeight-32` 用 JS 内高近似 CSS `75vh/100dvh`，移动端动态视口条场景未真机验证。
- **证据位置**：本报告 `verify-report.md`；我的复跑日志 `e2e-verifier-deterministic.log`、`e2e-verifier-live.log`、`verifier-unit.log`；视口探针 `verifier-viewport-probe.json` + `verifier-viewport/*.png`；E2E 读数 `e2e/e2e-readings.json`（我的 live 运行，37/37）；dev 原始读数副本 `e2e/e2e-readings.dev.json`、dev 的 e2e 目录副本 `e2e-dev-snapshot/`；dev 证据 `dev-evidence.md`、`e2e-red-before-impl.log`、`unit-final.log`、`build.log`、`integration-check.log`。

---

## 6. 增量复验（修复轮 F1–F6，2026-12-30 02:23–02:35 +08:00）

> 本节为 task-3 修复轮后的独立复验（verifier 只写本报告、未改业务代码）。§5 的「不通过（F1–F3）」是修复前判定，已被本节与 §7 取代。dev 修复证据见 `dev-evidence.md` §9 与 `fix-*.log`；本节结论来自我自己的复跑与独立探针。

### 6.1 变更范围与只读核对

- 本轮相对上轮新增/修改：`src/client/index.ts`（`QUEUE_OVERVIEW_MIN_ABOVE` 160→240；upcoming `maxHeight` 新公式 `min(160px, 35vh, max(50px, calc(100dvh - 186px)))`；注释）；`scripts/build.ps1`（+`typescript`/`@types/react`/`@types/react-dom` 三个 junction，保留 UTF-8 BOM）；`package.json`（`typecheck` 改为 host+client 两次 `node node_modules/typescript/bin/tsc --noEmit`）；新增 `tsconfig.client.json`；`test/upcoming-wiring.test.mjs`（U9f/U9g/U9j 按新公式/阈值同步）、`test/queue-overview-wiring.test.mjs`（W9 bundle 新公式字符串；diff 仍只有新增行）、`scripts/e2e-queue-overview.mjs`（harness `setTriggerTop`、tiny×6、anchor×3）；`SPEC.md`/`README.md`/`lib/client.js`(+map)。
- 未改（哈希核对）：`src/index.ts` `5e6f0b41719d4b38`、`src/lib/upcoming-schedules.ts` `ec0ec45da9692f26`、`src/lib/queue-overview.ts` `cf5aaf351c96704f`、`test/upcoming-schedules.test.mjs` `04312f8db1ec5e51`、`test/client-shape.test.mjs` `9640228b47fcca3d`、`lib/index.js` `a3eaf0d8fac3bb73`、`docs/queue-overview-20261223/`（旧证据目录 mtime 未动）。
- 只读复核：`inject` 仍 `['slots','connection']`（`:64`）；client 无 `@Remote`/`registerPush`/`webServer.register`/写文件/localStorage/sessionStorage/`ctx.emit`/`remote.schedule.(delete|update|create|list|history)`/WebSocket/XHR；全文件仍仅 2 个 `setInterval`（45s 既有 `:612`、1s upcoming `:921`）；E2E 无 schedule 写调用、无输入/发送操作。上轮只读结论保持。

### 6.2 独立复跑命令与结果

| 门禁 | 我实际运行的命令 | 结果 |
|---|---|---|
| 类型检查 | `npm run typecheck` | **exit 0**（无输出；先 `tsconfig.json` host，再 `tsconfig.client.json` client） |
| client 覆盖 | `node node_modules/typescript/bin/tsc -p tsconfig.client.json --listFiles` | 含 `src/client/index.ts`、`src/lib/upcoming-schedules.ts`、`src/lib/queue-overview.ts`、`@types/react/index.d.ts`、`@types/react-dom/index.d.ts`、`@deepseek-ai/dsh-client-ui-sidebar` 类型；`tsconfig.client.json`：`strict:true`、`include:["src/client"]`（带出被 import 的 `src/lib`），无 `@ts-ignore/@ts-expect-error/@ts-nocheck` |
| 工具链 | junction 核对 | `node_modules/typescript` → checkout `typescript`（`tsc --version` = **6.0.3**）；`node_modules/@types/react`、`@types/react-dom` junction 均存在 |
| 单测 | `node --test` | **112/112 通过，exit 0**；逐文件复跑：usage-stats 22、interruption 27、client-shape 12、host-integration 3、alarm-replay 2、footer-fit 7、host-loader-topology 1、queue-overview 8、queue-overview-wiring 9、upcoming-schedules 11、upcoming-wiring 10（`fix-verifier-unit.log`） |
| 集成 | `node integration-check.mjs` | **5/5 PASS，exit 0**（`fix-verifier-integration.log`） |
| 构建 | `npm run build`（`scripts/build.ps1`，`DSH_CHECKOUT` 指向 repo） | **exit 0**；`scripts/build.ps1` 首 3 字节 `EF BB BF`（BOM 保留）；`lib/client.js` 42937B、重建前后 sha16 均 **`8de91a4ec1faa23c`**；`lib/client.js.map` 前后均 `85bd50e554fc7933`；`lib/index.js` 前后均 `a3eaf0d8fac3bb73`（宿主半未变）→ 产物即最新源码（`fix-verifier-build.log`） |
| 确定性 E2E | `node scripts/e2e-queue-overview.mjs` | **37/37 通过，exit 0**（原 28 + tiny×6 + anchor×3；`fix-verifier-deterministic.log`） |
| 真机只读冒烟 | `node scripts/e2e-queue-overview.mjs --live` | **46/46 通过（A 37 + B 9），exit 0**（`fix-verifier-live.log`）；3090 **PID 12088 运行前后不变**（未重启）；无 schedule 写；未发消息 |

我的 E2E 关键读数（`e2e/e2e-readings.json` / `e2e-readings.verifier-deterministic.json`）：
- 标准 1400×900、400 运行中 + 20 upcoming：panel 675（=75vh）、运行中 465/12160、upcoming 160、列表 138/560、文档无滚动；打开 49ms（无回归）。
- **tiny（400 运行中 + 8 upcoming，底部触发器）**：320×240 → panel 153 / 运行中 49 / 区块 54 / 列表 32；320×200 → 113 / 13 / 50 / 28；320×190 → 103 / 3 / 50 / 28；360×200 → 113 / 13 / 50 / 28；360×190 → 103 / 3 / 50 / 28；160×200 → 112 / 12 / 50 / 28；**全部 `panelOverflow=0`（scrollHeight=clientHeight）、无全页滚动/横向溢出、标题栏与两区块可见、列表可滚**，6/6 通过。
- **anchors（1400×900，400 运行中 + 8 upcoming）**：top=180 → **openBelow=true**、panel 673（y=219..892）、运行中 463、区块 160、列表 138；top=200 → **openBelow=true**、panel 653（y=239..892）、运行中 443；top=260 → openBelow=false、panel 245（y=8..253）、运行中 35；均 panel 无溢出、无全页滚动。3/3 通过。
- live：打开 73ms；panel 288×?（内容高 <75vh）、触发器上方、视口内；运行中 3 行/2 分组；upcoming 真实 1 条 `02:30 日 K 与白皮书复查`（due `2026-12-29T18:30:00Z`，倒计时 04:08，两列）；无本插件 JS 错误。dev 02:21 跑时见 3 条，我的 02:25 跑时前两条已到期（按口径过滤），属正确行为。
- 独立探针（临时脚本，400 运行中 + 8 upcoming，25 个用例，`verifier-viewport-probe-fix.json` + `verifier-viewport-fix/*.png`，0 页面错误）：320×300 → panel 214 / 运行中 59 / 区块 105；360×480 → 360/150/160；320×400 → 300/110/140；160×400 → 300/110/140；320×190 → 104/4/50；360×190 → 104/4/50；320×200 → 114/14/50；**全部 clip=False、doc 无滚动/横向溢出**（与 E2E 的 ±1px 差异来自触发器几何，方向与结论一致）。

### 6.3 F1–F6 逐项复验（对照 §4.4）

| 项 | 复验结果 | 证据 |
|---|---|---|
| **F1** 极小视口裁切 | **已修复** | 修复前（我的上轮探针 `verifier-viewport-probe.json`）：320×190 panel 102、运行中 0、区块 66.5、section bottom 113.5 vs 裁剪边 109 → 裁 4.5px；修复后 E2E：320×190 → panel 103 / 运行中 3 / 区块 50 / 列表 28、overflow 0、无裁切；360×190 同；我的探针 320×190 → 104/4/50、clip=False、doc=320×190。旧问题用例（320×190/200/240、360×190/200、160×200）6/6 通过 |
| **F2** 200px 时运行中列表被压到 0 | **已修复** | 修复前 320×200 → 运行中 0；修复后 320×200 → 113/13/50（运行中 clientHeight 13 >0）；320×240 → 153/49/54；160×200 → 112/12/50；我的探针 320×200 → running 14、320×240 → running 50；E2E 断言 `runningScroll.clientHeight > 0` 全部通过 |
| **F3** 极小锚点裁切 | **已修复** | 修复前（上轮探针）：1400×900 top=180 → panel 164（y=8，向上）、section bottom 207，裁 35px；top=200 → panel 184，裁 15px。修复后 **openBelow=true（向下）**：top=180 → panel 673、y=219..892、运行中 463、无裁切；top=200 → panel 653、y=239..892、运行中 443；top=260（上方空间 245≥240）→ 仍向上、panel 245、运行中 35、无裁切。E2E 断言 `openBelow === expectedBelow` 且向下时 `panel.y >= trigger.bottom + 7`、向上时 `panel.bottom <= trigger.y - 7`；我的探针：top=180 panel.y 218 > trigger.bottom 210、top=200 238 > 230（确认向下展开），top=260 panel.bottom 252 < trigger.y 260（向上） |
| **F4** README 逐文件计数 | **已修复** | README 逐文件实测值 = 22/27/12/3/2/7/1/8/9/11/10（合计 112），与我逐文件复跑完全一致；旧错误 21/9/5 已消失 |
| **F5** typecheck 门禁 | **已修复** | `npm run typecheck` **exit 0**（host+client 双 tsc）；client 覆盖经 `--listFiles` 确认（含 `src/client/index.ts`、`src/lib/upcoming-schedules.ts`、@types/react(dom)）；`scripts/build.ps1` 增 3 个 junction 且 BOM 保留、`npm run build` 实跑成功；README/SPEC 更新命令与 TS 6.0.3 偏差说明，旧「npm run typecheck 找不到 tsc（D4）」脚注已移除（grep 无残留）；README 注明首次克隆需先 `npm run build` 建链接 |
| **F6** unit RED 原始日志 | **已基本弥补** | `fix-red-unit.log`：旧源码/旧产物上 `tests 19 / pass 15 / fail 4`，失败为 W9（bundle 缺 `min(160px, 35vh, max(50px, calc(100dvh - 186px)))`）、U9f（公式期望）、U9g（`QUEUE_OVERVIEW_MIN_ABOVE = 240` 期望）、U9j（bundle 缺新公式）——真实断言失败；`fix-red-e2e.log`：28/37（tiny 6 例真实失败；anchor 3 例因 harness `above=NaN` 的测试夹具错误一并失败，dev 已披露，anchor 修复的真实 before/after 证据是我的上轮探针 + 本轮方向断言）。**残留**：最初 S1/S2 的 `upcoming-schedules`/`upcoming-wiring` RED 仍只有 dev-evidence §1–§2 的引述，无原始 `unit-red.log`（轻微，不影响功能） |

### 6.4 常规回归与「不弱化」复核

- 计划明列小视口回归：360×480、320×400、160×400 在 E2E H25–H27 与我的探针均通过（无裁切、无全页滚动、无横向溢出；运行中 150/110/110px）。320×300/360×300 通过（panel 214、运行中 59、区块 105）。
- 标准 1400×900 行为不变：675 / 465/12160 / 160 / 138/560；`panel.scrollHeight=clientHeight`；无全页滚动。
- 新测试真实性：tiny 用独立公式 `expectSection=min(160, 35vh, max(50, h-186))` 与 DOM 实测比对，并断言 `panel.scrollHeight<=clientHeight+1`、运行中 `clientHeight>0`、区块 ≥49.5、列表 `clientHeight` 在 `section.h-25..section.h-21`、rows=8、doc 无滚动/横向溢出、无按钮；anchor 断言 `openBelow===expectedBelow`、panel 位于触发器下方/上方 7px 以上、panel 不越视口、`scrollHeight<=clientHeight+1`、区块≈160、运行中 `>100`（向下）/`>20`（向上）、列表可滚、rows=8、doc 无滚动。**非恒真**：期望值由规格公式独立计算，且旧实现 RED（tiny 6 例 + 我上轮探针）证明断言可失败。
- 夹具确认：tiny/anchor 沿用 H16 的 `big`（40 工作区×50 会话、400 running；`runningScroll.scrollHeight=12160`）与 `viewportEntries`（8 upcoming）；tiny/anchor 均断言 `rows.length===8`；E2E 读数 `tiny` 的 running clientHeight（49/13/3）与我的同夹具探针一致。anchor 的 `setTriggerTop` 复位到 `bottom:40px`，`readUpcoming` 返回 trigger rect。
- W9/U9f/U9g/U9j 仅按新公式/阈值同步：W9 bundle 期望字符串改为新公式；U9f 新公式断言（保留 `flex:0 0 auto`、`!0 1 auto`、`minHeight:0`、`overflow:hidden`）；U9g 增 `QUEUE_OVERVIEW_MIN_ABOVE=240` 与 `openBelow` 决策正则（保留 75vh/100dvh-32/宽度夹紧/320-96-160 移除等旧断言）；U9j 新公式字符串（保留全部旧文案/钩子断言）。`test/queue-overview-wiring.test.mjs` diff 仍只有新增行；`client-shape` 未改（12/12）。E2E 旧 28 检查全部保留，新增 9 检查；旧检查 H0–H18/L1–L8 未删（H1/H6/H7/H8 追加、H16 按新规格修订）。
- 证据保护：dev 修复轮 e2e 读数保留为 `e2e/e2e-readings.fix-dev.json` 与 `e2e-fix-dev-snapshot/`；我确定性跑的读数保存为 `e2e/e2e-readings.verifier-deterministic.json`；`e2e/e2e-readings.json` 最终为我的 live 运行（46/46）。dev 的 `e2e-readings.dev.json`、`e2e-dev-snapshot/` 仍在；旧证据目录 `docs/queue-overview-20261223/` 未动。

### 6.5 残余边界与 SPEC/README 表述核对

- **最小支持视口 190px（底部触发器）**：SPEC §4.2.3/§4.2.4 与 README 已写明；实测（E2E+探针）190/200/240/300/400/480 全部无裁切、运行中 >0，190 时运行中 3–4px、区块 50、列表 28。**<190 不保证**：我的探针 320×170 → panel 84、section bottom 97、裁剪边 91 → 裁 6px；320×160 → 裁 16px；320×180 → panel 94、section bottom 97 ≤ 裁剪边 101 → 无可见裁切，但 running=0 且底部 padding 被占 8px。SPEC §4.2.4 的「180px 时内容需约 100，会溢出约 8px」描述的是内容盒溢出（约 78 vs 72）；可见裁切约从 ≤177px 起；「<190 不保证」的结论保守且正确（见 O-5）。
- **双窄锚点**：SPEC §4.2.4 / README 已写明「触发器上下两侧空间都 < 约 238px 仍可能裁切」。探针复现：400×400 top=180（above 165 / below 173，均 <238）→ 向下展开、panel 174、区块 140、section bottom 397 > panel 392 → 裁约 6px、running 0；300×300 top=150（above 135 / below 103）→ 向上、panel 134、区块 105、bottom 152 > panel 142 → 裁约 10px；400×400 top=160（above 145 / below 193）→ 向下、panel 194、无裁切（running 4）。与 SPEC 表述一致；属已声明的极端边界。
- **R2 事件送达**：SPEC §4.2.4「已知限制」与 dev-evidence §8/§9.5 均如实写明未真机验证 `schedule/changed`/`connection/reset`（禁止改任务；仅打开时读取真机验证 + 假件验证回调/重连）；live 只读读到真实 upcoming 任务。表述与实测一致。
- **TS 6.0.3 vs `^5.9.0`**：README/SPEC 已注明本地 tsc 来自 checkout（6.0.3）且与声明存在版本偏差；`npm run typecheck` 依赖 `npm run build` 建立的 junction（README 已说明首次克隆需先 build）。
- **其他残余**：`requestSeq` 乱序响应未构造 E2E（静态+顺序场景）；1s 计时器漂移 ≤1s；`100dvh` 为 CSS 动态视口、与 JS `window.innerHeight` 在移动端动态工具条场景下未真机验证；live 仅单标签页只读冒烟（未测多标签/断线重连/宿主重载）；类型检查中可选 remote 访问为 `any`（下述 O-6）。

### 6.6 观察项（轻微、不阻断）

- **O-4** `test/upcoming-wiring.test.mjs` 顶部注释仍写「即将执行区块 flex:0 1 auto + maxHeight:min(160px,35vh)」，与现实现（`0 0 auto` + 新公式）不符；仅注释、不含断言；建议顺手同步。
- **O-5** SPEC §4.2.4 的 180px 示例为内容盒溢出描述；实测 180px 无可见裁切、170/160px 才可见裁切（见 6.5）；「<190 不保证」与 190 下限不受影响。
- **O-6** 新代码使用 `any` 的位置：`let service: any`、`const remote: any`（`createScheduleSource`）、`ClientContext.get/on` 的 `any`、`apply` 包装 `(props: any)`；无 `@ts-ignore`/`@ts-expect-error`/`@ts-nocheck`，无新增为压错误的 `as any`（唯一的 `(window as any).AudioContext` 是既有代码）；client 在 strict 下通过类型检查。属类型严格度局限，不是错误绕过。
- O-1/O-2/O-3（重复 id 去重顺序、`data-dsh-upcoming-due` 规范化 ISO、`flex:0 0 auto` 取舍）保持上轮结论，非新问题。

## 7. 最终结论（2026-12-30 02:35 +08:00）

- **最终判定：通过。** Phase 1 的 F1–F5 全部修复并经独立复验；F6 已由 `fix-red-unit.log`/`fix-red-e2e.log` 基本弥补（原始 S1/S2 单测 RED 仍仅引述）。计划 A1–A8 与上轮已通过项保持；未发现新增功能缺陷。**未通过项：无（在声明的边界内）**。
- **通过依据（独立复跑）**：`npm run typecheck` exit 0（host+client，client 覆盖经 `--listFiles` 确认，@types/react/@types/react-dom junction 就位）；`node --test` 112/112；`integration-check.mjs` 5/5；`npm run build` exit 0、BOM 保留、`lib/client.js` 重建前后 sha16 一致 `8de91a4ec1faa23c`（42937B）、宿主产物不变；确定性 E2E 37/37；live 46/46；3090 PID 12088 前后不变、未重启；无 schedule 写、未发消息；`inject` 仍 `['slots','connection']`、无新增 @Remote/HTTP/push/持久化、宿主/旧测试/旧证据未改、旧断言零弱化。
- **修复验证摘要**：F1 320×190 → panel 103 / 运行中 3 / 区块 50 / 列表 28、overflow 0、无裁切（旧：裁 4.5px）；F2 320×200 → 运行中 13 >0、区块 50（旧：运行中 0）；F3 anchor 180/200 → openBelow=true、panel 673/653（y=219/239）、运行中 463/443、无裁切（旧：向上 164/184、裁 35/15px）；F4 README 计数与实测 22/27/12/3/2/7/1/8/9/11/10 一致；F5 typecheck 双端可用且覆盖 client、build.ps1 BOM 与 junction 正常、README/SPEC 说明一致（D4 脚注已去）。
- **通过范围与边界（须随交付披露）**：最小支持视口 **190px（底部触发器）**；<190px 不保证（170/160px 实测裁 6/16px）；触发器上下两侧空间都 < 约 238px 的极端锚点仍可能裁切（实测 400×400 top=180 裁约 6px、300×300 top=150 裁约 10px）；R2 事件真机送达未验证；TS 6.0.3 vs `^5.9.0`；`requestSeq` 乱序未 E2E；1s 计时漂移；移动端 dvh/innerHeight；live 仅单标签页只读冒烟。
- **证据**：本报告 §6；`fix-verifier-build.log`、`fix-verifier-unit.log`、`fix-verifier-integration.log`、`fix-verifier-deterministic.log`、`fix-verifier-live.log`、`verifier-viewport-probe-fix.json`、`verifier-viewport-fix/*.png`；E2E 读数 `e2e/e2e-readings.json`（我的 live 46/46）、`e2e/e2e-readings.verifier-deterministic.json`、`e2e/e2e-readings.fix-dev.json`、`e2e-fix-dev-snapshot/`；dev 证据 `dev-evidence.md` §9、`fix-red-unit.log`、`fix-red-e2e.log`、`fix-green-e2e.log`、`fix-build.log`、`fix-typecheck.log`、`fix-live.log`。
