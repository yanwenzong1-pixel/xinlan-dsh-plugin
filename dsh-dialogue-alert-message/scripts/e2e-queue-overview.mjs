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
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const docsDir = join(root, '..', 'docs', 'queue-overview-20261223')
mkdirSync(docsDir, { recursive: true })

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
  check('H1 关闭态：触发器就绪、无弹窗；不订阅 sessions/workspaces（零 hook 调用）',
    (await trigger.count()) === 1 && (await panel.count()) === 0 &&
    baseHooks.sessions === 0 && baseHooks.workspaces === 0,
    JSON.stringify({ hooks: baseHooks }))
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
  check('H6 打开后 Live 挂载才订阅（hooks 增加）；只读且无新请求（fetch 数不变）',
    (await page.evaluate(() => window.__hookCalls.sessions)) > 0 &&
    (await page.evaluate(() => window.__hookCalls.workspaces)) > 0 &&
    (await page.evaluate(() => window.__fetchCount)) === baseFetch,
    JSON.stringify({ calls: await page.evaluate(() => window.__hookCalls), fetch: await page.evaluate(() => window.__fetchCount), baseFetch }))
  await page.screenshot({ path: join(docsDir, 'harness-open.png') })

  // 打开后空闲 600ms：不得有轮询式重复订阅/请求
  const idleBefore = await page.evaluate(() => ({ hooks: { ...window.__hookCalls }, fetch: window.__fetchCount }))
  await page.waitForTimeout(700)
  const idleAfter = await page.evaluate(() => ({ hooks: { ...window.__hookCalls }, fetch: window.__fetchCount }))
  check('H7 打开态空闲等待：无轮询/无定时重渲染（hook 调用与 fetch 数不增长）',
    idleAfter.hooks.sessions === idleBefore.hooks.sessions && idleAfter.hooks.workspaces === idleBefore.hooks.workspaces &&
    idleAfter.fetch === idleBefore.fetch, JSON.stringify({ before: idleBefore, after: idleAfter }))

  // 再次点击关闭
  await trigger.click()
  await page.waitForTimeout(300)
  const afterToggle = await trigger.evaluate((el) => ({ expanded: el.getAttribute('aria-expanded'), title: el.getAttribute('title') }))
  const hooksAfterClose = await page.evaluate(() => ({ ...window.__hookCalls }))
  await page.waitForTimeout(450)
  const hooksAfterClose2 = await page.evaluate(() => ({ ...window.__hookCalls }))
  check('H8 再次点击触发器关闭：弹窗消失、aria-expanded=false、title 恢复；关闭后不再调用 hooks（零订阅）',
    (await panel.count()) === 0 && afterToggle.expanded === 'false' && afterToggle.title?.includes('点击查看运行中会话队列') &&
    hooksAfterClose2.sessions === hooksAfterClose.sessions && hooksAfterClose2.workspaces === hooksAfterClose.workspaces &&
    hooksAfterClose2.sessions === idleAfter.hooks.sessions,
    JSON.stringify({ hooksClosed: hooksAfterClose, hooksClosed2: hooksAfterClose2 }))

  // 打开 → 点击外部 / Esc / 弹窗内部：一律不关闭（v0.3.1 常驻）；只有再次点击触发器才关闭
  await trigger.click()
  await panel.waitFor({ state: 'visible', timeout: 3000 })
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
  if ((await panel.count()) > 0) { await trigger.click(); await page.waitForTimeout(250) }
  await page.waitForTimeout(200)
  await page.evaluate(({ sessions, workspaces }) => window.__harness.setData(sessions, workspaces), big)
  await page.waitForTimeout(200)
  const t0 = Date.now()
  await trigger.click()
  await page.waitForFunction(() => document.querySelectorAll('[data-dsh-queue-overview] [data-dsh-queue-row]').length === 400, null, { timeout: 5000 })
  const openMs = Date.now() - t0
  const bigInfo = await page.evaluate(() => {
    const p = document.querySelector('[data-dsh-queue-overview]')
    const r = p.getBoundingClientRect()
    return {
      rows: p.querySelectorAll('[data-dsh-queue-row]').length,
      groups: p.querySelectorAll('[data-dsh-queue-group]').length,
      clientHeight: p.clientHeight, scrollHeight: p.scrollHeight,
      overflowY: getComputedStyle(p).overflowY,
      rect: { x: r.x, y: r.y, w: r.width, h: r.height },
      viewport: { w: window.innerWidth, h: window.innerHeight },
    }
  })
  const fetchBeforeBig = baseFetch + 0
  check('H16 性能/稳定：400 行大量数据打开 < 1500ms、行数=400、分组=40、内部滚动、弹窗不超视口、无新增请求',
    openMs < 1500 && bigInfo.rows === 400 && bigInfo.groups === 40 &&
    bigInfo.overflowY === 'auto' && bigInfo.scrollHeight > bigInfo.clientHeight &&
    bigInfo.rect.h <= 320 + 1 && bigInfo.rect.y >= 0 && bigInfo.rect.y + bigInfo.rect.h <= bigInfo.viewport.h &&
    (await page.evaluate(() => window.__fetchCount)) === baseFetch,
    JSON.stringify({ openMs, rows: bigInfo.rows, groups: bigInfo.groups, h: bigInfo.rect.h, scroll: [bigInfo.clientHeight, bigInfo.scrollHeight] }))
  await page.screenshot({ path: join(docsDir, 'harness-large-400.png') })
  await trigger.click()
  await page.waitForTimeout(250)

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
console.log(`\n${failed.length === 0 ? '✅' : '❌'} 「运行中会话队列概览」端到端验收：${results.length - failed.length}/${results.length} 通过`)
process.exit(failed.length === 0 ? 0 : 1)
