/**
 * G2 故障注入：4 个崩溃窗口（临时 protocol 根 + 假 agent）。
 * 运行：node test/relay-crash-window-drill.mjs
 * 落盘：log/evidence/crash-rec-relay-r1/window-drill.json
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const M = await import(pathToFileURL(join(process.cwd(), 'lib', 'index.js')).href)
const OUT = process.env.RELAY_DRILL_OUT ?? join(process.cwd(), 'log', 'evidence', 'crash-rec-relay-r1')
mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function mkRoot () {
  const base = mkdtempSync(join(tmpdir(), 'relay-drill-'))
  for (const d of ['outbox', 'inbox', 'state', 'sent', 'failed', 'failed-archive', 'log']) mkdirSync(join(base, d), { recursive: true })
  writeFileSync(join(base, 'session-map.json'), JSON.stringify({ self: 'A', slots: { A: 'a1', F: 'f1' } }))
  return base
}
function applyAt (base, agents, extra = {}) {
  const timers = []
  const ctx = {
    get () { return undefined },
    agents: { get (id) { return agents.get(id) }, list () { return [] }, async resume () { return {} } },
    effect (fn) { const off = fn(); return () => { try { if (typeof off === 'function') off() } catch (e) {} } },
    interval (fn) { timers.push(fn); return () => {} },
    logger: { warn () {} },
  }
  M.apply(ctx, { base, autoWake: false, maxRetry: 1, ...extra })
  return timers
}
function agent (id, messages) { return { id, followup (m) { messages.push(m) } } }
function names (base, dir) { return existsSync(join(base, dir)) ? readdirSync(join(base, dir)).sort() : [] }
function status (base, messages) {
  return {
    outbox: names(base, 'outbox'), inbox: names(base, 'inbox'), sent: names(base, 'sent'), failed: names(base, 'failed'),
    messages: messages.length, ids: messages.map((m) => m.id),
  }
}

const results = []
function add (window, base, messages, extra = {}) {
  results.push({ window, ...status(base, messages), ...extra })
  rmSync(base, { recursive: true, force: true })
}

// 窗口 A：followup 前（文件仅落 outbox，无收据）⇒ 重启正常投一次，0 丢。
{
  const base = mkRoot(); const messages = []; const agents = new Map([['a1', agent('a1', messages)]])
  writeFileSync(join(base, 'outbox', 'to-A-window-a.md'), 'window A body')
  applyAt(base, agents)
  add('A-followup-before', base, messages, { ok: messages.length === 1 && names(base, 'sent').includes('to-A-window-a.md') })
}
// 窗口 B：followup 后、收据前（无收据；sent 副本模拟回 outbox）⇒ 重投一次，messageId 相同（可判重）。
{
  const base = mkRoot(); const messages = []; const agents = new Map([['a1', agent('a1', messages)]])
  writeFileSync(join(base, 'outbox', 'to-A-window-b.md'), 'window B body')
  applyAt(base, agents)
  const firstId = messages[0] && messages[0].id
  renameSync(join(base, 'sent', 'to-A-window-b.md'), join(base, 'outbox', 'to-A-window-b.md'))
  rmSync(join(base, 'state', 'outbox-to-A-window-b.md.done'), { force: true })
  applyAt(base, agents)
  add('B-followup-after-receipt-before', base, messages, { ok: messages.length === 2 && messages[1].id === firstId, firstId, secondId: messages[1] && messages[1].id })
}
// 窗口 C：收据后、park 前（outbox 原件 + SENT 收据）⇒ 补 park，不重投。
{
  const base = mkRoot(); const messages = []; const agents = new Map([['a1', agent('a1', messages)]])
  writeFileSync(join(base, 'outbox', 'to-A-window-c.md'), 'window C body')
  writeFileSync(join(base, 'state', 'outbox-to-A-window-c.md.done'), 'SENT -> A\n')
  applyAt(base, agents)
  add('C-receipt-before-park-outbox', base, messages, { ok: messages.length === 0 && names(base, 'outbox').length === 0 && names(base, 'sent').includes('to-A-window-c.md') })
}
// 窗口 D：inbox 收据后、park 前 ⇒ 补 park，不重投。
{
  const base = mkRoot(); const messages = []; const agents = new Map([['a1', agent('a1', messages)]])
  writeFileSync(join(base, 'inbox', 'reply-window-d.md'), 'window D body')
  writeFileSync(join(base, 'state', 'inbox-reply-window-d.md.done'), 'INBOX -> A\n')
  applyAt(base, agents)
  add('D-receipt-before-park-inbox', base, messages, { ok: messages.length === 0 && names(base, 'inbox').length === 0 && names(base, 'sent').includes('reply-window-d.md') })
}
// 窗口 E：同名回函内容变化（已有 sent 旧副本）⇒ -adN 后投，不覆盖旧副本。
{
  const base = mkRoot(); const messages = []; const agents = new Map([['a1', agent('a1', messages)]])
  writeFileSync(join(base, 'sent', 'reply-window-e.md'), 'old')
  writeFileSync(join(base, 'state', 'inbox-reply-window-e.md.done'), 'INBOX -> A\n')
  writeFileSync(join(base, 'inbox', 'reply-window-e.md'), 'new')
  applyAt(base, agents)
  add('E-same-name-different-content', base, messages, { ok: messages.length === 1 && existsSync(join(base, 'sent', 'reply-window-e-ad1.md')) && readFileSync(join(base, 'sent', 'reply-window-e.md'), 'utf8') === 'old' })
}

const summary = { at: new Date().toISOString(), results, pass: results.every((r) => r.ok === true) }
writeFileSync(join(OUT, 'window-drill.json'), JSON.stringify(summary, null, 2) + '\n')
console.log(JSON.stringify(summary, null, 2))
