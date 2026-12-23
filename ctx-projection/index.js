/** ctx-projection — 只读上下文投影 Tool（sessionProjections），不写会话/文件。 */
export const name = 'ctx-projection'
export const inject = ['tools', 'agents', 'sessions']
function textOf (v) { return [{ type: 'text', text: JSON.stringify(v) }] }
export function apply (ctx) {
  return ctx.tools.register({
    name: 'ctx_projection_report',
    description: '只读读取每会话 contextPressure/tokenUsage（真实用量投影）。入参 slots 是 sessionId 数组或 {slot,id} 数组。不写会话/文件。',
    parameters: {
      type: 'object',
      // items 必须是合法 JSON Schema：早期写成 `type: 'json'` 会让整条请求被服务端判为非法工具声明
      // （Invalid schema for function 'ctx_projection_report' ... "json" is not valid），所有回合直接失败。
      // 入参既允许 sessionId 字符串，也允许 {slot,id} 对象。
      properties: { slots: { type: 'array', items: { anyOf: [{ type: 'string' }, { type: 'object', additionalProperties: true }] }, description: '可选；sessionId 字符串或 {slot,id} 对象；缺省返回空数组' } },
      required: [],
      additionalProperties: false,
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => textOf(v) },
    async execute (args) {
      const sp = ctx.get('sessionProjections')
      if (sp === undefined) return { ok: false, error: 'sessionProjections 不可用', slots: [] }
      const list = Array.isArray(args?.slots) ? args.slots : []
      const rows = []
      for (const item of list) {
        const slot = item && typeof item === 'object' ? String(item.slot ?? '?') : '?'
        const id = item && typeof item === 'object' ? String(item.id ?? '') : String(item ?? '')
        let session = undefined
        try { session = ctx.get('agents')?.get?.(id)?.session ?? ctx.get('sessions')?.get?.(id) } catch { /* ignore */ }
        if (session === undefined) { rows.push({ slot, sessionId: id, live: false, contextPressure: null, tokenUsage: null, error: 'not_live' }); continue }
        try {
          const p = sp.stateOf(session, 'contextPressure')
          const u = sp.stateOf(session, 'tokenUsage')
          const pressure = p === undefined ? null : { pressureTokens: p.pressureTokens ?? null, projectedTokens: p.projectedTokens ?? null, contextWindow: p.contextWindow ?? null, pct: Number(p.contextWindow) > 0 ? Math.round((Number(p.projectedTokens ?? p.pressureTokens ?? 0) / Number(p.contextWindow)) * 1000) / 10 : null }
          const usage = u === undefined ? null : { inputTokens: u.uncachedInputTokens ?? u.totals?.uncachedInputTokens ?? 0, outputTokens: u.outputTokens ?? u.totals?.outputTokens ?? 0 }
          rows.push({ slot, sessionId: id, live: true, contextPressure: pressure, tokenUsage: usage, error: null })
        } catch (e) { rows.push({ slot, sessionId: id, live: true, contextPressure: null, tokenUsage: null, error: String(e?.message ?? e) }) }
      }
      return { ok: true, at: new Date().toISOString(), slots: rows }
    },
  })
}
