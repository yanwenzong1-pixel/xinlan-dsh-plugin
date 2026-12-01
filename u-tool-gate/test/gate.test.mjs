/**
 * u-tool-gate 门禁测试（免主机：只测 decide + apply 的瀑布钩子装配）。
 *
 * 红测：
 *  - U `write` 到业务文件 ⇒ deny
 *  - U `write` 到 outbox/to-U-* ⇒ deny
 *  - U `pwsh` / `edit` / `subagent` / `workflow` / `plugin_manager` ⇒ deny
 * 绿测：
 *  - U `read` / `grep` / `glob` / `analysis_*` / `web_*` / `session_*` ⇒ allow
 *  - U `write` 到 outbox/to-A-*、outbox/to-ISO-* ⇒ allow
 *  - 非 U 会话任意工具 ⇒ allow（不受影响）
 *  - 审计文件含拒绝记录
 *  - enabled:false ⇒ 不拦截（回滚开关有效）
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { decide, apply } from '../lib/index.js'

const results = []
const test = async (name, fn) => {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log('PASS ' + name)
  } catch (e) {
    results.push({ name, ok: false, error: e })
    console.log('FAIL ' + name + ' :: ' + (e && e.message))
  }
}

const base = mkdtempSync(join(tmpdir(), 'u-tool-gate-'))
const outbox = join(base, 'outbox')
mkdirSync(outbox, { recursive: true })
const auditPath = join(base, 'state', 'u-tool-gate.jsonl')
const cfg = { enabled: true, uSessionId: '', outboxDir: outbox, auditPath }

await test('red: U write 业务文件 ⇒ deny', () => {
  const d = decide(cfg, 'write', { file_path: 'C:\\Users\\yan_w\\Documents\\Deepseek\\_upgrade\\repo\\x.ts', content: 'x' })
  assert.equal(d.kind, 'deny')
  assert.ok(d.reason.includes('outbox'))
  // 越权路径（交易账本/插件）必须 deny：放行面未加宽
  assert.equal(decide(cfg, 'write', { file_path: join(base, 'stocks', 'picks.json') }).kind, 'deny')
  assert.equal(decide(cfg, 'write', { file_path: join(base, 'local', 'todo-ledger.md') }).kind, 'deny')
  assert.equal(decide(cfg, 'edit', { file_path: join(base, 'plugins', 'x.js') }).kind, 'deny')
})

await test('red: U write outbox/to-U-* ⇒ deny（只许 to-A-/to-ISO-）', () => {
  const d = decide(cfg, 'write', { file_path: join(outbox, 'to-U-not-allowed.md'), content: 'x' })
  assert.equal(d.kind, 'deny')
})

await test('red: U 写工具 pwsh/edit/subagent/workflow/plugin_manager ⇒ deny', () => {
  for (const tool of ['pwsh', 'edit', 'subagent', 'workflow', 'ptc_task', 'plugin_manager', 'terminal_send']) {
    const d = decide(cfg, tool, {})
    assert.equal(d.kind, 'deny', tool + ' 应 deny')
    assert.ok(d.reason.includes('U_TOOL_GATE_DENIED'))
  }
})

await test('green: U 只读工具与 analysis_*/web_*/session_* ⇒ allow', () => {
  for (const tool of ['read', 'grep', 'glob', 'list_agents', 'wake_report', 'analysis_national', 'web_search', 'session_search', 'ask_user_question', 'present', 'todo_write']) {
    assert.equal(decide(cfg, tool, {}).kind, 'allow', tool + ' 应 allow')
  }
})

await test('green: U write outbox/to-A-* 与 outbox/to-ISO-* ⇒ allow', () => {
  assert.equal(decide(cfg, 'write', { file_path: join(outbox, 'to-A-u-task-r1.md') }).kind, 'allow')
  assert.equal(decide(cfg, 'write', { file_path: join(outbox, 'to-ISO-iso-task-r1.md') }).kind, 'allow')
})

// ── apply 装配：假 ctx 走 tools/pre-execute 瀑布 ──────────────────
const U = 'session-u-test'
const OTHER = 'session-a-test'
function makeCtx () {
  const handlers = []
  return {
    handlers,
    logger: { warn: () => {} },
    effect (fn) { return fn() },
    on (event, handler) { handlers.push({ event, handler }); return () => {} },
  }
}
const makeExec = (sid, tool, args) => ({
  callId: 'c1',
  name: tool,
  arguments: args,
  agent: { session: { id: sid } },
  signal: new AbortController().signal,
})
const run = async (ctx, exec) => {
  const h = ctx.handlers.find((x) => x.event === 'tools/pre-execute')
  assert.ok(h, '应注册 tools/pre-execute')
  let called = false
  const r = await h.handler(exec, async () => { called = true; return { isError: false, value: {}, content: [] } })
  return { r, called }
}

await test('apply: U write 被拦且不调用 next；非 U 放行且调用 next；审计有拒绝记录，非 U 不写审计', async () => {
  const ctx = makeCtx()
  apply(ctx, { ...cfg, uSessionId: U })
  // U write 业务文件 ⇒ deny
  const denied = await run(ctx, makeExec(U, 'write', { file_path: 'C:\\business\\x.md', content: 'x' }))
  assert.equal(denied.r.kind, 'deny')
  assert.equal(denied.called, false, '被拒时不得调用 next')
  // U pwsh ⇒ deny
  const pwsh = await run(ctx, makeExec(U, 'pwsh', { command: 'dir' }))
  assert.equal(pwsh.r.kind, 'deny')
  // U read ⇒ allow + next
  const okRead = await run(ctx, makeExec(U, 'read', { file_path: 'C:\\a.md' }))
  assert.equal(okRead.r.isError, false)
  assert.equal(okRead.called, true)
  // U write to-A ⇒ allow
  const okWrite = await run(ctx, makeExec(U, 'write', { file_path: join(outbox, 'to-A-x.md'), content: 'x' }))
  assert.equal(okWrite.called, true)
  // 非 U ⇒ allow
  const other = await run(ctx, makeExec(OTHER, 'pwsh', { command: 'dir' }))
  assert.equal(other.called, true)
  // 非 U 会话 write 不受门禁影响（仍调用 next）
  const otherWrite = await run(ctx, makeExec(OTHER, 'write', { file_path: join(base, 'business', 'x.md'), content: 'x' }))
  assert.equal(otherWrite.called, true)
  // 审计文件存在且含拒绝
  const lines = readFileSync(auditPath, 'utf8').trim().split('\n').filter(Boolean)
  assert.ok(lines.length >= 2, '至少 2 条审计（2 次拒绝）')
  const rows = lines.map((l) => JSON.parse(l))
  assert.ok(rows.some((r) => r.decision === 'deny' && r.tool === 'pwsh' && r.sessionId === U))
  assert.ok(!rows.some((r) => r.sessionId === OTHER), '非 U 不写审计')
})

await test('apply: enabled:false ⇒ 不拦截（回滚开关有效）', async () => {
  const ctx = makeCtx()
  const inst = apply(ctx, { ...cfg, enabled: false, uSessionId: U })
  assert.equal(ctx.handlers.length, 0, 'enabled:false 不注册拦截')
  assert.equal(inst.cfg.enabled, false)
})

// ── 用户 2026-12-01 11:31 批准（按方案实施）＋ U 11:33 口径澄清件 to-A-u-u-write-r1-clarify-20261201.md：U 写清单通道（方案丙，单文件放行）────────────
const listBase = mkdtempSync(join(tmpdir(), 'u-tool-gate-list-'))
const listSessionMap = join(listBase, 'local', 'protocol', 'session-map.json')
const listFile = join(listBase, 'local', 'todo-list-simple.md')
const listCfg = { ...cfg, sessionMapPath: listSessionMap }

await test('green: U write/edit 清单文件 ⇒ allow（路径由 sessionMapPath 推导，不写死常量）', () => {
  assert.equal(decide(listCfg, 'write', { file_path: listFile, content: 'x' }).kind, 'allow')
  assert.equal(decide(listCfg, 'edit', { file_path: listFile, old_string: 'a', new_string: 'b' }).kind, 'allow')
})

await test('red: 其它路径仍 deny（ledger/.bak/业务路径/相对路径/缺 sessionMapPath）', () => {
  const ledger = join(listBase, 'local', 'todo-ledger.md')
  assert.equal(decide(listCfg, 'write', { file_path: ledger }).kind, 'deny')
  assert.equal(decide(listCfg, 'edit', { file_path: ledger }).kind, 'deny')
  assert.equal(decide(listCfg, 'write', { file_path: listFile + '.bak' }).kind, 'deny')
  assert.equal(decide(listCfg, 'edit', { file_path: 'C:\\business\\x.ts' }).kind, 'deny')
  assert.equal(decide(listCfg, 'write', { file_path: 'todo-list-simple.md' }).kind, 'deny')
  assert.equal(decide(listCfg, 'pwsh', { command: 'dir' }).kind, 'deny')
  assert.equal(decide({ ...cfg, sessionMapPath: '' }, 'write', { file_path: listFile }).kind, 'deny')
})

const failed = results.filter((r) => !r.ok)
console.log('\nsummary: ' + (results.length - failed.length) + '/' + results.length + ' passed')
process.exit(failed.length === 0 ? 0 : 1)
