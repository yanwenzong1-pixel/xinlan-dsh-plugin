/**
 * 纯函数测试：「运行中会话队列概览」折叠逻辑（零依赖叶子 `src/lib/queue-overview.ts`）。
 *
 * 数据来源（已按真机 DSH 契约核对）：
 *   - 工作区：`useWorkspaces` 的 `WorkspaceSnapshot`（`items[].workspaceId/title/path/sessionIds`）；
 *   - 会话：`useSessions` 的 `SessionListState`（`byId[].running`、`displayTitle`、
 *     `projectionsBySession[].values.inbox`；`inbox['next-turn']` 是排队待下一轮的消息）。
 * 口径：只展示「工作区文件夹下正在运行（running===true）」的会话；排队数 = `inbox['next-turn'].length`。
 *
 * 运行：node --test test/queue-overview.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  QUEUE_OVERVIEW_TITLE,
  QUEUE_OVERVIEW_LOADING_TEXT,
  QUEUE_OVERVIEW_ERROR_TEXT,
  QUEUE_OVERVIEW_EMPTY_TEXT,
  QUEUE_OVERVIEW_QUEUED_LABEL,
  QUEUE_OVERVIEW_RUNNING_LABEL,
  buildQueueOverview,
  queuedCountOf,
  queuedTextOf,
} from '../src/lib/queue-overview.ts'

const sessions = (overrides = {}) => ({
  phase: 'ready',
  ids: [],
  byId: {},
  projectionsBySession: {},
  ...overrides,
})
const workspaces = (items, overrides = {}) => ({ phase: 'ready', state: 'idle', items, ...overrides })
const ws = (workspaceId, sessionIds, extra = {}) => ({ workspaceId, title: workspaceId, path: '/w/' + workspaceId, sessionIds, ...extra })
const sum = (summary, extra = {}) => ({ running: false, displayTitle: summary, ...extra })
const inbox = (queued, nextStep = 0) => ({
  'next-turn': Array.from({ length: queued }, (_, i) => ({ id: 'q' + i })),
  'next-step': Array.from({ length: nextStep }, (_, i) => ({ id: 's' + i })),
})

test('Q1 就绪态：按工作区顺序分组、按工作区内 sessionIds 顺序逐行；只收 running===true', () => {
  const result = buildQueueOverview({
    sessions: sessions({
      ids: ['s1', 's2', 's3', 's4', 's5'],
      byId: {
        s1: sum('会话一', { running: true }),
        s2: sum('会话二（未运行）'),
        s3: sum('会话三', { running: true }),
        s4: sum('会话四', { running: true }),
        s5: sum('会话五（不属于任何工作区）', { running: true }),
      },
      projectionsBySession: {
        s1: { values: { inbox: inbox(2) } },
        s2: { values: { inbox: inbox(9) } },
        s3: { values: { inbox: inbox(0) } },
        s4: { values: { inbox: inbox(1) } },
        s5: { values: { inbox: inbox(7) } },
      },
    }),
    workspaces: workspaces([
      ws('ws-a', ['s1', 's2', 's3'], { title: '项目甲' }),
      ws('ws-b', ['s4'], { title: '项目乙' }),
    ]),
  })
  assert.equal(result.state, 'ready')
  assert.deepEqual(result.groups, [
    { workspaceId: 'ws-a', workspaceName: '项目甲', sessions: [
      { sessionId: 's1', name: '会话一', queued: 2 },
      { sessionId: 's3', name: '会话三', queued: 0 },
    ] },
    { workspaceId: 'ws-b', workspaceName: '项目乙', sessions: [
      { sessionId: 's4', name: '会话四', queued: 1 },
    ] },
  ])
  assert.equal(result.runningCount, 3)
  assert.equal(result.queuedCount, 3)
})

test('Q2 排队数口径：只数 inbox[“next-turn”]；next-step 不计；缺失/坏数据一律 0，绝不 NaN', () => {
  // next-step（本轮内注入输入）不是「排队任务」，不得计入
  assert.equal(queuedCountOf(inbox(3, 4)), 3)
  assert.equal(queuedCountOf({ 'next-turn': [], 'next-step': [{}, {}] }), 0)
  assert.equal(queuedCountOf({ 'next-turn': [{}, {}, {}, {}, {}] }), 5)
  for (const bad of [undefined, null, 'x', 3, [], {}, { 'next-turn': 'nope' }, { 'next-turn': null }]) {
    assert.equal(queuedCountOf(bad), 0, '坏 inbox=' + JSON.stringify(bad))
  }

  // projectionsBySession 优先；缺失时回落到会话摘要上的 projectionValues
  const result = buildQueueOverview({
    sessions: sessions({
      byId: {
        a: sum('A', { running: true, projectionValues: { inbox: inbox(1) } }),
        b: sum('B', { running: true, projectionValues: { inbox: inbox(8) } }),
      },
      projectionsBySession: {
        a: { values: { inbox: inbox(4) } },
        b: { values: {} },
      },
    }),
    workspaces: workspaces([ws('w', ['a', 'b'])]),
  })
  assert.deepEqual(result.groups[0].sessions.map((s) => s.queued), [4, 8])
  assert.equal(result.queuedCount, 12)
})

test('Q3 名称回退：会话 displayTitle → title → id；工作区 title → 路径末段 → workspaceId', () => {
  const result = buildQueueOverview({
    sessions: sessions({
      byId: {
        s1: { running: true, displayTitle: '  标题甲  ', title: '旧标题' },
        s2: { running: true, displayTitle: '   ', title: ' 备用标题 ' },
        s3: { running: true },
        s4: { running: true, displayTitle: '', title: '' },
      },
      projectionsBySession: {},
    }),
    workspaces: workspaces([
      { workspaceId: 'w1', title: '  项目甲  ', path: '/ignored/path', sessionIds: ['s1'] },
      { workspaceId: 'w2', title: '', path: '/home/me/项目乙/', sessionIds: ['s2'] },
      { workspaceId: 'w3', title: '   ', path: 'C:\\work\\repo\\', sessionIds: ['s3'] },
      { workspaceId: 'w4', path: '', sessionIds: ['s4'] },
    ]),
  })
  assert.deepEqual(result.groups.map((g) => g.workspaceName), ['项目甲', '项目乙', 'repo', 'w4'])
  assert.deepEqual(result.groups.map((g) => g.sessions[0].name), ['标题甲', '备用标题', 's3', 's4'])
})

test('Q4 状态：缺数据源/工作区错误 ⇒ error；任一 phase=pending ⇒ loading；error 优先', () => {
  const readySessions = sessions()
  const readyWorkspaces = workspaces([])
  assert.equal(buildQueueOverview({ sessions: undefined, workspaces: readyWorkspaces }).state, 'error')
  assert.equal(buildQueueOverview({ sessions: readySessions, workspaces: null }).state, 'error')
  assert.equal(buildQueueOverview({ sessions: readySessions, workspaces: workspaces([], { state: 'error' }) }).state, 'error')
  assert.equal(buildQueueOverview({ sessions: sessions({ phase: 'pending' }), workspaces: readyWorkspaces }).state, 'loading')
  assert.equal(buildQueueOverview({ sessions: readySessions, workspaces: workspaces([], { phase: 'pending' }) }).state, 'loading')
  assert.equal(buildQueueOverview({ sessions: undefined, workspaces: workspaces([], { phase: 'pending' }) }).state, 'error', '数据源缺失是 error，不是 loading')
  assert.equal(buildQueueOverview({ sessions: sessions({ phase: 'pending' }), workspaces: workspaces([], { state: 'error' }) }).state, 'error', '错误优先于 loading')
  // 已首拉成功后的后台刷新（state=loading / idle）仍展示已有数据
  for (const state of ['loading', 'idle']) {
    assert.equal(buildQueueOverview({ sessions: readySessions, workspaces: workspaces([], { state }) }).state, 'ready', 'state=' + state)
  }
  // 非就绪态不产出可能过期的行
  for (const inputs of [
    { sessions: undefined, workspaces: readyWorkspaces },
    { sessions: sessions({ phase: 'pending' }), workspaces: readyWorkspaces },
    { sessions: readySessions, workspaces: workspaces([ws('w', ['x'])], { state: 'error' }) },
  ]) {
    const r = buildQueueOverview(inputs)
    assert.deepEqual(r.groups, [])
    assert.equal(r.runningCount, 0)
    assert.equal(r.queuedCount, 0)
  }
})

test('Q5 空态：就绪但没有运行中会话 ⇒ 无分组（即使有工作区与排队但未运行的会话）', () => {
  const r = buildQueueOverview({
    sessions: sessions({ byId: { s1: sum('闲置', { running: false, projectionValues: { inbox: inbox(3) } }) } }),
    workspaces: workspaces([ws('w1', ['s1']), ws('w2', [])]),
  })
  assert.equal(r.state, 'ready')
  assert.deepEqual(r.groups, [])
  assert.equal(r.runningCount, 0)
  assert.equal(r.queuedCount, 0)
})

test('Q6 边界：缺 byId/unfinished 行跳过、重复归属只算第一次、坏 sessionIds 不崩、running 非 true 不算', () => {
  const r = buildQueueOverview({
    sessions: sessions({
      byId: {
        a: { running: true },
        b: sum('B', { running: 1 }),
        c: sum('C', { running: 'true' }),
        d: sum('D', { running: true }),
      },
      projectionsBySession: { a: { values: { inbox: inbox(1) } } },
    }),
    workspaces: workspaces([
      ws('w1', ['missing', 'a', 'b', 'c', '', 42, 'a'], {}),
      ws('w2', ['a', 'd']),
      { workspaceId: 'w3', sessionIds: 'not-an-array' },
      { workspaceId: '', title: '无 id 工作区', sessionIds: ['d'] },
    ]),
  })
  assert.deepEqual(r.groups.map((g) => g.workspaceId), ['w1', 'w2'])
  assert.deepEqual(r.groups[0].sessions.map((s) => s.sessionId), ['a'], 'running 必须是严格 true；重复 id 只留第一次')
  assert.deepEqual(r.groups[1].sessions.map((s) => s.sessionId), ['d'], '跨工作区重复归属只算第一个工作区')
  assert.equal(r.runningCount, 2)
})

test('Q7 规模与性能：2000 个会话成员 / 400 个运行中，单次折叠远低于 100ms 且结果正确', () => {
  const byId = {}
  const projectionsBySession = {}
  const items = []
  for (let w = 0; w < 40; w += 1) {
    const ids = []
    for (let s = 0; s < 50; s += 1) {
      const id = `w${w}-s${s}`
      ids.push(id)
      const running = s < 10
      byId[id] = { running, displayTitle: `会话 ${id}` }
      projectionsBySession[id] = { values: { inbox: inbox(running ? 50 : 0, running ? 5 : 0) } }
    }
    items.push({ workspaceId: `w${w}`, title: `工作区 ${w}`, path: `/w/${w}`, sessionIds: ids })
  }
  const input = { sessions: sessions({ ids: Object.keys(byId), byId, projectionsBySession }), workspaces: workspaces(items) }
  // 冻结输入：保证纯函数不写输入（任何尝试改写会抛 TypeError）
  for (const s of Object.values(byId)) Object.freeze(s)
  for (const p of Object.values(projectionsBySession)) Object.freeze(p)
  for (const g of items) Object.freeze(g)
  Object.freeze(items)
  const started = performance.now()
  const r = buildQueueOverview(input)
  const elapsed = performance.now() - started
  assert.equal(r.state, 'ready')
  assert.equal(r.groups.length, 40)
  assert.equal(r.runningCount, 400)
  assert.equal(r.queuedCount, 400 * 50)
  assert.equal(r.groups[0].sessions.length, 10)
  assert.ok(elapsed < 100, `折叠 2000 成员耗时过高：${elapsed.toFixed(2)}ms`)
})

test('Q8 文案常量与徽标文案逐字锁定（v0.3.2：排队 0 → 运行中；>0 → 排队 N；非法计数按 0）', () => {
  assert.equal(QUEUE_OVERVIEW_TITLE, '运行中会话')
  assert.equal(QUEUE_OVERVIEW_LOADING_TEXT, '正在读取会话状态…')
  assert.equal(QUEUE_OVERVIEW_ERROR_TEXT, '会话状态暂不可用')
  assert.equal(QUEUE_OVERVIEW_EMPTY_TEXT, '暂无运行中的会话')
  assert.equal(QUEUE_OVERVIEW_QUEUED_LABEL, '排队')
  assert.equal(QUEUE_OVERVIEW_RUNNING_LABEL, '运行中')
  assert.equal(queuedTextOf(0), '运行中')
  assert.equal(queuedTextOf(7), '排队 7')
  assert.equal(queuedTextOf(12345), '排队 12345')
  assert.equal(queuedTextOf(0.9), '运行中', '不足 1 的非法小数按 0 处理，不显示「排队 0」')
  for (const bad of [NaN, -1, -0.5, Infinity, undefined, null, '3']) {
    assert.equal(queuedTextOf(bad), '运行中', 'bad=' + String(bad))
  }
})
