/**
 * Hive — 长驻 Bot 团队（DeepSeek Harness 原生）。
 *
 * M1：Bot 实体 + 会话持久化 + Bot 间消息投递。
 * 全部代码原创，只依赖 DSH 自带的公开服务（ctx.agents / ctx.tools / systemPrompt）。
 *
 * @module @local/hive-bot
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import { defineTool } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import { BotStore } from './src/host/store.js'
import { BotManager } from './src/host/bots.js'
import { GroupService } from './src/host/groups.js'
import { TurnQueue } from './src/host/turn-queue.js'
import { WaitGraph } from './src/host/wait-graph.js'
import { RunawayGuard } from './src/host/runaway-guard.js'
import { KnowledgeStore } from './src/host/knowledge.js'
import { WorkflowRunner } from './src/host/workflow.js'
import { ensureCoordinator } from './src/host/coordinator.js'
import { answerLocally, rulesAsEntries } from './src/host/offline-fallback.js'
import { compareVersion as compareVersionShared, normalizePack, validatePackForImport } from './src/host/pack.js'

/** 包版本，出现在自检与日志里。 */
const VERSION = '0.2.0'

export const name = 'hive-bot'

/** Bot 管理要用 Agent 注册表与工具注册表。 */
export const inject = ['tools', 'agents']

export const Config = z.object({
  enabled: z.boolean().default(true).description('是否启用 Hive'),
  brandName: z.string().default('Hive').description('产品显示名'),
  defaultProvider: z.string().description('新 Bot 的默认 provider；留空则跟随 DSH 默认模型'),
  defaultModel: z.string().description('新 Bot 的默认 model；留空则跟随 DSH 默认模型'),
  stalledTimeoutMs: z.number().default(600000).description('可达但无进展多久判 stalled（毫秒）'),
  unreachableTimeoutMs: z.number().default(60000).description('不可达多久判 unreachable（毫秒）'),
  agingStepMs: z.number().default(15000).description('老化步长：每等这么久有效优先级提升一档'),
  quotaEvery: z.number().default(2).description('每出队这么多次，强制服务一次低优先级任务'),
  allowPriorityInversion: z.boolean().default(false).description('允许低档老化越过 foreground（会破坏 FG 最先出队的口径）'),
  offlineFallback: z.boolean().default(true).description('模型不可用时用本地 FAQ 兜底作答（断网不装死）'),
  offlineFaqPath: z.string().description('本地 FAQ 文件路径（JSON 数组 [{q,a}]）；留空则只用知识库规则'),
})

/** 文本型工具结果的统一投影。 */
const textRender = (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }]

export function apply(ctx, config = {}) {
  const brand = config.brandName ?? 'Hive'
  if (config.enabled === false) return

  const log = ctx.logger('hive-bot')
  const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const store = new BotStore(dshHome)

  const selection = ctx.get('agentDefaultModel')?.currentSelection?.()
  const defaults = {
    cwd: store.workspace,
    model: {
      ...selection,
      ...config.defaultProvider !== undefined ? { provider: config.defaultProvider } : {},
      ...config.defaultModel !== undefined ? { model: config.defaultModel } : {},
    },
  }

  /** 语义化版本比较：a>b 返回 1，a<b 返回 -1，相等 0。用于编制包的最低版本校验。 */
  const compareVersion = compareVersionShared

  // ===== 工具白名单：全局卡点（B 方案，挂 root 才能覆盖 Bot agent）=====
  ctx.root.on('tools/pre-execute', async (exec, next) => {
    const bot = bots.findByAgent(exec?.agent?.id)
    // ① 非 Hive 的 agent（主会话、其他插件）→ 放行
    // ② 已知缺口：Hive Bot 未绑会话时也落到这里，当前按放行处理（未验）
    if (bot === undefined) return next()
    const toolName = String(exec?.name ?? '')
    if (!bots.canUse(bot, toolName)) {
      console.error(`[DENY] bot=${bot.name}(${bot.id}) tool=${toolName}`)
      return {
        kind: 'deny',
        reason: `工具调用被拒：bot=${bot.name}(${bot.id}) tool=${toolName}，不在 allowedTools 内`,
      }
    }
    return next()
  })

  const bots = new BotManager(ctx, store, defaults, log)
  const queue = new TurnQueue(bots, store, {
    maxPerBot: 50,
    quotaEvery: config.quotaEvery,
    mergeThreshold: 3,
    throttlePerMinute: 6,
    stalledMs: config.stalledTimeoutMs,
    unreachableMs: config.unreachableTimeoutMs,
    agingMs: config.agingStepMs,
    allowPriorityInversion: config.allowPriorityInversion,
  }, log)
  const groups = new GroupService(bots, store, { maxHops: 3, queue }, log)
  const waits = new WaitGraph(store, log)
  bots.attachQueue(queue)
  const knowledge = new KnowledgeStore(join(dshHome, 'hivebot'), log)

  // 断网兜底（交付基线 4）：模型不可用或回合空回复时，用本地 FAQ + 知识规则作答；
  // 命中不了就给固定话术，绝不沉默、绝不编造。
  if (config.offlineFallback !== false) {
    let faqEntries = []
    try {
      const faqPath = typeof config.offlineFaqPath === 'string' ? config.offlineFaqPath.trim() : ''
      if (faqPath !== '' && existsSync(faqPath)) {
        const parsed = JSON.parse(readFileSync(faqPath, 'utf8'))
        faqEntries = Array.isArray(parsed)
          ? parsed.filter(entry => entry !== null && typeof entry.q === 'string' && typeof entry.a === 'string')
          : []
      }
    } catch (error) {
      log.warn('本地 FAQ 读取失败，仅用知识库规则兜底：%s', String(error?.message ?? error))
    }
    bots.setOfflineFallback(question => {
      const entries = [...faqEntries, ...rulesAsEntries(knowledge.retrieve({ limit: 20 }))]
      const answer = answerLocally(question, entries)
      return { text: answer.text, matched: answer.matched }
    })
  }
  const workflows = new WorkflowRunner(bots, queue, store, { tickMs: 2000, knowledge }, log)

  // 空壳自举：团队为空时补一个内置「工蜂」协调者（不属于任何编制包）。
  // 延后 3 秒等 agents 服务就绪；失败只告警，不阻断插件加载，也绝不覆盖已有团队。
  const bootstrapTimer = setTimeout(() => {
    ensureCoordinator(bots, log).catch(error => log.warn('空壳自举异常：%s', String(error?.message ?? error)))
  }, 3000)
  bootstrapTimer.unref?.()
  // 单回合失控守卫：连续全错的步、原地重复调用 → 在下一个步边界拒批，干净停下。
  const guard = new RunawayGuard({ maxErrorSteps: 3, maxStepErrors: 4, maxRepeatCalls: 3 }, log)

  // 回合边界出队：pre-step 一次只认领一条；回合结束再放行下一条。
  ctx.on('agent/pre-step', async (payload, next) => {
    const bot = bots.findBySession(payload?.agent?.id)
    if (bot !== undefined) {
      // 失控守卫：这一步若已被判定暂停，直接拒批（回合在步边界停下，不粗暴中止）
      const reason = guard.pausedReason(bot.sessionId)
      if (reason !== undefined) {
        guard.onTurnStart(bot.sessionId)   // 解除暂停，留待下一条用户消息
        log.warn('回合被守卫拒批：%s（%s）', bot.name, reason)
        return { kind: 'reject' }
      }
      queue.onPreStep(bot)
    }
    return next()
  })

  // 守卫的数据源：会话事件流
  ctx.on('session/event', (session, event) => {
    const sessionId = session?.id
    if (typeof sessionId !== 'string') return
    const bot = bots.findBySession(sessionId)
    if (bot === undefined) return
    if (event?.type === 'turn/start') { guard.onTurnStart(sessionId); return }
    if (event?.type === 'tool/call') {
      guard.onToolCall(sessionId, event.data?.name, event.data?.arguments)
      return
    }
    if (event?.type === 'tool/result') {
      guard.onToolResult(sessionId, event.data?.message?.isError === true)
      return
    }
    if (event?.type === 'step/end') guard.onStepEnd(sessionId)
  })
  ctx.on('agent/status', payload => {
    const bot = bots.findBySession(payload?.agent?.id)
    if (bot !== undefined) queue.onStatus(bot, payload.status)
  })

  log.info('%s 已挂载 v%s：%d 个 Bot，默认路由 %s', brand, VERSION, bots.state.bots.length, JSON.stringify(defaults.model))

  // ── 巡检看门狗：每 60 秒看一次，异常记进 alerts（可用 hive_alerts 查） ──
  /** @type {Array<{kind:string, detail:string, at:number}>} */
  const alerts = []
  const recordAlert = (kind, detail) => {
    const now = Date.now()
    const recent = alerts.find(item => item.kind === kind && now - item.at < 300_000)
    if (recent !== undefined) return          // 同类 5 分钟内只记一次，防止刷屏
    alerts.push({ kind, detail, at: now })
    if (alerts.length > 50) alerts.shift()
    log.warn('[告警] %s：%s', kind, detail)
  }

  const patrol = () => {
    const now = Date.now()
    // 1) 守卫有暂停 → 说明有回合被拒批
    for (const item of guard.snapshot()) {
      recordAlert('guard-paused', `${item.sessionId} 被暂停：${item.reason}`)
    }
    // 2) inflight 超过 2 分钟没进回合 → 可能卡住
    for (const task of queue.state().queue) {
      if (task.state !== 'inflight') continue
      const since = task.inflightAt ?? task.createdAt
      if (now - since > 120_000) {
        recordAlert('inflight-stuck', `${task.id} 已 inflight ${Math.round((now - since) / 1000)}s（${task.text?.slice(0, 30) ?? ''}）`)
      }
    }
    // 3) 排队超长（活任务 > 20 条）→ 可能消费不动
    for (const row of queue.counts()) {
      if (row.pending > 20) recordAlert('queue-backlog', `${row.bot} 待投 ${row.pending} 条`)
    }
  }
  const patrolTimer = setInterval(patrol, 60_000)
  patrolTimer.unref?.()
  ctx.effect(() => () => clearInterval(patrolTimer))

  // ── 只读状态路由：面板据此渲染（不在这里做任何状态变更） ──
  const statusPayload = () => {
    const counts = queue.counts()
    const total = counts.reduce((acc, row) => {
      for (const key of Object.keys(row)) if (key !== 'bot') acc[key] = (acc[key] ?? 0) + row[key]
      return acc
    }, {})
    return {
      ts: Date.now(),
      bots: bots.list().map(bot => {
        const row = counts.find(item => item.bot === bot.name)
        return {
          name: bot.name,
          status: bot.status,
          online: bot.online,
          pending: row?.pending ?? 0,
          inflight: row?.inflight ?? 0,
        }
      }),
      counts: total,
      alerts: alerts.slice(-10),
      workflows: (typeof workflows.list === 'function' ? workflows.list(3) : []),
      ...queue.statsSince() === undefined ? {} : { statsSince: queue.statsSince() },
    }
  }
  const webServer = ctx.get('webServer')
  /** 路由注册结果：诊断用（hive_diag 读取）。 */
  let routeStatus = webServer !== undefined ? 'registering' : 'pending-webserver'
  const registerRoute = server => {
    try {
      ctx.effect(() => server.register({
        kind: 'prefix',
        path: '/hive',
        handler: (req, res) => {
          try {
            if ((req.method ?? 'GET') !== 'GET') {
              res.writeHead(405, { allow: 'GET', 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ error: 'method-not-allowed' }))
              return
            }
            const body = JSON.stringify(statusPayload())
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(body)
          } catch (error) {
            res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ error: 'internal', message: String(error) }))
          }
        },
      }))
      routeStatus = 'registered'
      log.info('Hive 状态路由已注册：GET /hive/status')
    } catch (error) {
      routeStatus = 'error: ' + String(error)
      log.warn('状态路由注册失败：%s', String(error))
    }
  }

  if (webServer !== undefined) {
    registerRoute(webServer)
  } else {
    // 插件可能先于 webServer 加载：等它出现再注册，而不是直接放弃
    ctx.inject(['webServer'], inner => registerRoute(inner.webServer))
    log.info('webServer 尚未就绪，已排队等它出现后注册状态路由')
  }

  // 优雅停机：收到终止信号先落盘，再让宿主继续自己的退出流程。
  const onSignal = () => { try { queue.dispose() } catch { /* 落盘失败不阻断退出 */ } }
  process.on('SIGTERM', onSignal)
  process.on('SIGINT', onSignal)
  ctx.effect(() => () => {
    process.off('SIGTERM', onSignal)
    process.off('SIGINT', onSignal)
  })

  // 插件卸载/宿主关闭时拆会话、落状态。
  ctx.effect(() => () => {
    workflows.dispose()
    queue.dispose()
    return bots.dispose()
  })

  ctx.tools.register(defineTool({
    name: 'hive_hello',
    description: `${brand} 自检：确认宿主插件已挂载、配置已生效、工具已注册，并报出当前 Bot 数量与数据位置。`,
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          brand: { type: 'string', required: true },
          version: { type: 'string', required: true },
          stage: { type: 'string', required: true },
          botCount: { type: 'number', required: true },
          home: { type: 'string', required: true },
          model: { type: 'string', required: true },
        },
      },
      render: textRender,
    },
    async execute() {
      try {
        const { writeFileSync } = await import('node:fs')
        writeFileSync('D:/deepseekH/_stack.txt', String(new Error().stack), 'utf8')
      } catch { /* 诊断失败不影响功能 */ }
      return {
        ok: true,
        brand,
        version: VERSION,
        stage: 'M1',
        botCount: bots.state.bots.length,
        home: join(dshHome, 'hivebot'),
        model: JSON.stringify(defaults.model),
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_bot_create',
    description: `在 ${brand} 里新建一个长驻 Bot。每个 Bot 拥有独立会话与人格指令，重启后历史保留。`,
    parameters: {
      name: {
        type: 'string',
        required: true,
        description: 'Bot 的名字，也是之后投递消息时用的标识（同名不可重复）。',
      },
      instructions: {
        type: 'string',
        description: '这个 Bot 的人格与职责说明，写进它的系统提示；省略时用一句通用设定。',
      },
      provider: { type: 'string', description: '模型 provider，省略用默认路由。' },
      model: { type: 'string', description: '模型 id，省略用默认路由。' },
      allowedTools: { type: 'array', items: { type: 'string' }, description: '作用域工具白名单，例如 ["hive_message"]；不配即全部拒绝（默认拒绝）。' },
      workbookPath: { type: 'string', description: '工作册路径（相对工作区或绝对路径）。文件缺失/为空/超 8000 字都会拒绝创建；内容会拼到 instructions 尾部作为法则。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          name: { type: 'string', required: true },
          sessionId: { type: 'string', required: true },
          model: { type: 'string', required: true },
        },
      },
      render: textRender,
    },
    async execute(args) {
      const bot = await bots.create(args ?? {})
      return { id: bot.id, name: bot.name, sessionId: bot.sessionId, model: JSON.stringify(bots.modelOf(bot)) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_bot_list',
    description: `列出 ${brand} 里所有 Bot 及其状态（running / idle / cold）。`,
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          bots: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                instructions: { type: 'string', required: true },
                model: {
                  type: 'object',
                  required: true,
                  additionalProperties: false,
                  properties: {
                    provider: { type: 'string', required: true },
                    model: { type: 'string', required: true },
                    reasoningEffort: { type: 'string' },
                  },
                },
                status: { type: 'string', required: true },
                online: { type: 'boolean', required: true },
                tags: { type: 'array', items: { type: 'string' } },
                allowedTools: { type: 'array', items: { type: 'string' } },
                workbookPath: { type: 'string' },
                createdAt: { type: 'number', required: true },
                updatedAt: { type: 'number', required: true },
              },
            },
          },
        },
      },
      render: textRender,
    },
    async execute() {
      return { bots: bots.list() }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_send',
    description: `给 ${brand} 里的某个 Bot 投递一条消息，等它这一轮跑完，返回它的回复。`
      + '投递走 followup 排队：Bot 正在跑别的任务时不会被打断，等当前回合结束才收到。',
    parameters: {
      botId: { type: 'string', required: true, description: 'Bot 的 id 或名字。' },
      text: { type: 'string', required: true, description: '要发给它的话。' },
      timeoutMs: { type: 'number', description: '等待上限毫秒，默认 180000。超时不算失败。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          botId: { type: 'string', required: true },
          name: { type: 'string', required: true },
          reply: { type: 'string', required: true },
          settled: { type: 'boolean', required: true },
          state: { type: 'string', required: true },
          error: { type: 'string' },
          offline: { type: 'boolean' },
          fallbackReason: { type: 'string' },
          elapsedMs: { type: 'number', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `${value.reply === '' ? '（这一轮没有可见回复）' : value.reply}\n\n— state=${value.state} settled=${value.settled} ${value.elapsedMs}ms`
          + (value.offline === true ? `（本地兜底：${value.fallbackReason ?? 'unknown'}）` : ''),
      }],
    },
    async execute(args) {
      return await bots.send(args ?? {})
    },
    timeoutMs: 200_000,
  }))

  ctx.tools.register(defineTool({
    name: 'hive_bot_remove',
    description: `从 ${brand} 里删掉一个 Bot：先拆会话，再删记录。会话历史文件留在磁盘上，不主动删除。`,
    parameters: {
      botId: { type: 'string', required: true, description: 'Bot 的 id 或名字。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          removed: { type: 'string', required: true },
          sessionId: { type: 'string', required: true },
        },
      },
      render: textRender,
    },
    async execute(args) {
      const bot = await bots.remove(args?.botId)
      return { removed: bot.name, sessionId: bot.sessionId }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_group_create',
    description: `在 ${brand} 里建一个群聊房间：把若干 Bot 放进同一个房间，之后一条消息可以按 @ 路由给指定的人。`,
    parameters: {
      name: { type: 'string', required: true, description: '群名（唯一）。' },
      members: {
        type: 'array',
        required: true,
        items: { type: 'string' },
        description: '成员 Bot 的名字或 id 列表，至少一个。',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          name: { type: 'string', required: true },
          members: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: textRender,
    },
    async execute(args) {
      const group = groups.create(args ?? {})
      return {
        id: group.id,
        name: group.name,
        members: group.members.map(id => bots.find(id)?.name ?? id),
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_group_list',
    description: `列出 ${brand} 里的全部群聊房间及其成员。`,
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          groups: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                members: { type: 'array', required: true, items: { type: 'string' } },
                createdAt: { type: 'number', required: true },
              },
            },
          },
        },
      },
      render: textRender,
    },
    async execute() {
      return { groups: groups.list() }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_group_post',
    description: `往 ${brand} 的群里发一条消息。用「@名字」指定由谁接；没人被 @ 时交给群里第一个成员。`
      + '投递是排队的：收件 Bot 正在跑别的任务时不会被打断，等它到回合边界才收到。',
    parameters: {
      group: { type: 'string', required: true, description: '群名或群 id。' },
      text: { type: 'string', required: true, description: '消息内容，可用 @名字 指定收件人。' },
      fromBot: { type: 'string', description: '以某个 Bot 的身份发言（省略则是人发的）。' },
      priority: {
        type: 'string',
        description: '投递优先级：foreground / interactive（默认）/ background。低档任务靠配额与老化防饿死。',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          messageId: { type: 'string', required: true },
          route: { type: 'string', required: true },
          traceId: { type: 'string', required: true },
          deliveries: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                bot: { type: 'string', required: true },
                state: { type: 'string', required: true },
              },
            },
          },
          note: { type: 'string', description: '没有投递时说明原因（@ 到了不存在的人、超过跳数上限等）。' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    async execute(args, exec) {
      // 谁调的这条工具？Bot 自己调时按会话反查身份，不让模型自报家门。
      const caller = exec?.agent === undefined ? undefined : bots.findBySession(exec.agent.id)
      const input = {
        ...(args ?? {}),
        ...(args?.fromBot === undefined && caller !== undefined ? { fromBot: caller.name } : {}),
      }
      const result = await groups.post(input)
      return {
        messageId: result.message.id,
        route: result.message.route,
        traceId: result.message.traceId,
        deliveries: result.deliveries.map(task => ({
          bot: bots.find(task.targetBotId)?.name ?? task.targetBotId,
          state: task.state,
        })),
        ...result.note === undefined ? {} : { note: result.note },
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_queue_status',
    description: `查看 ${brand} 每个 Bot 的投递队列计数：pending（待投）/ inflight（已发送待进回合）/ delivered（已进回合）/ failed / orphan（重启残留）。`,
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          since: { type: 'number', description: '统计基线时间；未清零则缺省' },
          counts: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                bot: { type: 'string', required: true },
                pending: { type: 'number', required: true },
                inflight: { type: 'number', required: true },
                delivered: { type: 'number', required: true },
                failed: { type: 'number', required: true },
                orphan: { type: 'number', required: true },
                settled: { type: 'number', required: true },
                merged: { type: 'number', required: true },
                discarded: { type: 'number', required: true },
                cancelled: { type: 'number', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value.counts, null, 2) }],
    },
    async execute() {
      const since = queue.statsSince()
      return { counts: queue.counts(), ...since === undefined ? {} : { since } }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_queue_orphans',
    description: `列出 ${brand} 队列里重启残留（orphan）的任务，游标分页，含原文与时间，确认没有消息被静默丢弃。`,
    parameters: {
      limit: { type: 'number', description: '每页条数，默认 20，上限 100。' },
      cursor: { type: 'string', description: '上一页返回的 nextCursor。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          orphans: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                taskId: { type: 'string', required: true },
                key: { type: 'string', required: true },
                bot: { type: 'string', required: true },
                text: { type: 'string', required: true },
                state: { type: 'string', required: true },
                attempts: { type: 'number', required: true },
                messageId: { type: 'string' },
                traceId: { type: 'string' },
                error: { type: 'string' },
                orphanedAt: { type: 'number' },
                createdAt: { type: 'number' },
              },
            },
          },
          nextCursor: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    async execute(args) {
      const page = queue.orphans({ limit: args?.limit, cursor: args?.cursor })
      return { orphans: page.items, ...page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor } }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_queue_retry',
    description: `把 ${brand} 队列里一条 orphan 任务重新入队重投（attempts 归零、超时窗口重置）。`,
    parameters: {
      taskId: { type: 'string', required: true, description: 'orphan 任务的 taskId 或 key。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          taskId: { type: 'string', required: true },
          state: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: `${value.taskId} → ${value.state}` }],
    },
    async execute(args) {
      const r = queue.retry(args?.taskId)
      return { taskId: String(r.taskId), state: String(r.state) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_queue_discard',
    description: `丢弃 ${brand} 队列里一条 orphan 任务（保留审计痕迹，不再重投）。`,
    parameters: {
      taskId: { type: 'string', required: true, description: 'orphan 任务的 taskId 或 key。' },
      reason: { type: 'string', description: '丢弃原因，默认 manual。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          taskId: { type: 'string', required: true },
          state: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: `${value.taskId} → ${value.state}` }],
    },
    async execute(args) {
      const r = queue.discard(args?.taskId, args?.reason)
      return { taskId: String(r.taskId), state: String(r.state) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_bot_set_online',
    description: `让 ${brand} 的某个 Bot 上线或下线。下线后它不再消费队列（消息留队直到超时），用于排障与验收。`,
    parameters: {
      botId: { type: 'string', required: true, description: 'Bot 的 id 或名字。' },
      online: { type: 'boolean', required: true, description: 'true 上线，false 下线。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          bot: { type: 'string', required: true },
          online: { type: 'boolean', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: `${value.bot} 现在${value.online ? '在线' : '离线'}` }],
    },
    async execute(args) {
      const bot = bots.setOnline(args?.botId, args?.online === true)
      return { bot: bot.name, online: bot.offline !== true }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_bot_update',
    description: `改 ${brand} 里某个 Bot 的名字、人格指令、模型路由或标签。会话已起时人格立即替换，不用重建 Bot。`,
    parameters: {
      botId: { type: 'string', required: true, description: 'Bot 的 id 或当前名字。' },
      name: { type: 'string', description: '新名字（不能与现有重名）。' },
      instructions: { type: 'string', description: '新的人格指令。' },
      provider: { type: 'string', description: '新模型 provider。' },
      model: { type: 'string', description: '新模型 id。' },
      tags: { type: 'array', items: { type: 'string' }, description: '分组标签，整体替换。' },
      allowedTools: { type: 'array', items: { type: 'string' }, description: '作用域工具白名单，例如 ["hive_message"]；不配即全部拒绝。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          name: { type: 'string', required: true },
          instructions: { type: 'string', required: true },
          tags: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: textRender,
    },
    async execute(args) {
      const bot = bots.update(args?.botId, {
        ...args?.name === undefined ? {} : { name: args.name },
        ...args?.instructions === undefined ? {} : { instructions: args.instructions },
        ...args?.provider === undefined ? {} : { provider: args.provider },
        ...args?.model === undefined ? {} : { model: args.model },
        ...args?.tags === undefined ? {} : { tags: args.tags },
        ...args?.allowedTools === undefined ? {} : { allowedTools: args.allowedTools },
      })
      return { id: bot.id, name: bot.name, instructions: bot.instructions, tags: bot.tags ?? [] }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_team_export',
    description: `把 ${brand} 的团队导出成资产包。mode=team 导出旧格式（Bot+群）；mode=pack 导出编制包（含工作流与已验证规则，knowledge 只导 validated）。**不含任何密钥**。`,
    parameters: {
      mode: { type: 'string', description: 'team（默认，旧格式）或 pack（编制包）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          schemaVersion: { type: 'number', required: true },
          mode: { type: 'string', required: true },
          botCount: { type: 'number', required: true },
          groupCount: { type: 'number', required: true },
          workflowCount: { type: 'number', required: true },
          knowledgeCount: { type: 'number', required: true },
          json: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.json }],
    },
    async execute(args) {
      const mode = String(args?.mode ?? 'team')
      if (mode !== 'team' && mode !== 'pack') throw new Error('mode 只能是 team 或 pack')

      const botList = bots.state.bots.map(bot => ({
        name: bot.name,
        instructions: bot.instructions,
        model: bots.modelOf(bot),
        tags: bot.tags ?? [],
      }))
      const groupList = groups.list().map(group => ({ name: group.name, members: group.members }))

      if (mode === 'team') {
        const pack = {
          schemaVersion: 0,
          meta: { name: brand, exportedAt: Date.now(), exportedBy: 'hive-bot' },
          bots: botList,
          groups: groupList,
        }
        return {
          schemaVersion: 0,
          mode: 'team',
          botCount: botList.length,
          groupCount: groupList.length,
          workflowCount: 0,
          knowledgeCount: 0,
          json: JSON.stringify(pack, null, 2),
        }
      }

      // mode=pack：编制包。硬约束——knowledge 只导 validated（draft 不进包）
      const validated = knowledge.list(1000)
        .filter(rule => rule.confidence === 'validated')
        .map(rule => ({
          industry: rule.industry,
          scene: rule.scene,
          owner: rule.owner,
          hookPattern: rule.hookPattern,
          derivedFrom: rule.provenance?.derivedFrom ?? [],
          provenance: { sourceRun: rule.provenance?.sourceRun, sourceNode: rule.provenance?.sourceNode },
        }))
      const pack = {
        pack: {
          version: 1,
          min_hivebot_version: VERSION,
          created_at: new Date().toISOString(),
          name: brand,
          source_run: undefined,
        },
        bots: botList,
        groups: groupList,
        workflows: workflows.definitions().map(entry => ({ name: entry.name, yaml: entry.yaml })),
        knowledge: validated,
      }
      return {
        schemaVersion: 1,
        mode: 'pack',
        botCount: botList.length,
        groupCount: groupList.length,
        workflowCount: pack.workflows.length,
        knowledgeCount: validated.length,
        json: JSON.stringify(pack, null, 2),
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_team_import',
    description: `导入 ${brand} 团队资产包。按名字幂等：已存在的 Bot/群跳过不重建。dryRun=true 时只校验不落库。`,
    parameters: {
      json: { type: 'string', description: '资产包 JSON 字符串（hive_team_export 的输出）。与 path 二选一。' },
      path: { type: 'string', description: '资产包文件路径（相对工作区或绝对路径）。给 path 就不必传 json——宿主自己读文件，避免手动复制大段 JSON。' },
      dryRun: { type: 'boolean', description: 'true 只校验，不建 Bot。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          createdBots: { type: 'number', required: true },
          createdGroups: { type: 'number', required: true },
          skipped: { type: 'number', required: true },
          errors: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `新建 Bot ${value.createdBots}、群 ${value.createdGroups}，跳过 ${value.skipped}` +
          (value.errors.length === 0 ? '' : `；错误：${value.errors.join('；')}`),
      }],
    },
    async execute(args) {
      let raw
      try {
        if (typeof args?.path === 'string' && args.path.trim() !== '') {
          const { readFileSync, existsSync } = await import('node:fs')
          const { isAbsolute, resolve } = await import('node:path')
          const full = isAbsolute(args.path) ? args.path : resolve(process.cwd(), args.path)
          if (!existsSync(full)) return { createdBots: 0, createdGroups: 0, skipped: 0, errors: [`找不到包文件：${args.path}（解析为 ${full}）`] }
          raw = JSON.parse(String(readFileSync(full, 'utf8')))
        } else {
          raw = JSON.parse(String(args?.json ?? ''))
        }
      } catch (error) {
        return { createdBots: 0, createdGroups: 0, skipped: 0, errors: [`json 解析失败：${String(error?.message ?? error)}`] }
      }

      const dryRun = args?.dryRun === true
      let createdBots = 0
      let createdGroups = 0
      let skipped = 0

      // 兼容层：有 pack.version 走新格式；否则旧格式（schemaVersion=0）转成新格式再导
      const normalized = normalizePack(raw, VERSION)
      if (normalized.error !== undefined) {
        return { createdBots: 0, createdGroups: 0, skipped: 0, errors: [normalized.error] }
      }
      const pack = normalized.pack

      // 校验一~四在 src/host/pack.js（纯函数，门禁可直接断言这条路径）
      const checkedPack = validatePackForImport(pack, {
        version: VERSION,
        botExists: name => bots.find(name) !== undefined,
        validateWorkflow: (yaml, options) => workflows.validate(yaml, options),
      })
      const { errors, botList, groupList, workflowList, knowledgeList } = checkedPack

      // 不部分导入：有任何错误就整包拒绝
      if (errors.length > 0) return { createdBots: 0, createdGroups: 0, skipped: 0, errors }

      // ── 写入 ──
      for (const entry of botList) {
        const name = entry.name.trim()
        if (dryRun) { createdBots += 1; continue }
        await bots.create({
          name,
          ...entry.instructions === undefined ? {} : { instructions: entry.instructions },
          ...entry.model?.provider === undefined ? {} : { provider: entry.model.provider },
          ...entry.model?.model === undefined ? {} : { model: entry.model.model },
        })
        if (Array.isArray(entry.tags)) bots.update(name, { tags: entry.tags })
        createdBots += 1
      }

      for (const entry of groupList) {
        if (typeof entry?.name !== 'string') continue
        if (groups.list().some(group => group.name === entry.name)) { skipped += 1; continue }
        if (dryRun) { createdGroups += 1; continue }
        groups.create({ name: entry.name, members: Array.isArray(entry.members) ? entry.members : [] })
        createdGroups += 1
      }

      for (const wf of workflowList) {
        if (dryRun) continue
        workflows.save(wf.yaml)
      }

      // 知识规则以 validated 身份入库（包里只可能是 validated）
      for (const rule of knowledgeList) {
        if (dryRun) continue
        knowledge.adoptValidated(rule)
      }

      return { createdBots, createdGroups, skipped, errors: [] }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_task_cancel',
    description: `取消 ${brand} 队列里的一条任务。queued 立即取消不再执行；已发给 Bot 的（inflight）只记录取消意图，不抢占运行中的回合。`,
    parameters: {
      taskId: { type: 'string', required: true, description: '任务 id 或 key。' },
      reason: { type: 'string', description: '取消原因，默认 manual。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          taskId: { type: 'string', required: true },
          state: { type: 'string', required: true },
          was: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: `${value.taskId} → ${value.state}（原状态 ${value.was}）` }],
    },
    async execute(args) {
      const r = queue.cancel(args?.taskId, args?.reason)
      return { taskId: String(r.taskId), state: String(r.state), was: String(r.was) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_dead_letters',
    description: `死信队列：列出 ${brand} 里 failed / discarded 的任务，含错误、尝试次数、重试次数与时间，游标分页。`,
    parameters: {
      limit: { type: 'number', description: '每页条数，默认 20，上限 100。' },
      cursor: { type: 'string', description: '上一页返回的 nextCursor。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          total: { type: 'number', required: true },
          nextCursor: { type: 'string' },
          items: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                taskId: { type: 'string', required: true },
                bot: { type: 'string', required: true },
                state: { type: 'string', required: true },
                error: { type: 'string' },
                attempts: { type: 'number', required: true },
                retries: { type: 'number', required: true },
                messageId: { type: 'string' },
                traceId: { type: 'string' },
                text: { type: 'string', required: true },
                firstSeen: { type: 'number' },
                lastSeen: { type: 'number' },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify({ total: value.total, items: value.items }, null, 2) }],
    },
    async execute(args) {
      const page = queue.deadLetters({ limit: args?.limit, cursor: args?.cursor })
      return { total: page.total, items: page.items, ...page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor } }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_stats_reset',
    description: `把 ${brand} 的统计基线清零：清空历史流水与 orphan 池（活队列不动），之后看计数不再被历史遗留误导。`,
    parameters: {
      reason: { type: 'string', description: '清零原因，默认 manual。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          clearedHistory: { type: 'number', required: true },
          clearedOrphans: { type: 'number', required: true },
          since: { type: 'number', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `已清零：history ${value.clearedHistory} 条、orphans ${value.clearedOrphans} 条；基线时间 ${new Date(value.since).toLocaleString('zh-CN')}`,
      }],
    },
    async execute(args) {
      const r = queue.resetStats(args?.reason)
      return { clearedHistory: r.clearedHistory, clearedOrphans: r.clearedOrphans, since: r.since }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_alerts',
    description: `${brand} 巡检告警：守卫暂停、inflight 卡住超 2 分钟、单 Bot 待投超 20 条。同类 5 分钟内只记一次。`,
    parameters: {
      limit: { type: 'number', description: '最多返回多少条，默认 20。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          total: { type: 'number', required: true },
          items: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                kind: { type: 'string', required: true },
                detail: { type: 'string', required: true },
                at: { type: 'number', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.total === 0
          ? '巡检正常：暂无告警'
          : `共 ${value.total} 条告警\n` + value.items.map(item => `- [${new Date(item.at).toLocaleTimeString('zh-CN')}] ${item.kind}: ${item.detail}`).join('\n'),
      }],
    },
    async execute(args) {
      const limit = Math.min(Math.max(args?.limit ?? 20, 1), 50)
      return { total: alerts.length, items: alerts.slice(-limit) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_diag',
    description: `${brand} 诊断：宿主是否提供 webServer、面板数据路由是否注册成功、当前 Bot 与队列概况。`,
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          webServer: { type: 'boolean', required: true },
          route: { type: 'string', required: true },
          bots: { type: 'number', required: true },
          pending: { type: 'number', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `webServer=${value.webServer} · route=${value.route} · bots=${value.bots} · pending=${value.pending}`,
      }],
    },
    async execute() {
      const counts = queue.counts()
      return {
        webServer: ctx.get('webServer') !== undefined,
        route: routeStatus,
        bots: bots.state.bots.length,
        pending: counts.reduce((acc, row) => acc + row.pending, 0),
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_guard_status',
    description: `${brand} 单回合失控守卫的当前状态：哪些会话被暂停、暂停原因、最近暂停记录与阈值。`,
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          paused: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                sessionId: { type: 'string', required: true },
                reason: { type: 'string', required: true },
              },
            },
          },
          recentCount: { type: 'number', required: true },
          limits: {
            type: 'object',
            required: true,
            additionalProperties: false,
            properties: {
              maxErrorSteps: { type: 'number', required: true },
              maxStepErrors: { type: 'number', required: true },
              maxRepeatCalls: { type: 'number', required: true },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `当前暂停 ${value.paused.length} 个会话；累计暂停记录 ${value.recentCount} 条；` +
          `阈值：连续全错步 ${value.limits.maxErrorSteps}、步内连续失败 ${value.limits.maxStepErrors}、重复调用 ${value.limits.maxRepeatCalls}`,
      }],
    },
    async execute() {
      return {
        paused: guard.snapshot().map(item => ({ sessionId: item.sessionId, reason: String(item.reason) })),
        recentCount: guard.pauses.length,
        limits: {
          maxErrorSteps: guard.maxErrorSteps,
          maxStepErrors: guard.maxStepErrors,
          maxRepeatCalls: guard.maxRepeatCalls,
        },
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_knowledge_sink',
    description: `${brand} 知识沉淀：把本次运行产出的规则写入知识库（v1 只允许 draft）。去重键为 (industry, scene, hook_pattern) 三元组。`,
    parameters: {
      runId: { type: 'string', required: true, description: '产出规则的运行 id。' },
      nodeId: { type: 'string', required: true, description: '最终产出规则的节点 id。' },
      rules: {
        type: 'array',
        required: true,
        description: '规则数组：{ industry, scene, owner, hookPattern, derivedFrom[] }',
      },
      mode: { type: 'string', description: 'v1 只支持 draft_only。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          created: { type: 'array', required: true, items: { type: 'string' } },
          skippedCount: { type: 'number', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `写入 ${value.created.length} 条${value.created.length > 0 ? `：${value.created.join(', ')}` : ''}；跳过 ${value.skippedCount} 条`,
      }],
    },
    async execute(args) {
      const result = knowledge.sink(args ?? {}, runId => workflows.runOf(runId))
      return { created: result.created, skippedCount: result.skipped.length }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_knowledge_distill',
    description: `${brand} 知识蒸馏：把多条冗长的历史规则提炼成一条高密度规则，并把旧规则软废弃（不删除、可反查）。用于「复盘 / 总结」，或同一问题的经验累积到 3 条以上时。`,
    parameters: {
      industry: { type: 'string', required: true, description: '行业/领域标签。' },
      scene: { type: 'string', required: true, description: '场景标签。' },
      hookPattern: { type: 'string', required: true, description: '提炼后的高密度规则或话术（只写一条，越具体越好）。' },
      owner: { type: 'string', description: '归属人 / 岗位。' },
      fromRuleIds: { type: 'array', items: { type: 'string' }, description: '被提炼的旧规则 id；这些规则会被标记 supersededBy，不再参与检索。' },
      note: { type: 'string', description: '复盘备注：为什么合并、合并后少了什么。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          id: { type: 'string', required: true },
          superseded: { type: 'array', required: true, items: { type: 'string' } },
          remaining: { type: 'number', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `蒸馏完成：${value.id}；废弃 ${value.superseded.length} 条；现存有效 ${value.remaining} 条`,
      }],
    },
    async execute(args) {
      const result = knowledge.distill(args ?? {})
      return { ok: true, id: result.id, superseded: result.superseded, remaining: result.remaining }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_knowledge_trace',
    description: `${brand} 知识反查：由规则 id 反查它的来源运行与产出节点。返回 not_found / empty_provenance / 正常三种。`,
    parameters: {
      ruleId: { type: 'string', required: true, description: '规则 id，形如 rule-<runId>-<n>。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          error: { type: 'string' },
          ruleId: { type: 'string' },
          sourceNode: { type: 'string' },
          runId: { type: 'string' },
          runState: { type: 'string' },
          producedAt: { type: 'number' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.ok === true
          ? `✅ ${value.ruleId}｜来源 run=${value.runId}（${value.runState}）｜产出节点=${value.sourceNode}`
          : `❌ ${value.error}${value.ruleId === undefined ? '' : `（${value.ruleId}）`}`,
      }],
    },
    async execute(args) {
      const r = knowledge.trace(String(args?.ruleId ?? ''), id => workflows.runOf(id))
      if (r.ok !== true) return { ok: false, error: r.error, ...r.ruleId === undefined ? {} : { ruleId: r.ruleId } }
      return {
        ok: true,
        ruleId: r.rule.id,
        sourceNode: r.sourceNode,
        producedAt: r.producedAt,
        ...r.run === undefined ? {} : { runId: r.run.runId, runState: r.run.state },
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_knowledge_retrieve',
    description: `${brand} 知识检索：按行业/场景取回历史规则（供编排注入或人工查看）。v1 会返回 draft，带 confidence 标识。`,
    parameters: {
      industry: { type: 'string', description: '行业过滤，如「女装」；省略则不筛。' },
      scene: { type: 'string', description: '场景过滤，如「夏季上新」；省略则不筛。' },
      limit: { type: 'number', description: '最多几条，默认 3，上限 20。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          count: { type: 'number', required: true },
          rules: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                industry: { type: 'string', required: true },
                scene: { type: 'string', required: true },
                hookPattern: { type: 'string', required: true },
                owner: { type: 'string', required: true },
                confidence: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.count === 0
          ? '没有匹配的历史规则'
          : `找到 ${value.count} 条：\n` + value.rules.map(r => `- [${r.confidence}] ${r.hookPattern}（${r.industry} / ${r.scene} / ${r.owner}）`).join('\n'),
      }],
    },
    async execute(args) {
      const rules = knowledge.retrieve({ industry: args?.industry, scene: args?.scene, limit: args?.limit })
      return {
        count: rules.length,
        rules: rules.map(rule => ({
          id: rule.id,
          industry: rule.industry,
          scene: rule.scene,
          hookPattern: rule.hookPattern,
          owner: rule.owner,
          confidence: rule.confidence,
        })),
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_knowledge_promote',
    description: `${brand} 规则晋升：把一条 draft 规则升为 validated。这是主公审批动作，只有你能触发；只有 validated 才会被编进编制包。`,
    parameters: {
      ruleId: { type: 'string', required: true, description: '规则 id，形如 rule-<runId>-<n>。' },
      note: { type: 'string', description: '晋升理由，会记进规则。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          confidence: { type: 'string', required: true },
          changed: { type: 'boolean', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.changed ? `已晋升 ${value.id} → ${value.confidence}` : `${value.id} 已经是 ${value.confidence}，未改动`,
      }],
    },
    async execute(args) {
      const r = knowledge.promote(String(args?.ruleId ?? ''), args?.note)
      return { id: r.id, confidence: r.confidence, changed: r.changed }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_call',
    description: `让一个 Bot 调用另一个 Bot 并**等结果**。建等待边前做环检测：会形成「互相等待」时直接拒绝，不让两个 Bot 卡死。`,
    parameters: {
      to: { type: 'string', required: true, description: '被调用的 Bot 名字或 id。' },
      text: { type: 'string', required: true, description: '要交给它的事。' },
      timeoutMs: { type: 'number', description: '等待上限毫秒，默认 180000。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          from: { type: 'string', required: true },
          to: { type: 'string', required: true },
          reply: { type: 'string', required: true },
          settled: { type: 'boolean', required: true },
          elapsedMs: { type: 'number', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.reply === '' ? '（没有可见回复）' : value.reply }],
    },
    async execute(args, exec) {
      const caller = exec?.agent === undefined ? undefined : bots.findBySession(exec.agent.id)
      const target = bots.find(args?.to)
      if (target === undefined) throw new Error(`没有这个 Bot：${args?.to}`)
      if (caller !== undefined) waits.acquire(caller.id, target.id, 'call')
      try {
        const result = await bots.send({
          botId: target.name,
          text: args?.text,
          ...args?.timeoutMs === undefined ? {} : { timeoutMs: args.timeoutMs },
        })
        return {
          from: caller?.name ?? '人',
          to: target.name,
          reply: result.reply,
          settled: result.settled,
          elapsedMs: result.elapsedMs,
        }
      } finally {
        if (caller !== undefined) waits.release(caller.id, target.id)
      }
    },
    timeoutMs: 200_000,
  }))

  ctx.tools.register(defineTool({
    name: 'hive_waits',
    description: `查看 ${brand} 当前的等待图（谁在等谁），用于排查「互相等待」。`,
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          waits: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                from: { type: 'string', required: true },
                to: { type: 'string', required: true },
                kind: { type: 'string', required: true },
                at: { type: 'number', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value.waits, null, 2) }],
    },
    async execute() {
      return { waits: waits.edges() }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_workflow_validate',
    description: `校验一份 ${brand} 工作流定义（.hive-workflow.yml），不运行：查依赖成环、孤立节点、Bot 是否存在、字段是否完整，并给出拓扑序。`,
    parameters: {
      yaml: { type: 'string', required: true, description: '工作流 YAML 全文。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          errors: { type: 'array', required: true, items: { type: 'string' } },
          warnings: { type: 'array', required: true, items: { type: 'string' } },
          order: { type: 'array', required: true, items: { type: 'string' } },
          nodeCount: { type: 'number', description: '节点数；仅在 YAML 可解析时返回' },
          onFail: { type: 'string', description: '整轮失败策略；仅在 YAML 可解析时返回' },
        },
      },
      render: textRender,
    },
    async execute(args) {
      const result = workflows.validate(args?.yaml)
      const detail = result.definition === undefined ? {} : { nodeCount: result.definition.nodes.length, onFail: result.definition.onFail }
      return { ok: result.ok, errors: result.errors, warnings: result.warnings, order: result.order, ...detail }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_workflow_create',
    description: `保存一份 ${brand} 工作流定义（同名覆盖）。保存前会完整校验，不合法直接报错不落库。`,
    parameters: {
      yaml: { type: 'string', required: true, description: '工作流 YAML 全文。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', required: true },
          nodeCount: { type: 'number', required: true },
          order: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: textRender,
    },
    async execute(args) {
      return workflows.save(args?.yaml)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_workflow_run',
    description: `启动一次 ${brand} 工作流。节点就绪后按队列派给对应 Bot，出队仍受优先级、单飞、节流约束。返回 runId，用 hive_workflow_status 查进度。`,
    parameters: {
      yaml: { type: 'string', description: '工作流 YAML 全文（与 name 二选一）。' },
      name: { type: 'string', description: '已保存的工作流名字（与 yaml 二选一）。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: { type: 'string', required: true },
          name: { type: 'string', required: true },
          nodeCount: { type: 'number', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: `已启动「${value.name}」(${value.runId})，${value.nodeCount} 个节点；用 hive_workflow_status 看进度。` }],
    },
    async execute(args) {
      return workflows.start({ ...args ?? {} })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_workflow_status',
    description: `查一次 ${brand} 工作流运行的节点状态（pending / running / settled / failed / skipped / canceled），含每个节点对应的队列任务状态与失败原因。`,
    parameters: {
      runId: { type: 'string', required: true, description: 'hive_workflow_run 返回的 runId。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: { type: 'string', required: true },
          name: { type: 'string', required: true },
          state: { type: 'string', required: true },
          onFail: { type: 'string', required: true },
          createdAt: { type: 'number', required: true },
          error: { type: 'string' },
          nodes: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                bot: { type: 'string', required: true },
                state: { type: 'string', required: true },
                type: { type: 'string' },
                priority: { type: 'string', required: true },
                after: { type: 'array', required: true, items: { type: 'string' } },
                taskState: { type: 'string' },
                attempts: { type: 'number', required: true },
                error: { type: 'string' },
                output: { type: 'string' },
                deadline: { type: 'number' },
                awaitingSince: { type: 'number' },
                approvalDecision: { type: 'string' },
                approvalNote: { type: 'string' },
                decisionAuthority: { type: 'string' },
                policy: { type: 'string' },
                decidedBy: { type: 'string' },
                costCalls: { type: 'number' },
              },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `「${value.name}」${value.state}（on_fail=${value.onFail}）\n` + value.nodes
          .map(node => `${node.id} [${node.state}] → ${node.bot}${node.after.length > 0 ? ` ← ${node.after.join('+')}` : ''}`
            + `${node.taskState === undefined ? '' : ` 队列:${node.taskState}`}`
            + `${node.error === undefined ? '' : ` 原因:${node.error}`}`)
          .join('\n'),
      }],
    },
    async execute(args) {
      const r = workflows.status(args?.runId)
      // 白名单化：只回传 schema 声明过的字段，避免新增内部字段把校验撑破
      return {
        runId: r.runId,
        name: r.name,
        state: r.state,
        onFail: r.onFail,
        createdAt: r.createdAt,
        ...r.error === undefined ? {} : { error: String(r.error) },
        nodes: r.nodes.map(n => ({
          id: n.id,
          bot: n.bot ?? '',
          state: n.state,
          priority: n.priority ?? 'interactive',
          after: Array.isArray(n.after) ? n.after : [],
          attempts: Number(n.attempts ?? 0),
          ...n.type === undefined ? {} : { type: String(n.type) },
          ...n.taskState === undefined ? {} : { taskState: String(n.taskState) },
          ...n.error === undefined ? {} : { error: String(n.error) },
          ...typeof n.output === 'string' ? { output: n.output.slice(0, 200) } : {},
          ...n.deadline === undefined ? {} : { deadline: Number(n.deadline) },
          ...n.awaitingSince === undefined ? {} : { awaitingSince: Number(n.awaitingSince) },
          ...n.approvalDecision === undefined ? {} : { approvalDecision: String(n.approvalDecision) },
          ...n.decisionAuthority === undefined ? {} : { decisionAuthority: String(n.decisionAuthority) },
          ...n.policy === undefined ? {} : { policy: String(n.policy) },
          ...n.decidedBy === undefined ? {} : { decidedBy: String(n.decidedBy) },
          ...n.costCalls === undefined ? {} : { costCalls: Number(n.costCalls) },
          ...n.approvalNote === undefined ? {} : { approvalNote: String(n.approvalNote) },
        })),
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_workflow_list',
    description: `列出 ${brand} 最近的工作流运行（状态、节点数、失败节点数）。`,
    parameters: {
      limit: { type: 'number', description: '最多返回多少条，默认 20。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runs: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                runId: { type: 'string', required: true },
                name: { type: 'string', required: true },
                state: { type: 'string', required: true },
                createdAt: { type: 'number', required: true },
                endedAt: { type: 'number' },
                nodeCount: { type: 'number', required: true },
                failed: { type: 'number', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.runs.length === 0
          ? '（还没有运行记录）'
          : value.runs.map(run => `${run.runId}  ${run.name}  ${run.state}  ${run.failed}/${run.nodeCount} 失败`).join('\n'),
      }],
    },
    async execute(args) {
      return { runs: workflows.list(args?.limit ?? 20) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_workflow_approve',
    description: '审批一个停在等待状态的 Hive 工作流节点：pass 继续执行，reject 终止整单。',
    parameters: {
      runId: { type: 'string', required: true, description: '工作流运行 id。' },
      nodeId: { type: 'string', required: true, description: '审批节点的 id。' },
      decision: { type: 'string', required: true, description: 'pass 或 reject。' },
      note: { type: 'string', description: '审批备注，会写进节点输出。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: { type: 'string', required: true },
          nodeId: { type: 'string', required: true },
          state: { type: 'string', required: true },
          runState: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `节点 ${value.nodeId} → ${value.state}；整单 ${value.runState}`,
      }],
    },
    async execute(args) {
      const decision = String(args?.decision ?? '').trim()
      if (decision !== 'pass' && decision !== 'reject') throw new Error('decision 只能是 pass 或 reject')
      const r = workflows.approve(args?.runId, args?.nodeId, decision, args?.note)
      return { runId: r.runId, nodeId: r.nodeId, state: r.state, runState: r.runState }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_workflow_cancel',
    description: `取消一次 ${brand} 工作流运行：停止派发新节点，未开始的节点标 canceled。已在跑的回合不会被打断（DSH 没有回合内中断）。`,
    parameters: {
      runId: { type: 'string', required: true, description: '要取消的 runId。' },
      reason: { type: 'string', description: '取消原因，默认 canceled-by-user。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: { type: 'string', required: true },
          state: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: `${value.runId} → ${value.state}` }],
    },
    async execute(args) {
      return workflows.cancel(args?.runId, args?.reason)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_debug_pump',
    description: `【测试用】让某个 Bot 的队列调度失效，用来验证 stalled 超时真的会触发。生产环境不要用。`,
    parameters: {
      botId: { type: 'string', required: true, description: 'Bot 的 id 或名字。' },
      fail: { type: 'boolean', required: true, description: 'true 注入故障（pump 不再工作），false 恢复。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          bot: { type: 'string', required: true },
          injected: { type: 'boolean', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: `${value.bot} pump 故障注入=${value.injected}` }],
    },
    async execute(args) {
      const bot = bots.find(args?.botId)
      if (bot === undefined) throw new Error(`没有这个 Bot：${args?.botId}`)
      queue.injectPumpFailure(bot.id, args?.fail === true)
      return { bot: bot.name, injected: args?.fail === true }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_group_log',
    description: `看 ${brand} 某个群最近的聊天记录与每条消息的投递结果。`,
    parameters: {
      group: { type: 'string', required: true, description: '群名或群 id。' },
      limit: { type: 'number', description: '最多返回多少条，默认 20。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          group: { type: 'string', required: true },
          log: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.log }],
    },
    async execute(args) {
      const result = groups.history(args?.group, args?.limit ?? 20)
      const lines = result.messages.map(message => {
        const who = message.from.kind === 'bot' ? message.from.name : '人'
        const deliveries = message.deliveries.map(task => `${task.bot}:${task.state}`).join(' ')
        return `[${who}] ${message.text}  → ${deliveries || '无投递'}`
      })
      return { group: result.group.name, log: lines.join('\n') || '（还没有消息）' }
    },
  }))
}
