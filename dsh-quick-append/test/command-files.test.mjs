/**
 * 「预存命令」宿主全局仓门禁：真实 fs 落盘/读取（临时目录，不碰真机数据）。
 *
 * 覆盖：路径解析、不存在即 exists=false（客户端据此决定是否迁移旧 localStorage）、
 * 写入/读取 roundtrip、原子写无 tmp 残留、非法整包 400 级拒绝且不破坏旧文件、
 * 坏文件宽容读取（damaged/dropped）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'

// 源码按 NodeNext 口径写 `./command-store.js`；本测试直接把 src/lib 下的相对 `*.js` 映射到 `*.ts`。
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
const {
  createCommandStoreFile, resolveCommandRoot, CommandInputError, COMMAND_FILE_NAME,
} = await import('../src/lib/command-files.ts')

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), 'qa-command-test-'))
  try {
    return await fn(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const store = (...commands) => ({ version: 1, commands })

// ── C1 路径解析 ─────────────────────────────────────────────────────────
test('C1 根目录 = <DSH_HOME>/storages/dsh-quick-append-commands；缺失回落 ~/.dsh', () => {
  assert.equal(resolveCommandRoot({ DSH_HOME: 'C:\\fake-home' }), join('C:\\fake-home', 'storages', 'dsh-quick-append-commands'))
  assert.match(resolveCommandRoot({}), /[\\/]\.dsh[\\/]storages[\\/]dsh-quick-append-commands$/)
  assert.match(resolveCommandRoot({ DSH_HOME: '   ' }), /[\\/]\.dsh[\\/]storages[\\/]dsh-quick-append-commands$/)
})

// ── C2 首次不存在 ───────────────────────────────────────────────────────
test('C2 首次读取（文件不存在）⇒ exists=false + 空 store + 不落任何文件', async () => {
  await withRoot(async (root) => {
    const file = createCommandStoreFile(root)
    const r = await file.read()
    assert.equal(r.exists, false, '不存在必须如实返回 false（客户端据此上传旧数据做种，只迁移一次）')
    assert.deepEqual(r.store, store(), '空列表，不是 null/undefined')
    assert.equal(r.damaged, false)
    assert.equal(r.dropped, 0)
    assert.equal(existsSync(join(root, COMMAND_FILE_NAME)), false, '只读不得创建文件')
  })
})

// ── C3 roundtrip ────────────────────────────────────────────────────────
test('C3 写入 → 读取 roundtrip：顺序保留、未知字段不落库、文件名为 commands.json、无 tmp 残留', async () => {
  await withRoot(async (root) => {
    const file = createCommandStoreFile(root)
    const saved = await file.write(store(
      { id: 'c2', title: '乙', content: '正文乙', color: 'red' },
      { id: 'c1', title: '甲', content: '正文甲' },
    ))
    assert.deepEqual(saved.commands.map((c) => c.id), ['c2', 'c1'], '顺序必须保留（菜单顺序）')
    const onDisk = JSON.parse(await readFile(join(root, COMMAND_FILE_NAME), 'utf8'))
    assert.deepEqual(onDisk, store({ id: 'c2', title: '乙', content: '正文乙' }, { id: 'c1', title: '甲', content: '正文甲' }), '落盘只含 version + 三字段')
    assert.deepEqual((await readdir(root)).filter((n) => n.includes('.tmp-')), [], '不得留下半截 tmp 文件')
    const back = await file.read()
    assert.equal(back.exists, true)
    assert.deepEqual(back.store, saved)
    assert.equal(back.damaged, false)
  })
})

// ── C4 覆盖写 ───────────────────────────────────────────────────────────
test('C4 二次写入整包覆盖（删除条目也会生效），读回最新', async () => {
  await withRoot(async (root) => {
    const file = createCommandStoreFile(root)
    await file.write(store({ id: 'a', title: 'A', content: '1' }, { id: 'b', title: 'B', content: '2' }))
    await file.write(store({ id: 'b', title: 'B2', content: '22' }))
    const back = await file.read()
    assert.deepEqual(back.store.commands, [{ id: 'b', title: 'B2', content: '22' }])
  })
})

// ── C5 非法写入 ─────────────────────────────────────────────────────────
test('C5 非法整包拒绝（CommandInputError）且不破坏旧文件', async () => {
  await withRoot(async (root) => {
    const file = createCommandStoreFile(root)
    await file.write(store({ id: 'a', title: 'A', content: '1' }))
    for (const bad of [
      null,
      { commands: 'x' },
      { commands: [{ title: '无 id', content: 'x' }] },
      { commands: [{ id: 'a', title: '', content: 'x' }] },
      { commands: [{ id: 'a', title: 'A', content: '1' }, { id: 'a', title: 'B', content: '2' }] },
    ]) {
      await assert.rejects(() => file.write(bad), (error) => error instanceof CommandInputError, `非法输入必须拒绝：${JSON.stringify(bad)}`)
    }
    const back = await file.read()
    assert.deepEqual(back.store.commands, [{ id: 'a', title: 'A', content: '1' }], '拒绝写入时旧文件必须保持不变')
  })
})

// ── C6 坏文件宽容读取 ───────────────────────────────────────────────────
test('C6 坏文件宽容读取：重复 id / 坏 JSON 只算 damaged，不抛（列表照常可用）', async () => {
  await withRoot(async (root) => {
    const file = createCommandStoreFile(root)
    await writeFile(join(root, COMMAND_FILE_NAME), JSON.stringify(store(
      { id: 'dup', title: '甲', content: '正文' },
      { id: 'dup', title: '乙', content: '正文' },
    )), 'utf8')
    const dup = await file.read()
    assert.equal(dup.exists, true)
    assert.equal(dup.damaged, true)
    assert.equal(dup.dropped, 1)
    assert.deepEqual(dup.store.commands.map((c) => c.title), ['甲'], '重复 id 只留第一条')

    await writeFile(join(root, COMMAND_FILE_NAME), '{ not-json', 'utf8')
    const broken = await file.read()
    assert.equal(broken.exists, true)
    assert.equal(broken.damaged, true)
    assert.deepEqual(broken.store.commands, [], '整包读不出 ⇒ 空列表（不抛）')
  })
})
