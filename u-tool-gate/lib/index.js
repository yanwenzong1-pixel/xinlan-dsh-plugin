/**
 * u-tool-gate —— U（用户中心）会话的**工具级**门禁（宿主插件，纯 ESM）。
 *
 * 目的：脚本门禁（u-runtime-gate.mjs）只能约束"自觉调用"，用户仍可直接调工具；
 * 本插件在 `tools/pre-execute` 瀑布上按调用方会话 id 拦截 **U 会话**的写工具。
 *
 * 规则（默认拒绝，白名单放行）：
 *  · 只读工具：read / grep / glob / list_agents / wake_report / wake_slots / repair_mute /
 *    restart_notice / ask_user_question / present / todo_write，以及前缀
 *    analysis_* / web_* / session_* 一律放行；
 *  · `write` 只允许目标在 `<base>/outbox/` 下且文件名以 `to-A-` 或 `to-ISO-` 开头；
 *  · 用户 2026-12-01 11:31 批准（按方案实施）＋ U 11:33 口径澄清件 to-A-u-u-write-r1-clarify-20261201.md：U 可直接维护清单文件
 *    `<repo>/local/todo-list-simple.md`（仅 write/edit 放行；路径由 sessionMapPath 推导，不写死绝对路径）；
 *  · 其它写工具（edit / pwsh / terminal_* / plugin_manager / subagent / workflow / ptc_task …）
 *    一律 `deny`，模型可见原因 `U_TOOL_GATE_DENIED`。
 *  · 非 U 会话一律放行（不影响 A/B/F/V 等）。
 *
 * 审计：每次决策追加一行 JSON 到 `<auditPath>`（可查询：直接读该文件）。
 * 回滚：profile 侧把 `enabled: false`（或从 bundles 移除）后重启；本插件不写业务数据。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

export const name = 'u-tool-gate'

/** `tools` 服务用于 `tools/pre-execute` 事件；不给就整个插件不工作。 */
export const inject = ['tools']

const READONLY = new Set([
  'read', 'grep', 'glob',
  'list_agents', 'wake_report', 'wake_slots', 'repair_mute', 'restart_notice',
  'ask_user_question', 'present', 'todo_write',
  'get_goal', 'job_list', 'job_output', 'terminal_list', 'terminal_read', 'cordis_inspect_list',
  'cordis_inspect_query', 'schedule_list',
])

const READONLY_PREFIXES = ['analysis_', 'web_', 'session_']

const DEFAULT_CONFIG = {
  enabled: true,
  /** U 会话 id 的权威来源；缺省时从 session-map 的 slots.U 读取。 */
  uSessionId: '',
  sessionMapPath: '<protocol-dir>\\session-map.json',
  auditPath: '<protocol-dir>\\state\\u-tool-gate.jsonl',
  /** U 可以写的 outbox 目录（绝对路径）。 */
  outboxDir: '<protocol-dir>\\outbox',
}

/** 从 write 参数里取目标路径。 */
function writeTargetOf (args) {
  if (args === null || typeof args !== 'object') return ''
  for (const key of ['file_path', 'filePath', 'path']) {
    const v = args[key]
    if (typeof v === 'string' && v !== '') return v
  }
  return ''
}

function isUnder (target, dir) {
  try {
    const t = resolve(target).toLowerCase()
    const d = resolve(dir).toLowerCase().replace(/[\\/]+$/, '')
    return t === d || t.startsWith(d + '\\') || t.startsWith(d + '/')
  } catch (e) { return false }
}

/** 用户 2026-12-01 11:31 批准（按方案实施）＋ U 11:33 口径澄清件 to-A-u-u-write-r1-clarify-20261201.md：U 可直接维护的清单文件（唯一放行文件）。
 *  由 sessionMapPath 推导：<repo>/local/protocol/session-map.json → <repo>/local/todo-list-simple.md；
 *  sessionMapPath 缺失/非法时返回空串 ⇒ 不放行（fail-closed），不写死绝对路径。 */
function uWriteListFileOf (cfg) {
  try {
    const smp = cfg !== null && cfg !== undefined && typeof cfg.sessionMapPath === 'string' ? cfg.sessionMapPath : ''
    if (smp === '') return ''
    return join(dirname(dirname(resolve(smp))), 'todo-list-simple.md')
  } catch (e) { return '' }
}

/** 纯判定：返回 {kind:'allow'} 或 {kind:'deny', reason}。导出供免主机测试。 */
export function decide (cfg, toolName, args) {
  const tool = String(toolName || '')
  if (READONLY.has(tool)) return { kind: 'allow' }
  if (READONLY_PREFIXES.some((p) => tool.startsWith(p))) return { kind: 'allow' }
  // 用户 2026-12-01 11:31 批准（按方案实施）＋ U 11:33 口径澄清件 to-A-u-u-write-r1-clarify-20261201.md：唯一放行文件 = 清单（其余路径保持 deny）
  if (tool === 'write' || tool === 'edit') {
    const listFile = uWriteListFileOf(cfg)
    const target = writeTargetOf(args)
    if (listFile !== '' && isAbsolute(target) && resolve(target).toLowerCase() === listFile.toLowerCase()) {
      return { kind: 'allow' }
    }
  }
  if (tool === 'write') {
    const target = writeTargetOf(args)
    if (target === '') return { kind: 'deny', reason: 'U_TOOL_GATE_DENIED: write 缺少目标路径' }
    if (!isAbsolute(target)) return { kind: 'deny', reason: 'U_TOOL_GATE_DENIED: write 只允许绝对路径' }
    if (!isUnder(target, cfg.outboxDir)) {
      return { kind: 'deny', reason: 'U_TOOL_GATE_DENIED: write 只允许 outbox/to-A-* 或 outbox/to-ISO-*' }
    }
    const leaf = basename(target)
    if (!(leaf.startsWith('to-A-') || leaf.startsWith('to-ISO-'))) {
      return { kind: 'deny', reason: 'U_TOOL_GATE_DENIED: 文件名必须 to-A-* 或 to-ISO-*' }
    }
    return { kind: 'allow' }
  }
  return { kind: 'deny', reason: 'U_TOOL_GATE_DENIED: U 会话不允许写工具 ' + (tool || '(unknown)') }
}

export function apply (ctx, config = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...(config || {}) }
  const state = { decisions: 0, denied: 0, allowed: 0, lastDenied: null, uSessionId: cfg.uSessionId }

  const resolveUSession = () => {
    if (cfg.uSessionId !== '') return cfg.uSessionId
    try {
      const map = JSON.parse(readFileSync(cfg.sessionMapPath, 'utf8'))
      const id = map && map.slots && map.slots.U
      return typeof id === 'string' ? id : ''
    } catch (e) { return '' }
  }

  const audit = (row) => {
    try {
      mkdirSync(dirname(cfg.auditPath), { recursive: true })
      appendFileSync(cfg.auditPath, JSON.stringify(row) + '\n')
    } catch (e) { try { ctx.logger?.warn?.('u-tool-gate audit failed: ' + (e && e.message)) } catch (_) {} }
  }

  ctx.effect(() => {
    if (!cfg.enabled) return () => {}
    try {
      state.uSessionId = resolveUSession()
      audit({ ts: new Date().toISOString(), kind: 'start', enabled: true, uSessionId: state.uSessionId, sessionMapPath: cfg.sessionMapPath })
    } catch (e) {}
    const off = ctx.on('tools/pre-execute', async (exec, next) => {
      try {
        const sid = exec && exec.agent && exec.agent.session && exec.agent.session.id
        const uSession = state.uSessionId || resolveUSession()
        if (!uSession) state.uSessionId = ''
        if (sid !== uSession) {
          state.allowed += 1
          return await next()
        }
        const d = decide(cfg, exec.name, exec.arguments)
        state.decisions += 1
        audit({
          ts: new Date().toISOString(),
          sessionId: sid,
          tool: exec.name,
          decision: d.kind,
          reason: d.kind === 'deny' ? d.reason : '',
          target: (exec.name === 'write' || exec.name === 'edit') ? writeTargetOf(exec.arguments) : '',
        })
        if (d.kind === 'deny') {
          state.denied += 1
          state.lastDenied = { tool: exec.name, reason: d.reason, at: new Date().toISOString() }
          return d
        }
        state.allowed += 1
        return await next()
      } catch (e) {
        return await next()
      }
    })
    return () => { try { if (typeof off === 'function') off() } catch (e) {} }
  })

  return { state, cfg }
}
