# @dsh-external/dsh-dialogue-alert-message

监控 DSH 对话执行状态：侧栏状态栏显示 DeepSeek 账号用量（对话数 / 余额）；
对话**正常完成**播「叮咚」；对话被**非用户主动**原因强制中断时，按等级播报警音。
报警走本插件**自包含**通道（宿主内部队列 `/api/alarm` → 本插件客户端 WebAudio 发声 + ack），
**不与其他任何插件交互**。

- 当前版本：`0.4.0`（`package.json`；2026-12-30 弹窗 75vh 安全高度 + 内部双滚动 + 只读「即将执行」区块（可选 `remote.schedule.catalog()`、单一 1s 时钟）与 360×480/320×400/160×400 窄屏回退；此前 v0.3.2 徽标：排队 0 →「运行中」、>0 →「排队 N」；v0.3.1 只有点击状态栏开关、点外部/Esc 不关闭；v0.3.0 新增「运行中会话队列概览」只读小弹窗）
- 形态：宿主半 `src/index.ts` + 客户端半 `src/client/index.ts`（插槽 `sidebar.footer.action`，`order: 10`）
- 配套文件：`SPEC.md`（设计说明）、`integration-check.mjs`（宿主全链路检查）
- 客户端注入：`['slots', 'connection']`（`src/client/index.ts:64`）；v0.3.0 弹窗另用全局标准 props `useSessions` / `useWorkspaces`（不是 inject 服务，不新增包依赖）；v0.4.0 upcoming 区块经 `ctx.get('remote.schedule')` 可选读取既有 Client Remote（不写 inject），变更刷新用 `remote.$on('schedule/changed')` 与 `ctx.on('connection/reset')`

## 一、三块能力

### 1. 状态栏与用量

状态栏在侧栏「设置」按钮**上方**（`src/client/index.ts:131-137`），宽态文本为固定格式：

```
对话: N，余额: Y.YY元
```

> v0.2.2 起**不再上屏「当日: X.XX元」**（用户指令 2026-10-11）。当日消耗仍在 `/api/usage`
> 与 `stats.json` 中保留，只是不展示。文案由纯函数 `statusTextOf`（`src/lib/usage-stats.ts`）
> 唯一给出，单测钉住三态 + 负面断言（任何输入都不含「当日」）。

> v0.2.3 起**按可用宽度自适应**（用户指令 2026-10-14）。`sidebar.footer.action` 是**共享的一行
> flex**：DSH 内置 Cordis 行的根节点 `flex: 0 0 auto; width: 100%` 会占满整行，本插件曾被压成
> `width: 0`（真机实测：行 256px、Cordis 层 256px、本插件 clientWidth 20 / scrollWidth 169，
> 文案只剩残条）。现在实测「本插件可用宽度 vs 文案所需宽度」：
>
> - 放得下 → 显示全文；
> - 放不下（含量不出来）→ 降级为 **12px 紧凑图标**，完整数据进 `title` / `aria-label`；
> - **始终为自己预留那 12px**（`availableForText` 先扣自身占位）⇒ 判定与自身当前形态无关，
>   不会反过来把同行插件挤小；空间恢复后自动回到全文；
> - 12px 的由来：真机几何 footerActions 右边界 268 / 侧栏右边界 280 ⇒ 行尾完全可见的最大宽度。
>
> 判定在纯函数 `availableForText` / `shouldCompact`（`src/lib/footer-fit.ts`，7 例单测）。

> v0.2.4 起数据走**长连接推送**（514 push：客户端订阅 `dsh-dialogue-alert-message/{status,usage,alarm}`，
> 宿主 `publishGlobal`），并保留 **45s 低频 HTTP 兜底**；首拉失败按 0/1/3/10s 退避重试。
> 2026-10-25 修复「换上长链后余额数字消失」：旧代码在宿主 isolate fiber 里直读未 inject 的
> `typertGateway`，抛 `cannot get property "typertGateway" without inject` 后被 `apply` 兜底 catch
> 吞掉 —— 推送之后的 5 条 Web API 路由与余额刷新定时器**全都没有注册**，客户端只能拿到 404。
> 现改为 `ctx.get('typertGateway')` 惰性可选读取（网关/推送中心晚到会自动接上；push 失败不提交
> 变化签名，下个 tick 重试），并给推送块加独立 try/catch：推送不可用绝不影响 Web API/余额/报警。

- `tabular-nums`、金额两位小数；窄轨只显示一个运行状态图标按钮（点击展开侧边栏，`:624-646`）；宽态空间不足时的 12px 紧凑图标是弹窗触发器（`:665` 起，行为同宽态全文）。
- 缺失态：首次加载未完成 → 对话数与余额都是 `--`；余额从无成功记录 → 仅余额 `--`；
  不出现 `undefined` / `NaN` / `null` / 原始错误信息。
- 客户端优先消费宿主推送（`connection.subscribe` 三个 topic），并用 **45s** 低频 HTTP 兜底
  （`setInterval(..., 45_000)`）；首拉失败按 0/1/3/10s 退避重试，宿主重启后数字尽快回来。
  长连接不可用/降级时行为与旧版一致：状态栏始终有 `--` 占位，不会空白或崩页。

数据口径：

| 字段 | 来源 | 口径 |
| --- | --- | --- |
| `dialogueCount` | 顶层用户 session 的 `turn/end(reason.kind=completed)` | 每次完成轮 +1；同轮（`sessionId:turn`）重复回调幂等；子代理/后台 session 不计 |
| `todayCost` | 插件侧累计：`assistant/message.usage` × 单价表 × 高峰/闲时因子 | 含 error/aborted/max-tokens 轮已消耗 token（真实扣费口径）；不区分 session，天然覆盖后台插件的 LLM 调用。**v0.2.2 起不再上屏**，仅 `/api/usage` 与 `stats.json` 保留 |
| `balance` | `GET {baseURL}/user/balance`（官方接口无「当日消耗」字段） | 优先取 CNY，缺失取首项；负数/非法视为 `null`；查询失败保留上次成功缓存并只记日志 |

跨日：按 `tzOffsetMin`（默认 UTC+8，与平台账单时区一致）清零当日消耗后重新累计，累计对话数不回退。

### 2. 声音

| 触发 | 声音 | 依据 |
| --- | --- | --- |
| 对话正常完成 | 叮咚：880 → 1320 Hz，700ms | `src/client/index.ts`（`playTone`） |
| 强制中断 | 按 `soundType`：`single`=[660] / `double`=[880,660] / `triple`=[880,660,880] | `src/client/index.ts`（`SOUND_PATTERNS`） |
| 用户主动取消 | **静默** | `src/lib/interruption.ts` |

发声用浏览器 WebAudio（`AudioContext` / `webkitAudioContext`），不可用时静默失败，不影响页面。

### 3. 运行中会话队列概览（v0.3.0，2026-12-23；v0.4.0 2026-12-30 增 75vh 安全高度 + 「即将执行」区块）

> 用户参考图：点击侧栏底部「对话: N，余额: Y.YY元」这一行，弹出「监控小弹窗」。

![运行中会话队列概览](../docs/queue-overview-20261223/running-sessions-queue-overview.png)

点击侧栏底部的状态栏（对话数 / 余额），会在它上方弹出「运行中会话」只读弹窗：按工作区分组列出所有正在运行的会话，每行右侧的胶囊徽标显示排队任务数——队列为 0 显示「运行中」，队列大于 0 显示「排队 N」。这扇窗只读：不写队列、不控制会话，只有再点一次状态栏（或切到窄轨）才会关闭，点外部或按 Esc 都不会关。一屏就能看清「哪些会话在跑、各排了多少」。

- **触发**：宽态状态栏（全文，或空间不足时的紧凑图标）是 `<button>`——点击 / Enter / Space 打开弹窗，再次点击关闭；
  **这是唯一开关（v0.3.1 用户指令）**：点击弹窗与触发器之外的任何位置、按 `Esc` 都**不关闭**（弹窗常驻）；
  只有状态栏切到窄轨（触发器消失）才自动关闭、且回到宽态不自动重开。窄轨（`wide=false`）的图标按钮仍只负责「展开侧边栏」，行为不变。
- **内容**：按工作区分组列出**所有工作区 `sessionIds` 里 `running === true`** 的会话；每行 = 会话名 + 徽标（`N > 0` 显示 `排队 N`；`N = 0` 显示 `运行中`，不再显示「排队 0」，v0.3.2）
  （`N = inbox['next-turn'].length`；`next-step` 是本轮内注入输入，不计）。空态「暂无运行中的会话」、
  加载态「正在读取会话状态…」、错误态「会话状态暂不可用」。弹窗**只读**：没有可点击的行/按钮，不写队列、不控制会话。
- **数据源**：客户端全局标准 props `useSessions`（`SessionListState`：`byId[].running` / `displayTitle` / `projectionsBySession[].values.inbox`）
  与 `useWorkspaces`（`WorkspaceSnapshot`：`items[].workspaceId/title/path/sessionIds`）——**不新增 Host 服务注入、RPC、push、轮询或存储**；
  会话运行态与 `inbox` 投影都是 DSH 既有快照/control stream 的既有推送。折叠口径写在零依赖叶子
  `src/lib/queue-overview.ts` 的 `buildQueueOverview`（8 例单测），客户端不另抄一份。
- **v0.4.0 布局（2026-12-30；含同日修复轮 F1–F3）**：弹窗高度改为 `max-height = min(75vh, 100dvh-32px, 锚点可用空间)`（去掉 320 上限 / 96 下限；内容少时按内容更矮），
  标题栏固定，panel 自身不滚；**运行中列表**与最下方新增的**「即将执行」区块**各自内部滚动（`min-height:0`）；
  窄屏宽 `min(288px, max(0, vw-16px))`（不再用 `Math.max(160, vw-16)`）。
  - 即将执行区块上限：`max-height = min(160px, 35vh, max(50px, calc(100dvh - 186px)))`（`50px` = 标题 22 + 一行/空态 28；`186px` 是视口预算）。
  - 翻向阈值：锚点上方可用空间 `< 240px` 且下方更宽裕时改为向下展开（240 ≥ 弹窗最小内容高：标题 22 + 区块 160 + 边距 6 + 运行中一行 28 + 上下 padding 20 + 边框 2 ≈ 238），
    避免「上方空间 160–239px 却仍向上展开」造成裁切。
  - **最小支持视口高度：底部触发器下 `≥190px`**（此时 panel 高 102–103、运行中列表约 2–3px、upcoming 区块 50px=标题+一行；`<190px` 不保证）。
    实测 `<190px` 可见口径：**180px 无可见裁切，但运行中列表 = 0px、底部 padding 被占约 7–8px（内容盒溢出约 7–8px）**；**可见裁切约从 `≤177px` 开始**（320×176 起约 1px；320×170 裁约 6–7px；320×160 裁约 16–17px），详见 SPEC §4.2.4。
    极端「触发器上下空间都小于约 238px」场景仍可能被 panel `overflow:hidden` 裁切（未保证，见 SPEC §4.2.4）。
  - 实测（1400×900 / 400 运行中 + 20 即将执行）：弹窗高 675（=75vh）、运行中滚动区 465/12160、即将执行区块 160（上限 160px）列表 138/560 可滚、文档无滚动；
    360×480 → 288×360；320×400 → 288×300；160×400 → 144×300；
    **极小视口**（400 运行中 + 8 upcoming）：320×240 → panel 153 / 区块 54 / 运行中 49；320×200 → 113 / 50 / 13；320×190 → 103 / 50 / 3；360×200、360×190 同 320 对应值；160×200 → 112 / 50 / 12；均 `panel.scrollHeight = clientHeight`（不裁切）、无全页滚动；
    **锚点上移**（1400×900）：触发器 top=180 → 向下展开 panel 673（y=219..892）；top=200 → 向下 panel 653（y=239..892）；top=260 → 仍向上 panel 245（y=8..253）；均不越视口/不裁切，运行中 463/443/35px、区块 160、列表 138 可滚。
- **「即将执行」区块（v0.4.0，弹窗最下方，只读）**：标题与「运行中会话」同款；合并**所有会话、全部类型**（一次性 + 周期任务的下一次 `scheduledAt`）的定时任务，
  仅 `status === 'active'` 且 `dueAt > now` 且 `dueAt - now <= 600000`（`dueAt = Date.parse(scheduledAt)`，不推断时区）；排序 `dueAt` 升序 → `title` 升序 → `id` 升序。
  行两列：左名称（省略 + `title` 全名）、右倒计时（右对齐 `tabular-nums`，**向上取整** `mm:ss`，到 `dueAt` 自动消失）；行不可点击、无按钮/链接。
  文案：加载「正在读取定时任务…」/ 失败「定时任务暂不可用」/ 空态「暂无 10 分钟内即将执行的任务」；空/加载/错误占位 28px，有任务按行增长至上限后内部滚动。
  数据仅经**可选** Client Remote `ctx.get('remote.schedule')` → `.catalog()` 只读（`inject` 仍为 `['slots','connection']`；不新增 `@Remote`/HTTP/push/持久化/依赖，
  不调用 `delete/update/create`）；`remote.$on('schedule/changed')` 与 `ctx.on('connection/reset')` 触发刷新（全部 try/catch，缺失/异常降级为空态或仅区块内错误态）；
  仅弹窗打开时挂载与读取，刷新保留旧快照不闪 loading、请求序号防竞态；**唯一 1s 时钟**（全行共享）驱动倒计时，关闭即释放 timer 与两个订阅、不再读取。
  折叠/解析/倒计时在零依赖叶子 `src/lib/upcoming-schedules.ts`（`buildUpcomingSchedules`/`formatCountdown`/`parseScheduleCatalog`/`UPCOMING_*`，11 例单测）。
- **性能与资源**：弹窗组件只在打开时挂载 ⇒ 关闭态**零订阅**（不调用 `useSessions`/`useWorkspaces`、不读 `schedule/catalog`）、零弹窗 DOM、零监听、零请求、零 1s 时钟；
  打开态只有两个既有 hook + `useMemo` 折叠 + upcoming 单一 1s 时钟（只重渲染 upcoming 子组件，不重跑 Live hooks、不重读 catalog）；仅渲染运行中会话行与窗口内 upcoming 行。
  400 行 / 40 工作区 + 20 upcoming 打开实测 66ms（目标 < 1500ms）；2000 个会话成员的纯折叠约 11ms。弹窗 `position: fixed` portal 到 `body`（不被侧栏裁剪）、
  宽 288px（窄屏夹紧）、最大高按 75vh 安全上限、默认在触发器上方 8px、`z-index: 300`；样式全部走 DSH 主题 token（Shadcn/Tailwind 风格的极简面/细边/胶囊徽标）。
- **hover 策略**：关闭时保留原有原生 `title` 悬浮提示并追加「点击查看运行中会话队列」；打开时移除 `title`，避免原生 tooltip 与弹窗同时出现；
  不新增自定义 hover toast。
- **测试**：`test/queue-overview.test.mjs` 8 例（口径/状态/边界/规模）；`test/queue-overview-wiring.test.mjs` 9 例（接线/只读/构建产物/新布局）；
  `test/upcoming-schedules.test.mjs` 11 例（窗口/状态/排序/倒计时/时区/坏数据/解析）；`test/upcoming-wiring.test.mjs` 10 例（只读数据面/单一 1s 时钟/刷新防竞态/布局结构/样式令牌/产物）；
  `scripts/e2e-queue-overview.mjs` 37 例确定性组件 E2E（真实 Chromium + React 18 UMD + 构建产物，覆盖打开/再点关闭/点外与 Esc 不关闭（常驻）/弹窗内点击/只有触发器能关/
  空态/加载/错误/队列 0→3→1 动态/400 行 + 20 upcoming 的 75vh 双滚动/关闭态零订阅零 timer/紧凑图标/upcoming 过滤排序跨会话/两列行/刷新保留快照/失败仅区块降级/
  倒计时递减与到期移除/单一 1s 时钟/首次 loading/无来源空态/360×480 与 320×400 与 160×400 视口/极小视口 320×240·320×200·320×190·360×200·360×190·160×200/锚点上移 top=180·200·260）
  + 9 例真机只读冒烟（`--live`）＝ **46/46**。
  证据与截图：`../docs/dialogue-alert-upcoming-20261230/`（v0.3.x 旧证据仍在 `../docs/queue-overview-20261223/`）。

## 二、报警语义

### 中断类型 → 等级与音色

| `kind` | 含义 | 默认等级 | 默认音色 | 判定 |
| --- | --- | --- | --- | --- |
| `tool-error` | 工具/LLM 链路中止（`turn/end.reason.kind === 'error'`） | 重要 | double | `interruption.ts:79-85` |
| `forced-cancel` | 外部强制取消（`aborted` 且原因非 `user`，含 `legacy`） | 重要 | double | `:92-100` |
| `session-evicted` | 会话失效销毁 | 重要 | double | `:35` |
| `host-restart` | 宿主强制重启（崩溃孤儿轮由持久化后端收尾，`reason.kind === 'interrupted'`） | 高危 | triple | `:86-91` |

等级枚举：`提示` / `普通` / `重要` / `高危`（`:15-16`）。默认出口**只对「重要」「高危」发声**（`src/index.ts:8-10`）。
不误报：`completed` / `max-tokens` / `blocked` / `aborted`+`user` 一律静默。

等级默认音参数（`:250-255`）：

| 等级 | 音色 | 音量 | 时长 |
| --- | --- | --- | --- |
| 提示 | single | 0.12 | 400ms |
| 普通 | single | 0.16 | 600ms |
| 重要 | double | 0.20 | 800ms |
| 高危 | triple | 0.28 | 1200ms |

### 幂等与防无限重播

- **宿主侧去重**：键 `${kind}:${sessionId}:${turn}`（`src/index.ts:241`），同一中断事件重复广播只报警一次，
  新轮次可再次触发；已报警键持久化在 `alarm-settings.json` 的 `recentAlertKeys`，上限 `alarmDedupeCap`（默认 1024）。
- **客户端封顶**：同一报警 `id` 最多连续播放 **3** 次（`src/client/index.ts:456` + `src/lib/alarm-replay.ts` 纯函数
  `replayDecision`），超限静默但仍尽力 ack 清队列。
- **ack 独立路由**：`POST .../api/alarm/ack` 单独注册为 exact 路由 —— 历史上它与 `/api/alarm` 共路由被
  exact 匹配吃掉返回 404，导致「ack 永不成功 → 每秒重播 → 无限循环」（`src/index.ts:537-538` 注释）。

### 门控（宿主侧；可配置 + 持久化 + 即时生效）

`AlarmGateConfig`（`interruption.ts:194-200`）：

| 字段 | 作用 |
| --- | --- |
| `alarmEnabled` | 总开关 |
| `muteAll` | 全静音 |
| `mutedLevels` | 等级过滤（数组，命中即静音但**日志留痕**） |
| `dndWindows` | 免打扰时段（`HH:mm`，支持跨天） |
| `severityMapping` | 按 `kind` 覆写等级（未知值被丢弃） |
| `sounds` | 按等级覆写 `{soundType, volume, durationMs}`（音量 0..1、时长 100..5000 clamp） |

所有输入经 `clampAlarmConfig` 收敛，非法值回落默认；POST 更新即时生效并原子写盘
（先写 `.tmp` 再 rename，`src/index.ts:193-196`）。

## 三、配置项（`Config`，`src/index.ts:96-119`）

```yaml
- id: dsh-dialogue-alert-message
  config:
    apiKeyEnv: DEEPSEEK_API_KEY        # 凭据引用（credentials seam 解析；无 seam 回退同名环境变量）
    baseURL: https://api.deepseek.com  # 余额查询基址
    balanceTimeoutMs: 5000
    balanceMinIntervalMs: 30000        # 余额接口最小间隔（节流）
    balanceTimerMs: 300000             # 低频定时刷新
    tzOffsetMin: 480                   # 日切时区（北京 = 480）
    offPeakFactor: 0.5
    peakWindows: [[9, 12], [14, 18]]
    peakWeekdays: [1, 2, 3, 4, 5]
    prices:                            # 单价（元/百万 tokens）
      deepseek-v4-flash: { input: 1.5, cacheHit: 0.05, output: 4.5 }
      deepseek-v4-flash-vision-exp: { input: 1.5, cacheHit: 0.05, output: 4.5 }
      deepseek-v4-pro: { input: 4.5, cacheHit: 0.15, output: 13.5 }
    defaultPrice: { input: 1.5, cacheHit: 0.05, output: 4.5 }
    statsFile: ""                      # 默认 <DSH_HOME>/dsh-dialogue-alert-message/stats.json
    alarmSettingsFile: ""              # 默认 <DSH_HOME>/dsh-dialogue-alert-message/alarm-settings.json
    alarmDedupeCap: 1024               # 去重键容量，8–8192
```

| 配置 | 类型 | 默认 | 约束 |
| --- | --- | --- | --- |
| `apiKeyEnv` | string | `DEEPSEEK_API_KEY` | 须匹配 `^[A-Za-z_][A-Za-z0-9_]*$` |
| `baseURL` | string | `https://api.deepseek.com` | — |
| `balanceTimeoutMs` | number | `5000` | 500–60000 |
| `balanceMinIntervalMs` | number | `30000` | ≥ 1000 |
| `balanceTimerMs` | number | `300000` | ≥ 60000 |
| `tzOffsetMin` | number | `480` | — |
| `offPeakFactor` | number | `0.5` | 0.1–1 |
| `peakWindows` | [number,number][] | `[[9,12],[14,18]]` | — |
| `peakWeekdays` | number[] | `[1,2,3,4,5]` | — |
| `prices` / `defaultPrice` | 对象 | 见上 | 元/百万 tokens |
| `statsFile` / `alarmSettingsFile` | string | `''`（回落 `DSH_HOME`） | — |
| `alarmDedupeCap` | number | `1024` | 8–8192 |

`DSH_HOME` 缺省 `~/.dsh`（`src/index.ts:145-148`）；报警判定日志另写同级 `alarm.log`。
单价缺省与 DeepSeek 官方价目表一致；官方保留调价权，账单与显示不符时改 `prices` 后重载即生效，未知模型回退 `defaultPrice`。

## 四、Web API（本插件自身的 exact 路由）

| 方法 | 路径（前缀 `/@dsh-external/dsh-dialogue-alert-message/`） | 作用 |
| --- | --- | --- |
| GET | `api/status` | `{ok, counts:{running,error,completed}, lastEvent}`（`src/index.ts:482-500`） |
| GET | `api/usage` | 用量总览；该请求顺带触发一次余额刷新（节流，`:503-520`） |
| GET | `api/alarm` | 拉取待播报警队列（`:523-535`） |
| POST | `api/alarm/ack` | 按 `{ids}` 清除已播条目（`:539-562`） |
| GET/POST | `api/alarm-settings` | 读取/更新门控；POST 体积上限 64KB（`:565-589`） |

非允许方法一律 405。

## 五、刷新策略

1. 页面加载 / 侧边栏初始化 → 客户端首个 `/api/usage` 触发一次余额刷新；
2. 每轮对话完成（completed turn）→ 异步触发一次，受 `balanceMinIntervalMs` 节流；
3. 低频定时 `balanceTimerMs`（默认 5 分钟）；
4. 全异步、非阻塞、互斥（并发只会有一个在途请求）；失败只写 `ctx.logger`，界面显示上次成功值或 `--`。
5. 弹窗（仅打开期间）：运行中列表随 `useSessions`/`useWorkspaces` 快照引用变化重渲染；upcoming 在挂载时读一次 `remote.schedule.catalog()`，
   并订阅 `schedule/changed` 与 `connection/reset` 重读（保留旧快照、请求序号防竞态）；1s 时钟只更新本地 `now` 驱动倒计时/到期过滤，不读 catalog、不发请求；关闭即释放（E2E H7/H8/H21/H22）。

## 六、接入方式

```yaml
- insert:
    - id: dsh-dialogue-alert-message
      name: '@dsh-external/dsh-dialogue-alert-message'
```

契约同仓库内其余插件：包名进 profile 的 `dsh.profile.bundles` 时，`package.json` 必须声明
`dsh.bundle.patch` 指向真实存在的 `cordis.patch.yml`，否则宿主加载 profile 直接报错退出（影响整个 dsh-web）。

宿主侧需要 `webServer`（注册路由）与 `sessions`（会话状态）；客户端需要
`@deepseek-ai/dsh-client-ui-sidebar` 的插槽。v0.3.0 弹窗使用 DSH 平台提供的全局标准 props
`useSessions` / `useWorkspaces`（ui-session / ui-workspace 提供；本插件不新增服务注入）；若宿主版本过旧缺这两个 props，
弹窗落错误态（「会话状态暂不可用」）而不是崩页。环境变量/凭据 seam 里有可用的 DeepSeek API key 才能刷新余额，
缺 key 或请求失败时余额显示 `--`/上次缓存，其余功能不受影响。

## 七、构建与测试

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build.ps1   # npm run build（同时建立 node_modules 链接）
npm run typecheck                                                       # host(tsconfig.json) + client(tsconfig.client.json) 两次 tsc --noEmit（用本地 node_modules/typescript）
npm test                                                                # node --test && node integration-check.mjs

# 端到端（真实 Chromium；A 部分 37 例确定性组件，--live 追加 B 部分 9 例真机只读冒烟）
$env:PW_PATH = "<playwright/index.js 绝对路径>"; $env:DSH_CHECKOUT = "<DSH checkout 根>"
node scripts/e2e-queue-overview.mjs
$env:DSH_AUTH_HELPER = "<dsh-auth-cookie.mjs 绝对路径>"; $env:DSH_HOME = "<staging-home>"
node scripts/e2e-queue-overview.mjs --live
```

> 截图/读数写入 `../docs/dialogue-alert-upcoming-20261230/e2e/`（`e2e-readings.json` + `harness-*.png` / `live-open.png`），不再覆盖 `docs/queue-overview-20261223/` 的旧证据。
> `npm run typecheck` 用本地 `node_modules/typescript`（`scripts/build.ps1` 建 junction 指向 checkout 的 typescript，本次实测 TS 6.0.3，与 package.json 声明的 `^5.9.0` 有版本偏差但 host+client 均 exit 0）；
> 首次克隆后请先 `npm run build` 建立链接再跑 typecheck。

`scripts/build.ps1` 与 `dsh-quick-append` 同构：精确 junction 链接构建依赖（cordis / schemastery /
dsh-tools / dsh-llm / react / react-dom / dsh-client-ui-slots / dsh-client-ui-sidebar / tsdown / @types/node /
**typescript / @types/react / @types/react-dom**）
→ `tsc` 编译宿主半 → `tsdown` 打包客户端半 → 校验产物（`window.__ModuleLoader__.load` 工厂头、插件 id、
factory 签名、工厂尾）。前置条件：`-Checkout` 指向的 DSH 源码 checkout（含 `node_modules\.bin\tsc.cmd`、
`node_modules\typescript`、`node_modules\@types` 与 `node_modules\tsdown`）。参数：`-SkipLinks`、`-SkipClient`。

测试集共 **112** 例（逐文件实测）：`usage-stats` 22、`interruption` 27、`client-shape` 12、`host-integration` 3、`alarm-replay` 2、`footer-fit` 7、`host-loader-topology` 1、`queue-overview` 8、`queue-overview-wiring` 9、`upcoming-schedules` 11、`upcoming-wiring` 10；
另有 `integration-check.mjs` 驱动宿主全链路（事件管线计价 / 幂等计次 / 顶层过滤 → 余额查询（seam/env 回退）
→ 失败降级 → `/api/usage` → 持久化落盘），5/5 场景 PASS。
端到端 `scripts/e2e-queue-overview.mjs`：A 部分 37 例（真实 `lib/client.js` + React 18 UMD + 受控同形快照，覆盖打开/再点关闭/点外与 Esc 不关闭（常驻）/
弹窗内点击/只有触发器能关/空态/加载/错误/队列 0→3→1 动态/400 行 + 20 upcoming 的 75vh 布局与双滚动/关闭态零订阅零 timer/紧凑图标/
upcoming 跨会话过滤排序/两列行/标题同款/刷新保留快照/失败仅区块降级/倒计时递减与到期移除/单一 1s 时钟/首次 loading/无来源空态/360×480 · 320×400 · 160×400 视口/
修复轮新增：极小视口 320×240 · 320×200 · 320×190 · 360×200 · 360×190 · 160×200、锚点上移 top=180 · 200 · 260）；
B 部分 9 例（`--live`，dev 3090 只读真机冒烟，含 upcoming 只读断言 L9）。
证据与截图在 `../docs/dialogue-alert-upcoming-20261230/`（v0.3.x 旧证据保留在 `../docs/queue-overview-20261223/`）。

## 八、持久化与安全

- `<statsFile>` 默认 `<DSH_HOME>/dsh-dialogue-alert-message/stats.json`：
  `{version:1, day, dialogueCount, todayCost, recentKeys, updatedAt, balance, balanceAt}`；
  原子写（tmp + rename）、**写防抖 500ms**（`src/index.ts:286-312`）、卸载前落盘；
  文件损坏或字段缺失自动回退默认值并重建，不会导致插件启动失败。
- `<alarmSettingsFile>` 默认同级 `alarm-settings.json`：门控字段 + `recentAlertKeys`。
- **API Key 不硬编码、不落盘**：经凭据 seam `credentials.resolve(apiKeyEnv)` 解析，无 seam 时回退
  同名环境变量，两者都没有则抛 `no DeepSeek API key for ref "…"`（`:317-327`）；原始错误信息不上屏，只写插件日志。

## 九、注意事项与坑

1. **只对「非用户主动」中断报警**：`aborted` 且原因 `user` ⇒ 静默（`interruption.ts:95`）。
2. **默认出口只播「重要/高危」**：把某类事件等级降到「普通/提示」等于静音。SPEC 记录的原始需求
   「工具报错=普通」照做会无声，因此实现改判为「重要」（`interruption.ts:8-10`）。
3. **报警出口是本插件自己的通道**，不依赖任何第三方插件；宿主只过门控，客户端只播与 ack。
4. **双保险防重播**：宿主按 `kind:sessionId:turn` 去重；客户端同一 `id` 最多播 3 次且超限仍 ack。
5. **`apiKeyEnv` 只接受合法环境变量名**：换 key 是换环境变量/凭据引用，不是把 key 写进配置。
6. **时间相关都看 `tzOffsetMin`**：当日花费与闲时折扣以该偏移计算，与机器时区不一致时跨天/闲时判定会偏。
7. **`apply` 内部整体兜底**：初始化异常只记 `apply failed; plugin disabled for this load`，
   不允许异常冒泡导致 dsh web 启动失败（`src/index.ts:121-128`）。
8. **客户端需刷新页面**：客户端半改动要重新 `tsdown` 后刷新浏览器（Ctrl+F5）才生效。
9. **弹窗数据源**：运行中列表来自既有客户端快照 `useSessions`（`SessionListState`）与 `useWorkspaces`（`WorkspaceSnapshot`）；
   upcoming 只来自**可选** Client Remote `ctx.get('remote.schedule')` → `.catalog()`（`inject` 仍是 `['slots','connection']`，不新增 `@Remote`/HTTP/push/持久化/依赖）。
   加新数据口径先改对应叶子（`src/lib/queue-overview.ts` / `src/lib/upcoming-schedules.ts`）与单测，客户端不要另抄一份文案/口径。
10. **「排队任务数」只算 `inbox['next-turn']`**：`next-step` 是本轮内注入输入，不计；口径与 DSH 输入区队列语义一致，只读队列、不改队列。
11. **空态/动态队列的 E2E 用同形快照**：真实界面在用户有运行中会话时无法安全制造「全局空」；确定性组件 E2E 用真实构建产物 + 受控快照验证，
    真机冒烟只读验证真实数据路径。`scripts/e2e-queue-overview.mjs` 依赖 `PW_PATH`/`DSH_CHECKOUT`（`--live` 另需 `DSH_AUTH_HELPER`）。
12. **弹窗常驻语义（v0.3.1 用户指令）**：只有点击状态栏触发器能开关；点击其它位置与按 Esc 都不关闭；不注册任何 document 级关闭监听。
    唯一的非点击关闭是侧栏切到窄轨（触发器消失）。改交互要同步改 SPEC §4.2.2、接线门禁 W5、E2E H9–H11/L6–L7。
13. **徽标文案（v0.3.2 用户指令）**：行尾 `queued === 0` 显示「运行中」，`queued > 0` 显示「排队 N」，由叶子 `queuedTextOf` 唯一给出；
    `aria-label` 同分支。改文案要同步改 `queue-overview.ts`、单测 Q8、E2E H15/L3（不要只改客户端字符串）。
14. **upcoming 文案/口径（v0.4.0 用户已确认）**：标题「即将执行」/ 加载「正在读取定时任务…」/ 失败「定时任务暂不可用」/ 空态「暂无 10 分钟内即将执行的任务」，
    窗口 600000ms、仅 `status==='active'` 且 `0 < dueAt-now <= 600000`、`dueAt→title→id` 排序、倒计时向上取整 `mm:ss`；改任一口径先改 `src/lib/upcoming-schedules.ts` + `test/upcoming-schedules.test.mjs`，
    客户端不得硬编码文案（`upcoming-wiring` U9a 门禁）。无 `remote.schedule` 来源按空态；`ok:false`/value 非数组/异常 → 仅区块内「定时任务暂不可用」。
15. **弹窗高度/滚动布局（v0.4.0 + 修复轮 F1–F3）**：`maxHeight = min(75vh, 100dvh-32px, 锚点可用空间)`；panel `flex column + overflow hidden` 自身不滚；
    标题栏 `flex:0 0 auto`；运行中滚动区 `flex:1 1 auto; min-height:0; overflow-y:auto`；upcoming 区块 **`flex:0 0 auto`**（计划字面 `0 1 auto` 在 400 行运行中数据下会被按比例压到 28px，列表仅 7px；
    实测改 `0 0 auto` 后区块 160、列表 138/560 可滚）、**`max-height: min(160px, 35vh, max(50px, calc(100dvh - 186px)))`**、其列表 `flex:1 1 auto; min-height:0; overflow-y:auto`；
    窄屏宽 `min(288, max(0, vw-16))`（不要复用 `Math.max(160, vw-16)`，<176px 会溢出）。
    **翻向阈值 `QUEUE_OVERVIEW_MIN_ABOVE = 240`**（≥ 弹窗最小内容高约 238；锚点上方空间 <240 且下方更宽裕 → 向下展开），不要把阈值调回 160；
    **最小支持视口高度 190px（底部触发器；<190 不保证）**，该下限由 `max(50px, 100dvh-186px)` 与 `MIN_ABOVE=240` 共同保证；极端「上下空间都 < 约 238px」仍可能裁切（见 SPEC §4.2.4）。
    `<190px` 实测：180px 无可见裁切但运行中=0、底部 padding 被占约 7–8px（内容盒溢出同值）；可见裁切约 ≤177px（320×176 起约 1px；170 裁约 6–7px；160 裁约 16–17px）。
    改布局要同步 `queue-overview-wiring` W6/W7/W8/W9、`upcoming-wiring` U9f/U9g/U9j 与 E2E H16/H20/H25–H27 + 极小视口/锚点用例。
16. **单一 1s 时钟（v0.4.0 起，例外于旧「弹窗无 setInterval」）**：只允许 `UpcomingSchedules` 内一个 `setInterval(..., 1000)`（全行共享 `now`，`formatCountdown(dueAt - now)`），
    不按行建 timer；关闭即 clearInterval + 释放 `schedule/changed`/`connection/reset` 两个订阅，且不读 `catalog`。`client-shape` 仍禁止旧的 1s 状态轮询与 `tick` 写法。
17. **刷新与竞态**：`schedule/changed` 只在宿主通知到达时刷新；未送达/断线时新任务可能延迟到下次重开或 `connection/reset`。刷新期间保留旧快照（不闪 loading），
    每次 read 带请求序号、卸载标记丢弃过期响应；失败仅区块内降级，运行中区块不受影响（E2E H21）。
18. **真机 `remote.schedule` 实测（2026-12-30）**：live 在 3090 只读验证到真实 imminent 任务（含一次性 + 周期；多次运行为 1–3 条，随任务到期变化），`ctx.get('remote.schedule')` 与 `remote.$on` 路径可用；
    `ctx.get('remote')` 事件总线若未来不可读，只影响实时刷新时机，不影响打开时读取。
19. **类型检查（修复轮 F5）**：`npm run typecheck` = 本地 tsc 先 `tsconfig.json`（host，`exclude: src/client`）再 `tsconfig.client.json`（client：`include: src/client`、`jsx: react`、`noEmit`，会带出被 import 的 `src/lib`）。
    需先 `npm run build`/`scripts/build.ps1` 建好 `node_modules/typescript`、`@types/react`、`@types/react-dom` 链接；本地 tsc 是 checkout 的 **6.0.3**（package.json 声明 `^5.9.0`，存在版本偏差但 host+client 均 exit 0）。

## 十、依赖与许可

- peerDependencies：`cordis`、`schemastery`、`@deepseek-ai/dsh-tools`、`@deepseek-ai/dsh-llm`、
  `@deepseek-ai/dsh-client-ui-slots`、`@deepseek-ai/dsh-client-ui-sidebar`、`react`、`react-dom`。
- 许可：MITNC-1.0（MIT + NO CLAUDE License；源可用、非 OSI 开源；全文见仓库根 [LICENSE](../LICENSE)；`package.json` 为 `SEE LICENSE IN LICENSE`）；**禁止 Claude 进行任何基础的引用或修改**。
