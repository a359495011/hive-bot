/**
 * Hive 的群聊编排：一条消息怎么在一个群里被路由、去重、限跳、投递。
 *
 * 这是本项目的核心差异点——DSH 本身没有「群」「成员」「@」这些概念，
 * 全部由这里定义；只借用官方的 followup 投递与 Agent 事件。
 *
 * @module @local/hive-bot/host/groups
 */

import { randomUUID } from 'node:crypto'

/** 默认限流：单条消息最多被转几次，防止 Bot 互相 @ 形成风暴。 */
const DEFAULT_MAX_HOPS = 3

/** 角色卡默认色板：名字哈希取色，保证同名同色、不同名尽量不同色。 */
const AVATAR_COLORS = ['#f59e0b', '#fb7185', '#a78bfa', '#60a5fa', '#34d399', '#2dd4bf', '#f472b6', '#facc15']

/** 由名字稳定映射到一个色值。 */
export function colorForName(name) {
  const text = String(name ?? '')
  let hash = 0
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) >>> 0
  return AVATAR_COLORS[hash % AVATAR_COLORS.length]
}

/**
 * 群里被点到名的 Bot 可以合法地不接话：回 `[PASS]` 或空消息即可。
 * 对齐 DS Bot 的 isPass 语义（行为层面，不复制实现）。
 */
export function isPass(text) {
  const body = String(text ?? '').trim()
  if (body === '') return true
  if (/^[[【(（]\s*pass\s*[\]】)）]$/i.test(body)) return true
  return /^pass\s*[.。!！]?$/i.test(body)
}

/** 从 "@小周 帮我看看" 里解析出被提到的名字。 */
export function parseMentions(text, memberNames) {  const mentioned = []
  for (const name of memberNames) {
    if (text.includes(`@${name}`)) mentioned.push(name)
  }
  return mentioned
}

/** 抽出文本里所有 @标记（不管它是不是成员），用来区分「没 @」和「@ 错了」。 */
export function mentionTokens(text) {
  const tokens = []
  for (const match of String(text ?? '').matchAll(/@([^\s@,，。.；;:：!！?？]+)/g)) {
    if (!tokens.includes(match[1])) tokens.push(match[1])
  }
  return tokens
}

/**
 * 路由决策：纯函数，可单测。
 * 规则（v0.1）：被 @ 的人收；没人被 @ 时交给第一个成员（主干 Bot）；自己发的不回给自己。
 */
export function routeDecision({ text, members, fromBotName }) {
  const accepted = members.filter(name => name !== fromBotName)
  const mentioned = parseMentions(text, accepted)
  if (mentioned.length > 0) return { targets: mentioned, reason: 'mention' }
  if (accepted.length === 0) return { targets: [], reason: 'ignored' }
  return { targets: [accepted[0]], reason: 'fallback-main' }
}

/**
 * 群聊服务：群、消息、投递任务三张表，全部落在同一个 JSON 状态里。
 */
export class GroupService {
  /**
   * @param {import('./bots.js').BotManager} bots - Bot 管理器。
   * @param {import('./store.js').BotStore} store - 状态存储。
   * @param {object} options
   * @param {number} [options.maxHops] - 单条消息最大跳数。
   * @param {import('./turn-queue.js').TurnQueue} [options.queue] - 投递队列；不给则退化为直接投递。
   * @param {ReturnType<import('@deepseek-ai/cordis').Context['logger']>} log
   */
  constructor(bots, store, options, log) {
    this.bots = bots
    this.store = store
    this.log = log
    this.maxHops = options?.maxHops ?? DEFAULT_MAX_HOPS
    this.queue = options?.queue
    // 等待图（延迟取）：call 建边/环检测、result 结算都走它。
    this.waits = options?.waits
    // 账本：可选。HIVE_LEDGER=0 时不传，行为与今天一致。
    this.ledger = options?.ledger
  }

  /** 状态里补上群相关三张表（旧状态文件自动迁移）。 */
  state() {
    const state = this.store.state ?? this.store.load()
    state.groups ??= []
    state.messages ??= []
    state.deliveries ??= []
    return state
  }

  /** 建群。成员按名字解析成 botId。 */
  /** 打开与某个 Bot 的私聊：幂等，已存在直接返回。 */
  openDm(bot) {
    if (bot === undefined) throw new Error('私聊需要一个 Bot')
    const existing = this.state().groups.find(group => group.kind === 'dm' && group.dmBotId === bot.id)
    if (existing !== undefined) return existing
    return this.create({
      name: '· ' + bot.name, members: [bot.id], protocol: 'legacy', kind: 'dm', dmBotId: bot.id,
    })
  }

  /** 删除一个群（建组织回滚用；消息留在 state 里不清理，便于排查）。 */
  remove(groupId) {
    const state = this.state()
    const before = state.groups.length
    state.groups = state.groups.filter(group => group.id !== groupId)
    if (state.groups.length === before) return false
    this.store.save(state)
    return true
  }

  create({ name, members, avatar, tagline, protocol, kind, dmBotId }) {
    const state = this.state()
    const groupName = String(name ?? '').trim()
    if (groupName === '') throw new Error('群名不能为空')
    if (state.groups.some(group => group.name === groupName)) throw new Error(`已存在同名群：${groupName}`)

    const resolved = []
    for (const member of members ?? []) {
      const bot = this.bots.find(member)
      if (bot === undefined) throw new Error(`团队里没有这个 Bot：${member}`)
      if (!resolved.includes(bot.id)) resolved.push(bot.id)
    }
    if (resolved.length === 0) throw new Error('群至少要有一个 Bot 成员')

    const group = {
      id: `group-${randomUUID().slice(0, 8)}`,
      name: groupName,
      members: resolved,
      createdAt: Date.now(),
      // 展示层字段：界面上可改，不影响路由。
      avatar: typeof avatar === 'string' ? avatar.slice(0, 4) : '',
      color: colorForName(groupName),
      tagline: typeof tagline === 'string' ? tagline.slice(0, 20) : '',
      // 协议：v2 下 Bot 发言默认零唤醒（要委派必须显式 call）；legacy 保持旧行为。
      protocol: protocol === 'legacy' ? 'legacy' : 'v2',
      ...(kind === 'dm' ? { kind: 'dm', dmBotId } : {}),
    }
    state.groups.push(group)
    this.store.save(state)
    return group
  }

  /** 列群（带成员名字，方便人看）。 */
  list() {
    return this.state().groups.map(group => ({
      id: group.id,
      name: group.name,
      members: group.members.map(id => this.bots.find(id)?.name ?? id),
      createdAt: group.createdAt,
      // 展示层字段：老数据没有就按名字补默认值，保证界面永远有头像和颜色。
      avatar: group.avatar ?? '',
      color: group.color ?? colorForName(group.name),
      tagline: group.tagline ?? '',
      protocol: group.protocol ?? 'legacy',
      ...(group.kind === 'dm' ? { kind: 'dm', dmBotId: group.dmBotId } : {}),
    }))
  }

  /**
   * 改群在界面上的样子：名字 / 头像 / 颜色 / 状态标签。
   * 只动展示层，不动成员与路由；名字仍要求唯一。
   */
  update(key, patch = {}) {
    const state = this.state()
    const group = state.groups.find(item => item.id === key || item.name === key)
    if (group === undefined) throw new Error(`没有这个群：${key}`)

    const nextName = patch.name === undefined ? group.name : String(patch.name).trim()
    if (nextName === '') throw new Error('名字不能为空')
    if (nextName.length > 20) throw new Error('名字最多 20 个字')
    if (nextName !== group.name && state.groups.some(item => item.name === nextName)) {
      throw new Error(`已存在同名群：${nextName}`)
    }
    group.name = nextName
    if (patch.avatar !== undefined) group.avatar = String(patch.avatar).slice(0, 4)
    if (patch.color !== undefined && /^#[0-9a-fA-F]{6}$/.test(String(patch.color))) group.color = String(patch.color)
    if (patch.tagline !== undefined) group.tagline = String(patch.tagline).slice(0, 20)
    // 成员变更（加岗/撤岗用）：去重、拒空
    if (patch.members !== undefined) {
      if (!Array.isArray(patch.members)) throw new Error('members 必须是数组')
      const names = [...new Set(patch.members.map(item => String(item).trim()).filter(Boolean))]
      if (names.length === 0) throw new Error('群成员不能为空：至少留一个人负责')
      group.members = names
    }
    this.store.save(state)
    return this.list().find(item => item.id === group.id)
  }

  /** 按 id 或名字找群。 */
  find(key) {
    const state = this.state()
    return state.groups.find(group => group.id === key || group.name === key)
  }

  /**
   * 往群里发一条消息：解析 @ → 路由 → 生成投递任务（幂等）→ 真正投递。
   * @param {{group:string, text:string, fromBot?:string}} input
   */
  async post(input) {
    const state = this.state()
    this.trimState()   // 有账本时先裁热视图，再写新消息
    const group = this.find(input.group)
    if (group === undefined) throw new Error(`没有这个群：${input.group}`)
    const text = String(input.text ?? '').trim()
    if (text === '') throw new Error('消息内容不能为空')

    const fromBot = input.fromBot === undefined ? undefined : this.bots.find(input.fromBot)
    if (input.fromBot !== undefined && fromBot === undefined) throw new Error(`团队里没有这个 Bot：${input.fromBot}`)

    // 协议：v2 群里 Bot 默认只发言不唤醒；legacy 群保持旧行为。
    const kind = input.kind ?? (group.protocol === 'v2' && fromBot !== undefined ? 'visible' : undefined)

    // visible：只进账本、零唤醒。正文里的 @ 不产生任何投递。
    if (kind === 'visible') {
      const visible = {
        id: `msg-${randomUUID().slice(0, 10)}`,
        groupId: group.id,
        from: fromBot === undefined ? { kind: 'human' } : { kind: 'bot', botId: fromBot.id, name: fromBot.name },
        text, mentions: [], route: 'visible', kind: 'visible', hops: 0,
        traceId: `trace-${randomUUID().slice(0, 8)}`, createdAt: Date.now(),
      }
      state.messages.push(visible)
      this.store.save(state)
      this.writeLedger(group.id, { type: 'message', ...visible })
      return { message: visible, deliveries: [], note: 'visible：只记账，不唤醒' }
    }

    const memberNames = group.members.map(id => this.bots.find(id)?.name).filter(Boolean)
    // call / result：收件人只认显式 to，不解析正文 @。
    const explicitTargets = () => (Array.isArray(input.to) ? input.to : [])
      .map(String).filter(name => memberNames.includes(name))
    let decision
    if (kind === 'call' || kind === 'result') {
      const targets = explicitTargets()
      if (targets.length === 0) throw new Error(`${kind} 必须指定 to（群内成员：${memberNames.join('、')}）`)
      decision = { targets, reason: kind }
    } else {
      decision = routeDecision({ text, members: memberNames, fromBotName: fromBot?.name })
    }

    // 「@ 错了名字」不能静默兜底成别人：宁可只记录、不投递，也不把消息送错人。
    const tokens = mentionTokens(text)
    const knownTokens = tokens.filter(token => memberNames.includes(token))
    // call/result 的收件人只认 to；正文 @ 不参与路由，也就没有「@ 错人」可言。
    const misrouted = (kind === 'call' || kind === 'result')
      ? undefined
      : (decision.reason !== 'mention' && tokens.length > 0
        ? (knownTokens.length === 0 ? 'unmatched-mention' : 'self-mention')
        : undefined)

    const message = {
      id: `msg-${randomUUID().slice(0, 10)}`,
      groupId: group.id,
      from: fromBot === undefined ? { kind: 'human' } : { kind: 'bot', botId: fromBot.id, name: fromBot.name },
      text,
      mentions: decision.targets,
      route: decision.reason,
      hops: fromBot === undefined ? 0 : 1,
      traceId: `trace-${randomUUID().slice(0, 8)}`,
      ...input.priority === undefined ? {} : { priority: input.priority },
      ...kind === undefined ? {} : { kind: String(kind) },
      ...input.callId === undefined ? {} : { callId: String(input.callId) },
      createdAt: Date.now(),
    }

    // 群里的 Bot 回 [PASS]：合法不接话，记一笔但不派人
    if (fromBot !== undefined && isPass(text)) {
      message.route = 'pass'
      state.messages.push(message)
      this.store.save(state)
      this.log.info('%s 在群里选择不接话（PASS）', fromBot.name)
      return { message, deliveries: [], note: 'PASS：这条没派人' }
    }

    // 限跳：Bot 转 Bot 超过上限就只记录、不投递
    if (message.hops > this.maxHops) {
      message.route = 'dropped-by-hop-limit'
      state.messages.push(message)
      this.store.save(state)
      this.log.warn('消息因超过最大跳数被丢弃：%s', message.id)
      return { message, deliveries: [], note: `超过最大跳数 ${this.maxHops}，只记录不投递` }
    }

    state.messages.push(message)

    // 路由失败就到此为止：记录在案，但不投给任何人。
    if (misrouted !== undefined) {
      message.route = misrouted
      this.store.save(state)
      const detail = misrouted === 'unmatched-mention'
        ? `@${tokens.join('、')} 不在群里（现有成员：${memberNames.join('、')}）`
        : '只 @ 了自己，没有别的收件人'
      this.log.warn('消息未投递（%s）：%s', misrouted, message.id)
      return { message, deliveries: [], note: detail }
    }

    // call：建等待边（成环直接抛，不投递）；result：结算对应 call。
    if (message.kind === 'call' && fromBot !== undefined && this.waits !== undefined) {
      const graph = this.waits()
      for (const targetName of decision.targets) {
        const target = this.bots.find(targetName)
        if (target === undefined) continue
        graph?.acquire(fromBot.id, target.id, 'call', {
          roomId: group.id,
          callId: message.callId,
          returnAddress: `bot:${fromBot.id}`,
          traceId: message.traceId,
        })
      }
    }
    if (message.kind === 'result' && message.callId !== undefined && this.waits !== undefined) {
      this.waits()?.releaseByCall(message.callId, message.id)
    }

    const deliveries = []
    for (const targetName of decision.targets) {
      const bot = this.bots.find(targetName)
      if (bot === undefined) continue

      const contract = '（群里回复简短、不带自己名字；这事不该你接就回 [PASS]）'
      const body = `[群 ${group.name}${message.from.kind === 'bot' ? ` / ${message.from.name}` : ''}] ${text}${contract}`

      // 有队列：入队（幂等键 messageId+botId 由队列把关），真正出队在回合边界。
      // 没队列：退化为直接投递（仅供早期调试）。
      let queued
      if (this.queue !== undefined) {
        queued = this.queue.enqueue(bot, {
          text: body,
          messageId: message.id,
          traceId: message.traceId,
          groupId: group.id,
          hops: message.hops,
          ...message.priority === undefined ? {} : { priority: message.priority },
          // 回信地址：人发的回群里，Bot 委派的回调用者（v1 只记录，投递层暂不区分）。
          returnAddress: fromBot === undefined ? `room:${group.id}` : `bot:${fromBot.id}`,
        })
      } else {
        const relayed = await this.bots.deliver(bot, { text: body, traceId: message.traceId })
        queued = { accepted: relayed.delivered, reason: relayed.error }
      }

      const key = `${message.id}:${bot.id}`
      if (state.deliveries.some(task => task.key === key && task.state !== 'failed')) {
        this.log.info('重复投递已拦下：%s', key)
        continue
      }

      const task = {
        id: `dlv-${randomUUID().slice(0, 8)}`,
        key,
        messageId: message.id,
        workId: queued?.task?.workId,
        groupId: group.id,
        targetBotId: bot.id,
        state: queued.accepted ? 'queued' : 'dropped',
        attempts: 0,
        createdAt: Date.now(),
        ...queued.accepted ? {} : { reason: queued.reason ?? 'not-accepted' },
      }
      state.deliveries.push(task)
      deliveries.push(task)
    }

    this.store.save(state)
    // 双写：消息与每条投递各记一条事件；账本失败不影响群聊。
    this.writeLedger(group.id, { type: 'message', ...message })
    for (const task of deliveries) {
      const record = this.writeLedger(group.id, {
        type: 'delivery', messageId: message.id,
        workId: task.workId,
        bot: this.bots.find(task.targetBotId)?.name ?? task.targetBotId,
        state: task.state,
      })
      // 游标：投递到账本的 seq 就是该 work 的「已投递位」。
      if (record !== undefined && task !== undefined) task.lastDeliveredSeq = record.seq
    }
    return { message, deliveries }
  }

  /** 从账本折叠出群历史：message/delivery/reply 三类事件合成消息视图。 */
  historyFromLedger(groupKey, limit) {
    const group = this.find(groupKey)
    if (group === undefined) throw new Error(`没有这个群：${groupKey}`)
    const events = this.ledger.readTail(group.id, Math.max(limit * 4, 200))
    const byId = new Map()
    const order = []
    for (const event of events) {
      if (event.type === 'message') {
        const message = {
          id: event.id, groupId: group.id, from: event.from, text: event.text,
          route: event.route, mentions: event.mentions ?? [], traceId: event.traceId,
          createdAt: event.at, deliveries: [],
          ...event.kind === undefined ? {} : { kind: event.kind },
          ...event.callId === undefined ? {} : { callId: event.callId },
        }
        byId.set(event.id, message)
        order.push(message)
      } else if (event.type === 'delivery') {
        const message = byId.get(event.messageId)
        if (message !== undefined) message.deliveries.push({ bot: event.bot, state: event.state })
      } else if (event.type === 'reply') {
        order.push({
          id: `reply-${event.seq}`, groupId: group.id,
          from: { kind: 'bot', name: event.bot }, text: event.text,
          route: 'reply', mentions: [], traceId: '', createdAt: event.at, deliveries: [],
          replyTo: event.messageId,
          ...event.callId === undefined ? {} : { callId: event.callId },
        })
      }
    }
    return { group: { id: group.id, name: group.name }, messages: order.slice(-Math.max(1, limit)) }
  }

  /** 群历史：最近 limit 条消息 + 投递状态。 */
  history(groupKey, limit = 20) {
    // 账本优先；任何异常都退回 state，读路径不能因账本挂掉。
    if (this.ledger !== undefined) {
      try { return this.historyFromLedger(groupKey, limit) } catch { /* 回退 state */ }
    }
    const state = this.state()
    const group = this.find(groupKey)
    if (group === undefined) throw new Error(`没有这个群：${groupKey}`)
    const messages = state.messages
      .filter(message => message.groupId === group.id)
      .slice(-limit)
      .map(message => ({
        ...message,
        deliveries: state.deliveries
          .filter(task => task.messageId === message.id)
          .map(task => {
            // 队列里的状态是实时的（queued → inflight → delivered → settled/failed）
            const snapshot = this.queue?.state()
            const live = snapshot?.queue.find(entry => entry.key === task.key)
              ?? snapshot?.history?.find(entry => entry.key === task.key)
            return { bot: this.bots.find(task.targetBotId)?.name ?? task.targetBotId, state: live?.state ?? task.state }
          }),
      }))
    return { group: { id: group.id, name: group.name }, messages }
  }

  /**
   * 护栏 7：某条 work 尚未消费的投递。
   * 口径：账本里 type=delivery、workId 匹配、seq > lastConsumedSeq。
   * 没有账本就返回空——回退旧 orphan 逻辑，不阻塞重启。
   */
  unconsumedFor({ workId, groupId, lastConsumedSeq = 0 } = {}) {
    if (this.ledger === undefined || groupId === undefined || workId === undefined) return []
    const events = this.ledger.readAll(groupId)
    const textOf = new Map()
    for (const event of events) {
      if (event.type === 'message') textOf.set(event.id, event.text ?? '')
    }
    return events
      .filter(event => event.type === 'delivery' && event.workId === workId && event.seq > lastConsumedSeq)
      .map(event => ({ ...event, text: textOf.get(event.messageId) ?? '' }))
  }

  /** 双写账本：没配或失败都不影响群聊；返回写入事件（含 seq）供游标使用。 */
  writeLedger(groupId, event) {
    if (this.ledger === undefined) return undefined
    try { return this.ledger.append(groupId, event) } catch (error) {
      this.log?.warn?.('账本写入失败：%s', String(error?.message ?? error))
      return undefined
    }
  }

  /**
   * 热视图裁剪：每群只留最近 60 条。
   * 只在有账本时裁——没账本裁了就真丢数据。
   */
  trimState(limit = 60) {
    if (this.ledger === undefined) return 0
    const state = this.state()
    if (!Array.isArray(state.messages)) return 0
    const byGroup = new Map()
    for (const message of state.messages) {
      const list = byGroup.get(message.groupId) ?? []
      list.push(message)
      byGroup.set(message.groupId, list)
    }
    const kept = []
    for (const list of byGroup.values()) kept.push(...list.slice(-limit))
    const removed = state.messages.length - kept.length
    if (removed > 0) state.messages = kept.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
    return removed
  }

  /**
   * 把某个 Bot 对群里某条消息的回复回填进群历史。
   *
   * 只记录、不再路由——回复本身不能再触发别人，否则群内会互相接话形成风暴。
   * 由队列在回合结束时回调（onGroupReply），不依赖任何轮询。
   */
  recordReply({ task, reply }) {
    const text = String(reply ?? '').trim()
    if (text === '' || task === undefined) return
    const state = this.state()
    this.trimState()
    const group = state.groups.find(item => item.id === task.groupId)
    if (group === undefined) return
    const bot = this.bots.find(task.botId) ?? this.bots.find(task.targetBotId)
    state.messages.push({
      id: `msg-${randomUUID().slice(0, 10)}`,
      groupId: group.id,
      from: { kind: 'bot', botId: bot?.id ?? task.botId, name: bot?.name ?? String(task.botId ?? 'bot') },
      text,
      mentions: [],
      route: 'reply',
      to: task.returnAddress === undefined ? `room:${group.id}` : String(task.returnAddress),
      hops: (task.hops ?? 0) + 1,
      traceId: task.traceId,
      replyTo: task.messageId,
      createdAt: Date.now(),
    })
    this.store.save(state)
    this.writeLedger(group.id, {
      type: 'reply', messageId: task.messageId,
      bot: state.messages[state.messages.length - 1].from.name,
      text, callId: task.callId,
    })
  }
}
