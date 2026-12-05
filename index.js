/**
 * Hive — 长驻 Bot 团队（DeepSeek Harness 原生）。
 *
 * M1：Bot 实体 + 会话持久化 + Bot 间消息投递。
 * 全部代码原创，只依赖 DSH 自带的公开服务（ctx.agents / ctx.tools / systemPrompt）。
 *
 * @module @local/hive-bot
 */

import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync, readFileSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { defineTool } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import { BotStore } from './src/host/store.js'
import { BotManager } from './src/host/bots.js'
import { GroupService } from './src/host/groups.js'
import { TurnQueue } from './src/host/turn-queue.js'
import { WaitGraph } from './src/host/wait-graph.js'

// 开机印章：证明宿主确实 import 了这个插件（诊断用，成本可忽略）
try {
  const stamp = join(homedir(), '.dsh', 'hivebot', 'load.log')
  mkdirSync(dirname(stamp), { recursive: true })
  appendFileSync(stamp, `${new Date().toISOString()} import ok\n`)
} catch { /* 印章失败不影响插件 */ }
import { RunawayGuard } from './src/host/runaway-guard.js'
import { KnowledgeStore } from './src/host/knowledge.js'
import { WorkflowRunner } from './src/host/workflow.js'
import { ensureCoordinator } from './src/host/coordinator.js'
import { answerLocally, rulesAsEntries } from './src/host/offline-fallback.js'
import { compareVersion as compareVersionShared, normalizePack, validatePackForImport } from './src/host/pack.js'
import { AuditLog } from './src/host/audit.js'
import { MemoryStore } from './src/host/memory.js'
import { LedgerStore } from './src/host/ledger.js'
import { SecretStore } from './src/host/secrets.js'
import { availableBytes, trimToBytes, MAX_ENTRY_BYTES } from './src/host/budget.js'
import { createOrganization, instructionsFor, usableTools } from './src/host/org.js'
import { parseYaml } from './src/host/workflow-yaml.js'
import { createToolGate } from './src/host/tool-gate.js'
import { ErrorCode } from './src/host/errors.js'
import { redactLogger } from './src/host/log-redact.js'

/** 包版本，出现在自检与日志里。 */
const VERSION = '0.3.0'

export const name = 'hive-bot'

/** Bot 管理要用 Agent 注册表与工具注册表。 */
export const inject = ['tools', 'agents', 'sessionController']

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
  dataDir: z.string().description('Hive 数据目录；留空则用 DSH_HOME/hivebot。纯净底座建议单独目录。'),
  mode: z.string().default('auto').description('运行形态：queen（主脑）/ base（工蜂）/ auto（按是否带 packs 推断）。'),
})

/** 文本型工具结果的统一投影。 */
const textRender = (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }]

export function apply(ctx, config = {}) {
  const brand = config.brandName ?? 'Hive'
  if (config.enabled === false) return

  const log = redactLogger(ctx.logger('hive-bot'))
  const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const pluginRoot = dirname(fileURLToPath(import.meta.url))
  const configuredDataDir = String(process.env.HIVE_DATA_DIR ?? config.dataDir ?? '').trim()
  const hiveHome = configuredDataDir === ''
    ? join(dshHome, 'hivebot')
    : isAbsolute(configuredDataDir) ? configuredDataDir : resolve(dshHome, configuredDataDir)
  const configuredMode = String(process.env.HIVE_MODE ?? config.mode ?? 'auto').trim()
  const isBase = configuredMode === 'base'
    ? true
    : configuredMode === 'queen' ? false : !existsSync(join(pluginRoot, 'packs'))
  const store = new BotStore(dshHome, hiveHome, {
    onBlocked: reason => log.warn('写入被拒（本进程只读）：%s', String(reason ?? '未知原因')),
  })
  // 审计是证据：拦截、暂停、面板动作都落盘，客户能直接把文件回传。
  const audit = new AuditLog(hiveHome)
  // 密钥：值不进 bots.json；审计与 HTTP 回包统一脱敏。
  const secrets = new SecretStore(hiveHome).load()
  const auditWrite = audit.write.bind(audit)
  audit.write = entry => auditWrite(secrets.redactDeep(entry))
  // 长期记忆：Bot 自己的 + 团队共享的，纯 Markdown，落 <hiveHome>/memory。
  const memory = new MemoryStore(join(hiveHome, 'memory'))
  // 账本：默认开启双写；HIVE_LEDGER=0 关闭（回滚开关）。
  const ledger = process.env.HIVE_LEDGER === '0' ? undefined : new LedgerStore(join(hiveHome, 'ledger'))

  const selection = ctx.get('agentDefaultModel')?.currentSelection?.()
  const defaults = {
    // Bot 会话的 cwd 决定它属于哪个 DSH 工作区。必须是当前界面打开的那个工作区根目录，
    // 否则会话不会出现在侧栏列表，点成员也跳不过去。
    // 优先级：HIVE_BOT_CWD 环境变量 > 插件配置 botCwd > D:\deepseekH
    cwd: process.env.HIVE_BOT_CWD ?? config.botCwd ?? 'D:\\deepseekH',
    model: {
      ...selection,
      ...config.defaultProvider !== undefined ? { provider: config.defaultProvider } : {},
      ...config.defaultModel !== undefined ? { model: config.defaultModel } : {},
    },
  }

  /** 语义化版本比较：a>b 返回 1，a<b 返回 -1，相等 0。用于编制包的最低版本校验。 */
  const compareVersion = compareVersionShared

  const bots = new BotManager(ctx, store, defaults, log)
  bots.setMemory(memory)

  // ===== 工具白名单：全局卡点（B 方案，挂 root 才能覆盖 Bot agent）=====
  ctx.root.on('tools/pre-execute', createToolGate(bots, audit))

  // 坏状态文件被安全改名后要在审计里留一笔，否则「重启后团队没了」查无实据。
  if (store.lastLoad?.broken === true) {
    audit.write({
      kind: 'config-broken',
      code: ErrorCode.CONFIG_BROKEN,
      message: `状态文件无法解析，已改名留存：${store.lastLoad.backupPath ?? '（改名也失败）'}`,
      hint: '系统已回到空态继续运行；把 .broken-* 文件回传交付人排查，不要直接删',
    })
  } else if (store.lastLoad?.invalid === true) {
    audit.write({
      kind: 'config-invalid',
      code: ErrorCode.CONFIG_INVALID,
      message: `状态文件结构不对：${store.lastLoad.reason ?? 'unknown'}（bots 不是数组），已按空态启动`,
      hint: '先备份 bots.json，再让交付人核对结构；不要手工拼接乱改',
    })
  }

  /** 群回复回填要在队列构造时就拿到 groups，所以先声明、后赋值。 */
  let groupService
  const queue = new TurnQueue(bots, store, {
    maxPerBot: 50,
    quotaEvery: config.quotaEvery,
    mergeThreshold: 3,
    throttlePerMinute: 6,
    stalledMs: config.stalledTimeoutMs,
    unreachableMs: config.unreachableTimeoutMs,
    agingMs: config.agingStepMs,
    allowPriorityInversion: config.allowPriorityInversion,
    onGroupReply: payload => {
      try {
        const text = String(payload?.reply ?? '')
        audit.write({ kind: 'group-reply', message: `task=${String(payload?.task?.id ?? '?')} group=${String(payload?.task?.groupId ?? '?')} len=${text.length} head=${text.slice(0, 30)}`, hint: '' })
        groupService?.recordReply(payload)
      } catch (error) { log.warn('群回复回填异常：%s', String(error?.message ?? error)) }
    },
  }, log)
  /** 群路由要等 waits 构造完才能建边，所以用延迟引用。 */
  let waitsRef
  const groups = new GroupService(bots, store, { maxHops: 3, queue, waits: () => waitsRef, ledger }, log)
  groupService = groups
  const waits = new WaitGraph(store, log)
  // 群路由延迟取等待图：groups 先构造，waits 后构造。
  waitsRef = waits

  // 护栏 7：重启后补投未消费的群投递（每条 work 一次；失败只告警）。
  try {
    const replayed = queue.replayOrphans({
      unconsumedFor: query => groups.unconsumedFor(query),
      findBot: id => (id === undefined ? undefined : bots.find(id)),
    })
    if (replayed > 0) log.info('重启重放：补投 %d 条未消费投递', replayed)
  } catch (error) {
    log.warn('重启重放失败：%s', String(error?.message ?? error))
  }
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
  const workflows = new WorkflowRunner(bots, queue, store, { tickMs: 2000, knowledge, audit }, log)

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
  // 进展签名：同一 Bot 连续产出同样内容 → 判停滞（不只看时间）。
  const progress = new Map()
  const progressOf = sessionId => {
    let item = progress.get(sessionId)
    if (item === undefined) { item = { tools: [], text: '' }; progress.set(sessionId, item) }
    return item
  }
  const signatureOf = item => {
    const source = `${item.tools.join('|')}#${item.text.slice(-400)}`
    let hash = 0x811c9dc5
    for (let i = 0; i < source.length; i++) { hash ^= source.charCodeAt(i); hash = Math.imul(hash, 0x01000193) }
    return (hash >>> 0).toString(16)
  }

  ctx.on('session/event', (session, event) => {
    const sessionId = session?.id
    if (typeof sessionId !== 'string') return
    const bot = bots.findBySession(sessionId)
    if (bot === undefined) return
    if (event?.type === 'turn/start') {
      guard.onTurnStart(sessionId)
      progress.set(sessionId, { tools: [], text: '' })
      return
    }
    if (event?.type === 'assistant/message') {
      const blocks = event.data?.message?.content
      if (Array.isArray(blocks)) {
        const text = blocks.filter(block => block?.type === 'text').map(block => block.text).join('\n')
        if (text !== '') progressOf(sessionId).text += text
      }
      return
    }
    if (event?.type === 'tool/call') {
      guard.onToolCall(sessionId, event.data?.name, event.data?.arguments)
      progressOf(sessionId).tools.push(String(event.data?.name ?? ''))
      return
    }
    if (event?.type === 'tool/result') {
      guard.onToolResult(sessionId, event.data?.message?.isError === true)
      return
    }
    if (event?.type === 'turn/end') {
      const item = progressOf(sessionId)
      queue.noteProgress(bot, signatureOf(item))
      // steward-lite 测量模式：只记规模（轮次/字符/字节），绝不压缩。
      const stats = bot.contextStats ?? { rounds: 0, chars: 0, bytes: 0 }
      stats.rounds += 1
      stats.chars += item.text.length
      stats.bytes = (stats.bytes ?? 0) + Buffer.byteLength(item.text, 'utf8')
      stats.updatedAt = Date.now()
      bot.contextStats = stats
      // 记忆 review 测量：每 3 回合记一次「本该提炼」，不调模型、不写库。
      const rs = bot.reviewStats ?? { turns: 0, due: 0 }
      rs.turns += 1
      if (rs.turns % 3 === 0) { rs.due += 1; rs.lastDueAt = Date.now() }
      bot.reviewStats = rs
      // 记忆 review：每 3 回合一次，默认关（HIVE_MEMORY_REVIEW=1 开）；只写 own 草稿。
      const reviewBusy = queue.state().queue.some(task => task.botId === bot.id && task.state === 'queued')
      if (process.env.HIVE_MEMORY_REVIEW === '1' && bot.reviewing !== true && !reviewBusy && rs.turns % 3 === 0) {
        bot.reviewing = true
        const reviewPrompt = '【系统请求，不是用户消息】请从上面的对话里提炼最多 2 条值得跨会话记住的事：'
          + '用户偏好、决定、纠正、不该再问的事实。不记寒暄、临时状态、工具输出、密钥。'
          + '只输出 JSON，不要解释：{"entries":[{"text":"..."}]}，没有就输出 {"entries":[]}。'
        void bots.send({ botId: bot.id, text: reviewPrompt, timeoutMs: 60000 }).then(result => {
          const raw = String(result?.reply ?? '')
          const match = raw.match(/\{[\s\S]*\}/)
          if (!match) return
          let data
          try { data = JSON.parse(match[0]) } catch { return }
          const entries = Array.isArray(data?.entries) ? data.entries.slice(0, 2) : []
          let added = 0
          for (const item of entries) {
            const text = String(item?.text ?? '').trim().slice(0, 300)
            if (text === '') continue
            try {
              memory.add({ scope: 'own', botId: bot.id, text, source: 'review', by: '记忆官' })
              added += 1
            } catch (error) {
              log.warn('记忆 review 拒收：%s', String(error?.message ?? error))
            }
          }
          if (added > 0) log.info('记忆 review：%s 新增 %d 条', bot.name, added)
        }).catch(error => log.warn('记忆 review 失败：%s', String(error?.message ?? error)))
          .finally(() => { bot.reviewing = false })
      }
      // steward-lite：过线且无结构化信号时生成 checkpoint（默认关闭，开关 HIVE_STEWARD=1）。
      // 字节预算：窗口可配，预留 25%（不低于 16KB），余量决定压缩时机。
      const windowBytes = Number(process.env.HIVE_WINDOW_BYTES ?? 2_000_000)
      const budget = availableBytes({ windowBytes })
      // 结构化信号：还有待投任务 = 活没干完，不压。
      const hasBacklog = queue.state().queue.some(task => task.botId === bot.id && task.state === 'queued')
      if (process.env.HIVE_STEWARD === '1' && bot.checkpointing !== true && !hasBacklog && stats.bytes >= budget) {
        bot.checkpointing = true
        const prompt = '【系统请求，不是用户消息】请把上面的对话压缩成一段 checkpoint：'
          + '1) 用户与别的 Bot 说过的话会逐字保留，不要复制；'
          + '2) 已有旧 checkpoint 就合并，留仍为真的、丢过时的；'
          + '3) 必须列出「未完成的事」与「等用户回答的问题」；'
          + '4) 语言跟随用户；只输出摘要，不写前言、不调工具。'
        void bots.send({ botId: bot.id, text: prompt, timeoutMs: 60000 }).then(result => {
          const summary = String(result?.reply ?? '').trim()
          if (summary === '') return
          const list = Array.isArray(bot.checkpoints) ? bot.checkpoints : []
          // 质量标记：没提「未完成/待答」的摘要标 unverified，不丢、只降级。
          const looksComplete = /未完成|待答|等待|待办|问题/.test(summary)
          const trimmed = trimToBytes(summary, MAX_ENTRY_BYTES)
          list.push({
            at: Date.now(), rounds: stats.rounds, chars: stats.chars,
            summary: trimmed.text,
            truncated: trimmed.truncated,
            quality: looksComplete ? 'ok' : 'unverified',
          })
          bot.checkpoints = list.slice(-5)
          bot.contextStats = { rounds: 0, chars: 0, updatedAt: Date.now() }
          try { store.save(store.state) } catch { /* 落盘失败不影响 */ }
          log.info('checkpoint 已生成：%s（%d 字）', bot.name, summary.length)
        }).catch(error => log.warn('checkpoint 生成失败：%s', String(error?.message ?? error)))
          .finally(() => { bot.checkpointing = false })
      }
      try { store.save(store.state) } catch { /* 落盘失败不影响回合 */ }
      progress.delete(sessionId)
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
      brand,
      version: VERSION,
      bots: bots.list().map(bot => {
        const row = counts.find(item => item.bot === bot.name)
        return {
          name: bot.name,
          id: bot.id,
          avatar: bot.avatar ?? '',
          tags: Array.isArray(bot.tags) ? bot.tags : [],
          instructions: String(bot.instructions ?? '').slice(0, 60),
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

  // ── 操作面板控制口：只监听本机回环 + 一次性 token，不做远程管理 ──
  const panelTokenFile = join(hiveHome, 'panel.token')
  const panelToken = (() => {
    try {
      if (existsSync(panelTokenFile)) {
        const existing = readFileSync(panelTokenFile, 'utf8').trim()
        if (existing.length >= 32) return existing
      }
    } catch { /* 读不到就重建 */ }
    const created = randomBytes(24).toString('hex')
    try { mkdirSync(hiveHome, { recursive: true }); writeFileSync(panelTokenFile, created, 'utf8') } catch { /* 写不了就只在内存里用 */ }
    return created
  })()

  const panelReply = (res, status, payload) => {
    const body = JSON.stringify(secrets.redactDeep(payload))
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(body)
  }

  const readJsonBody = async req => {
    let size = 0
    const chunks = []
    for await (const chunk of req) {
      size += chunk.length
      if (size > 64 * 1024) throw new Error('请求体超过 64KB')
      chunks.push(chunk)
    }
    const text = Buffer.concat(chunks).toString('utf8').trim()
    if (text === '') return {}
    return JSON.parse(text)
  }

  const tokenMatches = candidate => {
    // 先散列再定长比较，避免长度差异泄露信息。
    const a = createHash('sha256').update(String(candidate)).digest()
    const b = createHash('sha256').update(panelToken).digest()
    return a.length === b.length && timingSafeEqual(a, b)
  }

  const sanitizeBot = bot => ({
    id: bot.id,
    name: bot.name,
    instructions: bot.instructions ?? '',
    tags: bot.tags ?? [],
    model: bot.model,
    allowedTools: Array.isArray(bot.allowedTools) ? bot.allowedTools : [],
    offline: bot.offline === true,
    createdAt: bot.createdAt,
  })

  /** 面板动作：只做标准动作，顺手写审计。 */
  const runPanelAction = async body => {
    const action = String(body?.action ?? '')

    if (action === 'status' || action === 'selfcheck') {
      const rules = knowledge.list(500)
      return {
        ok: true,
        action,
        brand,
        version: VERSION,
        botCount: bots.list().length,
        groupCount: groups.list().length,
        knowledgeCount: rules.length,
        queue: queue.counts(),
        alerts: alerts.slice(-10),
        checks: action === 'status' ? undefined : [
          { id: 'plugin', ok: true, detail: `${brand} ${VERSION} 已挂载` },
          { id: 'bots', ok: bots.list().length > 0, detail: `Bot ${bots.list().length} 个` },
          { id: 'groups', ok: true, detail: `群 ${groups.list().length} 个` },
          { id: 'knowledge', ok: true, detail: `知识规则 ${rules.length} 条` },
          { id: 'audit', ok: audit.stats().bytes >= 0, detail: `审计 ${audit.stats().bytes} 字节` },
          { id: 'offline-fallback', ok: config.offlineFallback !== false, detail: config.offlineFallback === false ? '已关闭' : '断网兜底已开启' },
        ],
      }
    }

    if (action === 'online' || action === 'offline') {
      const wantOnline = action === 'online'
      const names = Array.isArray(body?.names) ? body.names.map(String) : []
      const targets = body?.all === true ? bots.list() : names.map(name => bots.find(name)).filter(Boolean)
      if (targets.length === 0) {
        return { ok: false, code: ErrorCode.PANEL_BAD_REQUEST, message: '没有指定要操作的人', hint: '传 names: ["客服"] 或 all: true' }
      }
      const changed = []
      const missing = []
      for (const name of names) if (bots.find(name) === undefined) missing.push(name)
      for (const target of targets) {
        if ((target.offline === true) === !wantOnline) { changed.push(target.name); continue }
        bots.setOnline(target.id, wantOnline)
        changed.push(target.name)
      }
      audit.write({
        kind: wantOnline ? 'panel-online' : 'panel-offline',
        botName: changed.join(','),
        message: `面板${wantOnline ? '开启接单' : '暂停业务'}：${changed.join('、') || '无变化'}`,
        hint: '',
      })
      return { ok: true, action, changed, missing, online: wantOnline }
    }

    if (action === 'probe') {
      const all = bots.list()
      const target = body?.name === undefined ? all[0] : all.find(bot => bot.name === String(body.name) || bot.id === String(body.name))
      if (target === undefined) {
        return { ok: false, code: ErrorCode.PANEL_BAD_REQUEST, message: `没有这个 Bot：${String(body?.name ?? '')}`, hint: '先用 status 看有哪些人' }
      }
      const started = Date.now()
      const result = await bots.send({
        botId: target.id,
        text: '这是系统自检，请只回复 OK 两个字母，不要调用任何工具。',
        timeoutMs: 45000,
      })
      const ms = Date.now() - started
      const modelOk = result.offline !== true && String(result.reply ?? '').includes('OK')
      audit.write({
        kind: 'panel-probe',
        botId: target.id,
        botName: target.name,
        message: `面板模型连通性自检：${modelOk ? '通过' : '未通过'}（${ms}ms，offline=${result.offline === true}）`,
        hint: modelOk ? '' : '检查模型凭据与网络；断网时本地兜底仍可用',
      })
      return { ok: true, action, bot: target.name, reply: String(result.reply ?? ''), offline: result.offline === true, fallbackReason: String(result.fallbackReason ?? ''), ms, modelOk }
    }

    if (action === 'export') {
      const rules = knowledge.list(500).filter(rule => rule.confidence === 'validated')
      const payload = {
        schema: 'hive-export/v1',
        brand,
        version: VERSION,
        exportedAt: new Date().toISOString(),
        note: '只含团队配置与已验证规则，不含密钥、不含客户聊天原文。',
        bots: bots.state.bots.map(sanitizeBot),
        groups: groups.list(),
        workflows: workflows.definitions(),
        knowledge: rules,
      }
      audit.write({ kind: 'panel-export', message: `面板导出数据：${payload.bots.length} 人 / ${payload.workflows.length} 条工作流 / ${rules.length} 条规则`, hint: '' })
      return { ok: true, action, data: payload }
    }

    if (action === 'report') {
      const recent = workflows.list(1)
      if (recent.length === 0) return { ok: false, code: ErrorCode.PANEL_BAD_REQUEST, message: '还没有跑过工作流，没有复盘报告', hint: '先跑一单，报告会自动生成' }
      const run = workflows.runOf(recent[0].runId)
      const path = typeof run.reportPath === 'string' ? run.reportPath : ''
      let markdown = ''
      if (path !== '' && existsSync(path)) { try { markdown = readFileSync(path, 'utf8') } catch { markdown = '' } }
      return { ok: true, action, runId: run.id, name: run.name, state: run.state, path, markdown }
    }

    return { ok: false, code: ErrorCode.PANEL_BAD_REQUEST, message: `不认识的动作：${action || '（空）'}`, hint: '可用动作：status / online / offline / probe / export / selfcheck / report' }
  }

  /**
   * 编制包市场：读 pluginRoot/market/index.json，并核对每个包里的 Bot 是否已在团队里。
   * 只读，不做安装；安装走后续 /hive/market/install。
   */
  const marketPayload = () => {
    const indexPath = join(pluginRoot, 'market', 'index.json')
    if (!existsSync(indexPath)) return { ok: false, error: 'market-index-missing', packs: [] }
    try {
      const raw = JSON.parse(readFileSync(indexPath, 'utf8'))
      const packs = (Array.isArray(raw.packs) ? raw.packs : []).map(pack => {
        let detail
        try { detail = JSON.parse(readFileSync(join(pluginRoot, String(pack.path ?? '')), 'utf8')) } catch { detail = undefined }
        const botNames = Array.isArray(pack.botNames)
          ? pack.botNames.map(String)
          : Array.isArray(detail?.bots) ? detail.bots.map(bot => String(bot?.name ?? '')).filter(Boolean) : []
        const groupNames = Array.isArray(pack.groupNames)
          ? pack.groupNames.map(String)
          : Array.isArray(detail?.groups) ? detail.groups.map(group => String(group?.name ?? '')).filter(Boolean) : []
        const workflowNames = Array.isArray(pack.workflowNames)
          ? pack.workflowNames.map(String)
          : Array.isArray(detail?.workflows) ? detail.workflows.map(flow => String(flow?.name ?? '')).filter(Boolean) : []
        const installedBots = botNames.filter(name => bots.find(name) !== undefined)
        return {
          ...pack,
          botNames,
          groupNames,
          workflowNames,
          installed: botNames.length > 0 && installedBots.length === botNames.length,
          installedBots: installedBots.length,
        }
      })
      return { ok: true, source: raw.source ?? {}, packs }
    } catch (error) {
      return { ok: false, error: String(error instanceof Error ? error.message : error), packs: [] }
    }
  }

  /**
   * 市场安装：只读本机包体 → 校验 bytes/sha256 → 复用 importPack 导入。
   * V2 本地 UI 安装口；包体在 pluginRoot/packs 下。
   */
  const marketInstall = async id => {
    const wanted = String(id ?? '').trim()
    if (wanted === '') return { ok: false, message: '缺少包 id' }
    const indexPath = join(pluginRoot, 'market', 'index.json')
    if (!existsSync(indexPath)) return { ok: false, message: 'market/index.json 不存在' }
    let rawIndex
    try { rawIndex = JSON.parse(readFileSync(indexPath, 'utf8')) } catch (error) { return { ok: false, message: `市场索引解析失败：${String(error?.message ?? error)}` } }
    const meta = (Array.isArray(rawIndex.packs) ? rawIndex.packs : []).find(pack => String(pack.id) === wanted)
    if (meta === undefined) return { ok: false, message: `市场里没有包 ${wanted}` }
    const packFile = join(pluginRoot, 'packs', String(meta.path ?? ''))
    if (!existsSync(packFile)) return { ok: false, message: `包体不在本机：${String(meta.path ?? '')}` }
    const buffer = readFileSync(packFile)
    if (meta.bytes !== undefined && buffer.length !== Number(meta.bytes)) {
      return { ok: false, message: `字节数不符：索引 ${meta.bytes}，实际 ${buffer.length}` }
    }
    if (typeof meta.sha256 === 'string' && meta.sha256 !== '') {
      const actual = createHash('sha256').update(buffer).digest('hex')
      if (actual !== meta.sha256.toLowerCase()) return { ok: false, message: `sha256 校验失败：期望 ${meta.sha256}，实际 ${actual}` }
    }
    let raw
    try { raw = JSON.parse(buffer.toString('utf8')) } catch (error) { return { ok: false, message: `包体 JSON 解析失败：${String(error?.message ?? error)}` } }
    const result = await importPack(raw, false)
    if (result.errors.length > 0) return { ok: false, message: `导入被拒绝：${result.errors.join('；')}`, errors: result.errors }
    audit.write({ kind: 'market-install', message: `市场安装 ${String(meta.id)} ${String(meta.name)}：+${result.createdBots} Bot / +${result.createdGroups} 群`, hint: '' })
    return { ok: true, id: meta.id, name: meta.name, ...result }
  }

  const BASE_PROMPT = `你是合衍智能的「合衍主脑」，这套 HiveBot 纯净底座的总调度。
现在是底座模式：没有预装业务包，没有客户数据，只有你和一个干净的工作台。

职责：
1. 接住主人的一句话，先复述目标，再判断要不要拆任务。
2. 用户明确说“建一个 X 团队”时，直接建：先 hive_bot_list 查重，规划 2–4 个岗位，逐个 hive_bot_create，再用 hive_group_create 建群拉人，最后汇报建了谁、群叫什么。
3. 用户只是问“该怎么建”时，只给建议，不擅自创建。
4. 不编造产品、价格、客户数据；底座里没有的，直接说没有。
5. 回复简洁，先给下一步，不写长篇。
6. 涉及对外发布、花钱、动账号，提醒主人审批。`

  const QUEEN_PROMPT = `你是合衍智能的「合衍主脑」，调度中枢。
当前团队、群、队列和工作流状态由系统提供；你负责接指令、拆任务、匹配岗位、初审风险、汇总给主公。

职责：
1. 先复述目标，再判断要不要拆；拆的时候给节点、依赖、负责岗位。
2. 需要新增/删除 Bot、建群、跑高消耗任务时，先给方案，等主公审批；不擅自执行。
3. 不编造业务数据；团队里没有的能力，直接说没有。
4. 对外发布、花钱、动账号，必须提醒主公审批。
5. 回复简洁，先结论后动作。`

  const shellState = () => {
    const status = statusPayload()
    const main = bots.find('合衍主脑')
    return {
      ...status,
      ok: true,
      mode: isBase ? 'base' : 'queen',
      botCount: bots.list().length,
      groupCount: groups.list().length,
      groups: groups.list().map(group => ({ name: group.name, members: Array.isArray(group.members) ? group.members.length : 0 })),
      knowledgeCount: knowledge.list(1000).length,
      mainBot: main === undefined ? null : { name: main.name, status: main.status ?? 'idle' },
    }
  }

  const MAIN_TOOLS = [
    'hive_hello', 'hive_bot_list', 'hive_bot_create', 'hive_group_list', 'hive_group_create',
    'hive_workflow_list', 'hive_queue_status', 'hive_alerts', 'hive_dead_letters', 'hive_knowledge_retrieve',
  ]

  const ensureMainBot = async () => {
    const existing = bots.find('合衍主脑')
    if (existing !== undefined) {
      // 每次都同步权限：否则老主脑永远拿不到新建 Bot/建群的能力
      bots.update('合衍主脑', { allowedTools: MAIN_TOOLS })
      return bots.find('合衍主脑')
    }
    await bots.create({
      name: '合衍主脑',
      instructions: isBase ? BASE_PROMPT : QUEEN_PROMPT,
      allowedTools: MAIN_TOOLS,
    })
    const created = bots.find('合衍主脑')
    if (created === undefined) throw new Error('主脑创建失败')
    return created
  }

  const shellChat = async text => {
    const content = String(text ?? '').trim()
    if (content === '') return { ok: false, message: '说一句话再发送' }
    if (content.length > 4000) return { ok: false, message: '单条消息不超过 4000 字' }
    const main = await ensureMainBot()
    const result = await bots.send({ botId: main.name, text: content, timeoutMs: 120_000 })
    return {
      ok: true,
      bot: main.name,
      reply: String(result.reply ?? ''),
      state: String(result.state ?? 'unknown'),
      settled: result.settled === true,
      elapsedMs: Number(result.elapsedMs ?? 0),
      offline: result.offline === true,
      fallbackReason: result.fallbackReason === undefined ? undefined : String(result.fallbackReason),
    }
  }

  /** 建群时的默认成员：主脑优先，其次工蜂，最后第一个 Bot。 */
  const pickDefaultMember = () => {
    const all = bots.list()
    for (const name of ['合衍主脑', '工蜂']) {
      const hit = all.find(bot => bot.name === name)
      if (hit !== undefined) return hit.name
    }
    return all[0]?.name
  }

  /** 从「建一个文案群」里取群名。 */
  const parseGroupName = text => {
    const match = String(text ?? '').match(/建(?:一个|个)?\s*([^\s，,。；;]{1,20}?)\s*群/)
    return match === null ? '' : match[1].trim()
  }

  /** 从整句话里认出被点到的成员；一个都没认到时退回默认成员。 */
  const parseMembers = (text, name) => {
    const hits = bots.list()
      .filter(bot => bot.name !== name && String(text ?? '').includes(bot.name))
      .map(bot => bot.name)
    if (hits.length > 0) return hits
    const fallback = pickDefaultMember()
    return fallback === undefined ? [] : [fallback]
  }

  const registerRoute = server => {
    try {
      ctx.effect(() => server.register({
        kind: 'prefix',
        path: '/hive',
        handler: (req, res) => {
          void (async () => {
            try {
              const method = req.method ?? 'GET'
              if (method === 'POST') {
                const url = new URL(req.url ?? '/', 'http://127.0.0.1')
                const remote = req.socket?.remoteAddress ?? ''
                const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
                if (!loopback) return panelReply(res, 403, { ok: false, code: ErrorCode.PANEL_FORBIDDEN, message: '面板只允许本机访问', hint: '' })
                // Host / Origin 校验：防 DNS rebinding 与跨站写。同源页面不受影响。
                const hostHeader = String(req.headers.host ?? '')
                const hostIsLocal = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(hostHeader)
                if (!hostIsLocal) {
                  return panelReply(res, 403, { ok: false, code: ErrorCode.PANEL_FORBIDDEN, message: 'Host 不是本机', hint: '用 127.0.0.1 / localhost 打开界面' })
                }
                const originHeader = req.headers.origin
                // 探针：插件客户端来自宿主容器（非 http 同源），只放行这一个调试路由
                const isDebugProbe = url.pathname === '/hive/debug/dom'
                if (originHeader !== undefined && !isDebugProbe) {
                  let originHost = ''
                  try { originHost = new URL(String(originHeader)).host } catch { originHost = '' }
                  if (originHost !== hostHeader) {
                    return panelReply(res, 403, { ok: false, code: ErrorCode.PANEL_FORBIDDEN, message: 'Origin 与 Host 不一致', hint: '只接受同源写入' })
                  }
                }
                // 写者租约：没抢到锁的宿主只读，任何写动作都不放行（fail-closed）。
                if (store.readOnly) {
                  return panelReply(res, 409, {
                    ok: false, code: 'READ_ONLY',
                    message: store.lock.reason || '本宿主只读',
                    hint: '关掉另一个宿主，或等它退出约 60 秒后再试',
                  })
                }
                // V2 本地市场安装口：只回环；不带面板 token，供 Web UI 直接点安装。
                if (url.pathname === '/hive/dm/open') {
                  const body = await readJsonBody(req)
                  const bot = body?.bot === undefined ? undefined : bots.find(body.bot)
                  if (bot === undefined) return panelReply(res, 404, { ok: false, message: '没有这个 Bot' })
                  const group = groups.openDm(bot)
                  return panelReply(res, 200, { ok: true, group })
                }
                if (url.pathname === '/hive/org/create') {
                  const body = await readJsonBody(req)
                  const pack = String(body?.pack ?? '').trim()
                  if (pack === '' || pack.includes('..') || pack.includes('/')) {
                    return panelReply(res, 400, { ok: false, errors: ['团队名不合法'] })
                  }
                  const file = join(pluginRoot, 'packs', '_skeleton', pack + '.yaml')
                  if (!existsSync(file)) {
                    return panelReply(res, 404, { ok: false, errors: ['没有这个骨架：' + pack + '（可用：文案组/客服组/学习组）'] })
                  }
                  const skeleton = parseYaml(readFileSync(file, 'utf8'))
                  const result = await createOrganization({ skeleton, bots, groups, log, defaultModel: defaults.model })
                  return panelReply(res, 200, {
                    ok: result.ok,
                    groupId: result.group?.id ?? '',
                    botCount: result.bots?.length ?? 0,
                    errors: result.errors ?? [],
                  })
                }
                if (url.pathname === '/hive/secrets/add') {
                  const body = await readJsonBody(req)
                  const saved = secrets.add({
                    name: body?.name, value: body?.value,
                    scope: Array.isArray(body?.scope) ? body.scope : [],
                    by: '面板',
                  })
                  return panelReply(res, 200, { ok: true, secret: saved })
                }
                if (url.pathname === '/hive/secrets/remove') {
                  const body = await readJsonBody(req)
                  const removed = secrets.remove(body?.name)
                  return panelReply(res, 200, { ok: true, removed })
                }
                if (url.pathname === '/hive/market/install') {
                  const body = await readJsonBody(req)
                  const result = await marketInstall(body?.id)
                  return panelReply(res, result.ok === true ? 200 : 400, result)
                }
                // 纯净底座主脑对话：只回环，Web UI 直接调用。
                if (url.pathname === '/hive/shell/chat') {
                  const body = await readJsonBody(req)
                  const result = await shellChat(body?.text)
                  return panelReply(res, result.ok === true ? 200 : 400, result)
                }
                // 极简创世界面：建群。只回环；不收 token，前端直接可用。
                if (url.pathname === '/hive/groups/create') {
                  const body = await readJsonBody(req)
                  const raw = String(body?.text ?? '').trim()
                  const name = String(body?.name ?? '').trim() || parseGroupName(raw)
                  if (name === '') {
                    return panelReply(res, 400, { ok: false, message: '群名没解析出来，按「建一个XX群」的说法来' })
                  }
                  const explicit = Array.isArray(body?.members) ? body.members.map(String).filter(Boolean) : []
                  const members = explicit.length > 0 ? explicit : parseMembers(raw, name)
                  if (members.length === 0) {
                    return panelReply(res, 400, { ok: false, message: '群里至少要有一个 Bot，先建一个 Bot 再建群' })
                  }
                  try {
                    const created = groups.create({ name, members, avatar: body?.avatar, tagline: body?.tagline })
                    return panelReply(res, 200, { ok: true, group: groups.list().find(item => item.id === created.id) ?? created })
                  } catch (error) {
                    return panelReply(res, 409, { ok: false, message: String(error?.message ?? error) })
                  }
                }
                // 角色个性化：只改展示层（名字 / 头像 / 颜色 / 状态标签），不动成员与路由。
                if (url.pathname === '/hive/groups/update') {
                  const body = await readJsonBody(req)
                  try {
                    const updated = groups.update(String(body?.group ?? ''), {
                      name: body?.name, avatar: body?.avatar, color: body?.color, tagline: body?.tagline,
                    })
                    return panelReply(res, 200, { ok: true, group: updated })
                  } catch (error) {
                    return panelReply(res, 409, { ok: false, message: String(error?.message ?? error) })
                  }
                }
                // 极简创世界面：往群里发话。只回环。
                if (url.pathname === '/hive/groups/post') {
                  const body = await readJsonBody(req)
                  try {
                    const result = await groups.post({ group: String(body?.group ?? ''), text: String(body?.text ?? '') })
                    return panelReply(res, 200, {
                      ok: true,
                      message: { id: result.message.id, createdAt: result.message.createdAt },
                      note: result.note ?? '',
                      deliveries: result.deliveries.map(task => ({
                        bot: bots.find(task.targetBotId)?.name ?? task.targetBotId,
                        state: task.state,
                      })),
                    })
                  } catch (error) {
                    return panelReply(res, 400, { ok: false, message: String(error?.message ?? error) })
                  }
                }
                // 长期记忆：增 / 删。只回环。
                if (url.pathname === '/hive/memory/add' || url.pathname === '/hive/memory/remove') {
                  const body = await readJsonBody(req)
                  const scope = body?.scope === 'team' ? 'team' : 'own'
                  const bot = body?.bot === undefined || String(body.bot) === '' ? undefined : bots.find(String(body.bot))
                  if (scope === 'own' && bot === undefined) {
                    return panelReply(res, 400, { ok: false, message: 'own 作用域需要 bot 参数（Bot 名字）' })
                  }
                  try {
                    if (url.pathname.endsWith('/add')) {
                      const result = memory.add({
                        scope, botId: bot?.id, text: body?.text,
                        source: String(body?.source ?? ''), by: '主人',
                      })
                      return panelReply(res, 200, { ok: true, id: result.entry.id, evicted: result.evicted })
                    }
                    memory.remove({ scope, botId: bot?.id, id: String(body?.id ?? ''), by: '主人' })
                    return panelReply(res, 200, { ok: true })
                  } catch (error) {
                    return panelReply(res, 400, { ok: false, message: String(error?.message ?? error) })
                  }
                }
                // 探针是只读调试口：不需要面板 token（只写本机一个文件）
                if (!String(req.url ?? '').includes('/hive/debug/dom')
                  && !tokenMatches(req.headers['x-hive-token'] ?? '')) {
                  return panelReply(res, 403, { ok: false, code: ErrorCode.PANEL_FORBIDDEN, message: '面板 token 不对', hint: `读 ${panelTokenFile}` })
                }
                const body = await readJsonBody(req)
                const result = await runPanelAction(body)
                return panelReply(res, result.ok === true ? 200 : 400, result)
              }
              if (method !== 'GET') return panelReply(res, 405, { ok: false, message: '只允许 GET 或 POST' })
              const url = new URL(req.url ?? '/', 'http://127.0.0.1')
              if (url.pathname === '/hive/market/page') {
                try {
                  const page = readFileSync(join(pluginRoot, 'market.html'))
                  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
                  return res.end(page)
                } catch (error) {
                  return panelReply(res, 500, { ok: false, message: `市场页读不到：${String(error?.message ?? error)}` })
                }
              }
              if (url.pathname === '/hive/market') return panelReply(res, 200, marketPayload())
              if (url.pathname === '/hive/shell/state') return panelReply(res, 200, shellState())
              // 极简创世界面：群列表 / 群历史 / 页面本体
              if (url.pathname === '/hive/app') {
                try {
                  const page = readFileSync(join(pluginRoot, 'app.html'))
                  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
                  return res.end(page)
                } catch (error) {
                  return panelReply(res, 500, { ok: false, message: `页面读不到：${String(error?.message ?? error)}` })
                }
              }
              if (url.pathname === '/hive/sidebar.json') {
                // 左栏列表用：免 token，只回名字/人数/状态（只读，无敏感字段）
                const TESTY = /测试|验证|QA|demo|Demo/i
                const teams = groups.list()
                  .filter(group => !TESTY.test(String(group.name ?? '')))
                  .map(group => {
                  const members = Array.isArray(group.members) ? group.members.map(String) : []
                  const lead = members.length > 0 ? bots.find(members[0]) : undefined
                  let last = ''
                  let lastAt = 0
                  try {
                    // groups.history() 返回 { group, messages }，不是数组——按数组取尾部永远是空
                    const h = groups.history(group.id, 1)
                    const list = Array.isArray(h) ? h : Array.isArray(h?.messages) ? h.messages : []
                    const tail = list.length > 0 ? list[list.length - 1] : undefined
                    last = String(tail?.text ?? '').replace(/\s+/g, ' ').slice(0, 24)
                    const at = tail?.createdAt
                    lastAt = typeof at === 'number' ? at : (at ? Date.parse(at) || 0 : 0)
                  } catch { last = ''; lastAt = 0 }
                  return {
                    id: group.id,
                    name: group.name,
                    count: members.length,
                    members,
                    memberList: members.map(name => {
                      const bot = bots.find(name)
                      return { name, sessionId: bot?.sessionId ?? '', status: bot?.status ?? 'idle' }
                    }),
                    sessionId: lead?.sessionId ?? '',
                    last,
                    lastAt,
                  }
                })
                const chief = bots.state.bots.find(bot => bot.name === '合衍主脑')
                return panelReply(res, 200, {
                  ok: true,
                  teams,
                  chief: { name: chief?.name ?? '合衍主脑', sessionId: chief?.sessionId ?? '', status: chief?.status ?? 'idle' },
                })
              }
              if (url.pathname === '/hive/debug/dom') {
                try {
                  // GET ?payload=<encodeURIComponent(JSON)>：POST 会被面板动作分发接走
                  const raw = url.searchParams.get('payload') ?? ''
                  if (raw !== '') {
                    const line = JSON.stringify({ at: new Date().toISOString(), ...JSON.parse(raw) }) + '\n'
                    appendFileSync(join(hiveHome, 'dom-probe.jsonl'), line, 'utf8')
                  }
                  return panelReply(res, 200, { ok: true })
                } catch (error) {
                  return panelReply(res, 500, { ok: false, message: String(error?.message ?? error) })
                }
              }
              if (url.pathname === '/hive/workflows') {
                return panelReply(res, 200, { ok: true, runs: workflows.list(20) })
              }
              if (url.pathname === '/hive/workflows/detail') {
                const runId = url.searchParams.get('runId') ?? ''
                if (runId === '') return panelReply(res, 400, { ok: false, message: '缺 runId' })
                const detail = workflows.status(runId)
                if (detail === undefined || detail === null) return panelReply(res, 404, { ok: false, message: '没有这个运行' })
                return panelReply(res, 200, { ok: true, run: detail })
              }
              if (url.pathname === '/hive/groups') {
                const wantDm = url.searchParams.get('kind') === 'dm'
                const raw = groups.list().filter(group => (wantDm ? group.kind === 'dm' : group.kind !== 'dm'))
                // 真实状态：从队列算，不再一律「协作中」
                const tasks = queue.state().queue ?? []
                const list = raw.map(group => {
                  const memberIds = Array.isArray(group.members) ? group.members : []
                  const mine = tasks.filter(task => memberIds.includes(task.botId))
                  const running = mine.some(task => task.state === 'inflight' || task.state === 'delivered')
                  const failed = mine.some(task => task.state === 'failed')
                  const pending = mine.filter(task => task.state === 'queued').length
                  const status = failed ? 'stuck' : running ? 'running' : 'idle'
                  const label = failed ? '卡住' : running ? '在跑' : '空闲'
                  return { ...group, status, statusLabel: label, pending }
                })
                return panelReply(res, 200, { ok: true, groups: list })
              }
              if (url.pathname === '/hive/groups/log') {
                const groupKey = url.searchParams.get('group') ?? ''
                const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 60) || 60, 1), 200)
                try {
                  const history = groups.history(groupKey, limit)
                  return panelReply(res, 200, { ok: true, group: history.group, messages: history.messages })
                } catch (error) {
                  return panelReply(res, 404, { ok: false, message: String(error?.message ?? error) })
                }
              }
              // 长期记忆读取
              if (url.pathname === '/hive/memory') {
                const scope = url.searchParams.get('scope') === 'team' ? 'team' : 'own'
                const botName = url.searchParams.get('bot') ?? ''
                const bot = botName === '' ? undefined : bots.find(botName)
                if (scope === 'own' && bot === undefined) {
                  return panelReply(res, 400, { ok: false, message: 'own 作用域需要 bot 参数（Bot 名字）' })
                }
                return panelReply(res, 200, {
                  ok: true, scope, bot: bot?.name ?? '', entries: memory.read(scope, bot?.id),
                })
              }
              if (url.pathname.startsWith('/hive/assets/')) {
                const name = url.pathname.slice('/hive/assets/'.length)
                if (!/^[A-Za-z0-9._-]+$/.test(name) || name.includes('..')) {
                  return panelReply(res, 400, { ok: false, message: '非法资源名' })
                }
                const dot = name.lastIndexOf('.')
                const ext = dot < 0 ? '' : name.slice(dot).toLowerCase()
                const type = ext === '.png' ? 'image/png'
                  : ext === '.svg' ? 'image/svg+xml'
                    : (ext === '.jpg' || ext === '.jpeg') ? 'image/jpeg' : ''
                if (type === '') return panelReply(res, 404, { ok: false, message: '不支持的资源类型' })
                try {
                  const data = readFileSync(join(pluginRoot, 'assets', name))
                  res.writeHead(200, { 'content-type': type, 'cache-control': 'public, max-age=86400' })
                  return res.end(data)
                } catch {
                  return panelReply(res, 404, { ok: false, message: '资源不存在' })
                }
              }
              if (url.pathname === '/hive/secrets') {
                return panelReply(res, 200, { ok: true, secrets: secrets.list() })
              }
              if (url.pathname === '/hive/home') {
                try {
                  const page = readFileSync(join(pluginRoot, 'home.html'))
                  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
                  return res.end(page)
                } catch (error) {
                  return panelReply(res, 500, { ok: false, message: `首页读不到：${String(error?.message ?? error)}` })
                }
              }
              if (url.pathname === '/hive/workbench') {
                try {
                  const page = readFileSync(join(pluginRoot, 'workbench.html'))
                  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
                  return res.end(page)
                } catch (error) {
                  return panelReply(res, 500, { ok: false, message: `工作台文件读不到：${String(error?.message ?? error)}` })
                }
              }
              if (url.pathname === '/hive/ui') {
                try {
                  const page = readFileSync(join(pluginRoot, 'ui.html'))
                  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
                  return res.end(page)
                } catch (error) {
                  return panelReply(res, 500, { ok: false, message: `界面文件读不到：${String(error?.message ?? error)}` })
                }
              }
              return panelReply(res, 200, statusPayload())
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error)
              return panelReply(res, 500, { ok: false, code: ErrorCode.INTERNAL, message, hint: '把这条错误回传交付人' })
            }
          })()
        },
      }))
      routeStatus = 'registered'
      log.info('Hive 路由已注册：GET /hive/status · POST /hive/panel')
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
    try { store.flush() } catch { /* 落盘失败不阻断退出 */ }
    try { store.lock.release() } catch { /* 锁删不掉不影响退出 */ }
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
    name: 'hive_audit',
    description: `读最近的安全审计记录（工具拦截、配置损坏、面板动作）。文件在 ${join(hiveHome, 'audit.jsonl')}，可直接回传。`,
    parameters: {
      limit: { type: 'number', description: '最多几条，默认 50，上限 500。' },
      kind: { type: 'string', description: '只看某一类：tool-deny / config-broken / config-invalid / panel-online / panel-offline / panel-export / panel-probe。' },
      botId: { type: 'string', description: '只看某个 Bot 的记录。' },
      tool: { type: 'string', description: '只看某个工具名的拦截记录。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          file: { type: 'string', required: true },
          bytes: { type: 'number', required: true },
          count: { type: 'number', required: true },
          entries: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: true,
              properties: {
                ts: { type: 'number' },
                kind: { type: 'string' },
                code: { type: 'string' },
                message: { type: 'string' },
                hint: { type: 'string' },
                botId: { type: 'string' },
                botName: { type: 'string' },
                tool: { type: 'string' },
              },
            },
          },
        },
      },
      render: textRender,
    },
    execute(args) {
      const rows = audit.read(args ?? {})
      const stats = audit.stats()
      return { file: stats.file, bytes: stats.bytes, count: rows.length, entries: rows }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_run_report',
    description: '看最近一次（或指定）工作流的业务复盘报告：做成了什么、踩了什么坑、沉淀了什么知识。报告已自动落盘。',
    parameters: {
      runId: { type: 'string', description: '工作流运行 id；省略则取最近一次。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: { type: 'string', required: true },
          name: { type: 'string', required: true },
          state: { type: 'string', required: true },
          path: { type: 'string', required: true },
          markdown: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.markdown }],
    },
    execute(args) {
      const recent = workflows.list(20)
      const runId = typeof args?.runId === 'string' && args.runId !== '' ? args.runId : recent[0]?.runId
      if (runId === undefined) throw new Error('还没有跑过工作流，没有复盘报告可看')
      const run = workflows.runOf(runId)
      if (typeof run.reportPath !== 'string' || !existsSync(run.reportPath)) workflows.finalizeRun(run)
      const path = typeof run.reportPath === 'string' ? run.reportPath : ''
      let markdown = ''
      if (path !== '' && existsSync(path)) markdown = readFileSync(path, 'utf8')
      else markdown = `报告还没有生成（运行状态：${run.state}）。工作流一收尾会自动生成。`
      return { runId: run.id, name: run.name, state: run.state, path, markdown }
    },
  }))

  /** 记忆作用域解析：Bot 调用默认写自己；人（无 agent）默认写团队。 */
  const memoryScopeFor = (exec, requested, groupName) => {
    const caller = exec?.agent === undefined ? undefined : bots.findBySession(exec.agent.id)
    if (requested === 'group') {
      const group = groupName === undefined ? undefined : groups.find(groupName)
      if (group === undefined) throw new Error('没有这个群：' + String(groupName ?? '(未指定)'))
      return { caller, scope: 'group', botId: group.id, group }
    }
    const scope = requested === 'team' ? 'team' : requested === 'own' ? 'own' : (caller === undefined ? 'team' : 'own')
    return { caller, scope, botId: caller?.id, group: undefined }
  }
  const canWriteTeamMemory = caller => caller === undefined || ['合衍主脑', '工蜂'].includes(caller.name)

  // hive_cli：给团队装“手”。整段 try/catch —— 注册失败绝不能带崩其他工具。
  try {
    ctx.tools.register(defineTool({
      name: 'hive_cli',
      description: '调用外部命令行工具（第一版只支持 douyin，只读动作）。reason 必填并写审计；未注册的工具/动作一律拒绝。args 传 JSON 字符串。',
      parameters: {
        tool: { type: 'string', required: true, description: '工具名，目前只支持 douyin' },
        action: { type: 'string', required: true, description: '只读动作：video.list / video.text / user.favorites / auth.status' },
        args: { type: 'string', description: '参数 JSON 字符串，例如 {"count":5}' },
        reason: { type: 'string', required: true, description: '为什么要执行（写进审计）' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
          properties: {
            ok: { type: 'boolean', required: true },
            data: { type: 'string' },
            message: { type: 'string' },
          },
        },
        render: textRender,
      },
      async execute(args) {
        const tool = String(args?.tool ?? '').trim()
        const action = String(args?.action ?? '').trim()
        const reason = String(args?.reason ?? '').trim()
        if (reason === '') return { ok: false, message: 'reason 必填：没有理由的调用不允许执行' }
        const TOOLS = {
          douyin: {
            exe: join(process.env.LOCALAPPDATA ?? '', 'douyin-open-cli', 'bin', 'douyin-open-cli.exe'),
            actions: {
              'video.list': ['video', 'list'],
              'video.text': ['video', 'text'],
              'user.favorites': ['user', 'favorites'],
              'auth.status': ['auth', 'status'],
            },
          },
        }
        const spec = TOOLS[tool]
        if (spec === undefined) return { ok: false, message: `工具不在白名单：${tool}` }
        const argv = spec.actions[action]
        if (argv === undefined) return { ok: false, message: `动作不在白名单（只允许只读）：${action}` }
        if (!existsSync(spec.exe)) return { ok: false, message: `工具未安装：${spec.exe}` }
        let parsedArgs = {}
        try { parsedArgs = args?.args ? JSON.parse(String(args.args)) : {} } catch { return { ok: false, message: 'args 不是合法 JSON' } }
        const extra = []
        if (parsedArgs.count !== undefined) extra.push('--count', String(Number(parsedArgs.count) || 5))
        if (parsedArgs.cursor !== undefined) extra.push('--cursor', String(parsedArgs.cursor))
        audit.write({ kind: 'cli-call', message: `${tool}.${action} reason=${reason}`, hint: '' })
        try {
          const out = await new Promise((resolve, reject) => {
            execFile(spec.exe, [...argv, ...extra], { timeout: 30000, windowsHide: true }, (error, stdout, stderr) => {
              // 业务失败时 CLI 也会输出 JSON 到 stdout（exit=1），不能只看退出码
              if (String(stdout).trim() === '') reject(new Error(String(stderr || error?.message || 'no output').slice(0, 300)))
              else resolve(String(stdout))
            })
          })
          let parsed
          try { parsed = JSON.parse(out) } catch { return { ok: false, message: '返回不是 JSON（协议可能变了）', data: out.slice(0, 500) } }
          // 业务层校验：ok 必须为 true；抖音侧 err_no 必须为 0
          if (parsed?.ok === false) {
            const code = parsed?.error?.code ?? parsed?.error ?? 'business_error'
            return { ok: false, message: `${code}：${String(parsed?.error?.message ?? '').slice(0, 200)}` }
          }
          if (parsed?.data?.err_no !== undefined && Number(parsed.data.err_no) !== 0) {
            return { ok: false, message: `err_no=${parsed.data.err_no} ${parsed.data.err_msg ?? ''}`.slice(0, 200) }
          }
          // 空结果：区分「合法但没有数据」与「拿不到字段」
          const inner = parsed?.data?.data
          const listCount = Array.isArray(inner?.AwemeList) ? inner.AwemeList.length : (Array.isArray(inner?.Items) ? inner.Items.length : undefined)
          if (listCount === 0) {
            return { ok: true, data: JSON.stringify({ ok: true, empty: true, note: '调用成功，但该账号当前没有可读数据（不是错误）', raw: parsed }).slice(0, 8000) }
          }
          return { ok: true, data: JSON.stringify(parsed).slice(0, 8000) }
        } catch (error) {
          return { ok: false, message: String(error?.message ?? error).slice(0, 300) }
        }
      },
    }))
  } catch (error) {
    log.warn('hive_cli 注册失败（不影响其他工具）：%s', String(error?.message ?? error))
  }

  ctx.tools.register(defineTool({
    name: 'hive_team_add',
    description: '给团队加一个岗位（主管用）。受 12 人上限约束；加完记得在群里说明谁加入了、负责什么。',
    parameters: {
      group: { type: 'string', required: true, description: '团队（群）名或 id' },
      name: { type: 'string', required: true, description: '新岗位名字，不能与现有重名' },
      duty: { type: 'string', required: true, description: '这个岗位负责什么（一句话）' },
      output: { type: 'string', description: '交付物是什么' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean', required: true },
          group: { type: 'string' },
          added: { type: 'string' },
          members: { type: 'number' },
          message: { type: 'string' },
        },
      },
      render: textRender,
    },
    async execute(args) {
      const group = groups.find(String(args?.group ?? ''))
      if (group === undefined) return { ok: false, message: `没有这个团队：${String(args?.group ?? '')}` }
      const members = Array.isArray(group.members) ? group.members : []
      if (members.length >= 12) return { ok: false, message: '团队已满 12 人：先撤一个，再加' }
      const name = String(args?.name ?? '').trim()
      if (name === '') return { ok: false, message: '岗位名不能为空' }
      if (bots.find(name) !== undefined) return { ok: false, message: `已存在同名岗位：${name}` }
      const bot = await bots.create({
        name,
        instructions: instructionsFor({ name, duty: String(args?.duty ?? '').trim(), output: String(args?.output ?? '').trim(), slot: 'build' }, group.name),
        tags: [group.name, 'build'],
        allowedTools: usableTools(),
      })
      groups.update(group.id, { members: [...members, bot.name] })
      audit.write({ kind: 'team-add', message: `加岗位 ${bot.name} → ${group.name}（${members.length + 1} 人）`, hint: '' })
      return { ok: true, group: group.name, added: bot.name, members: members.length + 1 }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_team_remove',
    description: '从团队撤下一个岗位（主管用）。默认只停用不删除；主管、质检、合规不可撤。',
    parameters: {
      group: { type: 'string', required: true, description: '团队（群）名或 id' },
      name: { type: 'string', required: true, description: '要撤下的岗位名' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean', required: true },
          group: { type: 'string' },
          removed: { type: 'string' },
          mode: { type: 'string' },
          members: { type: 'number' },
          message: { type: 'string' },
        },
      },
      render: textRender,
    },
    async execute(args) {
      const group = groups.find(String(args?.group ?? ''))
      if (group === undefined) return { ok: false, message: `没有这个团队：${String(args?.group ?? '')}` }
      const members = Array.isArray(group.members) ? group.members : []
      const name = String(args?.name ?? '').trim()
      if (!members.includes(name)) return { ok: false, message: `${name} 不在这个团队里` }
      if (members[0] === name) return { ok: false, message: '主管不能撤：团队得有一个人负责' }
      const bot = bots.find(name)
      const tags = Array.isArray(bot?.tags) ? bot.tags : []
      if (tags.includes('review') || tags.includes('guard')) {
        return { ok: false, message: `${name} 是监督岗（质检/合规），不能撤` }
      }
      if (bot !== undefined) bots.setOnline(bot.id, false)
      groups.update(group.id, { members: members.filter(item => item !== name) })
      audit.write({ kind: 'team-remove', message: `撤下 ${name} → ${group.name}（停用，未删除）`, hint: '' })
      return { ok: true, group: group.name, removed: name, mode: 'offline', members: members.length - 1 }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_org_create',
    description: '按组织骨架一句话建组织：读 packs/_skeleton 下的模板，建群 + 建岗位（组长/生产/质检/合规）。失败自动回滚，不留半成品。',
    parameters: {
      pack: { type: 'string', description: '骨架模板名，如「文案组」「客服组」「学习组」。' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false, properties: {
          ok: { type: 'boolean', required: true },
          groupId: { type: 'string', required: true },
          botCount: { type: 'number', required: true },
          errors: { type: 'array', items: { type: 'string' }, required: true },
        },
      },
      render: textRender,
    },
    async execute(args) {
      const pack = String(args?.pack ?? '').trim()
      if (pack === '' || pack.includes('..') || pack.includes('/')) throw new Error('模板名不合法')
      const file = join(pluginRoot, 'packs', '_skeleton', pack + '.yaml')
      if (!existsSync(file)) throw new Error('没有这个骨架模板：' + pack)
      const skeleton = parseYaml(readFileSync(file, 'utf8'))
      const result = await createOrganization({ skeleton, bots, groups, log, defaultModel: defaults.model })
      return {
        ok: result.ok,
        groupId: result.group?.id ?? '',
        botCount: result.bots?.length ?? 0,
        errors: result.errors ?? [],
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_memory_add',
    description: `记一条长期记忆（跨会话留存）：用户偏好、决定、纠正、不该再问的事实。默认记到当前 Bot 自己；scope=team 写团队共享（只有主脑/工蜂/人能写）。像密钥的内容会被拒绝。`,
    parameters: {
      text: { type: 'string', description: '要记住的一条事，不超过 300 字。' },
      scope: { type: 'string', description: 'own（默认，Bot 自己）或 team（团队共享）。' },
      group: { type: 'string', description: '群名（scope=group 时必填）。' },
      source: { type: 'string', description: '来源，如「群 文案组 · 2026-12-03」。' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false, properties: {
          ok: { type: 'boolean', required: true },
          id: { type: 'string', required: true },
          scope: { type: 'string', required: true },
          evicted: { type: 'number', required: true },
        },
      },
      render: textRender,
    },
    async execute(args, exec) {
      const { caller, scope, botId, group } = memoryScopeFor(exec, args?.scope, args?.group)
if (scope === 'group' && caller !== undefined && !(group.members ?? []).includes(caller.id)) throw new Error('只有群成员能读写本群记忆')
      if (scope === 'team' && !canWriteTeamMemory(caller)) throw new Error('团队记忆只有主脑、工蜂或主人能写')
      if (scope === 'own' && botId === undefined) throw new Error('自己作用域需要在 Bot 会话里调用')
      const result = memory.add({
        scope, botId, text: args?.text,
        source: args?.source ?? '', by: caller?.name ?? '主人',
      })
      return { ok: true, id: result.entry.id, scope, evicted: result.evicted }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_memory_tidy',
    description: `整理长期记忆：合并重复、超限下沉。只合并不删除，退役条目进 retired.jsonl；标了 [pin] 的条目永不淘汰。默认整理当前 Bot；scope=team 整理团队共享（只有主脑/工蜂/人能整理）。`,
    parameters: {
      scope: { type: 'string', description: 'own（默认，Bot 自己）或 team（团队共享）。' },
      group: { type: 'string', description: '群名（scope=group 时必填）。' },
      maxEntries: { type: 'number', description: '单个作用域最多保留几条，默认 60。' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false, properties: {
          ok: { type: 'boolean', required: true },
          kept: { type: 'number', required: true },
          retired: { type: 'number', required: true },
          merged: { type: 'number', required: true },
        },
      },
      render: textRender,
    },
    async execute(args, exec) {
      const { caller, scope, botId, group } = memoryScopeFor(exec, args?.scope, args?.group)
if (scope === 'group' && caller !== undefined && !(group.members ?? []).includes(caller.id)) throw new Error('只有群成员能读写本群记忆')
      if (scope === 'team' && !canWriteTeamMemory(caller)) throw new Error('团队记忆只有主脑、工蜂或主人能整理')
      if (scope === 'own' && botId === undefined) throw new Error('自己作用域需要在 Bot 会话里调用')
      const result = memory.tidy(scope, botId, { maxEntries: args?.maxEntries })
      return { ok: true, kept: result.kept, retired: result.retired, merged: result.merged }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_memory_search',
    description: `查长期记忆：按关键词检索，或列出全部。默认查当前 Bot 自己；scope=team 查团队共享。`,
    parameters: {
      query: { type: 'string', description: '关键词；留空则列出最近的条目。' },
      scope: { type: 'string', description: 'own（默认）或 team。' },
      group: { type: 'string', description: '群名（scope=group 时必填）。' },
      limit: { type: 'number', description: '最多几条，默认 20，上限 50。' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false, properties: {
          ok: { type: 'boolean', required: true },
          scope: { type: 'string', required: true },
          entries: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                text: { type: 'string', required: true },
                added: { type: 'string', required: true },
                by: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: textRender,
    },
    async execute(args, exec) {
      const { caller, scope, botId, group } = memoryScopeFor(exec, args?.scope, args?.group)
if (scope === 'group' && caller !== undefined && !(group.members ?? []).includes(caller.id)) throw new Error('只有群成员能读写本群记忆')
      if (scope === 'own' && botId === undefined) throw new Error('自己作用域需要在 Bot 会话里调用；查团队请传 scope=team')
      const entries = memory.search({ scope, botId, query: args?.query ?? '', limit: args?.limit ?? 20 })
      return { ok: true, scope, entries: entries.map(item => ({ id: item.id, text: item.text, added: item.added, by: item.by })) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hive_memory_remove',
    description: `删一条长期记忆（按 id）。默认删当前 Bot 自己的；scope=team 删团队共享。团队记忆只有主脑/工蜂/人能删。`,
    parameters: {
      id: { type: 'string', description: '记忆 id，形如 m-a1b2c3。' },
      scope: { type: 'string', description: 'own（默认）或 team。' },
      group: { type: 'string', description: '群名（scope=group 时必填）。' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false, properties: {
          ok: { type: 'boolean', required: true },
          id: { type: 'string', required: true },
          scope: { type: 'string', required: true },
        },
      },
      render: textRender,
    },
    async execute(args, exec) {
      const { caller, scope, botId, group } = memoryScopeFor(exec, args?.scope, args?.group)
if (scope === 'group' && caller !== undefined && !(group.members ?? []).includes(caller.id)) throw new Error('只有群成员能读写本群记忆')
      if (scope === 'team' && !canWriteTeamMemory(caller)) throw new Error('团队记忆只有主脑、工蜂或主人能删')
      if (scope === 'own' && botId === undefined) throw new Error('自己作用域需要在 Bot 会话里调用')
      memory.remove({ scope, botId, id: String(args?.id ?? ''), by: caller?.name ?? '主人' })
      return { ok: true, id: String(args?.id ?? ''), scope }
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
      allowedData: { type: 'array', items: { type: 'string' }, description: '数据范围白名单（目录前缀）；不配即不限制，配了则文件类工具路径必须在范围内。' },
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
              // Bot 对象会随版本增加字段（avatar/tags/sessionId 等），不锁死
              additionalProperties: true,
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
              // 群对象会随版本增加字段（avatar/kind/dmBotId 等），这里不锁死
              additionalProperties: true,
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                members: { type: 'array', required: true, items: { type: 'string' } },
                createdAt: { type: 'number' },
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
      kind: {
        type: 'string',
        description: 'visible=只记账不唤醒；call=显式委派（必须给 to）；result=回调用者（必须给 to 与 callId）；省略=旧行为按 @ 投递。',
      },
      to: {
        type: 'array',
        items: { type: 'string' },
        description: 'call/result 的收件人（群内成员名）。正文 @ 不参与 call/result 路由。',
      },
      callId: { type: 'string', description: 'call 的标识；result 必须带同一个 callId 才能结算。' },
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
      allowedData: { type: 'array', items: { type: 'string' }, description: '数据范围白名单（目录前缀）；不配即不限制。' },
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
        ...args?.allowedData === undefined ? {} : { allowedData: args.allowedData },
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

  /**
   * 导入一份已解析的编制包。工具与市场安装共用，避免两份逻辑。
   */
  const importPack = async (raw, dryRun = false) => {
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
  }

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
      return await importPack(raw, dryRun)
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
