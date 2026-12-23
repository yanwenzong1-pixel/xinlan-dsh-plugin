/**
 * ctx-session-factory — Host-only tools for single-slot handover.
 *
 * 2026-12-04 修正（用户指令）：换手会话必须落在**原工作区文件夹**下，且**继承原会话的定时任务**。
 *  - session_create 增加 workspaceId/cwd 归组：创建后调用 workspace.attachSession；
 *  - session_attach_workspace：把已存在的会话挂进工作区（修历史漏挂）；
 *  - schedule_inherit：用 Schedule 服务把旧会话的 active 任务复制到新会话，再删旧任务。
 *    **禁止再直接改 storages/schedule.json**：宿主内存态会把外部写入覆盖回去。
 *
 * No file/state writes beyond the session itself, the workspace attachment and schedule rows.
 */
import { randomUUID } from 'node:crypto'

export const name = 'ctx-session-factory'
export const inject = ['tools', 'agents', 'agentPresets']

function textOf (value) {
  return [{ type: 'text', text: JSON.stringify(value) }]
}

const handles = new Map()

const normPath = (p) => String(p ?? '').replace(/[\\/]+/gu, '\\').replace(/\\$/u, '').toLowerCase()

function workspaceRegistryOf (ctx) {
  try { return ctx.get('workspaceRegistry') } catch { return undefined }
}

function resolveWorkspace (ctx, { workspaceId, cwd }) {
  const reg = workspaceRegistryOf(ctx)
  if (reg === undefined || typeof reg.list !== 'function') return { error: 'E_NO_WORKSPACE_REGISTRY' }
  const all = reg.list()
  if (String(workspaceId ?? '').trim() !== '') {
    const ws = all.find(w => w.id === String(workspaceId).trim())
    return ws === undefined ? { error: 'E_WORKSPACE_NOT_FOUND', workspaceId: String(workspaceId) } : { ws }
  }
  if (String(cwd ?? '').trim() !== '') {
    const target = normPath(cwd)
    const ws = all.find(w => normPath(w.path) === target)
    return ws === undefined ? { error: 'E_WORKSPACE_NOT_FOUND', cwd: String(cwd) } : { ws }
  }
  return { error: 'E_INPUT', error2: 'workspaceId 或 cwd 必填其一' }
}

function scheduleOf (ctx) {
  try { return ctx.get('schedule') } catch { return undefined }
}

function inheritRequestOf (record) {
  const prompt = String(record?.prompt ?? '')
  const title = String(record?.title ?? '').trim()
  const base = { title, prompt }
  switch (record?.kind) {
    case 'daily': return { ...base, daily: { time: record.time, time_zone: record.timeZone } }
    case 'weekly': return { ...base, weekly: { time: record.time, time_zone: record.timeZone, weekdays: record.weekdays } }
    case 'cron': return { ...base, cron: { expression: record.expression, time_zone: record.timeZone } }
    case 'every': return { ...base, every_seconds: record.everySeconds }
    case 'at': return { ...base, at: record.scheduledAt }
    default: return null
  }
}

export function apply (ctx) {
  const disposers = []
  disposers.push(ctx.tools.register({
    name: 'session_rename',
    description: '只读/写会话标题：把指定 sessionId 的标题改为 title（用于旧会话加“（旧 N）”后缀）。不迁移绑定、不改定时任务。',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '目标 session id' },
        title: { type: 'string', description: '新标题' },
      },
      required: ['sessionId', 'title'],
      additionalProperties: false,
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => textOf(v) },
    async execute (args) {
      try {
        const sid = String(args?.sessionId ?? '').trim()
        const title = String(args?.title ?? '').trim()
        if (sid === '' || title === '') return { ok: false, code: 'E_INPUT', error: 'sessionId/title 必填' }
        const sessions = ctx.get('sessions')
        const titles = ctx.get('sessionTitle')
        const session = sessions?.get?.(sid)
        if (titles === undefined || session === undefined) return { ok: false, code: 'E_SESSION', error: 'sessionTitle 或 session 不可用' }
        const snap = titles.rename(session, title)
        return { ok: true, sessionId: sid, title: snap?.title ?? title }
      } catch (e) { return { ok: false, code: 'E_RENAME', error: String(e?.message ?? e) } }
    },
  }))
  disposers.push(ctx.tools.register({
    name: 'session_create',
    description: '创建一个新的 Harness 会话；返回 sessionId。用于单槽换手（同 cwd、标题指定）。'
      + '传 workspaceId 或 cwd 时，创建后把会话挂进对应工作区（保证落在原文件夹下）。只创建会话，不改定时任务。',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '新会话标题，例如 ⌛️-12-待办维护' },
        cwd: { type: 'string', description: '新会话工作区绝对路径；必须与旧会话一致' },
        workspaceId: { type: 'string', description: '可选：目标工作区 id；省略时按 cwd 匹配已有工作区' },
        agentPreset: { type: 'string', description: '可选 agent preset id；省略用默认' },
        provider: { type: 'string', description: '可选：路由 provider；省略时继承发起会话' },
        model: { type: 'string', description: '可选：路由 model；省略时继承发起会话' },
      },
      required: ['title', 'cwd'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => textOf(value),
    },
    async execute (args) {
      try {
        const title = String(args?.title ?? '').trim()
        const cwd = String(args?.cwd ?? '').trim()
        if (title === '' || cwd === '') return { ok: false, code: 'E_INPUT', error: 'title/cwd 必填' }
        const resolved = resolveWorkspace(ctx, { workspaceId: args?.workspaceId, cwd })
        if (resolved.ws === undefined) {
          return { ok: false, code: 'E_WORKSPACE_REQUIRED', error: '建会话必须落在已有工作区：给 workspaceId 或可匹配的 cwd', cwd }
        }
        const sessionId = 'session-' + randomUUID()
        const initiator = ctx.agents.currentInitiator()
        const initiatorOptions = initiator?.options ?? {}
        const requestedRoute = {
          provider: String(args?.provider ?? '').trim() !== '' ? String(args.provider).trim() : (typeof initiatorOptions.provider === 'string' ? initiatorOptions.provider : undefined),
          model: String(args?.model ?? '').trim() !== '' ? String(args.model).trim() : (typeof initiatorOptions.model === 'string' ? initiatorOptions.model : undefined),
        }
        const agentOptions = {}
        if (requestedRoute.provider !== undefined) agentOptions.provider = requestedRoute.provider
        if (requestedRoute.model !== undefined) agentOptions.model = requestedRoute.model
        const options = {
          sessionId,
          meta: { cwd, ...(String(args?.agentPreset ?? '') !== '' ? { agentPreset: String(args.agentPreset) } : {}) },
          agentOptions,
          setup: async (agentCtx) => { await ctx.agentPresets.mount(agentCtx) },
        }
        if (initiator !== undefined) options.parentAgent = initiator
        const handle = await ctx.agents.create(options)
        handles.set(sessionId, handle)
        let renamed = null
        let renameError = null
        try {
          const sessions = ctx.get('sessions')
          const titles = ctx.get('sessionTitle')
          const session = sessions?.get?.(sessionId) ?? handle?.agent?.session
          if (titles !== undefined && session !== undefined) {
            const snap = titles.rename(session, title)
            renamed = snap?.title ?? title
          } else {
            renameError = 'sessionTitle 或 sessions 服务不可用'
          }
        } catch (e) { renameError = String(e?.message ?? e) }
        let workspace = null
        let workspaceVerified = false
        try {
          await resolved.ws.attachSession(sessionId)
          workspace = { id: resolved.ws.id, path: resolved.ws.path }
          const reg = workspaceRegistryOf(ctx)
          const fresh = reg?.list?.().find(w => w.id === resolved.ws.id)
          workspaceVerified = Array.isArray(fresh?.sessionIds) && fresh.sessionIds.includes(sessionId)
        } catch { workspaceVerified = false }
        const agent = ctx.agents.get?.(sessionId)
        const preset = (() => {
          try { return agent === undefined ? null : (ctx.agentPresets?.composedPreset?.(agent.ctx) ?? null) } catch { return null }
        })()
        const route = {
          provider: typeof agent?.options?.provider === 'string' ? agent.options.provider : null,
          model: typeof agent?.options?.model === 'string' ? agent.options.model : null,
          preset,
        }
        if (!workspaceVerified || preset === null) {
          try { await handle.dispose() } catch { /* ignore */ }
          handles.delete(sessionId)
          return {
            ok: false,
            code: workspaceVerified ? 'E_MUTE' : 'E_WORKSPACE_ATTACH_FAILED',
            sessionId, cwd, workspace, workspaceVerified, route,
            error: workspaceVerified ? '新会话未挂上预设（哑会话），已回收' : '新会话未能挂进工作区，已回收',
          }
        }
        return {
          ok: true, sessionId, title: renamed, cwd, workspace, workspaceVerified, route,
          agentPreset: String(args?.agentPreset ?? ''), renamed: renamed !== null, renameError,
        }
      } catch (e) {
        return { ok: false, code: 'E_CREATE', error: String(e?.message ?? e) }
      }
    },
  }))
  disposers.push(ctx.tools.register({
    name: 'session_attach_workspace',
    description: '把一个已存在的会话挂进工作区（修“未分组”）。传 workspaceId，或按 cwd 匹配工作区；返回挂载后的会话数。',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '要挂载的 session id' },
        workspaceId: { type: 'string', description: '目标工作区 id；省略时按 cwd 匹配' },
        cwd: { type: 'string', description: '用于匹配工作区的绝对路径；省略时用会话自身 cwd' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => textOf(v) },
    async execute (args) {
      try {
        const sid = String(args?.sessionId ?? '').trim()
        if (sid === '') return { ok: false, code: 'E_INPUT', error: 'sessionId 必填' }
        const reg = workspaceRegistryOf(ctx)
        const sessions = ctx.get('sessions')
        let cwd = String(args?.cwd ?? '').trim()
        if (cwd === '') {
          const session = sessions?.get?.(sid)
          const fromSession = session?.header?.cwd ?? session?.meta?.cwd
          cwd = typeof fromSession === 'string' ? fromSession : ''
        }
        const resolved = resolveWorkspace(ctx, { workspaceId: args?.workspaceId, cwd })
        if (resolved.ws === undefined) return { ok: false, code: resolved.error ?? 'E_WORKSPACE_NOT_FOUND', cwd, workspaceId: args?.workspaceId }
        const before = resolved.ws.sessionIds?.length ?? 0
        const already = Array.isArray(resolved.ws.sessionIds) && resolved.ws.sessionIds.includes(sid)
        if (!already) await resolved.ws.attachSession(sid)
        const after = reg.list().find(w => w.id === resolved.ws.id)?.sessionIds?.length ?? (before + (already ? 0 : 1))
        return { ok: true, sessionId: sid, workspace: { id: resolved.ws.id, path: resolved.ws.path }, already, sessionsBefore: before, sessionsAfter: after }
      } catch (e) { return { ok: false, code: 'E_ATTACH', error: String(e?.message ?? e) } }
    },
  }))
  disposers.push(ctx.tools.register({
    name: 'schedule_inherit',
    description: '把 from 会话的 active 定时任务继承到 to 会话：按 kind/title/prompt/时间原样重建，再删除旧任务。'
      + '走 Schedule 服务（写宿主内存态并落盘），不得再手改 schedule.json。返回新增/删除/核对读数。',
    parameters: {
      type: 'object',
      properties: {
        from: { type: 'string', description: '旧会话 sessionId' },
        to: { type: 'string', description: '新会话 sessionId' },
        dryRun: { type: 'boolean', description: 'true 只回报将被继承的任务，不改任何行' },
      },
      required: ['from', 'to'],
      additionalProperties: false,
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => textOf(v) },
    async execute (args) {
      try {
        const from = String(args?.from ?? '').trim()
        const to = String(args?.to ?? '').trim()
        if (from === '' || to === '' || from === to) return { ok: false, code: 'E_INPUT', error: 'from/to 必填且不能相同' }
        const svc = scheduleOf(ctx)
        if (svc === undefined) return { ok: false, code: 'E_NO_SCHEDULE_SERVICE', error: 'schedule 服务不可用' }
        const records = await svc.list({ sessionId: from })
        const plan = []
        const skipped = []
        for (const r of records) {
          const request = inheritRequestOf(r)
          if (request === null) { skipped.push({ id: r.id, kind: r.kind, reason: 'unsupported-kind' }); continue }
          plan.push({ id: r.id, kind: r.kind, title: r.title, scheduledAt: r.scheduledAt, request })
        }
        if (args?.dryRun === true) {
          return { ok: true, dryRun: true, from, to, fromActive: records.length, planned: plan.length, skipped, tasks: plan.map(p => ({ id: p.id, kind: p.kind, title: p.title, scheduledAt: p.scheduledAt })) }
        }
        const created = []
        const failed = []
        for (const item of plan) {
          try {
            const rec = await svc.create(to, item.request)
            created.push({ fromId: item.id, toId: rec.id, kind: item.kind, title: item.title })
          } catch (e) { failed.push({ fromId: item.id, title: item.title, error: String(e?.message ?? e) }) }
        }
        const deleted = []
        for (const item of plan) {
          if (created.some(c => c.fromId === item.id) === false) continue
          try {
            const res = await svc.delete({ sessionId: from, id: item.id })
            deleted.push({ id: item.id, deleted: Boolean(res?.deleted) })
          } catch (e) { failed.push({ fromId: item.id, op: 'delete', error: String(e?.message ?? e) }) }
        }
        const verifyFrom = await svc.list({ sessionId: from })
        const verifyTo = await svc.list({ sessionId: to })
        return {
          ok: failed.length === 0,
          from, to,
          activeBefore: records.length,
          created: created.length,
          deleted: deleted.filter(d => d.deleted).length,
          expectedTo: created.length,
          afterFrom: verifyFrom.length,
          afterTo: verifyTo.length,
          skipped,
          failed,
          tasks: created.map(c => ({ kind: c.kind, title: c.title, toId: c.toId })),
        }
      } catch (e) { return { ok: false, code: 'E_INHERIT', error: String(e?.message ?? e) } }
    },
  }))
  disposers.push(ctx.tools.register({
    name: 'schedule_recreate',
    description: '按 kind/时间原样重建指定会话的某条定时任务并删除旧行（用于改 title/prompt 或换绑）；'
      + '走 Schedule 服务，不写 schedule.json。返回 oldId→newId 与前后条数核对。',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '任务所属 sessionId' },
        id: { type: 'string', description: '要替换的任务 id' },
        title: { type: 'string', description: '可选：新标题；省略沿用原标题' },
        prompt: { type: 'string', description: '可选：新指令；省略沿用原指令' },
      },
      required: ['sessionId', 'id'],
      additionalProperties: false,
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => textOf(v) },
    async execute (args) {
      try {
        const sid = String(args?.sessionId ?? '').trim()
        const id = String(args?.id ?? '').trim()
        if (sid === '' || id === '') return { ok: false, code: 'E_INPUT', error: 'sessionId/id 必填' }
        const svc = scheduleOf(ctx)
        if (svc === undefined) return { ok: false, code: 'E_NO_SCHEDULE_SERVICE', error: 'schedule 服务不可用' }
        const before = await svc.list({ sessionId: sid })
        const rec = before.find(r => r.id === id)
        if (rec === undefined) return { ok: false, code: 'E_TASK_NOT_FOUND', sessionId: sid, id, active: before.length }
        const request = inheritRequestOf(rec)
        if (request === null) return { ok: false, code: 'E_KIND_UNSUPPORTED', kind: rec.kind }
        if (String(args?.title ?? '').trim() !== '') request.title = String(args.title).trim()
        if (String(args?.prompt ?? '').trim() !== '') request.prompt = String(args.prompt)
        const created = await svc.create(sid, request)
        const del = await svc.delete({ sessionId: sid, id })
        const after = await svc.list({ sessionId: sid })
        return {
          ok: Boolean(del?.deleted) && after.length === before.length,
          sessionId: sid, oldId: id, newId: created.id, kind: rec.kind, title: created.title,
          beforeCount: before.length, afterCount: after.length, deleted: Boolean(del?.deleted),
        }
      } catch (e) { return { ok: false, code: 'E_RECREATE', error: String(e?.message ?? e) } }
    },
  }))
  disposers.push(ctx.tools.register({
    name: 'session_verify',
    description: '换手验收（只读）：一次读出会话在册/live/preset/provider/model 与所属工作区。'
      + 'ok=true（preset 非 null 且已归组）才允许宣布换手完成；不写数据。',
    parameters: {
      type: 'object',
      properties: { sessionId: { type: 'string', description: '要验收的 session id' } },
      required: ['sessionId'],
      additionalProperties: false,
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => textOf(v) },
    async execute (args) {
      try {
        const sid = String(args?.sessionId ?? '').trim()
        if (sid === '') return { ok: false, code: 'E_INPUT', error: 'sessionId 必填' }
        const agents = ctx.get('agents')
        const presets = ctx.get('agentPresets')
        const agent = agents?.get?.(sid)
        const preset = (() => {
          try { return agent === undefined ? null : (presets?.composedPreset?.(agent.ctx) ?? null) } catch { return null }
        })()
        const reg = workspaceRegistryOf(ctx)
        const ws = (reg?.list?.() ?? []).find(w => Array.isArray(w.sessionIds) && w.sessionIds.includes(sid)) ?? null
        const status = typeof agent?.status === 'string' ? agent.status : String(agent?.status ?? 'unknown')
        const provider = typeof agent?.options?.provider === 'string' ? agent.options.provider : null
        const model = typeof agent?.options?.model === 'string' ? agent.options.model : null
        const ok = agent !== undefined && preset !== null && ws !== null
        return {
          ok, sessionId: sid,
          inRegistry: agent !== undefined, live: agent !== undefined, status,
          preset, provider, model,
          workspace: ws === null ? null : { id: ws.id, path: ws.path },
          checks: { presetMounted: preset !== null, workspaceAttached: ws !== null, providerKnown: provider !== null, modelKnown: model !== null },
        }
      } catch (e) { return { ok: false, code: 'E_VERIFY', error: String(e?.message ?? e) } }
    },
  }))
  disposers.push(ctx.tools.register({
    name: 'session_dispose',
    description: '释放本插件创建的探针会话（dispose），不删除持久会话记录；用于测试会话用后即弃。',
    parameters: {
      type: 'object',
      properties: { sessionId: { type: 'string', description: '由 session_create 返回的 id' } },
      required: ['sessionId'],
      additionalProperties: false,
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => textOf(v) },
    async execute (args) {
      const sid = String(args?.sessionId ?? '').trim()
      const handle = handles.get(sid)
      if (handle === undefined) return { ok: false, code: 'E_UNKNOWN', error: '该会话不是本插件创建，未持有 handle' }
      await handle.dispose()
      handles.delete(sid)
      return { ok: true, sessionId: sid, disposed: true }
    },
  }))
  return () => { for (const dispose of disposers) { try { dispose?.() } catch { /* ignore */ } } }
}
