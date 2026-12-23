#!/usr/bin/env node
/**
 * freeze-switch.selftest.mjs —— 门禁自检（必红 + 必绿）
 *
 * 只在系统临时目录建夹具；不写仓库、不读本机真实基线。
 * 运行：node support/freeze-switch.selftest.mjs
 * 退出码：0=全过；1=有失败。
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { approvalBodyOf, sha256Of } from './approval-check.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const FREEZE_SWITCH = join(HERE, 'freeze-switch.mjs')
const APPROVAL_CHECK = join(HERE, 'approval-check.mjs')

const root = mkdtempSync(join(tmpdir(), 'freeze-selftest-'))
const freezeRoot = join(root, 'freeze')
const configPath = join(root, 'automation.config.json')
const currentFile = join(freezeRoot, 'CURRENT.json')
const results = []

function writeJson (p, obj) { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, JSON.stringify(obj, null, 2) + '\n', 'utf8') }
function buildVersion (id, payload) {
  const pkg = join(freezeRoot, id, 'package')
  mkdirSync(pkg, { recursive: true })
  const abs = join(pkg, 'data.txt')
  writeFileSync(abs, payload, 'utf8')
  const bytes = Buffer.byteLength(payload, 'utf8')
  const sha = sha256Of(payload)
  const files = [{ path: 'data.txt', bytes, sha256: sha }]
  const tree = createHash('sha256').update('data.txt\0' + sha + '\n', 'utf8').digest('hex')
  writeJson(join(freezeRoot, id, 'manifest.json'), { version: id, date: '2026-01-01', treeSha256: tree, fileCount: 1, totalBytes: bytes, files })
}
function approvalOf (name, mutate) {
  mkdirSync(join(root, 'refs'), { recursive: true })
  const refRel = 'refs/' + name + '.md'
  writeFileSync(join(root, refRel), 'approved ' + name + '\n', 'utf8')
  const fields = { approvedBy: 'selftest', approvalRef: refRel, approvedAt: '2026-01-01T00:00:00Z' }
  const body = approvalBodyOf(fields)
  const obj = { ...fields, approvalSha256: sha256Of(body) }
  if (typeof mutate === 'function') mutate(obj)
  const p = join(root, 'approval-' + name + '.json')
  writeFileSync(p, JSON.stringify(obj, null, 2) + '\n', 'utf8')
  return p
}
function run (args) {
  const r = spawnSync(process.execPath, [FREEZE_SWITCH, ...args, '--config', configPath], { cwd: root, encoding: 'utf8' })
  return { status: r.status, out: String(r.stdout ?? '').trim(), err: String(r.stderr ?? '').trim() }
}
function currentVersion () {
  try { return JSON.parse(readFileSync(currentFile, 'utf8')).version } catch { return null }
}
function resetCurrent (v) { writeJson(currentFile, { version: v, fileCount: 1, treeSha256: 'x', packagePath: join(freezeRoot, v) }) }
function caseOf (name, fn) {
  try { const ok = fn(); results.push({ name, ok: Boolean(ok) }) } catch (e) { results.push({ name, ok: false, error: String(e?.message ?? e) }) }
}

try {
  writeJson(configPath, { paths: { repoRoot: root }, baseline: { freezeRoot, currentFile, requireApproval: true, guardIntervalMinutes: 5 } })
  buildVersion('v-test-001', 'one\n')
  buildVersion('v-test-002', 'two\n')

  caseOf('无 approval 切换必红', () => {
    resetCurrent('v-test-001')
    const r = run(['--version', 'v-test-002'])
    return r.status === 2 && currentVersion() === 'v-test-001'
  })
  caseOf('缺 approval 字段必红', () => {
    resetCurrent('v-test-001')
    const p = approvalOf('missing', (o) => { delete o.approvalSha256 })
    const r = run(['--version', 'v-test-002', '--approval', p])
    return r.status === 2 && currentVersion() === 'v-test-001'
  })
  caseOf('approvalSha256 不匹配必红', () => {
    resetCurrent('v-test-001')
    const p = approvalOf('badsha', (o) => { o.approvalSha256 = '0'.repeat(64) })
    const r = run(['--version', 'v-test-002', '--approval', p])
    return r.status === 2 && currentVersion() === 'v-test-001'
  })
  caseOf('合法 approval 切换必绿', () => {
    resetCurrent('v-test-001')
    const p = approvalOf('ok')
    const r = run(['--version', 'v-test-002', '--approval', p])
    const backups = readdirSync(freezeRoot).filter((n) => n.startsWith('CURRENT.json.bak-before-'))
    return r.status === 0 && currentVersion() === 'v-test-002' && backups.length >= 1
  })
  caseOf('--dry 不写盘', () => {
    resetCurrent('v-test-001')
    const r = run(['--dry', '--version', 'v-test-002'])
    return r.status === 0 && currentVersion() === 'v-test-001'
  })
  caseOf('--verify 正确包必绿', () => {
    const r = run(['--verify', '--version', 'v-test-002'])
    return r.status === 0
  })
  caseOf('篡改包必红', () => {
    const dataFile = join(freezeRoot, 'v-test-002', 'package', 'data.txt')
    const old = readFileSync(dataFile, 'utf8')
    writeFileSync(dataFile, old + 'tamper\n', 'utf8')
    const r = run(['--verify', '--version', 'v-test-002'])
    writeFileSync(dataFile, old, 'utf8')
    return r.status === 2
  })
  caseOf('approval-check 合法必绿', () => {
    const p = approvalOf('check-ok')
    const r = spawnSync(process.execPath, [APPROVAL_CHECK, '--approval', p, '--repo', root], { cwd: root, encoding: 'utf8' })
    return r.status === 0
  })
  const pass = results.filter((x) => x.ok).length
  const fail = results.length - pass
  console.log('case 总数=' + results.length + ' PASS=' + pass + ' FAIL=' + fail)
  for (const r of results) if (!r.ok) console.log('✖ ' + r.name + (r.error === undefined ? '' : ' (' + r.error + ')'))
  console.log(fail === 0 ? '✓ 门禁自检全过' : '✖ 门禁自检有失败')
  process.exitCode = fail === 0 ? 0 : 1
} finally {
  try { rmSync(root, { recursive: true, force: true }) } catch { /* ignore */ }
}
