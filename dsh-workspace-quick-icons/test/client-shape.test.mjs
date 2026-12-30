/** 静态契约测试：工作区快捷图标客户端插件（不需要浏览器）。 */
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
const CLIENT = read('client.js')
const PKG = JSON.parse(read('package.json'))

test('SHAPE-1 客户端加载格式与导出', () => {
  assert.ok(CLIENT.startsWith('window.__ModuleLoader__.load({'), '缺少 ModuleLoader 加载入口')
  assert.ok(CLIENT.includes("id: '@dsh-external/dsh-workspace-quick-icons'"), '模块 id 必须等于包名')
  assert.ok(CLIENT.includes('exports.inject = inject'), '缺少 exports.inject')
  assert.ok(CLIENT.includes('exports.apply = apply'), '缺少 exports.apply')
  assert.ok(CLIENT.includes("var inject = ['layout']"), 'inject 必须声明 layout')
})

test('SHAPE-2 包清单与导出资源', () => {
  assert.equal(PKG.name, '@dsh-external/dsh-workspace-quick-icons')
  assert.equal(PKG.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(PKG.dsh.client.platform, 'web')
  assert.equal(PKG.dsh.client.immediately, true)
  assert.ok(PKG.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-layout'), 'client.inject 需含 ui-layout')
  for (const e of ['index.js', 'client.js', 'cordis.patch.yml', 'locale/zh.json', 'locale/en.json', 'icon.svg']) {
    assert.ok(existsSync(join(root, e)), '缺文件：' + e)
  }
  const patch = read('cordis.patch.yml')
  assert.ok(patch.includes("id: dsh-workspace-quick-icons") && patch.includes("name: '@dsh-external/dsh-workspace-quick-icons'"))
  assert.ok(read('index.js').includes('export function apply()'))
})

test('SHAPE-3 四个入口与行为目标', () => {
  assert.ok(CLIENT.includes("https://ir.stellarmistway.com/IRAI/t-one/"), 'T-one 目标地址')
  assert.ok(CLIENT.includes("window.open(TONE_URL, '_blank', 'noopener,noreferrer')"), 'T-one 必须新标签打开')
  assert.ok(CLIENT.includes("var MONITOR_PANEL_ID = 'auto-code-monitor'"), '监控面板 id')
  assert.ok(CLIENT.includes("selectPanel(MONITOR_PANEL_ID)"), '点击图标必须打开原主面板')
  assert.ok(CLIENT.includes("xllh-sticky-toggle") && CLIENT.includes("xllh-live-toggle"), '需复用已有便签/实时持仓按钮')
  for (const s of ['便签', '实时持仓', 'T-one', '自动编程监控面板']) assert.ok(CLIENT.includes(s), '缺少入口标签：' + s)
  assert.ok(CLIENT.includes('nav button[aria-label="') && CLIENT.includes('display:none!important'), '需隐藏左侧菜单原行')
})

test('SHAPE-4 预留位、更多菜单与不换行', () => {
  assert.ok(CLIENT.includes('var MAX_SLOTS = 8'), '容量上限 8')
  assert.ok(CLIENT.includes("flex-wrap:nowrap"), '图标组不得换行')
  assert.ok(CLIENT.includes("flex:0 0 auto"), '图标不得收缩')
  assert.ok(CLIENT.includes('dsh-ws-quick-menu') && CLIENT.includes('更多'), '更多菜单')
  assert.ok(CLIENT.includes('function fits()') && CLIENT.includes('while (!fits() && vc > 1)'), '放不下时收进更多')
  assert.ok(CLIENT.includes('ResizeObserver') && CLIENT.includes('MutationObserver'), '重渲染/缩放自愈')
})

test('SHAPE-5 安全边界：不读凭据、不持久化、不改壳层', () => {
  for (const bad of ['document.cookie', 'localStorage', 'sessionStorage', 'eval(', 'fetch(']) {
    assert.equal(CLIENT.includes(bad), false, '不得包含：' + bad)
  }
  assert.ok(CLIENT.includes('return function cleanup()'), '必须提供清理函数')
})

test('SHAPE-6 locale 元数据', () => {
  for (const lang of ['zh', 'en']) {
    const j = JSON.parse(read('locale/' + lang + '.json'))
    assert.ok(typeof j.meta.title === 'string' && j.meta.title.length > 0)
    assert.ok(typeof j.meta.description === 'string' && j.meta.description.length > 0)
  }
  const icon = read('icon.svg')
  assert.ok(icon.startsWith('<svg') && icon.includes('</svg>'))
})
