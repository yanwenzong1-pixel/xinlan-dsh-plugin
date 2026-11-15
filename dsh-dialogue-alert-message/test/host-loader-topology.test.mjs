/**
 * 2026-10-25 回归：宿主用 isolate fiber 装载插件时，未 inject 的服务属性读取会抛
 * `cannot get property "typertGateway" without inject`；旧实现把这条异常吞在 apply
 * 兜底里，导致推送之后的 Web API 路由/余额定时器全都没注册（余额数字消失）。
 *
 * 本用例用真实 cordis 复刻宿主拓扑（服务由兄弟 fiber 提供），断言：
 *   1) 即使 typertGateway 完全缺席，apply 也必须完成、5 条 Web API 路由必须注册；
 *   2) typertGateway 晚到时，惰性读取必须自动接上并开始 publish（无需重启插件）。
 * cordis 缺失时跳过（构建产物仍由 client-shape 门禁覆盖）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(join(root, 'package.json'))
let Context
try {
  ({ Context } = require('cordis'))
} catch {
  Context = undefined
}
const built = await import(pathToFileURL(join(root, 'lib', 'index.js')).href)

test(
  '2026-10-25 regression: loader-isolated topology survives a missing typertGateway and picks it up later',
  { skip: Context === undefined ? 'cordis unavailable in this checkout' : false },
  async () => {
    const routes = []
    const publishes = []
    const ctx = new Context()
    // logger 在真实宿主由根层提供；测试里同样放根层，便于观察（不是本用例的断言对象）。
    ctx.provide('logger', { info() {}, warn() {}, error() {}, debug() {} })
    const services = {
      name: 'test-services',
      apply(c) {
        c.provide('webServer', {
          register: (route) => { routes.push(route.path); return () => {} },
        })
        c.provide('sessions', { list: () => [] })
        c.provide('llm', {})
        c.provide('credentials', { resolve: async () => undefined })
      },
    }
    const servicesFiber = ctx.plugin(services)
    await servicesFiber.await()

    const realFetch = globalThis.fetch
    globalThis.fetch = async () => { throw new Error('no network in topology test') }
    try {
      const statsFile = join(mkdtempSync(join(tmpdir(), 'ds-alert-topology-')), 'stats.json')
      const cfg = built.Config({ statsFile })
      const pluginFiber = ctx.plugin({ name: 'dialogue-alert-topology-test', inject: built.inject, apply: built.apply }, cfg)
      await pluginFiber.await()
      await new Promise((resolve) => setTimeout(resolve, 120))

      const apiRoutes = routes.filter((path) => path.includes('dsh-dialogue-alert-message/api/'))
      assert.equal(
        apiRoutes.length,
        5,
        'apply must reach the Web API registrations even when typertGateway is absent: ' + JSON.stringify(routes),
      )

      // 推送是可选增强：网关服务晚到（宿主装配顺序/热替换）也必须自动接上。
      const gatewayFiber = ctx.plugin({
        name: 'test-gateway',
        apply(c) {
          c.provide('typertGateway', {
            registerPushNamespace(pluginId) { publishes.push('ns:' + pluginId) },
            publishGlobal(pluginId, topic) { publishes.push(topic) },
          })
        },
      })
      await gatewayFiber.await()
      const deadline = Date.now() + 4_000
      while (Date.now() < deadline && !publishes.some((topic) => topic.endsWith('/status'))) {
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      assert.ok(
        publishes.some((topic) => topic.endsWith('/status')),
        'lazy gateway lookup must publish the status topic once the gateway appears',
      )
      assert.ok(publishes.some((topic) => topic.endsWith('/usage')), 'usage topic published')
    } finally {
      globalThis.fetch = realFetch
      try { await ctx.fiber.dispose() } catch { /* teardown must not mask assertions */ }
    }
  },
)
