/**
 * P1-1 中继附件门禁（ISO 端到端 + 单元）。
 *
 * 判据：
 *  - 显式附件块被解析并剥离，正文保留；
 *  - 消息 content 出现 `file` block，附件写入 fake attachment store；
 *  - 附件失败 ⇒ 降级文本（正文仍投递、不丢件）；
 *  - 旧文本消息（无附件块）行为不变；
 *  - 旧文件名/收据/归档逻辑不变（outbox → sent）。
 *
 * 运行：node test/relay-attachment.test.mjs   （exit 0 = 全绿）
 */
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  apply,
  parseAttachmentBlock,
  sanitizeAttachmentName,
  attachmentsFingerprint,
  isoMentionTextOf,
  isoAbsolutePathsOf,
  assertIsoMentionShapeOf,
} from '../lib/index.js'

const results = []
const test = async (name, fn) => {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log('PASS ' + name)
  } catch (e) {
    results.push({ name, ok: false, error: e })
    console.log('FAIL ' + name + ' :: ' + (e && e.message))
  }
}

// ── 单元：附件块解析 ───────────────────────────────────────────────
await test('unit: 无附件块 ⇒ 原文不动、附件为空', () => {
  const r = parseAttachmentBlock('hello\nworld')
  assert.equal(r.text, 'hello\nworld')
  assert.deepEqual(r.attachments, [])
})

await test('unit: 附件块被剥离并解析 path/name（含 # 注释行）', () => {
  const src = '<!-- relay-attachments\n# comment\nC:\\a\\b.png\nC:\\a\\c.html | 展示.html\n-->\n正文第一行\n正文第二行'
  const r = parseAttachmentBlock(src)
  assert.equal(r.text, '正文第一行\n正文第二行')
  assert.deepEqual(r.attachments, [
    { path: 'C:\\a\\b.png' },
    { path: 'C:\\a\\c.html', name: '展示.html' },
  ])
})

await test('unit: 展示名只取叶子名（去路径/穿越）', () => {
  assert.equal(sanitizeAttachmentName('..\\..\\etc\\passwd', 'x.png'), 'passwd')
  assert.equal(sanitizeAttachmentName('', 'C:\\tmp\\a b.png'), 'a b.png')
  assert.equal(sanitizeAttachmentName('', ''), 'attachment')
})

await test('unit: 附件指纹稳定且不含字节', () => {
  const a = [{ path: 'C:\\x.png' }, { path: 'C:\\y.html', name: 'y.html' }]
  assert.equal(attachmentsFingerprint(a), attachmentsFingerprint(JSON.parse(JSON.stringify(a))))
  assert.equal(attachmentsFingerprint([]), '')
})

// ── ISO 端到端：真 apply + fake ctx/store/agent ─────────────────────
const base = join(tmpdir(), 'relay-attach-test-' + Date.now().toString(36))
const dirs = ['outbox', 'inbox', 'state', 'sent', 'failed', 'failed-archive', 'log']
for (const d of dirs) mkdirSync(join(base, d), { recursive: true })

// 测试用真文件：1 个 PNG + 1 个 HTML
const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const pngPath = join(base, 'evidence.png')
const htmlPath = join(base, 'page.html')
writeFileSync(pngPath, pngBytes)
writeFileSync(htmlPath, '<html><body>evidence</body></html>')

const AGENT_ID = 'session-iso-test'
const AGENT_A = 'session-a-test'
const captured = []
const capturedA = []
const savedRefs = []
const fakeCtx = {
  logger: { warn: () => {}, info: () => {} },
  get: (key) => {
    if (key === 'attachments') {
      return {
        saveFile: async ({ data, name }) => {
          const ref = {
            attachmentId: 'att-' + savedRefs.length,
            name: name || 'file',
            bytes: data.byteLength,
          }
          savedRefs.push({ ref, bytes: Buffer.from(data) })
          return ref
        },
      }
    }
    return undefined
  },
  agents: {
    get: (id) => id === AGENT_ID
      ? { id, followup: (m) => captured.push(m) }
      : (id === AGENT_A ? { id, followup: (m) => capturedA.push(m) } : undefined),
    list: () => [{ id: AGENT_ID }, { id: AGENT_A }],
    resume: async () => ({ ok: true }),
  },
  interval: (fn) => { fakeCtx.__tickFn = fn; return () => {} },
  effect: (fn) => { fn(); return () => {} },
}
const tickWait = async (predicate, timeoutMs = 8000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    if (predicate()) return true
    await new Promise((r) => setTimeout(r, 50))
    if (fakeCtx.__tickFn) await fakeCtx.__tickFn()
  }
  return false
}
writeFileSync(join(base, 'session-map.json'), JSON.stringify({
  self: 'A',
  slots: { A: AGENT_A, ISO: AGENT_ID },
}))

apply(fakeCtx, {
  base,
  self: 'A',
  pollMs: 600000,
  autoWake: false,
  crashSlot: 'CR',
})

await test('unit: ISO 路径提取两条；无路径取首句；超80字截断', () => {
  const two = '已生成：@' + pngPath + ' @' + htmlPath
  assert.deepEqual(isoAbsolutePathsOf(two), [pngPath, htmlPath])
  const mention = isoMentionTextOf(two)
  assert.equal(mention, '已生成：@' + pngPath + ' @' + htmlPath)
  const first = isoMentionTextOf('这是第一句。这是第二句。')
  assert.equal(first, '这是第一句')
  const long = isoMentionTextOf('甲'.repeat(100) + '。')
  assert.equal(long.length, 80)
})

await test('red-check: 旧「text+file block」形态必须被判失败（先红）', () => {
  assert.throws(
    () => assertIsoMentionShapeOf([{ type: 'text', text: 'x' }, { type: 'file', attachment: {} }]),
    /E_ISO_NOT_TEXT_ONLY/,
  )
})

await test('e2e: to-ISO 两路径 ⇒ 1 个 text block、0 file block、attachments=0', async () => {
  const fname = 'to-ISO-iso-mention-two-paths.md'
  writeFileSync(join(base, 'outbox', fname), '已生成：@' + pngPath + ' @' + htmlPath + '\n')
  const ok = await tickWait(() => existsSync(join(base, 'sent', fname)))
  assert.equal(ok, true, 'outbox 未被投递/归档')
  const msg = captured[captured.length - 1]
  assert.equal(msg.content.length, 1, '只允许 1 个 block')
  assert.equal(msg.content[0].type, 'text')
  assert.equal(msg.content.filter((b) => b.type === 'file').length, 0)
  const text = assertIsoMentionShapeOf(msg.content)
  assert.ok(text.includes('@' + pngPath))
  assert.ok(text.includes('@' + htmlPath))
  assert.ok(!text.includes('\n'), '只能一句短话')
  assert.ok(!text.includes('relay-attachments'))
  const receipt = readFileSync(join(base, 'state', 'outbox-' + fname + '.done'), 'utf8')
  assert.ok(receipt.includes('SENT -> ISO'))
  assert.ok(receipt.includes('attachments=0'))
})

await test('e2e: to-ISO 旧附件块 ⇒ 只变 @ 文字链、不再发 file block', async () => {
  const fname = 'to-ISO-iso-mention-legacy-block.md'
  writeFileSync(join(base, 'outbox', fname),
    '<!-- relay-attachments\n' + pngPath + '\n' + htmlPath + ' | page.html\n-->\n六块正文不应出现\n')
  const ok = await tickWait(() => existsSync(join(base, 'sent', fname)))
  assert.equal(ok, true)
  const msg = captured[captured.length - 1]
  assert.equal(msg.content.length, 1)
  const text = assertIsoMentionShapeOf(msg.content)
  assert.ok(text.includes('@' + pngPath))
  assert.ok(text.includes('@' + htmlPath))
  assert.ok(!text.includes('六块正文不应出现'))
  assert.ok(!text.includes('relay-attachments'))
  const receipt = readFileSync(join(base, 'state', 'outbox-' + fname + '.done'), 'utf8')
  assert.ok(receipt.includes('attachments=0'))
})

await test('e2e: to-ISO 无路径 ⇒ 正文第一句（≤80）', async () => {
  const fname = 'to-ISO-iso-mention-first-sentence.md'
  writeFileSync(join(base, 'outbox', fname), '这是第一句短话。这是第二句。\n')
  const ok = await tickWait(() => existsSync(join(base, 'sent', fname)))
  assert.equal(ok, true)
  const msg = captured[captured.length - 1]
  assert.equal(msg.content.length, 1)
  const text = assertIsoMentionShapeOf(msg.content)
  assert.equal(text, '这是第一句短话')
})

await test('e2e: to-A 附件行为不变（只改 to-ISO）', async () => {
  const fname = 'to-A-p1-attach-e2e.md'
  writeFileSync(join(base, 'outbox', fname),
    '<!-- relay-attachments\n' + pngPath + '\n-->\nA 正文\n')
  const ok = await tickWait(() => existsSync(join(base, 'sent', fname)))
  assert.equal(ok, true)
  assert.equal(capturedA.length, 1)
  const msg = capturedA[0]
  assert.equal(msg.content.length, 2)
  assert.equal(msg.content[0].type, 'text')
  assert.equal(msg.content[1].type, 'file')
  const receipt = readFileSync(join(base, 'state', 'outbox-' + fname + '.done'), 'utf8')
  assert.ok(receipt.includes('attachments=1'))
})

try { rmSync(base, { recursive: true, force: true }) } catch (e) {}

const failed = results.filter((r) => !r.ok)
console.log('\nsummary: ' + (results.length - failed.length) + '/' + results.length + ' passed')
process.exit(failed.length === 0 ? 0 : 1)
