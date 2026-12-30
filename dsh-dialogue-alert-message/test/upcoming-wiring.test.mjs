/**
 * 「即将执行」区块客户端接线门禁（静态源码 + 构建产物）。
 *
 * 目标行为（用户 2026-12-30 已确认，见 docs/dialogue-alert-upcoming-20261230/atomic-plan.md）：
 *   - 弹窗在「运行中会话」列表下方、弹窗最下方新增只读「即将执行」区块；
 *   - 数据仅通过可选 Client Remote `ctx.get('remote.schedule')` → `.catalog()` 只读读取，
 *     变更通知 `remote.$on('schedule/changed')` + `ctx.on('connection/reset')`，全部可降级；
 *   - 不新增必需 inject（保持 ['slots','connection']），不新增 @Remote/HTTP/push/持久化，
 *     不调用 schedule 的 delete/update/create；
 *   - 仅在弹窗打开时挂载（关闭即释放唯一 1s 时钟与两个订阅，不读）；
 *   - 文案/口径来自纯函数叶子 upcoming-schedules.ts，不在客户端另抄一份；
 *   - 布局（当前口径，2026-12-30 修复轮后）：panel flex column + overflow hidden；运行中滚动区 flex:1 1 auto + minHeight:0 +
 *     overflowY:auto；即将执行区块 **flex:0 0 auto**（历史注记：计划字面曾写 flex:0 1 auto，实测在 400 行运行中数据下会被按比例
 *     压到 28px/列表 7px，已弃用；注释/断言里若再出现 0 1 auto 只应作为「曾试过」的负向对照）+
 *     **maxHeight:min(160px, 35vh, max(50px, calc(100dvh - 186px)))**（min 视口安全项：50=标题22+一行/空态28，186=视口预算；
 *     底部触发器视口 ≥190px 无 panel 裁切且运行中区 >0，<190px 不保证）+ 内部滚动；
 *     翻向阈值 **QUEUE_OVERVIEW_MIN_ABOVE = 240**（≥ 弹窗最小内容高约 238；锚点上方空间 <240 且下方更宽裕 → 向下展开）；
 *     窄屏宽度 min(288, max(0, vw-16))，不再有 160 下限 / 320 高度上限 / 96 下限；
 *   - 标题与「运行中会话」顶层标题共用同一 SECTION_HEADING_STYLE；行样式共用既有令牌；
 *   - 行无 onClick、无按钮/链接。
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
const hostSrcPath = join(root, 'src', 'index.ts')
const bundlePath = join(root, 'lib', 'client.js')
const rawSource = readFileSync(srcPath, 'utf8')
const hostSource = readFileSync(hostSrcPath, 'utf8')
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

const applyBody = between(rawSource, 'export function apply(ctx: ClientContext)', 'function RunningIcon(')
const surfaceBody = between(rawSource, 'function QueueOverviewSurface(', 'function QueueOverviewLive(')
const liveBody = between(rawSource, 'function QueueOverviewLive(', 'function QueueOverviewPopover(')
const popoverBody = between(rawSource, 'function QueueOverviewPopover(', 'function DialogueAlertBar(')
const barBody = between(rawSource, 'function DialogueAlertBar(', undefined)
const sourceBody = between(rawSource, 'function createScheduleSource(', 'function UpcomingSchedules(')
const upcomingBody = between(rawSource, 'function UpcomingSchedules(', undefined)
// between() 不含 start 标记本身；这里把共享样式块的起点常量名补回来，便于断言 `const XXX = { ... }`。
const sharedStyles = 'const SECTION_HEADING_STYLE' + between(rawSource, 'const SECTION_HEADING_STYLE', 'function RunningIcon(')

const COPY = ['即将执行', '暂无 10 分钟内即将执行的任务', '正在读取定时任务…', '定时任务暂不可用']

test('U9a 接线：客户端从叶子导入文案常量与三个纯函数（不硬编码文案）', () => {
  assert.match(rawSource, /from '\.\.\/lib\/upcoming-schedules\.js'/, 'must import the upcoming pure leaf')
  const importMatch = rawSource.match(/import\s*\{([^}]*)\}\s*from\s*'\.\.\/lib\/upcoming-schedules\.js'/)
  assert.ok(importMatch, 'must use a named import from ../lib/upcoming-schedules.js')
  const names = importMatch[1].split(',').map((s) => s.trim()).filter(Boolean)
  for (const symbol of [
    'UPCOMING_TITLE', 'UPCOMING_EMPTY_TEXT', 'UPCOMING_LOADING_TEXT', 'UPCOMING_ERROR_TEXT',
    'buildUpcomingSchedules', 'formatCountdown', 'parseScheduleCatalog',
  ]) {
    assert.ok(names.includes(symbol), `client must import ${symbol} from the leaf`)
    assert.match(rawSource, new RegExp(`\\b${symbol}\\b`), `client must use ${symbol}`)
  }
  // 固定文案不得在客户端重新硬编码（含注释也不写，避免误导）
  for (const text of COPY) {
    assert.ok(!rawSource.includes(text), `copy must come from the leaf, not be hard-coded: ${text}`)
  }
  assert.match(upcomingBody, /buildUpcomingSchedules\(/, 'rows must be folded via the pure leaf')
  assert.match(upcomingBody, /formatCountdown\(/, 'countdown must use the leaf formatter')
  assert.match(upcomingBody, /UPCOMING_TITLE/, 'title copy must come from UPCOMING_TITLE')
  assert.match(upcomingBody, /UPCOMING_LOADING_TEXT/, 'loading copy must come from UPCOMING_LOADING_TEXT')
  assert.match(upcomingBody, /UPCOMING_ERROR_TEXT/, 'error copy must come from UPCOMING_ERROR_TEXT')
  assert.match(upcomingBody, /UPCOMING_EMPTY_TEXT/, 'empty copy must come from UPCOMING_EMPTY_TEXT')
})

test('U9b 只读数据面：只走 ctx.get("remote.schedule") + catalog()；无 fetch/写方法/@Remote/新路由', () => {
  // 可选读取：不得写进必需 inject；apply 里惰性构造 source
  assert.match(rawSource, /export const inject = \['slots', 'connection'\]/, 'inject must stay [slots, connection]')
  assert.ok(!/inject\s*=\s*\[[^\]]*remote/.test(rawSource), 'remote.* must never be a required inject')
  assert.match(sourceBody, /ctx\.get\(\s*'remote\.schedule'\s*\)/, 'must lazily read remote.schedule through ctx.get')
  assert.match(sourceBody, /service\.catalog\(\)/, 'must read through the existing schedule.catalog() only')
  assert.match(sourceBody, /parseScheduleCatalog\(/, 'must parse the catalog result through the leaf')
  // 失败分支：缺失/无 catalog → absent；异常/ok:false → error；成功 → ok
  for (const marker of ["'absent'", "'error'", "'ok'"]) {
    assert.ok(sourceBody.includes(marker), `schedule source must handle status ${marker}`)
  }
  // 只读：不得出现任何 schedule 写方法/新传输/新入口
  for (const body of [sourceBody, upcomingBody]) {
    for (const forbidden of ['fetch(', 'XMLHttpRequest', 'WebSocket', 'remote.schedule.delete', 'remote.schedule.update', 'remote.schedule.create', '@Remote']) {
      assert.ok(!body.includes(forbidden), `upcoming data path must stay read-only: found ${forbidden}`)
    }
  }
  assert.ok(!/remote\.schedule\.(delete|update|create)/.test(rawSource), 'must never call schedule delete/update/create')
  assert.ok(!/\.(delete|update|create)\(\s*\{?\s*(id|request)\b/.test(sourceBody + upcomingBody), 'no schedule write methods')
  assert.ok(!/schedule\/(delete|update|create)/.test(rawSource), 'no schedule write transport')
  assert.ok(!/@Remote/.test(rawSource), 'no new @Remote')
  assert.match(applyBody, /const scheduleSource = createScheduleSource\(ctx\)/, 'apply must build the lazy source and pass it down')
  assert.match(applyBody, /scheduleSource/, 'apply must pass scheduleSource to the bar component')
  // 宿主半未改：不新增 schedule 相关服务/路由
  assert.ok(!/schedule/i.test(hostSource), 'host half must stay untouched (no schedule wiring there)')
  // 不新增依赖/push 主题
  assert.ok(!/registerPush/.test(rawSource), 'no new push registration on the client')
})

test('U9c 事件订阅：schedule/changed 与 connection/reset 全部可降级 + 卸载释放', () => {
  assert.match(sourceBody, /\$on\(\s*'schedule\/changed'/, 'must listen schedule/changed through remote.$on')
  assert.match(sourceBody, /ctx\.get\(\s*'remote'\s*\)/, 'remote event bus read via ctx.get("remote")')
  assert.match(sourceBody, /ctx\.on\(\s*'connection\/reset'/, 'must listen connection/reset through ctx.on')
  assert.match(sourceBody, /try\s*\{[\s\S]{0,240}\$on\(/, 'schedule/changed subscription must be guarded')
  assert.match(sourceBody, /try\s*\{[\s\S]{0,240}ctx\.on\(/, 'connection/reset subscription must be guarded')
  assert.match(sourceBody, /disposers\.push\(/, 'both subscription disposers must be collected')
  assert.match(sourceBody, /return \(\) => \{[\s\S]{0,240}dispose\(\)/, 'unsubscribe must release every disposer')
  // 订阅只在 UpcomingSchedules 挂载时建立（source.subscribe 只出现在 UpcomingSchedules）
  const subscribeCalls = [...rawSource.matchAll(/\.subscribe\(/g)].length
  assert.equal(subscribeCalls, 1, 'the upcoming source must be subscribed at exactly one place')
  assert.match(upcomingBody, /source\.subscribe\(/, 'UpcomingSchedules must subscribe on mount')
  assert.match(upcomingBody, /if \(unsubscribe !== undefined\)[\s\S]{0,120}unsubscribe\(\)/, 'unmount must dispose the subscription')
  // 关闭态：弹窗只在 overviewOpen 时挂载（沿用既有唯一开关），UpcomingSchedules 只被 Surface 渲染一次
  assert.match(barBody, /overviewOpen\s*\?\s*createElement\(QueueOverviewPopover/, 'popover (and thus upcoming) mounts only when open')
  assert.equal([...rawSource.matchAll(/createElement\(UpcomingSchedules/g)].length, 1, 'UpcomingSchedules must be rendered from the popover surface only')
  assert.match(surfaceBody, /createElement\(UpcomingSchedules/, 'surface must render UpcomingSchedules')
  assert.ok(!liveBody.includes('UpcomingSchedules') && !applyBody.includes('UpcomingSchedules'), 'upcoming must mount inside the popover, not at plugin/root level')
})

test('U9d 单一 1s 时钟：只在 UpcomingSchedules 内、全行共享、卸载清除；不按行建 timer', () => {
  const allIntervals = [...rawSource.matchAll(/setInterval\(/g)].length
  assert.equal(allIntervals, 2, 'only the existing 45s fallback + the single upcoming 1s clock may exist')
  assert.match(barBody, /setInterval\(\(\) => \{ void fetchFallback\(\) \}, 45_000\)/, 'existing 45s fallback must stay')
  const upcomingIntervals = [...upcomingBody.matchAll(/setInterval\(/g)]
  assert.equal(upcomingIntervals.length, 1, 'exactly one setInterval in UpcomingSchedules')
  assert.match(upcomingBody, /setInterval\(\(\) => \{ setNow\(Date\.now\(\)\) \}, 1000\)/, 'the single clock must tick now every 1000ms')
  assert.match(upcomingBody, /clearInterval\(timer\)/, 'the clock must be cleared on unmount')
  assert.ok(!/setInterval/.test(surfaceBody + liveBody + popoverBody + sourceBody), 'no other new timer')
  assert.ok(!/setInterval/.test(upcomingBody.slice(upcomingBody.indexOf('rows.map('))), 'no per-row timers')
  // 渲染行时用同一 now 派生倒计时
  assert.match(upcomingBody, /formatCountdown\(row\.dueAt - now\)/, 'all rows must share the single now')
  // 到期由本地 now 过滤：过滤函数每 tick 重算
  assert.match(upcomingBody, /useMemo\(\(\) => buildUpcomingSchedules\(\{ entries, now \}\), \[entries, now\]\)/, 'rows must be recomputed from now/entries')
})

test('U9e 刷新/防竞态：保留快照不闪 loading、序号/取消标记、absent→空、error→区块错误', () => {
  assert.match(upcomingBody, /requestSeq/, 'read responses must carry a request sequence to drop stale replies')
  assert.match(upcomingBody, /disposed/, 'unmount must cancel late responses')
  assert.match(upcomingBody, /if \(disposed \|\| seq !== requestSeq\) return/, 'stale/mounted guards must gate state writes')
  assert.match(upcomingBody, /if \(result\.status === 'absent'\)[\s\S]{0,160}setEntries\(\[\]\)/, 'absent => empty snapshot')
  assert.match(upcomingBody, /if \(result\.status === 'error'\)[\s\S]{0,120}setLoadState\('error'\)/, 'error => in-block error state')
  assert.match(upcomingBody, /setEntries\(result\.entries\)/, 'ok => replace snapshot')
  // 刷新（再次 read）不得把状态切回 loading：loading 只允许作为 useState 初值 / 首次读取
  const loadingAssignments = [...upcomingBody.matchAll(/setLoadState\('loading'\)/g)].length
  assert.equal(loadingAssignments, 0, 'refresh must keep the previous snapshot instead of flashing loading')
  assert.match(upcomingBody, /useState<UpcomingLoadState>\('loading'\)/, 'initial state is loading until the first read settles')
  // 订阅回调触发重新读取，且初始挂载读一次
  assert.match(sourceBody, /const subscribe = \(onChange: \(\) => void\): \(\(\) => void\) =>/, 'subscribe must hand the reload callback to both listeners')
  assert.match(upcomingBody, /const read = \(\): void => \{/, 'mount must define the read/reload closure')
  assert.match(upcomingBody, /const unsubscribe = source === undefined \? undefined : source\.subscribe\(read\)/, 'mount must subscribe the reload closure')
  assert.match(upcomingBody, /read\(\)\s*\n\s*const timer = setInterval/, 'mount must read once eagerly')
})

test('U9f 结构：panel 自身不滚；运行中滚动区在标题栏之下；即将执行区块在弹窗最下方', () => {
  // panel：flex column + overflow hidden（自身不滚）
  assert.match(surfaceBody, /display:\s*'flex'[\s\S]{0,80}flexDirection:\s*'column'/, 'panel must be a flex column')
  assert.match(surfaceBody, /overflow:\s*'hidden'/, 'panel itself must not scroll (overflow hidden)')
  // 标题栏固定（共享标题样式里 flex:0 0 auto）
  assert.match(sharedStyles, /const SECTION_HEADING_STYLE[\s\S]{0,200}flex:\s*'0 0 auto'/, 'heading style must be fixed (flex:0 0 auto)')
  // 运行中滚动区：flex 1 1 auto + minHeight:0 + overflowY:auto
  assert.match(surfaceBody, /'data-dsh-queue-scroll':\s*'1'[\s\S]{0,220}flex:\s*'1 1 auto'[\s\S]{0,80}minHeight:\s*0[\s\S]{0,80}overflowY:\s*'auto'/, 'running list must be the flex scroll area')
  // 即将执行区块（当前口径）：flex:0 0 auto + minHeight:0 + overflow hidden +
  // maxHeight:min(160px, 35vh, max(50px, calc(100dvh - 186px)))（min 视口安全项，见文件头）。
  assert.match(upcomingBody, /'data-dsh-upcoming':\s*'section'/, 'section hook')
  // 实测修正（2026-12-30，含修复轮 F1/F2）：计划字面的 flex:'0 1 auto' 在 400 行运行中数据下会把 upcoming 按比例压到 28px
  //（列表 7px 不可用）；固定不收缩（0 0 auto）后由运行中区吸收压缩，upcoming 保持到
  // min(160px, 35vh, max(50px, calc(100dvh - 186px))) 上限；下方断言按当前口径锁定。
  assert.match(upcomingBody, /flex:\s*'0 0 auto'/, 'upcoming section must not grow and must not be squeezed by the running list')
  assert.ok(!/flex:\s*'0 1 auto'/.test(upcomingBody), 'flex:0 1 auto collapses the upcoming section under large running data')
  assert.match(upcomingBody, /minHeight:\s*0/, 'flex child must set min-height')
  assert.match(upcomingBody, /overflow:\s*'hidden'/, 'upcoming section must clip its list')
  // 修复轮（F1/F2）：cap 增加视口高度安全项，保证 190px+ 视口下底部触发器不被 panel 裁切且运行中区 >0。
  assert.match(upcomingBody, /maxHeight:\s*'min\(160px, 35vh, max\(50px, calc\(100dvh - 186px\)\)\)'/, 'upcoming section cap = min(160px, 35vh, max(50px, 100dvh-186px))')
  // 即将执行列表：flex 1 1 auto + minHeight 0 + overflowY auto
  assert.match(upcomingBody, /'data-dsh-upcoming-list':\s*'1'[\s\S]{0,200}flex:\s*'1 1 auto'[\s\S]{0,80}minHeight:\s*0[\s\S]{0,80}overflowY:\s*'auto'/, 'upcoming list must scroll internally')
  // 位置：运行中滚动区在即将执行之前（弹窗最下方）
  const runningAt = surfaceBody.indexOf("'data-dsh-queue-scroll'")
  const upcomingAt = surfaceBody.indexOf('createElement(UpcomingSchedules')
  assert.ok(runningAt >= 0 && upcomingAt > runningAt, 'upcoming must sit after the running list, at the bottom of the popover')
  assert.match(surfaceBody, /const runningArea = createElement\(\s*'div'/, 'running area wrapper')
  assert.ok(surfaceBody.indexOf('runningArea') < upcomingAt, 'running area must be rendered before the upcoming section')
})

test('U9g 高度/宽度：75vh、100dvh-32、锚点空间取小；宽度 min(288, max(0, vw-16))；无 320/96/160 硬夹', () => {
  assert.match(surfaceBody, /viewportHeight \* QUEUE_OVERVIEW_MAX_HEIGHT_RATIO/, '75vh term')
  assert.match(surfaceBody, /viewportHeight - QUEUE_OVERVIEW_VIEWPORT_GUTTER/, '100dvh-32px term')
  assert.match(surfaceBody, /anchorSpace/, 'anchor available space term')
  assert.match(surfaceBody, /Math\.min\([\s\S]{0,180}anchorSpace[\s\S]{0,40}\)/, 'maxHeight = min(75vh, dvh-32, anchor space)')
  assert.match(rawSource, /QUEUE_OVERVIEW_MAX_HEIGHT_RATIO\s*=\s*0\.75/, '75vh ratio constant')
  assert.match(rawSource, /QUEUE_OVERVIEW_VIEWPORT_GUTTER\s*=\s*32/, '100dvh-32px gutter constant')
  assert.ok(!/QUEUE_OVERVIEW_MAX_HEIGHT\s*=/.test(rawSource), 'the old 320 max-height cap must be gone')
  assert.ok(!/QUEUE_OVERVIEW_MIN_HEIGHT\s*=/.test(rawSource), 'the old 96 min-height floor must be gone')
  assert.match(surfaceBody, /Math\.min\(QUEUE_OVERVIEW_WIDTH, Math\.max\(0, viewportWidth - QUEUE_OVERVIEW_MARGIN \* 2\)\)/, 'width = min(288, max(0, vw-16))')
  assert.ok(!/Math\.max\(160, viewportWidth/.test(rawSource), 'must not reuse the overflowing Math.max(160, vw-16) clamp')
  // 保留既有壳体视觉：圆角 12、内边距 10、边框、z-index 300、fixed、上下留白
  for (const marker of ['borderRadius: 12', 'padding: 10', "position: 'fixed'", 'zIndex: 300']) {
    assert.ok(surfaceBody.includes(marker), `popover shell must keep ${marker}`)
  }
  assert.match(rawSource, /QUEUE_OVERVIEW_GAP\s*=\s*8/, 'gap constant kept')
  assert.match(rawSource, /QUEUE_OVERVIEW_MARGIN\s*=\s*8/, 'margin constant kept')
  // 修复轮（F3）：翻向阈值必须覆盖新弹窗最小内容高（header 22 + upcoming 160 + margin 6 + 一行 28 + 上下 padding 20 ≈ 236），
  // 取 240；否则锚点上方空间 160–239 时会「向上展开却装不下」而裁切。
  assert.match(rawSource, /QUEUE_OVERVIEW_MIN_ABOVE\s*=\s*240/, 'flip threshold must be 240 (>= new minimum content height)')
  assert.match(surfaceBody, /const openBelow = spaceAbove < QUEUE_OVERVIEW_MIN_ABOVE && spaceBelow > spaceAbove/, 'openBelow decision must use the raised threshold')
})

test('U9h 标题与行共用既有样式令牌；行只有名称+倒计时两列；无点击/按钮/链接', () => {
  // 共享标题样式：12px/600、secondary、同间距；两处都引用它
  assert.match(sharedStyles, /const SECTION_HEADING_STYLE[\s\S]{0,320}fontSize:\s*12[\s\S]{0,80}lineHeight:\s*'18px'[\s\S]{0,80}fontWeight:\s*600/, 'shared heading = 12px/600')
  assert.match(sharedStyles, /const SECTION_HEADING_STYLE[\s\S]{0,240}color:\s*'var\(--dsw-alias-label-secondary/, 'shared heading = secondary token')
  assert.match(sharedStyles, /const SECTION_HEADING_STYLE[\s\S]{0,240}padding:\s*'0 8px 4px'/, 'shared heading = same spacing')
  assert.match(surfaceBody, /style:\s*SECTION_HEADING_STYLE/, 'running heading must use the shared heading style')
  assert.match(upcomingBody, /style:\s*SECTION_HEADING_STYLE/, 'upcoming heading must use the shared heading style')
  assert.match(upcomingBody, /'data-dsh-upcoming-title':\s*'1'/, 'title hook')
  // 行：共享既有行容器/名称/倒计时令牌
  assert.match(sharedStyles, /const ROW_CONTAINER_STYLE[\s\S]{0,260}height:\s*28[\s\S]{0,120}padding:\s*'0 8px'[\s\S]{0,80}borderRadius:\s*8/, 'shared row = 28px/8px radius')
  assert.match(sharedStyles, /const ROW_NAME_STYLE[\s\S]{0,240}flex:\s*'1 1 auto'[\s\S]{0,80}minWidth:\s*0[\s\S]{0,200}whiteSpace:\s*'nowrap'[\s\S]{0,80}overflow:\s*'hidden'[\s\S]{0,80}textOverflow:\s*'ellipsis'/, 'name column ellipsizes')
  assert.match(sharedStyles, /const ROW_COUNTDOWN_STYLE[\s\S]{0,200}flex:\s*'0 0 auto'[\s\S]{0,160}textAlign:\s*'right'[\s\S]{0,120}fontVariantNumeric:\s*'tabular-nums'[\s\S]{0,80}whiteSpace:\s*'nowrap'/, 'countdown column = right aligned tabular-nums nowrap')
  assert.match(surfaceBody, /ROW_CONTAINER_STYLE/, 'running rows reuse the row container style')
  assert.match(upcomingBody, /ROW_CONTAINER_STYLE/, 'upcoming rows reuse the row container style')
  assert.match(upcomingBody, /ROW_NAME_STYLE/, 'upcoming name reuses the name style')
  assert.match(upcomingBody, /ROW_COUNTDOWN_STYLE/, 'upcoming countdown reuses the countdown style')
  // 行钩子齐全
  for (const hook of ['data-dsh-upcoming-row', 'data-dsh-upcoming-due', 'data-dsh-upcoming-countdown', 'data-dsh-upcoming-list', 'data-dsh-upcoming-state']) {
    assert.ok(upcomingBody.includes(hook), `missing DOM hook ${hook}`)
  }
  assert.match(upcomingBody, /'data-dsh-upcoming-row':\s*row\.id/, 'row hook carries the task id')
  assert.match(upcomingBody, /'data-dsh-upcoming-due':/, 'row carries the due timestamp')
  assert.match(upcomingBody, /title:\s*row\.title/, 'name column must expose the full title on hover')
  // 只读：无点击/按钮/链接
  for (const forbidden of ['onClick', 'onMouseDown', 'onPointerDown', '<button', "'button'", 'href:', "'a'"]) {
    assert.ok(!upcomingBody.includes(forbidden), `upcoming rows/section must be non-interactive: found ${forbidden}`)
  }
  // 状态节点 role=status + 高 28（占位样式见 UPCOMING_STATE_STYLE，由 U9i 校验）
  assert.match(upcomingBody, /role:\s*'status'/, 'state node must be role=status')
  // 不新增主题色：新组件体不出现字面 hex 颜色（全部走共享样式令牌 / var()）
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(upcomingBody), 'upcoming view must not introduce literal hex colors')
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(sourceBody), 'schedule data path must not introduce literal colors')
})

test('U9i 状态文案/占位：loading/error/empty 互斥；空/加载/错误占位 28px', () => {
  assert.match(upcomingBody, /loadState === 'loading'/, 'loading branch explicit')
  assert.match(upcomingBody, /loadState === 'error'/, 'error branch explicit')
  assert.match(upcomingBody, /rows\.length === 0/, 'empty branch explicit')
  assert.match(upcomingBody, /'data-dsh-upcoming-state':\s*state/, 'state hook carries loading|error|empty')
  assert.match(upcomingBody, /UPCOMING_LOADING_TEXT/, 'loading copy')
  assert.match(upcomingBody, /UPCOMING_ERROR_TEXT/, 'error copy')
  assert.match(upcomingBody, /UPCOMING_EMPTY_TEXT/, 'empty copy')
  // 状态节点与行同高 28：样式里显式 height: 28 + 不随状态改变占位
  assert.match(rawSource, /const UPCOMING_STATE_STYLE[^=]*=\s*\{[\s\S]{0,240}height:\s*28/, 'state placeholder must be 28px tall')
  assert.match(upcomingBody, /style:\s*UPCOMING_STATE_STYLE/, 'state node must use the fixed 28px placeholder style')
})

test('U9j 构建产物：新文案/钩子/订阅/布局进入浏览器实际加载的 lib/client.js；旧语义仍在', () => {
  assert.ok(rawBundle.length > 0, `missing ${bundlePath} — run npm run build:client first`)
  for (const text of [
    ...COPY,
    'data-dsh-upcoming', 'data-dsh-upcoming-title', 'data-dsh-upcoming-state', 'data-dsh-upcoming-list',
    'data-dsh-upcoming-row', 'data-dsh-upcoming-due', 'data-dsh-upcoming-countdown', 'data-dsh-queue-scroll',
    'schedule/changed', 'connection/reset', 'min(160px, 35vh, max(50px, calc(100dvh - 186px)))', 'QUEUE_OVERVIEW_MAX_HEIGHT_RATIO', 'QUEUE_OVERVIEW_VIEWPORT_GUTTER',
    '运行中会话', '正在读取会话状态…', '会话状态暂不可用', '暂无运行中的会话', 'data-dsh-queue-row',
  ]) {
    assert.ok(rawBundle.includes(text), `bundle missing ${JSON.stringify(text)} — rebuild client`)
  }
  assert.ok(!/remote\.schedule\.(delete|update|create)/.test(rawBundle), 'bundle must not carry schedule write calls')
})
