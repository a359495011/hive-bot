/**
 * 统一错误形状。
 *
 * 出厂后客户不会看堆栈，只看三样：出了什么事、为什么、下一步做什么。
 * 所有对外暴露的拒绝/失败都收敛成 { code, message, hint }，审计日志与面板
 * 返回同一套字段，排障时不用在多种文案里猜。
 *
 * @module @local/hive-bot/host/errors
 */

/** 稳定错误码：给机器用，改名会破坏日志检索。 */
export const ErrorCode = {
  TOOL_DENIED: 'E_TOOL_DENIED',
  EMPTY_TEXT: 'E_EMPTY_TEXT',
  QUEUE_FULL: 'E_QUEUE_FULL',
  BOT_NOT_FOUND: 'E_BOT_NOT_FOUND',
  CONFIG_BROKEN: 'E_CONFIG_BROKEN',
  CONFIG_INVALID: 'E_CONFIG_INVALID',
  PANEL_FORBIDDEN: 'E_PANEL_FORBIDDEN',
  PANEL_BAD_REQUEST: 'E_PANEL_BAD_REQUEST',
  INTERNAL: 'E_INTERNAL',
}

/**
 * 带错误码与下一步提示的错误。
 * 不继承内建 Error 的 cause——序列化给工具/HTTP 时只要三字段，避免把内部路径带出去。
 */
export class HiveError extends Error {
  /**
   * @param {string} code - ErrorCode 之一。
   * @param {string} message - 人话，说清发生了什么。
   * @param {string} [hint] - 下一步做什么。
   */
  constructor(code, message, hint = '') {
    super(message)
    this.name = 'HiveError'
    this.code = code
    this.hint = hint
  }

  /** 面板 / 工具统一返回的 JSON 形状。 */
  toJSON() {
    return { ok: false, code: this.code, message: this.message, hint: this.hint }
  }
}

/** 把任意异常收敛成 HiveError，绝不把 undefined 或空字符串抛给客户。 */
export function toHiveError(error, fallbackCode = ErrorCode.INTERNAL) {
  if (error instanceof HiveError) return error
  const message = error instanceof Error ? error.message : String(error ?? '')
  return new HiveError(fallbackCode, message === '' ? '未知错误（没有错误信息）' : message, '把这条错误原文回传给交付人')
}
