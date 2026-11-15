/**
 * 「待办」纯函数叶子：存储校验 / 标题 / 预览 / 文件名净化 / 时间格式。
 *
 * 边界：**无 DOM、无 IO、无依赖**（同一份逻辑客户端与宿主共用）：
 *   · 客户端只做「读什么、显示什么」的格式化；
 *   · 宿主做「收什么、落什么盘」的校验（客户端校验只是提前提示，服务端校验才算数）。
 *
 * 数据模型（一个待办 = 本地一个独立子文件夹）：
 *   storages/dsh-quick-append-todos/<id>/
 *     content.md     —— 输入框正文原文（逐字，不做 trim）
 *     meta.json      —— TodoMeta（标题/预览/时间/附件清单/来源）
 *     files/NN-name  —— 原始图片/附件字节（文件名前缀序号，保序）
 */

/** 待办根目录名（挂在 `<DSH_HOME>/storages/` 下；用户选的方案）。 */
export const TODO_DIR_NAME = 'dsh-quick-append-todos'
/** 宿主 API 前缀（与 src/index.ts 的 webServer.register path 同一来源）。 */
export const TODO_API_PATH = '/@dsh-external/dsh-quick-append/api'

/** Tab 栏文案（需求原文，锁定）。 */
export const TODO_TAB_PRESET = '预存'
export const TODO_TAB_TODO = '待办'
/** Tab 栏最右侧按钮文案（需求原文，锁定；替换原「N 条」计数位置）。 */
export const TODO_ADD_LABEL = '增加待办'

/** 单条待办上限：文件数 / 单文件 / 总字节 / 正文 UTF-8 字节。 */
export const TODO_MAX_FILES = 20
export const TODO_MAX_FILE_BYTES = 16 * 1024 * 1024
export const TODO_MAX_TOTAL_BYTES = 48 * 1024 * 1024
export const TODO_TEXT_MAX_BYTES = 200 * 1024

/** 校验上限（生产用默认常量；门禁可注入小值，避免为了测边界分配几十 MB 字符串）。 */
export interface TodoLimits {
  readonly maxFiles?: number
  readonly maxFileBytes?: number
  readonly maxTotalBytes?: number
  readonly textMaxBytes?: number
}

/** 标题（列表首行）截断长度；预览（正文压平）截断长度。 */
export const TODO_TITLE_MAX = 40
export const TODO_PREVIEW_MAX = 120

/** 用户可见固定文案。 */
export const TODO_EMPTY_TOAST = '输入框里没有可存的内容（先写点文字或贴图）'
export const TODO_SAVED_TEXT = '已存为待办（输入框已清空）'
export const TODO_RESTORED_TEXT = '已取回待办，该条已消费删除（不可恢复）'
export const TODO_CONSUME_CONFIRM = '取回会覆盖输入框现有内容，且该待办会被删除（不可恢复），继续？'
export const TODO_EMPTY_STATE = '还没有待办：点右上角「增加待办」把当前输入框内容存起来'
export const TODO_LIST_HINT = '左键取回并消费 · 取回后不可恢复'
export const TODO_CONSUME_FAILED = '取回失败，待办已保留'
export const TODO_LOAD_FAILED = '待办列表读取失败：'
export const TODO_ATTACH_ONLY = '（仅附件）'
export const TODO_EMPTY_TEXT = '（无正文）'

/** 附件展示用的类型别名。 */
export type TodoAttachmentKind = 'image' | 'file'

export interface TodoAttachmentMeta {
  readonly name: string
  readonly mediaType: string
  readonly kind: TodoAttachmentKind
  readonly bytes: number
}

export interface TodoSource {
  readonly workspaceId?: string
  readonly sessionId?: string
  readonly workspaceTitle?: string
}

export interface TodoMeta {
  readonly version: 1
  readonly id: string
  readonly createdAt: string
  readonly title: string
  readonly preview: string
  readonly textBytes: number
  readonly attachments: readonly TodoAttachmentMeta[]
  readonly source?: TodoSource
}

/** 创建请求里一个文件的原始形态（客户端 → 宿主，data 为 base64）。 */
export interface TodoFileInput {
  readonly name?: unknown
  readonly mediaType?: unknown
  readonly data?: unknown
}

/** 创建请求（客户端 → 宿主 POST /todos）。 */
export interface TodoCreateInput {
  readonly text?: unknown
  readonly files?: unknown
  readonly source?: unknown
}

/** 归一化后的文件（服务端写盘 / 客户端回读共用）。 */
export interface NormalizedTodoFile {
  readonly name: string
  readonly mediaType: string
  readonly kind: TodoAttachmentKind
  readonly data: string
  readonly bytes: number
}

export interface NormalizedTodoCreate {
  readonly text: string
  readonly files: readonly NormalizedTodoFile[]
  readonly source: TodoSource
}

export type TodoCreateCheck =
  | { readonly ok: true; readonly value: NormalizedTodoCreate }
  | { readonly ok: false; readonly error: string }

const TODO_ID_RE = /^\d{8}-\d{6}-[a-z0-9]{6,16}$/
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** UTF-8 字节数（浏览器与 Node 都有全局 TextEncoder）。 */
export function utf8Bytes(text: string): number {
  try {
    return new TextEncoder().encode(text).length
  } catch {
    return text.length
  }
}

/** 生成待办 id：`YYYYMMDD-HHmmss-<6~16 位小写字母数字>`（可注入 now/random 便于单测）。 */
export function createTodoId(nowMs: unknown, randomHex: unknown): string {
  const ms = typeof nowMs === 'number' && Number.isFinite(nowMs) ? Math.floor(nowMs) : Date.now()
  const d = new Date(ms)
  const pad = (n: number, width = 2): string => String(n).padStart(width, '0')
  const stamp = `${String(d.getFullYear())}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  const raw = typeof randomHex === 'string' ? randomHex.toLowerCase().replace(/[^a-z0-9]/g, '') : ''
  const suffix = (raw.length >= 6 ? raw : (raw + '0000000000000000')).slice(0, 12)
  return `${stamp}-${suffix}`
}

/** id 是否合法（同时用于路由白名单与目录穿越防护）。 */
export function isTodoId(value: unknown): boolean {
  return typeof value === 'string' && TODO_ID_RE.test(value)
}

/**
 * 列表标题：正文第一个非空行（≤40 字，超出加 …）；无正文但有附件 → 「（仅附件）」。
 * 空正文且空附件是非法创建，但仍给兜底文案（渲染路径永不抛）。
 */
export function todoTitleOf(text: unknown, files: readonly unknown[] | unknown): string {
  const body = textOf(text)
  const firstLine = body.split(/\r?\n/).map((line) => line.trim()).find((line) => line !== '') ?? ''
  if (firstLine !== '') return firstLine.length > TODO_TITLE_MAX ? firstLine.slice(0, TODO_TITLE_MAX) + '…' : firstLine
  const count = Array.isArray(files) ? files.length : 0
  return count > 0 ? TODO_ATTACH_ONLY : TODO_EMPTY_TEXT
}

/** 列表预览：正文压成单行、连续空白折叠（≤120 字，超出加 …）。 */
export function todoPreviewOf(text: unknown): string {
  const flat = textOf(text).replace(/\s+/g, ' ').trim()
  if (flat === '') return ''
  return flat.length > TODO_PREVIEW_MAX ? flat.slice(0, TODO_PREVIEW_MAX) + '…' : flat
}

/** 列表时间：`MM-DD HH:mm`（本地时区）；非法时间给 `—`，绝不抛。 */
export function formatTodoTime(iso: unknown): string {
  if (typeof iso !== 'string' || iso.trim() === '') return '—'
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return '—'
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`
}

/** 附件数量文案（列表行右侧）。 */
export function todoAttachmentCountText(count: unknown): string {
  const n = typeof count === 'number' && Number.isFinite(count) && count > 0 ? Math.floor(count) : 0
  return n === 0 ? '无附件' : `${String(n)} 个附件`
}

/**
 * 落盘文件名净化：去目录、去控制字符与 Windows 非法字符、去首尾点/空格，
 * 保留扩展名，前缀两位序号保证顺序；空名给 `attachment`。
 */
export function sanitizeAttachmentName(name: unknown, index: unknown): string {
  const raw = textOf(name).split(/[\\/]/).pop() ?? ''
  let base = raw.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').replace(/^[.\s]+|[.\s]+$/g, '')
  if (base === '') base = 'attachment'
  const order = typeof index === 'number' && Number.isFinite(index) && index >= 0 ? Math.floor(index) : 0
  const prefix = String(order + 1).padStart(2, '0') + '-'
  const limit = 80 - prefix.length
  if (base.length > limit) {
    const dot = base.lastIndexOf('.')
    const ext = dot > 0 && base.length - dot <= 12 ? base.slice(dot) : ''
    base = base.slice(0, Math.max(1, limit - ext.length)) + ext
  }
  return prefix + base
}

function normalizeSourceOf(value: unknown): TodoSource {
  const input = (value ?? {}) as Record<string, unknown>
  const source: { workspaceId?: string; sessionId?: string; workspaceTitle?: string } = {}
  for (const key of ['workspaceId', 'sessionId', 'workspaceTitle'] as const) {
    const raw = input[key]
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (trimmed !== '') source[key] = trimmed.slice(0, 300)
  }
  return source
}

function decodeBase64Size(data: string): number {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
  return Math.floor((data.length * 3) / 4) - padding
}

/**
 * 创建请求归一化 + 校验（服务端权威口径；客户端只用于提前提示）。
 * 失败一律给用户可读原因，绝不抛。`limits` 只给门禁注入小值用，生产不传。
 */
export function normalizeTodoCreate(input: unknown, limits: TodoLimits = {}): TodoCreateCheck {
  const maxFiles = numLimit(limits.maxFiles, TODO_MAX_FILES)
  const maxFileBytes = numLimit(limits.maxFileBytes, TODO_MAX_FILE_BYTES)
  const maxTotalBytes = numLimit(limits.maxTotalBytes, TODO_MAX_TOTAL_BYTES)
  const textMaxBytes = numLimit(limits.textMaxBytes, TODO_TEXT_MAX_BYTES)
  const raw = (input ?? {}) as Record<string, unknown>
  const text = textOf(raw.text)
  const textBytes = utf8Bytes(text)
  if (textBytes > textMaxBytes) {
    return { ok: false, error: `正文过长（${String(textBytes)} 字节，上限 ${String(textMaxBytes)}）` }
  }
  const filesRaw = Array.isArray(raw.files) ? raw.files : []
  if (filesRaw.length > maxFiles) {
    return { ok: false, error: `附件过多（${String(filesRaw.length)} 个，上限 ${String(maxFiles)}）` }
  }
  const files: NormalizedTodoFile[] = []
  let total = 0
  for (let i = 0; i < filesRaw.length; i += 1) {
    const entry = (filesRaw[i] ?? {}) as TodoFileInput
    const name = textOf(entry.name).trim()
    const mediaTypeRaw = textOf(entry.mediaType).trim().toLowerCase()
    const mediaType = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(mediaTypeRaw) ? mediaTypeRaw : 'application/octet-stream'
    const data = textOf(entry.data)
    if (data === '' || !BASE64_RE.test(data)) {
      return { ok: false, error: `第 ${String(i + 1)} 个附件内容不是合法 base64` }
    }
    const bytes = decodeBase64Size(data)
    if (bytes > maxFileBytes) {
      return { ok: false, error: `第 ${String(i + 1)} 个附件过大（${String(bytes)} 字节，上限 ${String(maxFileBytes)}）` }
    }
    total += bytes
    files.push({
      name: sanitizeAttachmentName(name === '' ? `attachment-${String(i + 1)}` : name, i),
      mediaType,
      kind: mediaType.startsWith('image/') ? 'image' : 'file',
      data,
      bytes,
    })
  }
  if (total > maxTotalBytes) {
    return { ok: false, error: `附件总大小超限（${String(total)} 字节，上限 ${String(maxTotalBytes)}）` }
  }
  if (text.trim() === '' && files.length === 0) {
    return { ok: false, error: TODO_EMPTY_TOAST }
  }
  return { ok: true, value: { text, files, source: normalizeSourceOf(raw.source) } }
}

function numLimit(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback
}

/** 由归一化数据构建 meta（服务端落盘前调用；纯函数，时间由调用方给）。 */
export function buildTodoMeta(input: {
  readonly id: string
  readonly createdAt: string
  readonly text: string
  readonly files: readonly { readonly name: string; readonly mediaType: string; readonly kind: TodoAttachmentKind; readonly bytes: number }[]
  readonly source?: TodoSource
}): TodoMeta {
  const attachments = input.files.map((file) => ({
    name: file.name,
    mediaType: file.mediaType,
    kind: file.kind,
    bytes: file.bytes,
  }))
  const source = input.source ?? {}
  const hasSource = source.workspaceId !== undefined || source.sessionId !== undefined || source.workspaceTitle !== undefined
  return {
    version: 1,
    id: input.id,
    createdAt: input.createdAt,
    title: todoTitleOf(input.text, attachments),
    preview: todoPreviewOf(input.text),
    textBytes: utf8Bytes(input.text),
    attachments,
    ...(hasSource ? { source } : {}),
  }
}

function numOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
}

/** 宽容解析磁盘 meta.json（坏数据返回 null，列表跳过而不抛）。 */
export function parseTodoMeta(value: unknown): TodoMeta | null {
  const raw = (value ?? null) as Record<string, unknown> | null
  if (raw === null || typeof raw !== 'object') return null
  const id = textOf(raw.id)
  const createdAt = textOf(raw.createdAt)
  if (raw.version !== 1 || !isTodoId(id) || createdAt === '') return null
  const attachments: TodoAttachmentMeta[] = []
  if (Array.isArray(raw.attachments)) {
    for (const item of raw.attachments) {
      const entry = (item ?? {}) as Record<string, unknown>
      const name = textOf(entry.name)
      if (name === '') return null
      const mediaType = textOf(entry.mediaType) === '' ? 'application/octet-stream' : textOf(entry.mediaType)
      attachments.push({
        name,
        mediaType,
        kind: entry.kind === 'image' || mediaType.startsWith('image/') ? 'image' : 'file',
        bytes: numOf(entry.bytes),
      })
    }
  }
  const sourceRaw = (raw.source ?? null) as Record<string, unknown> | null
  const source = normalizeSourceOf(sourceRaw)
  return {
    version: 1,
    id,
    createdAt,
    title: textOf(raw.title) === '' ? todoTitleOf('', attachments) : textOf(raw.title),
    preview: textOf(raw.preview),
    textBytes: numOf(raw.textBytes),
    attachments,
    ...(source.workspaceId !== undefined || source.sessionId !== undefined || source.workspaceTitle !== undefined ? { source } : {}),
  }
}

/** 列表排序：新建在前（createdAt 倒序；相同/非法按 id 倒序兜底，保证稳定）。 */
export function sortTodos<T extends { readonly createdAt: string; readonly id: string }>(todos: readonly T[]): T[] {
  return [...todos].sort((a, b) => {
    const ta = new Date(a.createdAt).getTime()
    const tb = new Date(b.createdAt).getTime()
    const va = Number.isNaN(ta) ? -Infinity : ta
    const vb = Number.isNaN(tb) ? -Infinity : tb
    if (va !== vb) return vb - va
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0
  })
}
