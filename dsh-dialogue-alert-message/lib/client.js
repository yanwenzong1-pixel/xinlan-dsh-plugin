window.__ModuleLoader__.load({
	id: "@dsh-external/dsh-dialogue-alert-message",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_dom = require("react-dom");
		//#region src/lib/usage-stats.ts
		/** 金额/次数展示：缺失一律 '--'，禁用 undefined/NaN/null 泄漏；金额两位小数。 */
		function fmtMoney2(v) {
			if (typeof v !== "number" || !Number.isFinite(v)) return "--";
			const text = v.toFixed(2);
			return text === "-0.00" ? "0.00" : text;
		}
		function fmtCount(v) {
			if (typeof v !== "number" || !Number.isFinite(v)) return "--";
			return String(Math.trunc(v));
		}
		/**
		* 侧栏状态栏文案（唯一出口，纯函数）：`对话: {N}，余额: {Y.YY}元`。
		* - `usage === null`（首次加载未完成）→ 全部 '--'；
		* - 余额未知/刷新失败 → 仅余额 '--'（`fmtMoney2` 兜底）；
		* - **v0.2.2 起不再上屏「当日: X.XX元」**（用户指令 2026-10-11）：当日消耗仍在 `/api/usage`
		*   与 `stats.json` 中保留，只是不展示。
		*/
		function statusTextOf(usage) {
			if (usage === null) return "对话: --，余额: --元";
			return `对话: ${fmtCount(usage.dialogueCount)}，余额: ${fmtMoney2(usage.balance)}元`;
		}
		/**
		* 计算「显示全文」真正可用的宽度：**始终先扣掉自己紧凑图标的占位**。
		*
		* 为什么必须扣：`free` 若按当前布局直接算，会出现自我循环 —— 我们已展开时会把同行插件挤小
		* （真机实测：Cordis 行被挤到 87px），于是"剩余空间"看起来够，判定就一直维持展开，
		* 等于反过来挤压 DSH 自带 UI。先扣掉自己的 12px 占位，判定就与自身当前形态无关：
		* 放不下 → 收敛回紧凑图标 → 同行恢复原宽 → 判定稳定（不再互相挤压）。
		*
		* @param rowWidth 所在行的可用宽度（clientWidth）
		* @param usedBySiblings 同行其他占位者已占用的宽度合计
		*/
		function availableForText(rowWidth, usedBySiblings) {
			if (!Number.isFinite(rowWidth) || !Number.isFinite(usedBySiblings)) return NaN;
			return rowWidth - usedBySiblings - 12;
		}
		/**
		* 是否应降级为紧凑图标。
		* - 非有限值/负值（量不出来）→ 一律降级：宁可只显示图标，也不显示被裁断的残条；
		* - 已在紧凑态 → 需要 `required + FOOTER_FIT_MARGIN_PX` 才恢复全文（迟滞）；
		* - 正常态 → 空间小于 `required` 即降级。
		*/
		function shouldCompact(input) {
			const free = Number.isFinite(input?.free) ? input.free : NaN;
			const required = Number.isFinite(input?.required) ? input.required : NaN;
			if (!Number.isFinite(free) || !Number.isFinite(required) || free < 0 || required < 0) return true;
			if (input.wasCompact) return free < required + 12;
			return free < required;
		}
		/** 播放判定 + 下一个计数（纯函数）。count 为已播放次数。 */
		function replayDecision(count, max = 3) {
			const safeMax = Number.isFinite(max) && max >= 0 ? Math.floor(max) : 3;
			if (!Number.isFinite(count)) {
				if (count > 0) return {
					play: false,
					next: safeMax + 1
				};
				return {
					play: true,
					next: 1
				};
			}
			const next = (count >= 0 ? Math.floor(count) : 0) + 1;
			return {
				play: next <= safeMax,
				next
			};
		}
		//#endregion
		//#region src/lib/queue-overview.ts
		/**
		* 「运行中会话队列概览」纯折叠（零依赖叶子，客户端小弹窗与单测共用同一口径）。
		*
		* 输入是客户端**已有**的两个快照（不新增请求、不轮询）：
		*   - 会话：`useSessions` → `SessionListState`（`phase`、`byId[running/displayTitle]`、
		*     `projectionsBySession[].values.inbox`；`inbox['next-turn']` 为排队待下一轮的消息）；
		*   - 工作区：`useWorkspaces` → `WorkspaceSnapshot`（`phase`、`state`、`items[workspaceId/title/path/sessionIds]`）。
		*
		* 口径（与 SPEC「运行中会话队列概览」逐条对应）：
		*   1. 只展示**工作区 `sessionIds` 里** `running === true` 的会话；不属于任何工作区的会话不展示；
		*   2. 排队任务数 = `inbox['next-turn'].length`（`next-step` 是本轮内注入输入，不计入）；
		*   3. 按工作区顺序分组、组内按 `sessionIds` 顺序；跨工作区重复归属只算第一次出现；
		*   4. 空工作区分组不渲染；名称回退：会话 `displayTitle → title → id`，工作区 `title → 路径末段 → workspaceId`；
		*   5. 缺数据源 / 工作区数据源 error ⇒ `error`；任一 `phase === 'pending'` ⇒ `loading`；其余 ⇒ `ready`；
		*      非 `ready` 不产出可能过期的行；
		*   6. 坏数据（缺 byId、坏 inbox、非字符串 id、非布尔 running）一律保守处理，绝不抛错、绝不出现 NaN。
		*/
		const QUEUE_OVERVIEW_TITLE = "运行中会话";
		const QUEUE_OVERVIEW_LOADING_TEXT = "正在读取会话状态…";
		const QUEUE_OVERVIEW_ERROR_TEXT = "会话状态暂不可用";
		const QUEUE_OVERVIEW_EMPTY_TEXT = "暂无运行中的会话";
		const QUEUE_OVERVIEW_QUEUED_LABEL = "排队";
		/** 排队数为 0 时行尾徽标文案（v0.3.2 用户指令：不要显示「排队 0」）。 */
		const QUEUE_OVERVIEW_RUNNING_LABEL = "运行中";
		const isRecord$1 = (value) => typeof value === "object" && value !== null;
		const cleanText$1 = (value) => typeof value === "string" ? value.trim() : "";
		/** 路径末段（兼容 `/` 与 `\`，忽略末尾分隔符）；取不出返回空串。 */
		function baseNameOf(path) {
			const text = cleanText$1(path);
			if (text === "") return "";
			const normalized = text.replace(/[\\/]+$/, "");
			if (normalized === "") return "";
			const parts = normalized.split(/[\\/]/);
			return cleanText$1(parts[parts.length - 1]);
		}
		/**
		* 从 inbox 投影值读「排队任务数」：只数 `next-turn` 数组长度。
		* 任何非法输入返回 0（绝不 NaN、绝不抛错）。
		*/
		function queuedCountOf(inbox) {
			if (!isRecord$1(inbox)) return 0;
			const nextTurn = inbox["next-turn"];
			return Array.isArray(nextTurn) ? nextTurn.length : 0;
		}
		/**
		* 行尾徽标文案（v0.3.2 用户指令）：`queued > 0` → `排队 N`；`queued === 0`（含非法/负值）→ `运行中`。
		* 非法计数按 0 处理（绝不 NaN/负数）。
		*/
		function queuedTextOf(count) {
			const numeric = typeof count === "number" && Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
			return numeric > 0 ? `${QUEUE_OVERVIEW_QUEUED_LABEL} ${numeric}` : QUEUE_OVERVIEW_RUNNING_LABEL;
		}
		/**
		* 把两个已有快照折叠成小弹窗要展示的分组列表。
		* 纯函数：不读写外部状态、不发请求、不订阅；输入对象不会被修改。
		*/
		function buildQueueOverview(sources) {
			const sessionsSource = sources?.sessions;
			const workspacesSource = sources?.workspaces;
			const empty = (state) => ({
				state,
				groups: [],
				runningCount: 0,
				queuedCount: 0
			});
			if (!isRecord$1(sessionsSource) || !isRecord$1(workspacesSource)) return empty("error");
			if (workspacesSource.state === "error") return empty("error");
			if (sessionsSource.phase === "pending" || workspacesSource.phase === "pending") return empty("loading");
			const byId = isRecord$1(sessionsSource.byId) ? sessionsSource.byId : {};
			const projections = isRecord$1(sessionsSource.projectionsBySession) ? sessionsSource.projectionsBySession : {};
			const items = Array.isArray(workspacesSource.items) ? workspacesSource.items : [];
			const seen = /* @__PURE__ */ new Set();
			const groups = [];
			let runningCount = 0;
			let queuedCount = 0;
			for (const item of items) {
				if (!isRecord$1(item)) continue;
				const workspaceId = cleanText$1(item.workspaceId);
				if (workspaceId === "") continue;
				const workspaceName = cleanText$1(item.title) || baseNameOf(item.path) || workspaceId;
				const sessionIds = Array.isArray(item.sessionIds) ? item.sessionIds : [];
				const rows = [];
				for (const rawId of sessionIds) {
					if (typeof rawId !== "string") continue;
					const sessionId = rawId.trim();
					if (sessionId === "" || seen.has(sessionId)) continue;
					seen.add(sessionId);
					const summary = byId[sessionId];
					if (!isRecord$1(summary) || summary.running !== true) continue;
					const name = cleanText$1(summary.displayTitle) || cleanText$1(summary.title) || sessionId;
					const cell = projections[sessionId];
					const projectionInbox = isRecord$1(cell) && isRecord$1(cell.values) ? cell.values.inbox : void 0;
					const summaryInbox = isRecord$1(summary.projectionValues) ? summary.projectionValues.inbox : void 0;
					const queued = queuedCountOf(projectionInbox !== void 0 ? projectionInbox : summaryInbox);
					rows.push({
						sessionId,
						name,
						queued
					});
					runningCount += 1;
					queuedCount += queued;
				}
				if (rows.length > 0) groups.push({
					workspaceId,
					workspaceName,
					sessions: rows
				});
			}
			return {
				state: "ready",
				groups,
				runningCount,
				queuedCount
			};
		}
		//#endregion
		//#region src/lib/upcoming-schedules.ts
		/**
		* 「即将执行」纯折叠（零依赖叶子，客户端弹窗与单测共用同一口径）。
		*
		* 输入是 Client Remote `remote.schedule.catalog()` 的只读返回值（跨会话的全部定时任务）：
		* 每个条目含 `id`、`kind`、`title`、`scheduledAt`（下一次触发的绝对 UTC 时间，周期任务为下一次
		* occurrence）、`status: 'active' | 'inactive'`、`sessionId`、`lastDelivery?`。
		*
		* 口径（用户 2026-12-30 已确认，与 SPEC 逐条对应）：
		*   1. 全部定时任务类型（一次性 + 周期的下一次 scheduledAt）一视同仁，不按 `kind` 过滤；
		*   2. 只纳入 `status === 'active'`、`dueAt > now`、`dueAt - now <= 600000`（10 分钟）；
		*      已到期/禁用/取消/删除不显示；
		*   3. 按 `dueAt` 升序 → `title` 升序 → `id` 升序（码点比较，确定性、与 locale 无关）；
		*   4. 倒计时：向上取整到秒，`mm:ss`；非正/非法 → `00:00`；
		*   5. 坏数据一律保守跳过（非对象/缺 id/空 id/非字符串 id/坏 scheduledAt），不抛错、不出现 NaN；
		*      `title` 非字符串或 trim 后为空 → 回退 `id`；重复 `id` 只保留首个字段合法条目；
		*   6. `scheduledAt` 直接 `Date.parse`（RFC3339 绝对时间），不推断时区。
		*/
		const UPCOMING_TITLE = "即将执行";
		const UPCOMING_EMPTY_TEXT = "暂无 10 分钟内即将执行的任务";
		const UPCOMING_LOADING_TEXT = "正在读取定时任务…";
		const UPCOMING_ERROR_TEXT = "定时任务暂不可用";
		const isRecord = (value) => typeof value === "object" && value !== null;
		const cleanText = (value) => typeof value === "string" ? value.trim() : "";
		/** 确定性字符串比较（UTF-16 码点），不随运行环境 locale 漂移。 */
		const compareText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
		/**
		* 过滤 + 排序 + 去重。纯函数：不改输入、不发请求、不订阅。
		* 任何非法输入（含 `now` 非有限数、`entries` 非数组）都返回空数组。
		*/
		function buildUpcomingSchedules(sources) {
			if (!isRecord(sources)) return [];
			const now = sources.now;
			if (typeof now !== "number" || !Number.isFinite(now)) return [];
			const entries = sources.entries;
			if (!Array.isArray(entries)) return [];
			const seen = /* @__PURE__ */ new Set();
			const rows = [];
			for (const raw of entries) {
				if (!isRecord(raw)) continue;
				const id = cleanText(raw.id);
				if (id === "") continue;
				const scheduledAt = raw.scheduledAt;
				if (typeof scheduledAt !== "string") continue;
				const dueAt = Date.parse(scheduledAt);
				if (!Number.isFinite(dueAt)) continue;
				if (seen.has(id)) continue;
				seen.add(id);
				if (raw.status !== "active") continue;
				if (dueAt <= now) continue;
				if (dueAt - now > 6e5) continue;
				rows.push({
					id,
					title: cleanText(raw.title) || id,
					dueAt
				});
			}
			rows.sort((a, b) => a.dueAt - b.dueAt || compareText(a.title, b.title) || compareText(a.id, b.id));
			return rows;
		}
		/**
		* 把剩余毫秒格式化为 `mm:ss`：向上取整到秒（剩 0.4s 显示 `00:01`，到 dueAt 才归零），
		* 非正 / 非法（NaN、Infinity、非数字）→ `00:00`。
		*/
		function formatCountdown(remainingMs) {
			if (typeof remainingMs !== "number" || !Number.isFinite(remainingMs) || remainingMs <= 0) return "00:00";
			const totalSeconds = Math.ceil(remainingMs / 1e3);
			const minutes = Math.floor(totalSeconds / 60);
			const seconds = totalSeconds % 60;
			return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
		}
		/**
		* 解析 `remote.schedule.catalog()` 的返回值：仅 `{ ok: true, value: 数组 }` 视为成功；
		* 其余（`ok:false`、`value` 非数组、非对象、undefined/null 等）一律 `{ ok: false }`。
		*/
		function parseScheduleCatalog(result) {
			if (!isRecord(result)) return { ok: false };
			if (result.ok !== true) return { ok: false };
			if (!Array.isArray(result.value)) return { ok: false };
			return {
				ok: true,
				entries: result.value
			};
		}
		//#endregion
		//#region src/client/index.ts
		/**
		* @dsh-external/dsh-dialogue-alert-message — client half.
		* A status bar above the Settings button (`sidebar.footer.action`). Consumes the
		* host push topics over the connection transport (status/usage/alarm) and keeps
		* a 45s HTTP fallback, with a short backoff bootstrap when the first read fails
		* during a host restart; plays short sounds when a dialogue completes; plays
		* interruption alarm sounds from the host's self-contained notification service
		* (host-side gate: total switch / mute-all / level filter / DND already applied;
		* client only plays and acks). The wide bar shows the usage overview via the
		* shared pure formatter: 对话: N，余额: Y.YY元
		* (tabular-nums; '--' while unknown/failed; 「当日: X.XX元」已于 v0.2.2 按要求下屏). The collapsed
		* icon button keeps its original behavior. No other plugin is involved (v0.2.1).
		*
		* v0.3.0「运行中会话队列概览」：点击宽态这一行（全文或紧凑图标）打开小弹窗，
		* 只读列出各工作区下正在运行的会话及排队任务数（useSessions/useWorkspaces 的既有快照，
		* 折叠在零依赖叶子 queue-overview.ts；弹窗只在打开时挂载 ⇒ 关闭时零订阅、零渲染、零拉取）。
		* v0.3.1 交互（用户指令 2026-12-23）：**只有点击 message（触发器）才打开/关闭**；点击其它任何位置
		* 不关闭（弹窗常驻）；Esc 也不关闭；仅当状态栏切到窄轨（触发器消失）时自动关闭。
		* 窄轨（wide=false）仍是「展开侧边栏」按钮，行为不变。
		*
		* v0.4.0（用户 2026-12-30）：弹窗高度改为 min(75vh, 100dvh-32px, 锚点可用空间) 的安全上限，
		* 标题栏固定、运行中列表与最下方新增的只读 upcoming 区块各自内部滚动（panel 自身不滚）；
		* 窄屏宽度改为 min(288, max(0, vw-16))。upcoming 数据只来自可选 Client Remote
		* `ctx.get('remote.schedule')` 的 `.catalog()`（不写 inject、不新增路由/持久化/写操作），
		* 变更通知走 `remote.$on('schedule/changed')` 与 `ctx.on('connection/reset')`（全部可降级）；
		* 仅在弹窗打开时挂载/读取，单一 1s 时钟驱动全部行倒计时，关闭即释放 timer 与订阅。
		*/
		let connectionService;
		const inject = ["slots", "connection"];
		const STATUS_URL = "/@dsh-external/dsh-dialogue-alert-message/api/status";
		const USAGE_URL = "/@dsh-external/dsh-dialogue-alert-message/api/usage";
		const ALARM_URL = "/@dsh-external/dsh-dialogue-alert-message/api/alarm";
		/** 文本样式：可见文案与「隐藏测量节点」必须逐字一致，量出来的自然宽才可信。 */
		const TEXT_FONT_FAMILY = "Inter, -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, \"PingFang SC\", \"Microsoft YaHei\", sans-serif";
		const TEXT_FONT_SIZE = 12;
		const TEXT_PADDING_X = 10;
		/** 音色映射：single 单音 / double 双脉冲 / triple 三连（本地降级发声按等级区分严重度）。 */
		const SOUND_PATTERNS = {
			single: [660],
			double: [880, 660],
			triple: [
				880,
				660,
				880
			]
		};
		function playTone(frequencies, durationMs, volume = .18) {
			try {
				const AudioContextClass = window.AudioContext || window.webkitAudioContext;
				if (AudioContextClass === void 0) return;
				const context = new AudioContextClass();
				const gain = context.createGain();
				gain.connect(context.destination);
				gain.gain.setValueAtTime(1e-4, context.currentTime);
				gain.gain.exponentialRampToValueAtTime(volume, context.currentTime + .02);
				gain.gain.exponentialRampToValueAtTime(1e-4, context.currentTime + durationMs / 1e3);
				frequencies.forEach((freq, index) => {
					const osc = context.createOscillator();
					osc.type = "sine";
					osc.frequency.value = freq;
					osc.connect(gain);
					const start = context.currentTime + index * (durationMs / frequencies.length / 1e3);
					osc.start(start);
					osc.stop(start + durationMs / frequencies.length / 1e3);
				});
				setTimeout(() => {
					context.close();
				}, durationMs + 50);
			} catch {}
		}
		function playCompleted() {
			playTone([880, 1320], 700);
		}
		function playInternalAlarm(item) {
			playTone(SOUND_PATTERNS[item.soundType] ?? SOUND_PATTERNS.single, item.durationMs, item.volume);
		}
		function apply(ctx) {
			connectionService = ctx.connection;
			const scheduleSource = createScheduleSource(ctx);
			ctx.slots.inject("sidebar.footer.action", () => ctx.slots.register({
				name: "sidebar.footer.action",
				id: "dsh-dialogue-alert-message",
				order: 10
			}, (props) => (0, react.createElement)(DialogueAlertBar, {
				...props,
				scheduleSource
			})));
		}
		/**
		* 弹窗内共享样式令牌（v0.4.0，供「运行中会话」与 upcoming 区块复用，避免两处漂移）：
		*  - SECTION_HEADING_STYLE：两个顶层标题同款（12px/600、secondary、同间距、flex:0 0 auto 固定）；
		*  - ROW_CONTAINER_STYLE / ROW_NAME_STYLE：两类列表行共用（高 28、左右 8、圆角 8、gap 8、12px/18px）；
		*  - ROW_COUNTDOWN_STYLE：upcoming 倒计时右列（右对齐、tabular-nums、不折行）；
		*  - UPCOMING_STATE_STYLE：upcoming 加载/错误/空态占位（与一行任务同高 28px）。
		* 只使用既有主题 token（--dsw-alias-*），不新增主题色/字体。
		*/
		const SECTION_HEADING_STYLE = {
			flex: "0 0 auto",
			display: "flex",
			alignItems: "center",
			justifyContent: "space-between",
			gap: 8,
			padding: "0 8px 4px",
			color: "var(--dsw-alias-label-secondary, #9AA3B2)",
			fontSize: 12,
			lineHeight: "18px",
			fontWeight: 600,
			whiteSpace: "nowrap"
		};
		const ROW_CONTAINER_STYLE = {
			display: "flex",
			alignItems: "center",
			justifyContent: "space-between",
			gap: 8,
			height: 28,
			padding: "0 8px",
			borderRadius: 8,
			minWidth: 0
		};
		const ROW_NAME_STYLE = {
			flex: "1 1 auto",
			minWidth: 0,
			color: "var(--dsw-alias-label-primary, #E6E9EF)",
			fontSize: 12,
			lineHeight: "18px",
			whiteSpace: "nowrap",
			overflow: "hidden",
			textOverflow: "ellipsis"
		};
		const ROW_COUNTDOWN_STYLE = {
			flex: "0 0 auto",
			textAlign: "right",
			fontVariantNumeric: "tabular-nums",
			whiteSpace: "nowrap",
			color: "var(--dsw-alias-label-secondary, #9AA3B2)",
			fontSize: 12,
			lineHeight: "18px"
		};
		const UPCOMING_STATE_STYLE = {
			display: "flex",
			alignItems: "center",
			height: 28,
			padding: "0 8px",
			minWidth: 0,
			color: "var(--dsw-alias-label-secondary, #9AA3B2)",
			fontSize: 12,
			lineHeight: "18px",
			whiteSpace: "nowrap",
			overflow: "hidden",
			textOverflow: "ellipsis"
		};
		function RunningIcon(size = 18) {
			return (0, react.createElement)("svg", {
				width: size,
				height: size,
				viewBox: "0 0 24 24",
				fill: "none",
				stroke: "currentColor",
				strokeWidth: 2,
				strokeLinecap: "round",
				strokeLinejoin: "round",
				"aria-hidden": true
			}, (0, react.createElement)("path", { d: "M22 12h-4l-3 9L9 3l-3 9H2" }));
		}
		/** 队列概览小弹窗的稳定 DOM id（触发器 aria-controls 指向它）。 */
		const QUEUE_OVERVIEW_ID = "dsh-queue-overview";
		/** 小弹窗固定宽度（小尺寸；视口更窄时按 16px 边距夹取，且不再有 160 下限导致溢出）。 */
		const QUEUE_OVERVIEW_WIDTH = 288;
		/** 弹窗高度安全上限：75vh（与 100dvh-32px、锚点可用空间三者取小；不再有 320 上限 / 96 下限）。 */
		const QUEUE_OVERVIEW_MAX_HEIGHT_RATIO = .75;
		/** 上下安全留白合计：100dvh - 32px。 */
		const QUEUE_OVERVIEW_VIEWPORT_GUTTER = 32;
		const QUEUE_OVERVIEW_GAP = 8;
		const QUEUE_OVERVIEW_MARGIN = 8;
		/**
		* 翻向阈值（v0.4.0 修复轮 F3）：锚点上方可用空间小于该值时，若下方更宽裕就改为向下展开。
		* 必须 ≥ 弹窗最小内容高度（标题 22 + upcoming 上限 160 + 区块上边距 6 + 运行中一行 28 + 上下 padding 20
		* + 边框 2 ≈ 238；取 240），否则 160–239px 区间会「向上展开却装不下」而被 panel 的 overflow:hidden 裁切。
		*/
		const QUEUE_OVERVIEW_MIN_ABOVE = 240;
		/**
		* 弹窗壳体（portal 到 body，避免被侧栏/底部行裁剪）：定位与 resize/scroll 重算。
		* v0.3.1 起不注册任何 document 级「点击外部/Esc 关闭」监听：弹窗常驻，只有触发器点击能开关它。
		* 自身只读 `overview` 与 refs；不订阅快照、不发请求。
		*/
		function QueueOverviewSurface({ overview, anchorRef, scheduleSource }) {
			const [position, setPosition] = (0, react.useState)(null);
			(0, react.useLayoutEffect)(() => {
				const update = () => {
					const anchor = anchorRef.current;
					if (anchor === null) return;
					const rect = anchor.getBoundingClientRect();
					const viewportWidth = window.innerWidth;
					const viewportHeight = window.innerHeight;
					const width = Math.min(QUEUE_OVERVIEW_WIDTH, Math.max(0, viewportWidth - QUEUE_OVERVIEW_MARGIN * 2));
					const left = Math.max(QUEUE_OVERVIEW_MARGIN, Math.min(rect.left, viewportWidth - width - QUEUE_OVERVIEW_MARGIN));
					const spaceAbove = rect.top - QUEUE_OVERVIEW_GAP - QUEUE_OVERVIEW_MARGIN;
					const spaceBelow = viewportHeight - rect.bottom - QUEUE_OVERVIEW_GAP - QUEUE_OVERVIEW_MARGIN;
					const openBelow = spaceAbove < QUEUE_OVERVIEW_MIN_ABOVE && spaceBelow > spaceAbove;
					const anchorSpace = openBelow ? spaceBelow : spaceAbove;
					const maxHeight = Math.max(0, Math.min(viewportHeight * QUEUE_OVERVIEW_MAX_HEIGHT_RATIO, viewportHeight - QUEUE_OVERVIEW_VIEWPORT_GUTTER, anchorSpace));
					if (openBelow) setPosition({
						left,
						width,
						top: Math.round(rect.bottom + QUEUE_OVERVIEW_GAP),
						maxHeight
					});
					else setPosition({
						left,
						width,
						bottom: Math.round(viewportHeight - rect.top + QUEUE_OVERVIEW_GAP),
						maxHeight
					});
				};
				update();
				window.addEventListener("resize", update);
				window.addEventListener("scroll", update, true);
				return () => {
					window.removeEventListener("resize", update);
					window.removeEventListener("scroll", update, true);
				};
			}, [anchorRef]);
			const stateStyle = {
				padding: "10px 8px",
				color: "var(--dsw-alias-label-secondary, #9AA3B2)",
				fontSize: 12,
				lineHeight: "18px",
				whiteSpace: "nowrap"
			};
			const stateNode = (state, text) => (0, react.createElement)("div", {
				"data-dsh-queue-state": state,
				role: "status",
				style: stateStyle
			}, text);
			const runningArea = (0, react.createElement)("div", {
				"data-dsh-queue-scroll": "1",
				style: {
					flex: "1 1 auto",
					minHeight: 0,
					overflowY: "auto",
					minWidth: 0
				}
			}, overview.state === "loading" ? stateNode("loading", QUEUE_OVERVIEW_LOADING_TEXT) : overview.state === "error" ? stateNode("error", QUEUE_OVERVIEW_ERROR_TEXT) : overview.groups.length === 0 ? stateNode("empty", QUEUE_OVERVIEW_EMPTY_TEXT) : (0, react.createElement)("div", { "data-dsh-queue-list": "1" }, overview.groups.map((group) => (0, react.createElement)("section", {
				key: group.workspaceId,
				"data-dsh-queue-group": group.workspaceId,
				style: {
					minWidth: 0,
					marginTop: 6
				}
			}, (0, react.createElement)("div", { style: {
				padding: "0 8px 2px",
				color: "var(--dsw-alias-label-secondary, #9AA3B2)",
				fontSize: 11,
				lineHeight: "16px",
				fontWeight: 600,
				whiteSpace: "nowrap",
				overflow: "hidden",
				textOverflow: "ellipsis"
			} }, group.workspaceName), group.sessions.map((session) => (0, react.createElement)("div", {
				key: session.sessionId,
				"data-dsh-queue-row": session.sessionId,
				"data-dsh-queue-count": session.queued,
				"aria-label": session.queued > 0 ? `${session.name}，排队 ${session.queued} 个任务` : `${session.name}，${QUEUE_OVERVIEW_RUNNING_LABEL}`,
				style: ROW_CONTAINER_STYLE
			}, (0, react.createElement)("span", { style: ROW_NAME_STYLE }, session.name), (0, react.createElement)("span", { style: {
				flex: "0 0 auto",
				padding: "1px 8px",
				borderRadius: 999,
				border: "1px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.10))",
				background: "var(--dsw-alias-bg-layer-2, rgba(255,255,255,0.06))",
				color: session.queued > 0 ? "var(--dsw-alias-brand-primary, #60A5FA)" : "var(--dsw-alias-label-secondary, #9AA3B2)",
				fontSize: 11,
				lineHeight: "16px",
				fontVariantNumeric: "tabular-nums",
				whiteSpace: "nowrap"
			} }, queuedTextOf(session.queued))))))));
			const fallbackViewportHeight = typeof window === "undefined" ? 480 : window.innerHeight;
			const fallbackMaxHeight = Math.min(fallbackViewportHeight * QUEUE_OVERVIEW_MAX_HEIGHT_RATIO, fallbackViewportHeight - QUEUE_OVERVIEW_VIEWPORT_GUTTER);
			return (0, react_dom.createPortal)((0, react.createElement)("div", {
				id: QUEUE_OVERVIEW_ID,
				role: "dialog",
				"aria-label": "运行中会话队列概览",
				"data-dsh-queue-overview": "panel",
				style: {
					position: "fixed",
					zIndex: 300,
					left: position === null ? QUEUE_OVERVIEW_MARGIN : position.left,
					width: position === null ? QUEUE_OVERVIEW_WIDTH : position.width,
					...position?.top !== void 0 ? { top: position.top } : {},
					...position?.bottom !== void 0 ? { bottom: position.bottom } : {},
					maxHeight: position === null ? fallbackMaxHeight : position.maxHeight,
					display: "flex",
					flexDirection: "column",
					overflow: "hidden",
					boxSizing: "border-box",
					padding: 10,
					borderRadius: 12,
					border: "1px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.10))",
					background: "var(--dsw-alias-bg-overlay, #1F2229)",
					boxShadow: "0 12px 32px rgba(0, 0, 0, 0.32)",
					color: "var(--dsw-alias-label-primary, #E6E9EF)",
					fontFamily: TEXT_FONT_FAMILY,
					fontSize: 12,
					lineHeight: "18px"
				}
			}, (0, react.createElement)("div", { style: SECTION_HEADING_STYLE }, (0, react.createElement)("span", null, QUEUE_OVERVIEW_TITLE)), (0, react.createElement)("span", {
				"aria-live": "polite",
				style: {
					position: "absolute",
					width: 1,
					height: 1,
					margin: -1,
					padding: 0,
					overflow: "hidden",
					clip: "rect(0, 0, 0, 0)",
					whiteSpace: "nowrap",
					border: 0
				}
			}, `${QUEUE_OVERVIEW_TITLE}：${overview.runningCount} 个会话，${overview.queuedCount} 个排队任务`), runningArea, (0, react.createElement)(UpcomingSchedules, { source: scheduleSource })), document.body);
		}
		/** 订阅版：仅在弹窗打开时挂载，从 DSH 全局标准 props 的 hooks 读两个既有快照。 */
		function QueueOverviewLive(props) {
			const { anchorRef, scheduleSource } = props;
			const useSessions = props.useSessions;
			const useWorkspaces = props.useWorkspaces;
			const sessions = useSessions((state) => state);
			const workspaces = useWorkspaces((state) => state);
			return (0, react.createElement)(QueueOverviewSurface, {
				overview: (0, react.useMemo)(() => buildQueueOverview({
					sessions,
					workspaces
				}), [sessions, workspaces]),
				anchorRef,
				scheduleSource
			});
		}
		/** 守卫：非 DSH 测试壳缺少 hooks 时落 error 态（不崩），不改变 DSH 正常路径。 */
		function QueueOverviewPopover(props) {
			const { anchorRef, useSessions, useWorkspaces, scheduleSource } = props;
			if (!(typeof useSessions === "function" && typeof useWorkspaces === "function")) return (0, react.createElement)(QueueOverviewSurface, {
				overview: buildQueueOverview({}),
				anchorRef,
				scheduleSource
			});
			return (0, react.createElement)(QueueOverviewLive, props);
		}
		function DialogueAlertBar({ wide, toggleSidebar, useSessions, useWorkspaces, scheduleSource }) {
			const [counts, setCounts] = (0, react.useState)({
				running: 0,
				error: 0,
				completed: 0
			});
			const [usage, setUsage] = (0, react.useState)(null);
			const [overviewOpen, setOverviewOpen] = (0, react.useState)(false);
			const lastSeqRef = (0, react.useRef)(0);
			const replayCountRef = (0, react.useRef)(/* @__PURE__ */ new Map());
			(0, react.useEffect)(() => {
				let stop = false;
				const disposers = [];
				let fallbackTimer;
				const applyStatus = (body) => {
					if (!body.ok) return;
					setCounts(body.counts);
					const event = body.lastEvent;
					if (event && event.seq > lastSeqRef.current) {
						lastSeqRef.current = event.seq;
						if (event.type === "completed") playCompleted();
					}
				};
				const applyUsage = (body) => {
					if (body.ok && body.data) setUsage(body.data);
				};
				const applyAlarm = (body) => {
					if (!body.ok || !Array.isArray(body.items) || body.items.length === 0) return;
					const toPlay = [];
					for (const item of body.items) {
						const decision = replayDecision(replayCountRef.current.get(item.id) ?? 0);
						replayCountRef.current.set(item.id, decision.next);
						if (decision.play) toPlay.push(item);
					}
					if (replayCountRef.current.size > 256) replayCountRef.current.clear();
					for (const item of toPlay) playInternalAlarm(item);
					const ids = body.items.map((i) => i.id).filter((v) => typeof v === "string" && v !== "");
					if (ids.length > 0) fetch(`${ALARM_URL}/ack`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ ids })
					}).catch(() => {});
				};
				const fetchFallback = async () => {
					if (stop) return false;
					try {
						const [statusRes, usageRes, alarmRes] = await Promise.allSettled([
							fetch(STATUS_URL),
							fetch(USAGE_URL),
							fetch(ALARM_URL)
						]);
						let applied = false;
						if (statusRes.status === "fulfilled") try {
							applyStatus(await statusRes.value.json());
							applied = true;
						} catch {}
						if (usageRes.status === "fulfilled") try {
							applyUsage(await usageRes.value.json());
							applied = true;
						} catch {}
						if (alarmRes.status === "fulfilled") try {
							applyAlarm(await alarmRes.value.json());
						} catch {}
						return applied;
					} catch {
						return false;
					}
				};
				const subscribePush = (topic, handler) => {
					const subscribe = connectionService?.subscribe;
					if (typeof subscribe !== "function") return;
					try {
						const dispose = subscribe.call(connectionService, topic, {
							event: (payload) => {
								handler(payload);
							},
							snapshot: () => {
								fetchFallback();
							},
							onUnavailable: () => {
								fetchFallback();
							}
						}, { since: 0 });
						if (typeof dispose === "function") disposers.push(dispose);
					} catch {}
				};
				const base = "dsh-dialogue-alert-message";
				subscribePush(`${base}/status`, (payload) => applyStatus(payload));
				subscribePush(`${base}/usage`, (payload) => applyUsage(payload));
				subscribePush(`${base}/alarm`, (payload) => applyAlarm(payload));
				const bootstrapPoll = async () => {
					for (const delay of [
						0,
						1e3,
						3e3,
						1e4
					]) {
						if (stop) return;
						if (delay > 0) await new Promise((resolve) => {
							setTimeout(resolve, delay);
						});
						if (stop) return;
						if (await fetchFallback()) return;
					}
				};
				bootstrapPoll();
				fallbackTimer = setInterval(() => {
					fetchFallback();
				}, 45e3);
				return () => {
					stop = true;
					if (fallbackTimer !== void 0) clearInterval(fallbackTimer);
					for (const dispose of disposers) try {
						dispose();
					} catch {}
				};
			}, []);
			const rootRef = (0, react.useRef)(null);
			const measureRef = (0, react.useRef)(null);
			const [compact, setCompact] = (0, react.useState)(false);
			const text = statusTextOf(usage);
			(0, react.useEffect)(() => {
				if (!wide) setOverviewOpen(false);
			}, [wide]);
			(0, react.useEffect)(() => {
				if (!wide) return;
				const rowOf = (el) => {
					let cur = el?.parentElement ?? null;
					while (cur) {
						if (getComputedStyle(cur).display !== "contents") return cur;
						cur = cur.parentElement;
					}
					return null;
				};
				const flexItemsOf = (row) => {
					const out = [];
					const walk = (el) => {
						for (const child of Array.from(el.children)) if (getComputedStyle(child).display === "contents") walk(child);
						else out.push(child);
					};
					walk(row);
					return out;
				};
				const decide = () => {
					const root = rootRef.current;
					const row = rowOf(root);
					if (!root || !row) return;
					const required = (measureRef.current?.offsetWidth ?? 0) + TEXT_PADDING_X * 2;
					let used = 0;
					for (const item of flexItemsOf(row)) if (item !== root) used += item.offsetWidth;
					const free = availableForText(row.clientWidth, used);
					setCompact((prev) => shouldCompact({
						free,
						required,
						wasCompact: prev
					}));
				};
				decide();
				const observer = new ResizeObserver(decide);
				const row = rowOf(rootRef.current);
				if (row) {
					observer.observe(row);
					for (const item of flexItemsOf(row)) observer.observe(item);
				}
				return () => {
					observer.disconnect();
				};
			}, [wide, text]);
			const overviewLayer = overviewOpen ? (0, react.createElement)(QueueOverviewPopover, {
				anchorRef: rootRef,
				useSessions,
				useWorkspaces,
				scheduleSource
			}) : null;
			if (!wide) return (0, react.createElement)("button", {
				type: "button",
				title: "对话运行状态：运行中，点击展开侧边栏",
				onClick: () => {
					if (toggleSidebar) toggleSidebar();
				},
				style: {
					display: "flex",
					alignItems: "center",
					justifyContent: "center",
					width: "100%",
					height: 32,
					padding: 0,
					border: "none",
					background: "transparent",
					color: "var(--al-text, #E6E9EF)",
					cursor: "pointer"
				}
			}, RunningIcon());
			const measureNode = (0, react.createElement)("span", {
				ref: measureRef,
				"aria-hidden": true,
				style: {
					position: "absolute",
					left: "-99999px",
					top: 0,
					visibility: "hidden",
					whiteSpace: "nowrap",
					fontSize: TEXT_FONT_SIZE,
					fontFamily: TEXT_FONT_FAMILY,
					fontVariantNumeric: "tabular-nums"
				}
			}, text);
			if (compact) {
				const tone = counts.error > 0 ? "#F87171" : counts.running > 0 ? "#60A5FA" : "var(--al-text2, #9AA3B2)";
				return (0, react.createElement)(react.Fragment, null, (0, react.createElement)("button", {
					type: "button",
					ref: rootRef,
					"data-dsh-queue-overview-trigger": "1",
					"aria-haspopup": "dialog",
					"aria-expanded": overviewOpen,
					"aria-controls": overviewOpen ? QUEUE_OVERVIEW_ID : void 0,
					title: overviewOpen ? void 0 : `对话运行状态：${text}（同行插件占满底部行，已收起为图标；点击查看运行中会话队列）`,
					"aria-label": `对话运行状态：${text}`,
					onClick: () => {
						setOverviewOpen((prev) => !prev);
					},
					style: {
						flex: "0 0 auto",
						minWidth: 0,
						width: 12,
						height: 32,
						display: "flex",
						alignItems: "center",
						justifyContent: "center",
						padding: 0,
						border: "none",
						background: "transparent",
						color: tone,
						cursor: "pointer",
						overflow: "hidden"
					}
				}, RunningIcon(12), measureNode), overviewLayer);
			}
			return (0, react.createElement)(react.Fragment, null, (0, react.createElement)("button", {
				type: "button",
				ref: rootRef,
				"data-dsh-queue-overview-trigger": "1",
				"aria-haspopup": "dialog",
				"aria-expanded": overviewOpen,
				"aria-controls": overviewOpen ? QUEUE_OVERVIEW_ID : void 0,
				title: overviewOpen ? void 0 : `对话运行状态：${text}（点击查看运行中会话队列）`,
				onClick: () => {
					setOverviewOpen((prev) => !prev);
				},
				style: {
					flex: "0 0 auto",
					minWidth: 0,
					padding: `6px ${TEXT_PADDING_X}px`,
					border: "none",
					background: "transparent",
					cursor: "pointer",
					textAlign: "left",
					fontSize: TEXT_FONT_SIZE,
					lineHeight: "18px",
					color: "var(--al-text2, #9AA3B2)",
					fontFamily: TEXT_FONT_FAMILY,
					fontVariantNumeric: "tabular-nums",
					whiteSpace: "nowrap",
					overflow: "hidden",
					textOverflow: "ellipsis"
				}
			}, text, measureNode), overviewLayer);
		}
		/**
		* 惰性构造只读 schedule 来源：
		*  - 读取：`ctx.get('remote.schedule')` 可选读取（不写 inject）→ `.catalog()` 只读 → 纯函数叶子解析；
		*    服务缺失/无 catalog → absent；抛错/`ok:false`/value 非数组 → error；
		*  - 订阅：`ctx.get('remote')?.$on('schedule/changed', cb)` 与 `ctx.on('connection/reset', cb)`，全部 try/catch。
		* 这里不调用 schedule 的 delete/update/create，也不新增 HTTP/推送/持久化。
		*/
		function createScheduleSource(ctx) {
			const read = async () => {
				let service;
				try {
					service = typeof ctx.get === "function" ? ctx.get("remote.schedule") : void 0;
				} catch {
					return { status: "absent" };
				}
				if (!service || typeof service.catalog !== "function") return { status: "absent" };
				try {
					const parsed = parseScheduleCatalog(await service.catalog());
					if (!parsed.ok) return { status: "error" };
					return {
						status: "ok",
						entries: parsed.entries
					};
				} catch {
					return { status: "error" };
				}
			};
			const subscribe = (onChange) => {
				const disposers = [];
				try {
					const remote = typeof ctx.get === "function" ? ctx.get("remote") : void 0;
					if (remote && typeof remote.$on === "function") {
						const off = remote.$on("schedule/changed", onChange);
						if (typeof off === "function") disposers.push(off);
					}
				} catch {}
				try {
					if (typeof ctx.on === "function") {
						const off = ctx.on("connection/reset", onChange);
						if (typeof off === "function") disposers.push(off);
					}
				} catch {}
				return () => {
					for (const dispose of disposers) try {
						dispose();
					} catch {}
				};
			};
			return {
				read,
				subscribe
			};
		}
		/**
		* 弹窗最下方的只读 upcoming 区块（「运行中会话」列表之后）。
		* 仅在弹窗打开时挂载 ⇒ 关闭即卸载：释放唯一 1s 时钟与两个订阅、不再读取。
		* 首次读取前显示 loading；刷新保留旧快照（不闪 loading）；absent → 空态；error → 区块内错误态；
		* 全部行共享同一 `now`（单一 1s 时钟），到期行由纯函数按最新 now 过滤；客户端不执行任何动作。
		*/
		function UpcomingSchedules({ source }) {
			const [loadState, setLoadState] = (0, react.useState)("loading");
			const [entries, setEntries] = (0, react.useState)([]);
			const [now, setNow] = (0, react.useState)(() => Date.now());
			(0, react.useEffect)(() => {
				let disposed = false;
				let requestSeq = 0;
				const read = () => {
					if (source === void 0) {
						requestSeq += 1;
						setLoadState("ready");
						setEntries([]);
						return;
					}
					const seq = ++requestSeq;
					source.read().then((result) => {
						if (disposed || seq !== requestSeq) return;
						if (result.status === "absent") {
							setLoadState("ready");
							setEntries([]);
							return;
						}
						if (result.status === "error") {
							setLoadState("error");
							return;
						}
						setLoadState("ready");
						setEntries(result.entries);
					}).catch(() => {
						if (disposed || seq !== requestSeq) return;
						setLoadState("error");
					});
				};
				const unsubscribe = source === void 0 ? void 0 : source.subscribe(read);
				read();
				const timer = setInterval(() => {
					setNow(Date.now());
				}, 1e3);
				return () => {
					disposed = true;
					if (timer !== void 0) clearInterval(timer);
					if (unsubscribe !== void 0) try {
						unsubscribe();
					} catch {}
				};
			}, [source]);
			const rows = (0, react.useMemo)(() => buildUpcomingSchedules({
				entries,
				now
			}), [entries, now]);
			const stateNode = (state, text) => (0, react.createElement)("div", {
				"data-dsh-upcoming-state": state,
				role: "status",
				style: UPCOMING_STATE_STYLE
			}, text);
			const body = loadState === "loading" ? stateNode("loading", UPCOMING_LOADING_TEXT) : loadState === "error" ? stateNode("error", UPCOMING_ERROR_TEXT) : rows.length === 0 ? stateNode("empty", UPCOMING_EMPTY_TEXT) : (0, react.createElement)("div", {
				"data-dsh-upcoming-list": "1",
				style: {
					flex: "1 1 auto",
					minHeight: 0,
					overflowY: "auto",
					minWidth: 0
				}
			}, rows.map((row) => (0, react.createElement)("div", {
				key: row.id,
				"data-dsh-upcoming-row": row.id,
				"data-dsh-upcoming-due": new Date(row.dueAt).toISOString(),
				style: ROW_CONTAINER_STYLE
			}, (0, react.createElement)("span", {
				title: row.title,
				style: ROW_NAME_STYLE
			}, row.title), (0, react.createElement)("span", {
				"data-dsh-upcoming-countdown": "1",
				style: ROW_COUNTDOWN_STYLE
			}, formatCountdown(row.dueAt - now)))));
			return (0, react.createElement)("section", {
				"data-dsh-upcoming": "section",
				style: {
					display: "flex",
					flexDirection: "column",
					flex: "0 0 auto",
					minHeight: 0,
					minWidth: 0,
					maxHeight: "min(160px, 35vh, max(50px, calc(100dvh - 186px)))",
					overflow: "hidden",
					marginTop: 6
				}
			}, (0, react.createElement)("div", {
				"data-dsh-upcoming-title": "1",
				style: SECTION_HEADING_STYLE
			}, (0, react.createElement)("span", null, UPCOMING_TITLE)), body);
		}
		//#endregion
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map