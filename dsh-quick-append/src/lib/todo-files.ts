/**
 * 「待办」本地文件仓：把一条待办落成**独立子文件夹**（content.md + meta.json + files/）。
 *
 * 落盘位置：`<DSH_HOME>/storages/dsh-quick-append-todos/<id>/`（用户 2026-11-10 选定的方案）。
 * 只在宿主半（Node）使用；客户端只通过 HTTP 访问，绝不直接碰 fs。
 *
 * 原子性：先写 `<root>/.tmp-<id>/`，全部写完再 rename 成 `<root>/<id>/`；
 * 失败清理 tmp — 列表永远看不到半成品（与「失败必须可见、不得静默」同源）。
 */
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  TODO_DIR_NAME,
  buildTodoMeta,
  createTodoId,
  isTodoId,
  normalizeTodoCreate,
  parseTodoMeta,
  sanitizeAttachmentName,
  sortTodos,
} from './todo-store.js'
import type { TodoMeta } from './todo-store.js'

/** 输入校验失败（HTTP 400）；其它异常（IO）由调用方按 500 处理。 */
export class TodoInputError extends Error {}

export interface TodoReadResult {
  readonly meta: TodoMeta
  readonly text: string
  readonly files: readonly { readonly name: string; readonly mediaType: string; readonly kind: 'image' | 'file'; readonly data: string }[]
}

export interface TodoStore {
  readonly root: string
  create(input: unknown): Promise<TodoMeta>
  list(): Promise<{ readonly todos: TodoMeta[]; readonly skipped: number }>
  read(id: unknown): Promise<TodoReadResult>
  remove(id: unknown): Promise<boolean>
}

/** `<DSH_HOME>/storages/dsh-quick-append-todos`；DSH_HOME 缺失时回落 `~/.dsh`。 */
export function resolveTodoRoot(env: { readonly DSH_HOME?: string | undefined } = process.env): string {
  const home = typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '' ? env.DSH_HOME.trim() : join(homedir(), '.dsh')
  return join(home, 'storages', TODO_DIR_NAME)
}

export function createTodoStore(root: string): TodoStore {
  async function create(input: unknown): Promise<TodoMeta> {
    const checked = normalizeTodoCreate(input)
    if (!checked.ok) throw new TodoInputError(checked.error)
    const value = checked.value
    const id = createTodoId(Date.now(), randomBytes(4).toString('hex'))
    const meta = buildTodoMeta({
      id,
      createdAt: new Date().toISOString(),
      text: value.text,
      files: value.files,
      source: value.source,
    })
    await mkdir(root, { recursive: true })
    const tmp = join(root, `.tmp-${id}`)
    const target = join(root, id)
    try {
      await mkdir(join(tmp, 'files'), { recursive: true })
      await writeFile(join(tmp, 'content.md'), value.text, 'utf8')
      for (const file of value.files) {
        await writeFile(join(tmp, 'files', file.name), Buffer.from(file.data, 'base64'))
      }
      await writeFile(join(tmp, 'meta.json'), JSON.stringify(meta, null, 1), 'utf8')
      await rename(tmp, target)
    } catch (error) {
      await rm(tmp, { recursive: true, force: true }).catch(() => {})
      throw error
    }
    return meta
  }

  async function list(): Promise<{ readonly todos: TodoMeta[]; readonly skipped: number }> {
    let entries: Dirent[]
    try {
      entries = await readdir(root, { withFileTypes: true })
    } catch {
      return { todos: [], skipped: 0 }
    }
    const todos: TodoMeta[] = []
    let skipped = 0
    for (const entry of entries) {
      if (!entry.isDirectory() || !isTodoId(entry.name)) continue
      try {
        const raw = JSON.parse(await readFile(join(root, entry.name, 'meta.json'), 'utf8'))
        const meta = parseTodoMeta(raw)
        if (meta === null || meta.id !== entry.name) {
          skipped += 1
          continue
        }
        todos.push(meta)
      } catch {
        skipped += 1
      }
    }
    return { todos: sortTodos(todos), skipped }
  }

  async function read(id: unknown): Promise<TodoReadResult> {
    if (!isTodoId(id)) throw new TodoInputError('待办 id 不合法')
    const dir = join(root, String(id))
    let meta: TodoMeta
    try {
      const parsed = parseTodoMeta(JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8')))
      if (parsed === null) throw new Error('meta 损坏')
      meta = parsed
    } catch {
      throw new TodoInputError('这条待办不存在或已损坏')
    }
    let text = ''
    try {
      text = await readFile(join(dir, 'content.md'), 'utf8')
    } catch {
      text = ''
    }
    const files: TodoReadResult['files'][number][] = []
    for (let i = 0; i < meta.attachments.length; i += 1) {
      const item = meta.attachments[i]
      const candidates = [item.name, sanitizeAttachmentName(item.name, i)]
      for (const name of candidates) {
        try {
          const data = await readFile(join(dir, 'files', name))
          files.push({ name: item.name, mediaType: item.mediaType, kind: item.kind, data: data.toString('base64') })
          break
        } catch {
          /* 尝试下一个候选名 */
        }
      }
    }
    return { meta, text, files }
  }

  async function remove(id: unknown): Promise<boolean> {
    if (!isTodoId(id)) throw new TodoInputError('待办 id 不合法')
    const dir = join(root, String(id))
    try {
      await stat(dir)
    } catch {
      return false
    }
    await rm(dir, { recursive: true, force: true })
    return true
  }

  return { root, create, list, read, remove }
}
