/**
 * 「待办」叶子纯函数门禁（TDD 先红后绿）。
 *
 * 叶子 = src/lib/todo-store.ts：零依赖、无 DOM、无 IO，客户端与宿主共用。
 * 这里只测"输入什么、输出什么"，不测 fs / HTTP（那两层各有自己的门禁）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  TODO_ADD_LABEL,
  TODO_ATTACH_ONLY,
  TODO_EMPTY_TEXT,
  TODO_EMPTY_TOAST,
  TODO_MAX_FILES,
  TODO_MAX_FILE_BYTES,
  TODO_MAX_TOTAL_BYTES,
  TODO_TAB_PRESET,
  TODO_TAB_TODO,
  TODO_TITLE_MAX,
  buildTodoMeta,
  createTodoId,
  formatTodoTime,
  isTodoId,
  normalizeTodoCreate,
  parseTodoMeta,
  sanitizeAttachmentName,
  sortTodos,
  todoAttachmentCountText,
  todoPreviewOf,
  todoTitleOf,
  utf8Bytes,
} from '../src/lib/todo-store.ts'

const tinyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

// ── E1 id ────────────────────────────────────────────────────────────────
test('E1 待办 id：格式固定、可注入时间与随机串、非法值拒绝', () => {
  const id = createTodoId(new Date(2026, 10, 10, 6, 5, 9).getTime(), 'a1b2c3d4')
  assert.equal(id, '20261110-060509-a1b2c3d4')
  assert.equal(isTodoId(id), true)
  assert.equal(isTodoId('20261110-060509-a1b2c3'), true)
  assert.equal(isTodoId('../../etc/passwd'), false)
  assert.equal(isTodoId('20261110-060509'), false)
  assert.equal(isTodoId('20261110-060509-ABCDEF'), false, '只允许小写（大小写不同名 = 两个目录）')
  assert.equal(isTodoId(''), false)
  assert.equal(isTodoId(null), false)
  // 随机串过短 → 用 0 补齐，仍满足≥6 位
  assert.match(createTodoId(new Date(2026, 10, 10, 6, 5, 9).getTime(), 'ab'), /^20261110-060509-ab0000/)
})

// ── E2 标题/预览 ─────────────────────────────────────────────────────────
test('E2 标题 = 正文第一个非空行（≤40 字），无正文但有附件 = 「（仅附件）」', () => {
  assert.equal(todoTitleOf('\n\n  第一行需求  \n第二行'), '第一行需求')
  assert.equal(todoTitleOf('x'.repeat(TODO_TITLE_MAX + 5)), 'x'.repeat(TODO_TITLE_MAX) + '…')
  assert.equal(todoTitleOf('', [{}, {}]), TODO_ATTACH_ONLY)
  assert.equal(todoTitleOf('   ', []), TODO_EMPTY_TEXT)
  assert.equal(todoTitleOf(123, []), TODO_EMPTY_TEXT)
})

test('E2b 预览：压成单行、折叠连续空白、≤120 字', () => {
  assert.equal(todoPreviewOf('  a  \n\n  b\tc  '), 'a b c')
  assert.equal(todoPreviewOf('y'.repeat(200)), 'y'.repeat(120) + '…')
  assert.equal(todoPreviewOf(''), '')
  assert.equal(todoPreviewOf(undefined), '')
})

// ── E3 时间/附件数 ───────────────────────────────────────────────────────
test('E3 时间：MM-DD HH:mm；非法时间不抛、给 —', () => {
  const at = new Date(2026, 10, 10, 6, 5, 9)
  assert.equal(formatTodoTime(at.toISOString()), '11-10 06:05')
  assert.equal(formatTodoTime('not-a-date'), '—')
  assert.equal(formatTodoTime(''), '—')
  assert.equal(formatTodoTime(null), '—')
  assert.equal(todoAttachmentCountText(0), '无附件')
  assert.equal(todoAttachmentCountText(3), '3 个附件')
  assert.equal(todoAttachmentCountText(-1), '无附件')
  assert.equal(todoAttachmentCountText(undefined), '无附件')
})

// ── E4 文件名净化（目录穿越 / 非法字符 / 保序 / 扩展名） ────────────────────
test('E4 附件名净化：去目录、去非法字符、按序号前缀保序、保留扩展名', () => {
  assert.equal(sanitizeAttachmentName('../../evil.png', 0), '01-evil.png')
  assert.equal(sanitizeAttachmentName('C:\\tmp\\a<b>:c?.txt', 2), '03-abc.txt')
  assert.equal(sanitizeAttachmentName('  .hidden  ', 1), '02-hidden')
  assert.equal(sanitizeAttachmentName('', 0), '01-attachment')
  assert.equal(sanitizeAttachmentName(undefined, 9), '10-attachment')
  assert.ok(sanitizeAttachmentName('a'.repeat(200) + '.md', 0).length <= 80)
  assert.ok(sanitizeAttachmentName('a'.repeat(200) + '.md', 0).endsWith('.md'))
  // 序号固定在两位：10 个以上仍是稳定顺序
  assert.match(sanitizeAttachmentName('f.pdf', 9), /^10-/)
})

// ── E5 创建请求归一化 ───────────────────────────────────────────────────
test('E5 创建校验：正文 + 图片附件通过，类型推断与字节数正确', () => {
  const checked = normalizeTodoCreate({
    text: '需求正文',
    files: [{ name: '../shot.png', mediaType: 'image/png', data: tinyPngBase64 }],
    source: { workspaceId: 'ws-1', sessionId: 's-1', workspaceTitle: '  测试工作区  ', ignored: 'x' },
  })
  assert.equal(checked.ok, true)
  assert.equal(checked.value.text, '需求正文')
  assert.equal(checked.value.files.length, 1)
  assert.equal(checked.value.files[0].kind, 'image')
  assert.equal(checked.value.files[0].name, '01-shot.png')
  assert.ok(checked.value.files[0].bytes > 0)
  assert.deepEqual(checked.value.source, { workspaceId: 'ws-1', sessionId: 's-1', workspaceTitle: '测试工作区' })
  assert.equal(checked.value.source.ignored, undefined)
})

test('E5b 创建校验：空内容/坏 base64/超量/超大小一律给可读原因（门禁注入小上限，不分配大字符串）', () => {
  const empty = normalizeTodoCreate({ text: '   ', files: [] })
  assert.equal(empty.ok, false)
  assert.equal(empty.error, TODO_EMPTY_TOAST)

  const bad = normalizeTodoCreate({ text: 'x', files: [{ name: 'a', mediaType: 'text/plain', data: '不是base64!!' }] })
  assert.equal(bad.ok, false)
  assert.match(bad.error, /base64/)

  const tooMany = normalizeTodoCreate({ text: 'x', files: Array.from({ length: 3 }, () => ({ name: 'a.txt', data: 'YQ==' })) }, { maxFiles: 2 })
  assert.equal(tooMany.ok, false)
  assert.match(tooMany.error, /附件过多/)

  const tooBig = normalizeTodoCreate({ text: 'x', files: [{ name: 'a.bin', data: 'AAAAAAAA' }] }, { maxFileBytes: 4 })
  assert.equal(tooBig.ok, false)
  assert.match(tooBig.error, /过大/)

  const tooMuch = normalizeTodoCreate(
    { text: 'x', files: [{ name: 'a.bin', data: 'AAAAAAAA' }, { name: 'b.bin', data: 'AAAAAAAA' }] },
    { maxTotalBytes: 10 },
  )
  assert.equal(tooMuch.ok, false)
  assert.match(tooMuch.error, /总大小超限/)

  const longText = normalizeTodoCreate({ text: 'x'.repeat(20) }, { textMaxBytes: 10 })
  assert.equal(longText.ok, false)
  assert.match(longText.error, /正文过长/)
})

test('E5c 非对象输入不抛；无附件/无正文各自走对分支；媒体类型非法回落到 octet-stream', () => {
  assert.equal(normalizeTodoCreate(null).ok, false)
  assert.equal(normalizeTodoCreate(undefined).ok, false)
  const onlyText = normalizeTodoCreate({ text: '只有文字' })
  assert.equal(onlyText.ok, true)
  assert.equal(onlyText.value.files.length, 0)
  const onlyFile = normalizeTodoCreate({ files: [{ name: 'a.bin', mediaType: 'not a mime', data: 'YQ==' }] })
  assert.equal(onlyFile.ok, true)
  assert.equal(onlyFile.value.files[0].mediaType, 'application/octet-stream')
  assert.equal(onlyFile.value.files[0].kind, 'file')
})

// ── E6 meta 构建/解析 ───────────────────────────────────────────────────
test('E6 meta 构建与宽容解析：坏数据返回 null，不回抛', () => {
  const meta = buildTodoMeta({
    id: '20261110-060509-a1b2c3d4',
    createdAt: '2026-11-10T06:05:09.000Z',
    text: '第一行\n第二行',
    files: [{ name: '01-a.png', mediaType: 'image/png', kind: 'image', bytes: 12 }],
    source: { workspaceTitle: '测试' },
  })
  assert.equal(meta.title, '第一行')
  assert.equal(meta.preview, '第一行 第二行')
  assert.equal(meta.textBytes, utf8Bytes('第一行\n第二行'))
  assert.equal(meta.attachments.length, 1)
  assert.equal(parseTodoMeta(meta).id, meta.id)

  assert.equal(parseTodoMeta(null), null)
  assert.equal(parseTodoMeta({ version: 2, id: meta.id, createdAt: meta.createdAt }), null)
  assert.equal(parseTodoMeta({ version: 1, id: 'bad', createdAt: meta.createdAt }), null)
  assert.equal(parseTodoMeta({ version: 1, id: meta.id, createdAt: '' }), null)
  const tolerant = parseTodoMeta({ version: 1, id: meta.id, createdAt: meta.createdAt, attachments: [{ name: 'x', mediaType: 'image/webp' }] })
  assert.equal(tolerant.title, TODO_ATTACH_ONLY)
  assert.equal(tolerant.attachments[0].kind, 'image')
})

// ── E7 排序 ─────────────────────────────────────────────────────────────
test('E7 列表按创建时间倒序；同时间按 id 倒序；非法时间排最后', () => {
  const items = [
    { id: '20261110-060000-aaaaaa', createdAt: '2026-11-10T06:00:00.000Z' },
    { id: '20261110-070000-bbbbbb', createdAt: '2026-11-10T07:00:00.000Z' },
    { id: '20261110-070000-cccccc', createdAt: '2026-11-10T07:00:00.000Z' },
    { id: '20261110-050000-dddddd', createdAt: 'not-a-date' },
  ]
  const sorted = sortTodos(items).map((item) => item.id)
  assert.deepEqual(sorted, [
    '20261110-070000-cccccc',
    '20261110-070000-bbbbbb',
    '20261110-060000-aaaaaa',
    '20261110-050000-dddddd',
  ])
})

// ── E8 固定文案 ─────────────────────────────────────────────────────────
test('E8 Tab/按钮文案逐字锁定（需求原文）', () => {
  assert.equal(TODO_TAB_PRESET, '预存')
  assert.equal(TODO_TAB_TODO, '待办')
  assert.equal(TODO_ADD_LABEL, '增加待办')
})
