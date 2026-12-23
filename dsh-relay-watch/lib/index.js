/**
 * dsh-relay-watch —— 会话「派单 / 回函 / 崩溃简报」转发（宿主侧 bundle 插件，纯 ESM，无构建步骤）。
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
 */
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { createHash } from 'node:crypto'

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
    plugin: name + '@0.7.0',
    base: BASE,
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
      const text = isIso ? isoMentionTextOf(body) : parsed.text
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
      const mid = targetId
        ? stableMessageIdOf('outbox', fname, targetId, text + '\u0003' + attachmentsFingerprint(attachments))
        : null
      const r = targetId ? deliver(targetId, text, mid, preSaved) : { ok: false, reason: 'no-session-for-slot ' + targetSlot }
      if (r.ok) {
        state.sent += 1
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
      // P1-1：回函件同样支持显式附件块（证据 PNG/HTML）；未就绪则留到下一 tick。
      const parsed = parseAttachmentBlock(body)
      const text = '[relay] 收到回函文件 ' + fname + '\n\n' + parsed.text
      let preSaved
      if (parsed.attachments.length > 0) {
        preSaved = ensureAttachments(parsed.attachments)
        if (!preSaved.ready) { state.attachWaiting = (state.attachWaiting || 0) + 1; continue }
      }
      const mid = stableMessageIdOf('inbox', fname, selfId, text + '\u0003' + attachmentsFingerprint(parsed.attachments))
      const r = deliver(selfId, text, mid, preSaved)
      if (r.ok) {
        state.inbox += 1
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
      const workerMessage = '[A 回函直投 · 非用户决策/U 验收]\n' + body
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
      try {
        const uAgent = ctx.agents.get(leadId)
        if (uAgent !== undefined) {
          const mid = stableMessageIdOf('outbox', fname, leadId, body)
          fb = deliver(leadId, body, mid)
        }
      } catch (fe) { fb = { ok: false, reason: 'fallback-threw:' + String(fe && fe.message ? fe.message : fe) } }
      if (fb.ok) {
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
    + ' receipts=' + done.size)
  step('watcher registered')
}
