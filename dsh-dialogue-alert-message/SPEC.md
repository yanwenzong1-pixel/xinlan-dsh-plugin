# SPEC — @dsh-external/dsh-dialogue-alert-message

> 依据根目录 `plugin-design-spec-template.md` 填充；本插件为**被动状态栏工具形态**（无主循环、无窗口/画布交互），
> 模板中不适用章节（主循环 §5、模型调用 §6、外部采集 §9、窗口吸附 §10.8、右键菜单 §10.9）标记为「不适用」。

| 项 | 值 |
|---|---|
| 插件名 | `dsh-dialogue-alert-message`（对话状态提醒 + DeepSeek 用量统计） |
| 形态 | hybrid（Host 事件监听 + Client 状态栏；无 timer 主循环，仅低频余额刷新计时器） |
| 依赖运行面 | Host：`webServer`/`sessions`/`llm`（`llm/stream` 钩子记录模型）；可选 `typertGateway`（`ctx.get()` 惰性读取，缺失只关闭 514 push，不影响其余能力）；Client：`slots`（`sidebar.footer.action`）、`connection`（514 push 订阅） |
| 默认模型 | 不调用 LLM（纯被动监听；模型仅作计价 key，来源为 `llm/stream` 钩子捕获） |
| 缓存目录 | `~/.dsh/dsh-dialogue-alert-message/`（stats.json） |
| 装配方式 | profile bundle（`cordis.patch.yml` 自装配） |

## 1. 概述

监听 DSH session 事件流：完成/失败轮次播放提示音（原有能力），并按 DeepSeek 官方价目
折算当日消耗、累计对话轮次、查询账户余额，统一经 `/api/usage` 供侧边栏状态栏展示。

## 2. 数据模型

- 用量事件：`assistant/message.usage`（`TokenUsage`：inputTokens 未命中输入 / cacheReadTokens 命中 /
  outputTokens 输出；DeepSeek 无 cacheWrite，未命中即写入价）。
- 持久化 `stats.json`：`{version:1, day, dialogueCount, todayCost, recentKeys[≤1024], updatedAt, balance, balanceAt}`；
  损坏/缺字段 → `loadState`/`loadBalance` 回退默认并重建（不抛错）。
- 统一接口数据：`{dialogueCount, todayCost, balance|null, updatedAt}`（`sanitizeOverview` 杜绝非有限数上屏）。

## 3. RPC 协议

| 方法 | 路径 | 返回 |
|---|---|---|
| GET | `/@dsh-external/dsh-dialogue-alert-message/api/usage` | `{ok, data:{dialogueCount, todayCost, balance, updatedAt}}`（getUsageOverview 一次性返回） |
| GET | `/@dsh-external/dsh-dialogue-alert-message/api/status` | `{ok, counts, lastEvent}`（兼容，未变更） |

## 4. Client UI

- 挂载：`sidebar.footer.action`（order 10）；折叠态图标按钮（原语义：点击展开侧边栏）。
- 宽态文本精确格式：`对话: {N}，余额: {Y.YY}元`（v0.2.2 起去掉「当日: {X.XX}元」）；
  文案由纯函数 `statusTextOf`（`src/lib/usage-stats.ts`）唯一给出，单测钉住三态与负面断言；
  `font-variant-numeric: tabular-nums`；缺失态 `--` 占位；禁止 `undefined/NaN/null/原始错误`。
- 数据通道（v0.2.4）：宿主按 514 push 以 `publishGlobal` 推送 `dsh-dialogue-alert-message/{status,usage,alarm}`
  三个 host-global topic（无用户维度、无身份 token）；客户端用 `ctx.connection.subscribe` 订阅，并保留
  **45s 低频 HTTP 兜底**；首拉失败按 0/1/3/10s 退避重试。push 不可用（网关未装配/hub 未挂载）时
  行为与旧版一致：HTTP 兜底 + `--` 占位，不影响页面。不新增窗口/菜单/按钮（交互语义零变更）。
- **空间自适应（v0.2.3）**：`sidebar.footer.action` 是共享行（DSH 内置 Cordis 行根节点
  `flex:0 0 auto; width:100%` 会占满整行）。实测可用宽度 `availableForText(rowWidth, usedBySiblings)`
  —— **始终先扣掉自身 12px 占位**，以消除「自己已展开 → 挤小同行 → 看起来还有空间」的自我循环 ——
  小于文案所需宽度时渲染 12px 紧凑图标（完整数据在 `title`/`aria-label`），空间恢复自动回到全文；
  `ResizeObserver` 观察该行与同行各占位者（`display: contents` 包装层需展平后再算占用）。

## 5. 容错

- 余额查询全程异步非阻塞；超时（`balanceTimeoutMs`）/网络失败/401/限流 → 保留上次成功缓存值 +
  `ctx.logger.warn`；并发在途互斥 + 最小间隔节流。
- `apply` 内 try-catch，异常不冒泡；事件回调整体 try-catch；持久化失败仅日志。
- 生命周期：计时器/事件监听全部经 `ctx.effect` / `ctx.on`（global）注册，卸载自动清理；释放前落盘。

## 6. 验收标准

- [ ] `node --test test/` 全绿（当前 74 例：用量统计/状态栏文案/底部空间判定/中断分类/报警回放/宿主链路/产物形状/loader 隔离拓扑回归）
- [ ] `dev_reload_package` 后 fiber active，`/api/usage` 返回 `{ok:true,data:{...}}`
- [ ] `/api/status` 行为不变
- [ ] 浏览器硬刷新（Ctrl+F5）后状态栏显示精确文案、数字 tabular-nums、余额失败时 `--`
- [ ] 跨日/重启：当日消耗清零、累计次数与缓存余额恢复（人工确认项）

## 7. 变更记录

| 日期 | 版本 | 变更 |
|---|---|---|
| 2026-10-25 | v0.2.4 | **修「http 换长链后余额数字消失」**：根因是宿主以 isolate fiber 装载插件，旧代码直读未 inject 的 `typertGateway` 抛 `cannot get property "typertGateway" without inject`，异常被 `apply` 兜底 catch 吞掉 ⇒ 推送之后的 5 条 Web API 路由与余额刷新定时器全部没有注册（客户端只剩 404，状态栏停在 `--`）。修复：gateway 改用 `ctx.get()` 惰性可选读取（网关/推送中心晚到自动接上）；publish 失败不提交变化签名、下个 tick 重试；整个推送块独立 try/catch，推送不可用绝不影响 Web API/余额/报警。客户端增加首拉 0/1/3/10s 退避重试；新增「loader 隔离拓扑」运行时回归用例（`test/host-loader-topology.test.mjs`）与产物形状断言 |
| 2026-10-25 | v0.2.3-push | 514-ad2b 长连接改造：状态/用量/报警改由宿主 `publishGlobal` 推送、客户端 `ctx.connection.subscribe` 消费，1s 轮询降为 45s 兜底（余额数字消失即发生在本轮之后） |
| 2026-10-14 | v0.2.3 | **状态栏按可用宽度自适应（用户指令）**：修「DSH 内置 Cordis 行占满 footer 行 ⇒ 本插件被压成 `width:0`、文案只剩残条（真机：clientWidth 20 / scrollWidth 169）」。实测可用宽度不足即降级为 12px 紧凑图标（完整数据进 `title`/`aria-label`），并始终为自身预留 12px 占位以免反过来挤压同行；`ResizeObserver` 观察该行与同行占位者，空间恢复自动还原全文。新增纯函数 `availableForText`/`shouldCompact` + 7 例单测 |
| 2026-10-11 | v0.2.2 | **状态栏去掉「当日: {X.XX}元」（用户指令）**：宽态/占位态文案改由纯函数 `statusTextOf` 唯一给出 + 单测钉住（含「任何输入都不含当日」的负面断言）；`todayCost` 的采集/持久化/`/api/usage` 输出全部保留，仅不再上屏 |
| 2026-09-05 | v0.2.1 | **自包含化（用户指令）**：移除全部 alert-hub 对接——发声仅经本插件内部队列 `/api/alarm` → 客户端 WebAudio（音色/音量/时长按等级），本插件不与任何其他插件交互；alarm.log/门控/去重/结构化日志不变；同步回滚 xllh-alert-hub（恢复仅高危发声，见其 v0.3.13） |
| 2026-09-05 | v0.2.0 | 强制中断报警：中断原因枚举（tool-error/forced-cancel/session-evicted/host-restart，注册式扩展）+ 归一化分类（turn/end、恢复种子、销毁开放轮）+ 幂等去重（持久化）+ 门控（总开关/全静音/等级过滤/免打扰，clamp+持久化+即时生效 + `/api/alarm-settings`）+ 内部通知 `/api/alarm` + 客户端音色播放/ack + 结构化报警日志（alarm.log JSONL）；客户端错误音移除（用户主动取消静默）；映射纯函数单测 + 集成场景 4/5 |
| 2026-09-03 | v0.1.1 | 状态栏文案缩写：`对话: {N}，当日: {X.XX}元，余额: {Y.YY}元`（半角冒号+空格；数据源/占位态/样式不变） |
| 2026-09-05 | v0.1.0 | 新增 DeepSeek 用量统计：余额查询（凭据 seam + 官方余额接口）、当日消耗插件侧累计（官方价目表 + 高峰/空闲因子 + 模型归属 llm/stream 钩子）、顶层会话完成轮幂等计数、stats.json 持久化 + 损坏回退、`/api/usage` 统一查询、状态栏精确文案改造（tabular-nums + 缺失态占位） |
