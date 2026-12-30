/**
 * 「运行中会话队列概览」客户端接线门禁（静态源码 + 构建产物）。
 *
 * 目标行为（用户 2026-12-23 参考图）：点击侧栏底部「对话: N，余额: Y.YY元」这一行
 * 打开一个小型悬浮窗，逐行显示各工作区下正在运行的会话与当前排队任务数量；
 * 再次点击/点外部/Esc 关闭；只读。
 *
 * 这些断言锁定「为什么这样接线」而不是像素：
 *   - 会话/工作区快照的订阅只发生在弹窗内部组件（关闭时零订阅、零渲染、零拉取）；
 *   - 触发器点击切换、外部 pointerdown 关闭、Esc 关闭并回焦、点击弹窗内不关闭；
 *   - 点击弹窗（portal）不会冒泡到触发按钮（弹窗与触发按钮是兄弟节点，不是按钮子节点）；
 *   - 打开时抑制触发器的原生 title（旧 hover 提示），关闭时保留；
 *   - 只读：新组件不发请求、不调用会话写操作；样式用主题 token，不写死颜色；
 *   - 文案与数据口径走纯函数叶子（queue-overview.ts / tests），不在这里另抄一份。
 *
 * 前置：先 `npm run build:client`（产物 `lib/client.js`）；没有产物时本文件会红（与既有门禁一致）。
 */
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const srcPath = join(root, 'src', 'client', 'index.ts')
const bundlePath = join(root, 'lib', 'client.js')
const rawSource = readFileSync(srcPath, 'utf8')
const rawBundle = existsSync(bundlePath) ? readFileSync(bundlePath, 'utf8') : ''

/** 取从 start 到 end（不含）之间的源码；找不到就抛，避免静默通过。 */
const between = (text, start, end) => {
  const at = text.indexOf(start)
  assert.ok(at >= 0, `missing source marker: ${start}`)
  const tail = text.slice(at + start.length)
  if (end === undefined) return tail
  const stop = tail.indexOf(end)
  assert.ok(stop >= 0, `missing end marker: ${end} (after ${start})`)
  return tail.slice(0, stop)
}

const surfaceBody = between(rawSource, 'function QueueOverviewSurface(', 'function QueueOverviewLive(')
const liveBody = between(rawSource, 'function QueueOverviewLive(', 'function QueueOverviewPopover(')
const popoverBody = between(rawSource, 'function QueueOverviewPopover(', 'function DialogueAlertBar(')
const barBody = between(rawSource, 'function DialogueAlertBar(', undefined)
const newUiBodies = [surfaceBody, liveBody, popoverBody, barBody]

test('W1 新组件只从纯函数叶子取口径与文案（不得在客户端另抄一份）', () => {
  assert.match(rawSource, /from '\.\.\/lib\/queue-overview\.js'/, 'must import the pure leaf (protocol/tsdown resolves the built .js)')
  for (const symbol of [
    'buildQueueOverview', 'queuedTextOf',
    'QUEUE_OVERVIEW_TITLE', 'QUEUE_OVERVIEW_LOADING_TEXT', 'QUEUE_OVERVIEW_ERROR_TEXT', 'QUEUE_OVERVIEW_EMPTY_TEXT', 'QUEUE_OVERVIEW_RUNNING_LABEL',
  ]) {
    assert.match(rawSource, new RegExp(symbol), `client must use ${symbol} from the leaf`)
  }
  // 固定文案不得在弹窗组件里重新硬编码（标题常量除外，用常量引用）
  assert.ok(!surfaceBody.includes('暂无运行中的会话'), 'empty copy must come from QUEUE_OVERVIEW_EMPTY_TEXT')
  assert.ok(!surfaceBody.includes('正在读取会话状态'), 'loading copy must come from QUEUE_OVERVIEW_LOADING_TEXT')
  assert.ok(!surfaceBody.includes('会话状态暂不可用'), 'error copy must come from QUEUE_OVERVIEW_ERROR_TEXT')
  assert.ok(!/['"]运行中会话['"]/.test(surfaceBody), 'title copy must come from QUEUE_OVERVIEW_TITLE')
})

test('W2 订阅只发生在弹窗内部的 Live 组件；触发器组件自身不订阅 sessions/workspaces', () => {
  assert.match(liveBody, /useSessions\(/, 'QueueOverviewLive must read the session list snapshot')
  assert.match(liveBody, /useWorkspaces\(/, 'QueueOverviewLive must read the workspace snapshot')
  assert.match(liveBody, /useMemo\(/, 'overview must be memoized on the two snapshot identities')
  assert.match(liveBody, /buildQueueOverview\(/, 'live view must fold via the pure leaf')
  assert.ok(!/useSessions\s*\(/.test(barBody), 'DialogueAlertBar must not subscribe to sessions (only pass the hooks down)')
  assert.ok(!/useWorkspaces\s*\(/.test(barBody), 'DialogueAlertBar must not subscribe to workspaces (only pass the hooks down)')
  assert.ok(!/useSessions\s*\(/.test(surfaceBody) && !/useWorkspaces\s*\(/.test(surfaceBody), 'presentational surface must not subscribe')
  // 未提供 hooks（非 DSH 测试壳）→ error 态，而不是崩：Popover 守卫后落到空 sources 折叠
  assert.match(popoverBody, /typeof\s+useSessions\s*===\s*'function'/, 'guard missing useSessions')
  assert.match(popoverBody, /typeof\s+useWorkspaces\s*===\s*'function'/, 'guard missing useWorkspaces')
  assert.match(popoverBody, /buildQueueOverview\(\s*\{\s*\}\s*\)/, 'missing hooks must fold to the error state')
})

test('W3 触发器：点击切换；只有打开时才挂载弹窗；narrow 轨仍保持“展开侧边栏”', () => {
  assert.match(barBody, /const \[overviewOpen, setOverviewOpen\] = useState\(false\)/, 'overview open state must default to false')
  assert.match(barBody, /setOverviewOpen\(\(prev\) => !prev\)/, 'clicking the trigger must toggle')
  // 只有 open 才创建弹窗组件（关闭时 Live 不挂载 ⇒ 零订阅、零渲染、零拉取）
  assert.match(barBody, /overviewOpen\s*\?\s*createElement\(QueueOverviewPopover/, 'popover must be mounted only when open')
  assert.match(barBody, /QueueOverviewPopover/, 'popover component must be used')
  assert.match(barBody, /if \(!wide\)\s*\{\s*return createElement\(/, 'narrow rail branch must stay (unchanged behavior)')
  assert.match(barBody, /if \(toggleSidebar\) toggleSidebar\(\)/, 'narrow rail click must still toggle the sidebar')
  assert.match(barBody, /if \(!wide\)\s*setOverviewOpen\(false\)/, 'leaving wide layout must close the popover')
  assert.ok(!/createPortal\(/.test(barBody), 'portal must live inside the popover surface, not the trigger')
})

test('W4 触发器无障碍与 hover 策略：aria-expanded/haspopup/controls；打开时去掉 title（旧 hover 提示）', () => {
  assert.match(barBody, /['"]aria-haspopup['"]:\s*'dialog'/, 'trigger must advertise a dialog')
  assert.match(barBody, /'aria-expanded':\s*overviewOpen/, 'trigger must expose expanded state')
  assert.match(barBody, /'aria-controls':\s*overviewOpen\s*\?\s*QUEUE_OVERVIEW_ID/, 'trigger must reference the open dialog id')
  assert.match(barBody, /title:\s*overviewOpen\s*\?\s*undefined\s*:/, 'open state must suppress the native hover title so it cannot overlap the popover')
  assert.match(barBody, /对话运行状态：\$\{text\}/, 'closed state must keep the existing hover data text')
  assert.ok(!/toast/i.test(surfaceBody) && !/toast/i.test(popoverBody), 'must not invent a hover toast; the existing hover hint is the native title')
  assert.match(barBody, /'aria-label':\s*`对话运行状态：\$\{text\}`/, 'compact trigger must keep its aria-label')
})

test('W5 弹窗交互（v0.3.1）：只有点击触发器能开关；不注册外部点击/Esc 关闭监听（弹窗常驻）', () => {
  assert.match(surfaceBody, /createPortal\(/, 'popover must be portaled (cannot be clipped by the sidebar)')
  assert.match(surfaceBody, /document\.body/, 'portal target must be document.body')
  // 用户 2026-12-23 指令：只有点击 message 可以打开和关闭；点其它位置不能关闭（常驻），Esc 也不再关闭。
  for (const body of [surfaceBody, liveBody, popoverBody]) {
    for (const forbidden of [
      "addEventListener('pointerdown'", "addEventListener('mousedown'", "addEventListener('click'", "addEventListener('keydown'",
      'onClose', 'Escape', 'focus()',
    ]) {
      assert.ok(!body.includes(forbidden), `v0.3.1: popover must not close on outside click / Esc — found ${forbidden}`)
    }
  }
  // 触发器是唯一开关：setOverviewOpen 只允许 useState 初值、窄轨被动关闭（false）与两处点击 toggle。
  const toggleCount = [...barBody.matchAll(/setOverviewOpen\(\(prev\) => !prev\)/g)].length
  const nonToggleCalls = [...barBody.matchAll(/setOverviewOpen\((?!\(prev\) => !prev\))([^)]+)\)/g)].map((m) => m[1].trim())
  assert.equal(toggleCount, 2, 'both trigger variants (full + compact) must toggle on click')
  assert.deepEqual(nonToggleCalls, ['false'], 'the only non-toggle close is the narrow-rail auto close (trigger disappears)')
  assert.match(barBody, /if \(!wide\) setOverviewOpen\(false\)/, 'leaving wide layout must close the popover')
  assert.match(barBody, /setOverviewOpen\(\(prev\) => !prev\)/, 'clicking the trigger must toggle')
  assert.ok(!/document\.addEventListener\(/.test(barBody), 'trigger/owner must not install document-level close listeners')
})

test('W6 弹窗只读且低开销：新组件不发请求/不轮询/不写会话；位置自适应但不常驻', () => {
  // 新弹窗三组件里不得出现任何请求/轮询/会话写操作（DialogueAlertBar 里既有的状态/余额/报警 fetch 与 45s 兜底不在此列）
  for (const body of [surfaceBody, liveBody, popoverBody]) {
    for (const forbidden of ['fetch(', 'XMLHttpRequest', 'WebSocket', 'setInterval(', 'setTimeout(', 'prompt(', '.cancel(', 'updateQueue', 'sendMessage', 'connectionService']) {
      assert.ok(!body.includes(forbidden), `new UI must stay read-only & passive: found ${forbidden}`)
    }
  }
  for (const forbidden of ['prompt(', '.cancel(', 'updateQueue', 'sendMessage', 'enqueue']) {
    assert.ok(!barBody.includes(forbidden), `trigger/owner must not write session state: found ${forbidden}`)
  }
  assert.ok(!/queue\/add|enqueue|POST\s+.*queue/i.test(rawSource), 'no queue write path may be introduced')
  // 位置/尺寸：fixed + 主题 token + 视口夹取；resize 时才重算（不是每帧/轮询）
  assert.match(surfaceBody, /position:\s*'fixed'/, 'popover must be fixed-positioned')
  assert.match(surfaceBody, /window\.addEventListener\('resize'/, 'reposition on resize')
  assert.match(surfaceBody, /window\.removeEventListener\('resize'/, 'resize listener must be cleaned up')
  assert.match(surfaceBody, /Math\.min\(/, 'width/maxHeight must be clamped')
  assert.match(surfaceBody, /Math\.max\(/, 'left/top must be clamped')
  assert.match(surfaceBody, /maxHeight:/, 'popover must bound its height')
  assert.match(surfaceBody, /overflowY:\s*'auto'/, 'overflowing rows must scroll inside the popover')
  // v0.4.0 布局结构：panel 自身不滚（flex column + overflow hidden），标题栏固定，列表区 min-height:0 内部滚动。
  assert.match(surfaceBody, /display:\s*'flex'/, 'panel must be a flex column (fixed heading + scroll areas)')
  assert.match(surfaceBody, /flexDirection:\s*'column'/, 'panel must lay out heading / list / upcoming vertically')
  assert.match(surfaceBody, /overflow:\s*'hidden'/, 'panel itself must not scroll; only its inner lists scroll')
  assert.match(surfaceBody, /flex:\s*'1 1 auto'/, 'running list area must be the flexible scroll child')
  assert.match(surfaceBody, /minHeight:\s*0/, 'flex children need min-height:0 to be able to scroll')
  assert.match(surfaceBody, /'data-dsh-queue-scroll':/, 'running list must expose a stable scroll-area hook')
})

test('W7 视觉契约：极简小尺寸、单行不折行、主题 token、层级高于侧栏', () => {
  assert.match(surfaceBody, /width:\s*position === null \? QUEUE_OVERVIEW_WIDTH|width:\s*position\.width|width:\s*QUEUE_OVERVIEW_WIDTH/, 'popover width must be a fixed small width')
  assert.match(rawSource, /QUEUE_OVERVIEW_WIDTH\s*=\s*2[0-9]{2}/, 'width constant must be a small (200–299px) popover')
  for (const token of ['--dsw-alias-bg-overlay', '--dsw-alias-border-l1', '--dsw-alias-label-primary', '--dsw-alias-label-secondary', '--dsw-alias-bg-layer-2']) {
    assert.match(rawSource, new RegExp(token.replace(/[-]/g, '\\-')), `must style with the DSH theme token ${token}`)
  }
  const z = rawSource.match(/zIndex:\s*(\d+)/)
  assert.ok(z !== null && Number(z[1]) >= 200, 'popover must sit above the sidebar (z-index >= 200)')
  assert.match(surfaceBody, /whiteSpace:\s*'nowrap'/, 'rows must not wrap')
  assert.match(surfaceBody, /textOverflow:\s*'ellipsis'/, 'long names must ellipsize instead of wrapping')
  assert.match(surfaceBody, /borderRadius:\s*1[0-2]/, 'rounded shadcn-style surface')
  assert.match(surfaceBody, /border:\s*`1px solid|border:\s*'1px solid/, 'hairline border')
  // v0.4.0：窄屏宽度 min(288, max(0, vw-16))，不再用 Math.max(160, vw-16)（<176px 会溢出）；去掉 320 高度上限。
  assert.match(surfaceBody, /Math\.max\(0, viewportWidth - QUEUE_OVERVIEW_MARGIN \* 2\)/, 'narrow viewport width must clamp to vw-16 without overflowing')
  assert.ok(!/Math\.max\(160, viewportWidth/.test(rawSource), 'old Math.max(160, vw-16) width clamp must be gone')
  assert.ok(!/QUEUE_OVERVIEW_MAX_HEIGHT\s*=/.test(rawSource), 'old 320px max-height cap must be gone')
})

test('W8 弹窗内容：分组 / 行 / 排队徽标 / 空态 / 加载态 / 错误态与无障碍角色', () => {
  assert.match(surfaceBody, /role:\s*'dialog'/, 'popover must be a dialog')
  assert.match(surfaceBody, /'aria-label':\s*QUEUE_OVERVIEW_TITLE|'aria-label':\s*'运行中会话队列概览'/, 'dialog needs an accessible name')
  assert.match(surfaceBody, /'aria-live':\s*'polite'/, 'dynamic state changes must be announced')
  assert.match(surfaceBody, /QUEUE_OVERVIEW_LOADING_TEXT/, 'loading state copy')
  assert.match(surfaceBody, /QUEUE_OVERVIEW_ERROR_TEXT/, 'error state copy')
  assert.match(surfaceBody, /QUEUE_OVERVIEW_EMPTY_TEXT/, 'empty state copy')
  assert.match(surfaceBody, /overview\.state === 'loading'/, 'loading state must be branched explicitly')
  assert.match(surfaceBody, /overview\.state === 'error'/, 'error state must be branched explicitly')
  assert.match(surfaceBody, /overview\.groups\.length === 0/, 'empty state must be branched explicitly')
  assert.match(surfaceBody, /'data-dsh-queue-state':/, 'state nodes need a stable test hook')
  assert.match(surfaceBody, /'data-dsh-queue-group':/, 'group nodes need a stable test hook')
  assert.match(surfaceBody, /'data-dsh-queue-row':/, 'row nodes need a stable test hook')
  assert.match(surfaceBody, /'data-dsh-queue-count':/, 'row count needs a stable test hook')
  assert.match(surfaceBody, /queuedTextOf\(/, 'badge text must use the leaf formatter')
  assert.match(surfaceBody, /group\.workspaceName|workspaceName/, 'group header must show the workspace name')
  assert.match(surfaceBody, /group\.sessions\.map\(/, 'rows must iterate running sessions of the group')
  assert.ok(!/onClick/.test(surfaceBody), 'popover content must be read-only (no clickable rows/actions)')
  // v0.4.0：upcoming 区块位于运行中列表滚动区之后（弹窗最下方），由 Surface 挂载、只读。
  assert.match(surfaceBody, /createElement\(UpcomingSchedules/, 'upcoming section must be rendered inside the popover surface')
  assert.ok(surfaceBody.indexOf("'data-dsh-queue-scroll'") >= 0 &&
    surfaceBody.indexOf("'data-dsh-queue-scroll'") < surfaceBody.indexOf('createElement(UpcomingSchedules'),
    'upcoming section must sit below the running-list scroll area')
})

test('W9 构建产物：新交互真的进了浏览器加载的那份 client.js', () => {
  assert.ok(rawBundle.length > 0, `missing ${bundlePath} — run npm run build:client first`)
  for (const text of ['运行中会话', '正在读取会话状态…', '会话状态暂不可用', '暂无运行中的会话', '排队 ', 'data-dsh-queue-row', 'aria-haspopup', 'data-dsh-queue-overview']) {
    assert.ok(rawBundle.includes(text), `bundle missing ${JSON.stringify(text)} — rebuild client`)
  }
  // v0.4.0 新增产出：upcoming 文案/钩子 + 新布局令牌
  for (const text of ['即将执行', '正在读取定时任务…', '定时任务暂不可用', '暂无 10 分钟内即将执行的任务', 'data-dsh-upcoming', 'data-dsh-upcoming-row', 'data-dsh-queue-scroll', 'min(160px, 35vh, max(50px, calc(100dvh - 186px)))']) {
    assert.ok(rawBundle.includes(text), `bundle missing v0.4.0 text ${JSON.stringify(text)} — rebuild client`)
  }
  assert.match(rawBundle, /require\("react-dom"\)/, 'portal requires the platform react-dom (should stay external, not bundled)')
  assert.ok(!/require\("node:/.test(rawBundle), 'browser bundle must not require node builtins')
  assert.ok(rawBundle.includes('QUEUE_OVERVIEW') || rawBundle.includes('运行中会话'), 'bundle must contain the new feature')
})
