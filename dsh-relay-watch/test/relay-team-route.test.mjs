/** v0.7.0 Team Worker route branch — offline harness (fake ctx, no real DSH). */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, parseTeammateRoute } from '../lib/index.js'

const makeBase = () => {
  const base = mkdtempSync(join(tmpdir(), 'relay-team-'))
  for (const d of ['outbox', 'inbox', 'state', 'sent', 'failed', 'failed-archive', 'log']) mkdirSync(join(base, d), { recursive: true })
  writeFileSync(join(base, 'session-map.json'), JSON.stringify({ self: 'A', slots: { A: 'session-A', U: 'session-U' } }))
  return base
}
const makeCtx = () => {
  const captured = { A: [], U: [], team: [] }
  const ids = { A: 'session-A', U: 'session-U' }
  const svc = {
    fail: false,
    sendMessage: async (lead, req) => {
      captured.team.push({ leadId: lead.id, target: req.target, text: req.content.map((b) => b.text).join('') })
      if (svc.fail) throw Object.assign(new Error('worker not found'), { code: 'TEAM_NOT_MEMBER' })
      return { messageId: 'tm-test' }
    },
  }
  const ctx = {
    logger: { warn: () => {}, info: () => {} },
    get: (k) => k === 'agentTeams' ? svc : undefined,
    agents: {
      get: (id) => {
        const slot = Object.keys(ids).find((s) => ids[s] === id)
        return slot === undefined ? undefined : { id, followup: (m) => captured[slot].push(m) }
      },
      list: () => Object.values(ids).map((id) => ({ id })),
      resume: async () => ({ ok: true }),
    },
    interval: (fn) => { ctx.__tickFn = fn; return () => {} },
    effect: (fn) => { fn(); return () => {} },
  }
  return { ctx, captured, svc, ids }
}
const tickWait = async (ctx, predicate, timeoutMs = 3000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    if (predicate()) return true
    await new Promise((r) => setTimeout(r, 20))
    if (ctx.__tickFn) await ctx.__tickFn()
  }
  return predicate()
}
const bodyWithRoute = (name = 'reply-u-demo-r1.md', worker = 'task-u-demo-r1') => [
  '【A→Task Worker 直投】' + name,
  '',
  '- 原回函：`local/protocol/sent/' + name + '`',
  '- 说明：A 回函经 relay 直投 Task Worker；非用户决策、非 U 验收指令。',
  '- 路由: team',
  '- worker: ' + worker,
  '- taskId: u-demo-r1',
  '',
  '```',
  'demo body',
  '```',
  '',
].join('\n')

const scenario = async (teamRoute, mutate) => {
  const base = makeBase()
  const { ctx, captured, svc } = makeCtx()
  if (mutate) mutate({ base, svc, ctx })
  apply(ctx, { base, self: 'A', pollMs: 600000, autoWake: false, crashSlot: 'CR', teamRoute, teamLeadSlot: 'U', maxRetry: 2 })
  const fname = 'to-U-result-auto-reply-u-demo-r1.md'
  writeFileSync(join(base, 'outbox', fname), bodyWithRoute())
  return { base, fname, ctx, captured, svc }
}
const receiptOf = (base, fname) => readFileSync(join(base, 'state', 'outbox-' + fname + '.done'), 'utf8')

// 0) parser
{
  assert.deepEqual(parseTeammateRoute(bodyWithRoute()), { worker: 'task-u-demo-r1', taskId: 'u-demo-r1' })
  assert.equal(parseTeammateRoute('- 路由: team\n- worker: lead\n'), null, 'lead 不可作为 worker')
  assert.equal(parseTeammateRoute('- 路由: team\n- worker: Bad_Name\n'), null, '必须 lower-kebab')
  assert.equal(parseTeammateRoute('no route'), null)
  // 头部解析只读围栏前；围栏内（回函摘录）的路由头绝不能生效。
  const injectedOnly = '【A→U 自动转发】r.md\n\n- 说明：自动转发\n\n```\n- 路由: team\n- worker: task-u-second-r1\n```\n'
  assert.equal(parseTeammateRoute(injectedOnly), null, '摘录内路由头不得触发')
  const both = '- 路由: team\n- worker: task-u-single-r1\n\n```\n- worker: task-u-second-r1\n```\n'
  assert.deepEqual(parseTeammateRoute(both), { worker: 'task-u-single-r1', taskId: null }, '摘录不得覆盖头部目标')
  assert.equal(parseTeammateRoute('- 路由: team\n- worker: task-u-a-r1\n- worker: task-u-b-r1\n'), null, '重复 worker 必须拒绝')
  assert.equal(parseTeammateRoute('- 路由: team\n- 路由: team\n- worker: task-u-a-r1\n'), null, '重复路由必须拒绝')
  console.log('PASS P 路由头解析（含围栏/重复注入）')
}

// 1) success → team send; do not followup U
{
  const s = await scenario(true)
  const ok = await tickWait(s.ctx, () => existsSync(join(s.base, 'sent', s.fname)))
  assert.equal(ok, true)
  assert.equal(s.captured.team.length, 1)
  assert.equal(s.captured.team[0].target, 'task-u-demo-r1')
  assert.equal(s.captured.team[0].leadId, 'session-U')
  assert.ok(s.captured.team[0].text.includes('非用户决策'))
  assert.equal(s.captured.U.length, 0, 'team 成功不得再投 U')
  assert.ok(receiptOf(s.base, s.fname).includes('SENT -> team:task-u-demo-r1'))
  console.log('PASS T1 team 成功：按 worker 名直投，U=0')
}

// 2) team failure → fallback U
{
  const s = await scenario(true, ({ svc }) => { svc.fail = true })
  const ok = await tickWait(s.ctx, () => existsSync(join(s.base, 'sent', s.fname)))
  assert.equal(ok, true)
  assert.equal(s.captured.team.length, 1)
  assert.equal(s.captured.U.length, 1, 'team 失败必须回退 U')
  assert.ok(receiptOf(s.base, s.fname).includes('SENT -> U(fallback)'))
  console.log('PASS T2 team 失败：回退 U，写 fallback 收据')
}

// 3) default off → old U path unchanged
{
  const s = await scenario(false)
  const ok = await tickWait(s.ctx, () => existsSync(join(s.base, 'sent', s.fname)))
  assert.equal(ok, true)
  assert.equal(s.captured.U.length, 1)
  assert.equal(s.captured.team.length, 0)
  assert.ok(receiptOf(s.base, s.fname).includes('SENT -> U'))
  console.log('PASS T3 默认关闭：仍投 U')
}
