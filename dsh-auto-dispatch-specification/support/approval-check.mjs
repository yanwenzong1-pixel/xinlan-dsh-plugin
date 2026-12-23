#!/usr/bin/env node
/**
 * approval-check.mjs —— 基线升级批准文件校验（开源脱敏精简版）
 *
 * 批准文件支持两种格式：
 * 1) JSON：{"approvedBy":"U","approvalRef":"<path or ledger:...>","approvalSha256":"<64 hex>","approvedAt":"..."}
 * 2) 文本（.md/.txt）：每行 `key: value`，至少含 approvedBy / approvalRef / approvalSha256
 *
 * approvalSha256 算法：对“批准正文”做 sha256。
 *   正文 = 固定顺序的 approvedBy、approvalRef、approvedAt 三行（有 approvedAt 才写）。
 *   即正文 = `approvedBy:<v>\napprovalRef:<v>\n` [+ `approvedAt:<v>\n`]
 *   该算法与 JSON/文本格式无关，便于跨环境生成与复核。
 *
 * 用法：
 *   node approval-check.mjs --approval <file> [--repo <dir>] [--json]
 * 退出码：0=通过；2=缺失/格式错/哈希不符/引用不存在。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'

export const APPROVAL_FIELDS = Object.freeze(['approvedBy', 'approvalRef', 'approvalSha256'])

export function sha256Of (text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex')
}

/** 解析批准文件内容；返回 { approvedBy, approvalRef, approvalSha256, approvedAt, extra } */
export function parseApprovalTextOf (text) {
  const raw = String(text ?? '')
  const trimmed = raw.trim()
  if (trimmed.startsWith('{')) {
    const obj = JSON.parse(trimmed)
    return {
      approvedBy: typeof obj.approvedBy === 'string' ? obj.approvedBy.trim() : '',
      approvalRef: typeof obj.approvalRef === 'string' ? obj.approvalRef.trim() : '',
      approvalSha256: typeof obj.approvalSha256 === 'string' ? obj.approvalSha256.trim().toLowerCase() : '',
      approvedAt: typeof obj.approvedAt === 'string' ? obj.approvedAt.trim() : '',
      extra: obj,
    }
  }
  const fields = {}
  for (const line of raw.split(/\r?\n/u)) {
    const m = /^\s*([A-Za-z][A-Za-z0-9_-]*)\s*[:=]\s*(.+?)\s*$/u.exec(line)
    if (m !== null) fields[m[1]] = m[2]
  }
  return {
    approvedBy: String(fields.approvedBy ?? '').trim(),
    approvalRef: String(fields.approvalRef ?? '').trim(),
    approvalSha256: String(fields.approvalSha256 ?? '').trim().toLowerCase(),
    approvedAt: String(fields.approvedAt ?? '').trim(),
    extra: fields,
  }
}

/** 批准正文（用于计算 approvalSha256） */
export function approvalBodyOf (fields) {
  let body = 'approvedBy:' + String(fields.approvedBy ?? '') + '\n'
  body += 'approvalRef:' + String(fields.approvalRef ?? '') + '\n'
  if (String(fields.approvedAt ?? '') !== '') body += 'approvedAt:' + String(fields.approvedAt) + '\n'
  return body
}

/** 引用是否存在：支持相对路径、绝对路径、ledger:<file>#<line> */
export function approvalRefExistsOf (ref, repoRoot) {
  const value = String(ref ?? '').trim()
  if (value === '') return { ok: false, reason: 'approvalRef 为空' }
  const ledger = /^ledger:(.+)#(\d+)$/u.exec(value)
  if (ledger !== null) {
    const file = resolve(repoRoot, ledger[1])
    if (!existsSync(file)) return { ok: false, reason: 'ledger 文件不存在: ' + ledger[1] }
    const lines = readFileSync(file, 'utf8').split(/\r?\n/u)
    const lineNo = Number(ledger[2])
    if (!Number.isInteger(lineNo) || lineNo < 1 || lineNo > lines.length) return { ok: false, reason: 'ledger 行号越界: ' + value }
    return { ok: true, path: file, line: lineNo }
  }
  const p = isAbsolute(value) ? value : resolve(repoRoot, value)
  if (!existsSync(p)) return { ok: false, reason: 'approvalRef 指向的文件不存在: ' + value }
  return { ok: true, path: p }
}

/**
 * 全量校验。
 * @returns {{ ok: boolean, code: string, reason: string, approvedBy?: string, approvalRef?: string, approvalSha256?: string }}
 */
export function checkApprovalOf (input = {}) {
  const approvalPath = String(input.approvalPath ?? '').trim()
  const repoRoot = resolve(String(input.repoRoot ?? process.cwd()))
  if (approvalPath === '') return { ok: false, code: 'E_NO_APPROVAL', reason: '缺少 --approval <file>' }
  const abs = isAbsolute(approvalPath) ? approvalPath : resolve(process.cwd(), approvalPath)
  if (!existsSync(abs)) return { ok: false, code: 'E_APPROVAL_FILE', reason: 'approval 文件不存在: ' + approvalPath }
  let fields
  try {
    fields = parseApprovalTextOf(readFileSync(abs, 'utf8'))
  } catch (e) {
    return { ok: false, code: 'E_APPROVAL_FORMAT', reason: 'approval 文件解析失败: ' + String(e?.message ?? e) }
  }
  for (const key of APPROVAL_FIELDS) {
    if (String(fields[key] ?? '').trim() === '') return { ok: false, code: 'E_APPROVAL_FIELD', reason: '缺少字段: ' + key }
  }
  const body = approvalBodyOf(fields)
  const actual = sha256Of(body)
  if (!/^[a-f0-9]{64}$/u.test(fields.approvalSha256)) return { ok: false, code: 'E_APPROVAL_FIELD', reason: 'approvalSha256 不是 64 位 hex' }
  if (actual !== fields.approvalSha256) {
    return { ok: false, code: 'E_APPROVAL_SHA', reason: 'approvalSha256 不匹配：期望 ' + actual.slice(0, 16) + '…，文件 ' + fields.approvalSha256.slice(0, 16) + '…' }
  }
  const ref = approvalRefExistsOf(fields.approvalRef, repoRoot)
  if (!ref.ok) return { ok: false, code: 'E_APPROVAL_REF', reason: ref.reason }
  return { ok: true, code: 'OK', reason: 'approval 有效', approvedBy: fields.approvedBy, approvalRef: fields.approvalRef, approvalSha256: fields.approvalSha256, approvedAt: fields.approvedAt, actualSha256: actual }
}

const isCli = process.argv[1] !== undefined && resolve(process.argv[1]).replace(/\\/gu, '/').endsWith('/approval-check.mjs')
if (isCli) {
  const args = process.argv.slice(2)
  const argOf = (name, fallback = '') => { const i = args.indexOf(name); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback }
  const result = checkApprovalOf({ approvalPath: argOf('--approval'), repoRoot: argOf('--repo', process.cwd()) })
  if (args.includes('--json')) console.log(JSON.stringify(result, null, 2))
  else console.log((result.ok ? '✓ ' : '✖ ') + String(result.code) + ' ' + String(result.reason))
  process.exit(result.ok ? 0 : 2)
}
