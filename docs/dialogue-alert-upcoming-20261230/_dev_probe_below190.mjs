// 一次性只读探针：测量底部触发器下视口 180/178/177/176/175/170/160 的裁切/溢出读数。
// 仅用于 task-4 文档口径核对；不修改任何插件文件/产物。用法：PW_PATH=... DSH_CHECKOUT=... node _dev_probe_below190.mjs
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const repo = process.env.DSH_CHECKOUT
const pw = (await import(pathToFileURL(process.env.PW_PATH).href)).default
const reactUmd = join(repo, 'node_modules', '.pnpm', 'node_modules', 'react', 'umd', 'react.development.js')
const reactDomUmd = join(repo, 'node_modules', '.pnpm', 'node_modules', 'react-dom', 'umd', 'react-dom.development.js')
const bundle = '<repo>/dsh-dialogue-alert-message/lib/client.js'
const browser = await pw.chromium.launch({ headless: true })
const results = []
for (const h of [180, 179, 178, 177, 176, 175, 174, 170, 160]) {
  const ctx = await browser.newContext({ viewport: { width: 320, height: h } })
  const page = await ctx.newPage()
  await page.setContent('<!doctype html><html><body style="margin:0;background:#15171c"><div id="root"></div></body></html>')
  await page.addScriptTag({ path: reactUmd })
  await page.addScriptTag({ path: reactDomUmd })
  await page.evaluate(() => {
    window.__ModuleLoader__ = { load(entry) { window.__pluginEntry = entry } }
    window.__schedule = { entries: [], calls: 0, changed: new Set(), reset: new Set() }
  })
  await page.addScriptTag({ path: bundle })
  await page.evaluate(() => {
    const entry = window.__pluginEntry
    const React = window.React
    const ReactDOM = window.ReactDOM
    const plugin = entry.factory((id) => (id === 'react' ? React : id === 'react-dom' ? ReactDOM : null))
    let captured = null
    const fakeCtx = {
      slots: { inject: (_n, fn) => fn(), register: (o, C) => { captured = { o, C }; return () => {} } },
      connection: undefined,
      get(name) {
        if (name === 'remote.schedule') return { async catalog() { return { ok: true, value: window.__schedule.entries } } }
        if (name === 'remote') return { $on() { return () => {} } }
        return undefined
      },
      on() { return () => {} },
    }
    plugin.apply(fakeCtx)
    window.__hookCalls = { sessions: 0, workspaces: 0 }
    const big = { sessions: { phase: 'ready', ids: [], byId: {}, projectionsBySession: {} }, workspaces: { phase: 'ready', state: 'idle', items: [] } }
    for (let w = 0; w < 40; w += 1) {
      const ids = []
      for (let s = 0; s < 50; s += 1) {
        const id = `b-${w}-${s}`
        ids.push(id)
        big.sessions.byId[id] = { running: s < 10, displayTitle: `会话 ${w}-${s}` }
        big.sessions.projectionsBySession[id] = { values: { inbox: { 'next-turn': [], 'next-step': [] } } }
      }
      big.workspaces.items.push({ workspaceId: `ws-${w}`, title: `工作区 ${w}`, path: `/b/${w}`, sessionIds: ids })
    }
    const tnow = Date.now()
    window.__schedule.entries = Array.from({ length: 8 }, (_, i) => ({ id: `u-${i}`, title: `任务 ${i}`, scheduledAt: new Date(tnow + 30000 + i * 1000).toISOString(), status: 'active', sessionId: 's' }))
    function App() {
      const [data] = React.useState(big)
      const useSessions = (sel) => { window.__hookCalls.sessions += 1; return sel(data.sessions) }
      const useWorkspaces = (sel) => { window.__hookCalls.workspaces += 1; return sel(data.workspaces) }
      return React.createElement('div', { id: 'footer-row', style: { position: 'fixed', left: 12, bottom: 40, width: 256, height: 32, display: 'flex', alignItems: 'center', gap: 5 } },
        React.createElement(captured.C, { wide: true, toggleSidebar: () => {}, useSessions, useWorkspaces }))
    }
    ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(App))
  })
  await page.waitForTimeout(400)
  await page.locator('[data-dsh-queue-overview-trigger]').first().click()
  await page.waitForTimeout(500)
  const info = await page.evaluate(() => {
    const q = (s) => document.querySelector(s)
    const r = (el) => { const b = el.getBoundingClientRect(); return { y: Math.round(b.y * 10) / 10, bottom: Math.round(b.bottom * 10) / 10, h: Math.round(b.height * 10) / 10 } }
    const p = q('[data-dsh-queue-overview="panel"]')
    const section = q('[data-dsh-upcoming="section"]')
    const run = q('[data-dsh-queue-scroll]')
    const trig = q('[data-dsh-queue-overview-trigger]')
    const sb = section.getBoundingClientRect()
    const pb = p.getBoundingClientRect()
    const clipEdge = pb.bottom - 1
    return {
      panel: { ...r(p), clientHeight: p.clientHeight, scrollHeight: p.scrollHeight, contentOverflow: p.scrollHeight - p.clientHeight },
      running: { ...r(run), clientHeight: run.clientHeight, scrollHeight: run.scrollHeight },
      section: { ...r(section), maxHeight: getComputedStyle(section).maxHeight, clientHeight: section.clientHeight, scrollHeight: section.scrollHeight },
      trigger: r(trig),
      visibleClipPx: Math.round(Math.max(0, sb.bottom - clipEdge) * 10) / 10,
      sectionOverlapsPaddingPx: Math.round(Math.max(0, sb.bottom - (pb.bottom - 1 - 10)) * 10) / 10,
      doc: { scrollHeight: document.documentElement.scrollHeight, innerHeight: window.innerHeight, scrollWidth: document.documentElement.scrollWidth },
    }
  })
  results.push({ h, ...info })
  await ctx.close()
}
await browser.close()
console.log(JSON.stringify(results, null, 1))
