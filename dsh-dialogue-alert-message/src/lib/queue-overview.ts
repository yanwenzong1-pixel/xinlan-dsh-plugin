/**
 * 「运行中会话队列概览」纯折叠（零依赖叶子，客户端小弹窗与单测共用同一口径）。
 *
 * 输入是客户端**已有**的两个快照（不新增请求、不轮询）：
 *   - 会话：`useSessions` → `SessionListState`（`phase`、`byId[running/displayTitle]`、
 *     `projectionsBySession[].values.inbox`；`inbox['next-turn']` 为排队待下一轮的消息）；
 *   - 工作区：`useWorkspaces` → `WorkspaceSnapshot`（`phase`、`state`、`items[workspaceId/title/path/sessionIds]`）。
 *
 * 口径（与 SPEC「运行中会话队列概览」逐条对应）：
 *   1. 只展示**工作区 `sessionIds` 里** `running === true` 的会话；不属于任何工作区的会话不展示；
 *   2. 排队任务数 = `inbox['next-turn'].length`（`next-step` 是本轮内注入输入，不计入）；
 *   3. 按工作区顺序分组、组内按 `sessionIds` 顺序；跨工作区重复归属只算第一次出现；
 *   4. 空工作区分组不渲染；名称回退：会话 `displayTitle → title → id`，工作区 `title → 路径末段 → workspaceId`；
 *   5. 缺数据源 / 工作区数据源 error ⇒ `error`；任一 `phase === 'pending'` ⇒ `loading`；其余 ⇒ `ready`；
 *      非 `ready` 不产出可能过期的行；
 *   6. 坏数据（缺 byId、坏 inbox、非字符串 id、非布尔 running）一律保守处理，绝不抛错、绝不出现 NaN。
 */

export const QUEUE_OVERVIEW_TITLE = '运行中会话'
export const QUEUE_OVERVIEW_LOADING_TEXT = '正在读取会话状态…'
export const QUEUE_OVERVIEW_ERROR_TEXT = '会话状态暂不可用'
export const QUEUE_OVERVIEW_EMPTY_TEXT = '暂无运行中的会话'
export const QUEUE_OVERVIEW_QUEUED_LABEL = '排队'
/** 排队数为 0 时行尾徽标文案（v0.3.2 用户指令：不要显示「排队 0」）。 */
export const QUEUE_OVERVIEW_RUNNING_LABEL = '运行中'

export type QueueOverviewState = 'loading' | 'error' | 'ready'

export interface QueueOverviewSession {
  readonly sessionId: string
  /** 会话展示名（用于行文本与无障碍标签）。 */
  readonly name: string
  /** 当前排队任务数（`inbox['next-turn'].length`，非负整数）。 */
  readonly queued: number
}

export interface QueueOverviewGroup {
  readonly workspaceId: string
  readonly workspaceName: string
  readonly sessions: readonly QueueOverviewSession[]
}

export interface QueueOverview {
  readonly state: QueueOverviewState
  /** `state !== 'ready'` 时恒为空数组（不展示可能过期的行）。 */
  readonly groups: readonly QueueOverviewGroup[]
  readonly runningCount: number
  readonly queuedCount: number
}

/** 会话摘要里本叶子用到的字段（其余字段允许存在并被忽略）。 */
export interface QueueOverviewSessionSummary {
  readonly running?: unknown
  readonly displayTitle?: unknown
  readonly title?: unknown
  readonly projectionValues?: { readonly inbox?: unknown } | null
}

/** 会话投影 cell（`SessionListState.projectionsBySession[id]`）。 */
export interface QueueOverviewProjectionCell {
  readonly values?: { readonly inbox?: unknown } | null
}

export interface QueueOverviewSessionsSnapshot {
  readonly phase?: 'pending' | 'ready'
  readonly byId?: Readonly<Record<string, QueueOverviewSessionSummary | null | undefined>>
  readonly projectionsBySession?: Readonly<Record<string, QueueOverviewProjectionCell | null | undefined>>
}

export interface QueueOverviewWorkspaceView {
  readonly workspaceId?: unknown
  readonly title?: unknown
  readonly path?: unknown
  readonly sessionIds?: unknown
}

export interface QueueOverviewWorkspacesSnapshot {
  readonly phase?: 'pending' | 'ready'
  readonly state?: 'idle' | 'loading' | 'error'
  readonly items?: readonly unknown[]
}

export interface QueueOverviewSources {
  readonly sessions?: QueueOverviewSessionsSnapshot | null
  readonly workspaces?: QueueOverviewWorkspacesSnapshot | null
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const cleanText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

/** 路径末段（兼容 `/` 与 `\`，忽略末尾分隔符）；取不出返回空串。 */
function baseNameOf(path: unknown): string {
  const text = cleanText(path)
  if (text === '') return ''
  const normalized = text.replace(/[\\/]+$/, '')
  if (normalized === '') return ''
  const parts = normalized.split(/[\\/]/)
  return cleanText(parts[parts.length - 1])
}

/**
 * 从 inbox 投影值读「排队任务数」：只数 `next-turn` 数组长度。
 * 任何非法输入返回 0（绝不 NaN、绝不抛错）。
 */
export function queuedCountOf(inbox: unknown): number {
  if (!isRecord(inbox)) return 0
  const nextTurn = inbox['next-turn']
  return Array.isArray(nextTurn) ? nextTurn.length : 0
}

/**
 * 行尾徽标文案（v0.3.2 用户指令）：`queued > 0` → `排队 N`；`queued === 0`（含非法/负值）→ `运行中`。
 * 非法计数按 0 处理（绝不 NaN/负数）。
 */
export function queuedTextOf(count: unknown): string {
  const numeric = typeof count === 'number' && Number.isFinite(count) && count > 0 ? Math.floor(count) : 0
  return numeric > 0 ? `${QUEUE_OVERVIEW_QUEUED_LABEL} ${numeric}` : QUEUE_OVERVIEW_RUNNING_LABEL
}

/**
 * 把两个已有快照折叠成小弹窗要展示的分组列表。
 * 纯函数：不读写外部状态、不发请求、不订阅；输入对象不会被修改。
 */
export function buildQueueOverview(sources: QueueOverviewSources): QueueOverview {
  const sessionsSource = sources?.sessions
  const workspacesSource = sources?.workspaces
  const empty = (state: QueueOverviewState): QueueOverview => ({
    state, groups: [], runningCount: 0, queuedCount: 0,
  })

  if (!isRecord(sessionsSource) || !isRecord(workspacesSource)) return empty('error')
  if (workspacesSource.state === 'error') return empty('error')
  if (sessionsSource.phase === 'pending' || workspacesSource.phase === 'pending') return empty('loading')

  const byId = isRecord(sessionsSource.byId) ? sessionsSource.byId : {}
  const projections = isRecord(sessionsSource.projectionsBySession) ? sessionsSource.projectionsBySession : {}
  const items = Array.isArray(workspacesSource.items) ? workspacesSource.items : []

  const seen = new Set<string>()
  const groups: QueueOverviewGroup[] = []
  let runningCount = 0
  let queuedCount = 0

  for (const item of items) {
    if (!isRecord(item)) continue
    const workspaceId = cleanText(item.workspaceId)
    if (workspaceId === '') continue
    const workspaceName = cleanText(item.title) || baseNameOf(item.path) || workspaceId
    const sessionIds = Array.isArray(item.sessionIds) ? item.sessionIds : []
    const rows: QueueOverviewSession[] = []

    for (const rawId of sessionIds) {
      if (typeof rawId !== 'string') continue
      const sessionId = rawId.trim()
      if (sessionId === '' || seen.has(sessionId)) continue
      seen.add(sessionId)

      const summary = byId[sessionId]
      if (!isRecord(summary) || summary.running !== true) continue

      const name = cleanText(summary.displayTitle) || cleanText(summary.title) || sessionId
      const cell = projections[sessionId]
      const projectionInbox = isRecord(cell) && isRecord(cell.values) ? cell.values.inbox : undefined
      const summaryInbox = isRecord(summary.projectionValues) ? summary.projectionValues.inbox : undefined
      const queued = queuedCountOf(projectionInbox !== undefined ? projectionInbox : summaryInbox)

      rows.push({ sessionId, name, queued })
      runningCount += 1
      queuedCount += queued
    }

    if (rows.length > 0) groups.push({ workspaceId, workspaceName, sessions: rows })
  }

  return { state: 'ready', groups, runningCount, queuedCount }
}
