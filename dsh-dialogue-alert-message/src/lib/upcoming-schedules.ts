/**
 * 「即将执行」纯折叠（零依赖叶子，客户端弹窗与单测共用同一口径）。
 *
 * 输入是 Client Remote `remote.schedule.catalog()` 的只读返回值（跨会话的全部定时任务）：
 * 每个条目含 `id`、`kind`、`title`、`scheduledAt`（下一次触发的绝对 UTC 时间，周期任务为下一次
 * occurrence）、`status: 'active' | 'inactive'`、`sessionId`、`lastDelivery?`。
 *
 * 口径（用户 2026-12-30 已确认，与 SPEC 逐条对应）：
 *   1. 全部定时任务类型（一次性 + 周期的下一次 scheduledAt）一视同仁，不按 `kind` 过滤；
 *   2. 只纳入 `status === 'active'`、`dueAt > now`、`dueAt - now <= 600000`（10 分钟）；
 *      已到期/禁用/取消/删除不显示；
 *   3. 按 `dueAt` 升序 → `title` 升序 → `id` 升序（码点比较，确定性、与 locale 无关）；
 *   4. 倒计时：向上取整到秒，`mm:ss`；非正/非法 → `00:00`；
 *   5. 坏数据一律保守跳过（非对象/缺 id/空 id/非字符串 id/坏 scheduledAt），不抛错、不出现 NaN；
 *      `title` 非字符串或 trim 后为空 → 回退 `id`；重复 `id` 只保留首个字段合法条目；
 *   6. `scheduledAt` 直接 `Date.parse`（RFC3339 绝对时间），不推断时区。
 */

export const UPCOMING_TITLE = '即将执行'
export const UPCOMING_EMPTY_TEXT = '暂无 10 分钟内即将执行的任务'
export const UPCOMING_LOADING_TEXT = '正在读取定时任务…'
export const UPCOMING_ERROR_TEXT = '定时任务暂不可用'
export const UPCOMING_WINDOW_MS = 600000

export interface UpcomingSchedule {
  readonly id: string
  readonly title: string
  /** 下一次触发的绝对毫秒时间戳（UTC，`Date.parse(scheduledAt)`）。 */
  readonly dueAt: number
}

/** `parseScheduleCatalog` 的结果：只有 `ok:true` 时才有 `entries`。 */
export type ScheduleCatalogParse =
  | { readonly ok: true; readonly entries: readonly unknown[] }
  | { readonly ok: false }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const cleanText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

/** 确定性字符串比较（UTF-16 码点），不随运行环境 locale 漂移。 */
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/**
 * 过滤 + 排序 + 去重。纯函数：不改输入、不发请求、不订阅。
 * 任何非法输入（含 `now` 非有限数、`entries` 非数组）都返回空数组。
 */
export function buildUpcomingSchedules(sources: unknown): UpcomingSchedule[] {
  if (!isRecord(sources)) return []
  const now = sources.now
  if (typeof now !== 'number' || !Number.isFinite(now)) return []
  const entries = sources.entries
  if (!Array.isArray(entries)) return []

  const seen = new Set<string>()
  const rows: UpcomingSchedule[] = []
  for (const raw of entries) {
    if (!isRecord(raw)) continue
    const id = cleanText(raw.id)
    if (id === '') continue
    const scheduledAt = raw.scheduledAt
    if (typeof scheduledAt !== 'string') continue
    const dueAt = Date.parse(scheduledAt)
    if (!Number.isFinite(dueAt)) continue
    // 重复 id：首个字段合法条目占位；后续同 id（无论合法与否）不再参与。
    if (seen.has(id)) continue
    seen.add(id)
    if (raw.status !== 'active') continue
    if (dueAt <= now) continue
    if (dueAt - now > UPCOMING_WINDOW_MS) continue
    rows.push({ id, title: cleanText(raw.title) || id, dueAt })
  }
  rows.sort((a, b) => a.dueAt - b.dueAt || compareText(a.title, b.title) || compareText(a.id, b.id))
  return rows
}

/**
 * 把剩余毫秒格式化为 `mm:ss`：向上取整到秒（剩 0.4s 显示 `00:01`，到 dueAt 才归零），
 * 非正 / 非法（NaN、Infinity、非数字）→ `00:00`。
 */
export function formatCountdown(remainingMs: unknown): string {
  if (typeof remainingMs !== 'number' || !Number.isFinite(remainingMs) || remainingMs <= 0) return '00:00'
  const totalSeconds = Math.ceil(remainingMs / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

/**
 * 解析 `remote.schedule.catalog()` 的返回值：仅 `{ ok: true, value: 数组 }` 视为成功；
 * 其余（`ok:false`、`value` 非数组、非对象、undefined/null 等）一律 `{ ok: false }`。
 */
export function parseScheduleCatalog(result: unknown): ScheduleCatalogParse {
  if (!isRecord(result)) return { ok: false }
  if (result.ok !== true) return { ok: false }
  if (!Array.isArray(result.value)) return { ok: false }
  return { ok: true, entries: result.value }
}
