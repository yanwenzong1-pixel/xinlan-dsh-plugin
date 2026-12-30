/**
 * @dsh-external/dsh-dialogue-alert-message — client half.
 * A status bar above the Settings button (`sidebar.footer.action`). Consumes the
 * host push topics over the connection transport (status/usage/alarm) and keeps
 * a 45s HTTP fallback, with a short backoff bootstrap when the first read fails
 * during a host restart; plays short sounds when a dialogue completes; plays
 * interruption alarm sounds from the host's self-contained notification service
 * (host-side gate: total switch / mute-all / level filter / DND already applied;
 * client only plays and acks). The wide bar shows the usage overview via the
 * shared pure formatter: 对话: N，余额: Y.YY元
 * (tabular-nums; '--' while unknown/failed; 「当日: X.XX元」已于 v0.2.2 按要求下屏). The collapsed
 * icon button keeps its original behavior. No other plugin is involved (v0.2.1).
 *
 * v0.3.0「运行中会话队列概览」：点击宽态这一行（全文或紧凑图标）打开小弹窗，
 * 只读列出各工作区下正在运行的会话及排队任务数（useSessions/useWorkspaces 的既有快照，
 * 折叠在零依赖叶子 queue-overview.ts；弹窗只在打开时挂载 ⇒ 关闭时零订阅、零渲染、零拉取）。
 * v0.3.1 交互（用户指令 2026-12-23）：**只有点击 message（触发器）才打开/关闭**；点击其它任何位置
 * 不关闭（弹窗常驻）；Esc 也不关闭；仅当状态栏切到窄轨（触发器消失）时自动关闭。
 * 窄轨（wide=false）仍是「展开侧边栏」按钮，行为不变。
 *
 * v0.4.0（用户 2026-12-30）：弹窗高度改为 min(75vh, 100dvh-32px, 锚点可用空间) 的安全上限，
 * 标题栏固定、运行中列表与最下方新增的只读 upcoming 区块各自内部滚动（panel 自身不滚）；
 * 窄屏宽度改为 min(288, max(0, vw-16))。upcoming 数据只来自可选 Client Remote
 * `ctx.get('remote.schedule')` 的 `.catalog()`（不写 inject、不新增路由/持久化/写操作），
 * 变更通知走 `remote.$on('schedule/changed')` 与 `ctx.on('connection/reset')`（全部可降级）；
 * 仅在弹窗打开时挂载/读取，单一 1s 时钟驱动全部行倒计时，关闭即释放 timer 与订阅。
 */
import { Fragment, createElement, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { statusTextOf } from '../lib/usage-stats.js'
import { COMPACT_ICON_WIDTH_PX, availableForText, shouldCompact } from '../lib/footer-fit.js'
import { replayDecision, REPLAY_MAP_CAP } from '../lib/alarm-replay.js'
import {
  buildQueueOverview,
  queuedTextOf,
  QUEUE_OVERVIEW_TITLE,
  QUEUE_OVERVIEW_LOADING_TEXT,
  QUEUE_OVERVIEW_ERROR_TEXT,
  QUEUE_OVERVIEW_EMPTY_TEXT,
  QUEUE_OVERVIEW_RUNNING_LABEL,
} from '../lib/queue-overview.js'
import {
  buildUpcomingSchedules,
  formatCountdown,
  parseScheduleCatalog,
  UPCOMING_TITLE,
  UPCOMING_LOADING_TEXT,
  UPCOMING_ERROR_TEXT,
  UPCOMING_EMPTY_TEXT,
} from '../lib/upcoming-schedules.js'
import type { QueueOverview } from '../lib/queue-overview.js'

type ClientContext = {
  slots: any
  connection?: any
  /** 可选服务读取：不写进必需 inject，缺失时静默降级。 */
  get?: (name: string) => any
  /** Cordis 事件订阅（connection/reset）；缺失时静默降级。 */
  on?: (event: string, listener: (...args: any[]) => void) => (() => void) | void
}

let connectionService: any
export const inject = ['slots', 'connection']

const STATUS_URL = '/@dsh-external/dsh-dialogue-alert-message/api/status'
const USAGE_URL = '/@dsh-external/dsh-dialogue-alert-message/api/usage'
const ALARM_URL = '/@dsh-external/dsh-dialogue-alert-message/api/alarm'

/** 文本样式：可见文案与「隐藏测量节点」必须逐字一致，量出来的自然宽才可信。 */
const TEXT_FONT_FAMILY = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif'
const TEXT_FONT_SIZE = 12
const TEXT_PADDING_X = 10

interface Counts {
  running: number
  error: number
  completed: number
}

interface LastEvent {
  seq: number
  type: 'completed' | 'error'
  sessionId: string
  time: number
}

interface StatusPayload {
  ok: boolean
  counts: Counts
  lastEvent: LastEvent | null
}

interface UsagePayload {
  ok: boolean
  data?: {
    dialogueCount: number
    todayCost: number
    balance: number | null
    updatedAt: number
  }
}

interface InternalAlarm {
  id: string
  sessionId: string
  kind: string
  level: string
  soundType: string
  volume: number
  durationMs: number
  ts: number
}

/** 音色映射：single 单音 / double 双脉冲 / triple 三连（本地降级发声按等级区分严重度）。 */
const SOUND_PATTERNS: Record<string, number[]> = {
  single: [660],
  double: [880, 660],
  triple: [880, 660, 880],
}

function playTone(frequencies: number[], durationMs: number, volume = 0.18): void {
  try {
    const AudioContextClass = (window as any).AudioContext || (window as any).webkitAudioContext
    if (AudioContextClass === undefined) return
    const context = new AudioContextClass()
    const gain = context.createGain()
    gain.connect(context.destination)
    gain.gain.setValueAtTime(0.0001, context.currentTime)
    gain.gain.exponentialRampToValueAtTime(volume, context.currentTime + 0.02)
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + durationMs / 1000)
    frequencies.forEach((freq, index) => {
      const osc = context.createOscillator()
      osc.type = 'sine'
      osc.frequency.value = freq
      osc.connect(gain)
      const start = context.currentTime + index * (durationMs / frequencies.length / 1000)
      osc.start(start)
      osc.stop(start + durationMs / frequencies.length / 1000)
    })
    setTimeout(() => { void context.close() }, durationMs + 50)
  } catch { /* audio unavailable */ }
}

function playCompleted(): void {
  playTone([880, 1320], 700) // 叮咚
}

function playInternalAlarm(item: InternalAlarm): void {
  const pattern = SOUND_PATTERNS[item.soundType] ?? SOUND_PATTERNS.single
  playTone(pattern, item.durationMs, item.volume)
}

export function apply(ctx: ClientContext): void {
  connectionService = ctx.connection
  // 可选只读 schedule 来源：构造本身不读不订阅；仅弹窗打开时由 upcoming 组件读取/订阅。
  const scheduleSource = createScheduleSource(ctx)
  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action',
    id: 'dsh-dialogue-alert-message',
    order: 10,
  }, (props: any) => createElement(DialogueAlertBar, { ...props, scheduleSource })))
}

/**
 * 弹窗内共享样式令牌（v0.4.0，供「运行中会话」与 upcoming 区块复用，避免两处漂移）：
 *  - SECTION_HEADING_STYLE：两个顶层标题同款（12px/600、secondary、同间距、flex:0 0 auto 固定）；
 *  - ROW_CONTAINER_STYLE / ROW_NAME_STYLE：两类列表行共用（高 28、左右 8、圆角 8、gap 8、12px/18px）；
 *  - ROW_COUNTDOWN_STYLE：upcoming 倒计时右列（右对齐、tabular-nums、不折行）；
 *  - UPCOMING_STATE_STYLE：upcoming 加载/错误/空态占位（与一行任务同高 28px）。
 * 只使用既有主题 token（--dsw-alias-*），不新增主题色/字体。
 */
const SECTION_HEADING_STYLE: Record<string, unknown> = {
  flex: '0 0 auto',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  padding: '0 8px 4px',
  color: 'var(--dsw-alias-label-secondary, #9AA3B2)',
  fontSize: 12,
  lineHeight: '18px',
  fontWeight: 600,
  whiteSpace: 'nowrap',
}
const ROW_CONTAINER_STYLE: Record<string, unknown> = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  height: 28,
  padding: '0 8px',
  borderRadius: 8,
  minWidth: 0,
}
const ROW_NAME_STYLE: Record<string, unknown> = {
  flex: '1 1 auto',
  minWidth: 0,
  color: 'var(--dsw-alias-label-primary, #E6E9EF)',
  fontSize: 12,
  lineHeight: '18px',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
}
const ROW_COUNTDOWN_STYLE: Record<string, unknown> = {
  flex: '0 0 auto',
  textAlign: 'right',
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
  color: 'var(--dsw-alias-label-secondary, #9AA3B2)',
  fontSize: 12,
  lineHeight: '18px',
}
const UPCOMING_STATE_STYLE: Record<string, unknown> = {
  display: 'flex',
  alignItems: 'center',
  height: 28,
  padding: '0 8px',
  minWidth: 0,
  color: 'var(--dsw-alias-label-secondary, #9AA3B2)',
  fontSize: 12,
  lineHeight: '18px',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
}

function RunningIcon(size = 18) {
  return createElement(
    'svg',
    {
      width: size,
      height: size,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 2,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': true,
    },
    createElement('path', { d: 'M22 12h-4l-3 9L9 3l-3 9H2' }),
  )
}

/** 队列概览小弹窗的稳定 DOM id（触发器 aria-controls 指向它）。 */
const QUEUE_OVERVIEW_ID = 'dsh-queue-overview'
/** 小弹窗固定宽度（小尺寸；视口更窄时按 16px 边距夹取，且不再有 160 下限导致溢出）。 */
const QUEUE_OVERVIEW_WIDTH = 288
/** 弹窗高度安全上限：75vh（与 100dvh-32px、锚点可用空间三者取小；不再有 320 上限 / 96 下限）。 */
const QUEUE_OVERVIEW_MAX_HEIGHT_RATIO = 0.75
/** 上下安全留白合计：100dvh - 32px。 */
const QUEUE_OVERVIEW_VIEWPORT_GUTTER = 32
const QUEUE_OVERVIEW_GAP = 8
const QUEUE_OVERVIEW_MARGIN = 8
/**
 * 翻向阈值（v0.4.0 修复轮 F3）：锚点上方可用空间小于该值时，若下方更宽裕就改为向下展开。
 * 必须 ≥ 弹窗最小内容高度（标题 22 + upcoming 上限 160 + 区块上边距 6 + 运行中一行 28 + 上下 padding 20
 * + 边框 2 ≈ 238；取 240），否则 160–239px 区间会「向上展开却装不下」而被 panel 的 overflow:hidden 裁切。
 */
const QUEUE_OVERVIEW_MIN_ABOVE = 240

type SnapshotSelectorHook = (selector: (state: any) => any) => any

interface QueueOverviewPopoverProps {
  anchorRef: { current: HTMLElement | null }
  useSessions?: SnapshotSelectorHook
  useWorkspaces?: SnapshotSelectorHook
  scheduleSource?: ScheduleSource
}

interface QueueOverviewSurfaceProps {
  overview: QueueOverview
  anchorRef: { current: HTMLElement | null }
  scheduleSource?: ScheduleSource
}

interface QueueOverviewPlacement {
  left: number
  width: number
  top?: number
  bottom?: number
  maxHeight: number
}

/**
 * 弹窗壳体（portal 到 body，避免被侧栏/底部行裁剪）：定位与 resize/scroll 重算。
 * v0.3.1 起不注册任何 document 级「点击外部/Esc 关闭」监听：弹窗常驻，只有触发器点击能开关它。
 * 自身只读 `overview` 与 refs；不订阅快照、不发请求。
 */
function QueueOverviewSurface({ overview, anchorRef, scheduleSource }: QueueOverviewSurfaceProps) {
  const [position, setPosition] = useState<QueueOverviewPlacement | null>(null)

  useLayoutEffect(() => {
    const update = (): void => {
      const anchor = anchorRef.current
      if (anchor === null) return
      const rect = anchor.getBoundingClientRect()
      const viewportWidth = window.innerWidth
      const viewportHeight = window.innerHeight
      // 窄屏夹紧：min(288, max(0, vw-16))；不再用 Math.max(160, vw-16)（<176px 会溢出）。
      const width = Math.min(QUEUE_OVERVIEW_WIDTH, Math.max(0, viewportWidth - QUEUE_OVERVIEW_MARGIN * 2))
      const left = Math.max(
        QUEUE_OVERVIEW_MARGIN,
        Math.min(rect.left, viewportWidth - width - QUEUE_OVERVIEW_MARGIN),
      )
      const spaceAbove = rect.top - QUEUE_OVERVIEW_GAP - QUEUE_OVERVIEW_MARGIN
      const spaceBelow = viewportHeight - rect.bottom - QUEUE_OVERVIEW_GAP - QUEUE_OVERVIEW_MARGIN
      // 优先向上（底部状态栏的常规位置）；上方实在不够且下方更宽裕时才向下。
      const openBelow = spaceAbove < QUEUE_OVERVIEW_MIN_ABOVE && spaceBelow > spaceAbove
      const anchorSpace = openBelow ? spaceBelow : spaceAbove
      // 安全高度：75vh、100dvh-32px、锚点可用空间三者取小（去掉 320 上限 / 96 下限造成的不可容纳）。
      const maxHeight = Math.max(0, Math.min(
        viewportHeight * QUEUE_OVERVIEW_MAX_HEIGHT_RATIO,
        viewportHeight - QUEUE_OVERVIEW_VIEWPORT_GUTTER,
        anchorSpace,
      ))
      if (openBelow) {
        setPosition({ left, width, top: Math.round(rect.bottom + QUEUE_OVERVIEW_GAP), maxHeight })
      } else {
        setPosition({ left, width, bottom: Math.round(viewportHeight - rect.top + QUEUE_OVERVIEW_GAP), maxHeight })
      }
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [anchorRef])

  const stateStyle: Record<string, unknown> = {
    padding: '10px 8px',
    color: 'var(--dsw-alias-label-secondary, #9AA3B2)',
    fontSize: 12,
    lineHeight: '18px',
    whiteSpace: 'nowrap',
  }
  const stateNode = (state: 'loading' | 'error' | 'empty', text: string) => createElement(
    'div',
    { 'data-dsh-queue-state': state, role: 'status', style: stateStyle },
    text,
  )

  const body = overview.state === 'loading'
    ? stateNode('loading', QUEUE_OVERVIEW_LOADING_TEXT)
    : overview.state === 'error'
      ? stateNode('error', QUEUE_OVERVIEW_ERROR_TEXT)
      : overview.groups.length === 0
        ? stateNode('empty', QUEUE_OVERVIEW_EMPTY_TEXT)
        : createElement(
          'div',
          { 'data-dsh-queue-list': '1' },
          overview.groups.map((group) => createElement(
            'section',
            {
              key: group.workspaceId,
              'data-dsh-queue-group': group.workspaceId,
              style: { minWidth: 0, marginTop: 6 },
            },
            createElement('div', {
              style: {
                padding: '0 8px 2px',
                color: 'var(--dsw-alias-label-secondary, #9AA3B2)',
                fontSize: 11,
                lineHeight: '16px',
                fontWeight: 600,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              },
            }, group.workspaceName),
            group.sessions.map((session) => createElement(
              'div',
              {
                key: session.sessionId,
                'data-dsh-queue-row': session.sessionId,
                'data-dsh-queue-count': session.queued,
                // v0.3.2：排队 0 的徽标是「运行中」，无障碍标签同步分支，不能念成「排队 0 个任务」。
                'aria-label': session.queued > 0
                  ? `${session.name}，排队 ${session.queued} 个任务`
                  : `${session.name}，${QUEUE_OVERVIEW_RUNNING_LABEL}`,
                style: ROW_CONTAINER_STYLE,
              },
              createElement('span', { style: ROW_NAME_STYLE }, session.name),
              createElement('span', {
                style: {
                  flex: '0 0 auto',
                  padding: '1px 8px',
                  borderRadius: 999,
                  border: '1px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.10))',
                  background: 'var(--dsw-alias-bg-layer-2, rgba(255,255,255,0.06))',
                  color: session.queued > 0
                    ? 'var(--dsw-alias-brand-primary, #60A5FA)'
                    : 'var(--dsw-alias-label-secondary, #9AA3B2)',
                  fontSize: 11,
                  lineHeight: '16px',
                  fontVariantNumeric: 'tabular-nums',
                  whiteSpace: 'nowrap',
                },
              }, queuedTextOf(session.queued)),
            )),
          )),
        )

  // 运行中列表滚动区：标题栏固定，列表区吃剩余高度并内部滚动（min-height:0 是 flex 子项可滚动的关键）。
  const runningArea = createElement(
    'div',
    {
      'data-dsh-queue-scroll': '1',
      style: {
        flex: '1 1 auto',
        minHeight: 0,
        overflowY: 'auto',
        minWidth: 0,
      },
    },
    body,
  )

  const fallbackViewportHeight = typeof window === 'undefined' ? 480 : window.innerHeight
  const fallbackMaxHeight = Math.min(
    fallbackViewportHeight * QUEUE_OVERVIEW_MAX_HEIGHT_RATIO,
    fallbackViewportHeight - QUEUE_OVERVIEW_VIEWPORT_GUTTER,
  )
  const panelStyle: Record<string, unknown> = {
    position: 'fixed',
    zIndex: 300,
    left: position === null ? QUEUE_OVERVIEW_MARGIN : position.left,
    width: position === null ? QUEUE_OVERVIEW_WIDTH : position.width,
    ...(position?.top !== undefined ? { top: position.top } : {}),
    ...(position?.bottom !== undefined ? { bottom: position.bottom } : {}),
    maxHeight: position === null ? fallbackMaxHeight : position.maxHeight,
    // panel 自身不滚动：flex column + overflow hidden；滚动只发生在内部两个列表区。
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    boxSizing: 'border-box',
    padding: 10,
    borderRadius: 12,
    border: '1px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.10))',
    background: 'var(--dsw-alias-bg-overlay, #1F2229)',
    boxShadow: '0 12px 32px rgba(0, 0, 0, 0.32)',
    color: 'var(--dsw-alias-label-primary, #E6E9EF)',
    fontFamily: TEXT_FONT_FAMILY,
    fontSize: 12,
    lineHeight: '18px',
  }

  return createPortal(
    createElement(
      'div',
      {
        id: QUEUE_OVERVIEW_ID,
        role: 'dialog',
        'aria-label': '运行中会话队列概览',
        'data-dsh-queue-overview': 'panel',
        style: panelStyle,
      },
      createElement(
        'div',
        { style: SECTION_HEADING_STYLE },
        createElement('span', null, QUEUE_OVERVIEW_TITLE),
      ),
      createElement('span', {
        'aria-live': 'polite',
        style: {
          position: 'absolute',
          width: 1,
          height: 1,
          margin: -1,
          padding: 0,
          overflow: 'hidden',
          clip: 'rect(0, 0, 0, 0)',
          whiteSpace: 'nowrap',
          border: 0,
        },
      }, `${QUEUE_OVERVIEW_TITLE}：${overview.runningCount} 个会话，${overview.queuedCount} 个排队任务`),
      runningArea,
      createElement(UpcomingSchedules, { source: scheduleSource }),
    ),
    document.body,
  )
}

/** 订阅版：仅在弹窗打开时挂载，从 DSH 全局标准 props 的 hooks 读两个既有快照。 */
function QueueOverviewLive(props: QueueOverviewPopoverProps) {
  const { anchorRef, scheduleSource } = props
  const useSessions = props.useSessions as SnapshotSelectorHook
  const useWorkspaces = props.useWorkspaces as SnapshotSelectorHook
  const sessions = useSessions((state: any) => state)
  const workspaces = useWorkspaces((state: any) => state)
  const overview = useMemo(() => buildQueueOverview({ sessions, workspaces }), [sessions, workspaces])
  return createElement(QueueOverviewSurface, { overview, anchorRef, scheduleSource })
}

/** 守卫：非 DSH 测试壳缺少 hooks 时落 error 态（不崩），不改变 DSH 正常路径。 */
function QueueOverviewPopover(props: QueueOverviewPopoverProps) {
  const { anchorRef, useSessions, useWorkspaces, scheduleSource } = props
  const hooksReady = typeof useSessions === 'function' && typeof useWorkspaces === 'function'
  if (!hooksReady) {
    return createElement(QueueOverviewSurface, {
      overview: buildQueueOverview({}),
      anchorRef,
      scheduleSource,
    })
  }
  return createElement(QueueOverviewLive, props)
}

function DialogueAlertBar({ wide, toggleSidebar, useSessions, useWorkspaces, scheduleSource }: {
  wide: boolean
  toggleSidebar?: () => void
  useSessions?: SnapshotSelectorHook
  useWorkspaces?: SnapshotSelectorHook
  scheduleSource?: ScheduleSource
}) {
  const [counts, setCounts] = useState<Counts>({ running: 0, error: 0, completed: 0 })
  const [usage, setUsage] = useState<NonNullable<UsagePayload['data']> | null>(null)
  const [overviewOpen, setOverviewOpen] = useState(false)
  const lastSeqRef = useRef(0)
  // 同一报警（id）播放计数：最多连续播放 3 次（防 ack 失败/多轮询导致无限循环）。
  const replayCountRef = useRef(new Map<string, number>())

  useEffect(() => {
    let stop = false
    const disposers: Array<() => void> = []
    let fallbackTimer: ReturnType<typeof setInterval> | undefined

    const applyStatus = (body: StatusPayload): void => {
      if (!body.ok) return
      setCounts(body.counts)
      const event = body.lastEvent
      if (event && event.seq > lastSeqRef.current) {
        lastSeqRef.current = event.seq
        if (event.type === 'completed') playCompleted()
      }
    }
    const applyUsage = (body: UsagePayload): void => {
      if (body.ok && body.data) setUsage(body.data)
    }
    const applyAlarm = (body: { ok: boolean; items: InternalAlarm[] }): void => {
      if (!body.ok || !Array.isArray(body.items) || body.items.length === 0) return
      const toPlay: InternalAlarm[] = []
      for (const item of body.items) {
        const prev = replayCountRef.current.get(item.id) ?? 0
        const decision = replayDecision(prev)
        replayCountRef.current.set(item.id, decision.next)
        if (decision.play) toPlay.push(item)
      }
      if (replayCountRef.current.size > REPLAY_MAP_CAP) replayCountRef.current.clear()
      for (const item of toPlay) playInternalAlarm(item)
      const ids = body.items.map((i) => i.id).filter((v): v is string => typeof v === 'string' && v !== '')
      if (ids.length > 0) {
        void fetch(`${ALARM_URL}/ack`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ids }),
        }).catch(() => { /* ack 失败：客户端 3 次封顶兜底 */ })
      }
    }
    const fetchFallback = async (): Promise<boolean> => {
      if (stop) return false
      try {
        const [statusRes, usageRes, alarmRes] = await Promise.allSettled([
          fetch(STATUS_URL), fetch(USAGE_URL), fetch(ALARM_URL),
        ])
        let applied = false
        if (statusRes.status === 'fulfilled') {
          try { applyStatus(await statusRes.value.json() as StatusPayload); applied = true } catch { /* 非 JSON：宿主重启中 */ }
        }
        if (usageRes.status === 'fulfilled') {
          try { applyUsage(await usageRes.value.json() as UsagePayload); applied = true } catch { /* 非 JSON：宿主重启中 */ }
        }
        if (alarmRes.status === 'fulfilled') {
          try { applyAlarm(await alarmRes.value.json() as { ok: boolean; items: InternalAlarm[] }) } catch { /* 非 JSON：宿主重启中 */ }
        }
        return applied
      } catch { return false }
    }
    const subscribePush = (topic: string, handler: (payload: unknown) => void): void => {
      const subscribe = connectionService?.subscribe
      if (typeof subscribe !== 'function') return
      try {
        const dispose = subscribe.call(connectionService, topic, {
          event: (payload: unknown) => { handler(payload) },
          snapshot: () => { void fetchFallback() },
          onUnavailable: () => { void fetchFallback() },
        }, { since: 0 })
        if (typeof dispose === 'function') disposers.push(dispose)
      } catch { /* fallback poll below */ }
    }

    const base = 'dsh-dialogue-alert-message'
    subscribePush(`${base}/status`, (payload) => applyStatus(payload as StatusPayload))
    subscribePush(`${base}/usage`, (payload) => applyUsage(payload as UsagePayload))
    subscribePush(`${base}/alarm`, (payload) => applyAlarm(payload as { ok: boolean; items: InternalAlarm[] }))
    // 首拉失败（宿主重启/路由晚就绪）时按 0/1/3/10s 退避重试：
    // 不让状态栏停在「--」直到 45s 兜底，宿主恢复后数字尽快回来。
    const bootstrapPoll = async (): Promise<void> => {
      for (const delay of [0, 1_000, 3_000, 10_000]) {
        if (stop) return
        if (delay > 0) await new Promise<void>((resolve) => { setTimeout(resolve, delay) })
        if (stop) return
        if (await fetchFallback()) return
      }
    }
    void bootstrapPoll()
    // 低频兜底：WS 不可用/降级时 45s 一次；WS 正常时也仅 45s 一次 HTTP。
    fallbackTimer = setInterval(() => { void fetchFallback() }, 45_000)
    return () => {
      stop = true
      if (fallbackTimer !== undefined) clearInterval(fallbackTimer)
      for (const dispose of disposers) { try { dispose() } catch { /* ignore */ } }
    }
  }, [])

  // 底部动作行是**共享的一行 flex**：DSH 内置 Cordis 行根节点 `flex:0 0 auto; width:100%`
  // 会占满整行（2026-10-13 真机实测：行 256px、Cordis 层 256px、本插件被压成 clientWidth 20 /
  // scrollWidth 169）。这里实测「本插件可用宽度 vs 文案所需宽度」，装不下就降级成紧凑图标
  // （完整文案进 title 悬停可见），空间回来后自动恢复；判定在纯函数 shouldCompact（有单测）。
  const rootRef = useRef<HTMLButtonElement>(null)
  const measureRef = useRef<HTMLSpanElement>(null)
  const [compact, setCompact] = useState(false)
  const text = statusTextOf(usage)

  // 只有触发器消失（切到窄轨 = 侧栏折叠）时才被动关闭；回到宽态不自动重开（用户没有再次点击）。
  useEffect(() => { if (!wide) setOverviewOpen(false) }, [wide])

  useEffect(() => {
    if (!wide) return
    // 两个坑（真机踩到，2026-10-14）：
    // ① 直接父节点是 slot 的 `display: contents` 包装层（clientWidth 恒 0）⇒ 必须向上找真正有盒子的行；
    // ② 同一个 slot 的**所有占位者**都塞在同一个 `display: contents` 容器里 ⇒ 算「被占用宽度」时
    //    必须把 contents 后代展平成 flex 项，否则会把同行的 Cordis 行整块漏算，误判成"有空间"。
    const rowOf = (el: HTMLElement | null): HTMLElement | null => {
      let cur = el?.parentElement ?? null
      while (cur) {
        if (getComputedStyle(cur).display !== 'contents') return cur
        cur = cur.parentElement
      }
      return null
    }
    const flexItemsOf = (row: HTMLElement): HTMLElement[] => {
      const out: HTMLElement[] = []
      const walk = (el: HTMLElement): void => {
        for (const child of Array.from(el.children) as HTMLElement[]) {
          if (getComputedStyle(child).display === 'contents') walk(child)
          else out.push(child)
        }
      }
      walk(row)
      return out
    }
    const decide = (): void => {
      const root = rootRef.current
      const row = rowOf(root)
      if (!root || !row) return
      const required = (measureRef.current?.offsetWidth ?? 0) + TEXT_PADDING_X * 2
      let used = 0
      for (const item of flexItemsOf(row)) {
        if (item !== root) used += item.offsetWidth
      }
      const free = availableForText(row.clientWidth, used)
      setCompact((prev) => shouldCompact({ free, required, wasCompact: prev }))
    }
    decide()
    const observer = new ResizeObserver(decide)
    const row = rowOf(rootRef.current)
    if (row) {
      observer.observe(row)
      for (const item of flexItemsOf(row)) observer.observe(item)
    }
    return () => { observer.disconnect() }
  }, [wide, text])

  // 弹窗只在打开时挂载：关闭态这里只是 null，不订阅快照、不渲染、不拉取。
  const overviewLayer = overviewOpen
    ? createElement(QueueOverviewPopover, {
      anchorRef: rootRef,
      useSessions,
      useWorkspaces,
      scheduleSource,
    })
    : null

  if (!wide) {
    return createElement(
      'button',
      {
        type: 'button',
        title: '对话运行状态：运行中，点击展开侧边栏',
        onClick: () => { if (toggleSidebar) toggleSidebar() },
        style: {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: '100%',
          height: 32,
          padding: 0,
          border: 'none',
          background: 'transparent',
          color: 'var(--al-text, #E6E9EF)',
          cursor: 'pointer',
        },
      },
      RunningIcon(),
    )
  }

  // 隐藏测量节点：始终渲染，给出文案自然宽（不受当前是否已被挤压影响）。
  const measureNode = createElement('span', {
    ref: measureRef,
    'aria-hidden': true,
    style: {
      position: 'absolute',
      left: '-99999px',
      top: 0,
      visibility: 'hidden',
      whiteSpace: 'nowrap',
      fontSize: TEXT_FONT_SIZE,
      fontFamily: TEXT_FONT_FAMILY,
      fontVariantNumeric: 'tabular-nums',
    },
  }, text)

  // 空间不足：降级为紧凑图标（可完全落在侧栏右内侧，不被裁切），完整数据放 title。
  if (compact) {
    const tone = counts.error > 0 ? '#F87171' : counts.running > 0 ? '#60A5FA' : 'var(--al-text2, #9AA3B2)'
    return createElement(
      Fragment,
      null,
      createElement(
        'button',
        {
          type: 'button',
          ref: rootRef,
          'data-dsh-queue-overview-trigger': '1',
          'aria-haspopup': 'dialog',
          'aria-expanded': overviewOpen,
          'aria-controls': overviewOpen ? QUEUE_OVERVIEW_ID : undefined,
          title: overviewOpen
            ? undefined
            : `对话运行状态：${text}（同行插件占满底部行，已收起为图标；点击查看运行中会话队列）`,
          'aria-label': `对话运行状态：${text}`,
          onClick: () => { setOverviewOpen((prev) => !prev) },
          style: {
            flex: '0 0 auto',
            minWidth: 0,
            width: COMPACT_ICON_WIDTH_PX,
            height: 32,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 0,
            border: 'none',
            background: 'transparent',
            color: tone,
            cursor: 'pointer',
            overflow: 'hidden',
          },
        },
        RunningIcon(COMPACT_ICON_WIDTH_PX),
        measureNode,
      ),
      overviewLayer,
    )
  }

  // 缺失态占位：首次加载未完成 → 全部 '--'；余额未知/刷新失败 → 仅余额 '--'。
  // 文案由纯函数 statusTextOf 统一给出（单测钉住；v0.2.2 起不再含「当日」）。
  // 宽态这一行本身就是「运行中会话队列概览」的触发器（按钮语义；打开时去掉原生 title，避免 hover 提示盖住弹窗）。
  return createElement(
    Fragment,
    null,
    createElement(
      'button',
      {
        type: 'button',
        ref: rootRef,
        'data-dsh-queue-overview-trigger': '1',
        'aria-haspopup': 'dialog',
        'aria-expanded': overviewOpen,
        'aria-controls': overviewOpen ? QUEUE_OVERVIEW_ID : undefined,
        title: overviewOpen
          ? undefined
          : `对话运行状态：${text}（点击查看运行中会话队列）`,
        onClick: () => { setOverviewOpen((prev) => !prev) },
        style: {
          flex: '0 0 auto',
          minWidth: 0,
          padding: `6px ${TEXT_PADDING_X}px`,
          border: 'none',
          background: 'transparent',
          cursor: 'pointer',
          textAlign: 'left',
          fontSize: TEXT_FONT_SIZE,
          lineHeight: '18px',
          color: 'var(--al-text2, #9AA3B2)',
          fontFamily: TEXT_FONT_FAMILY,
          fontVariantNumeric: 'tabular-nums',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        },
      },
      text,
      measureNode,
    ),
    overviewLayer,
  )
}

type ScheduleReadResult =
  | { readonly status: 'ok'; readonly entries: readonly unknown[] }
  | { readonly status: 'error' }
  | { readonly status: 'absent' }

/** 只读定时任务来源（可选增强；缺失/异常一律降级，不阻断既有功能，不写会话/存储）。 */
interface ScheduleSource {
  read(): Promise<ScheduleReadResult>
  subscribe(onChange: () => void): () => void
}

/**
 * 惰性构造只读 schedule 来源：
 *  - 读取：`ctx.get('remote.schedule')` 可选读取（不写 inject）→ `.catalog()` 只读 → 纯函数叶子解析；
 *    服务缺失/无 catalog → absent；抛错/`ok:false`/value 非数组 → error；
 *  - 订阅：`ctx.get('remote')?.$on('schedule/changed', cb)` 与 `ctx.on('connection/reset', cb)`，全部 try/catch。
 * 这里不调用 schedule 的 delete/update/create，也不新增 HTTP/推送/持久化。
 */
function createScheduleSource(ctx: ClientContext): ScheduleSource {
  const read = async (): Promise<ScheduleReadResult> => {
    let service: any
    try {
      service = typeof ctx.get === 'function' ? ctx.get('remote.schedule') : undefined
    } catch {
      return { status: 'absent' }
    }
    if (!service || typeof service.catalog !== 'function') return { status: 'absent' }
    try {
      const parsed = parseScheduleCatalog(await service.catalog())
      if (!parsed.ok) return { status: 'error' }
      return { status: 'ok', entries: parsed.entries }
    } catch {
      return { status: 'error' }
    }
  }
  const subscribe = (onChange: () => void): (() => void) => {
    const disposers: Array<() => void> = []
    try {
      const remote: any = typeof ctx.get === 'function' ? ctx.get('remote') : undefined
      if (remote && typeof remote.$on === 'function') {
        const off = remote.$on('schedule/changed', onChange)
        if (typeof off === 'function') disposers.push(off)
      }
    } catch { /* optional: degrade silently */ }
    try {
      if (typeof ctx.on === 'function') {
        const off = ctx.on('connection/reset', onChange)
        if (typeof off === 'function') disposers.push(off)
      }
    } catch { /* optional: degrade silently */ }
    return () => {
      for (const dispose of disposers) { try { dispose() } catch { /* ignore */ } }
    }
  }
  return { read, subscribe }
}

type UpcomingLoadState = 'loading' | 'error' | 'ready'

interface UpcomingSchedulesProps {
  source?: ScheduleSource
}

/**
 * 弹窗最下方的只读 upcoming 区块（「运行中会话」列表之后）。
 * 仅在弹窗打开时挂载 ⇒ 关闭即卸载：释放唯一 1s 时钟与两个订阅、不再读取。
 * 首次读取前显示 loading；刷新保留旧快照（不闪 loading）；absent → 空态；error → 区块内错误态；
 * 全部行共享同一 `now`（单一 1s 时钟），到期行由纯函数按最新 now 过滤；客户端不执行任何动作。
 */
function UpcomingSchedules({ source }: UpcomingSchedulesProps) {
  const [loadState, setLoadState] = useState<UpcomingLoadState>('loading')
  const [entries, setEntries] = useState<readonly unknown[]>([])
  const [now, setNow] = useState<number>(() => Date.now())

  useEffect(() => {
    let disposed = false
    let requestSeq = 0
    const read = (): void => {
      if (source === undefined) {
        requestSeq += 1
        setLoadState('ready')
        setEntries([])
        return
      }
      const seq = ++requestSeq
      void source.read().then((result) => {
        if (disposed || seq !== requestSeq) return
        if (result.status === 'absent') {
          setLoadState('ready')
          setEntries([])
          return
        }
        if (result.status === 'error') {
          setLoadState('error')
          return
        }
        setLoadState('ready')
        setEntries(result.entries)
      }).catch(() => {
        if (disposed || seq !== requestSeq) return
        setLoadState('error')
      })
    }
    const unsubscribe = source === undefined ? undefined : source.subscribe(read)
    read()
    const timer = setInterval(() => { setNow(Date.now()) }, 1000)
    return () => {
      disposed = true
      if (timer !== undefined) clearInterval(timer)
      if (unsubscribe !== undefined) {
        try { unsubscribe() } catch { /* ignore */ }
      }
    }
  }, [source])

  const rows = useMemo(() => buildUpcomingSchedules({ entries, now }), [entries, now])
  const stateNode = (state: 'loading' | 'error' | 'empty', text: string) => createElement(
    'div',
    { 'data-dsh-upcoming-state': state, role: 'status', style: UPCOMING_STATE_STYLE },
    text,
  )
  const body = loadState === 'loading'
    ? stateNode('loading', UPCOMING_LOADING_TEXT)
    : loadState === 'error'
      ? stateNode('error', UPCOMING_ERROR_TEXT)
      : rows.length === 0
        ? stateNode('empty', UPCOMING_EMPTY_TEXT)
        : createElement(
          'div',
          {
            'data-dsh-upcoming-list': '1',
            style: {
              flex: '1 1 auto',
              minHeight: 0,
              overflowY: 'auto',
              minWidth: 0,
            },
          },
          rows.map((row) => createElement(
            'div',
            {
              key: row.id,
              'data-dsh-upcoming-row': row.id,
              // 规范 ISO 时间（由 parsed dueAt 还原），稳定可比较
              'data-dsh-upcoming-due': new Date(row.dueAt).toISOString(),
              style: ROW_CONTAINER_STYLE,
            },
            createElement('span', { title: row.title, style: ROW_NAME_STYLE }, row.title),
            createElement('span', {
              'data-dsh-upcoming-countdown': '1',
              style: ROW_COUNTDOWN_STYLE,
            }, formatCountdown(row.dueAt - now)),
          )),
        )

  return createElement(
    'section',
    {
      'data-dsh-upcoming': 'section',
      style: {
        display: 'flex',
        flexDirection: 'column',
        // 注意：这里不能用可收缩的 flex-basis:auto 写法（shrink=1）—— 运行中列表的 flex-basis 是巨大内容高，
        // 两个子项都 shrink 时 upcoming 会按比例被压到只剩标题（实测 28px / 列表 7px）；固定不收缩由运行中区
        // 吸收压缩，内容少时仍按行增长至 max-height 上限。
        flex: '0 0 auto',
        minHeight: 0,
        minWidth: 0,
        // 区块上限（修复轮 F1/F2）：160px、35vh 之外再加视口高度安全项。
        // max(50px, 100dvh-186px)：50 = 标题 22 + 一行/空态 28；186 = 视口预算 —— 底部触发器下保证：
        // 视口 ≥190px 时 panel 不被裁切（panel 高 = vh-88，内容 = 标题22 + 区块(≤vh-186) + 6 + padding20 + 边框2 ≤ vh-88），
        // 且运行中列表仍得到 >0 的高度（vh=190 → 约 2px；200 → 约 12px；240 → 约 48px；300 → 约 57px）；
        // 视口 ≥400px 时与旧上限一致（400 → 140；≥457 → 160）。
        maxHeight: 'min(160px, 35vh, max(50px, calc(100dvh - 186px)))',
        overflow: 'hidden',
        marginTop: 6,
      },
    },
    createElement(
      'div',
      { 'data-dsh-upcoming-title': '1', style: SECTION_HEADING_STYLE },
      createElement('span', null, UPCOMING_TITLE),
    ),
    body,
  )
}
