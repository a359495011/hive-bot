/**
 * 工具白名单决策（纯函数，可单测）。
 *
 * 三条口径：
 *   1. 非 Hive 的 agent（主会话、其他插件）→ 放行，不碰别人的权限；
 *   2. Hive Bot 未配置 allowedTools 或为空 → 拒绝（默认拒绝）；
 *   3. 拒绝必须同时产出「给人看的原因」和「给日志用的 code」。
 *
 * @module @local/hive-bot/host/tool-gate
 */

import { ErrorCode } from './errors.js'

/**
 * @param {object|undefined} bot - Bot 元数据；undefined 表示非 Hive agent。
 * @param {string} toolName
 * @param {(bot:object, toolName:string)=>boolean} canUse
 * @returns {{scope:'hive'|'non-hive', allow:boolean, code?:string, reason?:string, hint?:string}}
 */
export function evaluateToolCall(bot, toolName, canUse) {
  if (bot === undefined) return { scope: 'non-hive', allow: true }
  if (typeof toolName !== 'string' || toolName === '') {
    return {
      scope: 'hive',
      allow: false,
      code: ErrorCode.TOOL_DENIED,
      reason: `工具调用被拒：bot=${bot.name}(${bot.id}) 没有给出工具名`,
      hint: '这是调度层异常，请把日志回传交付人',
    }
  }
  if (canUse(bot, toolName)) return { scope: 'hive', allow: true }
  return {
    scope: 'hive',
    allow: false,
    code: ErrorCode.TOOL_DENIED,
    reason: `工具调用被拒：bot=${bot.name}(${bot.id}) tool=${toolName}，不在 allowedTools 内`,
    hint: `如果这个 Bot 确实需要 ${toolName}，把该工具加进它的 allowedTools；否则不要放开`,
  }
}

/**
 * 数据范围：allowedData 为空 = 不限制；否则文件路径必须落在某个前缀下。
 * 只对带 path/file_path 的工具生效，其它工具不猜。
 */
export function withinDataScope(bot, filePath) {
  const list = Array.isArray(bot?.allowedData) ? bot.allowedData.filter(Boolean).map(String) : []
  if (list.length === 0) return true
  const target = String(filePath ?? '').replace(/\\/g, '/')
  if (target === '') return true
  return list.some(prefix => target.startsWith(String(prefix).replace(/\\/g, '/')))
}

/**
 * 生成挂到 root 的 pre-execute 钩子。index.js 只负责接线。
 * @param {{findByAgent:(id:string)=>object|undefined, canUse:(bot:object,tool:string)=>boolean}} bots
 * @param {import('./audit.js').AuditLog} audit
 */
export function createToolGate(bots, audit) {
  return async function toolGate(exec, next) {
    const bot = bots.findByAgent(exec?.agent?.id)
    if (bot === undefined) return next()

    const toolName = String(exec?.name ?? '')
    const decision = evaluateToolCall(bot, toolName, (b, t) => bots.canUse(b, t))
    if (decision.allow === true) {
      // 数据范围：带路径的文件类工具才检查，其它工具不猜参数形状。
      const filePath = exec?.args?.path ?? exec?.args?.file_path ?? exec?.args?.filePath
      if (filePath !== undefined && withinDataScope(bot, filePath) === false) {
        audit.write({
          kind: 'data-deny',
          code: 'E_DATA_DENIED',
          botId: bot.id,
          botName: bot.name,
          tool: toolName,
          message: `数据范围外：${String(filePath)}`,
          hint: `allowedData=${JSON.stringify(bot.allowedData ?? [])}`,
        })
        return { kind: 'deny', reason: `数据范围外：${String(filePath)}（E_DATA_DENIED）` }
      }
      return next()
    }

    audit.write({
      kind: 'tool-deny',
      code: decision.code,
      botId: bot.id,
      botName: bot.name,
      tool: toolName,
      message: decision.reason,
      hint: decision.hint,
    })
    // 控制台保留一行：开发期看宿主窗口就能发现有人在撞权限。
    console.error(`[DENY] bot=${bot.name}(${bot.id}) tool=${toolName} code=${decision.code}`)
    return { kind: 'deny', reason: `${decision.reason}（${decision.code}）` }
  }
}
