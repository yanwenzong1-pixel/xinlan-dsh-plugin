#!/usr/bin/env node
/**
 * 「运行中会话队列概览」端到端验收（v0.3.0，用户 2026-12-23 参考图）。
 *
 * 两部分：
 *   A. 确定性组件 E2E（总是运行；无宿主依赖）：
 *      用真实 Chromium + 真实 React 18 UMD + **真实构建产物 `lib/client.js`** 挂载插件组件，
 *      注入受控的 `useSessions`/`useWorkspaces` 快照（与 DSH 全局标准 props 同形），覆盖
 *      打开 / 再次点击关闭 / 点击外部与 Esc 不关闭（弹窗常驻，v0.3.1 用户指令）/ 弹窗内点击不关闭 /
 *      只有触发器点击能开关 / 空态 / 加载态 / 错误态 / 队列数量动态变化 / 大量数据性能 / 关闭态零订阅与零请求 /
 *      位置、层级、单行不折行、触发器 hover title 抑制、紧凑图标触发器。
 *      —— 空态与「队列数量变化」在真实宿主上无法在不打扰用户运行中会话的前提下构造，
 *         所以这里用同形快照确定性验证；真实集成另见下方 B。
 *   B. 真机冒烟（传 --live 或设置 DSH_AUTH_HELPER 时运行）：
 *      在 dev 3090 的真实界面上只读验证：触发器存在、点击打开、再点关闭、点外关闭、
 *      点击外部/Esc 不关闭、再次点击触发器关闭、弹窗挂在 body、位于触发器上方且在视口内、行与排队徽标自洽、无控制台报错。
 *      不点击会话/不发送消息/不写任何宿主数据。
 *
 * 环境变量（外部依赖一律走 env，不写死本机路径）：
 *   PW_PATH          playwright/index.js 的绝对路径（必需）
 *   DSH_CHECKOUT     DSH checkout 根（A 部分用其 React UMD；缺省时尝试从 DSH_HOME/repo 推断不可靠，缺失即报错）
 *   DSH_AUTH_HELPER  dsh-auth-cookie.mjs 的绝对路径（B 部分必需）
 *   DSH_HOME         staging-home（B 部分可选，传给 auth helper）
 * 用法：node scripts/e2e-queue-overview.mjs [--live] [baseUrl]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// v0.4.0：本次证据（截图/读数）写入本次证据目录，不覆盖 docs/queue-overview-20261223 的既有证据。
const docsDir = join(root, '..', 'docs', 'dialogue-alert-upcoming-20261230', 'e2e')
mkdirSync(docsDir, { recursive: true })
const readings = {}

const argv = process.argv.slice(2)
const liveRequested = argv.includes('--live') || Boolean(process.env.DSH_AUTH_HELPER)
const base = (argv.find((a) => /^https?:\/\//.test(a)) ?? process.env.DSH_BASE_URL ?? 'http://127.0.0.1:3090').replace(/\/$/, '') + '/'

const needEnv = (name, what) => {
  const value = process.env[name]
  if (value === undefined || value.trim() === '') throw new Error(`缺少环境变量 ${name}：${what}`)
  return value
}
const pwPath = needEnv('PW_PATH', 'playwright/index.js 绝对路径')
const pw = (await import(pathToFileURL(pwPath).href)).default
const checkout = needEnv('DSH_CHECKOUT', 'DSH checkout 根（用于加载 React 18 UMD）')
const reactUmd = join(checkout, 'node_modules', '.pnpm', 'node_modules', 'react', 'umd', 'react.development.js')
const reactDomUmd = join(checkout, 'node_modules', '.pnpm', 'node_modules', 'react-dom', 'umd', 'react-dom.development.js')
for (const file of [reactUmd, reactDomUmd]) {
  if (!existsSync(file)) throw new Error(`缺少 React UMD：${file}`)
}
const clientBundle = join(root, 'lib', 'client.js')
if (!existsSync(clientBundle)) throw new Error(`缺少构建产物：${clientBundle}（先 npm run build）`)

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok })
  console.log(`${ok ? '✔' : '✖'} ${name}${detail === '' ? '' : `　— ${String(detail).slice(0, 220)}`}`)
}
const near = (a, b, tolerance = 1.5) => Math.abs(a - b) <= tolerance

/** 受控快照：与 DSH SessionListState / WorkspaceSnapshot 同形的最小字段。 */
function makeSnapshot({ running = [], idle = [], workspaces = [], queueBy = {}, nextStepBy = {} } = {}) {
  const byId = {}
  const projectionsBySession = {}
  for (const s of [...running, ...idle]) {
    const id = s.id
    const queued = queueBy[id] ?? 0
    byId[id] = { running: running.some((r) => r.id === id), displayTitle: s.title }
    projectionsBySession[id] = {
      values: {
        inbox: {
          'next-turn': Array.from({ length: queued }, (_, i) => ({ id: `q-${id}-${i}` })),
          'next-step': Array.from({ length: nextStepBy[id] ?? 0 }, (_, i) => ({ id: `s-${id}-${i}` })),
        },
      },
    }
  }
  return {
    sessions: { phase: 'ready', ids: Object.keys(byId), byId, projectionsBySession },
    workspaces: { phase: 'ready', state: 'idle', items: workspaces },
  }
}

async function runHarness(browser) {
  console.log('\n== A. 确定性组件 E2E（真实构建产物 lib/client.js + React 18 UMD） ==')
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 300)))
  await page.setContent('<!doctype html><html><body style="margin:0;background:#15171c"><div id="root"></div></body></html>')
  await page.addScriptTag({ path: reactUmd })
  await page.addScriptTag({ path: reactDomUmd })
  await page.evaluate(() => {
    window.__fetchCount = 0
    window.__fetchUrls = []
    window.fetch = (input, init) => {
      window.__fetchCount += 1
      window.__fetchUrls.push(String(typeof input === 'string' ? input : input?.url ?? input))
      return Promise.resolve(new Response(JSON.stringify({ ok: false }), { status: 200, headers: { 'content-type': 'application/json' } }))
    }
    window.AudioContext = undefined
    window.webkitAudioContext = undefined
    window.__ModuleLoader__ = { load(entry) { window.__pluginEntry = entry } }

    // 1s 时钟埋点：区分「即将执行」新增的 1000ms 定时器与既有 45s 兜底。
    window.__timers = { created1s: 0, active1s: 0, oneSecondIds: new Set() }
    const realSetInterval = window.setInterval.bind(window)
    const realClearInterval = window.clearInterval.bind(window)
    window.setInterval = (fn, ms, ...args) => {
      const id = realSetInterval(fn, ms, ...args)
      if (Number(ms) === 1000) {
        window.__timers.created1s += 1
        window.__timers.active1s += 1
        window.__timers.oneSecondIds.add(id)
      }
      return id
    }
    window.clearInterval = (id) => {
      if (window.__timers.oneSecondIds.has(id)) {
        window.__timers.oneSecondIds.delete(id)
        window.__timers.active1s -= 1
      }
      return realClearInterval(id)
    }

    // 可控的 schedule remote 假件（与 Client Remote 同形：catalog() → {ok:true,value}|{ok:false,error}）。
    window.__schedule = {
      available: true,
      mode: 'ok', // ok | error | invalid | throw
      entries: [],
      calls: 0,
      gate: null,
      changedListeners: new Set(),
      resetListeners: new Set(),
    }
    window.__releaseSchedule = null
    window.__scheduleHold = () => {
      window.__schedule.gate = new Promise((resolve) => { window.__releaseSchedule = resolve })
    }
    window.__scheduleRelease = () => {
      const release = window.__releaseSchedule
      window.__releaseSchedule = null
      window.__schedule.gate = null
      if (release) release()
    }
    window.__scheduleEmitChanged = () => { for (const listener of [...window.__schedule.changedListeners]) listener() }
    window.__scheduleEmitReset = () => { for (const listener of [...window.__schedule.resetListeners]) listener() }
  })
  await page.addScriptTag({ path: clientBundle })
  const mounted = await page.evaluate(() => {
    const entry = window.__pluginEntry
    const React = window.React
    const ReactDOM = window.ReactDOM
    const plugin = entry.factory((id) => {
      if (id === 'react') return React
      if (id === 'react-dom') return ReactDOM
      throw new Error('unexpected require: ' + id)
    })
    let captured = null
    const fakeCtx = {
      slots: {
        inject: (_name, fn) => fn(),
        register: (options, Component) => { captured = { options, Component }; return () => {} },
      },
      connection: undefined,
      // 可选 Client Remote：与真实 Cordis 同形，缺失/抛错时客户端必须降级
      get(name) {
        const schedule = window.__schedule
        if (name === 'remote.schedule') {
          if (!schedule.available) return undefined
          return {
            async catalog() {
              schedule.calls += 1
              const gate = schedule.gate
              if (gate) await gate
              if (schedule.mode === 'throw') throw new Error('schedule catalog boom')
              if (schedule.mode === 'error') return { ok: false, error: { code: 'x', message: 'boom' } }
              if (schedule.mode === 'invalid') return { ok: true, value: 'not-an-array' }
              return { ok: true, value: schedule.entries }
            },
          }
        }
        if (name === 'remote') {
          return {
            $on(topic, listener) {
              if (topic !== 'schedule/changed') return () => {}
              window.__schedule.changedListeners.add(listener)
              return () => { window.__schedule.changedListeners.delete(listener) }
            },
          }
        }
        return undefined
      },
      on(name, listener) {
        if (name !== 'connection/reset') return () => {}
        window.__schedule.resetListeners.add(listener)
        return () => { window.__schedule.resetListeners.delete(listener) }
      },
    }
    plugin.apply(fakeCtx)
    if (captured === null) throw new Error('plugin did not register sidebar.footer.action')
    window.__hookCalls = { sessions: 0, workspaces: 0 }
    window.__harness = {
      rowWidth: 256,
      setData(sessions, workspaces) {
        window.__harness._setData({ sessions, workspaces })
      },
      setRowWidth(width) {
        const row = document.getElementById('footer-row')
        if (row) row.style.width = width + 'px'
        window.__harness.rowWidth = width
      },
      // 修复轮（F3）：把触发器所在行移到视口顶部附近（null = 复位到底部 40px），验证锚点上方空间不足时翻向下展开。
      setTriggerTop(top) {
        const row = document.getElementById('footer-row')
        if (!row) return
        if (top === null || top === undefined) {
          row.style.top = ''
          row.style.bottom = '40px'
        } else {
          row.style.bottom = 'auto'
          row.style.top = top + 'px'
        }
      },
      setSchedule(patch) {
        const s = window.__schedule
        if ('available' in patch) s.available = patch.available
        if ('mode' in patch) s.mode = patch.mode
        if ('entries' in patch) s.entries = patch.entries
      },
    }
    function App() {
      const [data, setData] = React.useState({
        sessions: { phase: 'ready', ids: [], byId: {}, projectionsBySession: {} },
        workspaces: { phase: 'ready', state: 'idle', items: [] },
      })
      window.__harness._setData = setData
      const useSessions = (selector) => { window.__hookCalls.sessions += 1; return selector(data.sessions) }
      const useWorkspaces = (selector) => { window.__hookCalls.workspaces += 1; return selector(data.workspaces) }
      return React.createElement(
        'div',
        { id: 'footer-row', style: { position: 'fixed', left: 12, bottom: 40, width: 256, height: 32, display: 'flex', alignItems: 'center', gap: 5 } },
        React.createElement(captured.Component, {
          wide: true,
          toggleSidebar: () => { window.__sidebarToggles = (window.__sidebarToggles ?? 0) + 1 },
          useSessions,
          useWorkspaces,
        }),
      )
    }
    ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(App))
    return { slot: captured.options }
  })
  check('H0 真产物按 DSH 契约注册 sidebar.footer.action', mounted.slot?.name === 'sidebar.footer.action' && mounted.slot?.order === 10, JSON.stringify(mounted.slot))
  await page.waitForTimeout(500)
  const trigger = page.locator('[data-dsh-queue-overview-trigger]').first()
  const panel = page.locator('[data-dsh-queue-overview="panel"]').first()
  const emptyS = () => ({ phase: 'ready', ids: [], byId: {}, projectionsBySession: {} })
  const readyW = (items = []) => ({ phase: 'ready', state: 'idle', items })

  // 初始夹具：两个工作区、3 个运行中 + 1 个未运行；排队 2/0/1，且混入 next-step（不得计入）
  const fixture = makeSnapshot({
    running: [
      { id: 's-a1', title: '会话甲一' },
      { id: 's-b1', title: '会话乙一' },
      { id: 's-a2', title: '会话甲二' },
    ],
    idle: [{ id: 's-a3', title: '会话甲三（未运行）' }],
    workspaces: [
      { workspaceId: 'ws-a', title: '项目甲', path: '/x/a', sessionIds: ['s-a1', 's-a3', 's-a2', 's-b1'] },
      { workspaceId: 'ws-b', title: '项目乙', path: '/x/b', sessionIds: ['s-b1'] },
    ],
    queueBy: { 's-a1': 2, 's-a2': 1, 's-b1': 0 },
    nextStepBy: { 's-a1': 4, 's-b1': 2 },
  })
  await page.evaluate(({ sessions, workspaces }) => window.__harness.setData(sessions, workspaces), fixture)
  await page.waitForTimeout(250)
  const baseFetch = await page.evaluate(() => window.__fetchCount)
  const baseHooks = await page.evaluate(() => ({ ...window.__hookCalls }))
  const closedSchedBase = await page.evaluate(() => ({
    calls: window.__schedule.calls, changed: window.__schedule.changedListeners.size, reset: window.__schedule.resetListeners.size,
    timers1s: window.__timers.active1s, created1s: window.__timers.created1s,
  }))
  check('H1 关闭态：触发器就绪、无弹窗；不订阅 sessions/workspaces（零 hook 调用）；不读定时任务、无订阅、无 1s 时钟',
    (await trigger.count()) === 1 && (await panel.count()) === 0 &&
    baseHooks.sessions === 0 && baseHooks.workspaces === 0 &&
    closedSchedBase.calls === 0 && closedSchedBase.changed === 0 && closedSchedBase.reset === 0 &&
    closedSchedBase.timers1s === 0 && closedSchedBase.created1s === 0,
    JSON.stringify({ hooks: baseHooks, closedSchedBase }))
  const beforeOpen = await trigger.evaluate((el) => ({ title: el.getAttribute('title'), expanded: el.getAttribute('aria-expanded'), haspopup: el.getAttribute('aria-haspopup'), text: el.textContent }))
  check('H2 触发器：原「对话: N，余额: Y元」文案保留；hover 提示含点击引导；aria 语义正确',
    /^对话: (?:\d+|--)，余额: (?:--|\d+\.\d{2})元/.test(beforeOpen.text.trim()) &&
    beforeOpen.title?.includes('点击查看运行中会话队列') && beforeOpen.expanded === 'false' && beforeOpen.haspopup === 'dialog',
    JSON.stringify({ title: beforeOpen.title, expanded: beforeOpen.expanded }))

  // 打开
  await trigger.click()
  await panel.waitFor({ state: 'visible', timeout: 3000 })
  await page.waitForTimeout(250)
  const openInfo = await page.evaluate(() => {
    const el = document.querySelector('[data-dsh-queue-overview="panel"]')
    const tr = document.querySelector('[data-dsh-queue-overview-trigger]')
    const r = el.getBoundingClientRect()
    const t = tr.getBoundingClientRect()
    const rows = [...el.querySelectorAll('[data-dsh-queue-row]')].map((row) => ({
      id: row.getAttribute('data-dsh-queue-row'), count: Number(row.getAttribute('data-dsh-queue-count')), text: row.textContent,
      parentGroup: row.closest('[data-dsh-queue-group]')?.getAttribute('data-dsh-queue-group') ?? null,
      whiteSpace: getComputedStyle(row.querySelector('span')).whiteSpace,
      overflow: getComputedStyle(row.querySelector('span')).textOverflow,
    }))
    return {
      parent: el.parentElement?.tagName, id: el.id, role: el.getAttribute('role'), label: el.getAttribute('aria-label'),
      rect: { x: r.x, y: r.y, w: r.width, h: r.height, bottom: r.bottom }, trigger: { x: t.x, y: t.y, w: t.width, h: t.height },
      viewport: { w: window.innerWidth, h: window.innerHeight },
      rows,
      groups: [...el.querySelectorAll('[data-dsh-queue-group]')].map((g) => g.getAttribute('data-dsh-queue-group')),
      header: el.innerText.split('\n')[0],
      triggerTitle: tr.getAttribute('title'), triggerExpanded: tr.getAttribute('aria-expanded'), triggerControls: tr.getAttribute('aria-controls'),
      listMissing: el.querySelector('[data-dsh-queue-state]') !== null,
      zIndex: getComputedStyle(el).zIndex, position: getComputedStyle(el).position,
    }
  })
  check('H3 点击打开：弹窗 portal 到 body、固定在触发器上方且不出视口、宽 288、区层高于侧栏、aria-expanded=true、打开时 title 被移除',
    openInfo.parent === 'BODY' && openInfo.role === 'dialog' && openInfo.triggerExpanded === 'true' &&
    openInfo.triggerTitle === null && openInfo.triggerControls === openInfo.id &&
    openInfo.position === 'fixed' && Number(openInfo.zIndex) >= 200 &&
    near(openInfo.rect.w, 288) && openInfo.rect.bottom <= openInfo.trigger.y &&
    openInfo.rect.x >= 0 && openInfo.rect.bottom <= openInfo.viewport.h && openInfo.rect.x + openInfo.rect.w <= openInfo.viewport.w,
    JSON.stringify({ rect: openInfo.rect, trigger: openInfo.trigger, z: openInfo.zIndex }))
  check('H4 数据口径：按工作区分组并保持顺序；只列 running；排队数只数 next-turn（next-step 不计）；跨区重复只算第一次',
    JSON.stringify(openInfo.groups) === JSON.stringify(['ws-a']) &&
    JSON.stringify(openInfo.rows.map((r) => [r.id, r.parentGroup, r.count])) === JSON.stringify([
      ['s-a1', 'ws-a', 2], ['s-a2', 'ws-a', 1], ['s-b1', 'ws-a', 0],
    ]) && !openInfo.rows.some((r) => r.id === 's-a3') && openInfo.listMissing === false,
    JSON.stringify(openInfo.rows.map((r) => [r.id, r.parentGroup, r.count])))
  check('H5 单行不折行 + 省略：名称 white-space=nowrap、text-overflow=ellipsis；标题文案=「运行中会话」',
    openInfo.rows.every((r) => r.whiteSpace === 'nowrap' && r.overflow === 'ellipsis') &&
    openInfo.header === '运行中会话' && openInfo.label === '运行中会话队列概览',
    JSON.stringify({ header: openInfo.header, label: openInfo.label }))
  const openSched = await page.evaluate(() => ({
    calls: window.__schedule.calls, changed: window.__schedule.changedListeners.size, reset: window.__schedule.resetListeners.size,
    active1s: window.__timers.active1s, created1s: window.__timers.created1s,
  }))
  check('H6 打开后 Live 挂载才订阅（hooks 增加）；只读且无新请求（fetch 数不变）；定时任务首读 1 次、两个订阅、单一 1s 时钟',
    (await page.evaluate(() => window.__hookCalls.sessions)) > 0 &&
    (await page.evaluate(() => window.__hookCalls.workspaces)) > 0 &&
    (await page.evaluate(() => window.__fetchCount)) === baseFetch &&
    openSched.calls === 1 && openSched.changed === 1 && openSched.reset === 1 && openSched.active1s === 1 && openSched.created1s === 1,
    JSON.stringify({ calls: await page.evaluate(() => window.__hookCalls), fetch: await page.evaluate(() => window.__fetchCount), baseFetch, openSched }))
  await page.screenshot({ path: join(docsDir, 'harness-open.png') })

  // 打开后空闲 600ms：不得有轮询式重复订阅/请求（1s 时钟只驱动「即将执行」倒计时，不重跑 Live hooks/不读 catalog）
  const idleBefore = await page.evaluate(() => ({ hooks: { ...window.__hookCalls }, fetch: window.__fetchCount, schedCalls: window.__schedule.calls, timers1s: window.__timers.created1s }))
  await page.waitForTimeout(700)
  const idleAfter = await page.evaluate(() => ({ hooks: { ...window.__hookCalls }, fetch: window.__fetchCount, schedCalls: window.__schedule.calls, timers1s: window.__timers.created1s }))
  check('H7 打开态空闲等待：无轮询/无定时重渲染（hook 调用、fetch、catalog 读取与 1s 时钟数均不增长）',
    idleAfter.hooks.sessions === idleBefore.hooks.sessions && idleAfter.hooks.workspaces === idleBefore.hooks.workspaces &&
    idleAfter.fetch === idleBefore.fetch && idleAfter.schedCalls === idleBefore.schedCalls && idleAfter.timers1s === idleBefore.timers1s,
    JSON.stringify({ before: idleBefore, after: idleAfter }))

  // ── 新增（v0.4.0）：「即将执行」区块 ─────────────────────────────────────
  const readUpcoming = () => page.evaluate(() => {
    const p = document.querySelector('[data-dsh-queue-overview="panel"]')
    if (!p) return null
    const section = p.querySelector('[data-dsh-upcoming="section"]')
    const title = p.querySelector('[data-dsh-upcoming-title]')
    const scroll = p.querySelector('[data-dsh-queue-scroll]')
    const list = p.querySelector('[data-dsh-upcoming-list]')
    const stateNode = p.querySelector('[data-dsh-upcoming-state]')
    const header = p.firstElementChild
    const rows = [...p.querySelectorAll('[data-dsh-upcoming-row]')].map((row) => {
      const name = row.children[0]
      const countdown = row.querySelector('[data-dsh-upcoming-countdown]')
      const nameStyle = getComputedStyle(name)
      const countStyle = getComputedStyle(countdown)
      const countRect = countdown.getBoundingClientRect()
      const rowRect = row.getBoundingClientRect()
      const dueMs = Date.parse(row.getAttribute('data-dsh-upcoming-due') ?? '')
      const parts = String(countdown.textContent ?? '').split(':')
      const actualSec = parts.length === 2 ? Number(parts[0]) * 60 + Number(parts[1]) : NaN
      return {
        id: row.getAttribute('data-dsh-upcoming-row'),
        due: row.getAttribute('data-dsh-upcoming-due'),
        title: name.getAttribute('title'),
        name: name.textContent,
        countdown: countdown.textContent,
        countdownDelta: actualSec - Math.ceil((dueMs - Date.now()) / 1000),
        cells: row.children.length,
        nameEllipsis: nameStyle.textOverflow === 'ellipsis' && nameStyle.whiteSpace === 'nowrap' && nameStyle.overflow === 'hidden',
        nameTruncated: name.scrollWidth > name.clientWidth + 1,
        countAlign: countStyle.textAlign,
        countNumeric: countStyle.fontVariantNumeric,
        countNowrap: countStyle.whiteSpace,
        countRightGap: Math.round(rowRect.right - countRect.right),
        countPanelGap: Math.round((p.getBoundingClientRect().right - countRect.right) * 10) / 10,
        countClickable: countdown.closest('button,a,[role="button"]') !== null,
      }
    })
    const styleOf = (el) => {
      if (!el) return null
      const s = getComputedStyle(el)
      return {
        fontSize: s.fontSize, fontWeight: s.fontWeight, color: s.color, lineHeight: s.lineHeight,
        paddingTop: s.paddingTop, paddingBottom: s.paddingBottom, paddingLeft: s.paddingLeft, paddingRight: s.paddingRight,
      }
    }
    const rectOf = (el) => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }
    }
    const docEl = document.documentElement
    const panelRect = rectOf(p)
    const sectionRect = rectOf(section)
    return {
      panel: { ...panelRect, overflow: getComputedStyle(p).overflow, overflowY: getComputedStyle(p).overflowY, display: getComputedStyle(p).display, flexDirection: getComputedStyle(p).flexDirection, clientHeight: p.clientHeight, scrollHeight: p.scrollHeight, scrollWidth: p.scrollWidth, clientWidth: p.clientWidth },
      section: sectionRect ? { ...sectionRect, overflow: getComputedStyle(section).overflow, maxHeight: getComputedStyle(section).maxHeight, display: getComputedStyle(section).display, flexDirection: getComputedStyle(section).flexDirection, scrollWidth: section.scrollWidth, clientWidth: section.clientWidth, interactive: section.querySelectorAll('button,a,[role="button"],[onclick]').length } : null,
      title: title ? { text: title.textContent, style: styleOf(title), rect: rectOf(title) } : null,
      runningHeader: header ? { text: header.textContent, style: styleOf(header), rect: rectOf(header) } : null,
      state: stateNode ? stateNode.getAttribute('data-dsh-upcoming-state') : null,
      stateText: stateNode ? stateNode.textContent : null,
      stateRole: stateNode ? stateNode.getAttribute('role') : null,
      stateHeight: stateNode ? Math.round(stateNode.getBoundingClientRect().height) : null,
      rows,
      list: list ? { ...rectOf(list), clientHeight: list.clientHeight, scrollHeight: list.scrollHeight, overflowY: getComputedStyle(list).overflowY } : null,
      runningScroll: scroll ? { ...rectOf(scroll), clientHeight: scroll.clientHeight, scrollHeight: scroll.scrollHeight, overflowY: getComputedStyle(scroll).overflowY } : null,
      trigger: rectOf(document.querySelector('[data-dsh-queue-overview-trigger]')),
      viewport: { w: window.innerWidth, h: window.innerHeight },
      doc: { scrollWidth: docEl.scrollWidth, scrollHeight: docEl.scrollHeight, innerWidth: window.innerWidth, innerHeight: window.innerHeight, bodyScrollWidth: document.body.scrollWidth, bodyScrollHeight: document.body.scrollHeight },
      pageScrollY: window.scrollY,
      upcomingText: section ? section.innerText : '',
      fullText: p.innerText,
      queueRows: p.querySelectorAll('[data-dsh-queue-row]').length,
      groups: p.querySelectorAll('[data-dsh-queue-group]').length,
      catalogCalls: window.__schedule.calls,
      fetchCount: window.__fetchCount,
      timers: { created1s: window.__timers.created1s, active1s: window.__timers.active1s },
      listeners: { changed: window.__schedule.changedListeners.size, reset: window.__schedule.resetListeners.size },
    }
  })
  const waits = (ms) => page.waitForTimeout(ms)
  const rowCount = (selector) => page.evaluate((sel) => document.querySelectorAll(sel).length, selector)
  const parseSec = (text) => { const [m, s] = String(text).split(':').map(Number); return m * 60 + s }
  const fmtMs = (ms) => new Date(ms).toISOString()

  // H19 过滤/排序/跨会话：全部类型；仅 active 且 0 < due-now <= 10min；跨会话合并；dueAt→title→id 稳定排序
  const schedT0 = Date.now()
  const LONG_NAME = '这是一个非常非常长的定时任务名称用于验证省略号与悬停全名展示是否正确'
  const catalogFull = [
    { id: 'early-a', kind: 'at', title: LONG_NAME, scheduledAt: fmtMs(schedT0 + 30000), status: 'active', sessionId: 'sess-A' },
    { id: 'tie-0', kind: 'weekly', title: '任务A', scheduledAt: fmtMs(schedT0 + 60000), status: 'active', sessionId: 'sess-C' },
    { id: 'tie-a', kind: 'daily', title: '任务B', scheduledAt: fmtMs(schedT0 + 60000), status: 'active', sessionId: 'sess-B' },
    { id: 'tie-b', kind: 'every', title: '任务B', scheduledAt: fmtMs(schedT0 + 60000), status: 'active', sessionId: 'sess-B' },
    { id: 'late-c', kind: 'cron', title: '任务C', scheduledAt: fmtMs(schedT0 + 90000), status: 'active', sessionId: 'sess-C' },
    { id: 'edge-window', kind: 'at', title: '窗口边界', scheduledAt: fmtMs(schedT0 + 590000), status: 'active', sessionId: 'sess-A' },
    { id: 'too-far', kind: 'every', title: '窗口之外', scheduledAt: fmtMs(schedT0 + 900000), status: 'active', sessionId: 'sess-A' },
    { id: 'expired', kind: 'at', title: '已到期', scheduledAt: fmtMs(schedT0 - 1000), status: 'active', sessionId: 'sess-A' },
    { id: 'inactive', kind: 'every', title: '已禁用', scheduledAt: fmtMs(schedT0 + 45000), status: 'inactive', sessionId: 'sess-A' },
    { id: 'canceled', kind: 'at', title: '已取消', scheduledAt: fmtMs(schedT0 + 45000), status: 'canceled', sessionId: 'sess-A' },
    { id: 'deleted', kind: 'at', title: '已删除', scheduledAt: fmtMs(schedT0 + 45000), status: 'deleted', sessionId: 'sess-A' },
  ]
  const callsBeforeCatalog = await page.evaluate(() => window.__schedule.calls)
  await page.evaluate((entries) => { window.__harness.setSchedule({ available: true, mode: 'ok', entries }); window.__scheduleEmitChanged() }, catalogFull)
  await page.waitForFunction(() => document.querySelectorAll('[data-dsh-upcoming-row]').length === 6, null, { timeout: 3000 }).catch(() => {})
  const up1 = await readUpcoming()
  check('H19 跨会话/过滤/排序：合并全部会话与全部 kind，仅 active 且 0<due-now<=10min；已到期/禁用/取消/删除排除；dueAt→title→id 稳定',
    up1 !== null &&
    JSON.stringify(up1.rows.map((r) => r.id)) === JSON.stringify(['early-a', 'tie-0', 'tie-a', 'tie-b', 'late-c', 'edge-window']) &&
    up1.rows.every((r) => /^\d{2}:\d{2}$/.test(r.countdown) && r.countdownDelta >= 0 && r.countdownDelta <= 2) &&
    up1.state === null && up1.upcomingText.includes('即将执行') && up1.catalogCalls === callsBeforeCatalog + 1,
    JSON.stringify({ ids: up1?.rows.map((r) => r.id), countdowns: up1?.rows.map((r) => r.countdown), deltas: up1?.rows.map((r) => r.countdownDelta), calls: [callsBeforeCatalog, up1?.catalogCalls] }))

  // H20 行两列（名称省略+title、倒计时右对齐 tabular-nums）+ 标题同款 + 区块在弹窗最下方 + 无按钮
  const longRow = up1.rows.find((r) => r.id === 'early-a')
  check('H20 行与标题契约：两列（名称省略+title 全名、倒计时右对齐 tabular-nums nowrap）；标题与「运行中会话」同款；区块在列表下方/弹窗最下方；只读无按钮',
    up1.section !== null && up1.title !== null && up1.list !== null &&
    near(up1.section.h, 160, 2) && up1.list.clientHeight >= 100 && up1.runningScroll.clientHeight > 50 &&
    up1.rows.every((r) => r.cells === 2 && r.nameEllipsis && r.countAlign === 'right' && r.countNumeric === 'tabular-nums' && r.countNowrap === 'nowrap' && r.countRightGap >= 0 && r.countRightGap <= 10 && !r.countClickable) &&
    longRow?.title === LONG_NAME && longRow?.name === LONG_NAME && longRow?.nameTruncated === true &&
    up1.title.text === '即将执行' && up1.runningHeader?.text === '运行中会话' &&
    JSON.stringify(up1.title.style) === JSON.stringify(up1.runningHeader?.style) &&
    up1.section.interactive === 0 &&
    up1.section.y >= up1.runningScroll.bottom - 1 &&
    up1.section.bottom <= up1.panel.bottom - 9 &&
    up1.section.bottom >= up1.panel.bottom - 15 &&
    up1.title.rect.y >= up1.panel.y,
    JSON.stringify({ title: up1.title?.style, running: up1.runningHeader?.style, section: up1.section, panel: up1.panel, long: longRow ? { t: longRow.title === LONG_NAME, trunc: longRow.nameTruncated } : null }))
  await page.screenshot({ path: join(docsDir, 'harness-upcoming.png') })

  // H21 刷新保留快照（不闪 loading）+ 失败仅区块内降级 + 恢复 + connection/reset 重读
  const freshEntries = [
    { id: 'fresh-1', kind: 'at', title: '刷新后一', scheduledAt: fmtMs(Date.now() + 40000), status: 'active', sessionId: 'sess-D' },
    { id: 'fresh-2', kind: 'at', title: '刷新后二', scheduledAt: fmtMs(Date.now() + 50000), status: 'active', sessionId: 'sess-E' },
  ]
  await page.evaluate(() => { window.__scheduleHold() })
  await page.evaluate(() => window.__scheduleEmitChanged())
  await waits(250)
  const duringRefresh = await readUpcoming()
  await page.evaluate((entries) => { window.__harness.setSchedule({ entries }); window.__scheduleRelease() }, freshEntries)
  await page.waitForFunction(() => {
    const p = document.querySelector('[data-dsh-queue-overview="panel"]')
    return p !== null && [...p.querySelectorAll('[data-dsh-upcoming-row]')].map((r) => r.getAttribute('data-dsh-upcoming-row')).join(',') === 'fresh-1,fresh-2'
  }, null, { timeout: 3000 }).catch(() => {})
  const afterRefresh = await readUpcoming()
  const runningRowsBeforeErr = await rowCount('[data-dsh-queue-overview="panel"] [data-dsh-queue-row]')
  await page.evaluate(() => { window.__harness.setSchedule({ mode: 'error' }); window.__scheduleEmitChanged() })
  await waits(300)
  const errored = await readUpcoming()
  const runningRowsDuringErr = await rowCount('[data-dsh-queue-overview="panel"] [data-dsh-queue-row]')
  // invalid（ok:true 但 value 非数组）同样落区块内失败
  await page.evaluate(() => { window.__harness.setSchedule({ mode: 'invalid' }); window.__scheduleEmitChanged() })
  await waits(300)
  const invalid = await readUpcoming()
  // 恢复 + connection/reset 触发重读
  const callsBeforeReset = await page.evaluate(() => window.__schedule.calls)
  await page.evaluate((entries) => { window.__harness.setSchedule({ mode: 'ok', entries }); window.__scheduleEmitReset() }, freshEntries)
  await page.waitForFunction(() => document.querySelectorAll('[data-dsh-upcoming-row]').length === 2, null, { timeout: 3000 }).catch(() => {})
  await waits(150)
  const afterReset = await readUpcoming()
  check('H21 刷新保留旧快照不闪 loading；error/invalid 仅区块内降级（运行中区块仍可用）；恢复后 connection/reset 重新读取',
    duringRefresh.rows.length === 6 && duringRefresh.state === null && !duringRefresh.upcomingText.includes('正在读取定时任务…') &&
    afterRefresh.rows.length === 2 && afterRefresh.rows[0].id === 'fresh-1' && afterRefresh.state === null &&
    errored.state === 'error' && errored.stateText === '定时任务暂不可用' && errored.rows.length === 0 && errored.section !== null &&
    runningRowsBeforeErr === 3 && runningRowsDuringErr === 3 &&
    invalid.state === 'error' && invalid.stateText === '定时任务暂不可用' &&
    afterReset.rows.length === 2 && afterReset.state === null && afterReset.catalogCalls === callsBeforeReset + 1,
    JSON.stringify({ during: { rows: duringRefresh.rows.length, state: duringRefresh.state }, after: afterRefresh.rows.map((r) => r.id), errored: { state: errored.state, text: errored.stateText, rows: errored.rows.length, running: runningRowsDuringErr }, invalid: invalid.state, afterReset: { rows: afterReset.rows.map((r) => r.id), calls: afterReset.catalogCalls, before: callsBeforeReset } }))

  // H22 倒计时递减（单一 1s 时钟）+ 到期行移除；tick 不重读 catalog、不发请求
  const tickT0 = Date.now()
  const tickEntries = [
    { id: 'tick-a', kind: 'at', title: '短倒计时', scheduledAt: fmtMs(tickT0 + 6500), status: 'active', sessionId: 'sess-A' },
    { id: 'tick-b', kind: 'at', title: '长倒计时', scheduledAt: fmtMs(tickT0 + 40000), status: 'active', sessionId: 'sess-B' },
  ]
  await page.evaluate((entries) => { window.__harness.setSchedule({ mode: 'ok', entries }); window.__scheduleEmitChanged() }, tickEntries)
  await page.waitForFunction(() => document.querySelectorAll('[data-dsh-upcoming-row]').length === 2, null, { timeout: 3000 }).catch(() => {})
  await waits(300)
  const tick1 = await readUpcoming()
  await waits(2100)
  const tick2 = await readUpcoming()
  await waits(6000)
  const tick3 = await readUpcoming()
  const a1 = tick1.rows.find((r) => r.id === 'tick-a')
  const a2 = tick2.rows.find((r) => r.id === 'tick-a')
  const b1 = tick1.rows.find((r) => r.id === 'tick-b')
  const b2 = tick2.rows.find((r) => r.id === 'tick-b')
  check('H22 单一 1s 时钟：倒计时递减、到期行自动移除、长倒计时仍在；tick 不重读 catalog/不发请求；仍只 1 个 1s 定时器',
    a1 !== undefined && a2 !== undefined && b1 !== undefined && b2 !== undefined &&
    parseSec(a2.countdown) < parseSec(a1.countdown) && parseSec(b2.countdown) < parseSec(b1.countdown) &&
    JSON.stringify(tick3.rows.map((r) => r.id)) === JSON.stringify(['tick-b']) && tick3.state === null &&
    tick3.timers.active1s === 1 && tick3.timers.created1s === 1 &&
    tick3.catalogCalls === tick2.catalogCalls && tick3.fetchCount === tick2.fetchCount,
    JSON.stringify({ a: [a1?.countdown, a2?.countdown], b: [b1?.countdown, b2?.countdown], after: tick3.rows.map((r) => [r.id, r.countdown]), timers: tick3.timers, calls: [tick2.catalogCalls, tick3.catalogCalls], fetch: [tick2.fetchCount, tick3.fetchCount] }))

  // 再次点击关闭
  const timersBeforeClose = await page.evaluate(() => ({ created1s: window.__timers.created1s, active1s: window.__timers.active1s }))
  await trigger.click()
  await page.waitForTimeout(300)
  const afterToggle = await trigger.evaluate((el) => ({ expanded: el.getAttribute('aria-expanded'), title: el.getAttribute('title') }))
  const hooksAfterClose = await page.evaluate(() => ({ ...window.__hookCalls }))
  const closedSched = await page.evaluate(() => ({
    calls: window.__schedule.calls, changed: window.__schedule.changedListeners.size, reset: window.__schedule.resetListeners.size,
    active1s: window.__timers.active1s,
  }))
  await page.waitForTimeout(1500)
  const hooksAfterClose2 = await page.evaluate(() => ({ ...window.__hookCalls }))
  const closedSched2 = await page.evaluate(() => ({
    calls: window.__schedule.calls, changed: window.__schedule.changedListeners.size, reset: window.__schedule.resetListeners.size,
    active1s: window.__timers.active1s, created1s: window.__timers.created1s,
  }))
  check('H8 再次点击触发器关闭：弹窗消失、aria-expanded=false、title 恢复；关闭后不再调用 hooks / 不读定时任务 / 0 订阅 / 0 个 1s 时钟（零订阅、零 timer、零请求）',
    (await panel.count()) === 0 && afterToggle.expanded === 'false' && afterToggle.title?.includes('点击查看运行中会话队列') &&
    hooksAfterClose2.sessions === hooksAfterClose.sessions && hooksAfterClose2.workspaces === hooksAfterClose.workspaces &&
    hooksAfterClose2.sessions === idleAfter.hooks.sessions &&
    closedSched.active1s === 0 && closedSched2.active1s === 0 && closedSched2.changed === 0 && closedSched2.reset === 0 &&
    closedSched2.calls === closedSched.calls &&
    timersBeforeClose.created1s === closedSched2.created1s,
    JSON.stringify({ hooksClosed: hooksAfterClose, hooksClosed2: hooksAfterClose2, schedClosed: closedSched2, timersBeforeClose }))

  // 首次加载态（H23）：hold 读取 → 打开时 loading 文案 + 28px 占位；release 后显示行
  await page.evaluate(() => window.__scheduleHold())
  await trigger.click()
  await panel.waitFor({ state: 'visible', timeout: 3000 })
  await page.waitForTimeout(250)
  const loadingUp = await readUpcoming()
  await page.evaluate(() => window.__scheduleRelease())
  await page.waitForFunction(() => document.querySelectorAll('[data-dsh-upcoming-row]').length >= 1, null, { timeout: 3000 }).catch(() => {})
  await page.waitForTimeout(150)
  const loadedUp = await readUpcoming()
  check('H23 首次加载态：打开时显示「正在读取定时任务…」+ 28px 占位、无行；读取完成后显示行（loading 仅首次，不闪）',
    loadingUp.state === 'loading' && loadingUp.stateText === '正在读取定时任务…' && loadingUp.stateHeight === 28 && loadingUp.rows.length === 0 && loadingUp.stateRole === 'status' &&
    loadedUp.state === null && loadedUp.rows.length >= 1 && loadedUp.rows.every((r) => /^\d{2}:\d{2}$/.test(r.countdown)),
    JSON.stringify({ loading: { state: loadingUp?.state, text: loadingUp?.stateText, h: loadingUp?.stateHeight, rows: loadingUp?.rows.length }, loaded: { rows: loadedUp?.rows.map((r) => [r.id, r.countdown]) } }))

  // 打开 → 点击外部 / Esc / 弹窗内部：一律不关闭（v0.3.1 常驻）；只有再次点击触发器才关闭
  await page.mouse.click(900, 280)
  await page.waitForTimeout(300)
  const afterOutsideClick = await panel.count()
  check('H9 点击弹窗与触发器之外不关闭（弹窗常驻，v0.3.1 用户指令）', afterOutsideClick === 1, `panels=${afterOutsideClick}`)

  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  const afterEsc = await panel.count()
  check('H10 Esc 不关闭弹窗（只有点击 message 才关闭）', afterEsc === 1, `panels=${afterEsc}`)

  const box = await panel.boundingBox()
  await page.mouse.click(box.x + Math.min(24, box.width / 2), box.y + Math.min(14, box.height / 2))
  await page.waitForTimeout(250)
  const stillOpenAfterInside = await panel.count()
  await trigger.click()
  await page.waitForTimeout(300)
  const closedByTrigger = await panel.count()
  check('H11 弹窗内点击不关闭；只有再次点击触发器才关闭', stillOpenAfterInside === 1 && closedByTrigger === 0,
    `inside=${stillOpenAfterInside} afterTrigger=${closedByTrigger}`)

  // 无 schedule 来源 → 空态（不报错、不影响运行中区块）
  await page.evaluate(() => window.__harness.setSchedule({ available: false, mode: 'ok', entries: [] }))
  await trigger.click()
  await panel.waitFor({ state: 'visible', timeout: 3000 })
  await page.waitForTimeout(300)
  const absentUp = await readUpcoming()
  await trigger.click()
  await page.waitForTimeout(250)
  await page.evaluate(() => window.__harness.setSchedule({ available: true, mode: 'ok', entries: [] }))
  check('H24 无 schedule 来源：按空态处理（「暂无 10 分钟内即将执行的任务」、28px 占位、无行、无报错）',
    absentUp.state === 'empty' && absentUp.stateText === '暂无 10 分钟内即将执行的任务' && absentUp.stateHeight === 28 && absentUp.rows.length === 0 && absentUp.stateRole === 'status',
    JSON.stringify({ state: absentUp?.state, text: absentUp?.stateText, h: absentUp?.stateHeight, rows: absentUp?.rows.length }))

  // 空态
  await page.evaluate(({ sessions, workspaces }) => window.__harness.setData(sessions, workspaces), {
    sessions: emptyS(),
    workspaces: readyW([{ workspaceId: 'ws-a', title: '项目甲', path: '/x/a', sessionIds: [] }]),
  })
  await trigger.click()
  await panel.waitFor({ state: 'visible', timeout: 3000 })
  await page.waitForTimeout(200)
  const emptyInfo = await page.evaluate(() => ({
    state: document.querySelector('[data-dsh-queue-overview="panel"] [data-dsh-queue-state]')?.getAttribute('data-dsh-queue-state') ?? null,
    text: document.querySelector('[data-dsh-queue-overview="panel"]')?.innerText ?? '',
    rows: document.querySelectorAll('[data-dsh-queue-overview="panel"] [data-dsh-queue-row]').length,
  }))
  check('H12 空态：无运行中会话 → data-dsh-queue-state=empty、文案「暂无运行中的会话」、无行',
    emptyInfo.state === 'empty' && emptyInfo.text.includes('暂无运行中的会话') && emptyInfo.rows === 0,
    JSON.stringify(emptyInfo))
  await page.screenshot({ path: join(docsDir, 'harness-empty.png') })

  // 加载态 / 错误态（打开期间动态变化）
  await page.evaluate(({ sessions, workspaces }) => window.__harness.setData(sessions, workspaces), {
    sessions: { phase: 'pending', ids: [], byId: {}, projectionsBySession: {} },
    workspaces: readyW([]),
  })
  await page.waitForTimeout(200)
  const loadingInfo = await page.evaluate(() => ({
    state: document.querySelector('[data-dsh-queue-overview] [data-dsh-queue-state]')?.getAttribute('data-dsh-queue-state') ?? null,
    text: document.querySelector('[data-dsh-queue-overview]')?.innerText ?? '',
  }))
  check('H13 加载态：会话列表 phase=pending → loading 文案「正在读取会话状态…」',
    loadingInfo.state === 'loading' && loadingInfo.text.includes('正在读取会话状态…'), JSON.stringify(loadingInfo))

  await page.evaluate(({ sessions, workspaces }) => window.__harness.setData(sessions, workspaces), {
    sessions: emptyS(),
    workspaces: { phase: 'ready', state: 'error', error: { code: 'x', message: 'boom' }, items: [] },
  })
  await page.waitForTimeout(200)
  const errorInfo = await page.evaluate(() => ({
    state: document.querySelector('[data-dsh-queue-overview] [data-dsh-queue-state]')?.getAttribute('data-dsh-queue-state') ?? null,
    text: document.querySelector('[data-dsh-queue-overview]')?.innerText ?? '',
    rows: document.querySelectorAll('[data-dsh-queue-overview] [data-dsh-queue-row]').length,
  }))
  check('H14 错误态：工作区快照 state=error → error 文案「会话状态暂不可用」、不展示旧行',
    errorInfo.state === 'error' && errorInfo.text.includes('会话状态暂不可用') && errorInfo.rows === 0,
    JSON.stringify(errorInfo))

  // 动态队列数量：运行中 0 → 3 → 1；运行态消失 → 空态；新会话出现 → 行出现
  const dyn = (running, idle, queueBy) => makeSnapshot({
    running: running.map((s) => ({ id: s.id, title: s.title })),
    idle: idle?.map((s) => ({ id: s.id, title: s.title })) ?? [],
    workspaces: [{ workspaceId: 'ws-dyn', title: '动态工作区', path: '/x/dyn', sessionIds: [...running, ...(idle ?? [])].map((s) => s.id) }],
    queueBy,
  })
  const setDyn = async (running, idle, queueBy) => {
    await page.evaluate(({ sessions, workspaces }) => window.__harness.setData(sessions, workspaces), dyn(running, idle, queueBy))
    await page.waitForTimeout(160)
  }
  const readDyn = () => page.evaluate(() => ({
    rows: [...document.querySelectorAll('[data-dsh-queue-overview] [data-dsh-queue-row]')].map((r) => [r.getAttribute('data-dsh-queue-row'), Number(r.getAttribute('data-dsh-queue-count')), r.textContent]),
    empty: document.querySelector('[data-dsh-queue-overview] [data-dsh-queue-state]')?.getAttribute('data-dsh-queue-state') ?? null,
  }))
  await setDyn([{ id: 'd1', title: '动态会话' }], [], { d1: 0 })
  const d0 = await readDyn()
  await setDyn([{ id: 'd1', title: '动态会话' }], [], { d1: 3 })
  const d3 = await readDyn()
  await setDyn([{ id: 'd1', title: '动态会话' }], [], { d1: 1 })
  const d1 = await readDyn()
  await setDyn([], [{ id: 'd1', title: '动态会话' }], { d1: 5 })
  const dEmpty = await readDyn()
  await setDyn([{ id: 'd1', title: '动态会话' }, { id: 'd2', title: '第二个' }], [], { d1: 2, d2: 0 })
  const dTwo = await readDyn()
  check('H15 队列数量动态变化：0→3→1 实时刷新（0 显示「运行中」、>0 显示「排队 N」）；运行态消失→空态；新运行会话出现→行出现（组内顺序稳定）',
    d0.rows.length === 1 && d0.rows[0][1] === 0 && d0.rows[0][2].includes('运行中') && !d0.rows[0][2].includes('排队') &&
    d3.rows.length === 1 && d3.rows[0][1] === 3 && d3.rows[0][2].includes('排队 3') &&
    d1.rows.length === 1 && d1.rows[0][1] === 1 && d1.rows[0][2].includes('排队 1') &&
    dEmpty.empty === 'empty' && dEmpty.rows.length === 0 &&
    dTwo.rows.length === 2 && dTwo.rows[0][0] === 'd1' && dTwo.rows[0][1] === 2 && dTwo.rows[1][0] === 'd2' && dTwo.rows[1][2].includes('运行中') && !dTwo.rows[1][2].includes('排队'),
    JSON.stringify({ d0: d0.rows, d3: d3.rows, dEmpty: dEmpty, dTwo: dTwo.rows }))

  // 大量数据性能：40 工作区 × 50 会话，400 个运行中，每个排队 2
  const big = { sessions: { phase: 'ready', ids: [], byId: {}, projectionsBySession: {} }, workspaces: { phase: 'ready', state: 'idle', items: [] } }
  for (let w = 0; w < 40; w += 1) {
    const ids = []
    for (let s = 0; s < 50; s += 1) {
      const id = `big-${w}-${s}`
      ids.push(id)
      big.sessions.ids.push(id)
      big.sessions.byId[id] = { running: s < 10, displayTitle: `会话 ${w}-${s}` }
      big.sessions.projectionsBySession[id] = { values: { inbox: { 'next-turn': Array.from({ length: s < 10 ? 2 : 0 }, (_, i) => ({ id: `q${i}` })), 'next-step': [] } } }
    }
    big.workspaces.items.push({ workspaceId: `ws-${w}`, title: `工作区 ${w}`, path: `/big/${w}`, sessionIds: ids })
  }
  // 关闭弹窗（v0.3.1：只有触发器可关；Esc 不关闭）
  const bigT = Date.now()
  const bigUpcoming = Array.from({ length: 20 }, (_, i) => ({
    id: `up-big-${String(i).padStart(2, '0')}`, kind: i % 2 === 0 ? 'every' : 'at',
    title: `即将执行任务 ${i}`, scheduledAt: fmtMs(bigT + 20000 + i * 1500), status: 'active', sessionId: `sess-${i % 4}`,
  }))
  if ((await panel.count()) > 0) { await trigger.click(); await page.waitForTimeout(250) }
  await page.waitForTimeout(200)
  await page.evaluate(({ sessions, workspaces, entries }) => {
    window.__harness.setData(sessions, workspaces)
    window.__harness.setSchedule({ available: true, mode: 'ok', entries })
  }, { ...big, entries: bigUpcoming })
  await page.waitForTimeout(250)
  const fetchBeforeBigOpen = await page.evaluate(() => window.__fetchCount)
  const t0 = Date.now()
  await trigger.click()
  await page.waitForFunction(
    () => document.querySelectorAll('[data-dsh-queue-overview] [data-dsh-queue-row]').length === 400 &&
      document.querySelectorAll('[data-dsh-upcoming-row]').length === 20,
    null, { timeout: 5000 }).catch(() => {})
  const openMs = Date.now() - t0
  const bigInfo = await readUpcoming()
  const bigVh = bigInfo.viewport.h
  const bigExpectH = Math.min(bigVh * 0.75, bigVh - 32)
  check('H16 性能/布局（1400×900，400 运行中 + 20 即将执行）：打开 <1500ms；弹窗 ≈75vh 且在视口内；标题栏可见；运行中/即将执行各自内部滚动；panel 自身不滚；无全页滚动；无新增请求',
    openMs < 1500 && bigInfo.queueRows === 400 && bigInfo.groups === 40 && bigInfo.rows.length === 20 &&
    bigInfo.panel.overflow === 'hidden' && bigInfo.panel.display === 'flex' && bigInfo.panel.flexDirection === 'column' &&
    bigInfo.panel.scrollHeight <= bigInfo.panel.clientHeight + 1 &&
    bigInfo.runningScroll.overflowY === 'auto' && bigInfo.runningScroll.scrollHeight > bigInfo.runningScroll.clientHeight + 100 &&
    near(bigInfo.section.h, 160, 2) && bigInfo.section.maxHeight === '160px' && bigInfo.section.overflow === 'hidden' &&
    bigInfo.list.overflowY === 'auto' && bigInfo.list.scrollHeight > bigInfo.list.clientHeight + 50 &&
    bigInfo.list.clientHeight >= 100 && bigInfo.runningScroll.clientHeight > 100 &&
    bigInfo.section.y >= bigInfo.runningScroll.bottom - 1 && bigInfo.section.bottom <= bigInfo.panel.bottom - 9 &&
    bigInfo.runningHeader.rect.h > 0 && bigInfo.runningHeader.rect.y >= bigInfo.panel.y && bigInfo.runningHeader.rect.bottom <= bigInfo.panel.bottom &&
    bigInfo.runningHeader.text === '运行中会话' && bigInfo.title.text === '即将执行' &&
    near(bigInfo.panel.h, bigExpectH, 2) &&
    bigInfo.panel.y >= 0 && bigInfo.panel.bottom <= bigVh && bigInfo.panel.x >= 0 && bigInfo.panel.right <= bigInfo.viewport.w &&
    bigInfo.doc.scrollHeight <= bigVh + 1 && bigInfo.doc.scrollWidth <= bigInfo.viewport.w && bigInfo.pageScrollY === 0 &&
    bigInfo.fetchCount === fetchBeforeBigOpen,
    JSON.stringify({ openMs, rows: bigInfo.rows.length, groups: bigInfo.groups, h: bigInfo.panel.h, expectH: bigExpectH, panel: { overflow: bigInfo.panel.overflow, display: bigInfo.panel.display, client: bigInfo.panel.clientHeight, scroll: bigInfo.panel.scrollHeight }, running: [bigInfo.runningScroll.clientHeight, bigInfo.runningScroll.scrollHeight], upcoming: { h: bigInfo.section.h, maxHeight: bigInfo.section.maxHeight, list: [bigInfo.list.clientHeight, bigInfo.list.scrollHeight] }, doc: bigInfo.doc, fetch: [fetchBeforeBigOpen, bigInfo.fetchCount] }))
  await page.screenshot({ path: join(docsDir, 'harness-large-400.png') })
  readings.big = { openMs, panelH: bigInfo.panel.h, expectH: bigExpectH, runningScroll: [bigInfo.runningScroll.clientHeight, bigInfo.runningScroll.scrollHeight], upcomingList: [bigInfo.list.clientHeight, bigInfo.list.scrollHeight], upcomingSectionH: bigInfo.section.h, doc: bigInfo.doc }
  await trigger.click()
  await page.waitForTimeout(250)

  // H25/H26/H27 小/窄视口：360×480、320×400、160×400（<176 宽度回退）——弹窗在视口内、标题栏可见、无横向溢出/无全页滚动
  const viewportEntries = Array.from({ length: 8 }, (_, i) => ({
    id: `up-vp-${i}`, kind: 'every', title: i === 0 ? LONG_NAME : `视口任务 ${i}`,
    scheduledAt: fmtMs(Date.now() + 20000 + i * 1200), status: 'active', sessionId: `sess-${i % 3}`,
  }))
  await page.evaluate((entries) => window.__harness.setSchedule({ entries }), viewportEntries)
  const viewportChecks = []
  const checkViewport = async (name, w, h, rowWidth) => {
    await page.setViewportSize({ width: w, height: h })
    await page.evaluate((rw) => window.__harness.setRowWidth(rw), rowWidth)
    await page.waitForTimeout(500)
    await trigger.click()
    await panel.waitFor({ state: 'visible', timeout: 3000 })
    await page.waitForTimeout(400)
    const info = await readUpcoming()
    const expectH = Math.min(h * 0.75, h - 32, h - 88)
    const longRow2 = info ? info.rows.find((r) => r.id === 'up-vp-0') : undefined
    const ok = info !== null &&
      info.panel.x >= 0 && info.panel.y >= 0 && info.panel.right <= w + 0.5 && info.panel.bottom <= h + 0.5 &&
      info.panel.w <= w - 16 + 0.5 && info.panel.w > 0 && near(info.panel.h, expectH, 2) &&
      info.panel.scrollWidth <= info.panel.clientWidth + 1 &&
      info.section.x >= info.panel.x + 9.5 && info.section.right <= info.panel.right - 9.5 &&
      near(info.section.h, Math.min(160, h * 0.35), 2) && info.section.overflow === 'hidden' &&
      info.runningHeader.rect.h > 0 && info.runningHeader.rect.y >= info.panel.y && info.runningHeader.rect.bottom <= info.panel.bottom &&
      info.runningHeader.text === '运行中会话' && info.title.text === '即将执行' &&
      info.title.rect.y >= info.panel.y && info.title.rect.y <= info.section.bottom &&
      info.runningScroll.overflowY === 'auto' && info.runningScroll.scrollHeight > info.runningScroll.clientHeight &&
      info.rows.length === 8 && info.list.overflowY === 'auto' && info.list.scrollHeight > info.list.clientHeight + 20 &&
      info.rows.every((r) => r.cells === 2 && r.nameEllipsis && r.countNowrap && r.countAlign === 'right' && r.countPanelGap >= 9 && r.countPanelGap <= 22) &&
      longRow2 !== undefined && longRow2.nameTruncated === true && longRow2.title === LONG_NAME &&
      info.doc.scrollWidth <= w + 1 && info.doc.scrollHeight <= h + 1 && info.pageScrollY === 0 && info.section.interactive === 0
    const detail = JSON.stringify({ panel: info?.panel, expectH, section: info?.section, title: info?.title?.rect, running: info ? [info.runningScroll.clientHeight, info.runningScroll.scrollHeight] : null, list: info ? [info.list?.clientHeight, info.list?.scrollHeight] : null, longTrunc: longRow2?.nameTruncated, doc: info?.doc, rows: info?.rows.map((r) => [r.id, r.countdown, r.countPanelGap]) })
    check(`${name} 视口 ${w}×${h}${rowWidth < 256 ? `（触发器宽 ${rowWidth}）` : ''}：弹窗在视口内且宽 ≤ vw-16、高按 min(75vh, vh-32, 锚点空间)；标题栏可见；两列表格不溢出；运行中/即将执行各自滚动；无横向溢出/全页滚动`,
      ok, detail)
    viewportChecks.push({ name, w, h, ok })
    await page.screenshot({ path: join(docsDir, `harness-${name}.png`) })
    await trigger.click()
    await page.waitForTimeout(250)
  }
  await checkViewport('small-360', 360, 480, 256)
  await checkViewport('narrow-320', 320, 400, 256)
  await checkViewport('narrow-160', 160, 400, 100)
  readings.viewports = viewportChecks

  // 修复轮（F1/F2）极小视口：upcoming 区块 maxHeight = min(160px, 35vh, max(50px, 100dvh-186px))；
  // 底部触发器在视口高 ≥190 时：panel 不溢出裁切（scrollHeight<=clientHeight+1）、运行中区 clientHeight>0、upcoming ≥50px（标题+28 内容）。
  const tinyChecks = []
  const checkTinyViewport = async (name, w, h, rowWidth) => {
    await page.setViewportSize({ width: w, height: h })
    await page.evaluate((rw) => window.__harness.setRowWidth(rw), rowWidth)
    await page.waitForTimeout(500)
    await trigger.click()
    await panel.waitFor({ state: 'visible', timeout: 3000 })
    await page.waitForTimeout(400)
    const info = await readUpcoming()
    const expectSection = Math.min(160, h * 0.35, Math.max(50, h - 186))
    const spaceAbove = info ? info.trigger.y - 16 : 0
    const spaceBelow = info ? h - info.trigger.bottom - 16 : 0
    const openBelow = spaceAbove < 240 && spaceBelow > spaceAbove
    const expectPanel = info ? Math.max(0, Math.min(h * 0.75, h - 32, openBelow ? spaceBelow : spaceAbove)) : 0
    const longRowT = info ? info.rows.find((r) => r.id === 'up-vp-0') : undefined
    const ok = info !== null &&
      info.trigger.y >= 0 && info.trigger.bottom <= h + 1 &&
      info.panel.x >= 0 && info.panel.y >= 0 && info.panel.right <= w + 0.5 && info.panel.bottom <= h + 0.5 &&
      info.panel.w <= w - 16 + 0.5 && near(info.panel.h, expectPanel, 2) &&
      info.panel.scrollHeight <= info.panel.clientHeight + 1 && info.panel.scrollWidth <= info.panel.clientWidth + 1 &&
      info.runningHeader.rect.h > 0 && info.runningHeader.rect.y >= info.panel.y && info.runningHeader.rect.bottom <= info.panel.bottom &&
      info.runningHeader.text === '运行中会话' && info.title.text === '即将执行' &&
      info.title.rect.y >= info.panel.y && info.title.rect.bottom <= info.section.bottom + 0.5 &&
      near(info.section.h, expectSection, 2) && info.section.h >= 49.5 &&
      info.section.y >= info.runningScroll.bottom - 1 &&
      info.section.bottom <= info.panel.bottom - 9 && info.section.bottom >= info.panel.bottom - 15 &&
      info.section.overflow === 'hidden' && info.section.x >= info.panel.x + 9.5 && info.section.right <= info.panel.right - 9.5 &&
      info.runningScroll.overflowY === 'auto' && info.runningScroll.clientHeight > 0 && info.runningScroll.scrollHeight > info.runningScroll.clientHeight &&
      info.rows.length === 8 && info.list.overflowY === 'auto' &&
      info.list.clientHeight >= info.section.h - 25 && info.list.clientHeight <= info.section.h - 21 &&
      info.list.clientHeight >= 26 && info.list.scrollHeight > info.list.clientHeight &&
      info.rows.every((r) => r.cells === 2 && r.nameEllipsis && r.countNowrap && r.countAlign === 'right' && r.countPanelGap >= 9 && r.countPanelGap <= 22) &&
      longRowT !== undefined && longRowT.nameTruncated === true &&
      info.doc.scrollWidth <= w + 1 && info.doc.scrollHeight <= h + 1 && info.pageScrollY === 0 && info.section.interactive === 0
    const detail = JSON.stringify({ panel: info?.panel, trigger: info?.trigger, expectPanel, expectSection, running: info ? [info.runningScroll.clientHeight, info.runningScroll.scrollHeight] : null, section: info?.section, list: info ? [info.list?.clientHeight, info.list?.scrollHeight] : null, header: info?.runningHeader?.rect, doc: info?.doc })
    check(`${name} 极小视口 ${w}×${h}：panel 在视口内且 scrollHeight≤clientHeight+1（不裁切）；标题栏可见；运行中区 clientHeight>0；upcoming 区块=min(160,35vh,max(50,100dvh-186)) 且列表内部滚动；无全页滚动/横向溢出`,
      ok, detail)
    tinyChecks.push({ name, w, h, ok, panelH: info?.panel.h, panelOverflow: info ? info.panel.scrollHeight - info.panel.clientHeight : null, runningClientH: info?.runningScroll.clientHeight, sectionH: info?.section.h, expectSection, listClientH: info?.list?.clientHeight })
    await page.screenshot({ path: join(docsDir, `harness-${name}.png`) })
    await trigger.click()
    await page.waitForTimeout(250)
  }
  await checkTinyViewport('tiny-320x240', 320, 240, 256)
  await checkTinyViewport('tiny-320x200', 320, 200, 256)
  await checkTinyViewport('tiny-320x190', 320, 190, 256)
  await checkTinyViewport('tiny-360x200', 360, 200, 256)
  await checkTinyViewport('tiny-360x190', 360, 190, 256)
  await checkTinyViewport('tiny-160x200', 160, 200, 100)
  readings.tiny = tinyChecks
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.evaluate(() => window.__harness.setRowWidth(256))
  await page.waitForTimeout(600)

  // 修复轮（F3）锚点上移（1400×900，400 运行中）：翻向阈值 MIN_ABOVE=240（≥ 新最小内容高约 236）。
  // 触发器 top=180/200（上方空间 165/185 <240）→ 向下展开；top=260（上方空间 245 ≥240）→ 仍向上；均不裁切、不越视口。
  const anchorChecks = []
  for (const rowTop of [180, 200, 260]) {
    await page.evaluate((top) => window.__harness.setTriggerTop(top), rowTop)
    await page.waitForTimeout(300)
    await trigger.click()
    await panel.waitFor({ state: 'visible', timeout: 3000 })
    await page.waitForTimeout(400)
    const info = await readUpcoming()
    const vh = info.viewport.h
    const spaceAbove = info.trigger.y - 16
    const spaceBelow = vh - info.trigger.bottom - 16
    const openBelow = spaceAbove < 240 && spaceBelow > spaceAbove
    const expectPanel = Math.min(vh * 0.75, vh - 32, openBelow ? spaceBelow : spaceAbove)
    const expectedBelow = rowTop <= 201
    const top = info.rows.find((r) => r.id === 'up-vp-0')
    const ok = info !== null &&
      info.trigger.y >= 0 && info.trigger.bottom <= vh &&
      openBelow === expectedBelow &&
      (openBelow ? info.panel.y >= info.trigger.bottom + 7 : info.panel.bottom <= info.trigger.y - 7) &&
      info.panel.x >= 0 && info.panel.y >= 0 && info.panel.right <= info.viewport.w + 0.5 && info.panel.bottom <= vh + 0.5 &&
      near(info.panel.h, expectPanel, 2) && info.panel.scrollHeight <= info.panel.clientHeight + 1 &&
      info.runningHeader.rect.y >= info.panel.y && info.runningHeader.rect.bottom <= info.panel.bottom &&
      info.runningHeader.text === '运行中会话' && info.title.text === '即将执行' &&
      near(info.section.h, 160, 2) && info.section.bottom <= info.panel.bottom - 9 && info.section.bottom >= info.panel.bottom - 15 &&
      info.runningScroll.clientHeight > (expectedBelow ? 100 : 20) && info.runningScroll.overflowY === 'auto' &&
      info.rows.length === 8 && info.list.overflowY === 'auto' && info.list.clientHeight >= 100 && info.list.scrollHeight > info.list.clientHeight &&
      info.rows.every((r) => r.cells === 2 && r.nameEllipsis && r.countAlign === 'right' && r.countNowrap) &&
      top !== undefined && top.nameTruncated === true &&
      info.section.interactive === 0 &&
      info.doc.scrollHeight <= vh + 1 && info.doc.scrollWidth <= info.viewport.w && info.pageScrollY === 0
    check(`anchor-top-${rowTop} 触发器上移（锚点空间 above=${Math.round(spaceAbove)}px / below=${Math.round(spaceBelow)}px）：${expectedBelow ? '向下展开' : '向上展开'}且弹窗不越视口、不裁切（panel.scrollHeight≤clientHeight+1）；运行中区可见、upcoming≈160 列表可滚、标题栏可见、无全页滚动`,
      ok, JSON.stringify({ panel: info?.panel, trigger: info?.trigger, spaceAbove, spaceBelow, openBelow, expectPanel, section: info?.section, running: info?.runningScroll?.clientHeight, list: info?.list?.clientHeight, scroll: [info?.panel?.clientHeight, info?.panel?.scrollHeight] }))
    anchorChecks.push({ rowTop, openBelow, panelH: info?.panel.h, panelY: info?.panel.y, panelBottom: info?.panel.bottom, sectionH: info?.section.h, running: info?.runningScroll?.clientHeight, ok })
    await page.screenshot({ path: join(docsDir, `harness-anchor-top-${rowTop}.png`) })
    await trigger.click()
    await page.waitForTimeout(250)
  }
  readings.anchors = anchorChecks
  await page.evaluate(() => window.__harness.setTriggerTop(null))
  await page.waitForTimeout(500)

  // 紧凑图标触发器（宽侧栏但同行占满）：点击同样打开
  await page.evaluate(({ sessions, workspaces }) => {
    window.__harness.setData(sessions, workspaces)
    window.__harness.setRowWidth(40)
  }, fixture)
  await page.waitForTimeout(500)
  const compactInfo = await trigger.evaluate((el) => ({ w: Math.round(el.getBoundingClientRect().width), title: el.getAttribute('title'), label: el.getAttribute('aria-label'), haspopup: el.getAttribute('aria-haspopup') }))
  await trigger.click()
  await panel.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {})
  const compactOpened = (await panel.count()) === 1
  await trigger.click()
  await page.waitForTimeout(200)
  check('H17 紧凑图标形态（宽侧栏但空间不足）：仍可点击打开弹窗；打开时 title 同样移除',
    compactInfo.w === 12 && compactOpened && compactInfo.haspopup === 'dialog' && compactInfo.title?.includes('点击查看运行中会话队列'),
    JSON.stringify({ compactInfo, compactOpened }))

  check('H18 全流程无页面未捕获异常（A 部分）', errors.length === 0, errors.slice(0, 2).join(' | '))
  await ctx.close()
}

async function runLive(browser) {
  console.log(`\n== B. 真机冒烟（只读 @ ${base}） ==`)
  const authHelper = needEnv('DSH_AUTH_HELPER', 'dsh-auth-cookie.mjs 绝对路径（--live 必需）')
  const { applyDshWebAuth } = await import(pathToFileURL(authHelper).href)
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } })
  const auth = await applyDshWebAuth(ctx, base, process.env.DSH_HOME ? { home: process.env.DSH_HOME } : undefined)
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 300)))
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 200)) })
  await page.goto(auth.url ?? base, { waitUntil: 'domcontentloaded', timeout: 60000 })
  const trigger = page.locator('[data-dsh-queue-overview-trigger]').first()
  await trigger.waitFor({ state: 'visible', timeout: 30000 })
  await page.waitForTimeout(4000)
  const panel = page.locator('[data-dsh-queue-overview="panel"]').first()
  const before = await trigger.evaluate((el) => ({ title: el.getAttribute('title'), expanded: el.getAttribute('aria-expanded'), haspopup: el.getAttribute('aria-haspopup'), text: el.innerText }))
  check('L1 真机加载新客户端：触发器存在、说明文案保留、未打开时 hover title 有引导',
    /^对话: (?:\d+|--)，余额: (?:--|\d+\.\d{2})元/.test(before.text.trim()) && before.expanded === 'false' &&
    before.haspopup === 'dialog' && (/点击查看运行中会话队列/.test(before.title ?? '') || before.title?.includes('已收起为图标')),
    JSON.stringify({ text: before.text, title: before.title }))
  const t0 = Date.now()
  await trigger.click()
  await panel.waitFor({ state: 'visible', timeout: 5000 })
  const openMs = Date.now() - t0
  await page.waitForTimeout(400)
  const info = await page.evaluate(() => {
    const el = document.querySelector('[data-dsh-queue-overview="panel"]')
    const tr = document.querySelector('[data-dsh-queue-overview-trigger]')
    const r = el.getBoundingClientRect()
    const t = tr.getBoundingClientRect()
    const rows = [...el.querySelectorAll('[data-dsh-queue-row]')].map((row) => ({
      id: row.getAttribute('data-dsh-queue-row'),
      count: Number(row.getAttribute('data-dsh-queue-count')),
      text: row.textContent,
      group: row.closest('[data-dsh-queue-group]')?.getAttribute('data-dsh-queue-group') ?? null,
    }))
    return {
      parent: el.parentElement?.tagName, role: el.getAttribute('role'), label: el.getAttribute('aria-label'),
      state: el.querySelector('[data-dsh-queue-state]')?.getAttribute('data-dsh-queue-state') ?? null,
      rows, groups: [...el.querySelectorAll('[data-dsh-queue-group]')].map((g) => g.getAttribute('data-dsh-queue-group')),
      rect: { x: r.x, y: r.y, w: r.width, h: r.height, bottom: r.bottom }, trigger: { x: t.x, y: t.y, w: t.width, h: t.height },
      viewport: { w: window.innerWidth, h: window.innerHeight },
      triggerTitle: tr.getAttribute('title'), triggerExpanded: tr.getAttribute('aria-expanded'), triggerControls: tr.getAttribute('aria-controls'),
      hasButtonsInPanel: el.querySelectorAll('button,a,[role="button"]').length,
      header: el.innerText.split('\n')[0],
      upcoming: (() => {
        const section = el.querySelector('[data-dsh-upcoming="section"]')
        const title = el.querySelector('[data-dsh-upcoming-title]')
        const stateNode = el.querySelector('[data-dsh-upcoming-state]')
        const rows = [...el.querySelectorAll('[data-dsh-upcoming-row]')].map((row) => ({
          id: row.getAttribute('data-dsh-upcoming-row'),
          due: row.getAttribute('data-dsh-upcoming-due'),
          title: row.children[0]?.getAttribute('title') ?? null,
          countdown: row.querySelector('[data-dsh-upcoming-countdown]')?.textContent ?? null,
          cells: row.children.length,
        }))
        const sr = section ? section.getBoundingClientRect() : null
        return {
          present: section !== null,
          title: title?.textContent ?? null,
          state: stateNode?.getAttribute('data-dsh-upcoming-state') ?? null,
          stateText: stateNode?.textContent ?? null,
          rows,
          cells: rows.every((row) => row.cells === 2),
          atBottom: sr !== null ? sr.bottom <= r.bottom - 9 && sr.bottom >= r.bottom - 15 : false,
          insideViewport: sr !== null ? sr.x >= 0 && sr.y >= 0 && sr.right <= window.innerWidth && sr.bottom <= window.innerHeight : false,
          interactive: section ? section.querySelectorAll('button,a,[role="button"]').length : -1,
        }
      })(),
    }
  })
  check('L2 真机点击打开：弹窗 portal 到 body、位于触发器上方且在视口内、aria 语义正确、打开时 title 移除',
    info.parent === 'BODY' && info.role === 'dialog' && info.triggerExpanded === 'true' && info.triggerTitle === null &&
    info.triggerControls === 'dsh-queue-overview' && near(info.rect.w, 288) && info.rect.bottom <= info.trigger.y &&
    info.rect.x >= 0 && info.rect.y >= 0 && info.rect.x + info.rect.w <= info.viewport.w && info.rect.y + info.rect.h <= info.viewport.h &&
    info.header === '运行中会话',
    JSON.stringify({ rect: info.rect, trigger: info.trigger, header: info.header }))
  check('L3 真机数据自洽：每行有 data-dsh-queue-row / data-dsh-queue-count，排队 0 显示「运行中」、>0 以「排队 N」结尾，行在分组内；只读（弹窗内无按钮/链接）',
    info.rows.every((row) => row.group !== null && (row.count > 0 ? row.text.endsWith(`排队 ${row.count}`) : row.text.endsWith('运行中') && !row.text.includes('排队'))) &&
    info.groups.length > 0 && info.hasButtonsInPanel === 0 &&
    (info.state === null || info.state === 'empty'),
    JSON.stringify({ rows: info.rows.slice(0, 5), groups: info.groups.length, state: info.state }))
  check('L4 真机打开耗时 < 1500ms（点击 → 弹窗可见）', openMs < 1500, `${openMs}ms`)
  const liveUp = info.upcoming
  const liveUpRowsOk = liveUp.rows.length > 0
    ? liveUp.rows.every((row) => row.title !== null && /^\d{2}:\d{2}$/.test(row.countdown ?? '') && Number.isFinite(Date.parse(row.due ?? ''))) && liveUp.cells
    : (liveUp.state === 'empty' || liveUp.state === 'loading')
  check('L9 真机「即将执行」区块只读存在：标题/位置在弹窗最下方、状态为空态或合法倒计时行、无按钮/链接、无报错态',
    liveUp.present && liveUp.title === '即将执行' && liveUp.atBottom && liveUp.insideViewport && liveUp.interactive === 0 &&
    liveUpRowsOk && liveUp.state !== 'error',
    JSON.stringify({ present: liveUp.present, title: liveUp.title, state: liveUp.state, rows: liveUp.rows, atBottom: liveUp.atBottom, insideViewport: liveUp.insideViewport }))
  readings.live = { openMs, header: info.header, state: info.state, groups: info.groups.length, queueRows: info.rows.length, upcoming: liveUp }
  await page.screenshot({ path: join(docsDir, 'live-open.png') })
  // 再次点击关闭
  await trigger.click()
  await page.waitForTimeout(350)
  const toggleClosed = (await panel.count()) === 0 && (await trigger.getAttribute('aria-expanded')) === 'false'
  check('L5 真机再次点击触发器关闭、aria-expanded=false', toggleClosed)
  // 打开→点外部：不关闭（v0.3.1 常驻）；只有再次点击触发器才关闭
  await trigger.click()
  await panel.waitFor({ state: 'visible', timeout: 5000 })
  await page.mouse.click(Math.min(900, 1400 - 80), 240)
  await page.waitForTimeout(350)
  const outsideStays = (await panel.count()) === 1
  await trigger.click()
  await page.waitForTimeout(300)
  const closedAfterOutside = (await panel.count()) === 0
  check('L6 真机点击弹窗与触发器之外不关闭（常驻）；再次点击触发器才关闭', outsideStays && closedAfterOutside,
    JSON.stringify({ outsideStays, closedAfterOutside }))
  // 打开→弹窗内点击 / Esc：均不关闭；再次点击触发器关闭
  await trigger.click()
  await panel.waitFor({ state: 'visible', timeout: 5000 })
  const box = await panel.boundingBox()
  await page.mouse.click(box.x + Math.min(24, box.width / 2), box.y + Math.min(14, box.height / 2))
  await page.waitForTimeout(250)
  const stillOpenInside = (await panel.count()) === 1
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  const stillOpenAfterEsc = (await panel.count()) === 1
  await trigger.click()
  await page.waitForTimeout(300)
  const closedAfterToggle = (await panel.count()) === 0
  check('L7 真机弹窗内点击 / Esc 均不关闭；再次点击触发器关闭', stillOpenInside && stillOpenAfterEsc && closedAfterToggle,
    JSON.stringify({ stillOpenInside, stillOpenAfterEsc, closedAfterToggle }))
  const mine = errors.filter((x) => /dsh-dialogue-alert-message|queue-overview|Uncaught|TypeError|ReferenceError/i.test(x))
  check('L8 真机无本插件相关 JS 错误', mine.length === 0, mine.slice(0, 2).join(' | '))
  await ctx.close()
}

const browser = await pw.chromium.launch({ headless: true })
try {
  await runHarness(browser)
  if (liveRequested) await runLive(browser)
  else console.log('\n（未运行真机冒烟：加 --live 并设置 DSH_AUTH_HELPER）')
} finally {
  try { await browser.close() } catch { /* ignore */ }
}

const failed = results.filter((r) => !r.ok)
try {
  writeFileSync(join(docsDir, 'e2e-readings.json'), JSON.stringify({
    finishedAt: new Date().toISOString(),
    base,
    live: liveRequested,
    passed: results.length - failed.length,
    total: results.length,
    checks: results.map((r) => ({ name: r.name, ok: r.ok })),
    ...readings,
  }, null, 2))
} catch { /* 读数写入失败不影响验收结论 */ }
console.log(`\n${failed.length === 0 ? '✅' : '❌'} 「运行中会话队列概览」端到端验收：${results.length - failed.length}/${results.length} 通过`)
process.exit(failed.length === 0 ? 0 : 1)
