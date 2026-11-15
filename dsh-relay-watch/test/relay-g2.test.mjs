/**
 * G2 · relay 状态机：收据/park 恢复、FAIL 退避重投、稳定 messageId、同名回函改名。
 * 全部用临时 protocol 根 + 假 agent；不碰生产 local/protocol。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const plugin = pathToFileURL(join(process.cwd(), 'lib', 'index.js')).href
const M = await import(plugin)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function makeRoot () {
  const base = mkdtempSync(join(tmpdir(), 'relay-g2-'))
  for (const d of ['outbox', 'inbox', 'state', 'sent', 'failed', 'failed-archive', 'log']) mkdirSync(join(base, d), { recursive: true })
  writeFileSync(join(base, 'session-map.json'), JSON.stringify({ self: 'A', slots: { A: 'a1', F: 'f1' } }))
  return base
}
function makeCtx (base, agents) {
  const timers = []
  const ctx = {
    get () { return undefined },
    agents: {
      get (id) { return agents.get(id) },
      list () { return [] },
      async resume () { return {} },
    },
    effect (fn) { const off = fn(); return () => { try { if (typeof off === 'function') off() } catch (e) {} } },
    interval (fn) { timers.push(fn); return () => {} },
    logger: { warn () {} },
  }
  return { ctx, timers }
}
function fakeAgent (id, messages) {
  return { id, followup (m) { messages.push(m) } }
}
function applyAt (base, agents, extra = {}) {
  const { ctx, timers } = makeCtx(base, agents)
  M.apply(ctx, { base, autoWake: false, maxRetry: 1, ...extra })
  return timers
}
function w (base, p, text) { writeFileSync(join(base, p), text) }
function r (base, p) { return readFileSync(join(base, p), 'utf8') }
function names (base, p) { return existsSync(join(base, p)) ? readdirSync(join(base, p)).sort() : [] }

test('G2-R1 收据后未 park：重启补 park，不重投（outbox/inbox）', () => {
  const base = makeRoot()
  try {
    const messages = []
    const a = fakeAgent('a1', messages)
    w(base, 'outbox/to-A-r1.md', 'outbox body')
    w(base, 'state/outbox-to-A-r1.md.done', 'SENT -> A\n')
    w(base, 'inbox/reply-r1.md', 'reply body')
    w(base, 'state/inbox-reply-r1.md.done', 'INBOX -> A\n')
    applyAt(base, new Map([['a1', a]]))
    assert.deepEqual(names(base, 'outbox'), [])
    assert.deepEqual(names(base, 'inbox'), [])
    assert.ok(existsSync(join(base, 'sent', 'to-A-r1.md')), 'outbox 应收据后 park')
    assert.ok(existsSync(join(base, 'sent', 'reply-r1.md')), 'inbox 应收据后 park')
    assert.equal(messages.length, 0, '已有收据 ⇒ 不得重投')
  } finally { rmSync(base, { recursive: true, force: true }) }
})

test('G2-R2 同一内容重投的 messageId 稳定（投递后无收据窗口）', () => {
  const base = makeRoot()
  try {
    const messages = []
    const a = fakeAgent('a1', messages)
    w(base, 'outbox/to-A-r1.md', 'same body')
    applyAt(base, new Map([['a1', a]]))
    assert.equal(messages.length, 1)
    const id1 = messages[0].id
    assert.ok(/^relay-[a-f0-9]{32}$/.test(id1), '稳定 messageId 形状')
    // 模拟 followup 成功但收据未写：sent 副本回 outbox，删收据
    renameSync(join(base, 'sent', 'to-A-r1.md'), join(base, 'outbox', 'to-A-r1.md'))
    rmSync(join(base, 'state', 'outbox-to-A-r1.md.done'), { force: true })
    applyAt(base, new Map([['a1', a]]))
    assert.equal(messages.length, 2, '无收据 ⇒ 重投（接收方可按 messageId 判重）')
    assert.equal(messages[1].id, id1, '同一文件+目标+内容 ⇒ messageId 必须一致')
  } finally { rmSync(base, { recursive: true, force: true }) }
})

test('G2-R3 普通 FAIL：退避回投，成功清 failed；退避用可注入短值', async () => {
  const base = makeRoot()
  try {
    w(base, 'outbox/to-F-fail.md', 'retry body')
    const agents = new Map()
    const timers = applyAt(base, agents, { failRetryBackoffMs: [5, 10, 20], failRetryMax: 2 })
    assert.equal(names(base, 'failed').length, 1, '首次达 maxRetry ⇒ 进 failed')
    assert.ok(existsSync(join(base, 'state', 'retry-to-F-fail.md.json')), '必须排退避重投')
    const messages = []
    agents.set('f1', fakeAgent('f1', messages))
    await sleep(12)
    timers[0]() // 到期：failed ⇒ outbox ⇒ 目标已上线 ⇒ 投递成功
    assert.equal(messages.length, 1, '退避到期后应成功投递一次')
    assert.ok(existsSync(join(base, 'sent', 'to-F-fail.md')), '成功件应 park 到 sent')
    assert.deepEqual(names(base, 'failed'), [], '成功后 failed/ 必须清空')
    assert.equal(existsSync(join(base, 'state', 'retry-to-F-fail.md.json')), false, '成功后清重试元数据')
  } finally { rmSync(base, { recursive: true, force: true }) }
})

test('G2-R4 同名回函内容不同：自动 -adN 改名后再投，旧 sent 不被覆盖', () => {
  const base = makeRoot()
  try {
    const messages = []
    const a = fakeAgent('a1', messages)
    w(base, 'sent/reply-x.md', 'old content')
    w(base, 'state/inbox-reply-x.md.done', 'INBOX -> A\n')
    w(base, 'inbox/reply-x.md', 'new content')
    applyAt(base, new Map([['a1', a]]))
    assert.equal(messages.length, 1, '同名不同内容必须投递一次')
    assert.ok(messages[0].content[0].text.includes('new content'))
    assert.ok(existsSync(join(base, 'sent', 'reply-x-ad1.md')), '新内容落到 -ad1')
    assert.equal(r(base, 'sent/reply-x.md'), 'old content', '旧 sent 副本不得覆盖')
  } finally { rmSync(base, { recursive: true, force: true }) }
})

test('G2-R5b FAIL 退避穷尽：保留 failed/ 并写明确 FAIL-ALERT 告警，不静默', async () => {
  const base = makeRoot()
  try {
    w(base, 'outbox/to-F-exhaust.md', 'never delivers')
    const agents = new Map()
    const timers = applyAt(base, agents, { failRetryBackoffMs: [2, 2], failRetryMax: 1 })
    assert.equal(names(base, 'failed').length, 1)
    await sleep(6)
    timers[0]() // 到期回投 → 仍无 agent → 第二次失败 ⇒ 超过上限告警
    assert.equal(names(base, 'failed').length, 1, '穷尽后仍保留 failed/ 供人工')
    const log = existsSync(join(base, 'relay.log')) ? readFileSync(join(base, 'relay.log'), 'utf8') : ''
    assert.ok(/FAIL-ALERT .*to-F-exhaust\.md/.test(log), '必须写明确 FAIL-ALERT 行')
    assert.ok(log.includes('退避重投 1 次仍失败'), '告警需说明重投次数/人工处置')
  } finally { rmSync(base, { recursive: true, force: true }) }
})

test('G2-R5 普通 failed/ 重投链不把 crash-*.md 当普通件（源级守卫）', () => {
  const base = makeRoot()
  try {
    w(base, 'failed/crash-20261025-1.md', 'brief')
    // 不启动插件（避免 crash 专用链同时搬它）；直接断言 sweepRetryFailed 的遍历守卫在源码中。
    const src = readFileSync(join(process.cwd(), 'lib', 'index.js'), 'utf8')
    const at = src.indexOf('const sweepRetryFailed = () =>')
    assert.ok(at > 0)
    const seg = src.slice(at, src.indexOf('\n  }', at))
    assert.ok(seg.includes('if (isCrashBrief(fname)) continue'), '普通重投链必须跳过 crash-*')
  } finally { rmSync(base, { recursive: true, force: true }) }
})
