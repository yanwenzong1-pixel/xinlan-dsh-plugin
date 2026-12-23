#!/usr/bin/env node
/**
 * freeze-switch.mjs —— 基线切换器（开源脱敏精简版）
 *
 * 能力：
 *   --dry --version <id>      只计算计划，不写盘
 *   --version <id>            切换 CURRENT（必须带 --approval；先校验批准）
 *   --verify --version <id>   校验基线包与 manifest 一致
 *
 * 规则：
 *   · 路径来自 automation.config.json 的 baseline 段，不硬编码本机路径；
 *   · 切换前必须校验 approval 文件（approvedBy / approvalRef / approvalSha256）；
 *   · 缺批准 ⇒ exit 2，且不写 CURRENT；
 *   · 切换时备份旧 CURRENT → 原子写 → 回读自检；
 *   · 任何失败非 0，并打印明确 code/reason。
 *
 * 用法：
 *   node freeze-switch.mjs --version v-xxx-001 --approval approvals/xxx.md [--config <file>] [--dry]
 *   node freeze-switch.mjs --verify --version v-xxx-001 [--config <file>]
 */
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { checkApprovalOf } from './approval-check.mjs'

const args = process.argv.slice(2)
const has = (name) => args.includes(name)
const argOf = (name, fallback = '') => { const i = args.indexOf(name); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback }
const fail = (code, reason, extra = {}) => {
  console.log(JSON.stringify({ ok: false, code, reason, ...extra }, null, 2))
  process.exit(2)
}
const sha256OfFile = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
const isDir = (p) => { try { return statSync(p).isDirectory() } catch { return false } }
const isFile = (p) => { try { return statSync(p).isFile() } catch { return false } }

const configPath = resolve(argOf('--config', join(process.cwd(), 'automation.config.json')))
if (!isFile(configPath)) fail('E_CONFIG', 'automation.config.json 不存在: ' + configPath)
let config
try { config = JSON.parse(readFileSync(configPath, 'utf8')) } catch (e) { fail('E_CONFIG', '配置不是合法 JSON: ' + String(e?.message ?? e)) }
const baseline = config.baseline
if (baseline === undefined || baseline === null || typeof baseline !== 'object') fail('E_CONFIG', '缺少 baseline 段')
const repoRoot = resolve(String(config.paths?.repoRoot ?? dirname(configPath)))
const freezeRoot = resolve(String(baseline.freezeRoot ?? ''))
if (String(baseline.freezeRoot ?? '') === '') fail('E_CONFIG', '缺少 baseline.freezeRoot')
const currentFile = resolve(String(baseline.currentFile ?? join(freezeRoot, 'CURRENT.json')))
const version = String(argOf('--version', '')).trim()
if (!/^[A-Za-z0-9._-]{1,64}$/u.test(version)) fail('E_VERSION', '必须提供合法 --version <id>（字母数字.-_，≤64）')
const pkgDir = join(freezeRoot, version)
const manifestPath = join(pkgDir, 'manifest.json')
const packageRoot = join(pkgDir, 'package')

function verifyPackageOf () {
  if (!isFile(manifestPath)) fail('E_PACKAGE', 'manifest.json 不存在: ' + manifestPath)
  let manifest
  try { manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) } catch (e) { fail('E_MANIFEST', 'manifest 解析失败: ' + String(e?.message ?? e)) }
  if (!Array.isArray(manifest.files)) fail('E_MANIFEST', 'manifest.files 不是数组')
  const problems = []
  for (const f of manifest.files) {
    const rel = String(f.path ?? '')
    const abs = resolve(packageRoot, rel)
    if (!isFile(abs)) { problems.push('missing:' + rel); continue }
    if (sha256OfFile(abs) !== String(f.sha256 ?? '')) problems.push('changed:' + rel)
  }
  if (manifest.fileCount !== undefined && manifest.fileCount !== manifest.files.length) problems.push('fileCount 不一致: manifest=' + String(manifest.fileCount) + ' files=' + String(manifest.files.length))
  if (manifest.totalBytes !== undefined) {
    const total = manifest.files.reduce((a, f) => a + Number(f.bytes ?? 0), 0)
    if (total !== manifest.totalBytes) problems.push('totalBytes 不一致: manifest=' + String(manifest.totalBytes) + ' 实算=' + String(total))
  }
  if (problems.length > 0) fail('E_VERIFY', '基线包校验失败', { problems: problems.slice(0, 10), problemCount: problems.length })
  return manifest
}

const manifest = verifyPackageOf()
if (has('--verify')) {
  console.log(JSON.stringify({ ok: true, code: 'VERIFY_OK', version, fileCount: manifest.files.length, treeSha256: manifest.treeSha256 ?? null }, null, 2))
  process.exit(0)
}

let current = null
if (isFile(currentFile)) {
  try { current = JSON.parse(readFileSync(currentFile, 'utf8')) } catch (e) { fail('E_CURRENT', 'CURRENT 解析失败: ' + String(e?.message ?? e)) }
}
const plan = {
  version,
  treeSha256: manifest.treeSha256 ?? null,
  fileCount: manifest.files.length,
  fromVersion: current?.version ?? null,
  currentFile,
  packageDir: pkgDir,
  changed: current?.treeSha256 !== undefined && manifest.treeSha256 !== undefined ? current.treeSha256 !== manifest.treeSha256 : true,
}
if (has('--dry')) {
  console.log(JSON.stringify({ ok: true, code: 'DRY', plan }, null, 2))
  process.exit(0)
}

// 切换必须带批准
const requireApproval = baseline.requireApproval !== false
let approval = null
if (requireApproval) {
  approval = checkApprovalOf({ approvalPath: argOf('--approval'), repoRoot })
  if (!approval.ok) fail(approval.code, approval.reason)
}
if (baseline.freezeRoot === undefined) fail('E_CONFIG', '缺少 baseline.freezeRoot')

mkdirSync(dirname(currentFile), { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/gu, '-')
let backup = ''
if (isFile(currentFile)) {
  backup = currentFile + '.bak-before-' + version + '-' + stamp
  copyFileSync(currentFile, backup)
}
const next = {
  version,
  fileCount: manifest.files.length,
  totalBytes: manifest.totalBytes ?? manifest.files.reduce((a, f) => a + Number(f.bytes ?? 0), 0),
  treeSha256: manifest.treeSha256 ?? null,
  date: new Date().toISOString().slice(0, 10),
  createdAt: new Date().toISOString(),
  previousVersion: current?.version ?? null,
  approvedBy: approval?.approvedBy ?? null,
  approvalRef: approval?.approvalRef ?? null,
  approvalSha256: approval?.approvalSha256 ?? null,
  packagePath: pkgDir,
}
const tmp = currentFile + '.tmp-' + String(process.pid)
try {
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8')
  renameSync(tmp, currentFile)
} catch (e) {
  fail('E_WRITE', '写 CURRENT 失败: ' + String(e?.message ?? e), { tmp })
}
let readback
try { readback = JSON.parse(readFileSync(currentFile, 'utf8')) } catch (e) { fail('E_READBACK', '回读 CURRENT 失败: ' + String(e?.message ?? e)) }
if (readback.version !== version) fail('E_READBACK', '回读版本不一致: ' + String(readback.version))
console.log(JSON.stringify({ ok: true, code: 'SWITCHED', version, previousVersion: next.previousVersion, fileCount: next.fileCount, treeSha256: next.treeSha256, backup, approval: approval === null ? null : { approvedBy: approval.approvedBy, approvalRef: approval.approvalRef, approvalSha256: approval.approvalSha256 } }, null, 2))
