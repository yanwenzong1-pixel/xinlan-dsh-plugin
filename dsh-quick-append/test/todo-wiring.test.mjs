/**
 * 「待办」客户端接线门禁（v0.6.0，TDD 先红后绿）。
 *
 * 与 command-wiring 同口径：客户端源码不被 tsc 检查，所以静态断言"接线是否正确"：
 *   · 两个浮层的头部 = Tab 栏 + 最右「增加待办」（替换原「N 条」计数位）；
 *   · 存 = 抓输入区正文 + 附件 → POST /todos → 成功后清空输入区（消费）；
 *   · 取回 = GET 一条 → 覆盖输入区（非空先确认）→ **成功后才 DELETE**（消费，不可恢复）；
 *   · 宿主侧路由与本地文件仓同源（TODO_API_PATH / resolveTodoRoot / createTodoStore）。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const raw = readFileSync(join(root, 'src', 'client', 'index.ts'), 'utf8')
const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')
const hostRaw = readFileSync(join(root, 'src', 'index.ts'), 'utf8')
const hostCode = hostRaw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')

/** 取两个标记之间的源码片段（结束标记必须给，理由见 command-wiring 的 bodyFrom）。 */
function bodyFrom(startMarker, stopMarker) {
  const at = raw.indexOf(startMarker)
  assert.ok(at > 0, `未找到源码片段：${startMarker}`)
  const end = raw.indexOf(stopMarker, at)
  assert.ok(end > at, `未找到片段结束标记：${stopMarker}`)
  return raw.slice(at, end)
}

// ── W1 Tab 栏与「增加待办」 ─────────────────────────────────────────────
test('W1 菜单与弹窗头部都是「预存 / 待办」Tab + 最右「增加待办」，原「N 条」计数位已下线', () => {
  assert.match(raw, /TODO_TAB_PRESET/, '缺少「预存」Tab 文案')
  assert.match(raw, /TODO_TAB_TODO/, '缺少「待办」Tab 文案')
  const heads = code.match(/dsh-qa-tab-head/g) ?? []
  assert.ok(heads.length >= 2, `菜单与弹窗两个头部都必须渲染 Tab 栏（实际 ${heads.length} 处）`)
  const addButtons = code.match(/dsh-qa-add-todo/g) ?? []
  assert.ok(addButtons.length >= 2, `两个头部都必须有「增加待办」按钮（实际 ${addButtons.length} 处）`)
  assert.ok(!/String\(commandList\.length\) \+ ' 条'/.test(code), '「N 条」计数不得再出现在头部（位置已让给「增加待办」）')
  assert.match(raw, /role: 'tab'/, 'Tab 必须有 role=tab（可访问性）')
  assert.match(raw, /'aria-selected': menuTab === 'preset'/, '菜单 Tab 选中态必须走 aria-selected')
  assert.match(raw, /'aria-selected': dialogTab === 'preset'/, '弹窗 Tab 选中态必须走 aria-selected')
})

// ── W2 存为待办：抓正文 + 附件，POST 后清空输入区 ─────────────────────────
test('W2「增加待办」= 抓正文+附件 → POST /todos → 成功后清空输入区（消费）', () => {
  const body = bodyFrom('const saveTodoFromComposer = useCallback(', '\n  /** 取回并消费一条待办')
  assert.match(body, /attachmentIdsOf\(input\)/, '必须从输入区取当前附件 id')
  assert.match(body, /resolveDraftAttachments/, '必须用会话服务把附件 id 解析成浏览器 File')
  assert.match(body, /fileToTodoPayload\(/, '附件必须转成 base64 载荷')
  assert.match(body, /todoUrlPath\('\/todos'\)/, '必须 POST 到宿主 /todos')
  assert.match(body, /text: currentDraft/, '必须带当前正文原文')
  assert.match(body, /removeDraftAttachments\(attachmentIds\)/, '存完必须摘掉输入区附件（消费）')
  assert.match(body, /inputActions\.setDraft\(''\)/, '存完必须清空输入区正文（消费）')
  const postAt = body.indexOf("todoUrlPath('/todos')")
  const removeAt = body.indexOf('removeDraftAttachments(attachmentIds)')
  assert.ok(postAt > 0 && removeAt > postAt, '必须先确认宿主保存成功，再清空输入区（顺序反了会丢内容）')
  assert.match(body, /TODO_EMPTY_TOAST/, '输入区为空必须先拦下并提示')
})

// ── W3 取回并消费：覆盖确认 + 成功后才删 ────────────────────────────────
test('W3 取回 = 覆盖输入区（非空先确认）→ 恢复成功后才 DELETE（失败保留待办）', () => {
  const body = bodyFrom('const restoreTodo = useCallback(', '\n  /** 关闭弹窗的脏检查')
  assert.match(raw, /TODO_CONSUME_CONFIRM/, '覆盖确认文案必须渲染（输入区非空时先问）')
  assert.match(body, /const hasContent = currentDraft !== ''/, '必须先判断输入区是否已有内容')
  assert.match(body, /todoConfirmId/, '确认态必须走 todoConfirmId（内联确认）')
  assert.match(body, /createDrafts/, '图片/附件必须用会话服务重建 draft 附件')
  assert.match(body, /addAttachments/, '重建后必须挂回输入区')
  assert.match(body, /inputActions\.setDraft\(String\(body\.text/, '取回正文必须覆盖输入区草稿')
  const setDraftAt = body.indexOf('inputActions.setDraft(String(body.text')
  const deleteAt = body.indexOf("method: 'DELETE'")
  assert.ok(deleteAt > setDraftAt, 'DELETE（消费）必须发生在恢复成功之后')
  assert.match(body, /TODO_RESTORED_TEXT/, '取回成功必须给"已消费不可恢复"的提示')
  assert.match(body, /TODO_CONSUME_FAILED/, '失败必须给可见提示（且此时不删待办）')
  assert.match(body, /throw new Error\('附件无法恢复/, '会话服务不可用时必须放弃恢复并保留待办')
  assert.match(raw, /onClick: \(\) => \{ void restoreTodo\(todo\.id\) \}/, '列表行必须可点击取回')
})

// ── W4 列表读取：打开/切换 Tab 才拉取，且走宿主 API ───────────────────────
test('W4 列表：切到「待办」Tab 才拉取（预存 Tab 不联网），行内含时间与附件数', () => {
  assert.match(raw, /todoUrlPath\('\/todos'\)/, '列表必须来自宿主 GET /todos')
  assert.match(raw, /menuTab !== 'todo'/, '菜单侧只在「待办」Tab 拉取')
  assert.match(raw, /dialogTab !== 'todo'/, '弹窗侧只在「待办」Tab 拉取')
  assert.match(raw, /formatTodoTime\(todo\.createdAt\)/, '行内必须显示创建时间')
  assert.match(raw, /todoAttachmentCountText\(todo\.attachments\.length\)/, '行内必须显示附件数')
  assert.match(raw, /TODO_EMPTY_STATE/, '空态文案必须渲染')
  assert.match(raw, /refreshTodoList/, '必须有统一的列表刷新入口')
  assert.ok(!code.includes('dsh-quick-append.todos'), '待办不得走 localStorage（存储已在本地文件仓，单一来源）')
})

// ── W5 交互边界：待办 Tab 不沿用预存键盘语义 ──────────────────────────────
test('W5「待办」Tab 不启用预存命令的 ↑↓/Enter 语义；关闭即复位 Tab', () => {
  const body = bodyFrom('// 菜单键盘：Esc 关闭并回焦按钮', '\n  // 菜单关闭时机')
  assert.match(body, /menuTab !== 'preset'/, '待办 Tab 必须跳过预存键盘语义（否则 Enter 会插入命令正文）')
  assert.match(code, /setMenuTab\('preset'\)/, '重开菜单必须回到「预存」Tab')
  assert.match(code, /setDialogTab\('preset'\)/, '关闭弹窗必须复位「预存」Tab')
})

// ── W6 宿主路由与本地文件仓 ─────────────────────────────────────────────
test('W6 宿主：/todos 增/列/读/删四路由，存储根来自 DSH_HOME，坏输入 400', () => {
  assert.match(hostCode, /rel === '\/todos' && req\.method === 'POST'/, '缺创建路由')
  assert.match(hostCode, /rel === '\/todos' && req\.method === 'GET'/, '缺列表路由')
  assert.match(hostCode, /\/\^\\\/todos\\\/\(\[A-Za-z0-9-\]\{8,64\}\)\$/, '缺单条路由（且必须白名单 id 长度/字符）')
  assert.match(hostCode, /method === 'DELETE'/, '缺消费删除路由')
  assert.match(hostCode, /createTodoStore\(resolveTodoRoot\(\)\)/, '宿主必须用本地文件仓（不要内存态）')
  assert.match(hostCode, /error instanceof TodoInputError \? 400 : 500|error instanceof TodoInputError \|\| error instanceof CommandInputError/, '输入错误必须 400、IO 错误 500')
  assert.match(hostCode, /TODO_API_PATH/, '路由前缀必须取自叶子常量（单一来源）')
})

test('W7 客户端 API 前缀与宿主同源（TODO_API_PATH），且只经 HTTP 访问文件仓', () => {
  assert.match(raw, /TODO_API_PATH/, '客户端必须用叶子常量拼 URL，不得手写字面量')
  assert.match(raw, /function todoUrlPath\(/, '必须只有一个 URL 组装出口')
  assert.ok(!/node:fs|require\('fs'\)/.test(raw), '客户端不得直接碰 fs（文件仓只在宿主半）')
})

// ── W8 附件载荷编码（2026-12-11 真机 bug 回归锁）─────────────────────────
test('W8 附件载荷必须是已编码字符串：fileToTodoPayload 必须 await bytesToBase64（少写 await 时 data 变成 Promise ⇒ 宿主报"不是合法 base64"）', () => {
  const body = bodyFrom('async function fileToTodoPayload', '\n}')
  assert.match(body, /const buffer = await file\.arrayBuffer\(\)/, '必须先读出 ArrayBuffer')
  assert.match(body, /data: await bytesToBase64\(buffer\)/, '必须 await 编码结果 —— 否则 JSON 序列化后 data 是 {}，带图/带附件的待办永远存不进去')
  assert.ok(!/data: bytesToBase64\(buffer\)/.test(body), '不得出现未 await 的旧写法')
  assert.match(raw, /async function bytesToBase64/, '编码函数是异步的（这条断言就是 bug 的根因）')
})

// ── W9 宿主全局命令仓：GET/PUT /commands 与 DSH_HOME 存储根 ──────────────
test('W9 宿主：/commands GET/PUT 两路由，存储根来自 DSH_HOME，输入错误 400', () => {
  assert.match(hostCode, /rel === '\/commands' && req\.method === 'GET'/, '缺预存命令读取路由')
  assert.match(hostCode, /rel === '\/commands' && req\.method === 'PUT'/, '缺预存命令写入路由')
  assert.match(hostCode, /createCommandStoreFile\(resolveCommandRoot\(\)\)/, '宿主必须用本地文件仓（不要内存态）')
  assert.match(hostCode, /CommandInputError/, '非法整包必须能映射成 400')
})
