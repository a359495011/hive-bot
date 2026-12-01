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
import { defineTool } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import { BotStore } from './src/host/store.js'
import { BotManager } from './src/host/bots.js'

/** 包版本，出现在自检与日志里。 */
const VERSION = '0.1.0'

export const name = 'hive-bot'

/** Bot 管理要用 Agent 注册表与工具注册表。 */
export const inject = ['tools', 'agents']

export const Config = z.object({
  enabled: z.boolean().default(true).description('是否启用 Hive'),
  brandName: z.string().default('Hive').description('产品显示名'),
  defaultProvider: z.string().description('新 Bot 的默认 provider；留空则跟随 DSH 默认模型'),
  defaultModel: z.string().description('新 Bot 的默认 model；留空则跟随 DSH 默认模型'),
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

  const bots = new BotManager(ctx, store, defaults, log)
  log.info('%s 已挂载 v%s：%d 个 Bot，默认路由 %s', brand, VERSION, bots.state.bots.length, JSON.stringify(defaults.model))

  // 插件卸载/宿主关闭时拆会话、落状态。
  ctx.effect(() => () => bots.dispose())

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
      return { id: bot.id, name: bot.name, sessionId: bot.sessionId, model: JSON.stringify(bot.model) }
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
                status: { type: 'string', required: true },
                model: { type: 'string', required: true },
                createdAt: { type: 'number', required: true },
              },
            },
          },
        },
      },
      render: textRender,
    },
    async execute() {
      return {
        bots: bots.list().map(bot => ({ ...bot, model: JSON.stringify(bot.model) })),
      }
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
          elapsedMs: { type: 'number', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.reply === '' ? '（这一轮没有可见回复）' : value.reply }],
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
}
