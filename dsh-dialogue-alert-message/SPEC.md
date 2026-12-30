# SPEC — @dsh-external/dsh-dialogue-alert-message

> 依据根目录 `plugin-design-spec-template.md` 填充；本插件为**被动状态栏工具形态**（无主循环、无窗口/画布交互），
> 模板中不适用章节（主循环 §5、模型调用 §6、外部采集 §9、窗口吸附 §10.8、右键菜单 §10.9）标记为「不适用」。

| 项 | 值 |
|---|---|
| 插件名 | `dsh-dialogue-alert-message`（对话状态提醒 + DeepSeek 用量统计 + 运行中会话队列概览） |
| 形态 | hybrid（Host 事件监听 + Client 状态栏；无 timer 主循环，仅低频余额刷新计时器）；v0.3.0 起客户端状态栏同时承载只读「运行中会话队列概览」小弹窗（消费既有客户端快照，不新增 Host 能力）；v0.4.0 起弹窗打开时由「即将执行」区块持有**单一 1s 时钟**（全行共享倒计时；关闭即清除），数据只读自既有 Client Remote `remote.schedule.catalog()` |
| 依赖运行面 | Host：`webServer`/`sessions`/`llm`（`llm/stream` 钩子记录模型）；可选 `typertGateway`（`ctx.get()` 惰性读取，缺失只关闭 514 push，不影响其余能力）；Client：`slots`（`sidebar.footer.action`）、`connection`（514 push 订阅）；弹窗另用**全局标准 props** `useSessions`（ui-session）与 `useWorkspaces`（ui-workspace）读取既有会话/工作区快照；v0.4.0 的 upcoming 区块另经 `ctx.get('remote.schedule')`（**可选、不写 inject**）只读调用既有 `schedule/catalog`，并用 `ctx.get('remote')?.$on('schedule/changed')` 与 `ctx.on('connection/reset')` 刷新（均可降级）——不新增服务注入 |
| 默认模型 | 不调用 LLM（纯被动监听；模型仅作计价 key，来源为 `llm/stream` 钩子捕获） |
| 缓存目录 | `~/.dsh/dsh-dialogue-alert-message/`（stats.json） |
| 装配方式 | profile bundle（`cordis.patch.yml` 自装配） |

## 1. 概述

监听 DSH session 事件流：完成/失败轮次播放提示音（原有能力），并按 DeepSeek 官方价目
折算当日消耗、累计对话轮次、查询账户余额，统一经 `/api/usage` 供侧边栏状态栏展示。

v0.3.0 起，宽态状态栏（`对话: N，余额: Y.YY元`）同时是「运行中会话队列概览」的触发器：
点击打开只读小弹窗，按工作区分组列出**当前正在运行**的会话及其**当前排队任务数量**；
**v0.3.1 起：只有再次点击 message（触发器）才关闭**；点击弹窗与触发器之外的任意页面区域、按 Esc 均**不关闭**（弹窗常驻）；仅当状态栏切到窄轨、触发器消失时自动关闭。该扩展不读写队列、不控制会话，
数据全部复用 DSH 客户端既有的会话/工作区快照（详见 §2.2、§4.2）。

**v0.4.0（2026-12-30，用户已确认口径）**：弹窗高度改为 `min(75vh, 100dvh-32px, 锚点可用空间)` 的安全上限，标题栏固定，
「运行中会话」列表与最下方新增的「即将执行」区块各自内部滚动（panel 自身不滚）；窄屏宽度改为 `min(288, max(0, vw-16))`。
「即将执行」区块列出**全部类型**定时任务（一次性 + 周期任务的下一次 `scheduledAt`）中 `status === 'active'` 且
`dueAt > now`、`dueAt - now <= 600000`（10 分钟）的条目，跨会话合并、按 `dueAt` 升序 → `title` 升序 → `id` 升序，
行内为「名称（省略 + title 全名）+ 倒计时（右对齐 `tabular-nums`，向上取整 `mm:ss`）」；只读、无点击动作。
数据仅经可选 Client Remote `remote.schedule.catalog()`（`ctx.get` 惰性读取，不写必需 `inject`；不新增 `@Remote`/HTTP/push/持久化，
不调用 schedule 的 delete/update/create），只在弹窗打开时读取/订阅，关闭即释放单一 1s 时钟与两个订阅（详见 §2.3、§4.2.6）。

## 2. 数据模型

- 用量事件：`assistant/message.usage`（`TokenUsage`：inputTokens 未命中输入 / cacheReadTokens 命中 /
  outputTokens 输出；DeepSeek 无 cacheWrite，未命中即写入价）。
- 持久化 `stats.json`：`{version:1, day, dialogueCount, todayCost, recentKeys[≤1024], updatedAt, balance, balanceAt}`；
  损坏/缺字段 → `loadState`/`loadBalance` 回退默认并重建（不抛错）。
- 统一接口数据：`{dialogueCount, todayCost, balance|null, updatedAt}`（`sanitizeOverview` 杜绝非有限数上屏）。

### 2.1 运行中会话队列概览：基线（v0.2.4，变更前，须如实记录）

- 宽态（`wide=true`）状态栏是一段**不可点击**的文本 `<div>`：`对话: {N}，余额: {Y.YY}元`；
  鼠标悬浮只显示浏览器原生 **title 提示**（`对话运行状态：{text}`），**没有独立 toast 组件**（用户口语里的「hover toast」即指这一原生悬浮提示）。
- 宽态空间不足时降级为**紧凑图标**（12px `<div>`，`title` / `aria-label` 携带完整数据），同样不可点击。
- 窄轨（`wide=false`）是图标 `<button>`：点击调用 `toggleSidebar()` 展开侧边栏。
- 当时无任何弹窗、无会话/工作区快照订阅（客户端只注入 `slots` + `connection`，只消费插件自身的 status/usage/alarm）。

### 2.2 运行中会话队列概览：数据模型（v0.3.0）

**不新增任何 RPC、HTTP 路由、push topic 或持久化**；数据全部来自客户端已驻留的两个快照（订阅由 DSH 既有 hook 提供）：

| 来源（客户端标准 props） | 类型（DSH 现有契约） | 本扩展读取的字段 | 说明 |
|---|---|---|---|
| `useWorkspaces` | `WorkspaceSnapshot`（ui-workspace 全局标准 props） | `phase`（`pending`/`ready`）、`state`（`idle`/`loading`/`error`）、`items[].workspaceId` / `title` / `path` / `sessionIds` | 决定「工作区文件夹」范围、分组顺序与组名 |
| `useSessions` | `SessionListState`（ui-session 全局标准 props） | `phase`（`pending`/`ready`）、`byId[sessionId].running`、`displayTitle`、`title`、`projectionValues.inbox`、`projectionsBySession[sessionId].values.inbox` | 决定会话是否「正在运行」、会话名、排队数 |

- **排队任务数**：`inbox['next-turn'].length`，即 DSH Agent Inbox 投影中「排队待下一轮」的消息数；
  `inbox['next-step']` 是「本轮内下一个 step 边界注入的输入」，**不计入**排队任务数。
  `inbox` 投影来自宿主既有持久化折叠（`agent/inbox/spliced` 事件），宿主 `sessionProjections.onChanged`
  经既有 control stream 的 baseline/projection 帧推送到客户端 per-session 投影存储；**不新增订阅通道**。
- 取数优先级：`projectionsBySession[id].values.inbox` → 回退 `byId[id].projectionValues?.inbox` → 缺省 0。
- 会话名：`displayTitle`（trim 后）→ `title` → `sessionId`；工作区名：`title` → `path` 末段（兼容 `/` 与 `\`，忽略尾分隔符）→ `workspaceId`。
- **纳入范围**：只遍历 `workspaces.items[].sessionIds` 内的会话（即「工作区文件夹下」）；不属于任何工作区的会话不展示。
  只保留 `running === true`（严格布尔真）。`running` 非 `true`、缺 `byId` 行、坏 `sessionIds` 一律跳过。
- **顺序与去重**：工作区按 `items` 顺序；组内按 `sessionIds` 顺序；同一 `sessionId` 跨工作区重复归属只算第一次出现的工作区。
  空分组（该工作区无运行中会话）不渲染。
- 折叠为**零依赖纯函数**：`src/lib/queue-overview.ts` 的 `buildQueueOverview({ sessions, workspaces })`，
  输出 `{ state: 'loading'|'error'|'ready', groups: [{workspaceId, workspaceName, sessions:[{sessionId, name, queued}]}], runningCount, queuedCount }`；
  固定文案常量（标题/加载/错误/空态/排队标签）同文件导出，客户端不另抄一份。
- **状态判定**：缺 `sessions` 或 `workspaces` 数据源、或 `workspaces.state === 'error'` ⇒ `error`；
  否则任一 `phase === 'pending'` ⇒ `loading`；否则 `ready`（`state='loading'|'idle'` 的后台刷新仍展示已有数据）。
  非 `ready` 时不产出任何行（避免展示可能过期的列表）。
- 客户端**只读**：不调用任何会话/队列写接口，不提供行点击动作；不改变 sidebar 既有「进行中」标识与队列本身。

### 2.3 「即将执行」区块：数据模型（v0.4.0，2026-12-30）

**不新增任何 RPC、HTTP 路由、push topic、依赖或持久化**；只读既有 Client Remote `schedule/catalog`（ui-schedule 已在用）：

| 项 | 说明 |
|---|---|
| 读取路径 | `ctx.get('remote.schedule')`（**可选读取，不写进必需 `inject`**；`inject` 仍为 `['slots','connection']`）→ `.catalog()`（只读，无参数） |
| 返回契约 | Client Remote 包装结果：`{ ok: true, value: ScheduleCatalogEntry[] }` 或 `{ ok: false, error }`；条目字段 `id`、`kind`、`title`、`scheduledAt`（**下一次触发的绝对 UTC 时间**，周期任务为下一次 occurrence）、`status: 'active' \| 'inactive'`、`sessionId`、`lastDelivery?` |
| 范围 | **全部类型**（一次性 `at/after` + 周期 `every/daily/weekly/cron` 的下一次 `scheduledAt`）一视同仁，不按 `kind` 过滤；`catalog` 已跨全部会话，无需 `sessionId`、不随选中会话变化 |
| 纳入条件 | `status === 'active'` 且 `dueAt > now` 且 `dueAt - now <= 600000`（`dueAt = Date.parse(scheduledAt)`，不推断时区）；已到期/禁用/取消/删除不显示；`dueAt === now` 排除、`dueAt-now === 600000` 纳入 |
| 排序 | `dueAt` 升序 → `title` 升序 → `id` 升序（UTF-16 码点比较，确定性、与 locale 无关） |
| 去重/防御 | 重复 `id` 只保留首个字段合法条目；`entries` 非数组 / `now` 非有限数 → `[]`；条目非对象、缺 `id`、`id` 空/非字符串、`scheduledAt` 非字符串或 `Date.parse` 非有限 → 跳过；`title` 非字符串或 trim 后为空 → 回退 `id`；`title`/`id` 均 trim；绝不抛错、不出现 `NaN`、不修改输入 |
| 倒计时 | `formatCountdown(remainingMs)`：**向上取整**到秒，`mm:ss`（剩 0.4s 显示 `00:01`，到 `dueAt` 才移除）；非正/非法（`NaN`/`Infinity`/非数字）→ `00:00` |
| 文案常量 | 标题「即将执行」/ 加载「正在读取定时任务…」/ 失败「定时任务暂不可用」/ 空态「暂无 10 分钟内即将执行的任务」（`UPCOMING_*` 常量导出；无 schedule 来源按空态处理） |
| 解析 | `parseScheduleCatalog(result)`：仅 `{ ok:true, value: 数组 }` → `{ ok:true, entries }`；其余（`ok:false`、`value` 非数组、非对象、`undefined`/`null`）→ `{ ok:false }`（调用方据此落区块内错误态） |
| 变更通知 | `ctx.get('remote')?.$on('schedule/changed', reload)`（宿主在每次投递/创建/更新/删除后发出）与 `ctx.on('connection/reset', reload)`（重连后重读）；两个订阅均 try/catch，缺失/抛错静默降级；不写任何 schedule（不调用 delete/update/create）、不触发任务执行 |
| 到期处理 | 每 tick 用本地 `now` 重新 `buildUpcomingSchedules` 过滤；`dueAt <= now` 的行自然消失；**客户端不调用宿主取消/删除**，不执行任务 |

折叠/解析/倒计时整体下沉到零依赖叶子 `src/lib/upcoming-schedules.ts`（`buildUpcomingSchedules`、`formatCountdown`、
`parseScheduleCatalog`、`UPCOMING_*` 常量），客户端不另抄一份；单测 `test/upcoming-schedules.test.mjs`（11 例）。

## 3. RPC 协议

| 方法 | 路径 | 返回 |
|---|---|---|
| GET | `/@dsh-external/dsh-dialogue-alert-message/api/usage` | `{ok, data:{dialogueCount, todayCost, balance, updatedAt}}`（getUsageOverview 一次性返回） |
| GET | `/@dsh-external/dsh-dialogue-alert-message/api/status` | `{ok, counts, lastEvent}`（兼容，未变更） |

v0.3.0 扩展**不新增** RPC / HTTP / push topic：会话与工作区数据只读自客户端既有快照（§2.2）；
客户端注入仍为 `['slots', 'connection']`，没有新的服务依赖或远程调用。

v0.4.0 同样**不新增** RPC / HTTP / push topic / 依赖：upcoming 区块只经 Client Remote 既有 `schedule/catalog`
（`ctx.get('remote.schedule')` 可选读取，不写 `inject`）与既有 `schedule/changed`、`connection/reset` 事件；
不新增 `@Remote`，不调用 `delete/update/create/history`，不写任何存储。

## 4. Client UI

### 4.1 状态栏与用量（既有行为；v0.3.0 仅把宽态行改为弹窗触发器）

- 挂载：`sidebar.footer.action`（order 10）；**窄轨（`wide=false`）**图标按钮保留原语义（点击展开侧边栏）。
  v0.3.0 起**宽态行**（全文或紧凑图标）为 `<button>`，点击切换「运行中会话队列概览」弹窗（§4.2）。
- 宽态文本精确格式：`对话: {N}，余额: {Y.YY}元`（v0.2.2 起去掉「当日: {X.XX}元」）；
  文案由纯函数 `statusTextOf`（`src/lib/usage-stats.ts`）唯一给出，单测钉住三态与负面断言；
  `font-variant-numeric: tabular-nums`；缺失态 `--` 占位；禁止 `undefined/NaN/null/原始错误`。
- 数据通道（v0.2.4）：宿主按 514 push 以 `publishGlobal` 推送 `dsh-dialogue-alert-message/{status,usage,alarm}`
  三个 host-global topic（无用户维度、无身份 token）；客户端用 `ctx.connection.subscribe` 订阅，并保留
  **45s 低频 HTTP 兜底**；首拉失败按 0/1/3/10s 退避重试。push 不可用（网关未装配/hub 未挂载）时
  行为与旧版一致：HTTP 兜底 + `--` 占位，不影响页面。v0.3.0 扩展的唯一新增 UI 是只读弹窗（§4.2），
  触发器就是宽态状态栏本身；不新增其它按钮/菜单/窗口。
- **空间自适应（v0.2.3）**：`sidebar.footer.action` 是共享行（DSH 内置 Cordis 行根节点
  `flex:0 0 auto; width:100%` 会占满整行）。实测可用宽度 `availableForText(rowWidth, usedBySiblings)`
  —— **始终先扣掉自身 12px 占位**，以消除「自己已展开 → 挤小同行 → 看起来还有空间」的自我循环 ——
  小于文案所需宽度时渲染 12px 紧凑图标（完整数据在 `title`/`aria-label`），空间恢复自动回到全文；
  `ResizeObserver` 观察该行与同行各占位者（`display: contents` 包装层需展平后再算占用）。
  v0.3.0 下紧凑图标同样是弹窗触发器（§4.2），窄轨图标仍只负责展开侧边栏。

### 4.2 「运行中会话队列概览」小弹窗（v0.3.0，2026-12-23；交互按 v0.3.1 用户指令调整）

**定位**：侧栏底部状态栏文字（`对话: N，余额: Y.YY元`）的只读监控弹窗：一览**所有工作区文件夹下正在运行的会话**
及各自**当前排队任务数量**。不写任何状态。数据与口径见 §2.2。

#### 4.2.1 触发器

- 触发器 = **宽态**状态栏（含全文 `button` 与空间不足时的紧凑图标 `button`）；窄轨（`wide=false`）保持「展开侧边栏」不变。
- 语义：真实 `<button type="button">`，原生支持 Enter/Space；`aria-haspopup="dialog"`、`aria-expanded={open}`；
  打开时 `aria-controls="dsh-queue-overview"`（弹窗 id）；紧凑图标保留 `aria-label="对话运行状态：{text}"`。
- 点击（或键盘激活）切换打开/关闭；请求在途/数据变化不改变「点击=切换」语义（不做防抖，不吞点击）。
  **这是唯一的开关入口（v0.3.1 用户指令）**：点击弹窗与触发器之外的任何位置、按 Esc 都**不关闭**（弹窗常驻）。
- **hover 提示策略（与旧行为共存、不冲突）**：
  - 关闭态：保留既有原生 `title` 悬浮提示（浏览器原生 tooltip，即旧「hover toast」），只在原文后追加点击引导：
    宽态 `对话运行状态：{text}（点击查看运行中会话队列）`；紧凑图标 `对话运行状态：{text}（同行插件占满底部行，已收起为图标；点击查看运行中会话队列）`。
  - 打开态：**移除触发器 `title`**（置 `undefined`），避免原生 tooltip 与弹窗同时出现/盖住弹窗；关闭后恢复。
  - 不新增自定义 hover toast / 悬浮提示组件；弹窗内行不使用 hover 提示（只读、无浮层）。
- 触发器点击不触发任何其它动作（不切会话、不改侧栏）；窄轨展开侧栏的既有行为不受影响。

#### 4.2.2 交互状态机（关闭 / 打开）与关闭条件

| 当前状态 | 事件 | 下一状态 | 说明 |
|---|---|---|---|
| 关闭 | 点击/键盘激活触发器 | 打开 | 弹窗挂载（portal 到 `document.body`）；`aria-expanded=true`；触发器 `title` 置空；弹窗首次定位 |
| 打开 | 再次点击/激活触发器 | 关闭 | 弹窗卸载；`aria-expanded=false`；`title` 恢复；**唯一用户关闭入口**（v0.3.1） |
| 打开 | 点击弹窗与触发器**之外**的任意页面区域（其它按钮/面板/输入区/空白） | 打开 | **不关闭**（v0.3.1 用户指令：弹窗常驻）；不注册任何 document 级点击关闭监听 |
| 打开 | 按 `Escape` | 打开 | **不关闭**；不注册 document 级 keydown 关闭监听，也不拦截页面其它 Esc 处理 |
| 打开 | 状态栏切到窄轨（`wide` false） | 关闭 | 弹窗卸载；之后回到宽态不自动重开（需用户再次点击） |
| 打开 | 任何页面 resize / scroll | 打开 | 仅重算位置/尺寸（不关闭、不重建数据）；滚动监听为捕获阶段 |
| 打开 | 点击弹窗内部（含行、组标题、空白） | 打开 | 弹窗与触发器是 React **兄弟节点**（非父子），portal 事件不会冒泡成触发器切换 |
| 打开 | 快照变化（运行中会话、排队数、标题、工作区顺序） | 打开 | 弹窗就地重渲染（行出现/消失/计数变化；分组空则隐藏；全空切空态；数据源错误切错误态） |
| 打开 | 插件卸载 / 槽位销毁 | 关闭 | portal、监听与 hooks 订阅全部释放 |

- 弹窗为**非模态**：无遮罩、无 `aria-modal`、不锁滚动、不做焦点陷阱；打开不抢焦点（焦点留在触发器）。
- 关闭动画不做要求（立即卸载）；重复快速点击按每次点击顺序切换，不出现「双开/双关」。
- 唯一开关：`setOverviewOpen` 只在两处触发器 `onClick` 里 toggle；另在 `wide` 变窄轨时置 false（触发器消失的结构性关闭）；不存在外部点击/Esc/自动超时等其它关闭路径。
- **常驻**：不因点击其它 UI、切换/打开其它会话或面板、焦点移动、按 Esc 而关闭；仅触发器点击与切窄轨会关闭；弹窗可跨交互长期停留。
- 键盘：触发器本身 Enter/Space 切换；Esc 不关闭弹窗，也不抢焦点/不阻止页面其它 Esc 处理；无其它快捷键、无焦点陷阱。
- 弹窗内**没有任何可点击动作**（无按钮/链接/行点击），点击行不跳转、不打开会话、不改队列。

#### 4.2.3 弹窗内容与视觉

- 头部：左「运行中会话」；并提供 `aria-live="polite"` 的视觉隐藏摘要：`运行中会话：{运行中数} 个会话，{排队总数} 个排队任务`。
- 主体：
  - `loading`：单行「正在读取会话状态…」；
  - `error`：单行「会话状态暂不可用」（不显示可能过期的行）；
  - 空态：单行「暂无运行中的会话」；
  - 就绪：按工作区分组。组头 = 工作区名（`title` → 路径末段 → `workspaceId`；单行省略）；组内每行 = 会话名（`displayTitle` → `title` → `sessionId`；单行 `nowrap` + `ellipsis`）+ 右侧徽标（v0.3.2 用户指令）：`queued > 0` 显示 `排队 {queued}`；`queued === 0` 显示 `运行中`（**不再显示「排队 0」**）。`queued = inbox['next-turn'].length`，数字 `tabular-nums`，非法/负值按 0（即显示「运行中」）。
  - 行 DOM：`data-dsh-queue-row="<sessionId>"`、`data-dsh-queue-count="<queued>"`；`aria-label` 与徽标同分支：`queued > 0` → `<会话名>，排队 <queued> 个任务`，`queued === 0` → `<会话名>，运行中`；
    组：`data-dsh-queue-group="<workspaceId>"`；状态节点：`data-dsh-queue-state="loading|error|empty"`；
    面板：`data-dsh-queue-overview="panel"`、`role="dialog"`、`aria-label="运行中会话队列概览"`、`id="dsh-queue-overview"`；
    运行中列表滚动区：`data-dsh-queue-scroll="1"`。
  - **upcoming 区块（v0.4.0，位于「运行中会话」列表之后、弹窗最下方）**：标题「即将执行」+ 状态/列表。
    - 标题与「运行中会话」顶层标题**同款**（共用 `SECTION_HEADING_STYLE`：12px/600、`--dsw-alias-label-secondary`、`padding: 0 8px 4px`、`flex: 0 0 auto`）；原有「运行中会话」文案不变；
      标题节点 `data-dsh-upcoming-title`；区块 `data-dsh-upcoming="section"`。
    - 状态节点：`data-dsh-upcoming-state="loading|error|empty"`、`role="status"`、**固定高 28px**（与一行任务同高；空/加载/错误不改变占位高度）；文案「正在读取定时任务…」/「定时任务暂不可用」/「暂无 10 分钟内即将执行的任务」。
    - 行：`data-dsh-upcoming-row="<id>"`、`data-dsh-upcoming-due="<scheduledAt 的规范 ISO 时间>"`；**只含左右两列**：左名称（`data` 无、`title` = 全名，单行 `nowrap` + `overflow:hidden` + `ellipsis`、`flex:1 1 auto; min-width:0`）+ 右倒计时（`data-dsh-upcoming-countdown`，`flex:0 0 auto`、`text-align:right`、`font-variant-numeric: tabular-nums`、`nowrap`）；行高 28、左右 padding 8、圆角 8、gap 8、12px/18px；行样式与运行中行共用 `ROW_CONTAINER_STYLE`/`ROW_NAME_STYLE` 及既有 `--dsw-alias-*` token；行不可点击、无按钮/链接、无 hover 浮层（仅名称 `title`）。
    - 列表容器 `data-dsh-upcoming-list="1"`；有任务时按行增长至 **`max-height: min(160px, 35vh, max(50px, calc(100dvh - 186px)))`** 后内部 `overflow-y: auto` 滚动；空/加载/错误态占位 28px。区块自身固定不收缩（`flex: 0 0 auto`，见 §4.2.4 说明）。
      `50px` = 标题 22 + 一行/空态 28；`186px` 为视口预算（见下文「最小支持视口高度」与 §4.2.4）。
- 尺寸与定位（v0.4.0；含修复轮 F1–F3）：`position: fixed`（portal 到 `body`，不被侧栏裁剪）；宽 `min(288px, max(0, vw - 16px))`（窄屏夹紧，不再用 `Math.max(160, vw-16)` 的 160 下限——<176px 视口会溢出）；
  高（安全上限）`max-height = min(75vh, 100dvh - 32px, 锚点可用空间)`（去掉 320 上限与 96 下限；内容少时按内容更矮）；内边距 10px；圆角 12px；`1px` 边线；`z-index: 300`。
  默认在触发器**上方** 8px、与触发器左对齐；**上方可用空间 `< 240px` 且下方更宽裕时改在下方 8px**；左右夹在视口 8px 内。
  - **翻向阈值 `QUEUE_OVERVIEW_MIN_ABOVE = 240`**：必须 ≥ 弹窗最小内容高（标题 22 + upcoming 上限 160 + 区块上边距 6 + 运行中一行 28 + 上下 padding 20 + 边框 2 ≈ 238）。
    旧值 160 会让锚点上方空间 160–239px 时仍向上展开而装不下（1400×900 触发器 top=180/200 实测裁 35px/15px，修复后改为向下展开、无裁切）。
  - **最小支持视口高度：底部触发器（贴底 40px）下 `≥190px`；`< 190px` 不保证**。保证来源：`max(50px, 100dvh - 186px)` 与 `MIN_ABOVE = 240`；
    此时 `panel 高 = 视口高 - 88`，内容 `标题 22 + 区块(≤ 视口高-186) + 6 + padding 20 + 边框 2 ≤ 视口高 - 88`，无裁切且 `运行中 clientHeight > 0`
    （视口 190 → 约 2px；200 → 约 12px；240 → 约 48px；300 → 约 57px；视口 ≥400 时区块上限回到 140/160 与旧一致）。
  - 布局结构：panel `display:flex; flex-direction:column; overflow:hidden`（**panel 自身不滚动**）；标题栏 `flex:0 0 auto`；
    运行中列表滚动区 `flex:1 1 auto; min-height:0; overflow-y:auto`；upcoming 区块 `flex:0 0 auto; min-height:0; overflow:hidden; max-height:min(160px,35vh, max(50px, calc(100dvh - 186px)))`，
    其列表 `flex:1 1 auto; min-height:0; overflow-y:auto`。两层滚动互不嵌套（无全页滚动、无 panel 双滚动条）。
  - 已实测（1400×900，400 运行中 + 20 upcoming）：panel 高 675（=75vh）；运行中滚动区 465/12160；upcoming 区块 160、列表 138/560；
    文档无滚动（scrollHeight 900 = innerHeight）。视口 360×480 → panel 288×360；320×400 → 288×300；160×400 → 144×300（触发器宽 100 时）。
  - 修复轮极小视口实测（400 运行中 + 8 upcoming，底部触发器）：320×240 → panel 153 / 区块 54 / 列表 32 / 运行中 49；320×200 → 113 / 50 / 28 / 13；
    320×190 → 103 / 50 / 28 / 3；360×200、360×190 同 320 对应；160×200 → 112 / 50 / 28 / 12；全部 `panel.scrollHeight = clientHeight`（无裁切）、无全页滚动、标题栏可见。
  - 修复轮锚点上移实测（1400×900，400 运行中 + 8 upcoming）：触发器 top=180 → 向下展开 panel 673（y=219..892，运行中 463、区块 160、列表 138）；
    top=200 → 向下 panel 653（y=239..892，运行中 443）；top=260 → 仍向上 panel 245（y=8..253，运行中 35）；均 `panel.scrollHeight = clientHeight`、不越视口。
- 视觉语言：Shadcn / Tailwind 风格（极简、原子化、中性面、细边、柔和阴影、胶囊徽标）；全部用 DSH 主题 token（不回退写死亮/暗色）：
  `--dsw-alias-bg-overlay`（面板底）、`--dsw-alias-border-l1`（边线/徽标边）、`--dsw-alias-bg-layer-2`（徽标底）、
  `--dsw-alias-label-primary`（主文字）、`--dsw-alias-label-secondary`（次文字/组头/空态）、`--dsw-alias-brand-primary`（`queued > 0` 徽标文字）。
  字体沿用状态栏的 `TEXT_FONT_FAMILY`；字号 11–12px；行高 28px；徽标 `border-radius: 999px`；组间距 6px。
- 不折行：会话名/组名/状态文案/徽标一律 `white-space: nowrap`；会话名/组头 `text-overflow: ellipsis; overflow: hidden`。

#### 4.2.4 性能与资源约束

- **关闭态零成本**：弹窗组件（`QueueOverviewLive` 及其内的 `UpcomingSchedules`）只在打开时挂载；触发器自身**不调用** `useSessions`/`useWorkspaces`/`schedule/catalog`（只把参数往上传），
  因此关闭时不订阅快照、不渲染弹窗 DOM、不挂任何弹窗监听（无 document 级关闭监听、无 resize/scroll 定位监听）、不发任何请求/定时器/订阅。
  v0.4.0 实测（E2E H1/H8）：关闭态 `schedule.catalog` 读取 0 次、`schedule/changed` 与 `connection/reset` 订阅 0 个、1s 定时器 0 个；关闭 1.5s 后不新增读取。
- **打开态事件驱动 + 单一 1s 时钟（v0.4.0 起，替代「无 setInterval」旧约束）**：
  - 运行中列表：只用两个既有 hook 读快照；无轮询、无 fetch；仅当快照引用变化时重渲染（1s 时钟只属于 upcoming 子组件，不会重跑 Live hooks；E2E H7 断言 hook/fetch/catalog 计数不变）。
  - upcoming：**唯一** `setInterval(() => setNow(Date.now()), 1000)` 在 `UpcomingSchedules` 内、全行共享同一 `now` 派生倒计时（不按行建 timer、无逐行 `setTimeout`）；
    每 tick 用最新 `now` 重算 `buildUpcomingSchedules`，`dueAt <= now` 的行自然消失；卸载 cleanup `clearInterval`。
    刷新（`schedule/changed` / `connection/reset`）只重新 `read()` catalog，**保留旧 entries、不闪 loading**；首次挂载未就绪显示 loading；`absent` → 空态；`error`/`ok:false`/value 非数组 → 区块内错误态；
    每轮读取带请求序号 + 卸载标记，过期/卸载后的响应丢弃（防竞态）。
  - **实测修正（与计划字面差异）**：计划字面 `upcoming flex: 0 1 auto` + 运行中 `flex: 1 1 auto` 时，400 行运行中数据下 upcoming 会按 flex-shrink 比例被压到 28px（列表仅 7px，行不可用）；
    实现改为 upcoming `flex: 0 0 auto`（固定不收缩），由运行中区吸收压缩，实测 upcoming 保持 160、列表 138/560 可滚，运行中区 465/12160 可滚（E2E H16/H20/H25–H27 断言 section ≈ min(160, 35vh, max(50px, 100dvh-186px)) 且 list clientHeight ≥ 100）。
  - **修复轮（F1–F3，2026-12-30）**：极小视口下旧 `max-height: min(160px, 35vh)` 仍会让底部触发器在视口高 190px 时裁切 4.5px、200px 时运行中区被压到 0px；加第三项 `max(50px, calc(100dvh - 186px))` 后 190px 起无裁切且运行中区 >0（实测见 §4.2.3）。锚点翻向阈值由 160 提到 240，消除「上方空间 160–239px 向上展开却装不下」的裁切。E2E 新增极小视口 6 例（320×240/200/190、360×200/190、160×200）与锚点上移 3 例（top=180/200/260）；确定性 E2E 28 → 37 例。
- **折叠开销**：纯函数 `buildQueueOverview` 单次 O(Σ `workspace.sessionIds`)（`Set` 去重，不扫全量会话表与未归属会话）；
  组件侧 `useMemo` 以 `[sessions, workspaces]` 引用为依赖；仅渲染运行中会话行；行级无状态。
  upcoming 过滤/排序为 O(n log n)（n = catalog 条目数，预期很小）；倒计时 `formatCountdown` 纯函数；`useMemo` 以 `[entries, now]` 为依赖。
- **规模**：400 个运行中会话 / 40 个工作区时，打开至 400 行 + 20 upcoming 行渲染完成实测 66ms（阈值 `< 1500ms`）；
  弹窗高度上限 `min(75vh, 100dvh-32, 锚点空间)`（内部滚动），不撑破视口；2000 个会话成员的纯折叠实测约 11ms（阈值 `< 100ms`，单测 Q7）；
  打开后空闲 700ms 内 hook 调用数/fetch 数/catalog 读取数/1s 时钟创建数不增长（E2E H7）。
- **生命周期**：弹窗内 effect 保留 resize/scroll 定位监听并在 cleanup 移除；upcoming effect 清理唯一 1s 时钟与两个订阅（`remote.$on` 的 disposer、`ctx.on` 的 disposer）；
  不注册外部点击/Esc 关闭监听（常驻）；hooks 随组件卸载释放；插件卸载时 portal、监听与 timer 全部清理，无内存/监听器泄漏。
- 定位重算只在打开期间、resize/scroll 时发生（不是每帧）；窗口滚动监听用捕获阶段，清理时同参数移除。
- **已知限制（可接受降级 / 明确边界）**：
  - `schedule/changed` 依赖宿主通知；若事件未送达（断线/权限/尚未挂载），新增任务会延迟到下次重开或 `connection/reset` 后才出现，期间本地时钟仍会按时移除已到期行。
  - **最小支持视口高度 190px（底部触发器）**：`< 190px` 不保证。实测口径（320 宽、400 运行中 + 8 upcoming、行 `bottom:40/高 32`、触发器高 30；探针 `_dev_probe_below190.mjs` → `below-190-probe.json`）：
    **180px 时无可见裁切，但运行中列表 `clientHeight = 0`、底部 padding 被占约 7–8px（内容盒溢出约 7–8px；本次探针 7px，verifier 探针 8px，随触发器几何 ±1px）**；
    **可见裁切约从 `≤177px` 开始**（320×176 起约 1px；320×170 裁约 6–7px；320×160 裁约 16–17px；本次探针 7/17，verifier 探针 6/16）。
    高度 ≥190px 时由 `min(160px, 35vh, max(50px, calc(100dvh - 186px)))` 与 `MIN_ABOVE=240` 保证无裁切（`panel.scrollHeight = clientHeight`）且运行中区 >0（190 → 约 2–3px）。
  - **极小锚点空间**：翻向规则是「上方空间 < 240px 且下方更宽裕 → 向下」。若触发器位于中部且**上下两侧空间都不足最小内容高（约 238px）**，仍可能被 panel 的 `overflow:hidden` 裁切（例如上下各 100px 的小视口/极端布局）；状态栏在底部、视口 ≥190px 时不会触发。
  - `flex: 0 0 auto`（upcoming 固定不收缩）是修复轮 F1/F3 的取舍：优先保证区块至少保留标题+一行（50px）且不被按比例压扁；运行中区在极小视口下先让位（190px 时仅约 2px，仍 >0）。

#### 4.2.5 「即将执行」区块的状态与刷新契约（v0.4.0）

| 情形 | 区块表现 |
|---|---|
| 首次挂载、读取未返回 | `data-dsh-upcoming-state="loading"`，文案「正在读取定时任务…」，高 28px，无行；**仅首次**（`loading` 只作初始态，刷新不回退 loading） |
| 读取成功、窗口内无条目（或全部被过滤） | `state="empty"`，文案「暂无 10 分钟内即将执行的任务」，高 28px |
| 读取成功、有窗口内条目 | 隐藏状态节点，渲染 `data-dsh-upcoming-list` 行（按 §2.3 排序）；按行增长至 `min(160px, 35vh, max(50px, calc(100dvh - 186px)))` 后内部滚动 |
| `scheduleSource.read()` 返回 `absent`（`remote.schedule` 未装配/无 `catalog`/`ctx.get` 抛错） | 按空态处理（`state="empty"`）；不报错、不影响运行中区块 |
| `ok:false`、`value` 非数组、`catalog()` 抛错、解析失败 | `state="error"` 且 `data-dsh-upcoming-state="error"`，文案「定时任务暂不可用」；**仅区块内降级**，运行中区块与弹窗其余部分仍正常可用；恢复后（下次刷新成功）回正常态 |
| 刷新中（`schedule/changed` / `connection/reset` 触发重新读取） | **保留旧快照**（旧行继续显示），不闪空/不闪 loading；成功后替换；失败则转区块内错误态 |
| 当前 `now` 到达某行 `dueAt` | 该行从列表消失（不调用宿主取消/删除、不执行任务）；最后一行消失后切空态；长倒计时行继续 |
| 关闭弹窗 | `UpcomingSchedules` 卸载：清除唯一 1s 时钟、释放 `remote.$on('schedule/changed')` 与 `ctx.on('connection/reset')` 两个订阅；在途读取响应因卸载标记被丢弃；不读不订阅不建 timer |
| 无 `source`（非 DSH 测试壳/守卫路径） | 直接空态；不抛错 |

- 行两列布局、倒计时格式（向上取整 `mm:ss`，非正/非法 `00:00`）与文案常量均由叶子 + 共享样式常量给出；组件内不重抄。
- 行 key 用 `id`；`data-dsh-upcoming-due` 输出 `scheduledAt` 解析后的规范 ISO 时间（`new Date(dueAt).toISOString()`），稳定可比较；倒计时基于同一 `now`。

#### 4.2.6 明确不做（非目标）

- 不提供队列编辑/删除/排序/插队、不 steer/stop/cancel 会话、不打开/聚焦/切换会话；行不可点击。
- 不新增 RPC/HTTP/push/存储/配置项/`@Remote`；不新增依赖（仅用既有 `react`/`react-dom` portal）；不新增 1s 之外/逐行定时器或轮询。
- upcoming **只读**：不调用 schedule 的 `delete`/`update`/`create`/`history`，不创建/编辑/取消任何定时任务，不触发任务执行，不写会话/存储。
- 不改状态栏原有文案/计数/余额/报警逻辑；不增自定义 hover toast；弹窗不做搜索、筛选、分页、虚拟列表（行数由运行中会话数自然限制，外层滚动；upcoming 预期条目少，不做虚拟列表/缓存）。
- 第三方/其它插件的数据与行为不动；宿主半 `src/index.ts` 不改（不新增任何 schedule 相关路由/推送/服务）。

## 5. 容错

- 余额查询全程异步非阻塞；超时（`balanceTimeoutMs`）/网络失败/401/限流 → 保留上次成功缓存值 +
  `ctx.logger.warn`；并发在途互斥 + 最小间隔节流。
- `apply` 内 try-catch，异常不冒泡；事件回调整体 try-catch；持久化失败仅日志。
- 生命周期：计时器/事件监听全部经 `ctx.effect` / `ctx.on`（global）注册，卸载自动清理；释放前落盘。
- 队列概览弹窗（v0.3.1）：
  - 数据源不可用（测试壳缺 `useSessions`/`useWorkspaces`，或 `workspaces.state === 'error'`）→ 弹窗显示
    `会话状态暂不可用`（不崩、不空白、不显示可能过期的行）；任一 `phase === 'pending'` → `正在读取会话状态…`；
    `ready` 且无运行中会话 → `暂无运行中的会话`。
  - 坏数据保守处理：缺 `byId` 行、坏 `inbox`（非对象/非数组）、非字符串 id、`sessionIds` 非数组、`running`
    非严格 `true` 一律跳过或按 0；名称回退到 id/workspaceId；绝不出现 `NaN`/`undefined`/抛错（纯函数单测 Q2/Q3/Q6）。
  - 弹窗内部渲染/定位异常不影响状态栏与宿主其余能力：`apply` 的既有 try-catch + 弹窗打开态独立组件；
    弹窗为纯只读视图，不发起请求、不写任何状态（测试 W6 / E2E H6/H7）。
  - 快速重复点击、点击外部、按 Esc、弹窗内点击、resize/scroll、宽→窄轨切换均幂等；外部点击/Esc 不关闭（常驻），只有触发器点击关闭；
    关闭即卸载 portal 并释放 hook 订阅与全部 document/window 监听（E2E H8–H11/H17）。
  - 触发器不存在/引用为空时定位安全返回（不抛错、不阻塞打开/关闭）；不写入任何持久化。
  - upcoming（v0.4.0）：`remote.schedule` 缺失/无 `catalog` → 按空态（不报错）；`ctx.get`/`catalog()` 抛错、`ok:false`、`value` 非数组 → 区块内「定时任务暂不可用」，仅区块降级，运行中区块与弹窗仍可用（E2E H21）；
    `remote.$on`/`ctx.on` 订阅缺失或抛错被 try/catch 吞掉，退化为「打开时读一次 + `connection/reset` 若可用」；卸载/关闭后两个订阅与 1s 时钟均释放（E2E H8）；
    坏数据（非数组条目、缺/空 id、非法 `scheduledAt`、`title` 缺失、重复 id、`now` 非有限）由叶子保守跳过（单测 U1–U8），绝不抛错/NaN；
    快速连续通知时按请求序号丢弃过期响应，旧快照保留到新结果落地（防竞态、不闪 loading）。

## 6. 验收标准

- [ ] `node --test test/` 全绿（当前 **112 例**，逐文件：`usage-stats` 22、`interruption` 27、`client-shape` 12、`host-integration` 3、`alarm-replay` 2、`footer-fit` 7、`host-loader-topology` 1、`queue-overview` 8、`queue-overview-wiring` 9、`upcoming-schedules` 11、`upcoming-wiring` 10；覆盖用量统计/状态栏文案/底部空间判定/中断分类/报警回放/宿主链路/产物形状/loader 隔离拓扑，以及本扩展的折叠口径、upcoming 过滤/排序/倒计时/解析/接线）
- [ ] `npm run typecheck` **exit 0（覆盖 host + client）**（修复轮 F5：`node_modules/typescript/bin/tsc -p tsconfig.json --noEmit && … -p tsconfig.client.json --noEmit`；本地 tsc 为 checkout 的 6.0.3，`build.ps1` 负责建 `typescript`/`@types/react`/`@types/react-dom` 链接；`tsconfig.client.json` 覆盖 `src/client`（含被 import 的 `src/lib`））
- [ ] `node integration-check.mjs` 全 PASS（宿主 5 场景不变）
- [ ] 确定性组件 E2E：`node scripts/e2e-queue-overview.mjs` **37/37**（真实 Chromium + React 18 UMD + 构建产物 `lib/client.js`；覆盖打开、再次点击关闭、点击外部/Esc **不关闭**（常驻）、弹窗内点击不关闭、只有触发器能关、空态、加载态、错误态、队列数量 0→3→1 动态变化、400 行/40 工作区性能与 75vh 布局、关闭态零订阅/零请求/零 timer、紧凑图标触发器、触发器 title 抑制、单行省略、portal 与定位；upcoming 过滤/排序/跨会话、两列行、标题同款、刷新保留快照、失败仅区块降级、倒计时递减/到期移除、单一 1s 时钟、首次 loading、无来源空态、关闭释放、360×480 / 320×400 / 160×400 视口；修复轮新增极小视口 320×240/200/190、360×200/190、160×200 与锚点上移 top=180/200/260）
- [ ] 真机冒烟：`node scripts/e2e-queue-overview.mjs --live` **9/9**（dev 3090 只读：触发器存在、点击打开、再点关闭、点外/Esc **不关闭**（常驻）、再次点击触发器关闭、弹窗内点击不关闭、portal/定位/宽 288/在视口内、行徽标自洽（**排队 0 → 运行中；>0 → 排队 N**）、upcoming 区块只读存在且位于弹窗最下方、行两列且倒计时为 `mm:ss`、弹窗内无按钮/链接、无本插件 JS 错误、打开 < 1500ms）
- [ ] 本次真机读数（v0.4.0 修复轮，2026-12-30 02:3x，确定性 37/37 + live 9/9 = 46/46）：真实 3090 打开时弹窗 **288×264**（内容高 < 75vh 上限）、位于触发器上方 8px、未超出视口，打开 105ms；运行中 3 行/1 分组；upcoming 真实读到 3 条（`15分钟U回函门禁巡检` 01:13、`CPU 过高检查` 02:47、`02:30 日 K 与白皮书复查` 08:42，两列）；弹窗内无按钮/链接；无 JS 错误；3090 PID 12088 未变（未重启）
- [ ] 本次确定性布局读数（v0.4.0 修复轮，1400×900，400 运行中 + 20 upcoming）：panel 高 675（=min(75vh,100dvh-32,锚点空间)）、panel overflow hidden 且 scrollHeight=clientHeight=673、运行中滚动区 465/12160、upcoming 区块 160（maxHeight 160px）列表 138/560、标题栏在 panel 内可见、文档 scrollHeight=900=innerHeight、打开 70ms；360×480 → 288×360；320×400 → 288×300；160×400 → 144×300（宽 ≤ vw-16，文档无横向溢出）
- [ ] 修复轮极小视口/锚点读数（确定性）：320×240 → panel 153 / 区块 54 / 列表 32 / 运行中 49；320×200 → 113 / 50 / 28 / 13；320×190 → 103 / 50 / 28 / 3；360×200、360×190 同 320 对应；160×200 → 112 / 50 / 28 / 12；均 `panel.scrollHeight = clientHeight`（不裁切）、标题栏可见、无全页滚动/横向溢出；触发器 top=180 → 向下 panel 673（y=219..892，运行中 463）；top=200 → 向下 panel 653（y=239..892，运行中 443）；top=260 → 向上 panel 245（y=8..253，运行中 35）；均不裁切。最小支持视口高度 = 190px（底部触发器）
- [ ] 打开态触发器 `title` 为空、关闭后恢复；`aria-expanded`/`aria-haspopup="dialog"`/`aria-controls` 正确；关闭态无弹窗 DOM、无 `useSessions`/`useWorkspaces` 调用、无新增请求、无 catalog 读取、无订阅、无 1s 时钟（E2E H1/H3/H6/H7/H8/H21/H22/H24）
- [ ] 性能：2000 个会话成员的纯折叠实测约 11ms（阈值 < 100ms，单测 Q7）；400 行 + 20 upcoming 打开实测 66ms（阈值 < 1500ms，E2E H16）；空闲 700ms 无轮询增长（H7）；倒计时 tick 不重读 catalog、不发请求、仍只有 1 个 1s 定时器（H22）
- [ ] 既有验收保持：`dev_reload_package` 后 fiber active，`/api/usage` 返回 `{ok:true,data:{...}}`（本次为纯客户端扩展，宿主代码与 `/api/usage`、`/api/status` 未改）
- [ ] `/api/status` 行为不变
- [ ] 浏览器硬刷新（Ctrl+F5）后状态栏显示精确文案、数字 tabular-nums、余额失败时 `--`
- [ ] 跨日/重启：当日消耗清零、累计次数与缓存余额恢复（人工确认项）

## 7. 变更记录

| 日期 | 版本 | 变更 |
|---|---|---|
| 2026-12-30 | v0.4.0 | **弹窗 75vh 安全高度 + 「即将执行」只读区块（用户 2026-12-30 已确认口径）**：① 布局：`maxHeight = min(75vh, 100dvh-32px, 锚点可用空间)`（去掉 320 上限/96 下限），panel `flex column + overflow hidden`（自身不滚），标题栏 `flex:0 0 auto`，运行中列表滚动区 `flex:1 1 auto; min-height:0; overflow-y:auto`，upcoming 区块 `flex:0 0 auto; min-height:0; overflow:hidden; max-height:min(160px,35vh)`（其列表 `flex:1 1 auto; min-height:0; overflow-y:auto`；计划字面 `0 1 auto` 在 400 行数据下会把区块压到 28px，实测改为 `0 0 auto`），窄屏宽 `min(288, max(0, vw-16))`（不再用 `Math.max(160, vw-16)`）；② 内容：弹窗最下方新增「即将执行」（标题与「运行中会话」同款 12px/600 secondary 同间距），跨会话合并全部类型定时任务，仅 `status==='active'` 且 `0 < dueAt-now <= 600000`，按 `dueAt→title→id` 升序；行两列（名称省略+title、倒计时右对齐 `tabular-nums` 向上取整 `mm:ss`）；文案「正在读取定时任务…」/「定时任务暂不可用」/「暂无 10 分钟内即将执行的任务」，空/加载/错误占位 28px；③ 数据：可选 `ctx.get('remote.schedule').catalog()` 只读（`inject` 保持 `['slots','connection']`），`remote.$on('schedule/changed')` + `ctx.on('connection/reset')` 刷新（全部 try/catch），**不新增** `@Remote`/HTTP/push/持久化/依赖，不调用 delete/update/create；upcoming 仅在弹窗打开时挂载/读取，**唯一 1s 时钟**（全行共享）驱动倒计时，到期行本地过滤消失，关闭即释放 timer 与两个订阅；刷新保留旧快照不闪 loading、请求序号防竞态、失败仅区块内降级；④ 新增零依赖叶子 `src/lib/upcoming-schedules.ts`（单测 11 例）与接线门禁 `test/upcoming-wiring.test.mjs`（10 例）；`node --test` 112/112，`integration-check.mjs` 5/5，确定性 E2E 28/28（H16 改 75vh 双滚动、新增 H19–H27），live 只读冒烟 9/9（合计 37/37），构建 0 退出。证据：`../docs/dialogue-alert-upcoming-20261230/dev-evidence.md` |
| 2026-12-30 | v0.4.0（修复轮 F1–F5） | **独立验收补充项修复**：① F1/F2 极小视口：upcoming 上限改为 `min(160px, 35vh, max(50px, calc(100dvh - 186px)))`（50 = 标题 22 + 一行/空态 28；186 = 视口预算）——底部触发器下视口 ≥190px 时 panel 无裁切（`scrollHeight = clientHeight`）且运行中区 >0（190→3px、200→13px、240→49px、300→57px；≥400 回到 140/160 旧上限），`<190px` 不保证；② F3 极小锚点：翻向阈值 `QUEUE_OVERVIEW_MIN_ABOVE` 160 → **240**（≥ 弹窗最小内容高约 238），1400×900 触发器 top=180/200 改为向下展开（panel 673/653，y=219..892/239..892）不裁切，top=260 仍向上（245）；③ F4 README 逐文件测试数改为实测 22/12/1 等（总 112）；④ F5 `npm run typecheck` 本机可用并覆盖 client：`scripts/build.ps1` 增加 `typescript`/`@types/react`/`@types/react-dom` junction、新增 `tsconfig.client.json`、`package.json` typecheck 改为 `node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit && … -p tsconfig.client.json --noEmit`（本地 tsc 6.0.3；修复 edit 去掉 build.ps1 UTF-8 BOM 导致 Windows PowerShell 5.1 解析中文失败的问题，已恢复 BOM）；⑤ 测试：`queue-overview-wiring` W9、`upcoming-wiring` U9f/U9g/U9j 按新公式/阈值更新；确定性 E2E 新增极小视口 6 例（320×240/200/190、360×200/190、160×200）与锚点上移 3 例（top=180/200/260），28 → **37 例**；`node --test` 112/112，`integration-check` 5/5，`npm run typecheck` exit 0（host+client），`npm run build` exit 0，确定性 E2E 37/37，live 只读冒烟 9/9（合计 46/46，3090 PID 12088 未变）。证据：`dev-evidence.md` §9（修复轮）。 |
| 2026-12-23 | v0.3.0 | **新增「运行中会话队列概览」只读小弹窗（用户参考图 2026-12-23 + 指令）**：宽态状态栏（全文/紧凑图标）改为 `<button>`，点击切换弹窗；按工作区分组列出所有工作区 `sessionIds` 中 `running === true` 的会话及 `inbox['next-turn'].length` 排队数；再次点击/外部 pointerdown/Esc（关闭并回焦）/切窄轨关闭；portal 到 body、触发器上方 8px、宽 288、max-height 320、z-index 300；DSH 主题 token 的 Shadcn/Tailwind 风格；数据全部来自既有 `useSessions`/`useWorkspaces` 快照（不新增 RPC/注入/轮询/存储），弹窗只在打开时挂载 ⇒ 关闭态零订阅/零请求/零渲染；文案与折叠逻辑下沉到零依赖叶子 `src/lib/queue-overview.ts`（8 例单测），客户端接线门禁 9 例，确定性组件 E2E 19 例 + 真机冒烟 8 例（27/27）。`node --test` 91/91，`integration-check.mjs` 全 PASS。详见 §2.1/§2.2/§4.2（交互已于 v0.3.1 按用户指令改为：点外部/Esc 不关闭、仅点击触发器和切窄轨才关闭） |
| 2026-12-23 | v0.3.2 | **徽标文案调整（用户指令）**：行尾徽标 `queued === 0` 显示 **`运行中`**（不再显示「排队 0」）；`queued > 0` 仍显示 `排队 N`；`aria-label` 同分支（0 → `<会话名>，运行中`）。`queuedTextOf`（叶子）+ 常量 `QUEUE_OVERVIEW_RUNNING_LABEL` 唯一给出；单测 Q8、E2E H15/L3、接线 W1 同步更新；`node --test` 91/91、E2E 27/27 复跑通过 |
| 2026-12-23 | v0.3.1 | **交互调整（用户指令）**：只有点击 message（触发器）才打开/关闭弹窗；点击弹窗与触发器之外的任何位置**不再关闭**、按 Esc 也**不再关闭**（弹窗常驻）；仅切窄轨（触发器消失）自动关闭。移除 v0.3.0 的 pointerdown 外部关闭与 Esc 关闭监听/回焦逻辑；`setOverviewOpen` 仅两处触发器 toggle + 窄轨 false。接线门禁 W5、E2E H9–H11 / L6–L7 同步更新；`node --test` 91/91、E2E 27/27 复跑通过 |
| 2026-10-25 | v0.2.4 | **修「http 换长链后余额数字消失」**：根因是宿主以 isolate fiber 装载插件，旧代码直读未 inject 的 `typertGateway` 抛 `cannot get property "typertGateway" without inject`，异常被 `apply` 兜底 catch 吞掉 ⇒ 推送之后的 5 条 Web API 路由与余额刷新定时器全部没有注册（客户端只剩 404，状态栏停在 `--`）。修复：gateway 改用 `ctx.get()` 惰性可选读取（网关/推送中心晚到自动接上）；publish 失败不提交变化签名、下个 tick 重试；整个推送块独立 try/catch，推送不可用绝不影响 Web API/余额/报警。客户端增加首拉 0/1/3/10s 退避重试；新增「loader 隔离拓扑」运行时回归用例（`test/host-loader-topology.test.mjs`）与产物形状断言 |
| 2026-10-25 | v0.2.3-push | 514-ad2b 长连接改造：状态/用量/报警改由宿主 `publishGlobal` 推送、客户端 `ctx.connection.subscribe` 消费，1s 轮询降为 45s 兜底（余额数字消失即发生在本轮之后） |
| 2026-10-14 | v0.2.3 | **状态栏按可用宽度自适应（用户指令）**：修「DSH 内置 Cordis 行占满 footer 行 ⇒ 本插件被压成 `width:0`、文案只剩残条（真机：clientWidth 20 / scrollWidth 169）」。实测可用宽度不足即降级为 12px 紧凑图标（完整数据进 `title`/`aria-label`），并始终为自身预留 12px 占位以免反过来挤压同行；`ResizeObserver` 观察该行与同行占位者，空间恢复自动还原全文。新增纯函数 `availableForText`/`shouldCompact` + 7 例单测 |
| 2026-10-11 | v0.2.2 | **状态栏去掉「当日: {X.XX}元」（用户指令）**：宽态/占位态文案改由纯函数 `statusTextOf` 唯一给出 + 单测钉住（含「任何输入都不含当日」的负面断言）；`todayCost` 的采集/持久化/`/api/usage` 输出全部保留，仅不再上屏 |
| 2026-09-05 | v0.2.1 | **自包含化（用户指令）**：移除全部 alert-hub 对接——发声仅经本插件内部队列 `/api/alarm` → 客户端 WebAudio（音色/音量/时长按等级），本插件不与任何其他插件交互；alarm.log/门控/去重/结构化日志不变；同步回滚 xllh-alert-hub（恢复仅高危发声，见其 v0.3.13） |
| 2026-09-05 | v0.2.0 | 强制中断报警：中断原因枚举（tool-error/forced-cancel/session-evicted/host-restart，注册式扩展）+ 归一化分类（turn/end、恢复种子、销毁开放轮）+ 幂等去重（持久化）+ 门控（总开关/全静音/等级过滤/免打扰，clamp+持久化+即时生效 + `/api/alarm-settings`）+ 内部通知 `/api/alarm` + 客户端音色播放/ack + 结构化报警日志（alarm.log JSONL）；客户端错误音移除（用户主动取消静默）；映射纯函数单测 + 集成场景 4/5 |
| 2026-09-03 | v0.1.1 | 状态栏文案缩写：`对话: {N}，当日: {X.XX}元，余额: {Y.YY}元`（半角冒号+空格；数据源/占位态/样式不变） |
| 2026-09-05 | v0.1.0 | 新增 DeepSeek 用量统计：余额查询（凭据 seam + 官方余额接口）、当日消耗插件侧累计（官方价目表 + 高峰/空闲因子 + 模型归属 llm/stream 钩子）、顶层会话完成轮幂等计数、stats.json 持久化 + 损坏回退、`/api/usage` 统一查询、状态栏精确文案改造（tabular-nums + 缺失态占位） |
