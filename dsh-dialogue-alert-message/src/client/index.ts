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
 */
import { createElement, useEffect, useRef, useState } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { statusTextOf } from '../lib/usage-stats.js'
import { COMPACT_ICON_WIDTH_PX, availableForText, shouldCompact } from '../lib/footer-fit.js'
import { replayDecision, REPLAY_MAP_CAP } from '../lib/alarm-replay.js'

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

function DialogueAlertBar({ wide, toggleSidebar }: { wide: boolean; toggleSidebar?: () => void }) {
  const [counts, setCounts] = useState<Counts>({ running: 0, error: 0, completed: 0 })
  const [usage, setUsage] = useState<NonNullable<UsagePayload['data']> | null>(null)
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
  const rootRef = useRef<HTMLDivElement>(null)
  const measureRef = useRef<HTMLSpanElement>(null)
  const [compact, setCompact] = useState(false)
  const text = statusTextOf(usage)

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
      'div',
      {
        ref: rootRef,
        title: `对话运行状态：${text}（同行插件占满底部行，已收起为图标；悬停查看完整数据）`,
        'aria-label': `对话运行状态：${text}`,
        style: {
          flex: '0 0 auto',
          minWidth: 0,
          width: COMPACT_ICON_WIDTH_PX,
          height: 32,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: tone,
          overflow: 'hidden',
        },
      },
      RunningIcon(COMPACT_ICON_WIDTH_PX),
      measureNode,
    )
  }

  // 缺失态占位：首次加载未完成 → 全部 '--'；余额未知/刷新失败 → 仅余额 '--'。
  // 文案由纯函数 statusTextOf 统一给出（单测钉住；v0.2.2 起不再含「当日」）。
  return createElement(
    'div',
    {
      ref: rootRef,
      title: `对话运行状态：${text}`,
      style: {
        flex: '0 0 auto',
        minWidth: 0,
        padding: `6px ${TEXT_PADDING_X}px`,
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
  )
}
