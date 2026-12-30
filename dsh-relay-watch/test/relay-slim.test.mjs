/**
 * relay-slim (2026-12-29) — 极简 Delta 注入 + 长会话换新（fake factory，不新建/不杀真实会话）。
 *
 * 覆盖：
 *   A. 纯函数：Delta 提取/注入、用户五段式隔离、状态文件重复引用、换新阈值判定；
 *   B. 真实 factory 落点：createCleanSessionWithFramework（fake ctx，断言 create/mount/workspace/title/schedule）；
 *   C. 集成：outbox/inbox 注入为极简 Delta；user-facing 标记保留五段式；
 *   D. 集成：达到阈值时由可注入 fake factory 换新会话、原子改 session-map、旧会话不杀、只投新会话。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import {
  apply,
  buildSlimInjection,
  bumpStateRefCounts,
  createCleanSessionWithFramework,
  decideSessionRotation,
  extractStateFileRefs,
  isUserFacingRelayReply,
  maxStateRefCount,
  parseDeltaOf,
  RELAY_SLIM_FIXED,
} from '../lib/index.js'

const CWD = 'C:\\work'
const TITLES = { A: '⌛️-23-待办维护', U: '💬-16-用户决策', B: '🏭-36-插件生产' }

/** 复刻事故回函形态：本轮处理 + 一句话状态 + 行动 + 下一步用户必须做/可选做（旧四段）。 */
const LEGACY_REPLY = [
  '【本轮处理】矩阵已记 D 夹具复核；T4 当前 5,632 与 D/F/U 5,413 未闭合；T3 9,655/arch 9,969；T1 PASS；T2 限定；T3/arch 不签；park 未解除',
  '【一句话状态-23:40:40】D 夹具复核已入矩阵（`b-6h-arch-r1-acceptance.md` **20,111/`46149396`**）：H10 49,280/autopromote 12,257；仅改夹具；断言严格；生产代码/真实基线未变；T3/arch/T4 测试生产根；D 报 T4 **5,413**；**A 当前 T4 test 仍 5,632/`6147be67`，T4 摘要待统一**；T3 9,655/`1386c027`、arch 9,969/`fb10e664`；T1 PASS；T2 限定；T3/arch 不签；park 未解除。',
  '- **B 行动**：只读矩阵；不写 F/D、不替 V、不解除 park；待 F/D 统一 T4 摘要/V/T2 重跑；C 待 V；无 release/token/warn/重启；不碰 8091；T1 整体不称完成；6H park；r2；卖出 3/3；用户已验目标卡；T1 收盘列待用户；QFQ 失败/I 暂停；红皮书 D 完成；C seed 无回函。',
  '【下一步用户必须做】',
  '- 无「B 已登记 D 夹具复核/T4 待统一；待 F/D 核；无需用户直接操作」',
  '【下一步用户可选做】',
  '- 无「F/D 统一 T4 摘要；V/T2 用新测试重跑；B 复核；C 待 V；A 记录；U 收口」',
].join('\n')

const FIVE_PART = [
  '【一句话状态-00:00:00】已收口。',
  '【当前这段对话的主要任务】demo。',
  '【任务进度】100%。',
  '【下一步用户必须做】',
  '- 无「无需操作」',
  '【下一步用户可选做】',
  '- 无「无需操作」',
].join('\n')

const makeHarness = (opts = {}) => {
  const base = mkdtempSync(join(tmpdir(), 'relay-slim-'))
  for (const d of ['outbox', 'inbox', 'state', 'sent', 'failed', 'failed-archive', 'log']) mkdirSync(join(base, d), { recursive: true })
  const cwd = opts.cwd || CWD
  const slots = opts.slots || { A: 'session-A', U: 'session-U', B: 'session-B' }
  const map = { self: 'A', slots, ...(opts.mapExtra || {}) }
  writeFileSync(join(base, 'session-map.json'), JSON.stringify(map, null, 2) + '\n')
  const messagesBySession = new Map()
  const agents = new Map()
  const titles = new Map()
  const disposed = []
  const projectionMap = opts.projections || new Map()
  const mountedPresets = []
  const scheduleCalls = []
  const addAgent = (id, title, extra = {}) => {
    const session = { id, header: { cwd }, meta: { cwd } }
    const agent = {
      id,
      session,
      ctx: {},
      options: { provider: 'deepseek-official', model: 'deepseek-flash' },
      followup: (m) => { const arr = messagesBySession.get(id) || []; arr.push(m); messagesBySession.set(id, arr) },
      dispose: async () => { disposed.push(id) },
      ...extra,
    }
    agents.set(id, agent)
    if (!messagesBySession.has(id)) messagesBySession.set(id, [])
    if (title !== undefined && title !== null) titles.set(id, title)
    return agent
  }
  for (const [slot, id] of Object.entries(slots)) addAgent(id, opts.titles?.[slot] ?? TITLES[slot] ?? (slot + '-title'))
  if (opts.extraAgents) for (const [id, title] of Object.entries(opts.extraAgents)) addAgent(id, title)
  const ws = {
    id: 'ws-1',
    path: cwd,
    sessionIds: [...agents.keys()],
    attachSession: async (id) => { if (ws.sessionIds.includes(id) === false) ws.sessionIds.push(id) },
  }
  const services = {
    workspaceRegistry: { list: () => [ws] },
    agentPresets: {
      mount: async (agentCtx, presetId) => { mountedPresets.push(presetId); return { id: presetId ?? 'cordis' } },
      composedPreset: () => 'cordis',
    },
    sessions: {
      get: (id) => agents.get(id)?.session,
      list: () => [...agents.values()].map((a) => a.session),
    },
    sessionTitle: {
      get: (session) => titles.get(session?.id) ?? null,
      rename: (session, title) => { titles.set(session?.id, title); return { title } },
    },
    sessionProjections: {
      stateOf: (session, key) => {
        if (key === 'agentPreset') return 'cordis'
        const row = projectionMap.get(session?.id)
        return row === undefined ? undefined : row[key]
      },
    },
    schedule: opts.schedules === undefined ? undefined : {
      list: async ({ sessionId }) => { scheduleCalls.push({ op: 'list', sessionId }); return opts.schedules[sessionId] || [] },
      create: async (sessionId, req) => { scheduleCalls.push({ op: 'create', sessionId, req }); return { id: 'sch-' + scheduleCalls.length } },
      delete: async ({ sessionId, id }) => { scheduleCalls.push({ op: 'delete', sessionId, id }); return { deleted: true } },
    },
  }
  const ctx = {
    logger: { warn: () => {}, info: () => {} },
    get: (k) => services[k],
    agents: {
      get: (id) => agents.get(id),
      list: () => [...agents.values()].map((a) => ({ id: a.id })),
      resume: async () => ({ ok: true }),
      currentInitiator: () => undefined,
      create: async () => ({ agent: undefined }),
    },
    interval: (fn) => { ctx.__tickFn = fn; return () => {} },
    effect: (fn) => { fn(); return () => {} },
  }
  return { base, slots, messagesBySession, agents, ctx, ws, projectionMap, mountedPresets, scheduleCalls, titles, disposed, addAgent, services }
}

const tickUntil = async (ctx, predicate, timeoutMs = 3000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    if (predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, 15))
    if (ctx.__tickFn) await ctx.__tickFn()
  }
  return predicate()
}

const sha16Of = (path) => createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16)

// ── A. 纯函数 ────────────────────────────────────────────────────────────────
test('A1 parseDeltaOf：旧四段回函 → 极简 Delta，且不带用户五段式', () => {
  const d = parseDeltaOf(LEGACY_REPLY)
  assert.equal(d.source, 'legacy')
  assert.ok(d.conclusion.includes('5,632') || d.conclusion.includes('矩阵'))
  assert.ok(d.changes.length >= 1 && d.changes.length <= 5, '变更/冲突必须 <=5 条')
  assert.ok(d.changes.join('\n').includes('5,413') || d.changes.join('\n').includes('T4'))
  assert.ok(!d.conclusion.includes('【一句话状态'))
  assert.ok(!d.changes.join('\n').includes('下一步用户必须做'))
  assert.ok(!d.next.includes('下一步用户可选做'))
  assert.ok(d.conclusion.length <= 140)
  for (const c of d.changes) assert.ok(c.length <= 180 + 1, '单条证据行必须截断: ' + c.length)
})

test('A2 parseDeltaOf/buildSlimInjection：显式 Delta 原样保留；<=5 条；指针含 sha16', () => {
  const body = [
    '【结论】T4 唯一当前值为 5,413/2733ce3b。',
    '【变更/冲突】',
    '- B 撤销 5,632 主张；证据 `sent/reply-u-6h-arch-r1-b-ad50.md`，sha16 `2733ce3bafc7c663`',
    '- 其他不变：T3 9,655/1386c027',
    '- 第三项：local/protocol/state/u-slim-state.json 已写',
    '【下一步】V/T2 按 5,413 重跑。',
  ].join('\n')
  const d = parseDeltaOf(body)
  assert.equal(d.source, 'delta')
  assert.equal(d.conclusion, 'T4 唯一当前值为 5,413/2733ce3b。')
  assert.equal(d.changes.length, 3)
  assert.equal(d.next, 'V/T2 按 5,413 重跑。')
  const inj = buildSlimInjection({
    kind: 'inbox', fileName: 'reply-u-demo-r1.md', targetSlot: 'A', body,
    pointer: { path: 'C:\\protocol\\sent\\reply-u-demo-r1.md', bytes: 100, sha16: '2733ce3bafc7c663' },
  })
  assert.ok(inj.includes(RELAY_SLIM_FIXED))
  assert.ok(inj.includes('【结论】T4 唯一当前值为 5,413/2733ce3b。'))
  assert.ok(inj.includes('【变更/冲突】'))
  assert.ok(inj.includes('sha16=2733ce3bafc7c663'))
  assert.ok(inj.includes('C:\\protocol\\sent\\reply-u-demo-r1.md'))
  assert.ok(!inj.includes('【下一步用户必须做】'))
  const bullets = inj.split('\n').filter((l) => /^- /.test(l))
  assert.ok(bullets.length <= 5)
})

test('A3 parseDeltaOf：多于 5 条时只取 5 条；用户五段式不进入变更', () => {
  const body = [
    '【结论】demo',
    '【变更/冲突】',
    ...Array.from({ length: 9 }, (_, i) => '- 变更 ' + (i + 1) + '：local/a' + (i + 1) + '.mjs 值为 ' + (i + 1)),
    '【下一步】回函',
    '',
    '【下一步用户必须做】',
    '- 无「不应进入」',
    '【下一步用户可选做】',
    '- 无「不应进入」',
  ].join('\n')
  const d = parseDeltaOf(body)
  assert.equal(d.changes.length, 5)
  assert.ok(d.changes.every((c) => c.includes('local/a')))
  assert.ok(!d.changes.join('\n').includes('不应进入'))
})

test('A4 用户五段式隔离：显式 user-facing 标记/文件名保留五段，普通内部件仍 Delta', () => {
  assert.equal(isUserFacingRelayReply('to-USER-final.md', FIVE_PART), true)
  assert.equal(isUserFacingRelayReply('to-U-result-r1.md', '<!-- relay:user-facing -->\n' + FIVE_PART), true)
  assert.equal(isUserFacingRelayReply('to-U-result-r1.md', FIVE_PART), false)
  const kept = buildSlimInjection({ kind: 'outbox', fileName: 'to-U-result-r1.md', body: '<!-- relay:user-facing -->\n' + FIVE_PART, targetSlot: 'U' })
  assert.ok(kept.includes('【下一步用户必须做】'), '面向用户回复必须保留五段式')
  assert.ok(kept.includes('[用户可见回复 · 保留五段式]'))
  const internal = buildSlimInjection({ kind: 'inbox', fileName: 'reply-u-demo-r1.md', body: FIVE_PART, targetSlot: 'A' })
  assert.ok(internal.includes('【结论】'))
  assert.ok(!internal.includes('【下一步用户必须做】'), '内部件不得把五段式塞回下游')
  assert.ok(!internal.includes('【一句话状态'))
})

test('A5 extractStateFileRefs / bumpStateRefCounts：只认 state/matrix 文件，普通文件不计', () => {
  const text = '矩阵 `b-6h-arch-r1-acceptance.md` **20,111**；状态 `local/protocol/state/u-slim-state.json`；普通 `local/ops/note.md`；回函 `sent/reply-u-demo-r1.md`'
  const refs = extractStateFileRefs(text)
  assert.deepEqual(refs, ['b-6h-arch-r1-acceptance.md', 'local/protocol/state/u-slim-state.json'])
  let counts = bumpStateRefCounts({}, refs)
  counts = bumpStateRefCounts(counts, extractStateFileRefs('见 local/protocol/state/u-slim-state.json'))
  assert.equal(counts['local/protocol/state/u-slim-state.json'], 2)
  assert.equal(counts['b-6h-arch-r1-acceptance.md'], 1)
  assert.deepEqual(maxStateRefCount(counts), { ref: 'local/protocol/state/u-slim-state.json', count: 2 })
})

test('A6 decideSessionRotation：轮数>=8 / token / 字符 / 状态文件重复>=2 各自触发，低于阈值不触发', () => {
  const base = { rounds: 1, contextTokens: 1000, contextChars: 100, stateRefCounts: {} }
  assert.equal(decideSessionRotation(base, {}).action, 'none')
  assert.deepEqual(decideSessionRotation({ ...base, rounds: 8 }, {}).reasons.map((r) => r.code), ['ROUNDS'])
  assert.deepEqual(decideSessionRotation({ ...base, contextTokens: 120001 }, {}).reasons.map((r) => r.code), ['CONTEXT_TOKENS'])
  assert.deepEqual(decideSessionRotation({ ...base, contextChars: 240000 }, {}).reasons.map((r) => r.code), ['CONTEXT_CHARS'])
  const refReasons = decideSessionRotation({ ...base, stateRefCounts: { 'local/protocol/state/x.json': 2 } }, {}).reasons
  assert.deepEqual(refReasons.map((r) => r.code), ['STATE_REF_REPEAT'])
  assert.ok(refReasons[0].ref.endsWith('x.json'))
  // 可调阈值
  assert.equal(decideSessionRotation({ rounds: 3, contextTokens: 1, contextChars: 1, stateRefCounts: {} }, { rotateRounds: 3 }).action, 'rotate')
  assert.equal(decideSessionRotation({ rounds: 2, contextTokens: 1, contextChars: 1, stateRefCounts: {} }, { rotateRounds: 3 }).action, 'none')
})

// ── B. 真实 factory 落点（fake ctx）────────────────────────────────────────────
test('B1 createCleanSessionWithFramework：同 cwd/同 preset 建空会话，改标题、挂工作区、继承路由与定时任务', async () => {
  const h = makeHarness({
    slots: { A: 'session-A' },
    cwd: CWD,
    titles: { A: '⌛️-23-待办维护' },
    schedules: { 'session-A': [{ id: 'sch-1', kind: 'daily', time: '09:00', timeZone: 'Asia/Shanghai', title: '每日巡检', prompt: '巡检' }] },
  })
  const creates = []
  h.ctx.agents.create = async (options) => {
    creates.push(options)
    await options.setup({ scope: 'agent' })
    const session = { id: options.sessionId, header: { cwd: options.meta.cwd }, meta: { ...options.meta } }
    const agent = { id: options.sessionId, session, ctx: {}, options: { ...options.agentOptions }, dispose: async () => { h.disposed.push(options.sessionId) } }
    h.agents.set(options.sessionId, agent)
    h.titles.set(options.sessionId, '')
    return { agent, dispose: async () => { h.disposed.push(options.sessionId) } }
  }
  const oldTitle = '⌛️-23-待办维护'
  const r = await createCleanSessionWithFramework(h.ctx, {
    slot: 'A',
    oldSessionId: 'session-A',
    cwd: CWD,
    presetId: 'cordis',
    title: oldTitle + '（续）',
  })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(creates.length, 1)
  assert.equal(creates[0].meta.cwd, CWD)
  assert.equal(creates[0].meta.agentPreset, 'cordis')
  assert.equal(creates[0].agentOptions.provider, 'deepseek-official', '继承旧会话 provider')
  assert.equal(creates[0].agentOptions.model, 'deepseek-flash', '继承旧会话 model')
  assert.deepEqual(h.mountedPresets, ['cordis'], 'setup 中必须挂 preset')
  assert.equal(h.titles.get(r.sessionId), oldTitle + '（续）')
  assert.equal(h.ws.sessionIds.includes(r.sessionId), true, '新会话必须挂进工作区')
  assert.equal(r.preset, 'cordis')
  assert.equal(r.schedule.ok, true)
  assert.equal(r.schedule.created, 1)
  assert.deepEqual(h.scheduleCalls.map((c) => c.op), ['list', 'create', 'delete'], '旧定时任务：先建新→再删旧')
  assert.equal(h.disposed.includes('session-A'), false, '不得 dispose/杀旧会话')
})

test('B2 U/A 换新时根作用域无 schedule 服务 ⇒ factory 拒绝建会话（防定时任务留在旧会话）', async () => {
  const h = makeHarness({ slots: { A: 'session-A' }, titles: { A: '⌛️-23-待办维护' } })
  h.ctx.agents.create = async () => { throw new Error('不应被调用') }
  const r = await createCleanSessionWithFramework(h.ctx, {
    slot: 'A', oldSessionId: 'session-A', cwd: CWD, presetId: 'cordis', title: '⌛️-23-待办维护（续）',
  })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'E_SCHEDULE_UNAVAILABLE')
})

// ── C. 集成：Delta 注入 ───────────────────────────────────────────────────────
test('C1 集成：outbox→B / inbox→A 注入均为极简 Delta + 原件指针，旧四段与用户五段式不回流', async () => {
  const h = makeHarness({ slots: { A: 'session-A', U: 'session-U', B: 'session-B' } })
  const outName = 'to-B-a-u-6h-arch-r1-b-ad42.md'
  const inName = 'reply-u-6h-arch-r1-b-ad42.md'
  writeFileSync(join(h.base, 'outbox', outName), LEGACY_REPLY)
  writeFileSync(join(h.base, 'inbox', inName), LEGACY_REPLY)
  apply(h.ctx, { base: h.base, self: 'A', pollMs: 600000, autoWake: false, crashSlot: 'CR', slim: true, sessionRotate: false })
  const ok = await tickUntil(h.ctx, () => h.messagesBySession.get('session-B').length === 1 && h.messagesBySession.get('session-A').length === 1)
  assert.equal(ok, true)
  const toB = h.messagesBySession.get('session-B')[0].content[0].text
  const toA = h.messagesBySession.get('session-A')[0].content[0].text
  for (const [label, msg, file] of [['B', toB, outName], ['A', toA, inName]]) {
    assert.ok(msg.includes('【结论】'), label + ' 缺结论')
    assert.ok(msg.includes('【变更/冲突】'), label + ' 缺变更/冲突')
    assert.ok(msg.includes('【下一步】'), label + ' 缺下一步')
    assert.ok(msg.includes('【原件】'), label + ' 缺原件指针')
    assert.ok(msg.includes('sha16='), label + ' 缺 sha16')
    assert.ok(msg.includes(file), label + ' 缺原文件名')
    assert.ok(msg.includes(RELAY_SLIM_FIXED), label + ' 缺固定短约束兜底')
    assert.ok(!msg.includes('【本轮处理】'), label + ' 不应回灌【本轮处理】')
    assert.ok(!msg.includes('【一句话状态'), label + ' 不应回灌一句话状态')
    assert.ok(!msg.includes('【下一步用户必须做】'), label + ' 不应回灌用户必须做')
    assert.ok(!msg.includes('【下一步用户可选做】'), label + ' 不应回灌用户可选做')
    assert.ok(msg.split('\n').filter((l) => /^- /.test(l)).length <= 5, label + ' 变更条数必须 <=5')
  }
  assert.ok(toA.startsWith('[relay] 收到回函文件 ' + inName), 'inbox 头保持 relay 语义')
  assert.ok(toB.startsWith('[relay] 下游派单 ' + outName))
  const shaB = sha16Of(join(h.base, 'sent', outName))
  assert.ok(toB.includes('sha16=' + shaB), 'B 注入的 sha16 必须等于 sent 原件 sha16')
  assert.ok(toB.includes('sent\\' + outName) || toB.includes('sent/' + outName))
  assert.equal(existsSync(join(h.base, 'sent', outName)), true)
  assert.equal(existsSync(join(h.base, 'sent', inName)), true)
})

test('C2 slim:false 回退旧全文注入（回滚开关）', async () => {
  const h = makeHarness({ slots: { A: 'session-A', B: 'session-B' } })
  const name = 'to-B-a-demo-r1.md'
  writeFileSync(join(h.base, 'outbox', name), 'demo full body\n第二行')
  apply(h.ctx, { base: h.base, self: 'A', pollMs: 600000, autoWake: false, crashSlot: 'CR', slim: false, sessionRotate: false })
  const ok = await tickUntil(h.ctx, () => h.messagesBySession.get('session-B').length === 1)
  assert.equal(ok, true)
  const msg = h.messagesBySession.get('session-B')[0].content[0].text
  assert.equal(msg, 'demo full body\n第二行')
})

// ── D. 集成：换新会话 ─────────────────────────────────────────────────────────
test('D1 集成：轮数>=8 触发换新（fake factory）→ 改 session-map → 只投新会话，旧会话不杀', async () => {
  const h = makeHarness({
    slots: { A: 'session-A', U: 'session-U', B: 'session-B-old' },
    extraAgents: { 'session-B-new': TITLES.B + '（续）' },
  })
  const calls = []
  const fakeFactory = async (ctx, o) => {
    calls.push(o)
    return { ok: true, sessionId: 'session-B-new', title: o.title, preset: 'cordis' }
  }
  writeFileSync(join(h.base, 'state', 'relay-slim-state.json'), JSON.stringify({
    version: 1,
    slots: { B: { sessionId: 'session-B-old', rounds: 8, injectedChars: 1200, stateRefs: {}, title: TITLES.B, preset: 'cordis', cwd: CWD } },
    rotations: [],
  }, null, 2) + '\n')
  const fname = 'to-B-a-u-6h-arch-r1-ad50.md'
  writeFileSync(join(h.base, 'outbox', fname), LEGACY_REPLY.replace('5,632', '5,413'))
  apply(h.ctx, {
    base: h.base, self: 'A', pollMs: 600000, autoWake: false, crashSlot: 'CR',
    slim: true, sessionRotate: true, rotateSlots: ['B'], rotateRounds: 8, rotateCooldownMs: 60000,
    sessionFactory: fakeFactory,
  })
  const ok = await tickUntil(h.ctx, () => h.messagesBySession.get('session-B-new').length === 1)
  assert.equal(ok, true, '新会话应收到 1 条注入')
  assert.equal(calls.length, 1, 'factory 只应被调用 1 次')
  assert.equal(calls[0].oldSessionId, 'session-B-old')
  assert.equal(calls[0].slot, 'B')
  assert.equal(calls[0].cwd, CWD)
  assert.equal(calls[0].presetId, 'cordis')
  assert.ok(calls[0].title.includes(TITLES.B), '新标题必须保留角色关键词')
  assert.ok(calls[0].title.includes('（续）'))
  assert.equal(h.messagesBySession.get('session-B-old').length, 0, '阈值触发时旧会话不应再收到本批注入')
  assert.equal(h.messagesBySession.get('session-B-new').length, 1)
  const msg = h.messagesBySession.get('session-B-new')[0].content[0].text
  assert.ok(msg.includes('【结论】') && msg.includes('【变更/冲突】') && msg.includes('【下一步】'))
  const map = JSON.parse(readFileSync(join(h.base, 'session-map.json'), 'utf8'))
  assert.equal(map.slots.B, 'session-B-new')
  assert.ok(map.slots_meta.B.includes('relay-slim 自动换新'))
  assert.ok(map.slots_meta.B.includes('session-B-old') && map.slots_meta.B.includes('session-B-new'))
  assert.equal(existsSync(join(h.base, 'state', 'outbox-' + fname + '.done')), true)
  assert.equal(existsSync(join(h.base, 'sent', fname)), true)
  const slimState = JSON.parse(readFileSync(join(h.base, 'state', 'relay-slim-state.json'), 'utf8'))
  assert.equal(slimState.slots.B.sessionId, 'session-B-new')
  assert.equal(slimState.rotations.length, 1)
  assert.equal(slimState.rotations[0].oldSessionId, 'session-B-old')
  assert.equal(slimState.rotations[0].newSessionId, 'session-B-new')
  assert.equal(h.disposed.includes('session-B-old'), false, '旧会话不得 dispose/杀')
})

test('D3 集成：上下文 token 超阈值（sessionProjections）→ 首次投递前即换新，不先投长会话', async () => {
  const h = makeHarness({
    slots: { A: 'session-A', U: 'session-U', B: 'session-B-old' },
    extraAgents: { 'session-B-new': TITLES.B + '（续）' },
    projections: new Map([['session-B-old', { contextPressure: { projectedTokens: 200000 } }]]),
  })
  const calls = []
  const fakeFactory = async (ctx, o) => { calls.push(o); return { ok: true, sessionId: 'session-B-new', title: o.title, preset: 'cordis' } }
  writeFileSync(join(h.base, 'outbox', 'to-B-a-u-demo-r1.md'), LEGACY_REPLY)
  apply(h.ctx, {
    base: h.base, self: 'A', pollMs: 600000, autoWake: false, crashSlot: 'CR',
    slim: true, sessionRotate: true, rotateSlots: ['B'], rotateContextTokens: 120000, rotateCooldownMs: 60000,
    sessionFactory: fakeFactory,
  })
  const ok = await tickUntil(h.ctx, () => h.messagesBySession.get('session-B-new').length === 1)
  assert.equal(ok, true, '上下文超阈值应换新并把注入投到新会话')
  assert.equal(calls.length, 1)
  assert.ok(calls[0].reasons.some((r) => r.code === 'CONTEXT_TOKENS'), '应记录 CONTEXT_TOKENS 触发原因')
  assert.equal(h.messagesBySession.get('session-B-old').length, 0, '长会话不应先收到本次注入')
})

test('D2 集成：同一状态文件重复回传>=2 + fake factory 失败时冷却期内继续投旧会话（不卡队列）', async () => {
  const h = makeHarness({ slots: { A: 'session-A', B: 'session-B-old' } })
  const calls = []
  const fakeFactory = async () => { calls.push(1); return { ok: false, code: 'E_FAKE_FAIL', error: 'fake failure' } }
  writeFileSync(join(h.base, 'state', 'relay-slim-state.json'), JSON.stringify({
    version: 1,
    slots: { B: { sessionId: 'session-B-old', rounds: 1, injectedChars: 100, stateRefs: { 'local/protocol/state/u-slim-state.json': 2 }, title: TITLES.B, preset: 'cordis', cwd: CWD } },
    rotations: [],
  }, null, 2) + '\n')
  writeFileSync(join(h.base, 'outbox', 'to-B-a-demo-r1.md'), '【结论】demo\n【变更/冲突】\n- 见 local/protocol/state/u-slim-state.json\n【下一步】继续')
  apply(h.ctx, {
    base: h.base, self: 'A', pollMs: 600000, autoWake: false, crashSlot: 'CR',
    slim: true, sessionRotate: true, rotateSlots: ['B'], rotateCooldownMs: 60000, sessionFactory: fakeFactory,
  })
  const ok = await tickUntil(h.ctx, () => h.messagesBySession.get('session-B-old').length === 1)
  assert.equal(ok, true, '换新失败后冷却期内必须继续投旧会话')
  assert.ok(calls.length >= 1, 'factory 应被尝试')
  const map = JSON.parse(readFileSync(join(h.base, 'session-map.json'), 'utf8'))
  assert.equal(map.slots.B, 'session-B-old', '失败不得改 map')
  const log = readFileSync(join(h.base, 'relay.log'), 'utf8')
  assert.ok(log.includes('SLIM-ROTATE-FAIL B session-B-old'), '必须有失败日志')
})
