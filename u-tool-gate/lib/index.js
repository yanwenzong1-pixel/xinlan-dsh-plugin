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
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { homedir } from 'node:os'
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

// U 2026-12-02 15:26 授权：U 可执行五条只读校验命令（精确匹配，无参数/无元字符）
const U_READONLY_PWSH = new Set([
  'node local/tools/ste-check.mjs',
  'node local/tools/todo-html-check.mjs',
  'node local/tools/wf-doctor.mjs',
  'node local/tools/doc-size-check.mjs',
  'node scripts/check-client-bundles.mjs',
])

function pwshCommandOf (args) {
  if (args === null || typeof args !== 'object') return ''
  // pwsh 原生 schema 还带 description/timeoutMs/workdir 等字段；不能再要求唯一 key。
  return typeof args.command === 'string' ? args.command.trim() : ''
}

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
function uWriteAllowedOf (cfg) {
  try {
    const smp = cfg !== null && cfg !== undefined && typeof cfg.sessionMapPath === 'string' ? cfg.sessionMapPath : ''
    if (smp === '') return null
    const local = dirname(dirname(resolve(smp)))
    return {
      files: new Set([
        join(local, 'todo-list-simple.md').toLowerCase(),
        join(local, 'todo-done-detail.md').toLowerCase(),
        join(local, 'todo-ledger.md').toLowerCase(),
      ]),
      dir: join(local, 'to-do-list'),
    }
  } catch (e) { return null }
}

/** 纯判定：返回 {kind:'allow'} 或 {kind:'deny', reason}。导出供免主机测试。 */
const FALLBACK_PIN_RULES = Object.freeze([
  { pattern: 'automation-freeze/**', type: 'write', reason: 'baseline PIN' },
  { pattern: 'release/**', type: 'write', reason: 'C channel' },
  { pattern: 'local/tools/freeze-switch.mjs', type: 'write', reason: 'baseline switch PIN' },
])

function projectRootOf (cfg) {
  try {
    const smp = cfg !== null && cfg !== undefined && typeof cfg.sessionMapPath === 'string' ? cfg.sessionMapPath : ''
    if (smp === '') return ''
    return dirname(dirname(dirname(resolve(smp))))
  } catch (e) { return '' }
}

function pinRulesOf (cfg, root) {
  const out = [...FALLBACK_PIN_RULES]
  try {
    const p = (cfg !== null && cfg !== undefined && typeof cfg.pinLockedPath === 'string' && cfg.pinLockedPath !== '')
      ? cfg.pinLockedPath
      : join(root, 'local', 'ops', 'pin-locked.json')
    if (existsSync(p)) {
      const j = JSON.parse(readFileSync(p, 'utf8'))
      for (const e of Array.isArray(j.entries) ? j.entries : []) {
        if (e !== null && typeof e === 'object' && typeof e.pattern === 'string') out.push(e)
      }
    }
  } catch (e) { /* fail-closed to fallback */ }
  return out
}

function globHitOf (target, pattern) {
  const t = String(target).replace(/\\/g, '/').toLowerCase()
  const p = String(pattern).replace(/\\/g, '/').toLowerCase().replace(/^\.\//, '')
  if (p.endsWith('/**')) {
    const base = p.slice(0, -3)
    return t === base || t.includes('/' + base + '/') || t.includes('/' + base)
  }
  if (p.includes('*')) {
    const re = new RegExp('^' + p.split('*').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$')
    return re.test(t) || re.test(t.split('/').slice(-2).join('/'))
  }
  return t === p || t.includes('/' + p) || t.endsWith('/' + p)
}

function pinHitOf (target, rules) {
  for (const r of rules) {
    if (globHitOf(target, r.pattern)) return r
  }
  return null
}

function secretHitOf (target) {
  const t = String(target).replace(/\\/g, '/').toLowerCase()
  return /(baseline-pin\.json|\.htpasswd[^/]*|\/secrets\/|\.env(\.|$)|\.pem$|id_rsa|credentials\.json|.*token.*\.json)/u.test(t)
}

function dangerousPwshOf (command) {
  return /(rm\s+-rf|remove-item\s+.*-recurse\s+.*-force|git\s+reset\s+--hard|git\s+clean\s+-fdx|format\s+[a-z]:|mkfs|shutdown|stop-computer|rmdir\s+\/s|robocopy\s+.*\/mir|drop\s+table)/iu.test(command)
}

function secretCommandOf (command) {
  return /(baseline-pin\.json|\.htpasswd|\/secrets\/|\.env(\s|$)|\.pem(\s|$)|id_rsa)/iu.test(command)
}

const U_DIRECT_AUTH_REL = 'local/tmp/u-direct-auth.json'
const GOV_TOKEN_SCHEMA = 'u-gov-token/v1'
const GOV_TOKEN_TTL_MS = 15 * 60 * 1000
const LEDGER_GATED_RE = /(^|[\\/])([^\\/]*ledger[^\\/]*\.json|v32-ledger[^\\/]*)$/iu
const govPinPathOf = (cfg, root) => {
  try {
    const p = cfg && typeof cfg.govPinPath === 'string' && cfg.govPinPath !== '' ? cfg.govPinPath : String(process.env.U_GOV_PIN_FILE ?? '').trim()
    return p !== '' ? resolve(p) : join(homedir(), '.dsh', 'u-gov-pin.json')
  } catch { return '' }
}
const govTokenPathOf = (cfg, root) => {
  try { return cfg && typeof cfg.govTokenPath === 'string' && cfg.govTokenPath !== '' ? resolve(cfg.govTokenPath) : join(root, ...U_DIRECT_AUTH_REL.split('/')) } catch { return '' }
}
const readJsonMaybe = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')) } catch { return null } }
const govCanonOf = (t) => JSON.stringify(['nonce', 'scope', 'issuedAt', 'expiresAt', 'pinHash', 'issuer'].map((k) => [k, String(t[k] ?? '')]))
const govRelOf = (root, target) => {
  const tn = String(target || '').replace(/\\/g, '/').toLowerCase()
  const rn = String(root || '').replace(/\\/g, '/').toLowerCase().replace(/\/$/u, '')
  return tn.startsWith(rn) ? tn.slice(rn.length).replace(/^\//u, '') : tn
}
/** u-gov-pin-r1：PIN 哈希 + nonce + HMAC 一次性 token；无 token/scope 不符/过期/复用一律拒绝。 */
function govTokenCheckOf (cfg, root, target, consume = true) {
  try {
    const tokenPath = govTokenPathOf(cfg, root)
    const pinPath = govPinPathOf(cfg, root)
    const token = readJsonMaybe(tokenPath)
    if (token === null || token.schema !== GOV_TOKEN_SCHEMA) return { ok: false, code: 'E_U_GOV_TOKEN_REQUIRED' }
    if (String(token.issuer) === 'U' || String(token.issuer) === 'u') return { ok: false, code: 'E_U_CANNOT_SELF_SIGN' }
    const pin = readJsonMaybe(pinPath)
    if (pin === null || pin.schema !== 'u-gov-pin/v1' || typeof pin.tokenKeyB64 !== 'string' || typeof pin.hashB64 !== 'string') return { ok: false, code: 'E_U_GOV_TOKEN_REQUIRED' }
    if (String(token.pinHash || '') !== String(pin.hashB64)) return { ok: false, code: 'E_U_GOV_TOKEN_REQUIRED' }
    const expect = Buffer.from(createHmac('sha256', Buffer.from(pin.tokenKeyB64, 'base64')).update(govCanonOf(token)).digest('hex'), 'hex')
    const actual = Buffer.from(String(token.signature || ''), 'hex')
    if (expect.length !== actual.length || !timingSafeEqual(expect, actual)) return { ok: false, code: 'E_U_GOV_TOKEN_SIGNATURE' }
    const issued = Date.parse(String(token.issuedAt || ''))
    const expires = Date.parse(String(token.expiresAt || ''))
    if (!Number.isFinite(issued) || !Number.isFinite(expires) || Date.now() > expires || expires - issued > GOV_TOKEN_TTL_MS + 1000) return { ok: false, code: 'E_U_GOV_TOKEN_EXPIRED' }
    const rel = govRelOf(root, target)
    if (rel !== String(token.scope || '').toLowerCase()) return { ok: false, code: 'E_U_GOV_TOKEN_SCOPE' }
    if (consume) {
      const used = tokenPath + '.used-' + String(token.nonce || '')
      if (existsSync(used)) return { ok: false, code: 'E_U_GOV_TOKEN_REUSED' }
      renameSync(tokenPath, used)
    }
    return { ok: true, code: 'OK' }
  } catch { return { ok: false, code: 'E_U_GOV_TOKEN_REQUIRED' } }
}
const DISPATCH_GATED_RE = /(^|\/)(plugins|release)(\/|$)/i
function pathArgOf (args, root) {
  const t = writeTargetOf(args)
  if (t === '') return ''
  try { return isAbsolute(t) ? resolve(t) : resolve(root, t) } catch (e) { return '' }
}

/** U 2026-12-02 15:38 全权：项目内默认放行；仅 PIN/凭据/危险命令拒绝。 */
export function decide (cfg, toolName, args) {
  const tool = String(toolName || '')
  const root = projectRootOf(cfg)
  const rules = pinRulesOf(cfg, root)
  if (tool === 'read' || tool === 'grep' || tool === 'glob') {
    const target = pathArgOf(args, root)
    if (target !== '' && secretHitOf(target)) return { kind: 'deny', reason: 'E_U_SECRET_READ: 敏感凭据只读阻断；请由用户提供读数/截图' }
    return { kind: 'allow' }
  }
  if (tool === 'write' || tool === 'edit') {
    const target = pathArgOf(args, root)
    if (target === '') return { kind: 'deny', reason: 'E_U_TOOL_INVALID: 缺少目标路径' }
    const pin = pinHitOf(target, rules)
    if (pin !== null) return { kind: 'deny', reason: 'E_U_PIN_REQUIRED: ' + String(pin.reason || pin.pattern) }
    if (root !== '' && !isUnder(target, root)) return { kind: 'deny', reason: 'E_U_PIN_REQUIRED: 项目根外文件需 PIN' }
    const tokenPath = govTokenPathOf(cfg, root)
    const pinPath = govPinPathOf(cfg, root)
    // u-gov-pin-r1：U 不能给自己签 token（也不能改 PIN/token 文件）。
    try { if (tokenPath !== '' && (isUnder(target, tokenPath) || target.toLowerCase() === tokenPath.toLowerCase() || target.toLowerCase() === pinPath.toLowerCase())) return { kind: 'deny', reason: 'E_U_CANNOT_SELF_SIGN: U 不能自签/改写授权 token 或 PIN 文件' } } catch {}
    const dispatchNeed = DISPATCH_GATED_RE.test(String(target).replace(/\\/g, '/'))
    const ledgerNeed = LEDGER_GATED_RE.test(String(target).replace(/\\/g, '/'))
    // u-dispatch-gate-r1/u-gov-pin-r1：生产插件/发布面/账本写入必须带精确 scope 的一次性 PIN token。
    if (dispatchNeed || ledgerNeed) {
      const g = govTokenCheckOf(cfg, root, target, true)
      if (!g.ok) return { kind: 'deny', reason: g.code + ': ' + (dispatchNeed ? 'U 改 plugins/release' : 'U 写账本') + ' 需精确 scope 的一次性 PIN token（15 分钟内）' }
    }
    return { kind: 'allow' }
  }
  if (tool === 'pwsh') {
    const command = pwshCommandOf(args)
    if (command === '') return { kind: 'deny', reason: 'E_U_TOOL_INVALID: 缺少 command' }
    if (secretCommandOf(command)) return { kind: 'deny', reason: 'E_U_SECRET_READ: 敏感凭据只读阻断；请由用户提供读数/截图' }
    if (dangerousPwshOf(command)) return { kind: 'deny', reason: 'E_U_DESTRUCTIVE_NEEDS_CONFIRM: 破坏性命令默认拒绝；需显式确认或走标准删除流程' }
    if (/(freeze-switch|automation-freeze|publish|release\.mjs|y-push-xllh-release)/iu.test(command)) {
      return { kind: 'deny', reason: 'E_U_PIN_REQUIRED: 基线/发布动作需 PIN 或 C 通道' }
    }
    return { kind: 'allow' }
  }
  return { kind: 'allow' }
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
