/**
 * P2-1（550）：收据已写、park 未完成——**运行中**出现的残留也要补 park（不重投）。
 *
 * 旧行为：`done.has(...)` 直接 `continue` ⇒ 文件永远留在 outbox/inbox，且可能被同名覆盖。
 * 本用例在插件启动后才写入残留，绕过启动期 recoverReceipted，专门钉 loop 分支。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const plugin = pathToFileURL(join(process.cwd(), 'lib', 'index.js')).href
const M = await import(plugin)

function makeRoot () {
  const base = mkdtempSync(join(tmpdir(), 'relay-p2-'))
  for (const d of ['outbox', 'inbox', 'state', 'sent', 'failed', 'failed-archive', 'log']) mkdirSync(join(base, d), { recursive: true })
  writeFileSync(join(base, 'session-map.json'), JSON.stringify({ self: 'A', slots: { A: 'a1', F: 'f1' } }))
  return base
}
function makeCtx (base, agents) {
  const timers = []
  const ctx = {
    get () { return undefined },
    agents: { get (id) { return agents.get(id) }, list () { return [] }, async resume () { return {} } },
    effect (fn) { const off = fn(); return () => { try { if (typeof off === 'function') off() } catch (e) {} } },
    interval (fn) { timers.push(fn); return () => {} },
    logger: { warn () {} },
  }
  return { ctx, timers }
}
function applyAt (base, agents) {
  const { ctx, timers } = makeCtx(base, agents)
  M.apply(ctx, { base, autoWake: false, maxRetry: 1 })
  return timers
}
function names (base, p) { return existsSync(join(base, p)) ? readdirSync(join(base, p)).sort() : [] }

test('P2-1a 运行中出现 outbox 残留（SENT 收据 + 原文件）⇒ 补 park、不重投', () => {
  const base = makeRoot()
  try {
    const messages = []
    const timers = applyAt(base, new Map([['a1', { id: 'a1', followup (m) { messages.push(m) } }]]))
    writeFileSync(join(base, 'outbox', 'to-A-midrun.md'), 'body')
    writeFileSync(join(base, 'state', 'outbox-to-A-midrun.md.done'), 'SENT -> A\n')
    timers[0]()
    assert.equal(messages.length, 0, '已有 SENT 收据 ⇒ 不重投')
    assert.deepEqual(names(base, 'outbox'), [], '残留必须补 park')
    assert.ok(existsSync(join(base, 'sent', 'to-A-midrun.md')))
  } finally { rmSync(base, { recursive: true, force: true }) }
})

test('P2-1b 运行中出现 inbox 同内容残留（INBOX 收据 + sent 副本）⇒ 补 park、不重投', () => {
  const base = makeRoot()
  try {
    const messages = []
    const timers = applyAt(base, new Map([['a1', { id: 'a1', followup (m) { messages.push(m) } }]]))
    writeFileSync(join(base, 'sent', 'reply-midrun.md'), 'same body')
    writeFileSync(join(base, 'inbox', 'reply-midrun.md'), 'same body')
    writeFileSync(join(base, 'state', 'inbox-reply-midrun.md.done'), 'INBOX -> A\n')
    timers[0]()
    assert.equal(messages.length, 0, '已有 INBOX 收据 ⇒ 不重投')
    assert.deepEqual(names(base, 'inbox'), [], '残留必须补 park')
    assert.equal(readFileSync(join(base, 'sent', 'reply-midrun.md'), 'utf8'), 'same body')
  } finally { rmSync(base, { recursive: true, force: true }) }
})
