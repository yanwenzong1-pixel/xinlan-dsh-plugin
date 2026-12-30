# dsh-dialogue-alert-message 增量升级：弹窗 75vh + 「即将执行」区块

- 日期：2026-12-30
- 目标插件：`<repo>\dsh-dialogue-alert-message`
- 模式：Ponytail full（先读懂、复用现有叶子/样式令牌，最短可行 diff，不新增依赖/抽象/主题色）
- 交付顺序：原子步骤 → 验收场景 → 单元测试 → 实现代码 → 风险清单
- 本轮证据目录：`<repo>\docs\dialogue-alert-upcoming-20261230`

## 0. 事实核验与已确认口径

现有实现（v0.3.2）：
- 弹窗只有「标题栏 `运行中会话` + 内容列表」，无底部操作区/按钮（SPEC §4.2.5 明确弹窗内无可点击动作）；标题栏是 `src/client/index.ts` 的 `QueueOverviewSurface` 内联样式（12px/600，secondary 色）；工作区分组名是 11px/600。
- 弹窗尺寸：`position:fixed`、宽 288（视口更窄时 `Math.max(160, vw-16)`，视口 <176px 会溢出）、`max-height = min(320, 锚点上方/下方可用空间)`、面板自身 `overflow-y:auto`、`min-height 96`、圆角 12、内边距 10、margin 8、z-index 300。
- 数据面：现有 cron/schedule 注册表通过 Client Remote `schedule/catalog` 暴露（`ctx.remote.schedule.catalog()`，ui-schedule 已用），返回 `ScheduleCatalogEntry[]`：`id`、`kind`、`title`、`scheduledAt`（下一次触发的绝对 UTC 时间；周期任务为下一次 occurrence）、`status: 'active' | 'inactive'`、`sessionId`、`lastDelivery?`。`schedule/list` 必须带 `sessionId`，不适用跨会话；`schedule/catalog` 已跨所有会话，无需新增 `@Remote`/HTTP/push/持久化。变更事件：`schedule/changed`（`ctx.remote.$on`），重连失效：`connection/reset`（`ctx.on`）。
- 现有插件 Client `inject = ['slots','connection']`；**不得**把 `remote.schedule` 加成必需 inject（schedule 未装配时会让整插件不启动，回归既有功能）。用 Cordis `ctx.get('remote.schedule')` 惰性可选读取，缺失 → 空态。
- 现有测试基线（2026-12-30 实测）：`node --test` 91/91；`scripts/e2e-queue-overview.mjs`（A 部分）19/19；构建环境 `DSH_CHECKOUT=<repo>`、`PW_PATH=<repo>/node_modules/.pnpm/node_modules/playwright/index.js`；live 另需 `DSH_AUTH_HELPER`（`<sibling-repo>\scripts\lib\dsh-auth-cookie.mjs`）且 `DSH_HOME` 已指向 staging-home。

用户已确认（2026-12-30）：
1. **不新增底部操作区**；标题栏固定，「即将执行」在「运行中会话」列表下方、弹窗最下方；SPEC 的只读/无按钮语义不变。
2. 「即将执行」标题与「运行中会话」**顶层标题同款**（12px/600、同色/同间距）；现有「运行中会话」文案不变。
3. 定时任务范围：**全部类型**（一次性 `at/after` + 周期 `every/daily/weekly/cron` 的下一次 `scheduledAt`）；`status === 'active'` 且 `dueAt > now` 且 `dueAt - now <= 600000`。
4. 文案：加载「正在读取定时任务…」；失败「定时任务暂不可用」；空态「暂无 10 分钟内即将执行的任务」；无 schedule 来源按空态处理。
5. 倒计时向上取整（剩余 0.4s 显示 `00:01`，到 dueAt 才移除）。
6. 空态/加载/错误态占位高度 = 1 行任务高（28px）；有任务按行增长至区块上限后内部滚动。

## 1. 原子步骤（最小、可独立验证）

> TDD 顺序：每个行为先补测试并运行确认 RED，再写实现转 GREEN；禁止跳过测试直接写业务代码。每步完成即跑对应测试。

- **S0 基线冻结（Lead 已完成）**：记录 91/91 单测、E2E 19/19、typecheck 现状；确认构建/真机环境变量与本计划 §0。
- **S1 纯函数叶子契约 + 单测（RED→GREEN）**
  - 新增零依赖叶子 `src/lib/upcoming-schedules.ts`。
  - 先写 `test/upcoming-schedules.test.mjs`（覆盖 §3 U1–U8），确认 RED；再实现；再 GREEN/重构。
  - 叶子导出（名称以最终实现为准，但语义固定）：
    - 常量 `UPCOMING_TITLE='即将执行'`、`UPCOMING_EMPTY_TEXT='暂无 10 分钟内即将执行的任务'`、`UPCOMING_LOADING_TEXT='正在读取定时任务…'`、`UPCOMING_ERROR_TEXT='定时任务暂不可用'`、`UPCOMING_WINDOW_MS=600000`。
    - `buildUpcomingSchedules({ entries, now })`：过滤 `status==='active'`、合法 `scheduledAt`、`dueAt > now`、`dueAt - now <= UPCOMING_WINDOW_MS`；按 `dueAt` 升序 → `title` 升序 → `id` 升序；返回 `{id,title,dueAt}[]`；输入不修改。
    - `formatCountdown(remainingMs)`：向上取整到秒，`mm:ss`，非正/非法 → `00:00`。
    - `parseScheduleCatalog(result)`：`{ok:true,value:数组}` → `{ok:true,entries}`；其余（`ok:false`、`value` 非数组、非对象）→ `{ok:false}`。
  - 防御：`entries` 非数组 → `[]`；`now` 非有限数 → `[]`；条目非对象/缺 `id`/`id` 非非空字符串/`scheduledAt` 非字符串或 `Date.parse` 非有限 → 跳过；`title` 非字符串/trim 后为空 → 回退 `id`；`id` 重复去重（保留首个合法条目）；名字用 `title`；不推断时区（`Date.parse` 解析 RFC3339 绝对时间）。
  - 可独立验证：`node --test test/upcoming-schedules.test.mjs` 全绿；`node --test` 不回归。
- **S2 客户端数据源接线 + 布局/区块骨架（RED→GREEN）**
  - 在 `apply(ctx)` 内用 `ctx.get('remote.schedule')` 惰性构造只读 `scheduleSource`（不新增必需 inject），通过 wrapper/传参送到弹窗（关闭时不读）。
  - `scheduleSource.read()`：`service` 缺失或无 `catalog` → `{status:'absent'}`；`await service.catalog()` → `parseScheduleCatalog`；异常/`ok:false`/value 非数组 → `{status:'error'}`。
  - `scheduleSource` 订阅：`ctx.get('remote')?.$on('schedule/changed', reload)` 与 `ctx.on('connection/reset', reload)`；全部 try/catch，失败降级不抛。
  - 新增 `UpcomingSchedules` 组件（仅在弹窗打开时挂载）：
    - 挂载时 `read()`；刷新时保留上一次快照，不闪 loading；首次未就绪显示 loading；`absent` → 空态；`error` → 区块内错误态；成功 → `buildUpcomingSchedules` + `formatCountdown`。
    - 一个 `setInterval(..., 1000)` 作为唯一时钟源（全行共享），cleanup 清除；不按行建定时器；关闭即卸载（零 timer/零订阅/零请求）。
    - 卸载时释放两个订阅；每次 read 用序号/取消标记防过期响应回写。
  - 先更新/新增接线门禁 `test/upcoming-wiring.test.mjs`，并同步修正既有 `test/queue-overview-wiring.test.mjs` 中与新行为冲突的断言（只改必要项，不削弱只读/零订阅/唯一开关等既有断言）。RED 后实现，GREEN。
  - 可独立验证：`node --test test/queue-overview-wiring.test.mjs test/upcoming-wiring.test.mjs` 全绿；`npm run build:client` 成功。
- **S3 弹窗高度/滚动/窄屏布局（RED→GREEN）**
  - 高度：`maxHeight = min(75vh, 100dvh - 32px, 锚点可用空间)` 的等价数值/安全写法；去掉 320 上限与 96 下限造成的不可容纳；保留圆角 12、内边距 10、边框、z-index、固定定位与上下安全留白。
  - 结构：panel `display:flex; flex-direction:column; overflow:hidden`；标题栏 `flex:0 0 auto`；运行中列表滚动区 `flex:1 1 auto; min-height:0; overflow-y:auto`；即将执行区块 `flex:0 1 auto; min-height:0; overflow:hidden; max-height:min(160px,35vh)`，其列表 `flex:1 1 auto; min-height:0; overflow-y:auto`；panel 自身不再 `overflow-y:auto`（避免嵌套/双滚动条）。
  - 宽度：`width = min(288, max(0, vw - 16))`，窄屏夹紧不再溢出；`left` 夹在 8px 边距内。
  - 先补 E2E 布局场景断言（标准 1400×900、窄/小 360×480 与 320×400），RED 后实现。
  - 可独立验证：确定性 E2E 布局项全绿；`document.documentElement.scrollHeight <= innerHeight`；panel rect 在视口内；标题栏可见。
- **S4 「即将执行」区块 UI（RED→GREEN）**
  - 位置：运行中列表之后、弹窗最下；标题 `data-dsh-upcoming-title`，样式与 `运行中会话` 顶层标题一致（复用同一 `sectionHeadingStyle` 令牌）；标题文案来自叶子常量。
  - 状态节点：`data-dsh-upcoming-state="loading|error|empty"`、`role="status"`，高 28px；空态文案固定。空态/加载/错误不改变区块占位高（28px）。
  - 行：`data-dsh-upcoming-row="<id>"`、`data-dsh-upcoming-due="<scheduledAt>"`；只含左右两列：左列名称（`flex:1 1 auto; min-width:0; nowrap; ellipsis`，`title` = 全名），右列倒计时（`data-dsh-upcoming-countdown`，`flex:0 0 auto; text-align:right; font-variant-numeric:tabular-nums; nowrap`）；行样式复用既有行令牌（高 28、左右 8、圆角 8、gap 8、12px/18px、主题 token，不新增主题色）；行不可点击、无按钮/链接。
  - 行 key 用 `id`；到达 `dueAt` 时本地 `now` 已使该行被过滤而消失，客户端不执行任何动作。
  - 区块 `data-dsh-upcoming="section"`；列表 `data-dsh-upcoming-list`。
  - 先补 E2E 场景（排序/过滤/截断/倒计时递减/到期移除/空态/错误隔离/加载/无来源）与接线断言，RED 后实现。
  - 可独立验证：E2E A 部分新增项 + 原 19 项（按新规格修订）全绿。
- **S5 既有行为回归与测试修订**
  - `queue-overview-wiring.test.mjs` 仅修订：新增常量导入、`maxHeight`/`overflowY` 结构断言、允许 upcoming 组件的单一 1s timer；保持 W3/W4/W5/W8 的只读/唯一开关/无按钮/无外部关闭监听等断言。
  - E2E 修订：H16 的 `<=320` 改为 75vh 安全上限且滚动断言改为运行中列表滚动区；H7/H8 的零轮询断言仍按 hook/fetch 计数；新增 upcoming 断言；保留 H9–H11/H17 等常驻与紧凑图标行为。
  - 可独立验证：`node --test` 全绿（原 91 例不回归 + 新增例 + 更新例）；E2E 全绿。
- **S6 文档与版本**
  - 更新 `SPEC.md`（§2.2/§4.2.3/§4.2.4/§4.2.5/§5/§6/§7）、`README.md`（能力/构建测试计数/注意事项）、`package.json`（version `0.3.2` → `0.4.0`，description 追加本次能力）。
  - 说明弹窗不再「无 timer」：新增区块单一 1s 时钟；数据仅 `schedule/catalog` 只读；不新增 `@Remote`/HTTP/push/持久化。
- **S7 全量验证与证据**
  - `npm run typecheck`
  - `node --test`（记录总数）
  - `node integration-check.mjs`
  - `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build.ps1`（或 `npm run build`，`DSH_CHECKOUT` 指向 repo）
  - `node scripts/e2e-queue-overview.mjs`（确定性 A 部分）
  - 真机只读冒烟 `node scripts/e2e-queue-overview.mjs --live`（若环境允许；不创建/删除/修改任何定时任务）
  - 保存输出摘要到 `docs/dialogue-alert-upcoming-20261230/`；Lead 独立复核 diff 与验收。

## 2. 业务关键验收场景

| 编号 | 场景 | 判定 |
|---|---|---|
| A1 | 标准 1400×900、400 运行中 + 多条即将执行 | 弹窗高度约 75vh（≤ min(75vh, 100dvh-32) 且不超过锚点可用空间）；标题栏始终可见；运行中列表内部滚动；即将执行列表有自己的上限并内部滚动；panel 无自身滚动；无全页滚动/裁切 |
| A2 | 小视口 360×480、窄屏 320×400 | 弹窗宽 ≤ vw-16 且左右 ≥0、整体在视口内；高度回退到可容纳值；标题栏可见；无全页滚动/横向溢出/裁切 |
| A3 | 跨会话定时任务 | 无论当前选中会话，合并 `schedule/catalog` 全量；只显示 active 且 `0 < dueAt-now <= 10min`；已到期/禁用/取消/删除不显示；按 dueAt 升序、同 dueAt 按名称、再按 id 稳定排序 |
| A4 | 行与倒计时 | 每行两列：左名称（超长省略 + title 全名）、右倒计时（右对齐、tabular-nums）；单一 1s 时钟；倒计时递减；到 dueAt 行自动消失；无每行 timer |
| A5 | 空/加载/失败/无来源 | 空态固定文案且占位 28px；首次加载显示加载文案；失败仅区块内显示失败文案、运行中区块与弹窗仍可用；无 schedule 来源显示空态；刷新期间保留上次快照不闪空；无未捕获异常 |
| A6 | 既有行为零回归 | 触发器唯一开关（点外/Esc 不关）、切窄轨关闭、打开时 title 移除、aria 正确、紧凑图标可开、分组/排队徽标/空/加载/错误态、portal/视口定位、只读无按钮、关闭态零订阅/零请求/零 timer |
| A7 | 纯只读 | 不新增持久 Session 事件/存储/状态写入/任务执行；不新增 `@Remote`/HTTP 路由/push topic；只调用既有 `schedule/catalog` 读与事件订阅；不调用 schedule delete/update/create |
| A8 | 工程门禁 | typecheck、构建、`node --test`、`integration-check.mjs`、确定性 E2E 全部通过；产物 `lib/client.js` 含新文案/区块；live 只读冒烟（如可用）通过 |

## 3. 单元测试清单（`test/upcoming-schedules.test.mjs`）

- **U1 窗口过滤**：`dueAt` 为 `now-1`、`now`、`now+1`、`now+600000`、`now+600001` → 仅 `now+1`、`now+600000`。
- **U2 状态过滤**：`active` 纳入；`inactive`、`status` 缺失、非字符串、其他值排除；未知/缺失 `kind` 但字段合法的 active 条目按有效条目处理（不因 kind 丢数据）。
- **U3 排序稳定性**：乱序输入 → 输出按 dueAt 升序；同 dueAt 按 title 升序；同 dueAt+title 按 id 升序；多次调用/改变输入顺序结果一致。
- **U4 倒计时**：`600000→10:00`、`599999→10:00`、`59000→00:59`、`60000→01:00`、`59999→01:00`、`1500→00:02`、`1000→00:01`、`999→00:01`、`1→00:01`、`0→00:00`、`-1→00:00`、`NaN/Infinity→00:00`。
- **U5 边界**：`dueAt-now === 600000` 纳入；`600001` 排除；`dueAt===now` 排除；`dueAt<now` 排除。
- **U6 绝对时间/时区**：同一 UTC 瞬间用 `Z` / `+08:00` / 本地格式表示时，`dueAt` 数值一致；不推断时区；非法日期（空串、`not-a-date`、非字符串）跳过。
- **U7 坏数据防御**：`entries` 非数组/null/undefined；条目 null/原始值/数组；缺 id、空 id、非字符串 id；缺 title → 回退 id；`scheduledAt` 非字符串/非法；重复 id 去重（首个合法保留）；`now` 非有限 → `[]`；不抛错、无 `NaN`。
- **U8 `parseScheduleCatalog`**：`{ok:true,value:[...]}` 通过；`{ok:false}`、`{ok:true,value:null}`、`{ok:true,value:{}}`、`undefined`、`null` → 失败；不修改输入。
- **U9（接线门禁，可放在 `test/upcoming-wiring.test.mjs`）**：Client 必须从叶子导入常量与 `buildUpcomingSchedules`/`formatCountdown`/`parseScheduleCatalog`，不硬编码文案；只通过 `ctx.get('remote.schedule')` + `catalog()` 读取；不出现 `fetch(`、schedule 写方法、`@Remote`；仅 upcoming 组件一个 `setInterval(..., 1000)` 且 cleanup 清除；行无 onClick；标题/行样式复用既有 token；打开才挂载、关闭不读。

## 4. 实现代码落点（供执行）

- 新增：`src/lib/upcoming-schedules.ts`、`test/upcoming-schedules.test.mjs`、`test/upcoming-wiring.test.mjs`
- 修改：`src/client/index.ts`（source 构造、wrapper 传参、Surface/Live 布局、`UpcomingSchedules` 组件、样式令牌复用）
- 修改：`test/queue-overview-wiring.test.mjs`、`test/client-shape.test.mjs`（仅当形状断言需同步）、`scripts/e2e-queue-overview.mjs`（H16/新增场景/真机新增只读断言）
- 文档：`SPEC.md`、`README.md`、`package.json`（version/description）
- 重新构建产物：`lib/client.js`（及其 map）；宿主半若未改则 `lib/index.js` 不变
- 不改：`src/index.ts` 宿主逻辑、既有数据/报警/余额能力、其他插件、非必要抽象/依赖

## 5. 关键实现约束（避免踩坑）

1. **不新增必需 inject**：`inject` 保持 `['slots','connection']`；`ctx.get` 惰性读取，schedule 不存在也不影响既有功能。
2. **只读**：不调用 `remote.schedule.delete/update/create`，不写 session/storage；不新增路由；不触发任务执行。
3. **单时钟**：只允许 `UpcomingSchedules` 内一个 `setInterval(...,1000)`；`now` 用 `Date.now()`；每行倒计时由同一 `now` 派生。
4. **到期移除**：过滤函数每 tick 用最新 `now` 重算；`dueAt <= now` 即不在列表；不要调用宿主取消/删除。
5. **保留快照**：refresh 时保留旧 entries，成功替换；失败/ absent 只在区块内切换状态，不影响运行中区块。
6. **防竞态**：read 响应带请求序号，卸载/新请求后旧响应丢弃。
7. **布局**：panel 不滚动；标题栏固定；两个列表区各自滚动；`min-height:0` 是 flex 子项能滚动的关键；窄屏宽度不再用 `Math.max(160, vw-16)`（<176px 会溢出）。
8. **样式**：仅用既有 `--dsw-alias-*` token 与现有字体/圆角/行距；不新增主题色；标题/行样式抽成共享常量，避免两处漂移。
9. **测试不得弱化**：既有的只读、唯一开关、常驻、无按钮、关闭态零订阅断言全部保留；只按新需求修订必要断言。
10. **真机只读**：`--live` 冒烟只点开/关闭弹窗、读取 DOM，不创建/编辑/删除定时任务、不发送消息。

## 6. 风险清单（初始，完成后再复核）

- **R1 可选 Remote 读取的运行时行为**：`ctx.get('remote.schedule')` 依赖 Cordis 可选 get 与 remote namespace 已挂载；若真实客户端里不存在/抛错，代码落空态（空态不报错），但真机将看不到任务。以 live 只读冒烟验证；若失败不改必需 inject，改读取路径前先回报。
- **R2 事件刷新时机**：`schedule/changed` 仅在宿主发出通知时触发；若事件未送达（interaction 限制/断线），仅靠打开时读取与 `connection/reset`，期间新增任务可能延迟到下次重开才出现；due 到期仍由本地时钟及时移除。属可接受的轻量降级，记录在 SPEC。
- **R3 高度/锚点取舍**：75vh 是上限，不是固定高度；内容少时弹窗更矮；锚点可用空间不足时（极小视口/触发器贴近顶部）低于 75vh；标准 1400×900 才应达到约 75%。
- **R4 计时器漂移**：`setInterval(1000)` 不保证毫秒级对齐；向上取整避免提前归零，行在 dueAt 后 ≤1s 内消失；不引入逐行 timer/高频轮询。
- **R5 空态→有任务的高度增长**：空态固定 28px 不跳动；首次出现多条任务会增长到上限，属需求预期（已选方案），不视为回归。
- **R6 同步测试耦合**：Wiring/E2E 依赖源码标记与既有选择器；修订时若误删旧断言会掩盖回归；需 verifier 独立检查 diff 并保留原测试意图。
- **R7 数据口径**：`scheduledAt` 是宿主下一触发时间；周期任务到期后宿主会推进到下一 occurrence，客户端刷新后可能出现同一任务以新 `scheduledAt` 再次出现，属正确行为；`lastDelivery` 不参与过滤。
- **R8 规模**：每 tick 对当前窗口内条目排序/过滤；预期任务量小，不做虚拟列表；若未来上千定时任务需在 leaf 层加缓存/下推，暂不预建抽象。
- **R9 构建/真机步骤**：构建需要 `DSH_CHECKOUT` 且会重建 junction；live 需要 auth helper；如 live 环境不可用，必须明确记录未验证项，不得用确定性 E2E 冒充真机。
