/**
 * 「即将执行」纯函数叶子单测（src/lib/upcoming-schedules.ts）。
 *
 * 口径（用户 2026-12-30 已确认，见 atomic-plan.md §0/§3）：
 *   - 范围：全部定时任务类型（一次性 + 周期任务的下一次 scheduledAt）；
 *     只纳入 status === 'active'、dueAt > now、dueAt - now <= 600000；
 *     已到期/禁用/取消/删除不显示；按 dueAt 升序 → title 升序 → id 升序。
 *   - 倒计时向上取整到秒 mm:ss；非正/非法 → 00:00。
 *   - 文案常量固定；schedule/catalog 只读结果解析为 { ok, entries }。
 *   - 坏数据一律保守跳过，不抛错、不出现 NaN，不修改输入。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  UPCOMING_TITLE,
  UPCOMING_EMPTY_TEXT,
  UPCOMING_LOADING_TEXT,
  UPCOMING_ERROR_TEXT,
  UPCOMING_WINDOW_MS,
  buildUpcomingSchedules,
  formatCountdown,
  parseScheduleCatalog,
} from '../src/lib/upcoming-schedules.ts'

const NOW = Date.UTC(2026, 11, 30, 4, 0, 0)
const iso = (ms) => new Date(ms).toISOString()
const at = (ms) => iso(ms)
const entry = (id, dueAt, extra = {}) => ({
  id,
  kind: 'every',
  title: `任务-${id}`,
  scheduledAt: iso(dueAt),
  status: 'active',
  sessionId: 'sess-1',
  ...extra,
})
const idsOf = (rows) => rows.map((r) => r.id)

test('常量：文案与窗口固定（用户已确认口径）', () => {
  assert.equal(UPCOMING_TITLE, '即将执行')
  assert.equal(UPCOMING_EMPTY_TEXT, '暂无 10 分钟内即将执行的任务')
  assert.equal(UPCOMING_LOADING_TEXT, '正在读取定时任务…')
  assert.equal(UPCOMING_ERROR_TEXT, '定时任务暂不可用')
  assert.equal(UPCOMING_WINDOW_MS, 600000)
})

test('U1 窗口过滤：仅 0 < dueAt-now <= 600000', () => {
  const rows = buildUpcomingSchedules({
    entries: [
      entry('past-1ms', NOW - 1),
      entry('due-now', NOW),
      entry('plus-1ms', NOW + 1),
      entry('plus-window', NOW + 600000),
      entry('plus-window+1', NOW + 600001),
    ],
    now: NOW,
  })
  assert.deepEqual(idsOf(rows), ['plus-1ms', 'plus-window'])
})

test('U2 状态过滤：仅 active 纳入；kind 未知/缺失不丢数据', () => {
  const rows = buildUpcomingSchedules({
    entries: [
      entry('active', NOW + 1000),
      entry('inactive', NOW + 2000, { status: 'inactive' }),
      entry('missing-status', NOW + 3000, { status: undefined }),
      entry('numeric-status', NOW + 4000, { status: 1 }),
      entry('other-status', NOW + 5000, { status: 'paused' }),
      entry('no-kind', NOW + 6000, { kind: undefined }),
      entry('weird-kind', NOW + 7000, { kind: 'once' }),
      entry('canceled', NOW + 8000, { status: 'canceled' }),
    ],
    now: NOW,
  })
  assert.deepEqual(idsOf(rows), ['active', 'no-kind', 'weird-kind'])
})

test('U3 排序稳定：dueAt 升序 → title 升序 → id 升序；输入顺序不影响结果', () => {
  const entries = [
    entry('z', NOW + 5000, { title: '同名' }),
    entry('a', NOW + 5000, { title: '同名' }),
    entry('m', NOW + 5000, { title: '甲' }),
    entry('b', NOW + 5000, { title: '甲' }),
    entry('early', NOW + 1000, { title: '最晚名字' }),
    entry('late', NOW + 9000, { title: '最早名字' }),
  ]
  // 同 dueAt：title 码点升序（'同名' U+540C < '甲' U+7532）→ 同名组按 id 升序 a,z → 甲组按 id 升序 b,m
  const expected = ['early', 'a', 'z', 'b', 'm', 'late']
  assert.deepEqual(idsOf(buildUpcomingSchedules({ entries, now: NOW })), expected)
  // 同一输入重复调用、以及打乱输入顺序，结果一致（不依赖 Map 插入/随机）
  assert.deepEqual(idsOf(buildUpcomingSchedules({ entries, now: NOW })), expected)
  const shuffled = [entries[3], entries[0], entries[5], entries[1], entries[4], entries[2]]
  assert.deepEqual(idsOf(buildUpcomingSchedules({ entries: shuffled, now: NOW })), expected)
})

test('U4 倒计时：向上取整到秒，mm:ss；非正/非法 → 00:00', () => {
  const cases = [
    [600000, '10:00'],
    [599999, '10:00'],
    [59000, '00:59'],
    [60000, '01:00'],
    [59999, '01:00'],
    [1500, '00:02'],
    [1000, '00:01'],
    [999, '00:01'],
    [1, '00:01'],
    [0, '00:00'],
    [-1, '00:00'],
    [-600000, '00:00'],
    [NaN, '00:00'],
    [Infinity, '00:00'],
    [-Infinity, '00:00'],
    [undefined, '00:00'],
    [null, '00:00'],
    ['1000', '00:00'],
    [3600000, '60:00'],
    [60000.4, '01:01'],
    [60000.0001, '01:01'],
  ]
  for (const [input, expected] of cases) {
    assert.equal(formatCountdown(input), expected, `formatCountdown(${String(input)})`)
  }
})

test('U5 边界：dueAt-now===600000 纳入；600001 排除；dueAt===now 排除；dueAt<now 排除', () => {
  const ok = buildUpcomingSchedules({ entries: [entry('edge-in', NOW + 600000)], now: NOW })
  assert.deepEqual(idsOf(ok), ['edge-in'])
  const out = buildUpcomingSchedules({
    entries: [entry('edge-out', NOW + 600001), entry('now', NOW), entry('past', NOW - 1)],
    now: NOW,
  })
  assert.deepEqual(out, [])
})

test('U6 绝对时间/时区：同一 UTC 瞬间的不同写法数值一致；非法日期跳过', () => {
  const instant = Date.UTC(2026, 11, 30, 12, 34, 56)
  const d = new Date(instant)
  const pad = (n, w = 2) => String(n).padStart(w, '0')
  const localNoZone = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  const rows = buildUpcomingSchedules({
    entries: [
      entry('z', 0, { scheduledAt: '2026-12-30T12:34:56.000Z' }),
      entry('plus8', 0, { scheduledAt: '2026-12-30T20:34:56+08:00' }),
      entry('local', 0, { scheduledAt: localNoZone }),
      entry('bad-empty', 0, { scheduledAt: '' }),
      entry('bad-text', 0, { scheduledAt: 'not-a-date' }),
      entry('bad-number', 0, { scheduledAt: instant }),
      entry('bad-null', 0, { scheduledAt: null }),
    ],
    now: instant - 1000,
  })
  assert.deepEqual(idsOf(rows), ['local', 'plus8', 'z'])
  assert.ok(rows.every((r) => r.dueAt === instant), 'all representations must parse to the same absolute instant')
})

test('U7 坏数据防御：非数组/坏条目/坏字段/重复 id/坏 now 一律不抛错且无 NaN', () => {
  for (const bad of [undefined, null, 0, 'x', {}, { entries: null, now: NOW }, { entries: 'x', now: NOW }, { entries: {}, now: NOW }]) {
    assert.deepEqual(buildUpcomingSchedules(bad), [], `input ${JSON.stringify(bad)}`)
  }
  for (const badNow of [NaN, Infinity, -Infinity, undefined, null, '100', {}]) {
    assert.deepEqual(
      buildUpcomingSchedules({ entries: [entry('ok', NOW + 1000)], now: badNow }),
      [],
      `now ${String(badNow)}`,
    )
  }
  const rows = buildUpcomingSchedules({
    entries: [
      null,
      undefined,
      42,
      'text',
      [],
      { scheduledAt: iso(NOW + 1000), status: 'active', title: '无 id' },
      { id: '', scheduledAt: iso(NOW + 1000), status: 'active', title: '空 id' },
      { id: '   ', scheduledAt: iso(NOW + 1000), status: 'active', title: '空白 id' },
      { id: 7, scheduledAt: iso(NOW + 1000), status: 'active', title: '非字符串 id' },
      { id: 'no-time', status: 'active', title: '无时间' },
      { id: 'bad-time', scheduledAt: 'nope', status: 'active', title: '坏时间' },
      { id: 'no-title', scheduledAt: iso(NOW + 1000), status: 'active' },
      { id: 'empty-title', scheduledAt: iso(NOW + 2000), status: 'active', title: '   ' },
      { id: 'padded', scheduledAt: iso(NOW + 3000), status: 'active', title: '  前后空格  ' },
      { id: 'titled', scheduledAt: iso(NOW + 4000), status: 'active', title: ' 真名 ' },
      // 重复 id：首个合法条目保留（后面的不同 dueAt/title 丢弃）
      { id: 'dup', scheduledAt: iso(NOW + 5000), status: 'active', title: '首次' },
      { id: 'dup', scheduledAt: iso(NOW + 6000), status: 'active', title: '第二次' },
      // 首个同 id 条目字段非法 → 继续保留后续首个合法条目
      { id: 'dup2', scheduledAt: 'bad', status: 'active', title: '非法先到' },
      { id: 'dup2', scheduledAt: iso(NOW + 7000), status: 'active', title: '合法后到' },
      // 数值字段：title 非字符串 → 回退 id
      { id: 'numeric-title', scheduledAt: iso(NOW + 8000), status: 'active', title: 123 },
    ],
    now: NOW,
  })
  assert.deepEqual(
    rows.map((r) => [r.id, r.title, r.dueAt]),
    [
      ['no-title', 'no-title', NOW + 1000],
      ['empty-title', 'empty-title', NOW + 2000],
      ['padded', '前后空格', NOW + 3000],
      ['titled', '真名', NOW + 4000],
      ['dup', '首次', NOW + 5000],
      ['dup2', '合法后到', NOW + 7000],
      ['numeric-title', 'numeric-title', NOW + 8000],
    ],
  )
  for (const row of rows) {
    assert.equal(typeof row.id, 'string')
    assert.equal(typeof row.title, 'string')
    assert.ok(Number.isFinite(row.dueAt), 'dueAt must be finite')
  }
})

test('U7b 不修改输入：entries 及其条目在调用前后深度相等', () => {
  const entries = [
    entry('b', NOW + 2000),
    entry('a', NOW + 1000),
    { id: 'dup', scheduledAt: iso(NOW + 3000), status: 'active' },
    { id: 'dup', scheduledAt: iso(NOW + 4000), status: 'active' },
    { id: '', title: 'bad' },
  ]
  const snapshot = structuredClone(entries)
  buildUpcomingSchedules({ entries, now: NOW })
  assert.deepEqual(entries, snapshot)
  const frozen = Object.freeze(entries.map((e) => Object.freeze({ ...e })))
  assert.doesNotThrow(() => buildUpcomingSchedules({ entries: frozen, now: NOW }))
})

test('U8 parseScheduleCatalog：只接受 {ok:true,value:数组}', () => {
  const list = [entry('a', NOW + 1000)]
  const ok = parseScheduleCatalog({ ok: true, value: list })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.entries, list)
  // 不修改输入
  assert.equal(list.length, 1)

  for (const bad of [
    { ok: false, error: 'boom' },
    { ok: false, value: list },
    { ok: true, value: null },
    { ok: true, value: {} },
    { ok: true, value: 'x' },
    { ok: true },
    { ok: 'true', value: list },
    undefined,
    null,
    'x',
    42,
    [],
    [list],
  ]) {
    const parsed = parseScheduleCatalog(bad)
    assert.equal(parsed.ok, false, `parse ${JSON.stringify(bad)}`)
    assert.equal('entries' in parsed, false, 'failed parse must not carry entries')
  }
})

test('U8b 解析后直接喂给过滤：ok:false 与空数组语义可区分（调用方决定失败/空态）', () => {
  assert.deepEqual(buildUpcomingSchedules({ entries: parseScheduleCatalog({ ok: true, value: [] }).entries, now: NOW }), [])
  const fail = parseScheduleCatalog({ ok: false, error: 'x' })
  assert.equal(fail.ok, false)
  // 失败结果不能被误当成「空数组」：调用方按 ok 分支
  assert.notDeepEqual(fail, { ok: true, entries: [] })
})
