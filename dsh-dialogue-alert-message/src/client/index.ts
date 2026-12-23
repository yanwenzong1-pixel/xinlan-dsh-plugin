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
 * 窄轨（wide=false）仍是「展开侧边栏」按钮，行为不变。
 */
import { Fragment, createElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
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
} from '../lib/queue-overview.js'
import type { QueueOverview } from '../lib/queue-overview.js'

type ClientContext = {
  slots: any
  connection?: any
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
  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action',
    id: 'dsh-dialogue-alert-message',
    order: 10,
  }, DialogueAlertBar))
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
/** 小弹窗固定宽度（小尺寸；视口更窄时按 16px 边距夹取）。 */
const QUEUE_OVERVIEW_WIDTH = 288
const QUEUE_OVERVIEW_MAX_HEIGHT = 320
const QUEUE_OVERVIEW_MIN_HEIGHT = 96
const QUEUE_OVERVIEW_GAP = 8
const QUEUE_OVERVIEW_MARGIN = 8
const QUEUE_OVERVIEW_MIN_ABOVE = 160

type SnapshotSelectorHook = (selector: (state: any) => any) => any

interface QueueOverviewPopoverProps {
  anchorRef: { current: HTMLElement | null }
  onClose: (restoreFocus?: boolean) => void
  useSessions?: SnapshotSelectorHook
  useWorkspaces?: SnapshotSelectorHook
}

interface QueueOverviewSurfaceProps {
  overview: QueueOverview
  anchorRef: { current: HTMLElement | null }
  onClose: (restoreFocus?: boolean) => void
}

interface QueueOverviewPlacement {
  left: number
  width: number
  top?: number
  bottom?: number
  maxHeight: number
}

/**
 * 弹窗壳体（portal 到 body，避免被侧栏/底部行裁剪）：定位、外部点击、Esc、resize 重算。
 * 自身只读 `overview` 与 refs；不订阅快照、不发请求。
 */
function QueueOverviewSurface({ overview, anchorRef, onClose }: QueueOverviewSurfaceProps) {
  const panelRef = useRef<HTMLDivElement | null>(null)
  const [position, setPosition] = useState<QueueOverviewPlacement | null>(null)

  useLayoutEffect(() => {
    const update = (): void => {
      const anchor = anchorRef.current
      if (anchor === null) return
      const rect = anchor.getBoundingClientRect()
      const viewportWidth = window.innerWidth
      const viewportHeight = window.innerHeight
      const width = Math.min(QUEUE_OVERVIEW_WIDTH, Math.max(160, viewportWidth - QUEUE_OVERVIEW_MARGIN * 2))
      const left = Math.max(
        QUEUE_OVERVIEW_MARGIN,
        Math.min(rect.left, viewportWidth - width - QUEUE_OVERVIEW_MARGIN),
      )
      const spaceAbove = rect.top - QUEUE_OVERVIEW_GAP - QUEUE_OVERVIEW_MARGIN
      const spaceBelow = viewportHeight - rect.bottom - QUEUE_OVERVIEW_GAP - QUEUE_OVERVIEW_MARGIN
      // 优先向上（底部状态栏的常规位置）；上方实在不够且下方更宽裕时才向下。
      const openBelow = spaceAbove < QUEUE_OVERVIEW_MIN_ABOVE && spaceBelow > spaceAbove
      const maxHeight = Math.min(
        QUEUE_OVERVIEW_MAX_HEIGHT,
        Math.max(QUEUE_OVERVIEW_MIN_HEIGHT, openBelow ? spaceBelow : spaceAbove),
      )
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

  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null
      if (target === null) return
      // 点击弹窗内部不关闭；点击触发器交给它的 click 切换（避免 pointerdown 先关、click 又开）。
      if (panelRef.current?.contains(target) === true) return
      if (anchorRef.current?.contains(target) === true) return
      onClose()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => { document.removeEventListener('pointerdown', onPointerDown, true) }
  }, [anchorRef, onClose])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose(true)
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => { document.removeEventListener('keydown', onKeyDown, true) }
  }, [onClose])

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
                'aria-label': `${session.name}，排队 ${session.queued} 个任务`,
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  height: 28,
                  padding: '0 8px',
                  borderRadius: 8,
                  minWidth: 0,
                },
              },
              createElement('span', {
                style: {
                  flex: '1 1 auto',
                  minWidth: 0,
                  color: 'var(--dsw-alias-label-primary, #E6E9EF)',
                  fontSize: 12,
                  lineHeight: '18px',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                },
              }, session.name),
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

  const panelStyle: Record<string, unknown> = {
    position: 'fixed',
    zIndex: 300,
    left: position === null ? QUEUE_OVERVIEW_MARGIN : position.left,
    width: position === null ? QUEUE_OVERVIEW_WIDTH : position.width,
    ...(position?.top !== undefined ? { top: position.top } : {}),
    ...(position?.bottom !== undefined ? { bottom: position.bottom } : {}),
    maxHeight: position === null ? QUEUE_OVERVIEW_MAX_HEIGHT : position.maxHeight,
    overflowY: 'auto',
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
        ref: panelRef,
        id: QUEUE_OVERVIEW_ID,
        role: 'dialog',
        'aria-label': '运行中会话队列概览',
        'data-dsh-queue-overview': 'panel',
        style: panelStyle,
      },
      createElement(
        'div',
        {
          style: {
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
          },
        },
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
      body,
    ),
    document.body,
  )
}

/** 订阅版：仅在弹窗打开时挂载，从 DSH 全局标准 props 的 hooks 读两个既有快照。 */
function QueueOverviewLive(props: QueueOverviewPopoverProps) {
  const { anchorRef, onClose } = props
  const useSessions = props.useSessions as SnapshotSelectorHook
  const useWorkspaces = props.useWorkspaces as SnapshotSelectorHook
  const sessions = useSessions((state: any) => state)
  const workspaces = useWorkspaces((state: any) => state)
  const overview = useMemo(() => buildQueueOverview({ sessions, workspaces }), [sessions, workspaces])
  return createElement(QueueOverviewSurface, { overview, anchorRef, onClose })
}

/** 守卫：非 DSH 测试壳缺少 hooks 时落 error 态（不崩），不改变 DSH 正常路径。 */
function QueueOverviewPopover(props: QueueOverviewPopoverProps) {
  const { anchorRef, onClose, useSessions, useWorkspaces } = props
  const hooksReady = typeof useSessions === 'function' && typeof useWorkspaces === 'function'
  if (!hooksReady) {
    return createElement(QueueOverviewSurface, {
      overview: buildQueueOverview({}),
      anchorRef,
      onClose,
    })
  }
  return createElement(QueueOverviewLive, props)
}

function DialogueAlertBar({ wide, toggleSidebar, useSessions, useWorkspaces }: {
  wide: boolean
  toggleSidebar?: () => void
  useSessions?: SnapshotSelectorHook
  useWorkspaces?: SnapshotSelectorHook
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
  const closeOverview = useCallback((restoreFocus?: boolean): void => {
    setOverviewOpen(false)
    if (restoreFocus === true) rootRef.current?.focus()
  }, [])

  // 折叠到窄轨就关闭弹窗：回到宽态时不自动重开（用户没有再次点击）。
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
      onClose: closeOverview,
      useSessions,
      useWorkspaces,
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
