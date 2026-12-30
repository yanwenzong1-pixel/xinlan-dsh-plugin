/**
 * dsh-relay-watch —— 会话「派单 / 回函 / 崩溃简报」转发（宿主侧 bundle 插件，纯 ESM，无构建步骤）。
 * 2026-12-29 00:45 reload marker：加载最终 slim/sessionRotate 代码，配合 cordis.patch.yml 临时 disarm。
 *
 * v0.3.0（2026-10-08）：**崩溃简报改投「DSH崩溃报告统一处理」会话 + 突发成批投递**。
 *   用户指令（2026-10-08，本会话）：① 崩溃报告的处理单独放到一个会话；② 「待办维护」会把崩溃报告
 *   发过来，处理完用回函回复；③ **短时间队列里有多份崩溃报告时，统一处理完毕后只发一封回函**。
 *   为此本版加三件事（**只影响崩溃简报，回函/派单路径一行未改**）：
 *     a. `crashSlot`：`inbox/crash-*.md` 改投该槽位（缺省仍是 `self`，即旧行为）；配好之前**不丢件**。
 *     b. **突发静默窗口 `crashQuietMs`**：崩溃常成串出现（一次重启会连写 2–4 份，含重启回声）。
 *        本版把崩溃简报先**攒着**，直到「本批最后一份落盘后又安静了 crashQuietMs」才**一次投递整批**
 *        （一份 inject 消息里列出全部文件名）⇒ 会话只被唤醒一次、只回一封函。
 *     c. **长重试 `crashRetryStuck`**：投递失败（宿主刚起来、目标会话还没上线）时**不计数、不放弃**，
 *        只在超过 `crashMaxHoldMs` 时投一次并开始计数，最终仍失败才进 `failed/`（默认 50 tick ≈ 250 秒）。
 *   另外：整批投递时给消息**加一段处理口径抬头**（含 runbook 路径），使"新会话/上下文被压缩后"
 *   依然知道该怎么办；runbook 正文见 `<本目录>/CRASH-RUNBOOK.md`。
 *
 * v0.2.0（2026-10-04）：bundle 上下文里 `ctx.get('webServer')` 在 profile 根作用域拿不到
 *   ⇒ `/relay/state`、`/relay/sessions` 两个 HTTP 端点注册失败（实测 404）。
 *   本版改为：① 每个 tick 重试注册（最多 12 次）；② 无论端点是否可用，都把运行状态与会话花名册
 *   写成文件 `state/relay-status.json`、`state/sessions.json`（每 5 个 tick 一次），保证可观测性
 *   不依赖 web 作用域。
 *
 * 它做什么：
 *   ① 每 pollMs 扫一次 `<base>/outbox/`：`to-<槽位>-<任意名>.md` ⇒ 按 `<base>/session-map.json`
 *      的 slots 找到目标会话 id，用 `ctx.agents.get(id).followup(消息)` 投进去；
 *   ② 扫 `<base>/inbox/`：`crash-*.md` ⇒ 按突发成批投给 `crashSlot`（见上）；其余文件 ⇒ 投给 map.self（调度点）；
 *   ③ 每次投递写收据 `<base>/state/<原名>.done`，并把原件 `rename` 到 `<base>/sent/`（失败进 `failed/`）；
 *   ④ 启动时**先读 `state/` 的收据塞进去重表** ⇒ 重启不会重复投递。
 *
 * 注入面依据：`ctx.agents.get(sessionId)` + `agent.followup(userMessage)` —— 与
 * `packages/api/session-controller/src/commands.ts:355` 及 dsh-restart-callback 同款；
 * 消息形状 `{id, role:'user', content:[{type:'text',text}], source:{kind:'user'}}` 已在动态版里实测投递成功。
 *
 * ⚠️ 本插件进 `dsh.profile.bundles`，属宿主启动路径：改它必须按仓库 AGENTS.md 的
 *   「包完整 → 离线自检 → 改清单 → --dump-config 干跑 → 冲突预检 → 重启」六步走。
 *
 * v0.7.0（2026-12-23，U 任务分工 PoC）：新增**默认关闭**的 Team Worker 直投分支。
 *   - 仅当 cfg.teamRoute === true 且 outbox 文件显式带 `- 路由: team` + `- worker: <name>` 时，
 *     用 `ctx.get('agentTeams').sendMessage(leadAgent, {target: workerName, ...})` 按名字直投；
 *     `to-U-*` 常规回函、`to-A-*` 自动派单、崩溃简报等旧路径不变。
 *   - 失败（team 服务/lead 不存活/成员不存在/发送异常）回退原 U followup；仍失败则保留原件重试，
 *     不静默丢。team 分支不写 dispatch ledger、不改变 `session-map` 槽位。
 *   - lead 槽位默认取 session-map 的 `U`；worker 名必须 lower-kebab 且不可为 `lead`。
 *   - 回滚：cordis.patch.yml 设 `teamRoute: false` 或删该项后重启宿主。
 *
 * v0.8.0（2026-12-29，relay-slim / 长会话换新）：
 *   - 注入瘦身：outbox→槽位、inbox→self(A)、team 直投/回退 U 的注入统一为极简 Delta：
 *     `【结论】1句 + 【变更/冲突】<=5条（精确路径/数值/sha16）+ 【下一步】1句 + 【原件】路径/字节/sha16`；
 *     用户五段式（一句话状态/主要任务/任务进度/必须做/可选做）不从内部件回灌；显式 user-facing 标记才保留五段。
 *     回滚：`slim: false`（完全恢复旧全文注入）。
 *   - 固定短约束：`slimDiscipline` 在注入前加一段短约束（系统提示末尾另有同源全文；这里是 relay 兜底）。
 *   - 长会话换新：按 `rotateSlots` 记录每槽 relay 轮数/累计注入字符/状态文件引用次数，达到
 *     `rotateRounds` / `rotateContextTokens` / `rotateContextChars` / `rotateStateRepeats` 时，用
 *     可注入 `sessionFactory`（默认 `createCleanSessionWithFramework`：真实 DSH `agents.create` +
 *     `agentPresets.mount` + workspace 归组 + 标题/定时任务继承）建同 cwd/同 preset 的干净会话，
 *     CAS 改写 `session-map.json`，只把 Delta 注入新会话；旧会话不杀、不 dispose。
 *     换新中该槽位 defer（原件留在 outbox/inbox，下一 tick 再投）；失败则冷却期内继续投旧会话。
 *     回滚：`sessionRotate: false` 并重启；已换新的槽位可把 session-map slots.<槽> 改回旧 id。
 *   - 未改协议原文（local/protocol/AGENTS.md 仍为旧口径，受保护路径待 U 提案）；系统提示侧由
 *     preset-cordis 的 persona suffix 承载同源固定指令（本文件只提供 relay 兜底短约束）。
 */
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

export const name = 'dsh-relay-watch'

/** agents 用来按会话 id 找人，timer 用来起轮询。**不要 inject webServer**：根作用域拿不到会让整个插件挂起。 */
export const inject = ['agents', 'timer']

const DEFAULTS = {
  base: '<protocol-dir>',
  self: 'A',
  pollMs: 5000,
  maxRetry: 6,
  autoWake: true,
  /** 2026-10-20 用户裁决「开启（推荐）」：连 self（调度点 A）也一起自动唤醒 ——
   *  此前 wakeColdSlots 跳过 cfg.self，导致宿主重启后 A 一直冷着，要人手动点窗口。
   *  回滚：把该项改回 false（或删掉）后重启宿主。 */
  wakeSelf: true,
  wakeCooldownMs: 30000,
  wakeMinAgeMs: 30000,
  statusEveryTicks: 5,
  routeRetryMax: 12,
  /** 崩溃简报到哪个槽位（缺省时回落到 self，即旧行为——配好之前不丢件）。 */
  crashSlot: 'CR',
  /** 突发静默窗口：本批最后一份落盘后再安静这么久，才整批投递（毫秒）。 */
  crashQuietMs: 60000,
  /** 硬上限：一份崩溃简报最多攒这么久就投出去（毫秒）。防"崩溃循环里永远等不到安静"。 */
  crashMaxHoldMs: 300000,
  /** 攒着不投期间，超过这么多 tick 才开始计失败次（默认 50 tick × 5 秒 ≈ 250 秒）。 */
  crashRetryStuck: 50,
  /** 投递占位多久算"陈旧"可回收（毫秒）。真机教训：宿主刚起来时目标会话可能还拿不到，
   *  首次投递必然失败并写下占位；若占位不可回收，这一批会被锁死到给-up 才解开（实测锁了 25 分钟）。 */
  claimStaleMs: 90000,
  /** G2（2026-10-25）：普通件失败后的自动重投（1m/5m/15m；测试可注入更短值）。 */
  failRetryBackoffMs: [60000, 300000, 900000],
  /** 重投次数上限（不含首次投递）；达上限写明确告警并保留 failed/ 供人工。 */
  failRetryMax: 3,
  /** v0.7.0：Team Worker 直投开关（默认关；显式路由头才触发）。 */
  teamRoute: false,
  /** Team Lead 所在槽位（默认 U）；仅 teamRoute=true 时使用。 */
  teamLeadSlot: 'U',
  /** v0.8.0（2026-12-29 relay-slim）：relay 注入瘦身为极简 Delta；false = 完全回旧行为（全文注入）。 */
  slim: true,
  /** relay 注入前的固定短约束（系统提示末尾另有同源全文；这里作为兜底）。false = 不加。 */
  slimDiscipline: true,
  /** 长会话自动换新（干净会话）：默认启用；阈值到达时由 relay 建新会话并改指 session-map。
   *  回滚：设 false 并重启宿主（旧会话不删，map 改回旧 id 即可）。 */
  sessionRotate: true,
  /** 轮数硬阈值：同一 slot、同一会话自上次换新后 relay 成功投递次数 >= 该值。 */
  rotateRounds: 8,
  /** 上下文 token 硬阈值：读 sessionProjections.contextPressure（projectedTokens || pressureTokens）。 */
  rotateContextTokens: 120000,
  /** 上下文/注入字符硬阈值：自上次换新后 relay 注入累计字符数（无精确 context chars 投影时的实测代理）。 */
  rotateContextChars: 240000,
  /** 同一状态/矩阵文件被引用回传的次数硬阈值。 */
  rotateStateRepeats: 2,
  /** 换新失败后的冷却，避免每个 tick 重试；冷却期内继续投旧会话（不丢件、不卡队列）。 */
  rotateCooldownMs: 300000,
  /** 新会话标题后缀（保留旧标题中的角色关键词，relay-dispatch 的 titleKey 校验才能过）。 */
  rotateTitleSuffix: '（续）',
  /** 参与自动换新的槽位；不在列表里的槽位（ISO/CR/E/G/J/T 等）不受影响。 */
  rotateSlots: ['U', 'A', 'B', 'C', 'D', 'F', 'I', 'V'],
}


/**
 * G2 稳定去重键：同一 `kind + 文件名 + 目标 + 正文 sha` 每次投递完全一致。
 * 接收方可据此把“投递成功但收据未写”造成的重复 followup 判成同一件。
 */
export function stableMessageIdOf (kind, name, target, text) {
  return 'relay-' + createHash('sha256')
    .update(String(kind) + '\u0000' + String(name) + '\u0000' + String(target) + '\u0000' + String(text))
    .digest('hex').slice(0, 32)
}

/** 失败重投的退避（计划纯函数，毫秒）：达到上限 ⇒ null。 */
export function failRetryDelayOf (retryNo, backoffMs) {
  if (!Array.isArray(backoffMs) || backoffMs.length === 0) return null
  const i = Math.max(0, Number(retryNo) - 1)
  if (i >= backoffMs.length) return null
  const ms = Number(backoffMs[i])
  return Number.isFinite(ms) && ms >= 0 ? ms : null
}

/**
 * P1 快车道：只从派单正文里读显式槽位字段，不从正文猜。
 * 兼容 `执行槽位：B`（中英文冒号）与 `target: B`；只认 B/F/I/V。
 */
export function parseAutoDispatchSlot (text) {
  const src = String(text === undefined || text === null ? '' : text)
  const zh = /(?:执行槽位|执行槽)\s*[：:]\s*([BFIV])(?![A-Za-z0-9_])/u.exec(src)
  if (zh !== null) return { slot: zh[1].toUpperCase(), field: '执行槽位' }
  const en = /(?:^|[\r\n])[\s>*_`-]*target\s*[*_`]*\s*[：:]\s*([BFIV])(?![A-Za-z0-9_])/iu.exec(src)
  if (en !== null) return { slot: en[1].toUpperCase(), field: 'target' }
  return null
}

/**
 * v0.7.0 Team Worker 显式路由头解析（只读前 60 行，不猜正文）。
 * 识别：
 *   - 路由: team
 *   - worker: <lower-kebab-name>
 *   - taskId: <optional>
 * 仅在 `- 路由: team` 与实际 worker 同时存在时返回 {worker, taskId}；否则 null。
 */
export function parseTeammateRoute (text) {
  const src = String(text === undefined || text === null ? '' : text)
  const lines = src.split(/\r?\n/u).slice(0, 60)
  let isTeam = false
  let worker = null
  let taskId = null
  let routeCount = 0
  let workerCount = 0
  let taskCount = 0
  for (const raw of lines) {
    const line = raw.trim()
    // 只解析头部块：第一个代码围栏之后都是回函摘录，绝不能把摘录里的文本当路由头。
    // 这修复了 a2u 摘录注入（D03/D04/D05）：关闭开关时摘录里的路由头不得生效。
    if (/^```/u.test(line)) break
    if (/^-\s*(?:路由|route)\s*[:：]\s*team\s*$/iu.test(line)) { isTeam = true; routeCount += 1 }
    const wm = /^-\s*(?:worker|workerName)\s*[:：]\s*`?([^\s`]+)`?\s*$/u.exec(line)
    if (wm !== null) { worker = wm[1]; workerCount += 1 }
    const tm = /^-\s*taskId\s*[:：]\s*`?([^\s`]+)`?\s*$/u.exec(line)
    if (tm !== null) { taskId = tm[1]; taskCount += 1 }
  }
  // 头部必须唯一；重复/冲突一律 fail-closed，避免后写覆盖先写。
  if (!isTeam || routeCount !== 1 || workerCount !== 1 || taskCount > 1) return null
  if (worker.length > 64 || !/^(?!lead$)[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(worker)) return null
  return { worker, taskId }
}

/** P5：`to-A-<taskId>.md` 的 taskId（不含扩展名）；非该形状返回 null。 */
export function autoDispatchTaskIdOf (fileName) {
  const m = /^to-A-(.+)\.md$/u.exec(String(fileName === undefined || fileName === null ? '' : fileName))
  return m === null ? null : m[1]
}

/** P5：`-ad1` / `-r2` 视为新任务，并记录父任务；`-r1` 是普通首件。 */
export function dispatchParentOf (taskId) {
  const m = /(-(?:ad\d+|r[2-9]\d*))$/u.exec(String(taskId === undefined || taskId === null ? '' : taskId))
  return m === null ? null : String(taskId).slice(0, m.index)
}

/**
 * P1-1：解析 outbox/inbox 文件头部的**显式**附件块。只认这种格式，**不从正文猜路径**：
 *
 * <!-- relay-attachments
 * C:\abs\path\a.png
 * C:\abs\path\b.html | 展示名.html
 * -->
 *
 * 每行一个附件：`<绝对路径>` 或 `<绝对路径> | <展示名>`；`#` 开头的行忽略。
 * 返回剥离附件块后的正文 + 附件清单（顺序即发送顺序）。
 */
export function parseAttachmentBlock (text) {
  const src = String(text === undefined || text === null ? '' : text)
  const m = /^<!--\s*relay-attachments?\s*?\r?\n([\s\S]*?)\r?\n-->\s*\r?\n?/.exec(src)
  if (m === null) return { text: src, attachments: [] }
  const attachments = []
  for (const rawLine of m[1].split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) continue
    const pipe = line.indexOf('|')
    const p = (pipe >= 0 ? line.slice(0, pipe) : line).trim()
    const nm = pipe >= 0 ? line.slice(pipe + 1).trim() : ''
    if (p === '') continue
    attachments.push(nm === '' ? { path: p } : { path: p, name: nm })
  }
  return { text: src.slice(m[0].length), attachments }
}

/** 展示名只保留叶子名，去掉路径与路径穿越；调用方不得把路径当名字用。 */
export function sanitizeAttachmentName (name, fallback) {
  const raw = String(name === undefined || name === null || name === '' ? fallback : name)
  const leaf = basename(String(raw).replace(/[\\/]+$/, ''))
  const cleaned = leaf.replace(/[\u0000-\u001f<>:"|?*]/g, '_').trim()
  return cleaned === '' ? 'attachment' : cleaned
}

/** 附件清单的稳定指纹片段（进 G2 去重键；不含字节，重试时不变）。 */
export function attachmentsFingerprint (attachments) {
  if (!Array.isArray(attachments) || attachments.length === 0) return ''
  return attachments
    .map((a) => String(a && a.path) + '\u0001' + String((a && a.name) || ''))
    .join('\u0002')
}

/**
 * `iso-mention-r1`：从 to-ISO 正文中提取 Windows 绝对路径（C:\...）。
 * 只认盘符开头的绝对路径；不猜相对路径。最多取前 2 条（短话不铺长）。
 */
export function isoAbsolutePathsOf (text) {
  const src = String(text === undefined || text === null ? '' : text)
  const out = []
  const seen = new Set()
  const push = (raw) => {
    const p = String(raw || '').trim().replace(/^["']|["']$/g, '').replace(/[，。；;,]+$/u, '').trim()
    if (!/^[A-Za-z]:\\/u.test(p)) return
    if (seen.has(p)) return
    seen.add(p)
    out.push(p)
  }
  for (const line of src.split(/\r?\n/)) {
    for (const seg of line.split(/\s*@\s*/)) {
      const m = /^([A-Za-z]:\\[^|\r\n]+?)(?:\s*\||$)/u.exec(seg.trim())
      if (m !== null) push(m[1])
    }
  }
  return out.slice(0, 2)
}

/**
 * `iso-mention-r1`：to-ISO 只发一句短话（1 个 text block，无 file block）。
 * 有路径 ⇒ `已生成：@路径1 @路径2`；无路径 ⇒ 正文第一句（≤80 字）；仍空 ⇒ 纯文本降级。
 */
export function isoMentionTextOf (text) {
  const paths = isoAbsolutePathsOf(text)
  if (paths.length > 0) return '已生成：' + paths.map((p) => '@' + p).join(' ')
  const parsed = parseAttachmentBlock(text)
  const first = String(parsed.text || text || '')
    .replace(/\r/g, '')
    .split(/[\n。！？!?]/u)[0]
    .trim()
    .replace(/\d{6,}/gu, '…')
  if (first === '') return '已生成：文件已投递'
  return first.length > 80 ? first.slice(0, 80) : first
}

/** 测试/审计：ISO 消息结构断言（只允许 1 个 text block；file block 必须为 0）。 */
export function assertIsoMentionShapeOf (content) {
  const blocks = Array.isArray(content) ? content : []
  const text = blocks.filter((b) => b && b.type === 'text')
  const files = blocks.filter((b) => b && b.type === 'file')
  if (blocks.length !== 1 || text.length !== 1 || files.length !== 0) {
    throw new Error('E_ISO_NOT_TEXT_ONLY: blocks=' + String(blocks.length) + ' text=' + String(text.length) + ' file=' + String(files.length))
  }
  return text[0].text
}

// ══ v0.8.0（2026-12-29 relay-slim）════════════════════════════════════════════
// 目标：relay 只注入「本轮增量变化（Delta）」+ 原件指针；长会话达到硬阈值时换新干净会话。
// 设计约束：
//   · 纯函数可单测（extractStateFileRefs / decideSessionRotation / parseDeltaOf / buildSlimInjection）；
//   · 换新会话必须走可注入 factory（默认 createCleanSessionWithFramework：真实 DSH session 接口），
//     测试用 fake factory，不新建/不杀真实会话；
//   · 用户五段式只用于 U→用户最终回复；relay 内部注入一律 Delta（除非显式标 user-facing）。

/** relay 注入前的固定短约束；系统提示末尾另有同源全文（preset-cordis persona suffix），这里是兜底。 */
export const RELAY_SLIM_FIXED = '【relay 短约束】思考极简、单次推进；禁止过渡/结束词（Good/End/Okay/Now/Final/I will write）、禁止反复自检；回函只写本轮 Delta：【结论】1句 + 【变更/冲突】<=5条（精确路径/数值/sha16）+ 【下一步】1句；冲突以磁盘实测为准即停笔；不复述旧矩阵/历史哈希/旧全文，细节只读原件。U→用户最终回复仍按五段式，内部回函不写五段。'

const DELTA_LIMITS = { conclusion: 140, change: 180, next: 120, maxChanges: 5 }

function deltaClean (s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/`([^`]*)`/gu, '$1')
    .replace(/\*\*|__/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
}

function deltaCap (s, max) {
  const t = deltaClean(s)
  if (t.length <= max) return t
  const cut = t.slice(0, max)
  const m = /[\s\S]*[。；;！？!?]/u.exec(cut)
  if (m !== null && m[0].length >= Math.floor(max * 0.5)) return m[0].trim()
  return cut.trimEnd() + '…'
}

function deltaStripBullet (s) {
  return deltaClean(String(s === undefined || s === null ? '' : s).replace(/^\s*(?:>\s*)?(?:[-*+]\s+|\d+[.)]\s+)/u, ''))
}

/** 行内证据强度：路径/数值/sha16/变更冲突词。 */
function deltaEvidenceScore (s) {
  const t = deltaClean(s)
  let score = 0
  if (/(?:[A-Za-z]:[\\/]|(?:^|[\s（(])(?:local|docs|skills|scripts|tests?|src|lib|sent|inbox|outbox|state|release|config|plugins)[\\/])[^\s，。；;]+/u.test(t)) score += 4
  if (/(?:^|[^0-9a-f])[0-9a-f]{7,16}(?:[^0-9a-f]|$)/u.test(t) || /sha16|sha256|sha1/iu.test(t)) score += 3
  if (/\d[\d,.]*\s*(?:%|B|KB|bytes?|字节|行|条|个)?/u.test(t)) score += 2
  if (/(?:变更|冲突|撤销|更正|修正|改为|更新|替换|未闭合|不签|冻结|统一|PASS|FAIL|BLOCKED|结论|差异|偏差|待|必须|禁止|不得)/iu.test(t)) score += 2
  return score
}

/** 超长证据行：只保留带证据的 `；` 分句，避免把整段旧矩阵原文带回注入。 */
function deltaCompactEvidence (line, max) {
  const s = deltaClean(line)
  if (s.length <= max) return s
  const clauses = s.split(/[；;]/u).map((x) => deltaClean(x)).filter((x) => x !== '')
  const picked = []
  let size = 0
  for (const c of clauses) {
    if (deltaEvidenceScore(c) < 2) continue
    if (size + c.length + 1 > max) continue
    picked.push(c)
    size += c.length + 1
  }
  if (picked.length > 0) return deltaCap(picked.join('；'), max)
  return deltaCap(s, max)
}

/** 状态/矩阵文件路径判定：路径段或文件名含 state/status/matrix/ledger/acceptance/checkpoint/状态/矩阵/台账。 */
function isStateLikeRef (p) {
  const low = String(p).replace(/\\/gu, '/').toLowerCase()
  if (/(?:^|\/)(?:state|states|status|matrix|ledger|checkpoint)(?:\/|$)/u.test(low)) return true
  const base = low.split('/').pop() || ''
  return /(?:state|status|matrix|ledger|acceptance|checkpoint|状态|矩阵|台账)/u.test(base)
}

/** 从注入正文里提取「状态/矩阵文件」引用（纯函数；用于重复回传 >=2 次判定）。 */
export function extractStateFileRefs (text) {
  const src = String(text === undefined || text === null ? '' : text).replace(/\r/gu, '')
  const out = new Set()
  const push = (raw) => {
    let p = String(raw || '').trim().replace(/^[`'"(（\[【]+|[`'"）)\]】]+$/gu, '').replace(/[，。；;,：:]+$/u, '')
    if (p === '') return
    p = p.replace(/\\/gu, '/')
    if (!isStateLikeRef(p)) return
    out.add(p.toLowerCase())
  }
  for (const m of src.matchAll(/[A-Za-z]:[\\/][^\s`"'，。；;（）()]+/gu)) push(m[0])
  for (const m of src.matchAll(/(?:[\p{L}\p{N}_.-]+[\\/])+[\p{L}\p{N}_.-]+\.(?:json|jsonl|md|markdown|csv|ya?ml|txt)/gu)) push(m[0])
  for (const m of src.matchAll(/[\p{L}\p{N}_.-]*(?:state|status|matrix|ledger|acceptance|checkpoint|状态|矩阵|台账)[\p{L}\p{N}_.-]*\.(?:json|jsonl|md|markdown|csv|ya?ml|txt)/giu)) push(m[0])
  const all = [...out].sort()
  // 完整路径与它的裸文件基名同时被匹配时，只留完整路径（否则同一引用被计两次）。
  return all.filter((p) => all.some((q) => q !== p && q.endsWith('/' + p)) === false)
}

/** 纯函数：把本批消息里出现的状态文件引用计数 +1。 */
export function bumpStateRefCounts (counts, refs) {
  const next = { ...(counts !== null && typeof counts === 'object' ? counts : {}) }
  for (const ref of Array.isArray(refs) ? refs : []) {
    if (typeof ref !== 'string' || ref === '') continue
    next[ref] = (Number(next[ref]) || 0) + 1
  }
  return next
}

/** 纯函数：当前重复回传最多的状态文件。 */
export function maxStateRefCount (counts) {
  let best = { ref: null, count: 0 }
  for (const [ref, n] of Object.entries(counts !== null && typeof counts === 'object' ? counts : {})) {
    const c = Number(n) || 0
    if (c > best.count) best = { ref, count: c }
  }
  return best
}

/**
 * 纯函数：长会话换新/压缩判定。
 * stats = { rounds, contextTokens, contextChars, stateRefCounts }
 * 返回 { action: 'none'|'rotate', reasons: [{code,value,threshold,detail,ref?}] }
 */
export function decideSessionRotation (stats = {}, cfg = {}) {
  const rounds = Math.max(0, Number(stats.rounds) || 0)
  const contextTokens = Math.max(0, Number(stats.contextTokens) || 0)
  const contextChars = Math.max(0, Number(stats.contextChars) || 0)
  const counts = stats.stateRefCounts !== null && typeof stats.stateRefCounts === 'object' ? stats.stateRefCounts : {}
  const limitRounds = Number(cfg.rotateRounds ?? 8)
  const limitTokens = Number(cfg.rotateContextTokens ?? 120000)
  const limitChars = Number(cfg.rotateContextChars ?? 240000)
  const limitRefs = Number(cfg.rotateStateRepeats ?? 2)
  const reasons = []
  if (Number.isFinite(limitRounds) && limitRounds > 0 && rounds >= limitRounds) {
    reasons.push({ code: 'ROUNDS', value: rounds, threshold: limitRounds, detail: 'relay 轮数 ' + rounds + ' >= ' + limitRounds })
  }
  if (Number.isFinite(limitTokens) && limitTokens > 0 && contextTokens >= limitTokens) {
    reasons.push({ code: 'CONTEXT_TOKENS', value: contextTokens, threshold: limitTokens, detail: '上下文 token ' + contextTokens + ' >= ' + limitTokens })
  }
  if (Number.isFinite(limitChars) && limitChars > 0 && contextChars >= limitChars) {
    reasons.push({ code: 'CONTEXT_CHARS', value: contextChars, threshold: limitChars, detail: '上下文/注入字符 ' + contextChars + ' >= ' + limitChars })
  }
  const worst = maxStateRefCount(counts)
  if (Number.isFinite(limitRefs) && limitRefs > 0 && worst.ref !== null && worst.count >= limitRefs) {
    reasons.push({ code: 'STATE_REF_REPEAT', value: worst.count, threshold: limitRefs, ref: worst.ref, detail: '同一状态文件重复回传 ' + worst.count + ' >= ' + limitRefs + ': ' + worst.ref })
  }
  return { action: reasons.length > 0 ? 'rotate' : 'none', reasons }
}

/** 纯函数：显式标记的「面向用户」回复（优先于 Delta 瘦身；普通 relay 内部件不应带这些标记）。 */
export function isUserFacingRelayReply (fileName, body) {
  const f = String(fileName === undefined || fileName === null ? '' : fileName)
  const b = String(body === undefined || body === null ? '' : body)
  if (/^to-(?:USER|用户)-/iu.test(f)) return true
  if (/^user-(?:reply|final)-/iu.test(f)) return true
  if (/<!--\s*relay:user-facing\s*-->/iu.test(b)) return true
  if (/^\s*【面向用户[^】]*】/mu.test(b)) return true
  return false
}

/**
 * 纯函数：从回函/派单正文提取极简 Delta。
 * 优先显式 `【结论】/【变更/冲突】/【下一步】`；没有则从 `【本轮处理】`、标题、带路径/数值/sha16 的
 * 证据行回退。用户四/五段式（一句话状态/主要任务/任务进度/必须做/可选做/用户可见验证项）绝不带回注入。
 */
export function parseDeltaOf (text) {
  const raw = String(text === undefined || text === null ? '' : text)
    .replace(/\r\n?/gu, '\n')
    .replace(/<!--[\s\S]*?-->/gu, ' ')
    .trim()
  const info = raw.split('\n').map((line) => ({ text: line, fence: false, excluded: false }))
  let inFence = false
  for (const row of info) {
    if (/^\s*```/u.test(row.text)) { inFence = !inFence; row.fence = true; continue }
    if (inFence) row.fence = true
  }
  let excluded = false
  for (const row of info) {
    if (row.fence) continue
    const hm = /^\s*(?:[-*]\s*)?【([^】]+)】/u.exec(row.text)
    if (hm !== null) {
      excluded = /^(?:下一步用户必须做|下一步用户可选做|当前这段对话的主要任务|任务进度|用户可见验证项)$/u.test(hm[1])
    }
    row.excluded = excluded
  }
  const headerOf = (row) => {
    const m = /^\s*(?:[-*]\s*)?【([^】]+)】\s*(.*)$/u.exec(row.text)
    return m === null ? null : { name: m[1], tail: m[2] }
  }
  const section = (nameRe) => {
    for (let i = 0; i < info.length; i += 1) {
      const row = info[i]
      if (row.fence || row.excluded) continue
      const h = headerOf(row)
      if (h === null || nameRe.test(h.name) === false) continue
      const parts = []
      if (h.tail.trim() !== '') parts.push(h.tail.trim())
      for (let j = i + 1; j < info.length; j += 1) {
        const next = info[j]
        if (next.fence || next.excluded) break
        if (/^\s*(?:[-*]\s*)?【[^】]+】/u.test(next.text)) break
        if (/^\s*#{1,6}\s+/u.test(next.text)) break
        if (next.text.trim() === '') break
        parts.push(next.text.trim())
      }
      return parts
    }
    return null
  }
  const cleanLines = (parts) => (parts || []).map((p) => deltaStripBullet(p)).filter((p) => p !== '')
  const conclusionParts = section(/^结论$/u)
  let changeParts = section(/^(?:变更\/冲突|变更与冲突)$/u)
  if (changeParts === null) {
    const a = section(/^变更$/u) || []
    const b = section(/^冲突$/u) || []
    changeParts = a.length + b.length > 0 ? a.concat(b) : null
  }
  const nextParts = section(/^下一步$/u)
  let conclusion = ''
  let changes = []
  let next = ''
  if (conclusionParts !== null) conclusion = deltaCap(cleanLines(conclusionParts).join(' '), DELTA_LIMITS.conclusion)
  if (changeParts !== null) changes = cleanLines(changeParts).slice(0, DELTA_LIMITS.maxChanges).map((x) => deltaCompactEvidence(x, DELTA_LIMITS.change))
  if (nextParts !== null) next = deltaCap(cleanLines(nextParts).join(' '), DELTA_LIMITS.next)

  if (conclusion === '') {
    for (const row of info) {
      if (row.fence || row.excluded) continue
      const m = /^\s*(?:[-*]\s*)?【本轮处理】\s*(.+)$/u.exec(row.text)
      if (m !== null) { conclusion = deltaCap(m[1], DELTA_LIMITS.conclusion); break }
    }
  }
  if (conclusion === '') {
    for (const row of info) {
      if (row.fence || row.excluded) continue
      const m = /^\s*(?:[-*]\s*)?【结论】\s*(.+)$/u.exec(row.text)
      if (m !== null) { conclusion = deltaCap(m[1], DELTA_LIMITS.conclusion); break }
    }
  }
  if (conclusion === '') {
    for (const row of info) {
      if (row.fence) continue
      const m = /^\s*(?:[-*]\s*)?【一句话状态(?:-\d{1,2}(?::\d{2}){1,2})?】\s*(.+)$/u.exec(row.text)
      if (m !== null) { conclusion = deltaCap(m[1], DELTA_LIMITS.conclusion); break }
    }
  }
  if (conclusion === '') {
    for (const row of info) {
      if (row.fence || row.excluded) continue
      const m = /^\s*#{1,6}\s+(.+)$/u.exec(row.text)
      if (m !== null) { conclusion = deltaCap(m[1], DELTA_LIMITS.conclusion); break }
    }
  }
  if (conclusion === '') {
    for (const row of info) {
      if (row.fence || row.excluded) continue
      const t = row.text.trim()
      if (t === '' || /^[-*]{3,}$/u.test(t) || /^【[^】]+】/u.test(t)) continue
      if (/^(?:类型|规格文件|派单时间|时间|任务号|从哪来|为什么现在做|上游依赖|执行槽位|target|选择器锚点|平台|开发模式)\s*[:：]/iu.test(t)) continue
      conclusion = deltaCap(deltaStripBullet(t), DELTA_LIMITS.conclusion)
      break
    }
  }
  if (conclusion === '') conclusion = '（原文无结论）'

  if (changes.length === 0) {
    const cands = []
    for (let i = 0; i < info.length; i += 1) {
      const row = info[i]
      if (row.fence || row.excluded) continue
      const t = row.text.trim()
      if (t === '' || /^\s*#{1,6}\s+/u.test(t) || /^[-*]{3,}$/u.test(t) || /^```/u.test(t)) continue
      if (/^\s*【[^】]+】/u.test(t)) continue
      if (/^\s*(?:[-*]\s*)?(?:类型|规格文件|派单时间|时间|任务号|从哪来|为什么现在做|上游依赖|执行槽位|target|选择器锚点|平台|开发模式)\s*[:：]/iu.test(t)) continue
      const isBullet = /^\s*(?:[-*+]\s+|\d+[.)]\s+)/u.test(row.text)
      const clean = deltaStripBullet(row.text)
      if (clean === '' || clean === conclusion) continue
      const score = deltaEvidenceScore(clean) + (isBullet ? 1 : 0)
      if (score < 2) continue
      cands.push({ clean, score, i })
    }
    cands.sort((a, b) => (b.score - a.score) || (a.i - b.i))
    for (const c of cands) {
      if (changes.length >= DELTA_LIMITS.maxChanges) break
      const item = deltaCompactEvidence(c.clean, DELTA_LIMITS.change)
      if (item === '' || changes.includes(item)) continue
      changes.push(item)
    }
  }

  if (next === '') {
    for (const row of info) {
      if (row.fence || row.excluded) continue
      const m = /^\s*(?:[-*]\s*)?(?:\*\*)?(?:下一步|回函)(?:\*\*)?\s*[:：]\s*(.+)$/u.exec(row.text)
      if (m !== null) { next = deltaCap(m[1], DELTA_LIMITS.next); break }
    }
  }
  if (next === '') {
    const idx = info.findIndex((r) => !r.fence && !r.excluded && /^\s*#{1,6}\s+回函要求/u.test(r.text))
    if (idx >= 0) {
      for (let j = idx + 1; j < info.length; j += 1) {
        const row = info[j]
        if (row.fence || row.excluded) break
        if (/^\s*#{1,6}\s+/u.test(row.text)) break
        const c = deltaStripBullet(row.text)
        if (c !== '') { next = deltaCap(c, DELTA_LIMITS.next); break }
      }
    }
  }
  if (next === '') next = '无独立下一步；按原件执行。'

  const source = (conclusionParts !== null || changeParts !== null || nextParts !== null) ? 'delta' : 'legacy'
  return { conclusion, changes, next, source }
}

/** 纯函数：生成 relay 注入文本（极简 Delta + 原件指针；用户可见回复保留五段式）。 */
export function buildSlimInjection (opts = {}) {
  const kind = String(opts.kind || 'outbox')
  const fileName = String(opts.fileName || '')
  const body = String(opts.body === undefined || opts.body === null ? '' : opts.body)
  const targetSlot = String(opts.targetSlot || '')
  const pointer = opts.pointer !== null && typeof opts.pointer === 'object' ? opts.pointer : null
  const discipline = opts.discipline === undefined ? RELAY_SLIM_FIXED : String(opts.discipline || '')
  const label = kind === 'team'
    ? '[A 回函直投 · 非用户决策/U 验收] '
    : (kind === 'inbox' ? '[relay] 收到回函文件 ' : '[relay] 下游派单 ')
  const header = label + fileName + (kind === 'team' || targetSlot === '' ? '' : ' · 目标 ' + targetSlot)
  if (opts.userFacing === true || isUserFacingRelayReply(fileName, body)) {
    return header + '\n\n[用户可见回复 · 保留五段式]\n' + body
  }
  const delta = parseDeltaOf(body)
  const out = [header]
  if (discipline !== '') out.push(discipline)
  out.push('【结论】' + delta.conclusion)
  out.push('【变更/冲突】')
  if (delta.changes.length === 0) out.push('- 无（原文未提取到路径/数值/sha16 变更）')
  else for (const c of delta.changes) out.push('- ' + c)
  out.push('【下一步】' + delta.next)
  if (pointer !== null && typeof pointer.path === 'string' && pointer.path !== '') {
    out.push('【原件】' + pointer.path + ' · ' + String(pointer.bytes ?? '?') + 'B · sha16=' + String(pointer.sha16 || '?'))
  }
  return out.join('\n')
}

function normFsPath (p) {
  return String(p === undefined || p === null ? '' : p).replace(/[\\/]+/gu, '/').replace(/\/$/u, '').toLowerCase()
}

/** 定时任务请求映射（与 ctx-session-factory 同口径；换新时尽可能继承旧会话的 active 定时任务）。 */
function scheduleRequestOf (record) {
  const base = { title: String(record?.title ?? '').trim(), prompt: String(record?.prompt ?? '') }
  switch (record?.kind) {
    case 'daily': return { ...base, daily: { time: record.time, time_zone: record.timeZone } }
    case 'weekly': return { ...base, weekly: { time: record.time, time_zone: record.timeZone, weekdays: record.weekdays } }
    case 'cron': return { ...base, cron: { expression: record.expression, time_zone: record.timeZone } }
    case 'every': return { ...base, every_seconds: record.everySeconds }
    case 'at': return { ...base, at: record.scheduledAt }
    default: return null
  }
}

/**
 * 真实 DSH 会话 factory（默认落点；可被 config.sessionFactory 覆盖用于测试）。
 * 动作：同 cwd + 同 agentPreset 新建空会话 → 改标题 → 挂工作区 → 校验 preset/live → 尽力继承旧会话定时任务。
 * 不杀旧会话、不 dispose 旧会话；失败返回 { ok:false, code, error }。
 */
export async function createCleanSessionWithFramework (ctx, opts = {}) {
  const oldSessionId = String(opts.oldSessionId || '')
  const slot = String(opts.slot || '')
  const cwd = String(opts.cwd || '')
  let presetId = String(opts.presetId || '')
  const title = String(opts.title || '')
  if (oldSessionId === '' || cwd === '') return { ok: false, code: 'E_INPUT', error: 'oldSessionId/cwd 必填' }
  if (typeof ctx?.agents?.create !== 'function') return { ok: false, code: 'E_NO_AGENT_CREATE', error: 'ctx.agents.create 不可用' }
  const reg = (() => { try { return ctx.get('workspaceRegistry') } catch (e) { return undefined } })()
  if (reg === undefined || typeof reg.list !== 'function') return { ok: false, code: 'E_NO_WORKSPACE_REGISTRY', error: 'workspaceRegistry 不可用' }
  const ws = reg.list().find((w) => w && normFsPath(w.path) === normFsPath(cwd))
  if (ws === undefined) return { ok: false, code: 'E_WORKSPACE_NOT_FOUND', error: '未找到工作区: ' + cwd, cwd }
  const oldAgent = (() => { try { return ctx.agents.get?.(oldSessionId) } catch (e) { return undefined } })()
  if (presetId === '') {
    try {
      const presets = ctx.get('agentPresets')
      const session = ctx.get('sessions')?.get?.(oldSessionId)
      const sp = ctx.get('sessionProjections')
      const p = session === undefined ? undefined : sp?.stateOf?.(session, 'agentPreset')
      if (typeof p === 'string' && p !== '') presetId = p
      else if (presets?.composedPreset && oldAgent !== undefined) presetId = String(presets.composedPreset(oldAgent.ctx) ?? '')
    } catch (e) {}
  }
  if (presetId === '') presetId = 'cordis'
  // U/A 换新必须能继承旧会话的 active 定时任务；根作用域拿不到 schedule 服务就拒绝（防同槽双会话）。
  const scheduleSvc = (() => { try { return ctx.get('schedule') } catch (e) { return undefined } })()
  if ((slot === 'U' || slot === 'A') && (scheduleSvc === undefined || typeof scheduleSvc.list !== 'function' || typeof scheduleSvc.create !== 'function')) {
    return { ok: false, code: 'E_SCHEDULE_UNAVAILABLE', error: 'U/A 换新需要 schedule 服务继承定时任务；根作用域不可用，拒绝新建以免旧定时任务留在旧会话' }
  }
  const agentOptions = {}
  try {
    if (oldAgent?.options?.provider !== undefined) agentOptions.provider = oldAgent.options.provider
    if (oldAgent?.options?.model !== undefined) agentOptions.model = oldAgent.options.model
  } catch (e) {}
  const sessionId = 'session-' + randomUUID()
  let handle
  try {
    handle = await ctx.agents.create({
      sessionId,
      meta: { cwd, agentPreset: presetId },
      agentOptions,
      setup: async (agentCtx) => {
        const presets = (() => { try { return ctx.get('agentPresets') } catch (e) { return undefined } })()
        if (presets !== undefined && typeof presets.mount === 'function') await presets.mount(agentCtx, presetId)
      },
    })
  } catch (e) {
    return { ok: false, code: 'E_CREATE', error: String((e && e.message) || e), sessionId }
  }
  let renamed = title
  let renameError = null
  try {
    const sessions = ctx.get('sessions')
    const titles = ctx.get('sessionTitle')
    const session = sessions?.get?.(sessionId) ?? handle?.agent?.session
    if (titles !== undefined && session !== undefined && typeof titles.rename === 'function') {
      const snap = titles.rename(session, title)
      renamed = snap?.title ?? title
    } else if (title !== '') renameError = 'sessionTitle/sessions 不可用'
  } catch (e) { renameError = String((e && e.message) || e) }
  let workspaceAttached = false
  try {
    await ws.attachSession(sessionId)
    workspaceAttached = true
    try {
      const fresh = reg.list().find((w) => w && w.id === ws.id)
      if (Array.isArray(fresh?.sessionIds)) workspaceAttached = fresh.sessionIds.includes(sessionId)
    } catch (e) {}
  } catch (e) { workspaceAttached = false }
  let schedule = { attempted: false, ok: true, created: 0, failed: [] }
  try {
    const svc = scheduleSvc
    if (svc !== undefined && typeof svc.list === 'function' && typeof svc.create === 'function') {
      schedule = { attempted: true, ok: true, created: 0, failed: [] }
      let records = []
      try { records = await svc.list({ sessionId: oldSessionId }) } catch (e) { records = []; schedule.error = String((e && e.message) || e) }
      for (const rec of Array.isArray(records) ? records : []) {
        const req = scheduleRequestOf(rec)
        if (req === null) { schedule.failed.push({ id: rec?.id, reason: 'unsupported-kind' }); continue }
        try {
          const created = await svc.create(sessionId, req)
          schedule.created += 1
          try { await svc.delete({ sessionId: oldSessionId, id: rec.id }) } catch (de) { schedule.failed.push({ id: rec?.id, op: 'delete', error: String((de && de.message) || de) }) }
          if (created?.id === undefined) schedule.failed.push({ id: rec?.id, reason: 'no-id' })
        } catch (ce) { schedule.failed.push({ id: rec?.id, op: 'create', error: String((ce && ce.message) || ce) }) }
      }
      schedule.ok = schedule.failed.length === 0
    }
  } catch (e) { schedule = { attempted: true, ok: false, created: 0, failed: [{ error: String((e && e.message) || e) }] } }
  const agent = (() => { try { return ctx.agents.get?.(sessionId) ?? handle?.agent } catch (e) { return handle?.agent } })()
  let composed = null
  try {
    const presets = ctx.get('agentPresets')
    if (presets?.composedPreset && agent !== undefined) composed = presets.composedPreset(agent.ctx) ?? null
  } catch (e) {}
  if (agent === undefined || workspaceAttached === false || composed === null) {
    try { await handle?.dispose?.() } catch (e) {}
    const code = workspaceAttached === false ? 'E_WORKSPACE_ATTACH_FAILED' : (composed === null ? 'E_MUTE' : 'E_NO_AGENT')
    return {
      ok: false,
      code,
      sessionId,
      workspaceAttached,
      preset: composed,
      error: code === 'E_WORKSPACE_ATTACH_FAILED' ? '新会话未能挂进工作区，已回收' : (code === 'E_MUTE' ? '新会话未挂上预设（哑会话），已回收' : '新会话未上线，已回收'),
    }
  }
  return {
    ok: true,
    sessionId,
    title: renamed,
    preset: composed,
    presetRequested: presetId,
    workspace: { id: ws.id, path: ws.path },
    workspaceAttached,
    renameError,
    schedule,
  }
}

/** Resolve the preset id the framework actually composed for one Agent. */
function presetOfAgent(ctx, agent) {
  if (!agent) return null
  try {
    const sc = ctx.get('sessionController')
    if (sc && typeof sc.presetForSession === 'function' && agent.session) {
      const p = sc.presetForSession(agent.session)
      if (typeof p === 'string' && p !== '') return p
    }
  } catch (e) {}
  for (const key of ['composedPreset', 'preset', 'agentPreset']) {
    try { const p = agent[key]; if (typeof p === 'string' && p !== '') return p } catch (e) {}
  }
  try {
    const sp = ctx.get('sessionProjections')
    if (sp && typeof sp.stateOf === 'function' && agent.session) {
      const p = sp.stateOf(agent.session, 'agentPreset')
      if (typeof p === 'string' && p !== '') return p
    }
  } catch (e) {}
  return null
}

/**
 * 唤醒一个冷会话，优先走框架按需恢复通道：
 *   ① typert lookup 'agent' (session-controller 的 resolveAgent)
 *   ② sessionController.resolveAgent
 *   ③ agents.resume + mountPresetOnWake（只挂预设）
 * 返回 { via, agent, preset, error }；preset 为空 = 可能是哑会话，调用方记 WAKE-mute。
 */
export async function wakeViaFramework(ctx, targetId, slot = '') {
  let error = null
  try {
    const typert = ctx.get('typert')
    const lookup = typert && typert.lookups && typeof typert.lookups.get === 'function'
      ? typert.lookups.get('agent')
      : undefined
    if (lookup && typeof lookup.resolve === 'function') {
      const agent = await lookup.resolve(targetId)
      if (agent) return { via: 'lookup', agent: agent, preset: presetOfAgent(ctx, agent), error: null }
    }
  } catch (e) { error = 'lookup: ' + (e && e.message ? e.message : String(e)) }

  try {
    const sc = ctx.get('sessionController')
    if (sc && typeof sc.resolveAgent === 'function') {
      const found = await sc.resolveAgent(targetId)
      if (found && found.agent) return { via: 'sessionController', agent: found.agent, preset: presetOfAgent(ctx, found.agent), error: null }
      if (found && found.error) error = 'sessionController: ' + (found.error.message || String(found.error))
    }
  } catch (e) { error = 'sessionController: ' + (e && e.message ? e.message : String(e)) }

  try {
    const presets = ctx.get('agentPresets')
    let presetId
    if (presets && typeof presets.resolve === 'function') {
      try { const r = await presets.resolve(undefined); presetId = r && r.id } catch (e) {}
    }
    const setup = async (agentCtx, agent) => {
      if (presets && presetId && typeof presets.mount === 'function') await presets.mount(agentCtx, presetId)
    }
    const handle = await ctx.agents.resume({ resumeSessionId: targetId, setup: setup })
    const agent = handle && (handle.agent || handle)
    if (agent) return { via: 'resume', agent: agent, preset: presetOfAgent(ctx, agent), error: null }
  } catch (e) { error = 'resume: ' + (e && e.message ? e.message : String(e)) }

  return { via: 'none', agent: null, preset: null, error: error }
}

export function apply(ctx, config = {}) {
  const cfg = { ...DEFAULTS, ...(config || {}) }
  /** v0.7.0：延迟取 Agent Teams 服务；不放进 inject，避免无 Agent Teams 的 profile 启动失败。 */
  const teamServiceOf = () => { try { return ctx.get('agentTeams') } catch (e) { return undefined } }
  const BASE = cfg.base
  const DIR = {
    outbox: join(BASE, 'outbox'),
    inbox: join(BASE, 'inbox'),
    state: join(BASE, 'state'),
    sent: join(BASE, 'sent'),
    failed: join(BASE, 'failed'),
    failedArchive: join(BASE, 'failed-archive'),
    log: join(BASE, 'log'),
  }
  const LOG = join(BASE, 'relay.log')
  const MAP = join(BASE, 'session-map.json')
  const LEDGER = join(DIR.state, 'dispatch-ledger.json')
  const state = {
    startedAt: new Date().toISOString(),
    plugin: name + '@0.8.0',
    base: BASE,
    slim: cfg.slim,
    sessionRotate: cfg.sessionRotate,
    rotateSlots: Array.isArray(cfg.rotateSlots) ? cfg.rotateSlots.join(',') : String(cfg.rotateSlots),
    slimDeliveries: 0,
    slimLegacy: 0,
    sessionRotations: 0,
    sessionRotateFails: 0,
    rotationDeferred: 0,
    lastRotation: null,
    lastRotateError: null,
    crashSlot: cfg.crashSlot,
    crashQuietMs: cfg.crashQuietMs,
    crashMaxHoldMs: cfg.crashMaxHoldMs,
    failedArchive: DIR.failedArchive,
    failedPending: 0,
    ticks: 0,
    sent: 0,
    inbox: 0,
    crashBatches: 0,
    crashBriefs: 0,
    held: 0,
    skipped: 0,
    failed: 0,
    retries: 0,
    lastError: null,
    route: 'pending',
    routeAttempts: 0,
    crashRoute: 'pending',
    steps: [],
    autoWake: cfg.autoWake,
    wakeMinAgeMs: cfg.wakeMinAgeMs,
    wakeAttempts: 0,
    wakes: 0,
    wakeFails: 0,
    wakeMute: 0,
    wakeTooEarly: 0,
    wakeSkipped: 0,
    wakeCooldown: 0,
    wakeViaLookup: 0,
    wakeViaSessionController: 0,
    wakeViaResume: 0,
    lastWakeMute: null,
    recoveredParked: 0,
    renamedDuplicates: 0,
    failRetries: 0,
    failAlerts: 0,
    autoDispatched: 0,
    autoDeduped: 0,
    autoDispatchErrors: 0,
  }
  const step = (s) => {
    try {
      state.steps.push(new Date().toISOString().slice(11, 19) + ' ' + s)
      if (state.steps.length > 50) state.steps.shift()
    } catch (e) {}
  }
  const logLine = (line) => {
    try { appendFileSync(LOG, new Date().toISOString() + ' ' + line + '\n') }
    catch (e) { try { ctx.logger?.warn?.('dsh-relay-watch: log append failed: ' + (e && e.message)) } catch (_) {} }
  }

  for (const key of Object.keys(DIR)) {
    try { mkdirSync(DIR[key], { recursive: true }) } catch (e) { logLine('MKDIR-FAIL ' + key + ' :: ' + (e && e.message)) }
  }

  // ── 启动即读收据：重启不重复投递 ──
  const done = new Set()
  const retries = new Map()
  try {
    for (const f of readdirSync(DIR.state)) {
      if (f.endsWith('.done')) done.add(f.slice(0, -'.done'.length))
    }
    // 收据键统一成"带侧别前缀"：把**本次运行内存里**的旧式裸键也迁移过来（纯内存别名，
    // 盘上不动）⇒ 同一次运行内两侧不再互相冒充（2026-10-08）。
    for (const k of Array.from(done)) { if (!k.startsWith('inbox-') && !k.startsWith('outbox-')) done.add('outbox-' + k) }
  } catch (e) { logLine('RECEIPT-BOOT-FAIL :: ' + (e && e.message)) }
  step('boot: receipts=' + done.size)

  // ── 会话花名册（只读叶片字段）──
  const roster = () => {
    const rows = []
    try {
      const live = ctx.agents.list()
      const liveIds = []
      for (const a of live) { try { if (a && typeof a.id === 'string') liveIds.push(a.id) } catch (e) {} }
      const sessions = ctx.get('sessions')
      const titles = ctx.get('sessionTitle')
      const list = sessions === undefined ? [] : sessions.list()
      for (const s of list) {
        if (!s) continue
        const id = String(s.id)
        let title = null
        if (titles !== undefined) {
          try { const t = titles.get(s); if (typeof t === 'string') title = t; else if (t && typeof t.title === 'string') title = t.title } catch (e) { title = null }
        }
        let cwd = null
        try { const h = s.header; if (h && typeof h.cwd === 'string') cwd = h.cwd } catch (e) { cwd = null }
        rows.push({ id: id, title: title, cwd: cwd, live: liveIds.indexOf(id) >= 0 })
      }
      return { at: new Date().toISOString(), total: rows.length, liveCount: liveIds.length, rows: rows }
    } catch (e) { return { at: new Date().toISOString(), error: String(e && e.message), rows: rows } }
  }
  const writeStatusFiles = () => {
    try { writeFileSync(join(DIR.state, 'relay-status.json'), JSON.stringify(state, null, 1)) } catch (e) { state.lastError = 'status-write :: ' + (e && e.message) }
    try { writeFileSync(join(DIR.state, 'sessions.json'), JSON.stringify(roster(), null, 1)) } catch (e) { state.lastError = 'roster-write :: ' + (e && e.message) }
  }

  const listFiles = (dir) => {
    try {
      return readdirSync(dir)
        .filter((n) => { try { return statSync(join(dir, n)).isFile() } catch (e) { return false } })
        .map((n) => { let m = 0; try { m = statSync(join(dir, n)).mtimeMs } catch (e) {} return { name: n, mtimeMs: m } })
    } catch (e) { state.lastError = 'list ' + dir + ' :: ' + (e && e.message); return [] }
  }
  const readIfExists = (p) => {
    try { return existsSync(p) ? readFileSync(p, 'utf8') : undefined }
    catch (e) { state.lastError = 'read ' + p + ' :: ' + (e && e.message); return undefined }
  }
  const writeReceipt = (key, text) => {
    try { writeFileSync(join(DIR.state, key + '.done'), text, { flag: 'wx' }); done.add(key); return true }
    catch (e) {
      if (e && e.code === 'EEXIST') { done.add(key); return true }
      state.lastError = 'receipt ' + key + ' :: ' + (e && e.message)
      logLine('RECEIPT-FAIL ' + key + ' :: ' + (e && e.message))
      return false
    }
  }
  const parkFile = (fromDir, fileName, target) => {
    try {
      const to = join(target, fileName)
      renameSync(join(fromDir, fileName), existsSync(to) ? join(target, fileName + '.' + Date.now()) : to)
      return true
    } catch (e) { state.lastError = 'park ' + fileName + ' :: ' + (e && e.message); return false }
  }
  /** P5：dispatch-ledger 读写；status 只允许 pending / dispatched / skipped 三态。 */
  const readLedger = () => {
    try {
      const raw = readIfExists(LEDGER)
      const j = raw === undefined ? {} : JSON.parse(raw)
      return j && typeof j === 'object' && j.entries && typeof j.entries === 'object' ? j : { version: 1, entries: {} }
    } catch (e) {
      state.lastError = 'ledger-read :: ' + (e && e.message)
      return { version: 1, entries: {} }
    }
  }
  const writeLedger = (ledger) => {
    try {
      ledger.updatedAt = new Date().toISOString()
      writeFileSync(LEDGER, JSON.stringify(ledger, null, 2) + '\n', 'utf8')
      return true
    } catch (e) {
      state.autoDispatchErrors += 1
      state.lastError = 'ledger-write :: ' + (e && e.message)
      logLine('AUTO-DISPATCH-LEDGER-FAIL :: ' + ((e && e.message) || String(e)))
      return false
    }
  }
  const ledgerEntryOf = (taskId) => readLedger().entries[taskId]
  const ledgerClaim = (taskId, meta) => {
    const ledger = readLedger()
    const prev = ledger.entries[taskId]
    if (prev && (prev.status === 'pending' || prev.status === 'dispatched' || prev.status === 'skipped')) {
      return { ok: false, previous: prev }
    }
    ledger.entries[taskId] = { ...meta, taskId, status: 'pending', at: new Date().toISOString() }
    return writeLedger(ledger) ? { ok: true } : { ok: false, error: 'ledger-write' }
  }
  const ledgerFinish = (taskId, status, meta) => {
    const ledger = readLedger()
    const prev = ledger.entries[taskId] || {}
    ledger.entries[taskId] = { ...prev, ...meta, taskId, status, at: new Date().toISOString() }
    return writeLedger(ledger)
  }
  const ledgerRelease = (taskId) => {
    const ledger = readLedger()
    if (ledger.entries[taskId] && ledger.entries[taskId].status === 'pending') {
      delete ledger.entries[taskId]
      return writeLedger(ledger)
    }
    return true
  }
  const writeAutoDispatchedMarker = (taskId, payload) => {
    try {
      writeFileSync(join(DIR.state, 'outbox-' + taskId + '.auto-dispatched.json'), JSON.stringify(payload, null, 2) + '\n', 'utf8')
      return true
    } catch (e) {
      state.autoDispatchErrors += 1
      state.lastError = 'auto-marker :: ' + (e && e.message)
      logLine('AUTO-DISPATCH-MARKER-FAIL ' + taskId + ' :: ' + ((e && e.message) || String(e)))
      return false
    }
  }
  /**
   * P1-1：附件异步落库缓存。tick 本身保持**同步**（G2 测试与既有状态机依赖同步收据/park），
   * 带附件的件先在缓存里起一次异步保存，保存完成后的下一个 tick 用 `file` block 投递；
   * 保存失败 ⇒ 降级为文本（不丢件）。
   */
  const attachCache = new Map()
  const ensureAttachments = (attachments) => {
    const key = attachmentsFingerprint(attachments)
    const hit = attachCache.get(key)
    if (hit !== undefined) return hit
    const entry = { ready: false, blocks: [], degraded: [] }
    attachCache.set(key, entry)
    let store
    try { store = ctx.get('attachments') } catch (e) { store = undefined }
    if (store === undefined || store === null || typeof store.saveFile !== 'function') {
      entry.degraded = attachments.map((a) => String(a && a.path) + ' :: no-attachment-store')
      entry.ready = true
      state.attachmentDegraded = (state.attachmentDegraded || 0) + entry.degraded.length
      logLine('ATTACH-DEGRADED ' + entry.degraded.length + ' :: no-attachment-store')
      return entry
    }
    void (async () => {
      for (const a of attachments) {
        const p = String((a && a.path) || '')
        try {
          if (p === '') throw new Error('empty-path')
          const bytes = readFileSync(p)
          const name = sanitizeAttachmentName(a && a.name, basename(p))
          const ref = await store.saveFile({ data: new Uint8Array(bytes), name })
          entry.blocks.push({ type: 'file', attachment: ref })
        } catch (e) {
          entry.degraded.push(p + ' :: ' + ((e && e.message) || String(e)))
        }
      }
      if (entry.degraded.length > 0) {
        state.attachmentDegraded = (state.attachmentDegraded || 0) + entry.degraded.length
        logLine('ATTACH-DEGRADED ' + entry.degraded.length + ' :: ' + entry.degraded.join(' ; '))
      }
      if (entry.blocks.length > 0) {
        state.attachmentsSent = (state.attachmentsSent || 0) + entry.blocks.length
        logLine('ATTACH ' + entry.blocks.length + ' saved')
      }
      entry.ready = true
    })().catch((e) => {
      entry.degraded = attachments.map((a) => String(a && a.path) + ' :: ' + ((e && e.message) || String(e)))
      entry.ready = true
      logLine('ATTACH-ERROR :: ' + ((e && e.message) || String(e)))
    })
    return entry
  }
  const deliver = (targetId, text, messageId, preSaved) => {
    const agent = ctx.agents.get(targetId)
    if (agent === undefined) return { ok: false, reason: 'no-live-agent' }
    if (typeof agent.followup !== 'function') return { ok: false, reason: 'no-followup-api' }
    let body = text
    let extra = []
    if (preSaved !== undefined && preSaved !== null) {
      extra = Array.isArray(preSaved.blocks) ? preSaved.blocks : []
      const degraded = Array.isArray(preSaved.degraded) ? preSaved.degraded : []
      if (degraded.length > 0) body = text + '\n\n[relay] 附件未上传（降级为文本）：\n- ' + degraded.join('\n- ')
    }
    try {
      agent.followup({
        // G2：稳定去重键（同一文件+目标+内容每次投递一致）；无 key 的旧调用仍可用。
        id: messageId || ('relay-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7)),
        role: 'user',
        content: [{ type: 'text', text: body }, ...extra],
        source: { kind: 'user' },
      })
      return { ok: true, attachments: extra.length }
    } catch (e) { return { ok: false, reason: 'followup-threw: ' + (e && e.message) } }
  }

  // ══ v0.8.0 relay-slim：长会话换新（干净会话）统计/判定/执行 ═══════════════════
  const SLIM_STATE = join(DIR.state, 'relay-slim-state.json')
  const rotationInFlight = new Set()
  const rotationLast = new Map() // slot -> { at, ok }
  const readSlimState = () => {
    let j
    try { j = JSON.parse(readIfExists(SLIM_STATE) || '{}') } catch (e) { j = {} }
    if (j === null || typeof j !== 'object' || Array.isArray(j)) j = {}
    if (j.slots === null || typeof j.slots !== 'object' || Array.isArray(j.slots)) j.slots = {}
    if (!Array.isArray(j.rotations)) j.rotations = []
    if (j.version === undefined) j.version = 1
    return j
  }
  const writeSlimState = (j) => {
    try {
      j.updatedAt = new Date().toISOString()
      if (j.rotations.length > 30) j.rotations = j.rotations.slice(-30)
      writeFileSync(SLIM_STATE, JSON.stringify(j, null, 1) + '\n', 'utf8')
      return true
    } catch (e) {
      state.lastError = 'slim-state-write :: ' + (e && e.message)
      logLine('SLIM-STATE-WRITE-FAIL :: ' + ((e && e.message) || String(e)))
      return false
    }
  }
  const sessionOfId = (id) => {
    try {
      const a = ctx.agents.get(id)
      if (a && a.session !== undefined) return a.session
    } catch (e) {}
    try { return ctx.get('sessions')?.get?.(id) } catch (e) { return undefined }
  }
  const rosterRowOf = (id) => {
    try {
      const j = JSON.parse(readFileSync(join(DIR.state, 'sessions.json'), 'utf8'))
      return (Array.isArray(j.rows) ? j.rows : []).find((r) => r !== null && typeof r === 'object' && r.id === id) ?? null
    } catch (e) { return null }
  }
  /** 读出旧会话的 title/cwd/preset（供换新 factory 用；读不到则空串，由 factory 报错）。 */
  const sessionInfoOf = (id, slot, stored) => {
    const s = sessionOfId(id)
    const agent = (() => { try { return ctx.agents.get(id) } catch (e) { return undefined } })()
    let title = null
    try {
      const t = ctx.get('sessionTitle')?.get?.(s)
      if (typeof t === 'string') title = t
      else if (t !== null && typeof t === 'object' && typeof t.title === 'string') title = t.title
    } catch (e) {}
    const row = rosterRowOf(id)
    if ((title === null || title === '') && row && typeof row.title === 'string') title = row.title
    if ((title === null || title === '') && stored && typeof stored.title === 'string') title = stored.title
    let cwd = null
    try {
      const h = s?.header
      if (h && typeof h.cwd === 'string') cwd = h.cwd
      else if (s?.meta && typeof s.meta.cwd === 'string') cwd = s.meta.cwd
    } catch (e) {}
    if ((cwd === null || cwd === '') && row && typeof row.cwd === 'string') cwd = row.cwd
    if ((cwd === null || cwd === '') && stored && typeof stored.cwd === 'string') cwd = stored.cwd
    let preset = null
    try {
      const presets = ctx.get('agentPresets')
      if (presets !== undefined && typeof presets.composedPreset === 'function' && agent !== undefined) preset = presets.composedPreset(agent.ctx) ?? null
    } catch (e) {}
    if (!preset && agent !== undefined) preset = presetOfAgent(ctx, agent)
    if (!preset) {
      try {
        const sp = ctx.get('sessionProjections')
        if (sp !== undefined && typeof sp.stateOf === 'function' && s !== undefined) {
          const p = sp.stateOf(s, 'agentPreset')
          if (typeof p === 'string' && p !== '') preset = p
        }
      } catch (e) {}
    }
    if (!preset && stored && typeof stored.preset === 'string') preset = stored.preset
    return { title: title || '', cwd: cwd || '', preset: preset || '' }
  }
  const contextTokensOf = (id) => {
    try {
      const sp = ctx.get('sessionProjections')
      if (sp === undefined || typeof sp.stateOf !== 'function') return 0
      const s = sessionOfId(id)
      if (s === undefined) return 0
      const p = sp.stateOf(s, 'contextPressure')
      let n = Number(p?.projectedTokens ?? p?.pressureTokens ?? p?.surfaceTokens)
      if (!Number.isFinite(n)) {
        const b = sp.stateOf(s, 'contextBreakdown')
        n = Number(b?.surfaceTokens)
      }
      return Number.isFinite(n) && n > 0 ? n : 0
    } catch (e) { return 0 }
  }
  const slotStateOf = (slimState, slot, targetId) => {
    const prev = slimState.slots[slot]
    if (prev !== null && typeof prev === 'object' && prev.sessionId === targetId) return prev
    const fresh = { sessionId: targetId, rounds: 0, injectedChars: 0, stateRefs: {}, createdAt: new Date().toISOString() }
    slimState.slots[slot] = fresh
    return fresh
  }
  const rotationCooling = (slot) => {
    const last = rotationLast.get(slot)
    if (last === undefined) return false
    if (last.ok === true) return false
    return Date.now() - last.at < Math.max(1000, Number(cfg.rotateCooldownMs) || 0)
  }
  const rotationStatsOf = (slot, targetId, slimState) => {
    const st = slimState.slots[slot]
    if (st === undefined || st === null || st.sessionId !== targetId) {
      return { rounds: 0, contextChars: 0, stateRefCounts: {}, contextTokens: contextTokensOf(targetId), stored: null }
    }
    return {
      rounds: Number(st.rounds) || 0,
      contextChars: Number(st.injectedChars) || 0,
      stateRefCounts: st.stateRefs !== null && typeof st.stateRefs === 'object' ? st.stateRefs : {},
      contextTokens: contextTokensOf(targetId),
      stored: st,
    }
  }
  const startRotation = (slot, targetId, decision, trigger = 'gate') => {
    if (rotationInFlight.has(slot)) return
    rotationInFlight.add(slot)
    const run = async () => {
      const slimState = readSlimState()
      const st = slimState.slots[slot]
      if (st !== undefined && st !== null && st.sessionId !== targetId) return { ok: false, code: 'E_SESSION_CHANGED' }
      const info = sessionInfoOf(targetId, slot, st)
      if (info.cwd === '') {
        const err = { at: new Date().toISOString(), slot, old: targetId, code: 'E_NO_CWD', error: '无法确定旧会话 cwd，拒绝建新会话' }
        state.sessionRotateFails += 1
        state.lastRotateError = err
        rotationLast.set(slot, { at: Date.now(), ok: false })
        logLine('SLIM-ROTATE-FAIL ' + slot + ' ' + targetId + ' :: ' + err.code)
        return { ok: false, ...err }
      }
      const baseTitle = info.title || (st && st.title) || (slot + '·续')
      const title = baseTitle + String(cfg.rotateTitleSuffix || '')
      const presetId = info.preset || (st && st.preset) || 'cordis'
      const factory = typeof cfg.sessionFactory === 'function' ? cfg.sessionFactory : createCleanSessionWithFramework
      let created
      try {
        created = await factory(ctx, {
          slot,
          oldSessionId: targetId,
          oldTitle: baseTitle,
          title,
          titleSuffix: cfg.rotateTitleSuffix,
          cwd: info.cwd,
          presetId,
          reasons: decision.reasons,
        })
      } catch (e) {
        created = { ok: false, code: 'E_FACTORY_THREW', error: String((e && e.message) || e) }
      }
      if (created === null || typeof created !== 'object' || created.ok !== true || typeof created.sessionId !== 'string' || created.sessionId === '' || created.sessionId === targetId) {
        const err = { at: new Date().toISOString(), slot, old: targetId, code: String((created && created.code) || 'E_FACTORY'), error: String((created && created.error) || 'factory 未返回新 sessionId') }
        state.sessionRotateFails += 1
        state.lastRotateError = err
        rotationLast.set(slot, { at: Date.now(), ok: false })
        logLine('SLIM-ROTATE-FAIL ' + slot + ' ' + targetId + ' :: ' + err.code + ' ' + err.error)
        return { ok: false, ...err }
      }
      // CAS：只把 map 从 targetId 改到新 id；若期间已被人工/别的实例改指，则不覆盖。
      let map = {}
      try { map = JSON.parse(readIfExists(MAP) || '{}') } catch (e) { map = {} }
      if (map === null || typeof map !== 'object' || Array.isArray(map)) map = {}
      if (map.slots === null || typeof map.slots !== 'object' || Array.isArray(map.slots)) map.slots = {}
      if (map.slots[slot] !== targetId) {
        const err = { at: new Date().toISOString(), slot, old: targetId, new: created.sessionId, code: 'E_MAP_MOVED', error: 'session-map 槽位已不是旧 id（外部换手？），不覆盖' }
        state.sessionRotateFails += 1
        state.lastRotateError = err
        rotationLast.set(slot, { at: Date.now(), ok: false })
        logLine('SLIM-ROTATE-ABORT ' + slot + ' ' + targetId + ' :: ' + err.code + ' (new=' + created.sessionId + ' 未接入)')
        return { ok: false, ...err }
      }
      const atIso = new Date().toISOString()
      const reasonText = decision.reasons.map((r) => r.detail).join('；')
      try { writeFileSync(MAP + '.bak-before-relay-slim-rotate-' + Date.now(), JSON.stringify(map, null, 1) + '\n', 'utf8') } catch (e) {}
      const oldMeta = map.slots_meta !== null && typeof map.slots_meta === 'object' && typeof map.slots_meta[slot] === 'string' ? map.slots_meta[slot] : ''
      map.slots[slot] = created.sessionId
      if (map.slots_meta === null || typeof map.slots_meta !== 'object' || Array.isArray(map.slots_meta)) map.slots_meta = {}
      map.slots_meta[slot] = (oldMeta !== '' ? oldMeta + ' ｜ ' : '')
        + '**relay-slim 自动换新（' + atIso + '）**：旧 ' + targetId + ' → 新 ' + created.sessionId
        + '；原因 ' + reasonText + '；预设 ' + presetId + '；回滚：把 slots.' + slot + ' 改回旧 id 并重启（旧会话未删，可恢复）'
      let mapWritten = false
      try {
        const tmp = MAP + '.tmp-relay-slim-' + process.pid
        writeFileSync(tmp, JSON.stringify(map, null, 1) + '\n', 'utf8')
        try { renameSync(tmp, MAP); mapWritten = true } catch (e1) {
          try { writeFileSync(MAP, JSON.stringify(map, null, 1) + '\n', 'utf8'); mapWritten = true } catch (e2) { mapWritten = false }
          try { rmSync(tmp, { force: true }) } catch (e3) {}
        }
      } catch (e) { mapWritten = false }
      if (!mapWritten) {
        const err = { at: atIso, slot, old: targetId, new: created.sessionId, code: 'E_MAP_WRITE', error: 'session-map 写入失败' }
        state.sessionRotateFails += 1
        state.lastRotateError = err
        rotationLast.set(slot, { at: Date.now(), ok: false })
        logLine('SLIM-ROTATE-FAIL ' + slot + ' ' + targetId + ' :: E_MAP_WRITE')
        return { ok: false, ...err }
      }
      slimState.slots[slot] = {
        sessionId: created.sessionId,
        rounds: 0,
        injectedChars: 0,
        stateRefs: {},
        createdAt: atIso,
        rotatedAt: atIso,
        title: created.title || title,
        preset: created.preset || presetId,
        cwd: info.cwd,
      }
      slimState.rotations.push({
        at: atIso,
        slot,
        oldSessionId: targetId,
        newSessionId: created.sessionId,
        title: created.title || title,
        preset: created.preset || presetId,
        trigger,
        reasons: decision.reasons,
      })
      writeSlimState(slimState)
      state.sessionRotations += 1
      state.lastRotation = { at: atIso, slot, old: targetId, new: created.sessionId, title: created.title || title, reasons: decision.reasons.map((r) => r.code), trigger }
      if (created.schedule && created.schedule.attempted === false) {
        logLine('SLIM-ROTATE-SCHEDULE-SKIP ' + slot + ' ' + targetId + ' -> ' + created.sessionId + ' :: 根作用域无 schedule 服务，未继承定时任务' + (slot === 'U' || slot === 'A' ? '（U/A 本应被 factory 拒绝，请检查）' : ''))
      }
      rotationLast.set(slot, { at: Date.now(), ok: true })
      logLine('SLIM-ROTATE ' + slot + ' ' + targetId + ' -> ' + created.sessionId + ' :: ' + reasonText + ' preset=' + (created.preset || presetId) + ' trigger=' + trigger)
      step('slim-rotate ' + slot + ' ' + targetId + ' -> ' + created.sessionId)
      return { ok: true, sessionId: created.sessionId, slot, old: targetId }
    }
    void run().catch((e) => {
      state.sessionRotateFails += 1
      const err = { at: new Date().toISOString(), slot, old: targetId, code: 'E_ROTATE_THROW', error: String((e && e.message) || e) }
      state.lastRotateError = err
      rotationLast.set(slot, { at: Date.now(), ok: false })
      logLine('SLIM-ROTATE-THROW ' + slot + ' ' + targetId + ' :: ' + err.error)
    }).finally(() => { rotationInFlight.delete(slot) })
  }
  /** 投递前闸门：换新中或达到阈值 ⇒ true（本轮 defer，不投旧会话）。失败冷却期内返回 false（继续投，不卡队列）。 */
  const rotationGate = (slot, targetId) => {
    if (cfg.sessionRotate !== true) return false
    if (!Array.isArray(cfg.rotateSlots) || cfg.rotateSlots.includes(slot) === false) return false
    if (typeof targetId !== 'string' || targetId === '' || targetId.startsWith('session-pending-')) return false
    if (rotationInFlight.has(slot)) { state.rotationDeferred += 1; return true }
    if (rotationCooling(slot)) return false
    const slimState = readSlimState()
    const stats = rotationStatsOf(slot, targetId, slimState)
    const decision = decideSessionRotation({
      rounds: stats.rounds,
      contextTokens: stats.contextTokens,
      contextChars: stats.contextChars,
      stateRefCounts: stats.stateRefCounts,
    }, cfg)
    if (decision.action === 'rotate') {
      state.rotationDeferred += 1
      startRotation(slot, targetId, decision, 'pre-delivery')
      return true
    }
    return false
  }
  /** 后台每 tick 检查：只对「relay 连续会话」（slim state 存在且 sessionId 匹配）生效。 */
  const rotationTick = (slots) => {
    if (cfg.sessionRotate !== true) return
    if (!Array.isArray(cfg.rotateSlots) || cfg.rotateSlots.length === 0) return
    const slimState = readSlimState()
    for (const [slot, targetId] of Object.entries(slots || {})) {
      if (cfg.rotateSlots.includes(slot) === false) continue
      if (typeof targetId !== 'string' || targetId === '' || targetId.startsWith('session-pending-')) continue
      if (rotationInFlight.has(slot) || rotationCooling(slot)) continue
      const st = slimState.slots[slot]
      if (st === undefined || st === null || st.sessionId !== targetId) continue
      const stats = rotationStatsOf(slot, targetId, slimState)
      const decision = decideSessionRotation({
        rounds: stats.rounds,
        contextTokens: stats.contextTokens,
        contextChars: stats.contextChars,
        stateRefCounts: stats.stateRefCounts,
      }, cfg)
      if (decision.action === 'rotate') startRotation(slot, targetId, decision, 'background')
    }
  }
  const recordSlotDelivery = (slot, targetId, text, body) => {
    if (cfg.sessionRotate !== true) return
    if (!Array.isArray(cfg.rotateSlots) || cfg.rotateSlots.includes(slot) === false) return
    if (typeof targetId !== 'string' || targetId === '') return
    try {
      const slimState = readSlimState()
      const st = slotStateOf(slimState, slot, targetId)
      const info = sessionInfoOf(targetId, slot, st)
      if (info.title !== '') st.title = info.title
      if (info.cwd !== '') st.cwd = info.cwd
      if (info.preset !== '') st.preset = info.preset
      st.rounds = (Number(st.rounds) || 0) + 1
      st.injectedChars = (Number(st.injectedChars) || 0) + String(text === undefined || text === null ? '' : text).length
      st.stateRefs = bumpStateRefCounts(st.stateRefs, extractStateFileRefs(body))
      st.lastAt = new Date().toISOString()
      writeSlimState(slimState)
    } catch (e) { logLine('SLIM-RECORD-FAIL ' + slot + ' :: ' + ((e && e.message) || String(e))) }
  }

  /** 收据的类别（SENT / FAIL / INBOX / 其他），用于启动恢复时只 park 真正已投出的件。 */
  const receiptKind = (key) => {
    const t = readIfExists(join(DIR.state, key + '.done'))
    if (t === undefined) return ''
    return String(t).trim().split(/\s+/)[0].toUpperCase()
  }
  const fileSha = (p) => {
    try { return createHash('sha256').update(readFileSync(p)).digest('hex') } catch (e) { return '' }
  }
  /** 同名但内容不同 ⇒ 找一个从未占用过的 `-adN` 名（inbox/sent/failed/state 四处都不撞）。 */
  const aliasForInbox = (fname) => {
    const m = /^(.*?)(\.[^.]+)$/.exec(fname)
    const stem = m ? m[1] : fname
    const ext = m ? m[2] : ''
    for (let n = 1; n < 1000; n += 1) {
      const cand = stem + '-ad' + n + ext
      if (existsSync(join(DIR.inbox, cand))) continue
      if (existsSync(join(DIR.sent, cand))) continue
      if (existsSync(join(DIR.failed, cand))) continue
      if (done.has('inbox-' + cand)) continue
      return cand
    }
    return stem + '-ad' + Date.now() + ext
  }
  /**
   * 收据后、park 前崩溃的恢复：有 SENT/INBOX 收据且原件仍在 ⇒ 补 park 到 sent/，不重投。
   * 同名回函且 sent/ 已有**不同内容**副本 ⇒ 改名后交给本轮投递（不静默丢、不覆盖 sent）。
   */
  const recoverReceipted = () => {
    for (const f of listFiles(DIR.outbox)) {
      const fname = f.name
      // 兼容旧式裸收据键 `<原名>.done`（启动时内存别名会把它归到 outbox）。
      const kind = receiptKind('outbox-' + fname) || receiptKind(fname)
      if (kind !== 'SENT') continue
      if (parkFile(DIR.outbox, fname, DIR.sent)) {
        state.recoveredParked += 1
        logLine('RECOVER-PARK outbox/' + fname + ' (receipt SENT, no re-deliver)')
        step('recover-park outbox ' + fname)
      }
    }
    for (const f of listFiles(DIR.inbox)) {
      const fname = f.name
      if (isCrashBrief(fname)) continue
      const key = 'inbox-' + fname
      if (receiptKind(key) !== 'INBOX') continue
      const old = join(DIR.sent, fname)
      const nowSha = fileSha(join(DIR.inbox, fname))
      const oldSha = existsSync(old) ? fileSha(old) : ''
      if (oldSha !== '' && nowSha !== '' && oldSha !== nowSha) {
        const alias = aliasForInbox(fname)
        try {
          renameSync(join(DIR.inbox, fname), join(DIR.inbox, alias))
          state.renamedDuplicates += 1
          logLine('DEDUPE-RENAME inbox/' + fname + ' -> ' + alias + ' (same name, different content)')
          step('dedupe-rename ' + alias)
        } catch (e) { logLine('DEDUPE-RENAME-FAIL ' + fname + ' :: ' + (e && e.message)) }
        continue
      }
      if (parkFile(DIR.inbox, fname, DIR.sent)) {
        state.recoveredParked += 1
        logLine('RECOVER-PARK inbox/' + fname + ' (receipt INBOX, no re-deliver)')
        step('recover-park inbox ' + fname)
      }
    }
  }


  // ── autoWake：框架按需恢复通道 ──────────────────────────────────────────────
  const bootAt = Date.now()
  const wakeLast = new Map()
  const wakeInFlight = new Set()
  const wakeColdSlots = (slots) => {
    if (!cfg.autoWake) return
    if (Date.now() - bootAt < cfg.wakeMinAgeMs) { state.wakeTooEarly += 1; return }
    const seen = new Set()
    for (const entry of Object.entries(slots || {})) {
      const slot = entry[0]
      const targetId = entry[1]
      if (!targetId || typeof targetId !== 'string') continue
      // 2026-10-20 用户裁决：wakeSelf=true 时连 self（A）也唤醒；否则保持旧行为（跳过 self）。
      if (slot === cfg.self && cfg.wakeSelf !== true) continue
      if (targetId.startsWith('session-pending-')) continue
      if (seen.has(targetId)) continue
      seen.add(targetId)
      try { if (ctx.agents.get(targetId) !== undefined) { state.wakeSkipped += 1; continue } } catch (e) {}
      const last = wakeLast.get(targetId) || 0
      if (Date.now() - last < cfg.wakeCooldownMs) { state.wakeCooldown += 1; continue }
      if (wakeInFlight.has(targetId)) continue
      wakeInFlight.add(targetId)
      wakeLast.set(targetId, Date.now())
      state.wakeAttempts += 1
      wakeViaFramework(ctx, targetId, slot).then((r) => {
        if (r.agent) {
          state.wakes += 1
          if (r.via === 'lookup') state.wakeViaLookup += 1
          else if (r.via === 'sessionController') state.wakeViaSessionController += 1
          else state.wakeViaResume += 1
          if (r.preset === null) {
            state.wakeMute += 1
            state.lastWakeMute = { at: new Date().toISOString(), id: targetId, slot: slot, via: r.via }
            logLine('WAKE-mute ' + targetId + ' (' + slot + ') via=' + r.via + ' :: composedPreset=null')
          } else {
            logLine('WAKE ok ' + targetId + ' (' + slot + ') via=' + r.via + ' preset=' + r.preset)
          }
        } else {
          state.wakeFails += 1
          logLine('WAKE fail ' + targetId + ' (' + slot + ') via=' + r.via + ' :: ' + (r.error || 'unknown'))
        }
      }).catch((e) => {
        state.wakeFails += 1
        logLine('WAKE throw ' + targetId + ' :: ' + (e && e.message ? e.message : String(e)))
      }).finally(() => { wakeInFlight.delete(targetId) })
    }
  }

  // ── HTTP 自检端点（尽力而为；拿不到 webServer 就重试，另有文件状态兜底）──
  const tryRegisterRoutes = () => {
    if (state.route === 'registered:state+sessions') return
    if (state.routeAttempts >= cfg.routeRetryMax) return
    state.routeAttempts += 1
    try {
      const webServer = ctx.get('webServer')
      if (webServer === undefined) { state.route = 'no-webServer'; return }
      ctx.effect(() => webServer.register({
        kind: 'prefix',
        path: '/relay/state',
        handler: async (req, res) => { try { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(state, null, 1)) } catch (e) {} },
      }))
      ctx.effect(() => webServer.register({
        kind: 'prefix',
        path: '/relay/sessions',
        handler: async (req, res) => { try { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(roster(), null, 1)) } catch (e) { try { res.end('{}') } catch (_) {} } },
      }))
      state.route = 'registered:state+sessions'
      logLine('ROUTES registered (attempt ' + state.routeAttempts + ')')
    } catch (e) {
      state.route = 'register-failed: ' + (e && e.message)
      if (state.routeAttempts >= cfg.routeRetryMax) logLine('ROUTES give-up :: ' + state.route)
    }
  }

  // ══ 崩溃简报：突发成批投递 ══════════════════════════════════════════════════
  const CRASH_RE = /^crash-.+\.md$/i
  const isCrashBrief = (fname) => CRASH_RE.test(fname)
  /** 简报名的**规范形**：去掉补投后缀 `-rqN`（A 手工补投时用的），用于跨名字比对同一事故。 */
  const normBrief = (fname) => String(fname).replace(/-rq\d+(?=\.md$)/i, '')
  const crashSeenAt = new Map()   // fname -> 本插件第一次看到它的时刻（宿主重启后丢失 ⇒ 用 mtime 兜底）
  const crashAttempts = new Map() // fname -> 投递尝试次数（只在"该出手了"之后才计）

  /**
   * 该不该把这一批投出去。三条缺一不可（见文件头注释）：
   *   ① 本批最后一份落盘后又安静了 crashQuietMs；② 批次起点之前至少有一份收据（= 本宿主不是刚重启，
   *      否则会把"重启前攒的旧件"当成本批，漏掉后面还在陆续到达的同批简报）；
   *   ③ 最老一份已攒够 crashMaxHoldMs（崩溃循环里等不到安静时的兜底）。
   */
  const crashBatchDecision = (now, pending) => {
    const newest = Math.max(...pending.map((f) => f.mtimeMs))
    const oldest = Math.min(...pending.map((f) => f.mtimeMs))
    const quietFor = now - newest
    const heldFor = now - oldest
    if (quietFor >= cfg.crashQuietMs) return { deliver: true, why: 'quiet' }
    if (heldFor >= cfg.crashMaxHoldMs) return { deliver: true, why: 'max-hold' }
    return { deliver: false, why: 'burst ongoing' }
  }

  const fmtLocal = (ms) => {
    try {
      const d = new Date(ms)
      const p = (n) => String(n).padStart(2, '0')
      return '' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' '
        + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
    } catch (e) { return String(ms) }
  }

  const buildCrashBatchText = (files, slot) => {
    const lines = []
    lines.push('[relay] 崩溃简报成批投递 · ' + files.length + ' 份 · 转发槽位 ' + slot)
    lines.push('本批文件（按文件名=时间升序；原件已归档到 sent/，台账副本见 crash-briefs.md）：')
    for (const name of files) lines.push('- ' + name)
    lines.push('')
    lines.push('处理口径（详见 local/protocol/CRASH-RUNBOOK.md）：')
    lines.push('1) 先判类别与序号：deliberate（主动重启）/ 回声 / unexpected（真崩溃）；判据是简报里那一行「判定类别 + 判定依据」。')
    lines.push('2) 再按 PID + 退出码 + 采样滞后聚簇：**同一事件的多份简报算一次崩溃**，不要各算一次。')
    lines.push('3) 需要现场时读转储目录（crashdumps-3080）与 logs\\dsh-watchdog.log、logs\\service-exit.jsonl；本机日志窗口与窗口外口径见简报正文。')
    lines.push('4) **整批一次处理完，只写一封回函**：outbox/to-A-reply-crash-<本批最后一份文件名里的时间戳>.md（回函面向「待办维护」，含每份的结论与总计）。')
    lines.push('5) 回函写完即结束，不要对同一批再补同名的第二封（中继按文件名判重，同名永远不会再投递）。')
    lines.push('')
    lines.push('---- 简报正文 ----')
    return lines.join('\n')
  }

  const deliverCrashBatch = (pending, slot, targetId, now) => {
    const files = pending.map((f) => f.name).sort()
    const claim = join(DIR.state, 'crash-claim.json')
    // ── claim-then-deliver（2026-10-11 修）────────────────────────────────────
    // 先**原子占位**（`wx` 独占创建），只有占位成功的调用方才投递整批。
    // 为什么必须这样：实测同一毫秒内有多个插件实例并发跑到这里（relay.log 同一批出现 13 行
    // `CRASH-BATCH 13 -> CR`，时间集中 06:13:14.810–.817Z）。原先"先投递、后写收据"的次序
    // 会让它们**全都投**（靠收据 EEXIST 兜底只是运气）⇒ 用户会一次收到多条同样消息。
    // 代价（如实登记）：占位成功但投递抛异常时，本份要等**宿主下次启动**按 CLAIMED 规则补投；
    // 这比"一批被唤醒多次"划算（用户明令：一批只唤醒一次、只回一封）。
    try {
      const existing = readIfExists(claim)
      if (existing !== undefined) {
        // ── 陈旧占位回收（2026-10-11 第二次修，真机教训）────────────────────────
        // 真机事故：宿主刚起来时 `agents.get(本会话)` 还拿不到 ⇒ 首次投递必然 `no-live-agent`，
        // 而占位已写下；此后**再无"目标已在线就清占位"的路径** ⇒ 占位把这一批锁死 **25 分钟**，
        // 期间只重复 "batch-in-flight"，直到给-up 才被 failed 回收链路顺带解开。
        // 处置：占位超过 `claimStaleMs` 视为**陈旧**，删掉重占（独占写仍是唯一仲裁者——
        // 多个实例同时判陈旧时，只有抢到 `wx` 的那个能投，另一个照旧拿 EEXIST 退出）。
        let c = {}
        try { c = JSON.parse(existing) } catch (e) { c = {} }
        const ageMs = now - Date.parse(c.at || 0)
        const stale = !Number.isFinite(ageMs) || ageMs > cfg.claimStaleMs
        if (!stale) return { ok: false, reason: 'batch-in-flight (claim exists)', benign: true }
        try { rmSync(claim, { force: true }) } catch (e) {}
        logLine('CLAIM-STALE-CLEAR :: 占位已 ' + Math.round(ageMs / 1000) + 's（阈值 ' + Math.round(cfg.claimStaleMs / 1000) + 's）⇒ 删掉重占')
        step('claim-stale-clear ' + Math.round(ageMs / 1000) + 's')
      }
      // 同批的"原件名"一并记进占位：只有它能让启动恢复识别出"这份其实已用别的文件名（如 A 手工补投的
      // `-rq1` 副本）投递过"，从而**不重复报警**（2026-10-11 按 A 的实测补）。
      const srcNames = files.map((f) => f.replace(/-rq\d+(?=\.md$)/i, ''))
      writeFileSync(claim, JSON.stringify({ at: new Date().toISOString(), files: files, srcNames: srcNames, target: targetId }), { flag: 'wx' })
    } catch (e) {
      return { ok: false, reason: 'claim-failed: ' + (e && e.message) }
    }
    const parts = []
    for (const f of files) {
      const body = readIfExists(join(DIR.inbox, f))
      if (!body) { logLine('CRASH-READ-FAIL ' + f); continue }
      parts.push('# ===== ' + f + ' =====\n' + body.trim() + '\n')
    }
    if (parts.length === 0) { try { rmSync(claim, { force: true }) } catch (e) {}; return { ok: false, reason: 'no-readable-brief' } }
    const text = buildCrashBatchText(files, slot) + '\n' + parts.join('\n')
    const r = deliver(targetId, text, stableMessageIdOf('crash-batch', files.join('|'), targetId, text))
    if (!r.ok) {
      // 投递失败：把占位标成 CLAIMED 并**保留**（下次宿主启动按"已占位但从未投出"补投，不丢件）。
      try { writeFileSync(claim, JSON.stringify({ at: new Date().toISOString(), files: files, target: targetId, state: 'CLAIMED', lastError: r.reason })) } catch (e) {}
      return r
    }
    for (const f of files) {
      writeReceipt('inbox-' + f, 'INBOX -> ' + slot + ' (crash batch ' + files.length + ')\n')
      parkFile(DIR.inbox, f, DIR.sent)
      crashSeenAt.delete(f)
      crashAttempts.delete(f)
      logLine('CRASH-BATCH ' + files.length + ' -> ' + slot + ' (' + targetId + ') :: ' + files.join(', '))
    }
    try { rmSync(claim, { force: true }) } catch (e) {}
    state.crashBatches += 1
    state.crashBriefs += files.length
    step('crash-batch ' + files.length + ' -> ' + slot + ' [' + files[0] + ' .. ' + files[files.length - 1] + ']')
    return { ok: true, count: files.length }
  }

  /**
   * 回收 `failed/crash-*.md`（2026-10-11 修，针对实测"投递盲窗"）。
   * 实测事故：2026-10-08 23:51 起的 13 份简报因 CR 不在线，中继按普通件出口在 **约 4 分钟**后
   * 判死移入 `failed/` 并写 FAIL 收据 ⇒ 简报**延迟 1–3 天**才由人工补投（`-rq1`）送达。
   * 规则（**只对崩溃简报**，不动普通件出口）：
   *   · CR 不在线 ⇒ 什么都不做，留着等（**不判死**）；
   *   · CR 在线后：`sent/` 已有同名副本（他人补投过）⇒ 只搬进归档目录、**不重投**（避免重复报警）；
   *     否则搬回 `inbox/`，由正常攒批逻辑投出（`failed` 收据不作为"已投"证据）。
   */
  const sweepFailedCrash = (targetId) => {
    let names = []
    try { names = readdirSync(DIR.failed).filter((n) => isCrashBrief(n)) } catch (e) { return }
    if (names.length === 0) { state.failedPending = 0; return }
    if (targetId === undefined) { state.failedPending = names.length; return }
    // （原 v0.4.0 在此处**无条件**清占位；2026-10-11 第二次修时删掉：那会把"另一个实例正在投"的
    //   新鲜占位删掉 ⇒ 两边都投，并制造"回收↔占位"坏循环。占位的清理现在统一收敛到下面这段
    //   —— 只有**过期**占位才不构成保护，才允许搬动 failed/；过期占位由 deliverCrashBatch 自行回收。）
    try { mkdirSync(DIR.failedArchive, { recursive: true }) } catch (e) {}
    // 有**未过期的投递占位**时不动 failed/（2026-10-11 第二次修）：真机实测过的坏循环是
    // "回收 → 占位挡路 → 给-up → 再回收"，会把简报在 inbox 与 failed/ 之间来回搬，看起来像永远投不出去。
    // 占位过期（claimStaleMs）后才允许搬，届时 deliverCrashBatch 也会自己把陈旧占位清掉。
    let activeClaimFiles = new Set()
    try {
      const cr = readIfExists(join(DIR.state, 'crash-claim.json'))
      if (cr !== undefined) {
        let c = {}
        try { c = JSON.parse(cr) } catch (e) { c = {} }
        const ageMs = Date.now() - Date.parse(c.at || 0)
        if (Number.isFinite(ageMs) && ageMs <= cfg.claimStaleMs) {
          // 两侧都要**规范化**再比：占位里记的可能是原件名，failed/ 里可能是带 `-rq1` 的补投副本
          //（A 2026-10-11 就是这么补投的），直接字符串比会漏判 ⇒ 干跑场景 18 抓到的就是这个。
          for (const n of (Array.isArray(c.files) ? c.files : [])) activeClaimFiles.add(normBrief(String(n)))
          for (const n of (Array.isArray(c.srcNames) ? c.srcNames : [])) activeClaimFiles.add(normBrief(String(n)))
        }
      }
    } catch (e) {}
    for (const n of names) {
      if (activeClaimFiles.has(normBrief(n))) {
        logLine('CRASH-FAILED-SKIP ' + n + ' :: 投递占位仍有效（另有实例在投）⇒ 本次不动它')
        continue
      }
      const archived = existsSync(join(DIR.sent, n))
      try { renameSync(join(DIR.failed, n), join(DIR.failedArchive, n)) }
      catch (e) { logLine('CRASH-FAILED-MOVE-FAIL ' + n + ' :: ' + (e && e.message)); continue }
      if (archived) {
        logLine('CRASH-FAILED-ARCHIVE ' + n + ' :: 已有 sent/ 同名副本，仅归档不重投')
        continue
      }
      try {
        copyFileSync(join(DIR.failedArchive, n), join(DIR.inbox, n))
        const t = new Date(Date.now() - (cfg.crashQuietMs + 5000))   // 立刻满足安静窗口，不再多等 60 秒
        try { utimesSync(join(DIR.inbox, n), t, t) } catch (e) {}
        // 关键：删掉旧的 FAIL 收据。否则 `done.has('inbox-<名>')` 会把刚回收的简报当成"已投过"而**静默跳过**
        //（干跑场景 12 抓到的就是这个：回收成功、归档留存，但一条都没投出去）。
        // 安全性：原件此刻已由**本函数自己**从 failed/ 移进 failed-archive/，删收据不会造成重复投递。
        try { rmSync(join(DIR.state, 'inbox-' + n + '.done'), { force: true }); done.delete('inbox-' + n) } catch (e) {}
        logLine('CRASH-FAILED-REQUEUE ' + n + ' :: 无 sent/ 副本 ⇒ 放回 inbox 重投')
        step('crash-requeue ' + n)
      } catch (e) { logLine('CRASH-REQUEUE-FAIL ' + n + ' :: ' + (e && e.message)) }
    }
    state.failedPending = 0
  }

  // ══ G2：普通 FAIL 的退避重投 + 达上限告警 ══════════════════════════════════
  const retryMetaPath = (fname) => join(DIR.state, 'retry-' + fname + '.json')
  const retryMetaOf = (fname) => {
    const raw = readIfExists(retryMetaPath(fname))
    if (raw === undefined) return null
    try { return JSON.parse(raw) } catch (e) { return null }
  }
  const writeRetryMeta = (fname, meta) => {
    try { writeFileSync(retryMetaPath(fname), JSON.stringify(meta)) } catch (e) { logLine('RETRY-META-FAIL ' + fname + ' :: ' + (e && e.message)) }
  }
  const clearRetryMeta = (fname) => { try { rmSync(retryMetaPath(fname), { force: true }) } catch (e) {} }
  /**
   * 达 maxRetry 后：写 FAIL 收据、进 failed/、**排一次退避重投**（不再静默堆积）。
   * 第 1 次失败取 backoff[0]；之后每次再失败递增；超过 failRetryMax ⇒ 保留 failed/ 并写明确告警。
   */
  const scheduleFailRetry = (fname, side, reason) => {
    const prev = retryMetaOf(fname)
    const n = (prev && Number(prev.count)) > 0 ? Number(prev.count) : 0
    const nextNo = n + 1
    if (nextNo > cfg.failRetryMax) {
      state.failAlerts += 1
      writeRetryMeta(fname, { count: n, side, lastError: reason, exhausted: true, nextAt: null })
      logLine('FAIL-ALERT ' + fname + ' :: 退避重投 ' + String(cfg.failRetryMax) + ' 次仍失败，保留 failed/ 待人工；lastError=' + reason)
      step('fail-alert ' + fname)
      return
    }
    const delay = failRetryDelayOf(nextNo, cfg.failRetryBackoffMs)
    if (delay === null) {
      state.failAlerts += 1
      writeRetryMeta(fname, { count: n, side, lastError: reason, exhausted: true, nextAt: null })
      logLine('FAIL-ALERT ' + fname + ' :: 无可用退避档，保留 failed/ 待人工；lastError=' + reason)
      step('fail-alert ' + fname)
      return
    }
    writeRetryMeta(fname, { count: nextNo, side, lastError: reason, nextAt: Date.now() + delay })
    logLine('FAIL-SCHEDULE(' + nextNo + '/' + String(cfg.failRetryMax) + ') ' + fname + ' in ' + delay + 'ms :: ' + reason)
    step('fail-schedule ' + nextNo + ' ' + fname)
  }
  /** 扫 failed/：到期则删 FAIL 收据、搬回源目录，下一轮正常投递；穷尽则告警保留。 */
  const sweepRetryFailed = () => {
    const now = Date.now()
    for (const f of listFiles(DIR.failed)) {
      const fname = f.name
      if (isCrashBrief(fname)) continue // 崩溃简报有专门的回收链
      const side = /^to-/.test(fname) ? 'outbox' : 'inbox'
      let meta = retryMetaOf(fname)
      if (meta === null) {
        // 旧 failed/ 无重试元数据：从第一档退避开始，不立即重投（避免重启瞬间打爆）。
        const delay = failRetryDelayOf(1, cfg.failRetryBackoffMs)
        meta = { count: 0, side, nextAt: now + (delay === null ? 0 : delay) }
        writeRetryMeta(fname, meta)
        logLine('FAIL-LEGACY-SCHEDULE ' + fname + ' in ' + String(meta.nextAt - now) + 'ms')
        continue
      }
      if (meta.exhausted === true || meta.nextAt === null) continue
      if (now < Number(meta.nextAt)) continue
      const source = join(DIR.failed, fname)
      const targetDir = side === 'outbox' ? DIR.outbox : DIR.inbox
      const dest = join(targetDir, fname)
      if (existsSync(dest)) {
        // 同名新件已占位：给 failed 件换名，避免覆盖；保留重试元数据随新名迁移。
        const ext = /(\.[^.]+)$/.exec(fname)
        const alt = fname.replace(/(\.[^.]+)$/, '-retry' + String(meta.count) + (ext ? ext[1] : ''))
        try { renameSync(source, join(targetDir, alt)) } catch (e) { logLine('FAIL-REQUEUE-FAIL ' + fname + ' :: ' + (e && e.message)); continue }
        try { renameSync(join(DIR.state, 'retry-' + fname + '.json'), join(DIR.state, 'retry-' + alt + '.json')) } catch (e) {}
        const receiptKey = (side === 'outbox' ? 'outbox-' : 'inbox-') + fname
        try { rmSync(join(DIR.state, receiptKey + '.done'), { force: true }); done.delete(receiptKey) } catch (e) {}
        const altKey = (side === 'outbox' ? 'outbox-' : 'inbox-') + alt
        try { rmSync(join(DIR.state, altKey + '.done'), { force: true }); done.delete(altKey) } catch (e) {}
        state.failRetries += 1
        logLine('FAIL-REQUEUE ' + fname + ' -> ' + alt + ' (同名占用，改名回投)')
        step('fail-requeue-alt ' + alt)
        continue
      }
      try {
        renameSync(source, dest)
        const receiptKey = (side === 'outbox' ? 'outbox-' : 'inbox-') + fname
        try { rmSync(join(DIR.state, receiptKey + '.done'), { force: true }); done.delete(receiptKey) } catch (e) {}
        retries.delete(fname)
        state.failRetries += 1
        logLine('FAIL-REQUEUE ' + fname + ' => ' + side + '（第 ' + String(meta.count) + ' 次重投）')
        step('fail-requeue ' + fname)
      } catch (e) { logLine('FAIL-REQUEUE-FAIL ' + fname + ' :: ' + (e && e.message)) }
    }
  }

  const tick = () => {
    state.ticks += 1
    state.lastError = null
    let map = {}
    try { map = JSON.parse(readIfExists(MAP) || '{}') } catch (e) { map = {} }
    const slots = (map && map.slots) || {}
    // v0.8.0：先按上一轮统计决定是否换新；换新进行中时，下面投递循环会 defer 对应 slot（原件留盘）。
    rotationTick(slots)
    wakeColdSlots(slots)
    const selfId = slots[cfg.self] || slots[map.self] || undefined
    const crashSlotToken = String(cfg.crashSlot || '')
    const crashId = crashSlotToken ? slots[crashSlotToken] : undefined
    state.crashRoute = crashId !== undefined
      ? (crashSlotToken + '=' + crashId)
      : (crashSlotToken ? 'fallback-self: no slot ' + crashSlotToken : 'fallback-self: crashSlot 未配置')

    // 回收"投递盲窗"里被判死的崩溃简报——**必须放在扫描 inbox 之前**（2026-10-11 修正）。
    // 为什么：回收会把简报放进 inbox，若放在扫描之后，本 tick 扫不到它 ⇒ 白等一个 tick
    //（干跑场景 12 抓到的就是这个：回收成功、文件在 inbox 里，却一份都没投出去）。
    sweepFailedCrash(crashId !== undefined ? crashId : selfId)
    // G2：普通 failed/ 到期回投（在 outbox 扫描前，搬回的文件同一 tick 就能投）。
    sweepRetryFailed()

    for (const f of listFiles(DIR.outbox)) {
      const fname = f.name
      // 收据命名空间按"哪一侧投的"分开（2026-10-08 修）：
      //   · 本侧（outbox）只认 `outbox-<原名>.done` 与旧式裸键 `<原名>.done`；
      //   · **不查 `inbox-<原名>.done`** —— 那是 inbox 文件的收据，拿它挡 outbox 件就等于
      //     "inbox/ 与 outbox/ 出现同名文件时，先投的一方把后投的一方静默吞掉"
      //     （没日志、没收据、文件永远躺在目录里）。旧式裸键的歧义由启动时的内存别名迁移消掉。
      // 这条由 `relay-crash-batch-drill.mjs` 场景 8/9 钉住。
      if (done.has('outbox-' + fname) || done.has(fname)) {
        // P2-1：收据已写、park 未完成（运行中同名件/上次崩溃残留）⇒ 补 park，不重投。
        const kind = receiptKind('outbox-' + fname) || receiptKind(fname)
        const dupTaskId = autoDispatchTaskIdOf(fname)
        if (dupTaskId !== null) {
          state.autoDeduped += 1
          logLine('DEDUPE ' + fname + ' taskId=' + dupTaskId + ' status=receipt')
          step('dedupe ' + fname + ' taskId=' + dupTaskId)
        }
        if (kind === 'SENT' && parkFile(DIR.outbox, fname, DIR.sent)) {
          state.recoveredParked += 1
          logLine('RECOVER-PARK outbox/' + fname + ' (receipt SENT, no re-deliver)')
        } else state.skipped += 1
        continue
      }
      const m = /^to-([A-Za-z0-9_]+)-/.exec(fname)
      if (m === null) continue
      const body = readIfExists(join(DIR.outbox, fname))
      if (!body) continue
      // v0.7.0：Team Worker 显式路由头优先；仅纯文本（无附件块）且服务/lead 槽都在时交给异步 teamTick，正常 U 路径不投。
      if (cfg.teamRoute === true && parseTeammateRoute(body) !== null && parseAttachmentBlock(body).attachments.length === 0) {
        const teamSvc = teamServiceOf()
        const leadSlotId = slots[cfg.teamLeadSlot || 'U']
        if (teamSvc !== undefined && typeof teamSvc.sendMessage === 'function' && typeof leadSlotId === 'string' && leadSlotId !== '') {
          continue
        }
        // 没有 team 服务/lead 槽 ⇒ 维持原 U 路径（fallback，不丢件）。
      }
      // iso-mention-r1：**只改 to-ISO 分支** —— 正文路径变一句 @ 文字链，1 个 text block、0 附件、0 attachments 注释块。
      // 其它槽位仍走 P1-1 附件卡片路径，行为不变。
      const isIso = m[1].toUpperCase() === 'ISO'
      const parsed = parseAttachmentBlock(body)
      const legacyText = isIso ? isoMentionTextOf(body) : parsed.text
      const attachments = isIso ? [] : parsed.attachments
      let preSaved
      if (!isIso && attachments.length > 0) {
        preSaved = ensureAttachments(attachments)
        if (!preSaved.ready) { state.attachWaiting = (state.attachWaiting || 0) + 1; continue }
      }
      const targetIdDefault = slots[m[1]]
      const autoTaskId = m[1] === 'A' ? autoDispatchTaskIdOf(fname) : null
      const autoSlotInfo = autoTaskId === null ? null : parseAutoDispatchSlot(body)
      const autoTargetId = autoSlotInfo === null ? undefined : slots[autoSlotInfo.slot]
      const autoParent = autoTaskId === null ? null : dispatchParentOf(autoTaskId)
      // v0.8.0：换新进行中/达到阈值 ⇒ 本轮不投这个 slot（原件留在 outbox，下一 tick 重新判）；
      // 必须在 ledgerClaim 之前做，否则 skipped 会留下 pending 台账。
      const gateSlot = autoSlotInfo !== null && autoTargetId !== undefined ? autoSlotInfo.slot : m[1]
      if (rotationGate(gateSlot, slots[gateSlot])) continue
      let targetSlot = m[1]
      let targetId = targetIdDefault
      let autoMeta = null
      if (autoTaskId !== null && autoSlotInfo !== null) {
        const prev = ledgerEntryOf(autoTaskId)
        if (prev && (prev.status === 'pending' || prev.status === 'dispatched' || prev.status === 'skipped')) {
          state.autoDeduped += 1
          state.skipped += 1
          logLine('DEDUPE ' + fname + ' taskId=' + autoTaskId + ' status=' + String(prev.status))
          step('dedupe ' + fname + ' taskId=' + autoTaskId)
          writeReceipt('outbox-' + fname, 'SKIP duplicate taskId=' + autoTaskId + ' status=' + String(prev.status) + '\n')
          parkFile(DIR.outbox, fname, DIR.sent)
          continue
        }
        if (autoTargetId !== undefined) {
          const claim = ledgerClaim(autoTaskId, {
            parent: autoParent,
            sourceFile: fname,
            slot: autoSlotInfo.slot,
            field: autoSlotInfo.field,
            targetId: autoTargetId,
          })
          if (!claim.ok) {
            state.autoDeduped += 1
            state.skipped += 1
            logLine('DEDUPE ' + fname + ' taskId=' + autoTaskId + ' status=' + String((claim.previous && claim.previous.status) || 'claim-failed'))
            step('dedupe ' + fname + ' taskId=' + autoTaskId)
            writeReceipt('outbox-' + fname, 'SKIP duplicate taskId=' + autoTaskId + '\n')
            parkFile(DIR.outbox, fname, DIR.sent)
            continue
          }
          targetSlot = autoSlotInfo.slot
          targetId = autoTargetId
          autoMeta = { taskId: autoTaskId, parent: autoParent, slot: autoSlotInfo.slot, field: autoSlotInfo.field, sourceFile: fname }
        } else {
          // 有显式槽位字段但 session-map 里没有该槽位：保留旧行为投 A，不丢件。
          logLine('AUTO-DISPATCH-FALLBACK ' + fname + ' taskId=' + autoTaskId + ' slot=' + autoSlotInfo.slot + ' (no slot mapping)')
          state.autoDispatchErrors += 1
        }
      }
      // v0.8.0 relay-slim：默认只注入极简 Delta + 原件指针；ISO/迁移旧开关保持原样。
      const srcBytes = (() => { try { return statSync(join(DIR.outbox, fname)).size } catch (e) { return 0 } })()
      const srcSha = fileSha(join(DIR.outbox, fname))
      const pointer = { path: join(DIR.sent, fname), bytes: srcBytes, sha16: srcSha.slice(0, 16) }
      let text = legacyText
      if (!isIso && cfg.slim === true) {
        text = buildSlimInjection({
          kind: 'outbox',
          fileName: fname,
          body: parsed.text,
          targetSlot: targetSlot,
          pointer: pointer,
          discipline: cfg.slimDiscipline === false ? '' : RELAY_SLIM_FIXED,
        })
        state.slimDeliveries += 1
      } else {
        state.slimLegacy += 1
      }
      const mid = targetId
        ? stableMessageIdOf('outbox', fname, targetId, text + '\u0003' + attachmentsFingerprint(attachments))
        : null
      const r = targetId ? deliver(targetId, text, mid, preSaved) : { ok: false, reason: 'no-session-for-slot ' + targetSlot }
      if (r.ok) {
        state.sent += 1
        recordSlotDelivery(targetSlot, targetId, text, body)
        writeReceipt('outbox-' + fname, 'SENT -> ' + targetSlot + ' sha256=' + fileSha(join(DIR.outbox, fname))
          + (isIso ? ' attachments=0' : (attachments.length > 0 ? ' attachments=' + attachments.length : '')) + '\n')
        clearRetryMeta(fname)
        retries.delete(fname)
        parkFile(DIR.outbox, fname, DIR.sent)
        logLine('SENT ' + fname + ' -> ' + targetSlot + ' (' + targetId + ') msgId=' + String(mid)
          + (isIso ? ' attach=0' : (attachments.length > 0 ? ' attach=' + attachments.length : '')))
        step('sent ' + fname + ' -> ' + targetSlot + (isIso ? ' attach=0' : (attachments.length > 0 ? ' attach=' + attachments.length : '')))
        if (autoMeta !== null) {
          const payload = {
            schema: 'relay-auto-dispatched/v1',
            ...autoMeta,
            targetId,
            status: 'dispatched',
            dispatchedAt: new Date().toISOString(),
            messageId: mid,
          }
          state.autoDispatched += 1
          writeAutoDispatchedMarker(autoMeta.taskId, payload)
          ledgerFinish(autoMeta.taskId, 'dispatched', { targetId, status: 'dispatched', dispatchedAt: payload.dispatchedAt })
          logLine('AUTO-DISPATCH ' + fname + ' taskId=' + autoMeta.taskId + ' A->' + autoMeta.slot + ' target=' + targetId + ' parent=' + String(autoMeta.parent || '-'))
          step('auto-dispatch ' + fname + ' -> ' + autoMeta.slot)
        }
      } else {
        if (autoMeta !== null) ledgerRelease(autoMeta.taskId)
        state.retries += 1
        retries.set(fname, (retries.get(fname) || 0) + 1)
        logLine('RETRY(' + retries.get(fname) + ') ' + fname + ' :: ' + r.reason)
        step('retry ' + fname + ' ' + r.reason)
        if (retries.get(fname) >= cfg.maxRetry) {
          state.failed += 1
          writeReceipt('outbox-' + fname, 'FAIL ' + r.reason + '\n')
          parkFile(DIR.outbox, fname, DIR.failed)
          scheduleFailRetry(fname, 'outbox', r.reason)
          logLine('GIVEUP ' + fname + ' :: ' + r.reason)
        }
      }
    }

    // ── inbox：崩溃简报按"突发"攒批，其余文件立刻投给 self ──
    const now = Date.now()
    const pendingCrash = []
    for (const f of listFiles(DIR.inbox)) {
      let fname = f.name
      let key = 'inbox-' + fname
      if (isCrashBrief(fname)) {
        if (done.has(key)) {
          // P2-1：崩溃简报收据后未 park 的残留补齐；已投出，不重投。
          if (receiptKind(key) === 'INBOX' && parkFile(DIR.inbox, fname, DIR.sent)) {
            state.recoveredParked += 1
            logLine('RECOVER-PARK inbox/' + fname + ' (crash brief receipt, no re-deliver)')
          } else state.skipped += 1
          continue
        }
        if (!crashSeenAt.has(fname)) crashSeenAt.set(fname, now)
        pendingCrash.push({ name: fname, mtimeMs: f.mtimeMs || now, seenAt: crashSeenAt.get(fname) })
        continue
      }
      // 只认 inbox 侧自己的收据 `inbox-<原名>.done`。同名但内容不同 ⇒ 自动改名后继续投，
      // 不静默吞、不覆盖 sent/ 的旧副本（G2 第三处静默丢修复）。
      if (done.has(key)) {
        const oldPath = join(DIR.sent, fname)
        const nowSha = fileSha(join(DIR.inbox, fname))
        const oldSha = existsSync(oldPath) ? fileSha(oldPath) : ''
        if (oldSha !== '' && nowSha !== '' && oldSha !== nowSha) {
          const alias = aliasForInbox(fname)
          try {
            renameSync(join(DIR.inbox, fname), join(DIR.inbox, alias))
            state.renamedDuplicates += 1
            logLine('DEDUPE-RENAME inbox/' + fname + ' -> ' + alias + ' (same name, different content)')
            step('dedupe-rename ' + alias)
            fname = alias
            key = 'inbox-' + fname
          } catch (e) { logLine('DEDUPE-RENAME-FAIL ' + fname + ' :: ' + (e && e.message)); state.skipped += 1; continue }
        } else {
          // P2-1：收据 INBOX、sent 无不同副本 ⇒ 只补 park（不重投、不静默留原地）。
          if (receiptKind(key) === 'INBOX' && parkFile(DIR.inbox, fname, DIR.sent)) {
            state.recoveredParked += 1
            logLine('RECOVER-PARK inbox/' + fname + ' (receipt INBOX, no re-deliver)')
          } else state.skipped += 1
          continue
        }
      }
      const body = readIfExists(join(DIR.inbox, fname))
      if (!body) continue
      if (!selfId) { logLine('INBOX-NO-SELF ' + fname); continue }
      // v0.8.0：self 槽位换新中/达阈值 ⇒ 本轮不投（原件留 inbox，下一 tick 重新判）。
      if (rotationGate(cfg.self, selfId)) continue
      // P1-1：回函件同样支持显式附件块（证据 PNG/HTML）；未就绪则留到下一 tick。
      const parsed = parseAttachmentBlock(body)
      let text
      if (cfg.slim === true) {
        const srcBytes = (() => { try { return statSync(join(DIR.inbox, fname)).size } catch (e) { return 0 } })()
        const srcSha = fileSha(join(DIR.inbox, fname))
        text = buildSlimInjection({
          kind: 'inbox',
          fileName: fname,
          body: parsed.text,
          targetSlot: cfg.self,
          pointer: { path: join(DIR.sent, fname), bytes: srcBytes, sha16: srcSha.slice(0, 16) },
          discipline: cfg.slimDiscipline === false ? '' : RELAY_SLIM_FIXED,
        })
        state.slimDeliveries += 1
      } else {
        text = '[relay] 收到回函文件 ' + fname + '\n\n' + parsed.text
        state.slimLegacy += 1
      }
      let preSaved
      if (parsed.attachments.length > 0) {
        preSaved = ensureAttachments(parsed.attachments)
        if (!preSaved.ready) { state.attachWaiting = (state.attachWaiting || 0) + 1; continue }
      }
      const mid = stableMessageIdOf('inbox', fname, selfId, text + '\u0003' + attachmentsFingerprint(parsed.attachments))
      const r = deliver(selfId, text, mid, preSaved)
      if (r.ok) {
        state.inbox += 1
        recordSlotDelivery(cfg.self, selfId, text, body)
        writeReceipt(key, 'INBOX -> ' + cfg.self + ' sha256=' + fileSha(join(DIR.inbox, fname))
          + (parsed.attachments.length > 0 ? ' attachments=' + parsed.attachments.length : '') + '\n')
        clearRetryMeta(fname)
        retries.delete(key)
        parkFile(DIR.inbox, fname, DIR.sent)
        logLine('INBOX ' + fname + ' -> ' + cfg.self + ' msgId=' + String(mid)
          + (parsed.attachments.length > 0 ? ' attach=' + parsed.attachments.length : ''))
        step('inbox ' + fname)
      } else {
        retries.set(key, (retries.get(key) || 0) + 1)
        logLine('INBOX-FAIL(' + retries.get(key) + ') ' + fname + ' :: ' + r.reason)
        step('inbox-fail ' + fname + ' ' + r.reason)
        if (retries.get(key) >= cfg.maxRetry) {
          state.failed += 1
          writeReceipt(key, 'FAIL ' + r.reason + '\n')
          parkFile(DIR.inbox, fname, DIR.failed)
          scheduleFailRetry(fname, 'inbox', r.reason)
        }
      }
    }

    if (pendingCrash.length > 0) {
      const d = crashBatchDecision(now, pendingCrash)
      if (d.deliver) {
        const targetId = crashId !== undefined ? crashId : selfId
        const slot = crashId !== undefined ? crashSlotToken : cfg.self
        if (targetId === undefined) {
          state.held = pendingCrash.length
          logLine('CRASH-NO-TARGET ' + pendingCrash.length + ' :: ' + state.crashRoute)
        } else {
          const r = deliverCrashBatch(pendingCrash, slot, targetId, now)
          if (!r.ok && r.benign === true) {
            // 占位被**另一个实例**（或本实例上一轮）持有中：这是**正常并发状态，不是失败**。
            // 真机教训（2026-10-11）：把它当失败计次 ⇒ 4 分钟就撞上给-up 阈值、简报被扔进 failed/，
            // 反而制造了"投递失败"的假象。这里只记一行 HOLD、**不计次、不写失败收据**，
            // 让占位在 claimStaleMs 到期后由 deliverCrashBatch 自己回收重占。
            state.held = pendingCrash.length
            if ((crashAttempts.get(pendingCrash[0].name) || 0) < 2) {
              logLine('CRASH-INFLIGHT ' + pendingCrash.length + ' :: ' + r.reason + '（并发占位，不计失败）')
              step('crash-inflight ' + pendingCrash.length)
            }
          } else if (!r.ok) {
            state.held = pendingCrash.length
            const oldestHeld = now - Math.min(...pendingCrash.map((f) => f.seenAt))
            // 攒着不投期间（还没到硬上限）**不计数**：宿主刚起来、目标会话还没上线是常态，不是失败。
            if (oldestHeld < cfg.crashMaxHoldMs) {
              const n = (crashAttempts.get(pendingCrash[0].name) || 0) + 1
              for (const f of pendingCrash) crashAttempts.set(f.name, n)
              if (n <= 3) logLine('CRASH-HOLD(' + n + ') ' + pendingCrash.length + ' :: ' + r.reason)
            } else {
              // 过了硬上限还投不出去 ⇒ 按普通件计失败、走失败出口（同时留收据，避免重启后重复计数）。
              // 计数基准改为"硬上限**到期之后**又失败了几次"（原实现把"到期前"的尝试也累计进去，
              // 结果 4 分钟就 GIVEUP，比硬上限还早 —— 真机日志实证，2026-10-11 修）。
              for (const f of pendingCrash) {
                const n = (crashAttempts.get(f.name) || 0) + 1
                crashAttempts.set(f.name, n)
                state.retries += 1
                if (n >= cfg.crashRetryStuck) {
                  state.failed += 1
                  writeReceipt('inbox-' + f.name, 'FAIL ' + r.reason + '\n')
                  parkFile(DIR.inbox, f.name, DIR.failed)
                  crashSeenAt.delete(f.name)
                  crashAttempts.delete(f.name)
                  logLine('CRASH-GIVEUP ' + f.name + ' :: ' + r.reason)
                } else {
                  logLine('CRASH-RETRY(' + n + ') ' + f.name + ' :: ' + r.reason)
                }
              }
              step('crash-retry ' + pendingCrash.length + ' ' + r.reason)
            }
          }
        }
      } else {
        state.held = pendingCrash.length
        const age = Math.round((now - Math.min(...pendingCrash.map((f) => f.seenAt))) / 1000)
        step('crash-hold ' + pendingCrash.length + ' (' + d.why + ', ' + age + 's)')
      }
    } else {
      state.held = 0
    }

    // 回收已在扫描前做过（见 tick 开头），此处不再重复。

    if (state.ticks % cfg.statusEveryTicks === 0) writeStatusFiles()
    tryRegisterRoutes()
  }

  // 重入闸（2026-10-11 加）：同一实例内绝不允许两个 tick 交叠。
  // 依据：实测同一毫秒内出现过 13 行同批投递日志（多实例并发）；实例内交叠同样会造成重复投递，
  // 这里用最朴素的一个布尔闸挡住——tick 体全是同步 I/O，不会被 await 切开。
  let inTick = false
  /**
   * 已投递收据集合**按需增量重扫**（2026-10-11 加，针对 A 实测的独立缺陷）。
   * 缺陷：原版只在插件加载时读一次 `state/*.done`，之后把收据**改名/搬走都不生效**
   *   ⇒ 本机实际后果：13 份崩溃简报因收据键已存在而永远投不出去，A 只能把文件**改名**（加 `-rq1`）
   *     绕开内存去重表才把简报送进来。
   * 做法（**不扩大改动面、不每题扫盘**）：只有 `state/` 目录的 mtime 变了（= 有收据被增删/改名，
   *   或上一次运行写进了新收据）才重扫一次，把"盘上有、内存里没有"的键补进 `done`（**只增不减**）。
   * 边界（如实登记）：本函数只做"补进"，不负责"盘上没了就把内存键删掉"——那条语义存在风险
   *   （等于"删收据即可重投"，会与"不重复投递"冲突），故**不做**；判重仍以"内存键 ∪ 盘上键"为准。
   */
  let stateDirMtime = 0
  let stateDirFp = ''
  const syncReceipts = () => {
    try {
      const info = statSync(DIR.state)
      // 双判据（2026-10-11 修）：只比目录 mtime **不可靠** —— 实测存在"目录 mtime 没变、
      // 但里面确实多了一个收据"的形态（目录 mtime 来自上一次条目增删，新文件的写入不一定刷新它，
      // 也可能被文件系统时间精度吞掉）；干跑场景 14 在稳定复现这一漏检。
      // 所以再叠一个**文件数 + 最新 mtime 指纹**：两者都没变才跳过重扫。
      const names = readdirSync(DIR.state)
      let count = 0
      let newest = 0
      for (const n of names) {
        if (!n.endsWith('.done')) continue
        count += 1
        try { const m = statSync(join(DIR.state, n)).mtimeMs; if (m > newest) newest = m } catch (e) {}
      }
      const fp = count + ':' + newest
      if (fp === stateDirFp && info.mtimeMs === stateDirMtime) return
      stateDirMtime = info.mtimeMs
      stateDirFp = fp
      let added = 0
      for (const n of names) {
        if (!n.endsWith('.done')) continue
        const k = n.slice(0, -'.done'.length)
        if (!done.has(k)) { done.add(k); added += 1 }
      }
      if (added > 0) { state.receiptsSynced = (state.receiptsSynced || 0) + added; step('receipts-sync +' + added + ' total=' + done.size) }
    } catch (e) { state.lastError = 'receipts-sync :: ' + (e && e.message) }
  }

  // ── v0.7.0 Team Worker 直投（异步；仅显式路由头 + teamRoute=true） ───────────────
  // 为什么单独 teamTick：agentTeams.sendMessage 是异步 API，而原 tick 为同步函数；
  // 这里只负责带显式路由头的文件，成功/失败都写收据并 park 原件；失败回退 U followup。
  const teamInFlight = new Set()
  const teamRetries = new Map()
  const runTeamDelivery = async (fname, body, route, team, leadId, leadAgent) => {
    try {
      const teamBytes = (() => { try { return statSync(join(DIR.outbox, fname)).size } catch (e) { return 0 } })()
      const teamSha = fileSha(join(DIR.outbox, fname))
      const teamPointer = { path: join(DIR.sent, fname), bytes: teamBytes, sha16: teamSha.slice(0, 16) }
      const workerMessage = cfg.slim === true
        ? buildSlimInjection({ kind: 'team', fileName: fname, body, pointer: teamPointer, discipline: cfg.slimDiscipline === false ? '' : RELAY_SLIM_FIXED })
        : '[A 回函直投 · 非用户决策/U 验收]\n' + body
      await team.sendMessage(leadAgent, {
        target: route.worker,
        content: [{ type: 'text', text: workerMessage }],
        signal: new AbortController().signal,
      })
      writeReceipt('outbox-' + fname, 'SENT -> team:' + route.worker + ' sha256=' + fileSha(join(DIR.outbox, fname))
        + ' taskId=' + String(route.taskId || '-') + '\n')
      state.teamSent = (state.teamSent || 0) + 1
      teamRetries.delete(fname)
      const parked = parkFile(DIR.outbox, fname, DIR.sent)
      logLine('TEAM-SENT ' + fname + ' -> ' + route.worker + ' taskId=' + String(route.taskId || '-') + ' lead=' + leadId + (parked ? '' : ' PARK-FAIL'))
      step('team-sent ' + fname + ' -> ' + route.worker)
      return
    } catch (e) {
      const reason = e && e.code ? String(e.code) + ':' + String(e.message || '') : (e && e.message ? String(e.message) : String(e))
      state.teamFails = (state.teamFails || 0) + 1
      logLine('TEAM-FAIL ' + fname + ' worker=' + route.worker + ' :: ' + reason + ' -> fallback U')
      let fb = { ok: false, reason: 'no-live-lead' }
      let fbText = body
      try {
        const uAgent = ctx.agents.get(leadId)
        if (uAgent !== undefined) {
          if (cfg.slim === true) {
            const fbPointer = { path: join(DIR.sent, fname), bytes: (() => { try { return statSync(join(DIR.outbox, fname)).size } catch (e) { return 0 } })(), sha16: fileSha(join(DIR.outbox, fname)).slice(0, 16) }
            fbText = buildSlimInjection({ kind: 'team', fileName: fname, body, targetSlot: 'U', pointer: fbPointer, discipline: cfg.slimDiscipline === false ? '' : RELAY_SLIM_FIXED })
          }
          const mid = stableMessageIdOf('outbox', fname, leadId, fbText)
          fb = deliver(leadId, fbText, mid)
        }
      } catch (fe) { fb = { ok: false, reason: 'fallback-threw:' + String(fe && fe.message ? fe.message : fe) } }
      if (fb.ok) {
        recordSlotDelivery('U', leadId, fbText, body)
        writeReceipt('outbox-' + fname, 'SENT -> U(fallback) sha256=' + fileSha(join(DIR.outbox, fname)) + ' worker=' + route.worker + '\n')
        state.teamFallbacks = (state.teamFallbacks || 0) + 1
        teamRetries.delete(fname)
        const parked = parkFile(DIR.outbox, fname, DIR.sent)
        logLine('TEAM-FALLBACK-U ' + fname + ' worker=' + route.worker + (parked ? '' : ' PARK-FAIL'))
        step('team-fallback-u ' + fname)
      } else {
        const n = (teamRetries.get(fname) || 0) + 1
        teamRetries.set(fname, n)
        state.teamRetries = (state.teamRetries || 0) + 1
        logLine('TEAM-RETRY(' + n + ') ' + fname + ' :: team=' + reason + ' / fallback=' + String(fb.reason))
        if (n >= cfg.maxRetry) {
          writeReceipt('outbox-' + fname, 'FAIL team-route-fallback team=' + reason + ' fallback=' + String(fb.reason) + '\n')
          state.teamFailed = (state.teamFailed || 0) + 1
          parkFile(DIR.outbox, fname, DIR.failed)
          logLine('TEAM-GIVEUP ' + fname + ' :: team=' + reason + ' / fallback=' + String(fb.reason))
          step('team-giveup ' + fname)
        }
      }
    } finally {
      teamInFlight.delete(fname)
    }
  }

  const teamTick = () => {
    if (cfg.teamRoute !== true) return
    let map = {}
    try { map = JSON.parse(readIfExists(MAP) || '{}') } catch (e) { map = {} }
    const slots = (map && map.slots) || {}
    const leadId = slots[cfg.teamLeadSlot || 'U']
    if (typeof leadId !== 'string' || leadId === '') return
    // v0.8.0：U 换新中/达阈值 ⇒ team 直投也等下一 tick（避免旧 U 与新 U 双写）。
    if (rotationGate(cfg.teamLeadSlot || 'U', leadId)) return
    const team = teamServiceOf()
    if (team === undefined || typeof team.sendMessage !== 'function') return
    const leadAgent = ctx.agents.get(leadId)
    if (leadAgent === undefined) {
      state.teamWaitLead = (state.teamWaitLead || 0) + 1
      return
    }
    for (const f of listFiles(DIR.outbox)) {
      const fname = f.name
      if (teamInFlight.has(fname)) continue
      if (done.has('outbox-' + fname) || done.has(fname)) continue
      const body = readIfExists(join(DIR.outbox, fname))
      if (!body) continue
      const route = parseTeammateRoute(body)
      if (route === null) continue
      // 带附件块的文件继续走原 U 附件路径；Team 路由只处理纯文本回函。
      if (parseAttachmentBlock(body).attachments.length > 0) continue
      teamInFlight.add(fname)
      void runTeamDelivery(fname, body, route, team, leadId, leadAgent)
    }
  }

  const safeTick = () => {
    if (inTick) { state.skippedTickOverlap = (state.skippedTickOverlap || 0) + 1; return }
    inTick = true
    // 重扫要在 tick **之前**做一次：否则"外部刚放进来的收据"要到下一轮才被看见，
    // 本轮就会把已经投过的件再投一遍（干跑场景 14 抓到的就是这个 —— 只放在 finally 里不够）。
    syncReceipts()
    try { tick() } catch (e) { try { logLine('TICK-THREW :: ' + (e && e.message)) } catch (_) {} }
    try { teamTick() } catch (e) { try { logLine('TEAM-TICK-THREW :: ' + (e && e.message)) } catch (_) {} }
    // tick 之后补扫一次（本次 tick 自己写的收据也并进来，保证下一轮判重是最新的）
    finally { syncReceipts(); inTick = false }
  }

  // 启动时处理上次遗留的投递占位（claim）——**只在必要时**清，绝不无条件删（2026-10-11 修正）。
  // 为什么：多个实例会在同一毫秒并发启动，若新实例一启动就把并存实例正在用的占位删掉，
  // 两个实例就都可能投同一批（干跑场景 10 抓到的就是这个错）。
  // 规则：占位里列出的简报**已经不在 inbox**（= 已被归档，只是收据没写完）⇒ 视为已投出，清占位；
  //       只要还有占位里的简报**仍在 inbox** ⇒ 说明有实例正在投或上次投到一半，**保留占位**不动。
  try {
    const claimRaw = readIfExists(join(DIR.state, 'crash-claim.json'))
    if (claimRaw !== undefined) {
      let c = {}
      try { c = JSON.parse(claimRaw) } catch (e) { c = {} }
      const files = Array.isArray(c.files) ? c.files : []
      const srcNames = Array.isArray(c.srcNames) && c.srcNames.length > 0
        ? c.srcNames
        : files.map((f) => String(f).replace(/-rq\d+(?=\.md$)/i, ''))
      const stillInInbox = files.filter((n) => existsSync(join(DIR.inbox, n)))
      // 原件名已有收据 ⇒ 这份其实已按**别的文件名**投递过（A 2026-10-11 手工补投 `-rq1` 副本那次就是这样）
      // ⇒ 视为已投出，**绝不重投**（否则用户会再收一遍同样的事故报告）。
      const viaAlias = srcNames.filter((n) => existsSync(join(DIR.state, 'inbox-' + n + '.done')))
      const claimAge = Date.now() - Date.parse(c.at || 0)
      const claimFresh = Number.isFinite(claimAge) && claimAge <= cfg.claimStaleMs
      // 收敛（2026-10-11，干跑场景 18 抓到）：本进程里有**三处**会清占位（启动恢复 / 回收前 / 投递前），
      // 若启动恢复无条件清，就会把"另一个实例正在投"的新鲜占位删掉 ⇒ 两边都投、并触发"回收↔占位"坏循环。
      // 规则收敛为：**只清"陈旧"或"已确证投出"的占位**；新鲜且仍在 inbox 的，一律保留让路。
      const clearable = !claimFresh || (files.length > 0 && stillInInbox.length === 0) || viaAlias.length > 0
      if (clearable) {
        logLine('CLAIM-CLEAR :: 可清（陈旧=' + (!claimFresh) + ' 不在inbox=' + (files.length - stillInInbox.length)
          + '/' + files.length + ' 原件名已有收据=' + viaAlias.length + '）⇒ 清占位，不重投')
        step('claim-clear fresh=' + claimFresh + ' viaAlias=' + viaAlias.length)
        try { rmSync(join(DIR.state, 'crash-claim.json'), { force: true }) } catch (e) {}
      } else {
        logLine('CLAIM-KEEP :: 占位内仍有 ' + stillInInbox.length + '/' + files.length + ' 份在 inbox（可能有实例在投）⇒ 保留')
        step('claim-keep ' + stillInInbox.length + '/' + files.length)
      }
    }
  } catch (e) { logLine('CLAIM-RECOVER-FAIL :: ' + (e && e.message)) }

  ctx.effect(() => {
    // G2 状态机启动恢复：收据已写但原件未 park 的窗口 ⇒ 补 park，不再重投。
    recoverReceipted()
    safeTick()
    const off = ctx.interval(() => { safeTick() }, cfg.pollMs)
    return () => { off() }
  })
  logLine('START base=' + BASE + ' self=' + cfg.self + ' crashSlot=' + cfg.crashSlot
    + ' quietMs=' + cfg.crashQuietMs + ' maxHoldMs=' + cfg.crashMaxHoldMs + ' pollMs=' + cfg.pollMs
    + ' autoWake=' + cfg.autoWake + ' wakeCooldownMs=' + cfg.wakeCooldownMs + ' wakeMinAgeMs=' + cfg.wakeMinAgeMs
    + ' slim=' + cfg.slim + ' slimDiscipline=' + cfg.slimDiscipline + ' sessionRotate=' + cfg.sessionRotate
    + ' rotateSlots=' + (Array.isArray(cfg.rotateSlots) ? cfg.rotateSlots.join(',') : String(cfg.rotateSlots))
    + ' receipts=' + done.size)
  step('watcher registered')
}
