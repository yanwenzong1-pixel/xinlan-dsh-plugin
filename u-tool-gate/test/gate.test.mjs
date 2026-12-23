import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHmac, randomBytes, scryptSync } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decide } from '../lib/index.js'

const base = mkdtempSync(join(tmpdir(), 'u-tool-gate-full-'))
mkdirSync(join(base, 'local', 'protocol'), { recursive: true })
mkdirSync(join(base, 'local', 'ops'), { recursive: true })
mkdirSync(join(base, 'local', 'tools'), { recursive: true })
mkdirSync(join(base, 'automation-freeze'), { recursive: true })
mkdirSync(join(base, 'release'), { recursive: true })
mkdirSync(join(base, 'local', 'secret'), { recursive: true })
writeFileSync(join(base, 'local', 'protocol', 'session-map.json'), JSON.stringify({ slots: { U: 'u-test' } }))
writeFileSync(join(base, 'local', 'ops', 'pin-locked.json'), JSON.stringify({
  entries: [
    { pattern: 'automation-freeze/**', reason: 'baseline PIN' },
    { pattern: 'release/**', reason: 'C channel' },
    { pattern: 'local/tools/freeze-switch.mjs', reason: 'switch PIN' },
  ],
}))
const cfg = { sessionMapPath: join(base, 'local', 'protocol', 'session-map.json'), pinLockedPath: join(base, 'local', 'ops', 'pin-locked.json') }
const p = (rel) => join(base, rel)

test('green: U 项目内写/读默认放行', () => {
  assert.equal(decide(cfg, 'write', { file_path: p('local/todo-list-simple.md') }).kind, 'allow')
  assert.equal(decide(cfg, 'write', { file_path: p('local/lock-test.tmp') }).kind, 'allow')
  assert.equal(decide(cfg, 'read', { file_path: p('local/todo-list-simple.md') }).kind, 'allow')
})

test('green: U pwsh 普通只读/校验命令放行', () => {
  assert.equal(decide(cfg, 'pwsh', { command: 'node scripts/check.mjs' }).kind, 'allow')
  assert.equal(decide(cfg, 'pwsh', { command: 'node local/tools/wf-doctor.mjs' }).kind, 'allow')
})

test('red: PIN 锁定项需 E_U_PIN_REQUIRED', () => {
  for (const target of [p('automation-freeze/CURRENT.json'), p('release/x.js'), p('local/tools/freeze-switch.mjs')]) {
    const r = decide(cfg, 'write', { file_path: target })
    assert.equal(r.kind, 'deny', target)
    assert.ok(r.reason.startsWith('E_U_PIN_REQUIRED'), r.reason)
  }
})

test('red: 项目根外写需 PIN', () => {
  const r = decide(cfg, 'write', { file_path: 'C:\\outside\\x.txt' })
  assert.equal(r.kind, 'deny')
  assert.ok(r.reason.startsWith('E_U_PIN_REQUIRED'))
})

test('red: 凭据只读阻断 ⇒ E_U_SECRET_READ', () => {
  for (const rel of ['local/secret/baseline-pin.json', 'local/secret/.env', 'local/secret/a.pem', 'local/secret/id_rsa']) {
    const r = decide(cfg, 'read', { file_path: p(rel) })
    assert.equal(r.kind, 'deny', rel)
    assert.ok(r.reason.startsWith('E_U_SECRET_READ'), r.reason)
  }
})

test('red: 破坏性命令需确认 ⇒ E_U_DESTRUCTIVE_NEEDS_CONFIRM', () => {
  for (const command of ['rm -rf x', 'git reset --hard', 'git clean -fdx', 'format c:', 'rmdir /s x', 'robocopy a b /MIR', 'DROP TABLE x']) {
    const r = decide(cfg, 'pwsh', { command })
    assert.equal(r.kind, 'deny', command)
    assert.ok(r.reason.startsWith('E_U_DESTRUCTIVE_NEEDS_CONFIRM'), r.reason)
  }
})

test('green: 普通 git status / check.mjs / rm 单文件放行', () => {
  for (const command of ['git status', 'node scripts/check.mjs', 'rm local/tmp/probe.txt']) {
    assert.equal(decide(cfg, 'pwsh', { command }).kind, 'allow', command)
  }
})

test('red: pwsh 读凭据 ⇒ E_U_SECRET_READ', () => {
  const r = decide(cfg, 'pwsh', { command: 'cat C:/work/.dsh/baseline-pin.json' })
  assert.equal(r.kind, 'deny')
  assert.ok(r.reason.startsWith('E_U_SECRET_READ'))
})

// u-gov-pin-r1：PIN token（哈希+nonce/15m/精确scope/一次性）；无 token 拒写账本；U 不能自签。
const dgRoot = mkdtempSync(join(tmpdir(), 'u-dispatch-gate-'))
mkdirSync(join(dgRoot, 'local', 'protocol'), { recursive: true })
mkdirSync(join(dgRoot, 'local', 'tmp'), { recursive: true })
mkdirSync(join(dgRoot, 'local', 'ops'), { recursive: true })
mkdirSync(join(dgRoot, 'plugins', 'x', 'src'), { recursive: true })
mkdirSync(join(dgRoot, 'release', 'scripts'), { recursive: true })
writeFileSync(join(dgRoot, 'local', 'protocol', 'session-map.json'), JSON.stringify({ slots: { U: 'u-test' } }))
const govPinPath = join(dgRoot, 'local', 'ops', 'u-gov-pin.json')
const govTokenPath = join(dgRoot, 'local', 'tmp', 'u-direct-auth.json')
const dgCfg = { sessionMapPath: join(dgRoot, 'local', 'protocol', 'session-map.json'), pinLockedPath: join(dgRoot, 'local', 'ops', 'none.json'), govPinPath, govTokenPath }
const dp = (rel) => join(dgRoot, rel)
const PIN = '123456'
function seedPin () {
  const salt = randomBytes(16)
  const hashB64 = scryptSync(PIN, salt, 32).toString('base64')
  writeFileSync(govPinPath, JSON.stringify({ schema: 'u-gov-pin/v1', kdf: 'scrypt', saltB64: salt.toString('base64'), hashB64, tokenKeyB64: randomBytes(32).toString('base64') }))
  return hashB64
}
function issue (scope, hashB64, over = {}) {
  const nonce = randomBytes(8).toString('hex')
  const issuedAt = new Date().toISOString()
  const t = { nonce, scope, issuedAt, expiresAt: new Date(over.expiresAt ?? Date.now() + 900000).toISOString(), pinHash: hashB64, issuer: over.issuer ?? 'user' }
  const key = JSON.parse(readFileSync(govPinPath, 'utf8')).tokenKeyB64
  const canon = JSON.stringify(['nonce', 'scope', 'issuedAt', 'expiresAt', 'pinHash', 'issuer'].map((k) => [k, String(t[k] ?? '')]))
  t.signature = over.sig ?? createHmac('sha256', Buffer.from(key, 'base64')).update(canon).digest('hex')
  writeFileSync(govTokenPath, JSON.stringify({ schema: 'u-gov-token/v1', ...t }))
  return t
}

test('DG-1 无 token 写 plugins ⇒ E_U_GOV_TOKEN_REQUIRED', () => {
  rmSync(govTokenPath, { force: true })
  const r = decide(dgCfg, 'write', { file_path: dp('plugins/x/src/index.ts') })
  assert.equal(r.kind, 'deny')
  assert.match(r.reason, /E_U_GOV_TOKEN_REQUIRED/u)
})

test('DG-2 精确 scope token ⇒ 放行且一次性', () => {
  const h = seedPin(); issue('plugins/x/src/index.ts', h)
  const first = decide(dgCfg, 'write', { file_path: dp('plugins/x/src/index.ts') })
  assert.equal(first.kind, 'allow', JSON.stringify(first))
  const b = decide(dgCfg, 'write', { file_path: dp('plugins/x/src/index.ts') })
  assert.equal(b.kind, 'deny')
})

test('DG-3 过期/scope 不符/伪造签名 ⇒ 拒绝', () => {
  const h = seedPin()
  issue('plugins/x/src/index.ts', h, { expiresAt: Date.now() - 1000 })
  assert.match(decide(dgCfg, 'write', { file_path: dp('plugins/x/src/index.ts') }).reason, /E_U_GOV_TOKEN_EXPIRED/u)
  issue('plugins/x/src/other.ts', h)
  assert.match(decide(dgCfg, 'write', { file_path: dp('plugins/x/src/index.ts') }).reason, /E_U_GOV_TOKEN_SCOPE/u)
  issue('plugins/x/src/index.ts', h, { sig: '00'.repeat(32) })
  assert.match(decide(dgCfg, 'write', { file_path: dp('plugins/x/src/index.ts') }).reason, /E_U_GOV_TOKEN_SIGNATURE/u)
})

test('DG-4 无 token 写 release/账本 ⇒ 拒绝', () => {
  rmSync(govTokenPath, { force: true })
  assert.match(decide(dgCfg, 'write', { file_path: dp('release/scripts/x.mjs') }).reason, /E_U_(PIN_REQUIRED|GOV_TOKEN_REQUIRED)/u)
  assert.match(decide(dgCfg, 'write', { file_path: dp('local/tmp/v32-ledger-2026-12-11.json') }).reason, /E_U_GOV_TOKEN_REQUIRED/u)
})

test('DG-5 授权只覆盖 plugins ⇒ release 仍拒；U 不能自签 token', () => {
  const h = seedPin(); issue('plugins/x/src/index.ts', h)
  assert.equal(decide(dgCfg, 'write', { file_path: dp('release/scripts/x.mjs') }).kind, 'deny')
  assert.match(decide(dgCfg, 'write', { file_path: govTokenPath }).reason, /E_U_CANNOT_SELF_SIGN/u)
  issue('plugins/x/src/index.ts', h, { issuer: 'U' })
  assert.match(decide(dgCfg, 'write', { file_path: dp('plugins/x/src/index.ts') }).reason, /E_U_CANNOT_SELF_SIGN/u)
})
