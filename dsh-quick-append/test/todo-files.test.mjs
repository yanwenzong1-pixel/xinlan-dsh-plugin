/**
 * 「待办」本地文件仓门禁：真实 fs 落盘/读取/删除（临时目录，不碰真机数据）。
 * 覆盖：路径解析、原子落盘结构、二进制 roundtrip、坏数据跳过、删除、id 白名单。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'

// 源码按 tsc/NodeNext 口径写 `./todo-store.js`（产物同样是 .js）；这里 Node 直接跑 .ts 源码，
// 只在本测试进程把 src/lib 下的相对 `*.js` 说明符映射到同目录 `*.ts` —— 不为测试复制一份叶子。
registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = typeof context.parentURL === 'string' ? context.parentURL : ''
    if (specifier.endsWith('.js') && parent.includes('/src/lib/')) {
      const url = new URL(specifier.replace(/\.js$/, '.ts'), parent)
      if (existsSync(fileURLToPath(url))) return nextResolve(url.href, context)
    }
    return nextResolve(specifier, context)
  },
})
const { createTodoStore, resolveTodoRoot, TodoInputError } = await import('../src/lib/todo-files.ts')

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), 'qa-todo-test-'))
  try {
    return await fn(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

// ── T1 路径解析 ─────────────────────────────────────────────────────────
test('T1 根目录 = <DSH_HOME>/storages/dsh-quick-append-todos；缺失回落 ~/.dsh', () => {
  assert.equal(
    resolveTodoRoot({ DSH_HOME: 'C:\\fake-home' }),
    join('C:\\fake-home', 'storages', 'dsh-quick-append-todos'),
  )
  assert.match(resolveTodoRoot({}), /[\\/]\.dsh[\\/]storages[\\/]dsh-quick-append-todos$/)
  assert.match(resolveTodoRoot({ DSH_HOME: '   ' }), /[\\/]\.dsh[\\/]storages[\\/]dsh-quick-append-todos$/)
})

// ── T2 落盘结构 ─────────────────────────────────────────────────────────
test('T2 创建：一条待办 = 独立子文件夹（content.md / meta.json / files/NN-name），无 tmp 残留', async () => {
  await withRoot(async (root) => {
    const store = createTodoStore(root)
    const meta = await store.create({
      text: '第一行需求\n第二行细节',
      files: [{ name: '../图 1.png', mediaType: 'image/png', data: PNG }],
      source: { workspaceId: 'ws-1', workspaceTitle: '测试工作区' },
    })
    assert.equal(meta.version, 1)
    assert.equal(meta.title, '第一行需求')
    assert.equal(meta.attachments.length, 1)
    assert.equal(meta.attachments[0].name, '01-图 1.png')
    assert.ok(meta.attachments[0].bytes > 0)

    const entries = await readdir(root, { withFileTypes: true })
    const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name)
    assert.deepEqual(dirs, [meta.id], '目录里只应出现一条待办（无论是不是 tmp）')
    assert.equal(entries.some((e) => e.name.startsWith('.tmp-')), false, '不得留下半成品 tmp 目录')

    const dir = join(root, meta.id)
    assert.equal(await readFile(join(dir, 'content.md'), 'utf8'), '第一行需求\n第二行细节')
    const metaOnDisk = JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8'))
    assert.equal(metaOnDisk.id, meta.id)
    const files = await readdir(join(dir, 'files'))
    assert.deepEqual(files, ['01-图 1.png'])
    assert.equal((await readFile(join(dir, 'files', '01-图 1.png'))).toString('base64'), PNG)
  })
})

// ── T3 list/read roundtrip ──────────────────────────────────────────────
test('T3 列表倒序 + 读取回传 base64 字节，且与写入逐字节一致', async () => {
  await withRoot(async (root) => {
    const store = createTodoStore(root)
    const older = await store.create({ text: '旧的' })
    await new Promise((resolve) => setTimeout(resolve, 15))
    const newer = await store.create({ text: '新的', files: [{ name: 'a.bin', mediaType: 'application/octet-stream', data: 'AAECAwQ=' }] })

    const { todos, skipped } = await store.list()
    assert.equal(skipped, 0)
    assert.deepEqual(todos.map((item) => item.id), [newer.id, older.id])

    const detail = await store.read(newer.id)
    assert.equal(detail.text, '新的')
    assert.equal(detail.files.length, 1)
    assert.equal(Buffer.from(detail.files[0].data, 'base64').toString('hex'), '0001020304')
    assert.equal(detail.files[0].name, '01-a.bin')
    assert.equal(detail.files[0].mediaType, 'application/octet-stream')
    assert.equal(detail.files[0].kind, 'file')
  })
})

// ── T4 校验与 id 白名单 ─────────────────────────────────────────────────
test('T4 非法输入/非法 id 一律 TodoInputError（不静默、不越界）', async () => {
  await withRoot(async (root) => {
    const store = createTodoStore(root)
    await assert.rejects(() => store.create({ text: '   ' }), TodoInputError)
    await assert.rejects(() => store.create({ text: 'x', files: [{ name: 'a', data: '!!!' }] }), TodoInputError)
    await assert.rejects(() => store.read('../../etc/passwd'), TodoInputError)
    await assert.rejects(() => store.read('20261110-060509-a1b2c3d4'), /不存在或已损坏/)
    await assert.rejects(() => store.read('../x'), TodoInputError)
    await assert.rejects(() => store.read(''), TodoInputError)
    await assert.rejects(() => store.remove(''), TodoInputError)
  })
})

test('T4b 读取不存在的合法 id：拒绝；删除不存在：false', async () => {
  await withRoot(async (root) => {
    const store = createTodoStore(root)
    await assert.rejects(() => store.read('20261110-060509-a1b2c3d4'), TodoInputError)
    assert.equal(await store.remove('20261110-060509-a1b2c3d4'), false)
  })
})

// ── T5 坏数据跳过而不是整列表失败 ─────────────────────────────────────────
test('T5 损坏的 meta 被跳过并计数；其余待办照常列出', async () => {
  await withRoot(async (root) => {
    const store = createTodoStore(root)
    const good = await store.create({ text: '好的' })
    const badDir = join(root, '20261110-060509-deadbeef')
    await mkdir(badDir, { recursive: true })
    await writeFile(join(badDir, 'meta.json'), '{坏掉的 json', 'utf8')
    // 目录名合法但不是待办（旧遗留）→ 静默忽略，不计入 skipped
    await mkdir(join(root, 'not-a-todo'), { recursive: true })

    const { todos, skipped } = await store.list()
    assert.deepEqual(todos.map((item) => item.id), [good.id])
    assert.equal(skipped, 1)
  })
})

// ── T6 删除（消费） ────────────────────────────────────────────────────
test('T6 删除（消费）：目录连同附件一起删掉；再删返回 false', async () => {
  await withRoot(async (root) => {
    const store = createTodoStore(root)
    const meta = await store.create({ text: '用完就删', files: [{ name: 'a.png', mediaType: 'image/png', data: PNG }] })
    assert.equal(await store.remove(meta.id), true)
    const entries = await readdir(root)
    assert.equal(entries.includes(meta.id), false)
    assert.equal(await store.remove(meta.id), false)
    assert.deepEqual((await store.list()).todos, [])
  })
})

// ── T7 文本附件解耦：仅附件也能落盘 ──────────────────────────────────────
test('T7 仅附件（无正文）：content.md 为空、meta 标题为「（仅附件）」', async () => {
  await withRoot(async (root) => {
    const store = createTodoStore(root)
    const meta = await store.create({ files: [{ name: 'only.png', mediaType: 'image/png', data: PNG }] })
    assert.equal(meta.title, '（仅附件）')
    assert.equal(await readFile(join(root, meta.id, 'content.md'), 'utf8'), '')
  })
})
