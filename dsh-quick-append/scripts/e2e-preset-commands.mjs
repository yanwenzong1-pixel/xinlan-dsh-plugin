#!/usr/bin/env node
/**
 * 「预存命令」按钮 / 上拉菜单 / 编辑弹窗 —— 真机验收（dev 3080，铁律 2/44）。
 *
 * 为什么必须有这一条：叶子单测与产物门禁只能证明"逻辑与产物里有"，证明不了
 *  ① dev 页面实际加载的是这份产物；② 面板真的挂在 body 上没被裁剪；
 *  ③ 点条目真的把正文写进了 composer 且光标落在末尾；④ 刷新后真的还在；
 *  ⑤ 遮罩/滚动/resize/Esc/互斥这些"浏览器里才存在"的时机。
 *
 * 数据纪律（铁律 49）：**不切工作区、不建会话**。
 * v0.6.1 起预存命令存宿主文件：本脚本进场备份 commands.json、退场原样恢复（原本没有文件就删掉测试文件）；
 * v0.6.2 起「待办」段会清空宿主待办仓 —— 同样进场备份整个待办目录、退场原样恢复，跑前/跑后快照核对（P0）。
 * 其余浏览器状态只动本脚本自己的上下文。
 *
 * 用法：node scripts/e2e-preset-commands.mjs [devUrl]
 */
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { statSync, readdirSync, readFileSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
// 期望值直接取叶子的纯函数（与实现同一来源，避免脚本里再抄一份拼接规则）。
import { insertionText, COMMAND_MENU_OVERFLOW_HINT } from '../src/lib/command-store.ts'

const base = (process.argv[2] ?? 'http://127.0.0.1:3080').split('?')[0]
/** 待办本地文件仓（与宿主同口径：<DSH_HOME>/storages/dsh-quick-append-todos）。 */
const DSH_HOME = (process.env.DSH_HOME ?? '').trim() !== '' ? process.env.DSH_HOME : join(homedir(), '.dsh')
const TODO_ROOT = join(DSH_HOME, 'storages', 'dsh-quick-append-todos')
/** 宿主待办 API 前缀（与 src/lib/todo-store.ts 的 TODO_API_PATH 同值；脚本不 import 叶子以便在宿主未重建时也跑）。 */
const TODO_API = '/@dsh-external/dsh-quick-append/api'
/** 面板截图落点：<workspace>/docs（本脚本在 <plugin>/scripts 下）。 */
const docsDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs')
/**
 * 外部依赖路径一律走环境变量（2026-10-04 脱敏后修）：写死本机绝对路径既泄露用户名，
 * 又让脚本在别人的机器上直接跑不动。缺哪个就报哪个，不做静默兜底。
 *   DSH_AUTH_HELPER = dsh-auth-cookie.mjs 的绝对路径（给浏览器上下文装 DSH 会话 cookie）
 *   PW_PATH         = playwright/index.js 的绝对路径
 */
const needEnv = (name, what) => {
  const value = process.env[name]
  if (value === undefined || value.trim() === '') throw new Error(`缺少环境变量 ${name}：${what}`)
  return value
}
const { applyDshWebAuth } = await import(pathToFileURL(needEnv('DSH_AUTH_HELPER', 'dsh-auth-cookie.mjs 绝对路径')).href)
const pwPath = needEnv('PW_PATH', 'playwright/index.js 绝对路径')
const pw = (await import(pathToFileURL(pwPath).href)).default

const COMMAND_KEY = 'dsh-quick-append.commands'
/** v0.6.1 起预存命令存宿主文件（不再是 localStorage）；E2E 直接读写该文件（与宿主同口径）。 */
const COMMAND_ROOT = join(DSH_HOME, 'storages', 'dsh-quick-append-commands')
const COMMAND_FILE = join(COMMAND_ROOT, 'commands.json')
/** 进场备份原文件，退场原样恢复（不碰用户真实命令；原本没有文件就删掉测试文件）。 */
let commandBackup = { hadFile: false, raw: null }
function backupCommandFile() {
  try { commandBackup = { hadFile: true, raw: readFileSync(COMMAND_FILE, 'utf8') } } catch { commandBackup = { hadFile: false, raw: null } }
}
function restoreCommandFile() {
  try {
    if (commandBackup.hadFile) { mkdirSync(COMMAND_ROOT, { recursive: true }); writeFileSync(COMMAND_FILE, commandBackup.raw, 'utf8') }
    else rmSync(COMMAND_FILE, { force: true })
  } catch { /* 恢复失败不掩盖主结果 */ }
}
/**
 * 待办目录备份/恢复（v0.6.2 用户批准）：本脚本的「待办」段会清空宿主待办仓。
 * 进场把整个目录读进内存，退场原样写回（含相对路径与字节）；跑前/跑后各拍一次快照核对。
 */
let todoBackup = { existed: false, files: [] }
function readTodoTree() {
  const out = []
  if (!existsSync(TODO_ROOT)) return out
  const walk = (dir, rel) => {
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name)
      const nextRel = rel === '' ? name : rel + '/' + name
      if (statSync(abs).isDirectory()) walk(abs, nextRel)
      else out.push({ rel: nextRel, bytes: readFileSync(abs) })
    }
  }
  walk(TODO_ROOT, '')
  return out.sort((a, b) => a.rel.localeCompare(b.rel))
}
function backupTodoRoot() {
  try { todoBackup = { existed: existsSync(TODO_ROOT), files: readTodoTree() } } catch { todoBackup = { existed: false, files: [] } }
}
function restoreTodoRoot() {
  try {
    rmSync(TODO_ROOT, { recursive: true, force: true })
    for (const file of todoBackup.files) {
      const abs = join(TODO_ROOT, ...file.rel.split('/'))
      mkdirSync(dirname(abs), { recursive: true })
      writeFileSync(abs, file.bytes)
    }
  } catch { /* 恢复失败由 P0 快照核对判红 */ }
}
/** 数据快照：命令文件原文 + 待办文件树（相对路径 + 字节）。 */
function snapshotData() {
  let commandRaw = null
  try { commandRaw = readFileSync(COMMAND_FILE, 'utf8') } catch { commandRaw = null }
  let todoFiles = []
  try { todoFiles = readTodoTree() } catch { todoFiles = [] }
  return { commandRaw, todoFiles }
}
function sameTodoTree(a, b) {
  if (a.length !== b.length) return false
  return a.every((file, i) => file.rel === b[i].rel && file.bytes.equals(b[i].bytes))
}
const PRESET_KEY = 'dsh-quick-append.presets'
const CMD_BTN = 'button[aria-label="预存命令"]'
const APPEND_BTN = 'button[title="点击追加 / 右键设置"]'
const MENU = '.dsh-qa-menu'
const DIALOG = '.dsh-qa-dialog'
const MASK = '.dsh-qa-mask'
const ERR = '.dsh-qa-err'
const T1 = 'E2E-指令甲'
const C1 = 'E2E-正文甲第一行\nE2E-正文甲第二行'
const T2 = 'E2E-指令乙'
const C2 = 'E2E-正文乙'

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok })
  console.log(`${ok ? '✔' : '✖'} ${name}${detail === '' ? '' : `　— ${detail}`}`)
}
const round = (n) => Math.round(n)

/**
 * 颜色数值比对（容忍浮点残差）：过渡动画结束时浏览器仍可能给出 0.976 / 1.93855 这类中间值，
 * 用字符串全等比会把"同一个配方"误判成失败。判据仍是同一条配方，只是允许 ±1 通道 / ±0.01 alpha。
 */
const colorNear = (actual, r, g, b, a = 1) => {
  const matched = /rgba?\(([^)]+)\)/.exec(String(actual))
  if (matched === null) return false
  const parts = matched[1].split(',').map((value) => Number(value.trim()))
  if (parts.length < 3 || parts.some((value) => Number.isNaN(value))) return false
  const alpha = parts.length === 4 ? parts[3] : 1
  return Math.abs(parts[0] - r) <= 1 && Math.abs(parts[1] - g) <= 1 && Math.abs(parts[2] - b) <= 1 && Math.abs(alpha - a) <= 0.01
}

/**
 * 点击一律用 dispatchEvent：这台 dev 实例上常驻着其它插件的浮层（助手息屏遮罩等），
 * 真实指针点击会被它们拦截（Playwright 的可操作性检查会一直重试直到超时）；
 * 本仓既有的真机脚本（e2e-preset-workspace / e2e-history-news）出于同样原因也是派发点击。
 */
const clickIt = async (locator) => { await locator.first().dispatchEvent('click', { bubbles: true }) }

const readCommands = () => { try { return readFileSync(COMMAND_FILE, 'utf8') } catch { return null } }
/** 当前命令条数（读文件；读不出/损坏 → -1）。 */
const commandCount = () => { try { const store = JSON.parse(readFileSync(COMMAND_FILE, 'utf8')); return Array.isArray(store?.commands) ? store.commands.length : -1 } catch { return -1 } }
/** 等宿主命令文件达到期望状态（保存/删除是异步 PUT；固定 sleep 容易偶发红）。 */
const waitOrderedCommands = async (predicate, timeout = 5000) => {
  const started = Date.now()
  let last = null
  while (Date.now() - started < timeout) {
    try { last = JSON.parse(readFileSync(COMMAND_FILE, 'utf8')) } catch { last = null }
    if (predicate(last)) return last
    await new Promise((resolve) => setTimeout(resolve, 120))
  }
  return last
}

/** 种入/清空预存命令并刷新（只动本上下文）。 */
async function seedAndReload(page, raw) {
  // 直接写宿主文件（v0.6.1 存储位置）：host 侧 get 每次读盘，所以写文件 + reload 即可生效。
  mkdirSync(COMMAND_ROOT, { recursive: true })
  if (raw === null) rmSync(COMMAND_FILE, { force: true })
  else writeFileSync(COMMAND_FILE, raw, 'utf8')
  // 清掉本上下文旧 localStorage：避免宿主文件被删时又把它当迁移源上传（干扰空态/损坏用例）。
  await page.evaluate(({ key }) => { try { localStorage.removeItem(key); localStorage.removeItem('dsh-quick-append.presets') } catch { /* ignore */ } }, { key: COMMAND_KEY })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector(CMD_BTN, { state: 'attached', timeout: 30_000 })
  await page.waitForTimeout(1200)
}

/**
 * composer 输入区里的当前草稿文本（新输入面 contenteditable / 旧输入面 textarea 都认）。
 * 新输入面必须**按顶层块拼接**：Lexical 把正文里的每个换行渲染成一个独立的 <p>，
 * 所以 textContent 会丢掉分隔符、innerText 又会把段间距放大成空行 —— 两者都不是草稿真值。
 * 实测（2026-09-23 探针）：写入 "AAA第一行\nBBB第二行" 后 children = 2 个 <p>，
 * 逐块用 \n 拼接得到 13 字符，与写入值逐字一致。
 */
const draftOf = (page) => page.evaluate(() => {
  const el = document.querySelector('[data-composer-card] [data-composer-input]') ?? document.querySelector('[data-composer-input]')
  if (el === null) return null
  if (typeof el.value === 'string') return el.value
  const blocks = [...el.children]
  if (blocks.length > 0) return blocks.map((b) => b.textContent ?? '').join('\n')
  return String(el.textContent ?? '')
})

/** 光标是否落在输入区内容的末尾（需求 3.3 的硬判据）。 */
const caretAtEnd = (page) => page.evaluate(() => {
  const el = document.querySelector('[data-composer-card] [data-composer-input]') ?? document.querySelector('[data-composer-input]')
  if (el === null) return { ok: false, detail: 'no-input' }
  if (typeof el.value === 'string') {
    return { ok: el.selectionStart === el.value.length && el.value.length > 0, detail: `textarea caret=${String(el.selectionStart)}/${String(el.value.length)}` }
  }
  try {
    const selection = document.getSelection()
    if (selection === null || selection.rangeCount === 0) return { ok: false, detail: 'no-selection' }
    const full = String(el.textContent ?? '')
    const range = document.createRange()
    range.selectNodeContents(el)
    range.setEnd(selection.focusNode, selection.focusOffset)
    const before = range.toString()
    return { ok: before === full && full.length > 0, detail: `caret=${String(before.length)}/${String(full.length)}` }
  } catch (error) {
    return { ok: false, detail: String(error) }
  }
})

/** 待办 API 调用（同源 fetch；只动本插件自己的 /todos 数据）。 */
const todoApi = (page, method, path, body) => page.evaluate(async ({ method, path, body }) => {
  const response = await fetch(path, {
    method,
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  })
  const json = await response.json().catch(() => null)
  return { status: response.status, json }
}, { method, path: TODO_API + path, body })

/** 磁盘上当前待办子文件夹（按 id 白名单过滤；tmp 不计）。 */
const todoDirsOnDisk = () => {
  try {
    return readdirSync(TODO_ROOT, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d{8}-\d{6}-[a-z0-9]{6,16}$/.test(entry.name))
      .map((entry) => entry.name)
  } catch {
    return []
  }
}

/** 磁盘待办正文（读 content.md；不存在给 null）。 */
const todoDiskText = (id) => {
  try {
    return readFileSync(join(TODO_ROOT, id, 'content.md'), 'utf8')
  } catch {
    return null
  }
}

/** 清掉磁盘/接口里的历史待办（只清本插件命名规则内的目录，供 E2E 可重跑）。 */
const cleanupTodos = async (page) => {
  const list = await todoApi(page, 'GET', '/todos')
  const todos = Array.isArray(list.json?.todos) ? list.json.todos : []
  for (const todo of todos) await todoApi(page, 'DELETE', '/todos/' + todo.id)
  for (const name of todoDirsOnDisk()) {
    try { rmSync(join(TODO_ROOT, name), { recursive: true, force: true }) } catch { /* 已删 */ }
  }
  return todos.length
}

/** 面板祖先链上是否有会裁剪/改变 fixed 定位的样式（portal 到 body 的意义所在）。 */
const layerChainClean = (page, selector) => page.evaluate((sel) => {
  const el = document.querySelector(sel)
  if (el === null) return { ok: false, detail: 'no-panel' }
  const bad = []
  let node = el.parentElement
  while (node !== null && node !== document.body) {
    const style = getComputedStyle(node)
    if (!['visible', 'clip'].includes(style.overflow) || !['visible', 'clip'].includes(style.overflowX) || !['visible', 'clip'].includes(style.overflowY)) {
      bad.push(`${node.className || node.tagName}:overflow=${style.overflow}`)
    }
    if (style.transform !== 'none' || style.filter !== 'none' || style.backdropFilter !== 'none' || style.perspective !== 'none' || style.contain !== 'none') {
      bad.push(`${node.className || node.tagName}:containing-block`)
    }
    node = node.parentElement
  }
  return { ok: bad.length === 0, detail: bad.join(' | ') }
}, selector)

/**
 * 菜单几何（2026-10-04 事故后新增）：判定"面板装得下自己的内容"与"最后一条真的够得着"。
 *
 * 为什么不能用 scrollHeight 猜：旧门禁只断言"列表能滚 + 高度受限"，结果 7 条时面板 260 装不下
 * 324 的内容 —— 最后一行被画到**卡片外**并被宿主元素盖住，而 scrollHeight 一切正常（假绿）。
 * 所以判据一律落在**矩形是否在面板矩形内** + **elementFromPoint 是否命中它**。
 *
 * 调用即"滚到底"：能滚的话最后一条必须露出来；不能滚（内容装得下）时滚动量应为 0。
 */
const menuFitOf = (page) => page.evaluate((sel) => {
  const panel = document.querySelector(sel)
  const list = document.querySelector(`${sel} .dsh-qa-menu-list`)
  const head = document.querySelector(`${sel} .dsh-qa-menu-head`)
  const foot = document.querySelector(`${sel} .dsh-qa-menu-foot`)
  if (panel === null || list === null) return null
  const items = [...list.querySelectorAll('.dsh-qa-menu-item')]
  const last = items.length === 0 ? null : items[items.length - 1]
  const scrollable = list.scrollHeight > list.clientHeight
  const panelOverflows = panel.scrollHeight > panel.clientHeight + 1
  list.scrollTop = list.scrollHeight
  const pr = panel.getBoundingClientRect()
  const lr = list.getBoundingClientRect()
  const fr = foot === null ? null : foot.getBoundingClientRect()
  const lr2 = last === null ? null : last.getBoundingClientRect()
  const inside = (r) => r !== null && r.top >= pr.top - 0.5 && r.bottom <= pr.bottom + 0.5
  const hitLast = lr2 === null ? false : (() => {
    const el = document.elementFromPoint(Math.round(lr2.left + lr2.width / 2), Math.round(lr2.top + lr2.height / 2))
    return el !== null && (el === last || last.contains(el))
  })()
  return {
    viewportH: window.innerHeight,
    panelH: Math.round(pr.height),
    panelOverflows,
    listScrollable: scrollable,
    scrollTop: Math.round(list.scrollTop),
    listBottomVsPanelBottom: Math.round(lr.bottom - pr.bottom),
    headInsidePanel: head === null ? null : inside(head.getBoundingClientRect()),
    footInsidePanel: fr === null ? null : inside(fr),
    items: items.length,
    lastItemText: last === null ? null : last.textContent,
    lastItemInsidePanel: inside(lr2),
    lastItemHit: hitLast,
    footText: foot === null ? null : foot.textContent,
  }
}, MENU)

/**
 * 编辑弹窗几何（2026-10-04 第二轮）：判"底部操作行是否永远在弹窗内且可点"。
 *
 * 与 menuFitOf 同一套判据口径（矩形包含 + elementFromPoint 命中），理由见上：
 * 旧 G7 只断言"弹窗高度 ≤ 86vh + 滚动条隐藏"，而故障态下 86vh 恰好成立、
 * 真正被推走的是**底部操作行**（视口高 ≤ 500 时被推到弹窗可视区之外，≤ 460 时点不到）。
 */
const dialogFitOf = (page) => page.evaluate((sel) => {
  const dialog = document.querySelector(sel)
  if (dialog === null) return null
  const dr = dialog.getBoundingClientRect()
  const body = dialog.querySelector('.dsh-qa-body')
  const list = dialog.querySelector('.dsh-qa-cmd-list')
  const foot = dialog.querySelector('.dsh-qa-footer')
  const rows = list === null ? [] : [...list.querySelectorAll('.dsh-qa-cmd-row')]
  const listScrolls = list === null ? null : list.scrollHeight > list.clientHeight + 1
  // 与 menuFitOf 同口径：先滚到底，再判"最后一行是否落在弹窗内且可点"
  // （可滚列表停在顶部时最后一行当然在视口外，那是滚动语义，不是缺陷）。
  if (list !== null) list.scrollTop = list.scrollHeight
  const inside = (el) => {
    if (el === null) return null
    const r = el.getBoundingClientRect()
    return r.top >= dr.top - 0.5 && r.bottom <= dr.bottom + 0.5
  }
  const hitOf = (el) => {
    if (el === null) return null
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) return false
    const at = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2))
    return at !== null && (at === el || el.contains(at))
  }
  return {
    viewportH: window.innerHeight,
    dialogH: Math.round(dr.height),
    dialogInsideViewport: dr.top >= -0.5 && dr.bottom <= window.innerHeight + 0.5,
    dialogSelfScrolls: dialog.scrollHeight > dialog.clientHeight + 1,
    bodyScrolls: body === null ? null : body.scrollHeight > body.clientHeight + 1,
    listScrolls,
    listInsideDialog: inside(list),
    rows: rows.length,
    lastRowInsideDialog: rows.length === 0 ? null : inside(rows[rows.length - 1]),
    footInsideDialog: inside(foot),
    footButtons: foot === null ? [] : [...foot.querySelectorAll('button')].map((b) => ({
      text: (b.textContent ?? '').trim(),
      inside: inside(b),
      hit: hitOf(b),
      h: Math.round(b.getBoundingClientRect().height),
    })),
    // 只统计"视觉上真的溢出"的横向溢出：省略号截断（overflow hidden）是设计，不算缺陷
    realOverflowX: [...dialog.querySelectorAll('*')]
      .filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === 'visible')
      .slice(0, 3)
      .map((el) => `${String(el.className) || el.tagName}:${String(el.clientWidth)}<${String(el.scrollWidth)}`),
  }
}, DIALOG)

/** 打开空态/有数据两种左键菜单。 */
const openMenu = async (page) => { await clickIt(page.locator(CMD_BTN)); await page.waitForTimeout(600) }
const closeMenu = async (page) => { await page.keyboard.press('Escape'); await page.waitForTimeout(200) }

let browser = null
backupCommandFile()
backupTodoRoot()
const beforeData = snapshotData()
try {
  browser = await pw.chromium.launch({ headless: true })
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const auth = await applyDshWebAuth(ctx, base)
  const page = await ctx.newPage()
  const errors = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))

  // ── 起点：清空预存命令，确保走"空态"分支 ──
  await page.goto(auth.url, { waitUntil: 'domcontentloaded', timeout: 30_000 })
  await page.waitForSelector(CMD_BTN, { state: 'attached', timeout: 30_000 })
  await page.waitForTimeout(1200)
  await seedAndReload(page, null)

  check('F1 首屏健康：无 "Failed to load plugins"，两个按钮都在 DOM',
    !(await page.evaluate(() => document.body.innerText.includes('Failed to load plugins'))) &&
    (await page.locator(CMD_BTN).count()) > 0 && (await page.locator(APPEND_BTN).count()) > 0)
  check('F1b portal 宿主节点挂在 body（且只有一个）',
    (await page.locator('body > .dsh-qa-portal').count()) === 1,
    String(await page.locator('.dsh-qa-portal').count()))

  // ── 位置 / 外观（需求 2.1/2.2/2.3）──
  const geo = await page.evaluate((sels) => {
    const cmd = document.querySelector(sels.cmd)
    const append = document.querySelector(sels.append)
    if (cmd === null || append === null) return null
    const a = cmd.getBoundingClientRect()
    const b = append.getBoundingClientRect()
    const sa = getComputedStyle(cmd)
    const sb = getComputedStyle(append)
    return {
      gap: Math.round(b.left - a.right),
      sameBox: a.width === b.width && a.height === b.height,
      size: `${String(a.width)}x${String(a.height)}`,
      style: {
        radius: [sa.borderRadius, sb.borderRadius],
        borderWidth: [sa.borderTopWidth, sb.borderTopWidth],
        borderColor: [sa.borderTopColor, sb.borderTopColor],
        padding: [sa.padding, sb.padding],
        bg: [sa.backgroundColor, sb.backgroundColor],
        color: [sa.color, sb.color],
        transition: [sa.transitionDuration, sb.transitionDuration],
        cursor: [sa.cursor, sb.cursor],
      },
      cmdText: (cmd.textContent ?? '').trim(),
      cmdTitle: cmd.getAttribute('title'),
      cmdAria: cmd.getAttribute('aria-label'),
      svgBox: (() => { const s = cmd.querySelector('svg'); if (s === null) return null; const r = s.getBoundingClientRect(); return `${String(r.width)}x${String(r.height)}` })(),
      strokeWidth: (() => { const s = cmd.querySelector('svg'); return s === null ? null : s.getAttribute('stroke-width') })(),
    }
  }, { cmd: CMD_BTN, append: APPEND_BTN })

  check('F2 仅扳手图标：按钮无可见文字，title/aria-label 均为「预存命令」',
    geo !== null && geo.cmdText === '' && geo.cmdTitle === '预存命令' && geo.cmdAria === '预存命令',
    JSON.stringify({ text: geo?.cmdText, title: geo?.cmdTitle, aria: geo?.cmdAria }))
  const appendSvgBox = await page.evaluate(() => {
    const s = document.querySelector('button[title="点击追加 / 右键设置"] svg')
    if (s === null) return null
    const r = s.getBoundingClientRect()
    return `${String(r.width)}x${String(r.height)}`
  })
  check('F2b 图标为 16x16 描边 2 的 svg（与「点击追加」同尺寸同线宽）',
    geo !== null && geo.svgBox === '16x16' && geo.strokeWidth === '2' && geo.svgBox === appendSvgBox,
    JSON.stringify({ box: geo?.svgBox, appendBox: appendSvgBox, stroke: geo?.strokeWidth }))
  check('F3 与「点击追加」水平间距恰好 5px，且在其左侧',
    geo !== null && geo.gap === 5, `gap=${String(geo?.gap)}`)
  const stylePairs = geo === null ? [] : Object.entries(geo.style).filter(([, v]) => v[0] !== v[1])
  check('F3b 尺寸/圆角/边框/内边距/底色/字色/过渡/光标逐项与「点击追加」一致',
    geo !== null && geo.sameBox && stylePairs.length === 0,
    JSON.stringify({ box: geo?.size, diff: stylePairs }))

  // ── 空态：不展示空菜单，改为引导 toast（需求 3.4）──
  await openMenu(page)
  const emptyToast = await page.evaluate(() => document.body.innerText)
  check('F4 无预存命令时左键不打开菜单（零个菜单面板）', (await page.locator(MENU).count()) === 0)
  check('F4b 无数据时弹出引导 toast（原文一致）',
    emptyToast.includes('暂无预存命令，右键『预存命令』可录入指令'), emptyToast.replace(/\s+/g, ' ').slice(-80))

  // ── 右键：阻止原生菜单 + 打开编辑弹窗（需求 4.1/4.2）──
  await page.locator(CMD_BTN).first().dispatchEvent('contextmenu', { bubbles: true })
  await page.waitForTimeout(300)
  check('F5 右键打开编辑弹窗（面板 + 遮罩都在，且弹窗层级高于遮罩）',
    (await page.locator(DIALOG).count()) === 1 && (await page.locator(MASK).count()) === 1,
    JSON.stringify(await page.evaluate(() => {
      const d = document.querySelector('.dsh-qa-dialog')
      const m = document.querySelector('.dsh-qa-mask')
      const extra = document.querySelector('.dsh-qa-portal')?.parentElement
      return { dialogZ: d === null ? null : getComputedStyle(d).zIndex, maskZ: m === null ? null : getComputedStyle(m).zIndex, hostParent: extra === undefined ? null : extra.tagName }
    })))
  check('F5b 弹窗在视口内（居中定位生效，未被推到屏幕外）',
    await page.evaluate(() => {
      const d = document.querySelector('.dsh-qa-dialog')
      if (d === null) return false
      const r = d.getBoundingClientRect()
      return r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight
    }))

  // ── 校验：必填与超长（需求 4.4）──
  await clickIt(page.locator(`${DIALOG} .dsh-qa-btn-primary`))
  await page.waitForTimeout(200)
  const emptyErr = await page.locator(ERR).first().textContent().catch(() => null)
  check('F6 标题为空点「新增」→ 报错且不写入', emptyErr !== null && emptyErr.includes('标题') && commandCount() === 0, String(emptyErr))

  await page.locator(`${DIALOG} .dsh-qa-input`).fill(T1, { force: true })
  await page.locator(`${DIALOG} .dsh-qa-textarea`).fill('文'.repeat(2001), { force: true })
  await clickIt(page.locator(`${DIALOG} .dsh-qa-btn-primary`))
  await page.waitForTimeout(200)
  const longErr = await page.locator(ERR).first().textContent().catch(() => null)
  check('F6b 正文 2001 字（超上限 1 字）→ 报错且不写入',
    longErr !== null && longErr.includes('2000') && commandCount() === 0, String(longErr))

  // ── 新增（需求 4.2/4.5/6.1）──
  await page.locator(`${DIALOG} .dsh-qa-textarea`).fill(C1, { force: true })
  await clickIt(page.locator(`${DIALOG} .dsh-qa-btn-primary`))
  await page.waitForTimeout(500)
  const saved = await waitOrderedCommands((store) => Array.isArray(store?.commands) && store.commands.length === 1 && store.commands[0]?.title === T1)
  const savedRaw = JSON.stringify(saved)
  check('F7 新增落盘：version=1、恰好 1 条、字段只有 id/title/content，正文逐字（含换行）',
    saved !== null && saved.version === 1 && Array.isArray(saved.commands) && saved.commands.length === 1 &&
    saved.commands[0].title === T1 && saved.commands[0].content === C1 &&
    JSON.stringify(Object.keys(saved.commands[0]).sort()) === JSON.stringify(['content', 'id', 'title']) &&
    typeof saved.commands[0].id === 'string' && saved.commands[0].id !== '',
    String(savedRaw).slice(0, 120))
  check('F7b 保存后出现成功提示', (await page.evaluate(() => document.body.innerText)).includes('预存命令已保存'))

  // ── 关闭弹窗 → 左键菜单立即拿到新数据（需求 4.5）──
  await clickIt(page.locator(`${DIALOG} button`, { hasText: '关闭' }))
  await page.waitForTimeout(250)
  check('F8 关闭弹窗后遮罩与面板都消失（无残留浮层）',
    (await page.locator(DIALOG).count()) === 0 && (await page.locator(MASK).count()) === 0)
  await openMenu(page)
  const menuText = (await page.locator(MENU).first().textContent().catch(() => '')) ?? ''
  check('F8b 保存后左键菜单立即出现该条（标题与会话数据同源）',
    (await page.locator(`${MENU} .dsh-qa-menu-item`).count()) === 1 && menuText.includes(T1), menuText.replace(/\s+/g, ' ').slice(0, 80))

  // ── 上拉定位（需求 3.1/3.6）──
  const placed = await page.evaluate((sels) => {
    const btn = document.querySelector(sels.cmd)
    const panel = document.querySelector(sels.menu)
    if (btn === null || panel === null) return null
    const b = btn.getBoundingClientRect()
    const p = panel.getBoundingClientRect()
    return {
      gapAbove: Math.round(b.top - p.bottom),
      rightAligned: Math.abs(b.right - p.right) <= 1,
      panelAbove: p.bottom <= b.top,
      insideViewport: p.left >= 0 && p.top >= 0 && p.right <= window.innerWidth && p.bottom <= window.innerHeight,
    }
  }, { cmd: CMD_BTN, menu: MENU })
  check('F9 菜单在按钮正上方：下边缘距按钮上边缘 5px、右缘对齐、整体在视口内',
    placed !== null && placed.gapAbove === 5 && placed.rightAligned && placed.panelAbove && placed.insideViewport,
    JSON.stringify(placed))
  const chain = await layerChainClean(page, MENU)
  check('F9b 菜单挂在 body 下：祖先链无 overflow 裁剪、无 transform/filter 改变 fixed 参照系',
    chain.ok, chain.detail)
  check('F9c 菜单项带完整 title（截断后仍可看全）',
    (await page.locator(`${MENU} .dsh-qa-menu-item`).first().getAttribute('title')) === T1)

  // ── 选中 → 正文插入输入区 + 焦点 + 光标到末尾（需求 3.3）──
  const beforeDraft = await draftOf(page)
  await clickIt(page.locator(`${MENU} .dsh-qa-menu-item`))
  await page.waitForTimeout(400)
  const afterDraft = await draftOf(page)
  check('F10 点条目后正文被写入输入区（拼接口径 = 叶子 insertionText，逐字含换行）',
    afterDraft === insertionText(beforeDraft ?? '', C1),
    JSON.stringify({ before: (beforeDraft ?? '').length, after: (afterDraft ?? '').length, expected: insertionText(beforeDraft ?? '', C1).length }))
  check('F10b 菜单随选择关闭（不留悬浮菜单）', (await page.locator(MENU).count()) === 0)
  const focused = await page.evaluate(() => {
    const el = document.activeElement
    if (el === null) return { ok: false, detail: 'no-active' }
    const isInput = el.hasAttribute('data-composer-input') || el.tagName === 'TEXTAREA'
    return { ok: isInput, detail: `${el.tagName}${el.hasAttribute('data-composer-input') ? '[data-composer-input]' : ''}` }
  })
  check('F10c 插入后输入区保持聚焦（用户可直接发送）', focused.ok, focused.detail)
  const caret = await caretAtEnd(page)
  check('F10d 光标落在插入文本末尾', caret.ok, caret.detail)

  // ── 关闭时机：滚动 / resize / 再点按钮（需求 3.5）──
  await openMenu(page)
  await page.evaluate(() => window.dispatchEvent(new Event('resize')))
  await page.waitForTimeout(250)
  check('F11 resize 关闭菜单', (await page.locator(MENU).count()) === 0)
  await openMenu(page)
  await page.evaluate(() => window.dispatchEvent(new Event('scroll', { bubbles: false })))
  await page.waitForTimeout(250)
  check('F11b 菜单外滚动仍关闭菜单（捕获阶段监听）', (await page.locator(MENU).count()) === 0)
  await openMenu(page)
  await clickIt(page.locator(CMD_BTN))
  await page.waitForTimeout(250)
  check('F11c 再次点击按钮关闭菜单', (await page.locator(MENU).count()) === 0)
  await openMenu(page)
  // 面板外空白处（不要点侧栏：侧栏项会导航离开输入区，按钮就没了 —— 2026-12-11 真机踩到）
  await page.mouse.click(760, 160)
  await page.waitForTimeout(250)
  let outsideClosed = (await page.locator(MENU).count()) === 0
  let outsideHow = '真实指针点击'
  if (!outsideClosed) {
    // 真实指针被其它插件的浮层吞掉时，退化为直接派发 mousedown（测的仍是同一条监听）。
    await page.evaluate(() => document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
    await page.waitForTimeout(250)
    outsideClosed = (await page.locator(MENU).count()) === 0
    outsideHow = '派发 mousedown（真实指针被其它插件浮层吞掉）'
  }
  check('F11d 点击面板外部关闭菜单', outsideClosed, outsideHow)

  // ── Esc 关闭并回焦按钮（需求 7.3）──
  await openMenu(page)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(250)
  const refocused = await page.evaluate((sel) => document.activeElement === document.querySelector(sel), CMD_BTN)
  check('F12 Esc 关闭菜单并把焦点还给按钮', (await page.locator(MENU).count()) === 0 && refocused)
  await openMenu(page)
  await page.keyboard.press('ArrowDown')
  await page.waitForTimeout(150)
  const activeIdx = await page.evaluate((sel) => [...document.querySelectorAll(`${sel} .dsh-qa-menu-item`)].findIndex((el) => el.className.includes(' on')), MENU)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  check('F12b ↑↓ 导航 + Enter 选择（键盘全链路）', activeIdx >= 0 && (await page.locator(MENU).count()) === 0, `active=${String(activeIdx)}`)

  // ── 持久化跨刷新（需求 8.4）──
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector(CMD_BTN, { state: 'attached', timeout: 30_000 })
  await page.waitForTimeout(1000)
  await openMenu(page)
  check('F13 刷新后左键菜单仍有该条（本地持久化）',
    (await page.locator(`${MENU} .dsh-qa-menu-item`).count()) === 1)
  await closeMenu(page)

  // ── 修改（需求 4.2）──
  await page.locator(CMD_BTN).first().dispatchEvent('contextmenu', { bubbles: true })
  await page.waitForTimeout(300)
  await clickIt(page.locator(`${DIALOG} .dsh-qa-cmd-row button`, { hasText: '编辑' }))
  await page.waitForTimeout(200)
  const filledTitle = await page.locator(`${DIALOG} .dsh-qa-input`).inputValue()
  const filledBody = await page.locator(`${DIALOG} .dsh-qa-textarea`).inputValue()
  check('F14 点「编辑」把该条回填进表单', filledTitle === T1 && filledBody === C1, JSON.stringify({ filledTitle, len: filledBody.length }))
  await page.locator(`${DIALOG} .dsh-qa-input`).fill(T2, { force: true })
  await clickIt(page.locator(`${DIALOG} .dsh-qa-btn-primary`))
  await page.waitForTimeout(400)
  const edited = await waitOrderedCommands((store) => Array.isArray(store?.commands) && store.commands[0]?.title === T2)
  check('F15 修改落盘：标题变了、正文与 id 未变、条数仍为 1',
    edited !== null && edited.commands.length === 1 && edited.commands[0].title === T2 &&
    edited.commands[0].content === C1 && edited.commands[0].id === saved.commands[0].id,
    JSON.stringify(edited?.commands?.[0]?.title))

  // ── 未保存变更：关闭前先问（需求 4.5）──
  await clickIt(page.locator(`${DIALOG} .dsh-qa-cmd-row button`, { hasText: '编辑' }))
  await page.waitForTimeout(150)
  await page.locator(`${DIALOG} .dsh-qa-input`).fill('E2E-改了但不保存', { force: true })
  await clickIt(page.locator(`${DIALOG} button`, { hasText: '关闭' }))
  await page.waitForTimeout(250)
  const confirmText = (await page.locator(DIALOG).first().textContent().catch(() => '')) ?? ''
  check('F16 未保存就点「关闭」→ 先问（弹窗不关，出现放弃/继续编辑）',
    (await page.locator(DIALOG).count()) === 1 && confirmText.includes('确定放弃') && confirmText.includes('放弃') && confirmText.includes('继续编辑'))
  await clickIt(page.locator(`${DIALOG} button`, { hasText: '继续编辑' }))
  await page.waitForTimeout(200)
  const stillDirty = await page.locator(`${DIALOG} .dsh-qa-input`).inputValue()
  check('F16b 「继续编辑」保留未保存内容（不丢改动）', stillDirty === 'E2E-改了但不保存' && (await page.locator(DIALOG).count()) === 1, stillDirty)
  await clickIt(page.locator(`${DIALOG} button`, { hasText: '关闭' }))
  await page.waitForTimeout(200)
  await clickIt(page.locator(`${DIALOG} button`, { hasText: '放弃' }))
  await page.waitForTimeout(250)
  check('F16c 「放弃」关闭弹窗且不写入（磁盘仍是上一次保存的值）',
    (await page.locator(DIALOG).count()) === 0 &&
    JSON.parse((await readCommands(page)) ?? 'null').commands[0].title === T2)

  // ── 删除二次确认（需求 4.4）──
  await page.locator(CMD_BTN).first().dispatchEvent('contextmenu', { bubbles: true })
  await page.waitForTimeout(300)
  await clickIt(page.locator(`${DIALOG} .dsh-qa-cmd-row button`, { hasText: '删除' }))
  await page.waitForTimeout(250)
  const armedText = (await page.locator(DIALOG).first().textContent().catch(() => '')) ?? ''
  const afterFirst = JSON.parse((await readCommands(page)) ?? 'null')
  check('F17 第一次点「删除」只进入待确认：按钮变「确认删除」、磁盘未变',
    armedText.includes('确认删除') && afterFirst.commands.length === 1, `rows=${String(afterFirst.commands.length)}`)
  await clickIt(page.locator(`${DIALOG} .dsh-qa-cmd-row button`, { hasText: '确认删除' }))
  await page.waitForTimeout(400)
  const afterDelete = await waitOrderedCommands((store) => Array.isArray(store?.commands) && store.commands.length === 0)
  check('F17b 第二次点才真的删除并落盘', Array.isArray(afterDelete.commands) && afterDelete.commands.length === 0, JSON.stringify(afterDelete))
  check('F17c 删除有成功提示', (await page.evaluate(() => document.body.innerText)).includes('预存命令已删除'))
  await page.keyboard.press('Escape')
  await page.waitForTimeout(250)

  // ── 预存命令置顶（v0.6.2 用户指令）：每行「置顶/已置顶 → 编辑 → 删除」；一次性移到最前；首行禁用 ──
  const PIN_ITEMS = [
    { id: 'pin-a', title: 'P-甲', content: 'P-正文甲' },
    { id: 'pin-b', title: 'P-乙', content: 'P-正文乙' },
    { id: 'pin-c', title: 'P-丙', content: 'P-正文丙' },
  ]
  const readPinRows = () => page.evaluate((sel) => [...document.querySelectorAll(sel + ' .dsh-qa-cmd-row')].map((row) => ({
    title: String(row.querySelector('.dsh-qa-cmd-title')?.textContent ?? ''),
    on: row.classList.contains('on'),
    buttons: [...row.querySelectorAll('button')].map((b) => ({ text: String(b.textContent ?? ''), disabled: b.disabled })),
  })), DIALOG)
  const clickRowButton = (title, label) => page.evaluate(({ sel, title, label }) => {
    const row = [...document.querySelectorAll(sel + ' .dsh-qa-cmd-row')].find((r) => String(r.querySelector('.dsh-qa-cmd-title')?.textContent ?? '') === title)
    const btn = row === undefined ? null : [...row.querySelectorAll('button')].find((b) => String(b.textContent ?? '') === label)
    if (btn !== null) btn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    return btn !== null
  }, { sel: DIALOG, title, label })
  const clickPinRow = (title) => clickRowButton(title, '置顶')
  const openDialogViaContext = async () => {
    if ((await page.locator(DIALOG).count()) === 0) {
      await page.locator(CMD_BTN).first().dispatchEvent('contextmenu', { bubbles: true })
      await page.waitForTimeout(300)
    }
  }
  const waitToastGone = async (text) => {
    const started = Date.now()
    while (Date.now() - started < 5000) {
      if (!(await page.evaluate(() => document.body.innerText)).includes(text)) return true
      await page.waitForTimeout(150)
    }
    return false
  }

  // P1 初始呈现
  await seedAndReload(page, JSON.stringify({ version: 1, commands: PIN_ITEMS }))
  await openDialogViaContext()
  const p1Rows = await readPinRows()
  check('P1 置顶初始呈现：3 行顺序保持；首行「已置顶」禁用、其余「置顶」；行内按钮顺序正确；弹窗保持打开',
    JSON.stringify(p1Rows.map((r) => r.title)) === JSON.stringify(['P-甲', 'P-乙', 'P-丙']) &&
    JSON.stringify(p1Rows.map((r) => r.buttons.map((b) => b.text))) === JSON.stringify([
      ['已置顶', '编辑', '删除'], ['置顶', '编辑', '删除'], ['置顶', '编辑', '删除'],
    ]) &&
    p1Rows[0].buttons[0].disabled === true && p1Rows[1].buttons[0].disabled === false && p1Rows[2].buttons[0].disabled === false &&
    (await page.locator(DIALOG).count()) === 1,
    JSON.stringify(p1Rows.map((r) => ({ t: r.title, b: r.buttons.map((x) => x.text + (x.disabled ? '(禁用)' : '')) }))))

  // P2 置顶生效
  const p2Clicked = await clickPinRow('P-丙')
  const p2Store = await waitOrderedCommands((store) => Array.isArray(store?.commands) && store.commands.map((c) => c.id).join(',') === 'pin-c,pin-a,pin-b')
  await page.waitForTimeout(300)
  const p2Rows = await readPinRows()
  const p2Toast = (await page.evaluate(() => document.body.innerText)).includes('预存命令已置顶')
  check('P2 点第 3 行「置顶」：行序变 [丙,甲,乙]、宿主顺序同步、toast「预存命令已置顶」、弹窗不关闭、首行变「已置顶」禁用',
    p2Clicked && JSON.stringify(p2Rows.map((r) => r.title)) === JSON.stringify(['P-丙', 'P-甲', 'P-乙']) &&
    p2Rows[0].buttons[0].text === '已置顶' && p2Rows[0].buttons[0].disabled === true &&
    JSON.stringify(p2Store.commands.map((c) => c.id)) === JSON.stringify(['pin-c', 'pin-a', 'pin-b']) &&
    p2Toast && (await page.locator(DIALOG).count()) === 1,
    JSON.stringify({ rows: p2Rows.map((r) => r.title), toast: p2Toast }))

  // P3 首行禁用：点击无效
  await waitToastGone('预存命令已置顶')
  const beforeP3 = readCommands()
  const p3 = await page.evaluate((sel) => {
    const row = [...document.querySelectorAll(sel + ' .dsh-qa-cmd-row')][0]
    const btn = row.querySelectorAll('button')[0]
    const before = { text: String(btn.textContent ?? ''), disabled: btn.disabled }
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    return before
  }, DIALOG)
  await page.waitForTimeout(300)
  const afterP3 = readCommands()
  const p3Rows = await readPinRows()
  check('P3 首行「已置顶」不可点：按钮 disabled、派发点击后行序/宿主文件不变、无新成功提示',
    p3.text === '已置顶' && p3.disabled === true && beforeP3 === afterP3 &&
    JSON.stringify(p3Rows.map((r) => r.title)) === JSON.stringify(['P-丙', 'P-甲', 'P-乙']) &&
    !(await page.evaluate(() => document.body.innerText)).includes('预存命令已置顶'),
    JSON.stringify({ button: p3, sameFile: beforeP3 === afterP3 }))

  // P4 编辑保护：编辑甲改标题（不保存）→ 置顶乙 → 草稿与编辑标记不丢、不串写
  await clickRowButton('P-甲', '编辑')
  await page.waitForTimeout(200)
  await page.locator(`${DIALOG} .dsh-qa-input`).fill('P-甲-未保存', { force: true })
  await clickPinRow('P-乙')
  const p4Store = await waitOrderedCommands((store) => Array.isArray(store?.commands) && store.commands.map((c) => c.id).join(',') === 'pin-b,pin-c,pin-a')
  await page.waitForTimeout(300)
  const p4Rows = await readPinRows()
  const p4Dirty = await page.locator(`${DIALOG} .dsh-qa-input`).inputValue()
  const p4Text = (await page.locator(DIALOG).first().textContent().catch(() => '')) ?? ''
  await clickIt(page.locator(`${DIALOG} button`, { hasText: '关闭' }))
  await page.waitForTimeout(250)
  const p4Confirm = (await page.locator(DIALOG).first().textContent().catch(() => '')) ?? ''
  await clickIt(page.locator(`${DIALOG} button`, { hasText: '继续编辑' }))
  await page.waitForTimeout(200)
  const p4StillDirty = await page.locator(`${DIALOG} .dsh-qa-input`).inputValue()
  await clickIt(page.locator(`${DIALOG} button`, { hasText: '关闭' }))
  await page.waitForTimeout(200)
  await clickIt(page.locator(`${DIALOG} button`, { hasText: '放弃' }))
  await page.waitForTimeout(300)
  const p4StoreAfter = await waitOrderedCommands((store) => Array.isArray(store?.commands) && store.commands.map((c) => c.id).join(',') === 'pin-b,pin-c,pin-a')
  check('P4 编辑保护：编辑中被置顶别的条目后，编辑行仍跟甲、草稿保留、关闭先问；放弃后磁盘顺序 [乙,丙,甲] 且甲标题未被改',
    JSON.stringify(p4Rows.map((r) => [r.title, r.on])) === JSON.stringify([['P-乙', false], ['P-丙', false], ['P-甲', true]]) &&
    p4Dirty === 'P-甲-未保存' && p4Text.includes('正在编辑') &&
    p4Confirm.includes('确定放弃') && p4StillDirty === 'P-甲-未保存' &&
    (await page.locator(DIALOG).count()) === 0 &&
    p4StoreAfter !== null && p4StoreAfter.commands[2].title === 'P-甲' && p4StoreAfter.commands[2].id === 'pin-a',
    JSON.stringify({ rows: p4Rows.map((r) => [r.title, r.on]), dirty: p4Dirty, confirm: p4Confirm.includes('确定放弃'), title: p4StoreAfter?.commands?.[2]?.title }))

  // P5 刷新持久化 + 菜单顺序 + 首项插入正文
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector(CMD_BTN, { state: 'attached', timeout: 30_000 })
  await page.waitForTimeout(1000)
  await openMenu(page)
  const p5Menu = await page.evaluate((sel) => [...document.querySelectorAll(sel + ' .dsh-qa-menu-item')].map((el) => el.getAttribute('title') ?? ''), MENU)
  await clickIt(page.locator(`${MENU} .dsh-qa-menu-item`).first())
  await page.waitForTimeout(400)
  const p5Draft = await draftOf(page)
  await openDialogViaContext()
  const p5Rows = await readPinRows()
  check('P5 刷新后顺序保持 [乙,丙,甲]；左键菜单顺序一致；点首项插入的是乙的正文',
    JSON.stringify(p5Menu) === JSON.stringify(['P-乙', 'P-丙', 'P-甲']) &&
    JSON.stringify(p5Rows.map((r) => r.title)) === JSON.stringify(['P-乙', 'P-丙', 'P-甲']) &&
    (p5Draft ?? '').includes('P-正文乙'),
    JSON.stringify({ menu: p5Menu, rows: p5Rows.map((r) => r.title), draft: String(p5Draft ?? '').slice(0, 30) }))
  await page.keyboard.press('Escape')
  await page.waitForTimeout(250)

  // P6 快速连点：同一 tick 依次对丙、乙派发置顶（初始 [甲,乙,丙]）→ 最终以最后点击的乙为第一 [乙,丙,甲]
  await seedAndReload(page, JSON.stringify({ version: 1, commands: PIN_ITEMS }))
  await openDialogViaContext()
  const p6Before = await readPinRows()
  await page.evaluate(({ sel, titles }) => {
    for (const title of titles) {
      const row = [...document.querySelectorAll(sel + ' .dsh-qa-cmd-row')].find((r) => String(r.querySelector('.dsh-qa-cmd-title')?.textContent ?? '') === title)
      const btn = row === undefined ? null : [...row.querySelectorAll('button')].find((b) => String(b.textContent ?? '') === '置顶')
      if (btn !== null) btn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    }
  }, { sel: DIALOG, titles: ['P-丙', 'P-乙'] })
  const p6Store = await waitOrderedCommands((store) => Array.isArray(store?.commands) && store.commands.map((c) => c.id).join(',') === 'pin-b,pin-c,pin-a')
  await page.waitForTimeout(600)
  const p6Rows = await readPinRows()
  const p6Text = await page.evaluate(() => document.body.innerText)
  check('P6 快速连点：同一 tick 先点丙再点乙 → 最终行序与宿主顺序均以最后点击为准 [乙,丙,甲]，无错误提示',
    JSON.stringify(p6Before.map((r) => r.title)) === JSON.stringify(['P-甲', 'P-乙', 'P-丙']) &&
    JSON.stringify(p6Rows.map((r) => r.title)) === JSON.stringify(['P-乙', 'P-丙', 'P-甲']) &&
    JSON.stringify(p6Store.commands.map((c) => c.id)) === JSON.stringify(['pin-b', 'pin-c', 'pin-a']) &&
    !p6Text.includes('预存命令保存失败'),
    JSON.stringify({ before: p6Before.map((r) => r.title), rows: p6Rows.map((r) => r.title), disk: p6Store.commands.map((c) => c.id) }))

  // P7 保存失败：乐观更新 + 失败提示（无成功提示）+ 宿主不变；解除拦截刷新后恢复旧顺序
  await waitToastGone('预存命令已置顶')
  await page.route('**/api/commands', async (route) => {
    if (route.request().method() === 'PUT') {
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'E2E 注入失败' }) })
    } else {
      await route.continue()
    }
  })
  const p7Before = readCommands()
  const p7Clicked = await clickPinRow('P-甲')
  await page.waitForTimeout(600)
  const p7Rows = await readPinRows()
  const p7Text = await page.evaluate(() => document.body.innerText)
  const p7Disk = readCommands()
  await page.unroute('**/api/commands')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector(CMD_BTN, { state: 'attached', timeout: 30_000 })
  await page.waitForTimeout(1000)
  await openDialogViaContext()
  const p7Restored = await readPinRows()
  check('P7 保存失败：本页先变 [甲,乙,丙]、出现「预存命令保存失败」、无成功提示、宿主文件未变；刷新后恢复宿主旧顺序 [乙,丙,甲]',
    p7Clicked && JSON.stringify(p7Rows.map((r) => r.title)) === JSON.stringify(['P-甲', 'P-乙', 'P-丙']) &&
    p7Text.includes('预存命令保存失败') && !p7Text.includes('预存命令已置顶') &&
    p7Disk === p7Before &&
    JSON.stringify(p7Restored.map((r) => r.title)) === JSON.stringify(['P-乙', 'P-丙', 'P-甲']),
    JSON.stringify({ rows: p7Rows.map((r) => r.title), restored: p7Restored.map((r) => r.title), sameFile: p7Disk === p7Before, error: p7Text.includes('预存命令保存失败') }))

  // P8 视觉/布局：与编辑按钮同配方；首行禁用半透明；按钮都在弹窗内、无横向溢出、标题省略不折行
  const p8 = await page.evaluate((sel) => {
    const dialog = document.querySelector(sel)
    const dr = dialog.getBoundingClientRect()
    const rows = [...dialog.querySelectorAll('.dsh-qa-cmd-row')]
    const pick = (row, index) => {
      const b = row.querySelectorAll('button')[index]
      const cs = getComputedStyle(b)
      const r = b.getBoundingClientRect()
      return {
        text: String(b.textContent ?? ''), disabled: b.disabled,
        radius: cs.borderRadius, fontSize: cs.fontSize,
        padding: cs.paddingTop + ' ' + cs.paddingRight,
        borderColor: cs.borderColor, background: cs.backgroundColor,
        opacity: Number(cs.opacity),
        inside: r.left >= dr.left - 0.5 && r.right <= dr.right + 0.5,
      }
    }
    const title = rows[0].querySelector('.dsh-qa-cmd-title')
    const tcs = getComputedStyle(title)
    return {
      firstPin: pick(rows[0], 0), secondPin: pick(rows[1], 0), secondEdit: pick(rows[1], 1),
      allInside: rows.every((row) => [...row.querySelectorAll('button')].every((b) => {
        const r = b.getBoundingClientRect()
        return r.left >= dr.left - 0.5 && r.right <= dr.right + 0.5
      })),
      scroll: [dialog.scrollWidth, dialog.clientWidth],
      titleOverflow: tcs.textOverflow, titleWhite: tcs.whiteSpace,
    }
  }, DIALOG)
  check('P8 视觉/布局：置顶与编辑同配方（胶囊 999px / 11px / 相同内边距与颜色；既有的弹窗按钮 7px 14px 覆盖同样生效）；首行禁用半透明；按钮均在弹窗内、无横向溢出、标题省略不折行',
    p8.secondPin.radius === '999px' && p8.secondEdit.radius === '999px' &&
    p8.secondPin.fontSize === '11px' && p8.secondEdit.fontSize === '11px' &&
    p8.secondPin.padding === p8.secondEdit.padding &&
    p8.secondPin.borderColor === p8.secondEdit.borderColor && p8.secondPin.background === p8.secondEdit.background &&
    p8.firstPin.disabled === true && p8.firstPin.opacity < 1 &&
    p8.allInside && p8.scroll[0] <= p8.scroll[1] + 1 &&
    p8.titleOverflow === 'ellipsis' && p8.titleWhite === 'nowrap',
    JSON.stringify(p8))
  const pinShot = await page.locator(DIALOG).boundingBox()
  if (pinShot !== null) {
    await page.screenshot({
      path: resolve(docsDir, '180-quick-append-预存命令置顶-20261224.png'),
      clip: { x: Math.max(0, pinShot.x - 8), y: Math.max(0, pinShot.y - 8), width: pinShot.width + 16, height: pinShot.height + 16 },
    })
  }
  await page.keyboard.press('Escape')
  await page.waitForTimeout(250)

  // ── 互斥：与「点击追加」的右键弹窗不同时存在（需求 3.5/4.5）──
  await seedAndReload(page, JSON.stringify({ version: 1, commands: [{ id: 'e2e-1', title: T1, content: C1 }] }))
  await openMenu(page)
  await page.locator(APPEND_BTN).first().dispatchEvent('contextmenu', { bubbles: true })
  await page.waitForTimeout(300)
  const bothOpen = await page.evaluate(() => ({
    menu: document.querySelectorAll('.dsh-qa-menu').length,
    preset: document.querySelectorAll('.dsh-qa-popover:not(.dsh-qa-menu):not(.dsh-qa-dialog)').length,
  }))
  check('F18 打开「点击追加」右键弹窗时预存命令菜单被关掉（同一时刻只有一个浮层）',
    bothOpen.menu === 0 && bothOpen.preset === 1, JSON.stringify(bothOpen))
  const presetText = (await page.locator('.dsh-qa-popover').first().textContent().catch(() => '')) ?? ''
  check('F18b 既有「快捷追加文案」弹窗功能未受影响（回归）', presetText.includes('快捷追加文案') && presetText.includes('填入默认文案'))
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  await page.locator(CMD_BTN).first().dispatchEvent('contextmenu', { bubbles: true })
  await page.waitForTimeout(300)
  check('F18c 反向：打开预存命令弹窗时「快捷追加文案」弹窗被关掉',
    (await page.locator('.dsh-qa-popover:not(.dsh-qa-dialog)').count()) === 0 && (await page.locator(DIALOG).count()) === 1)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(250)

  // ── 损坏数据降级（需求 6.1）──
  await seedAndReload(page, '{ 这不是 JSON')
  const damagedToast = await page.evaluate(() => document.body.innerText)
  check('F19 存储损坏时降级为空列表并给出提示（不抛、不白屏）',
    damagedToast.includes('预存命令数据') && damagedToast.includes('读取失败') && !damagedToast.includes('Failed to load plugins'),
    damagedToast.replace(/\s+/g, ' ').slice(-90))
  await openMenu(page)
  check('F19c 损坏降级后左键走空态引导（不出现空菜单、不报错）',
    (await page.locator(MENU).count()) === 0 && (await page.evaluate(() => document.body.innerText)).includes('暂无预存命令'))

  // ── 部分损坏：可读的留下、坏的丢弃并计数 ──
  await seedAndReload(page, JSON.stringify({ version: 1, commands: [{ id: 'ok', title: T1, content: C1 }, { id: 'bad', title: '', content: 'x' }, 'garbage'] }))
  const partialToast = await page.evaluate(() => document.body.innerText)
  await openMenu(page)
  check('F19b 部分损坏：能读的留下（1 条）、坏的丢弃并报出条数',
    (await page.locator(`${MENU} .dsh-qa-menu-item`).count()) === 1 && partialToast.includes('已忽略 2 条'),
    partialToast.replace(/\s+/g, ' ').slice(-90))
  await closeMenu(page)

  // ── 边界：长列表内部滚动 / 超长标题截断 / 快速连点 / 短视口限位（需求 3.2/3.6/7.2）──
  const many = Array.from({ length: 20 }, (_, i) => ({ id: `m${String(i)}`, title: `E2E-批量指令-${String(i)}`, content: `正文-${String(i)}` }))
  await seedAndReload(page, JSON.stringify({ version: 1, commands: many }))
  await openMenu(page)
  const fit20 = await menuFitOf(page)
  check('F21 20 条时列表内部滚动、面板装得下 head/list/foot、且给出可见的滚动提示（滚动条按规范隐藏）',
    fit20 !== null && fit20.items === 20 && fit20.listScrollable && !fit20.panelOverflows &&
    fit20.headInsidePanel === true && fit20.footInsidePanel === true &&
    fit20.lastItemInsidePanel === true && fit20.lastItemHit === true &&
    String(fit20.footText).includes(COMMAND_MENU_OVERFLOW_HINT),
    JSON.stringify(fit20))
  await closeMenu(page)

  const longTitle = 'E2E-超长标题'.repeat(20)
  await seedAndReload(page, JSON.stringify({ version: 1, commands: [{ id: 'long', title: longTitle, content: 'C' }] }))
  await openMenu(page)
  const ellipsisInfo = await page.evaluate((sel) => {
    const item = document.querySelector(`${sel} .dsh-qa-menu-item`)
    if (item === null) return null
    const style = getComputedStyle(item)
    return {
      clipped: item.scrollWidth > item.clientWidth,
      overflow: style.textOverflow,
      white: style.whiteSpace,
      titleLen: item.getAttribute('title') === null ? 0 : String(item.getAttribute('title')).length,
    }
  }, MENU)
  check('F22 超长标题省略号截断，且完整标题仍可从 title 属性取回',
    ellipsisInfo !== null && ellipsisInfo.clipped && ellipsisInfo.overflow === 'ellipsis' &&
    ellipsisInfo.white === 'nowrap' && ellipsisInfo.titleLen === longTitle.length,
    JSON.stringify(ellipsisInfo))
  await closeMenu(page)

  await clickIt(page.locator(CMD_BTN))
  await clickIt(page.locator(CMD_BTN))
  await clickIt(page.locator(CMD_BTN))
  await page.waitForTimeout(300)
  const rapidCount = await page.locator(MENU).count()
  check('F23 快速连点不叠加浮层（最多一个菜单）', rapidCount <= 1, String(rapidCount))

  await page.setViewportSize({ width: 900, height: 300 })
  await page.waitForTimeout(400)
  await openMenu(page)
  const smallVp = await page.evaluate((sel) => {
    const panel = document.querySelector(sel)
    if (panel === null) return null
    const r = panel.getBoundingClientRect()
    return { top: Math.round(r.top), left: Math.round(r.left), bottom: Math.round(r.bottom), right: Math.round(r.right), vw: window.innerWidth, vh: window.innerHeight }
  }, MENU)
  check('F24 短视口（900x300）下限位生效：面板坐标非负且不越出视口',
    smallVp !== null && smallVp.top >= 0 && smallVp.left >= 0 && smallVp.right <= smallVp.vw && smallVp.bottom <= smallVp.vh,
    JSON.stringify(smallVp))
  await closeMenu(page)
  await page.setViewportSize({ width: 1600, height: 1000 })
  await page.waitForTimeout(400)

  // ── 装得下 / 够得着（2026-10-04 真机事故：7 条只显示 6 条，第 7 条被画到卡片外而看不到）──
  const seven = Array.from({ length: 7 }, (_, i) => ({ id: `s${String(i)}`, title: `E2E-七条-${String(i + 1)}`, content: `正文-${String(i + 1)}` }))
  await seedAndReload(page, JSON.stringify({ version: 1, commands: seven }))
  await openMenu(page)
  const fit7 = await menuFitOf(page)
  check('F25 7 条（用户现场）时面板装下全部内容：不溢出、foot 可见、第 7 条在卡片内且可点、无需滚动',
    fit7 !== null && fit7.items === 7 && fit7.panelOverflows === false && fit7.listScrollable === false &&
    fit7.headInsidePanel === true && fit7.footInsidePanel === true &&
    fit7.lastItemText === 'E2E-七条-7' && fit7.lastItemInsidePanel === true && fit7.lastItemHit === true,
    JSON.stringify(fit7))
  check('F25b 7 条时不给滚动提示（反例：装得下就不该提示还能滚）',
    fit7 !== null && !String(fit7.footText).includes(COMMAND_MENU_OVERFLOW_HINT), String(fit7 === null ? 'null' : fit7.footText))
  await closeMenu(page)

  await seedAndReload(page, JSON.stringify({ version: 1, commands: many }))
  await openMenu(page)
  const fit20b = await menuFitOf(page)
  check('F26 20 条时给出滚动提示，且滚到底后第 20 条仍在卡片内可点',
    fit20b !== null && fit20b.listScrollable && fit20b.scrollTop > 0 &&
    String(fit20b.footText).includes(COMMAND_MENU_OVERFLOW_HINT) &&
    fit20b.lastItemInsidePanel === true && fit20b.lastItemHit === true,
    JSON.stringify(fit20b))

  // ── F26b（2026-11-07 用户现场 bug）：滚轮滚**菜单列表** ≠ 页面滚动，菜单不得消失 ──
  // 根因：window scroll 用捕获阶段监听关闭菜单，捕获阶段连 .dsh-qa-menu-list 的内部滚动也收得到
  //   ⇒ 8 条以上时一滚滚轮菜单就被关掉，下面几条永远看不到。判据 = 滚完菜单还在 + 真的滚动了 + 最后一条可点。
  await closeMenu(page)
  await openMenu(page)
  const wheelBox = await page.evaluate((sel) => {
    const list = document.querySelector(`${sel} .dsh-qa-menu-list`)
    if (list === null) return null
    const r = list.getBoundingClientRect()
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
  }, MENU)
  if (wheelBox !== null) {
    await page.mouse.move(wheelBox.x, wheelBox.y)
    await page.mouse.wheel(0, 240)
    await page.waitForTimeout(200)
    await page.mouse.wheel(0, 4000)
    await page.waitForTimeout(350)
  }
  const wheelState = await page.evaluate((sel) => {
    const menu = document.querySelector(sel)
    const list = document.querySelector(`${sel} .dsh-qa-menu-list`)
    if (menu === null || list === null) return { menuOpen: menu !== null, listPresent: list !== null }
    const items = [...list.querySelectorAll('.dsh-qa-menu-item')]
    const last = items.length === 0 ? null : items[items.length - 1]
    const lr = last === null ? null : last.getBoundingClientRect()
    const hitLast = lr === null ? false : (() => {
      const el = document.elementFromPoint(Math.round(lr.left + lr.width / 2), Math.round(lr.top + lr.height / 2))
      return el !== null && (el === last || last.contains(el))
    })()
    return {
      menuOpen: menu !== null,
      scrollable: list.scrollHeight > list.clientHeight + 1,
      scrollTop: Math.round(list.scrollTop),
      lastItemText: last === null ? null : last.textContent,
      lastItemHit: hitLast,
    }
  }, MENU)
  check('F26b 滚轮在菜单列表内滚动时不关闭菜单，且能滚到最后一条（20 条）',
    wheelBox !== null && wheelState.menuOpen === true && wheelState.scrollable === true &&
    wheelState.scrollTop > 0 && wheelState.lastItemHit === true,
    JSON.stringify(wheelState))
  await closeMenu(page)

  await page.setViewportSize({ width: 900, height: 300 })
  await page.waitForTimeout(400)
  await openMenu(page)
  const fitShort = await menuFitOf(page)
  check('F27 短视口（900x300）+ 20 条：面板按边距夹紧到视口内，foot 不被挤出、最后一条仍够得着',
    fitShort !== null && fitShort.panelH <= fitShort.viewportH - 10 && fitShort.panelOverflows === false &&
    fitShort.footInsidePanel === true && fitShort.lastItemInsidePanel === true && fitShort.lastItemHit === true,
    JSON.stringify(fitShort))
  await closeMenu(page)
  await page.setViewportSize({ width: 1600, height: 1000 })
  await page.waitForTimeout(400)

  // ── 编辑弹窗：同一缺陷类（2026-10-04 第二轮）—— 底部操作行必须永远在弹窗内且可点 ──
  // 实测阈值：列表滚动临界 N₁=4 条；视口高 ≤530 弹窗整体滚动、≤500 底部行出界、≤460 按钮点不到。
  const openDialog = async () => {
    await page.locator(CMD_BTN).first().dispatchEvent('contextmenu', { bubbles: true })
    await page.waitForTimeout(300)
  }
  const closeDialog = async () => {
    await page.keyboard.press('Escape')
    await page.waitForTimeout(200)
  }

  await seedAndReload(page, JSON.stringify({ version: 1, commands: many }))
  await page.setViewportSize({ width: 1000, height: 1000 })
  await page.waitForTimeout(300)
  await openDialog()
  const dlgRoomy = await dialogFitOf(page)
  check('F28 宽松视口（1000x1000）+20 条：弹窗不自滚、列表是滚动区且行都在弹窗内、底部操作行在弹窗内且可点',
    dlgRoomy !== null && dlgRoomy.rows === 20 && dlgRoomy.dialogSelfScrolls === false &&
    dlgRoomy.listScrolls === true && dlgRoomy.listInsideDialog === true && dlgRoomy.lastRowInsideDialog === true &&
    dlgRoomy.footInsideDialog === true && dlgRoomy.footButtons.length > 0 &&
    dlgRoomy.footButtons.every((b) => b.inside && b.hit) && dlgRoomy.realOverflowX.length === 0,
    JSON.stringify(dlgRoomy))
  await closeDialog()

  await page.setViewportSize({ width: 1000, height: 460 })
  await page.waitForTimeout(300)
  await openDialog()
  const dlgShort = await dialogFitOf(page)
  check('F29 短视口（1000x460）+20 条：弹窗不越出视口、**底部操作行仍在弹窗内且可点**（滚动由内容区承担）',
    dlgShort !== null && dlgShort.dialogInsideViewport === true &&
    dlgShort.dialogH <= Math.round(dlgShort.viewportH * 0.86) + 1 &&
    dlgShort.dialogSelfScrolls === false && dlgShort.footInsideDialog === true &&
    dlgShort.footButtons.every((b) => b.inside && b.hit),
    JSON.stringify(dlgShort))
  await closeDialog()

  await page.setViewportSize({ width: 1000, height: 340 })
  await page.waitForTimeout(300)
  await seedAndReload(page, JSON.stringify({ version: 1, commands: seven.slice(0, 4) }))
  await openDialog()
  const dlgTiny = await dialogFitOf(page)
  check('F30 极矮视口（1000x340）+4 条：底部操作行仍可点，内容区承担滚动（安全阀生效）',
    dlgTiny !== null && dlgTiny.footInsideDialog === true &&
    dlgTiny.footButtons.every((b) => b.inside && b.hit) && dlgTiny.rows === 4,
    JSON.stringify(dlgTiny))
  await closeDialog()

  await page.setViewportSize({ width: 700, height: 800 })
  await page.waitForTimeout(300)
  await seedAndReload(page, JSON.stringify({
    version: 1,
    commands: Array.from({ length: 3 }, (_, i) => ({ id: `long${String(i)}`, title: `超长标题-${String(i)}-`.repeat(8), content: 'C' })),
  }))
  await openDialog()
  const dlgLong = await dialogFitOf(page)
  const ellipsisOk = await page.evaluate((sel) => {
    const title = document.querySelector(`${sel} .dsh-qa-cmd-title`)
    if (title === null) return null
    const style = getComputedStyle(title)
    return { clipped: title.scrollWidth > title.clientWidth, textOverflow: style.textOverflow, whiteSpace: style.whiteSpace }
  }, DIALOG)
  check('F31 长标题：不产生视觉横向溢出（省略号截断），底部按钮仍可点',
    dlgLong !== null && dlgLong.realOverflowX.length === 0 &&
    ellipsisOk !== null && ellipsisOk.clipped && ellipsisOk.textOverflow === 'ellipsis' && ellipsisOk.whiteSpace === 'nowrap' &&
    dlgLong.footButtons.every((b) => b.inside && b.hit),
    JSON.stringify({ overflowX: dlgLong === null ? null : dlgLong.realOverflowX, ellipsisOk }))
  await closeDialog()

  // 焦点管理：内容区成为滚动容器后，键盘聚焦到的控件必须被滚进弹窗可视区（否则"能聚焦但看不见"）
  await page.setViewportSize({ width: 1000, height: 460 })
  await page.waitForTimeout(300)
  await seedAndReload(page, JSON.stringify({ version: 1, commands: many }))
  await openDialog()
  const focusInfo = await page.evaluate((sel) => {
    const dialog = document.querySelector(sel)
    const input = dialog.querySelector('.dsh-qa-input')
    input.focus()
    const dr = dialog.getBoundingClientRect()
    const r = input.getBoundingClientRect()
    const foot = dialog.querySelector('.dsh-qa-footer').getBoundingClientRect()
    const footInside = foot.top >= dr.top - 0.5 && foot.bottom <= dr.bottom + 0.5
    const btn = [...dialog.querySelectorAll('.dsh-qa-footer button')].pop()
    const br = btn.getBoundingClientRect()
    const at = document.elementFromPoint(Math.round(br.left + br.width / 2), Math.round(br.top + br.height / 2))
    return {
      focused: document.activeElement === input,
      inputInsideDialog: r.top >= dr.top - 0.5 && r.bottom <= dr.bottom + 0.5,
      footInside,
      footerBtnHit: at !== null && (at === btn || btn.contains(at)),
    }
  }, DIALOG)
  check('F32 短视口（1000x460）+20 条：键盘聚焦输入框后被滚进弹窗可视区，且底部操作行仍可见可点',
    focusInfo.focused && focusInfo.inputInsideDialog && focusInfo.footInside && focusInfo.footerBtnHit,
    JSON.stringify(focusInfo))
  await closeDialog()

  // 边界：0 条（空列表）不得空白/溢出，底部操作行仍可点
  await seedAndReload(page, JSON.stringify({ version: 1, commands: [] }))
  await page.setViewportSize({ width: 1000, height: 500 })
  await page.waitForTimeout(300)
  await openDialog()
  const dlgEmpty = await dialogFitOf(page)
  check('F33 0 条边界：弹窗正常渲染（无溢出），底部操作行在弹窗内且可点',
    dlgEmpty !== null && dlgEmpty.rows === 0 && dlgEmpty.dialogSelfScrolls === false &&
    dlgEmpty.footInsideDialog === true && dlgEmpty.footButtons.every((b) => b.inside && b.hit),
    JSON.stringify(dlgEmpty))
  await closeDialog()
  await page.setViewportSize({ width: 1600, height: 1000 })
  await page.waitForTimeout(300)

  // ── UI 精致化实测：规范配方必须真的落在浏览器算出来的样式上（需求 5.1/5.2）──
  await seedAndReload(page, JSON.stringify({ version: 1, commands: [{ id: 'ui-1', title: 'UI 基线指令', content: 'UI 基线正文' }] }))
  await page.locator(CMD_BTN).first().dispatchEvent('contextmenu', { bubbles: true })
  await page.waitForTimeout(350)
  const ui = await page.evaluate((sel) => {
    const dialog = document.querySelector(sel.dialog)
    if (dialog === null) return null
    const styleOf = (el) => (el === null ? null : getComputedStyle(el))
    const mask = document.querySelector(sel.mask)
    const head = dialog.querySelector('.dsh-qa-head')
    const foot = dialog.querySelector('.dsh-qa-footer')
    const bodyEl = dialog.querySelector('.dsh-qa-body')
    const input = dialog.querySelector('.dsh-qa-input')
    const primary = dialog.querySelector('.dsh-qa-btn-primary')
    const row = dialog.querySelector('.dsh-qa-cmd-row')
    const dialogStyle = styleOf(dialog)
    const bodyStyle = styleOf(bodyEl)
    const headStyle = styleOf(head)
    const footStyle = styleOf(foot)
    const inputStyle = styleOf(input)
    return {
      maskBg: styleOf(mask) === null ? null : styleOf(mask).backgroundColor,
      maskBlur: styleOf(mask) === null ? null : styleOf(mask).backdropFilter,
      dialogH: Math.round(dialog.getBoundingClientRect().height),
      viewportH: window.innerHeight,
      headBorder: headStyle === null ? null : headStyle.borderBottomWidth + ' ' + headStyle.borderBottomColor,
      headPadBottom: headStyle === null ? null : headStyle.paddingBottom,
      headTabLabels: head === null ? null : [...head.querySelectorAll('.dsh-qa-tab')].map((tab) => String(tab.textContent ?? '')),
      headAddTodo: head === null ? null : String(head.querySelector('.dsh-qa-add-todo')?.textContent ?? ''),
      footBorderTop: footStyle === null ? null : footStyle.borderTopWidth,
      inputPad: inputStyle === null ? null : inputStyle.padding,
      inputFont: inputStyle === null ? null : inputStyle.fontSize,
      inputTransition: inputStyle === null ? null : inputStyle.transitionDuration,
      primaryBg: styleOf(primary) === null ? null : styleOf(primary).backgroundColor,
      primaryColor: styleOf(primary) === null ? null : styleOf(primary).color,
      rowBtnRadius: row === null ? null : styleOf(row.querySelector('.dsh-qa-btn')).borderRadius,
      // 2026-10-04 第二轮：滚动落在**内容区**（.dsh-qa-body），弹窗自身只负责裁边。
      scrollbarHidden: bodyStyle === null ? null : bodyStyle.scrollbarWidth,
      overscroll: bodyStyle === null ? null : bodyStyle.overscrollBehaviorY,
      dialogOverflow: dialogStyle.overflowY,
    }
  }, { dialog: DIALOG, mask: MASK })

  check('G1 遮罩 = 规范值（rgba(9,12,17,0.72) + blur(6px)）',
    ui !== null && ui.maskBg === 'rgba(9, 12, 17, 0.72)' && ui.maskBlur === 'blur(6px)',
    JSON.stringify({ bg: ui?.maskBg, blur: ui?.maskBlur }))
  check('G2 头部骨架：Tab 栏（预存/待办）+ 最右「增加待办」+ 1px 分割线 + 10px 底距',
    ui !== null && ui.headBorder === '1px rgba(120, 140, 170, 0.18)' && ui.headPadBottom === '10px' &&
    Array.isArray(ui.headTabLabels) && ui.headTabLabels.join('/') === '预存/待办' && ui.headAddTodo === '增加待办',
    JSON.stringify({ border: ui?.headBorder, pad: ui?.headPadBottom, tabs: ui?.headTabLabels, add: ui?.headAddTodo }))
  check('G3 底部操作行与内容分离（1px 上分割线）', ui !== null && ui.footBorderTop === '1px', String(ui?.footBorderTop))
  check('G4 输入框 = ct-input（7px 10px / 13px / .15s 过渡）',
    ui !== null && ui.inputPad === '7px 10px' && ui.inputFont === '13px' && String(ui.inputTransition).includes('0.15s'),
    JSON.stringify({ pad: ui?.inputPad, font: ui?.inputFont, transition: ui?.inputTransition }))
  check('G5 主按钮 = ct-button-primary（accent 底 rgb(136,221,68) + 黑字 rgb(10,14,19)）',
    ui !== null && ui.primaryBg === 'rgb(136, 221, 68)' && ui.primaryColor === 'rgb(10, 14, 19)',
    JSON.stringify({ bg: ui?.primaryBg, color: ui?.primaryColor }))
  check('G6 行内操作按钮是胶囊（999px），与主按钮方角形成层级差',
    ui !== null && ui.rowBtnRadius === '999px', String(ui?.rowBtnRadius))
  check('G7 弹窗滚动落在内容区（滚动条隐藏 + overscroll 不外溢）、弹窗自身裁边、高度不超 86vh',
    ui !== null && ui.scrollbarHidden === 'none' && ui.overscroll === 'contain' &&
    ui.dialogOverflow === 'hidden' && ui.dialogH <= Math.round(ui.viewportH * 0.86),
    JSON.stringify({ scrollbar: ui?.scrollbarHidden, overscroll: ui?.overscroll, dialogOverflow: ui?.dialogOverflow, h: ui?.dialogH, vh: ui?.viewportH }))

  await page.locator(`${DIALOG} .dsh-qa-input`).focus()
  await page.waitForTimeout(600) // 等 0.15s 过渡跑完再读数（过渡中读到的 0.976/1.94px 是中间值，不是另一个配方）
  const focusRing = await page.evaluate((sel) => {
    const input = document.querySelector(sel.dialog + ' .dsh-qa-input')
    const style = getComputedStyle(input)
    return { border: style.borderTopColor, shadow: style.boxShadow, active: document.activeElement === input }
  }, { dialog: DIALOG })
  const halo = /rgba?\(([^)]+)\)\s+0px\s+0px\s+0px\s+([\d.]+)px/.exec(focusRing.shadow)
  check('G8 聚焦态可见：info 边 rgb(100,181,246) + 2px 光环 0.25',
    focusRing.active && colorNear(focusRing.border, 100, 181, 246) &&
    halo !== null && Math.abs(Number(halo[2]) - 2) <= 0.1 && colorNear('rgba(' + halo[1] + ')', 100, 181, 246, 0.25),
    JSON.stringify(focusRing))

  await clickIt(page.locator(`${DIALOG} .dsh-qa-cmd-row button`, { hasText: '编辑' }))
  await page.waitForTimeout(600) // 同上：选中底/边也走 0.15s 过渡
  const rowSelected = await page.evaluate((sel) => {
    const row = document.querySelector(sel.dialog + ' .dsh-qa-cmd-row.on')
    if (row === null) return null
    const style = getComputedStyle(row)
    return { bg: style.backgroundColor, border: style.borderTopColor }
  }, { dialog: DIALOG })
  check('G9 "正在编辑"的行用淡紫选中底 + 紫边（与菜单高亮同一语义，一眼可辨）',
    rowSelected !== null && colorNear(rowSelected.bg, 147, 136, 255, 0.14) && colorNear(rowSelected.border, 147, 136, 255, 0.36),
    JSON.stringify(rowSelected))

  // 只截**面板自身**（元素截图）：不把宿主页面里的会话/研报等内容带进仓库。
  const shotDialog = resolve(docsDir, '169-quick-append-编辑弹窗.png')
  await page.locator(DIALOG).screenshot({ path: shotDialog })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)

  await openMenu(page)
  const menuLook = await page.evaluate((sel) => {
    const item = document.querySelector(sel.menu + ' .dsh-qa-menu-item.on')
    const head = document.querySelector(sel.menu + ' .dsh-qa-menu-head')
    const styleOf = (el) => (el === null ? null : getComputedStyle(el))
    return {
      itemBg: styleOf(item) === null ? null : styleOf(item).backgroundColor,
      itemColor: styleOf(item) === null ? null : styleOf(item).color,
      itemPad: styleOf(item) === null ? null : styleOf(item).padding,
      itemRadius: styleOf(item) === null ? null : styleOf(item).borderRadius,
      itemWeight: styleOf(item) === null ? null : styleOf(item).fontWeight,
      headBorder: styleOf(head) === null ? null : styleOf(head).borderBottomWidth,
    }
  }, { menu: MENU })
  check('G10 菜单项 = ct-menu-item（7px 12px / 圆角 7 / 600 字重），高亮项淡紫底 + 亮字',
    menuLook.itemBg === 'rgba(147, 136, 255, 0.14)' && menuLook.itemPad === '7px 12px' &&
    menuLook.itemRadius === '7px' && menuLook.itemWeight === '600' &&
    menuLook.itemColor === 'rgb(230, 233, 239)' && menuLook.headBorder === '1px',
    JSON.stringify(menuLook))
  const shotMenu = resolve(docsDir, '169-quick-append-上拉菜单.png')
  await page.locator(MENU).screenshot({ path: shotMenu })
  const shotSizes = [shotDialog, shotMenu].map((p) => { try { return statSync(p).size } catch { return 0 } })
  check('G11 面板截图已落盘（供人工目视；仅截面板本身，不含宿主页面内容）',
    shotSizes.every((size) => size > 2000), JSON.stringify(shotSizes))
  await closeMenu(page)

  // ══ T 组：待办（v0.6.0，用户 2026-11-10 需求）══════════════════════════════
  // 口径：存 = 抓输入区正文+附件写本地文件仓并清空输入区；取回 = 覆盖输入区（非空先确认）→ 成功才删（不可恢复）。
  const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const todoList = async () => {
    const res = await todoApi(page, 'GET', '/todos')
    return Array.isArray(res.json?.todos) ? res.json.todos : []
  }
  const historic = await cleanupTodos(page)
  const health = await todoApi(page, 'GET', '/todos')
  check('T0 宿主待办 API 可用 + 历史待办已清理（GET /todos）',
    health.status === 200 && health.json?.ok === true && (await todoList()).length === 0 && todoDirsOnDisk().length === 0,
    JSON.stringify({ status: health.status, historic, disk: todoDirsOnDisk().length }))

  await openMenu(page)
  const menuHead = await page.evaluate((sel) => {
    const head = document.querySelector(sel + ' .dsh-qa-menu-head')
    if (head === null) return null
    return {
      tabs: [...head.querySelectorAll('.dsh-qa-tab')].map((tab) => String(tab.textContent ?? '')),
      add: String(head.querySelector('.dsh-qa-add-todo')?.textContent ?? ''),
      hasCount: head.querySelector('.dsh-qa-head-count') !== null,
    }
  }, MENU)
  check('T1 菜单头部：左侧「预存/待办」Tab + 最右「增加待办」（原「N 条」计数已下线）',
    menuHead !== null && menuHead.tabs.join('/') === '预存/待办' && menuHead.add === '增加待办' && menuHead.hasCount === false,
    JSON.stringify(menuHead))

  await clickIt(page.locator(`${MENU} .dsh-qa-tab`, { hasText: '待办' }))
  await page.waitForTimeout(900)
  const todoEmptyText = await page.evaluate((sel) => String(document.querySelector(sel + ' .dsh-qa-menu-list')?.textContent ?? ''), MENU)
  check('T2 切到「待办」Tab：空态引导出现（点「增加待办」存当前输入区）',
    todoEmptyText.includes('还没有待办') && todoEmptyText.includes('增加待办'), todoEmptyText.replace(/\s+/g, ' ').slice(0, 100))

  // ── 存为待办：先切回「预存」插一条命令正文到输入区，再点「增加待办」──
  await clickIt(page.locator(`${MENU} .dsh-qa-tab`, { hasText: '预存' }))
  await page.waitForTimeout(300)
  await clickIt(page.locator(`${MENU} .dsh-qa-menu-item`))
  await page.waitForTimeout(400)
  const draftBeforeSave = await draftOf(page)
  await openMenu(page) // 选中命令会关掉菜单；重新打开才能点「增加待办」
  await clickIt(page.locator(`${MENU} .dsh-qa-add-todo`))
  await page.waitForTimeout(1400)
  const draftAfterSave = await draftOf(page)
  const savedDirs = todoDirsOnDisk()
  const savedText = savedDirs.length === 1 ? todoDiskText(savedDirs[0]) : null
  const todoRows = await page.locator(`${MENU} .dsh-qa-todo-item`).count()
  const toastText = await page.evaluate(() => String(document.body.innerText))
  check('T3「增加待办」：正文落本地文件仓、输入区被清空、菜单切到「待办」并出现该条',
    savedDirs.length === 1 && savedText === draftBeforeSave && draftAfterSave === '' && todoRows === 1 &&
    toastText.includes('已存为待办'),
    JSON.stringify({ disk: savedDirs.length, textMatch: savedText === draftBeforeSave, draftAfter: draftAfterSave.length, rows: todoRows }))

  // ── 取回并消费：点一条 → 输入区恢复 → 该条从列表与磁盘同时消失（不可恢复）──
  await clickIt(page.locator(`${MENU} .dsh-qa-todo-item`))
  await page.waitForTimeout(1600)
  const draftRestored = await draftOf(page)
  const listAfterRestore = await todoList()
  const menuAfterRestore = await page.locator(MENU).count()
  check('T4「取回并消费」：输入区恢复原文、该条待办被删除（磁盘 + API 均 0）、浮层收起',
    draftRestored === draftBeforeSave && listAfterRestore.length === 0 && todoDirsOnDisk().length === 0 && menuAfterRestore === 0,
    JSON.stringify({ textMatch: draftRestored === draftBeforeSave, api: listAfterRestore.length, disk: todoDirsOnDisk().length, menu: menuAfterRestore }))

  // ── 覆盖确认：输入区非空时先问；取消则待办保留 ──
  await openMenu(page)
  await clickIt(page.locator(`${MENU} .dsh-qa-menu-item`))
  await page.waitForTimeout(400)
  const coverCreated = await todoApi(page, 'POST', '/todos', { text: 'API-覆盖确认待办', files: [] })
  const coverId = coverCreated.json?.todo?.id ?? null
  await openMenu(page) // 插入命令后菜单已关；重新打开再切「待办」
  await clickIt(page.locator(`${MENU} .dsh-qa-tab`, { hasText: '待办' }))
  await page.waitForTimeout(900)
  await clickIt(page.locator(`${MENU} .dsh-qa-todo-item`))
  await page.waitForTimeout(500)
  const coverConfirmText = await page.evaluate((sel) => String(document.querySelector(sel + ' .dsh-qa-todo-confirm')?.textContent ?? ''), MENU)
  const stillThere = (await todoList()).some((todo) => todo.id === coverId)
  await clickIt(page.locator(`${MENU} .dsh-qa-todo-confirm button`, { hasText: '取消' }))
  await page.waitForTimeout(300)
  check('T5 覆盖确认：输入区非空时先问（含"不可恢复"）；取消后待办保留',
    coverId !== null && coverConfirmText.includes('覆盖') && coverConfirmText.includes('不可恢复') && stillThere === true &&
    (await todoList()).some((todo) => todo.id === coverId) === true,
    JSON.stringify({ confirm: coverConfirmText.slice(0, 80), stillThere }))
  await todoApi(page, 'DELETE', '/todos/' + coverId)
  await cleanupTodos(page)

  // ── 附件恢复：API 造一条"正文 + 图片"的待办，取回后正文覆盖、附件挂回输入区 ──
  const attachCreated = await todoApi(page, 'POST', '/todos', {
    text: 'API-附件待办',
    files: [{ name: 'e2e-shot.png', mediaType: 'image/png', data: PNG_B64 }],
  })
  const attachId = attachCreated.json?.todo?.id ?? null
  const imagesBefore = await page.evaluate(() => document.querySelectorAll('[data-composer-card] img').length)
  // 上一步取消确认后菜单还开着（Tab 列表是旧快照）⇒ 关掉重开，让列表从 API 重新拉。
  await closeMenu(page)
  await openMenu(page)
  await clickIt(page.locator(`${MENU} .dsh-qa-tab`, { hasText: '待办' }))
  await page.waitForTimeout(900)
  await clickIt(page.locator(`${MENU} .dsh-qa-todo-item`))
  await page.waitForTimeout(400)
  await clickIt(page.locator(`${MENU} .dsh-qa-todo-confirm button`, { hasText: '确定' }))
  await page.waitForTimeout(1800)
  const imagesAfter = await page.evaluate(() => document.querySelectorAll('[data-composer-card] img').length)
  const draftAfterAttach = await draftOf(page)
  const attachList = await todoList()
  check('T6 附件取回：正文覆盖 + 图片挂回输入区 + 该条被消费（API/磁盘均 0）',
    attachId !== null && draftAfterAttach === 'API-附件待办' && imagesAfter > imagesBefore &&
    attachList.length === 0 && todoDirsOnDisk().length === 0,
    JSON.stringify({ draft: draftAfterAttach, imagesBefore, imagesAfter, api: attachList.length, disk: todoDirsOnDisk().length }))

  // ── API 校验：空内容 / 坏 base64 必须 400 且给可读原因 ──
  const emptyPost = await todoApi(page, 'POST', '/todos', { text: '   ', files: [] })
  const badBase64 = await todoApi(page, 'POST', '/todos', { text: 'x', files: [{ name: 'a', data: '!!!' }] })
  check('T7 宿主校验：空内容/坏 base64 一律 400 + 可读原因（不静默、不落盘）',
    emptyPost.status === 400 && typeof emptyPost.json?.error === 'string' && emptyPost.json.error.includes('没有可存的内容') &&
    badBase64.status === 400 && typeof badBase64.json?.error === 'string' && badBase64.json.error.includes('base64') &&
    todoDirsOnDisk().length === 0,
    JSON.stringify({ empty: emptyPost.json?.error, bad: badBase64.json?.error }))

  // ── 弹窗侧 Tab：右键打开 → 切「待办」→ 空态（与菜单同一份数据源）──
  await cleanupTodos(page)
  await page.locator(CMD_BTN).first().dispatchEvent('contextmenu', { bubbles: true })
  await page.waitForTimeout(350)
  const dialogTabs = await page.evaluate((sel) => [...document.querySelectorAll(sel + ' .dsh-qa-tab')].map((t) => String(t.textContent ?? '')), DIALOG)
  await clickIt(page.locator(`${DIALOG} .dsh-qa-tab`, { hasText: '待办' }))
  await page.waitForTimeout(900)
  const dialogTodoText = await page.evaluate((sel) => String(document.querySelector(sel + ' .dsh-qa-body')?.textContent ?? ''), DIALOG)
  check('T8 弹窗侧同样有两 Tab；「待办」空态与菜单同源',
    dialogTabs.join('/') === '预存/待办' && dialogTodoText.includes('还没有待办'), JSON.stringify({ tabs: dialogTabs, text: dialogTodoText.slice(0, 60) }))
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)

  // ── 截图（只截面板本身）+ 收尾清理 ──
  await cleanupTodos(page)
  check('T9 收尾：待办文件仓已清空（持久化目录无残留）', todoDirsOnDisk().length === 0, JSON.stringify({ disk: todoDirsOnDisk().length }))

  const mine = errors.filter((x) => /quick-append|dsh-qa|Failed to load plugins/i.test(x))
  check('F20 无本组件相关控制台错误', mine.length === 0, mine.slice(0, 2).join(' | ').slice(0, 200))
} finally {
  if (browser !== null) { try { await browser.close() } catch { /* 已关 */ } }
  restoreCommandFile()
  restoreTodoRoot()
  const afterData = snapshotData()
  const commandSame = beforeData.commandRaw === afterData.commandRaw
  const todoSame = sameTodoTree(beforeData.todoFiles, afterData.todoFiles)
  check('P0 E2E 数据安全：跑完后命令文件与待办目录逐字节恢复原样', commandSame && todoSame,
    JSON.stringify({ commandsSame: commandSame, todoSame, todoFiles: afterData.todoFiles.length }))
}

const failed = results.filter((r) => !r.ok)
console.log(`\n${failed.length === 0 ? '✅' : '❌'} 「预存命令」真机验收：${results.length - failed.length}/${results.length} 通过`)
process.exit(failed.length === 0 ? 0 : 1)
