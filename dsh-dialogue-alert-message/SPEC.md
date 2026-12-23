# SPEC — @dsh-external/dsh-dialogue-alert-message

> 依据根目录 `plugin-design-spec-template.md` 填充；本插件为**被动状态栏工具形态**（无主循环、无窗口/画布交互），
> 模板中不适用章节（主循环 §5、模型调用 §6、外部采集 §9、窗口吸附 §10.8、右键菜单 §10.9）标记为「不适用」。

| 项 | 值 |
|---|---|
| 插件名 | `dsh-dialogue-alert-message`（对话状态提醒 + DeepSeek 用量统计 + 运行中会话队列概览） |
| 形态 | hybrid（Host 事件监听 + Client 状态栏；无 timer 主循环，仅低频余额刷新计时器）；v0.3.0 起客户端状态栏同时承载只读「运行中会话队列概览」小弹窗（消费既有客户端快照，不新增 Host 能力） |
| 依赖运行面 | Host：`webServer`/`sessions`/`llm`（`llm/stream` 钩子记录模型）；可选 `typertGateway`（`ctx.get()` 惰性读取，缺失只关闭 514 push，不影响其余能力）；Client：`slots`（`sidebar.footer.action`）、`connection`（514 push 订阅）；弹窗另用**全局标准 props** `useSessions`（ui-session）与 `useWorkspaces`（ui-workspace）读取既有会话/工作区快照——不新增服务注入 |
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

## 3. RPC 协议

| 方法 | 路径 | 返回 |
|---|---|---|
| GET | `/@dsh-external/dsh-dialogue-alert-message/api/usage` | `{ok, data:{dialogueCount, todayCost, balance, updatedAt}}`（getUsageOverview 一次性返回） |
| GET | `/@dsh-external/dsh-dialogue-alert-message/api/status` | `{ok, counts, lastEvent}`（兼容，未变更） |

v0.3.0 扩展**不新增** RPC / HTTP / push topic：会话与工作区数据只读自客户端既有快照（§2.2）；
客户端注入仍为 `['slots', 'connection']`，没有新的服务依赖或远程调用。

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
    面板：`data-dsh-queue-overview="panel"`、`role="dialog"`、`aria-label="运行中会话队列概览"`、`id="dsh-queue-overview"`。
- 尺寸与定位：`position: fixed`（portal 到 `body`，不被侧栏裁剪）；宽 `288px`（视口更窄时按左右各 8px 夹取，最小 160px）；
  高 `max-height: 320px`（可用空间不足时继续夹小，最小 96px；超出内部 `overflow-y: auto` 滚动）；内边距 10px；圆角 12px；`1px` 边线；`z-index: 300`。
  默认在触发器**上方** 8px、与触发器左对齐；上方可用空间 `< 160px` 且下方更宽裕时改在下方 8px；左右夹在视口 8px 内。
- 视觉语言：Shadcn / Tailwind 风格（极简、原子化、中性面、细边、柔和阴影、胶囊徽标）；全部用 DSH 主题 token（不回退写死亮/暗色）：
  `--dsw-alias-bg-overlay`（面板底）、`--dsw-alias-border-l1`（边线/徽标边）、`--dsw-alias-bg-layer-2`（徽标底）、
  `--dsw-alias-label-primary`（主文字）、`--dsw-alias-label-secondary`（次文字/组头/空态）、`--dsw-alias-brand-primary`（`queued > 0` 徽标文字）。
  字体沿用状态栏的 `TEXT_FONT_FAMILY`；字号 11–12px；行高 28px；徽标 `border-radius: 999px`；组间距 6px。
- 不折行：会话名/组名/状态文案/徽标一律 `white-space: nowrap`；会话名/组头 `text-overflow: ellipsis; overflow: hidden`。

#### 4.2.4 性能与资源约束

- **关闭态零成本**：弹窗组件（`QueueOverviewLive`）只在打开时挂载；触发器自身**不调用** `useSessions`/`useWorkspaces`（只把 hooks 往上传），
  因此关闭时不订阅快照、不渲染弹窗 DOM、不挂任何弹窗监听（无 document 级关闭监听、无 resize/scroll 定位监听）、不发任何请求/定时器。
- **打开态事件驱动**：只用两个既有 hook 读快照；无轮询、无 `setInterval`/`setTimeout`、无 fetch；仅当快照引用变化时重渲染。
- **折叠开销**：纯函数 `buildQueueOverview` 单次 O(Σ `workspace.sessionIds`)（`Set` 去重，不扫全量会话表与未归属会话）；
  组件侧 `useMemo` 以 `[sessions, workspaces]` 引用为依赖；仅渲染运行中会话行；行级无状态。
- **规模**：400 个运行中会话 / 40 个工作区时，打开至 400 行渲染完成实测约 61ms（目标阈值 `< 1500ms`）；
  弹窗高度上限 320px（内部滚动），不撑破视口；2000 个会话成员的纯折叠实测约 11ms（阈值 `< 100ms`，单测 Q7）；
  打开后空闲 700ms 内 hook 调用数/fetch 数不增长（无轮询，E2E H7）。
- **生命周期**：弹窗内 effect 仅保留 resize/scroll 定位监听并在 cleanup 移除；不注册外部点击/Esc 关闭监听（常驻）；hooks 随组件卸载释放；
  插件卸载时 portal 与监听全部清理，无内存/监听器泄漏。
- 定位重算只在打开期间、resize/scroll 时发生（不是每帧）；窗口滚动监听用捕获阶段，清理时同参数移除。

#### 4.2.5 明确不做（非目标）

- 不提供队列编辑/删除/排序/插队、不 steer/stop/cancel 会话、不打开/聚焦/切换会话；行不可点击。
- 不新增 RPC/HTTP/push/存储/配置项；不新增依赖（仅用既有 `react`/`react-dom` portal）；不新增定时器或轮询。
- 不改状态栏原有文案/计数/余额/报警逻辑；不增自定义 hover toast；弹窗不做搜索、筛选、分页、虚拟列表（行数由运行中会话数自然限制，外层滚动）。
- 第三方/其它插件的数据与行为不动。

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

## 6. 验收标准

- [ ] `node --test test/` 全绿（当前 **91 例**：既有 74 例 + 新增纯函数 `queue-overview` 8 例 + 客户端接线 `queue-overview-wiring` 9 例；覆盖用量统计/状态栏文案/底部空间判定/中断分类/报警回放/宿主链路/产物形状/loader 隔离拓扑，以及本扩展的折叠口径与接线）
- [ ] `node integration-check.mjs` 全 PASS（宿主 5 场景不变）
- [ ] 确定性组件 E2E：`node scripts/e2e-queue-overview.mjs` **19/19**（真实 Chromium + React 18 UMD + 构建产物 `lib/client.js`；覆盖打开、再次点击关闭、点击外部/Esc **不关闭**（常驻）、弹窗内点击不关闭、只有触发器能关、空态、加载态、错误态、队列数量 0→3→1 动态变化、400 行/40 工作区性能、关闭态零订阅/零请求、紧凑图标触发器、触发器 title 抑制、单行省略、portal 与定位）
- [ ] 真机冒烟：`node scripts/e2e-queue-overview.mjs --live` **8/8**（dev 3090 只读：触发器存在、点击打开、再点关闭、点外/Esc **不关闭**（常驻）、再次点击触发器关闭、弹窗内点击不关闭、portal/定位/宽 288/在视口内、行徽标自洽（**排队 0 → 运行中；>0 → 排队 N**）、弹窗内无按钮/链接、无本插件 JS 错误、打开 < 1500ms）
- [ ] 本次真机读数（v0.3.1，2026-12-23 22:34）：多个工作区分组、多个运行中会话（首行示例 `💬-14-用户决策 排队 1`）；打开至弹窗可见约 57ms；弹窗 portal 到 `body`、宽 288、高 320（上限，行多时内部滚动）、位于触发器上方 8px、未超出视口
- [ ] 打开态触发器 `title` 为空、关闭后恢复；`aria-expanded`/`aria-haspopup="dialog"`/`aria-controls` 正确；关闭态无弹窗 DOM、无 `useSessions`/`useWorkspaces` 调用、无新增请求（E2E H1/H3/H6/H7/H8）
- [ ] 性能：2000 个会话成员的纯折叠实测约 11ms（阈值 < 100ms，单测 Q7）；400 行打开实测约 61ms（阈值 < 1500ms，E2E H16）；空闲 700ms 无轮询增长（H7）
- [ ] 既有验收保持：`dev_reload_package` 后 fiber active，`/api/usage` 返回 `{ok:true,data:{...}}`（本次为纯客户端扩展，宿主代码与 `/api/usage`、`/api/status` 未改）
- [ ] `/api/status` 行为不变
- [ ] 浏览器硬刷新（Ctrl+F5）后状态栏显示精确文案、数字 tabular-nums、余额失败时 `--`
- [ ] 跨日/重启：当日消耗清零、累计次数与缓存余额恢复（人工确认项）

## 7. 变更记录

| 日期 | 版本 | 变更 |
|---|---|---|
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
