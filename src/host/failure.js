/**
 * 失败分类：把「一个任务为什么没成」归到有限几类，决定后续动作。
 *
 * 三类后果：
 *   retryable  → 可以重试（网络、限流、超时）
 *   needsHuman → 得人看（工具被拒、输入不合法、配额用尽）
 *   terminal   → 不重试也不转人（用户取消、模型明确拒答）
 *
 * @module @local/hive-bot/host/failure
 */

export const FailureKind = Object.freeze({
  NETWORK: 'network',
  TIMEOUT: 'timeout',
  RATE_LIMIT: 'rate-limit',
  QUOTA: 'quota',
  TOOL_DENIED: 'tool-denied',
  INVALID_INPUT: 'invalid-input',
  MODEL_REFUSED: 'model-refused',
  CANCELLED: 'cancelled',
  UNKNOWN: 'unknown',
})

const RULES = [
  { kind: FailureKind.NETWORK, retryable: true, needsHuman: false, pattern: /ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|socket hang up|network error|连接被重置/i },
  { kind: FailureKind.TIMEOUT, retryable: true, needsHuman: false, pattern: /timeout|timed out|超时/i },
  { kind: FailureKind.RATE_LIMIT, retryable: true, needsHuman: false, pattern: /rate limit|too many requests|429|限流/i },
  { kind: FailureKind.QUOTA, retryable: false, needsHuman: true, pattern: /quota|insufficient|余额不足|额度|402/i },
  { kind: FailureKind.TOOL_DENIED, retryable: false, needsHuman: true, pattern: /E_TOOL_DENIED|not allowed|不在 allowedTools|工具调用被拒|E_DATA_DENIED|数据范围外/i },
  { kind: FailureKind.MODEL_REFUSED, retryable: false, needsHuman: false, pattern: /refus|declin|无法协助|不能协助|I can't help/i },
  { kind: FailureKind.CANCELLED, retryable: false, needsHuman: false, pattern: /cancel|取消|aborted/i },
  { kind: FailureKind.INVALID_INPUT, retryable: false, needsHuman: true, pattern: /invalid|校验失败|不合法|字段缺失/i },
]

/**
 * @param {{ code?: string, message?: string, status?: number }} input
 * @returns {{ kind: string, retryable: boolean, needsHuman: boolean }}
 */
export function classifyFailure(input = {}) {
  const text = `${input.code ?? ''} ${input.message ?? ''} ${input.status ?? ''}`
  for (const rule of RULES) {
    if (rule.pattern.test(text)) {
      return { kind: rule.kind, retryable: rule.retryable, needsHuman: rule.needsHuman }
    }
  }
  // 未知失败：不自动重试、也不自动转人——先留给人判断。
  return { kind: FailureKind.UNKNOWN, retryable: false, needsHuman: true }
}
