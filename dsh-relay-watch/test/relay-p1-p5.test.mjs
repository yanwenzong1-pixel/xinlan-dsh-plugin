/**
 * automation-p125-r1 · relay P1 快车道 / P2 独立调度 / P5 单飞幂等
 *
 * T1 带槽位直投 B 不投 A；T2 无槽位投 A；T3 重复 taskId 只投一次；
 * T4 -ad1 可投并记录父任务；T5 A 队列不被执行任务占用；T6 旧件兼容。
 *
 * 必红对照（实现前）：T1 会被投给 A、不会出现 AUTO-DISPATCH 日志/auto-dispatched JSON；
 * 实现后本文件全绿。运行：node test/relay-p1-p5.test.mjs
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { apply, parseAutoDispatchSlot, autoDispatchTaskIdOf, dispatchParentOf } from '../lib/index.js'

const base = join(tmpdir(), 'relay-p125-' + Date.now().toString(36))
for (const d of ['outbox', 'inbox', 'state', 'sent', 'failed', 'failed-archive', 'log']) mkdirSync(join(base, d), { recursive: true })
const ids = { A: 'session-A', B: 'session-B', F: 'session-F', I: 'session-I', V: 'session-V' }
const captured = { A: [], B: [], F: [], I: [], V: [] }
const fakeCtx = {
  logger: { warn: () => {}, info: () => {} },
  get: () => undefined,
  agents: {
    get: (id) => {
      for (const [slot, sid] of Object.entries(ids)) if (sid === id) return { id, followup: (m) => captured[slot].push(m) }
      return undefined
    },
    list: () => Object.values(ids).map((id) => ({ id })),
    resume: async () => ({ ok: true }),
  },
  interval: (fn) => { fakeCtx.__tickFn = fn; return () => {} },
  effect: (fn) => { fn(); return () => {} },
}
writeFileSync(join(base, 'session-map.json'), JSON.stringify({ self: 'A', slots: ids }))
// P5 预置：task-t3 已 dispatched，重复件必须 DEDUPE 跳过（不投 A/B）。
writeFileSync(join(base, 'state', 'dispatch-ledger.json'), JSON.stringify({
  version: 1,
  entries: { 'task-t3': { taskId: 'task-t3', status: 'dispatched', parent: null, slot: 'B', at: '2026-11-25T00:00:00+08:00' } },
}, null, 2) + '\n')
apply(fakeCtx, { base, self: 'A', pollMs: 600000, autoWake: false, crashSlot: 'CR' })

const results = []
const test = async (name, fn) => {
  try { await fn(); results.push({ name, ok: true }); console.log('PASS ' + name) }
  catch (e) { results.push({ name, ok: false }); console.log('FAIL ' + name + ' :: ' + (e && e.message)) }
}
const tickWait = async (predicate, timeoutMs = 6000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    if (predicate()) return true
    await new Promise((r) => setTimeout(r, 40))
    if (fakeCtx.__tickFn) await fakeCtx.__tickFn()
  }
  return false
}
const logText = () => { try { return readFileSync(join(base, 'relay.log'), 'utf8') } catch { return '' } }
const ledger = () => JSON.parse(readFileSync(join(base, 'state', 'dispatch-ledger.json'), 'utf8'))

await test('unit: 槽位/target 解析 + taskId/parent', () => {
  assert.equal(parseAutoDispatchSlot('执行槽位：B\n正文').slot, 'B')
  assert.equal(parseAutoDispatchSlot('执行槽位: F\n正文').slot, 'F')
  assert.equal(parseAutoDispatchSlot('正文\ntarget: I\n').slot, 'I')
  assert.equal(parseAutoDispatchSlot('正文无字段'), null)
  assert.equal(autoDispatchTaskIdOf('to-A-task-1.md'), 'task-1')
  assert.equal(autoDispatchTaskIdOf('to-B-x.md'), null)
  assert.equal(dispatchParentOf('task-ad1'), 'task')
  assert.equal(dispatchParentOf('task-r2'), 'task')
  assert.equal(dispatchParentOf('task-r1'), null)
  console.log('  · P125-U 读数：执行槽位/target/taskId/parent 解析通过')
})

await test('T1 带执行槽位：to-A 直投 B，不投 A，写 marker/ledger/log', async () => {
  const fname = 'to-A-task-t1.md'
  writeFileSync(join(base, 'outbox', fname), '执行槽位：B\nT1 正文\n')
  const ok = await tickWait(() => existsSync(join(base, 'sent', fname)))
  assert.equal(ok, true)
  assert.equal(captured.B.length, 1)
  assert.equal(captured.A.length, 0, '执行任务不应占用 A 队列')
  assert.ok(logText().includes('AUTO-DISPATCH ' + fname))
  const marker = JSON.parse(readFileSync(join(base, 'state', 'outbox-task-t1.auto-dispatched.json'), 'utf8'))
  assert.equal(marker.taskId, 'task-t1')
  assert.equal(marker.slot, 'B')
  assert.equal(marker.status, 'dispatched')
  assert.equal(ledger().entries['task-t1'].status, 'dispatched')
  console.log('  · T1 读数：B=1/A=0，marker+ledger+log 齐')
})

await test('T2 无槽位：to-A 仍投 A，不写 marker', async () => {
  const fname = 'to-A-task-t2.md'
  writeFileSync(join(base, 'outbox', fname), 'T2 无槽位正文\n')
  const ok = await tickWait(() => existsSync(join(base, 'sent', fname)))
  assert.equal(ok, true)
  assert.equal(captured.A.length, 1)
  assert.equal(existsSync(join(base, 'state', 'outbox-task-t2.auto-dispatched.json')), false)
  assert.equal(ledger().entries['task-t2'], undefined)
  console.log('  · T2 读数：A=1，无 marker/ledger')
})

await test('T3 重复 taskId：预置 dispatched ⇒ DEDUPE，只投一次', async () => {
  const fname = 'to-A-task-t3.md'
  writeFileSync(join(base, 'outbox', fname), '执行槽位：B\nT3 重复正文\n')
  const ok = await tickWait(() => existsSync(join(base, 'sent', fname)))
  assert.equal(ok, true)
  assert.equal(captured.B.length, 1, '重复件不得再投')
  assert.equal(captured.A.length, 1, '重复件不得投 A')
  assert.ok(logText().includes('DEDUPE ' + fname))
  assert.equal(existsSync(join(base, 'state', 'outbox-task-t3.auto-dispatched.json')), false)
  assert.equal(ledger().entries['task-t3'].status, 'dispatched')
  console.log('  · T3 读数：重复件 DEDUPE，B 不增')
})

await test('T4 -ad1 新任务：target 形式直投 B，记录 parent', async () => {
  const fname = 'to-A-task-t4-ad1.md'
  writeFileSync(join(base, 'outbox', fname), 'target: B\nT4 子任务正文\n')
  const ok = await tickWait(() => existsSync(join(base, 'sent', fname)))
  assert.equal(ok, true)
  assert.equal(captured.B.length, 2)
  const m = JSON.parse(readFileSync(join(base, 'state', 'outbox-task-t4-ad1.auto-dispatched.json'), 'utf8'))
  assert.equal(m.taskId, 'task-t4-ad1')
  assert.equal(m.parent, 'task-t4')
  assert.equal(ledger().entries['task-t4-ad1'].parent, 'task-t4')
  console.log('  · T4 读数：-ad1 直投，parent=task-t4')
})

await test('T4b -r2 新任务：也直投并记录父任务', async () => {
  const fname = 'to-A-task-t5-r2.md'
  writeFileSync(join(base, 'outbox', fname), '执行槽位：B\nT4b 正文\n')
  const ok = await tickWait(() => existsSync(join(base, 'sent', fname)))
  assert.equal(ok, true)
  assert.equal(captured.B.length, 3)
  const m = JSON.parse(readFileSync(join(base, 'state', 'outbox-task-t5-r2.auto-dispatched.json'), 'utf8'))
  assert.equal(m.parent, 'task-t5')
  assert.equal(ledger().entries['task-t5-r2'].status, 'dispatched')
  console.log('  · T4b 读数：-r2 直投，parent=task-t5')
})

await test('T5 A 队列不被执行任务占用 + P2 计数/无新槽', async () => {
  assert.equal(captured.A.length, 1, 'A 只应收到 T2 旧件')
  assert.equal(captured.B.length, 3)
  // 5 tick 刷状态文件，确认 autoDispatched 计数且 slots 未新增
  for (let i = 0; i < 6; i += 1) await fakeCtx.__tickFn()
  const st = JSON.parse(readFileSync(join(base, 'state', 'relay-status.json'), 'utf8'))
  assert.equal(st.autoDispatched, 3)
  assert.equal(st.autoDeduped >= 1, true)
  const map = JSON.parse(readFileSync(join(base, 'session-map.json'), 'utf8'))
  assert.deepEqual(Object.keys(map.slots).sort(), ['A', 'B', 'F', 'I', 'V'])
  console.log('  · T5 读数：A=1；autoDispatched=3；slots 未增')
})

await test('T6 旧件兼容：无字段 to-A 仍投 A；同名重复有 DEDUPE 日志', async () => {
  const fname = 'to-A-legacy-r1.md'
  writeFileSync(join(base, 'outbox', fname), '旧格式正文，无槽位字段\n')
  const ok = await tickWait(() => existsSync(join(base, 'sent', fname)))
  assert.equal(ok, true)
  assert.equal(captured.A.length, 2)
  // 同名旧件再次落盘（temp 模拟重放）：收据命中，仍不投 A。
  writeFileSync(join(base, 'outbox', fname), '旧格式正文，无槽位字段\n')
  await fakeCtx.__tickFn()
  assert.equal(captured.A.length, 2)
  console.log('  · T6 读数：旧件 A 投递；重复未再投')
})

try {
  console.log('relay.log AUTO-DISPATCH:\n' + logText().split(/\r?\n/u).filter((x) => x.includes('AUTO-DISPATCH')).join('\n'))
  console.log('relay.log DEDUPE:\n' + logText().split(/\r?\n/u).filter((x) => x.includes('DEDUPE ')).join('\n'))
} catch (e) {}
try { rmSync(base, { recursive: true, force: true }) } catch (e) {}
const failed = results.filter((r) => !r.ok)
console.log('\nsummary: ' + (results.length - failed.length) + '/' + results.length + ' passed')
process.exit(failed.length === 0 ? 0 : 1)


