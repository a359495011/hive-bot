// 日志脱敏：运行时日志里不出现绝对路径、用户名、密钥样式字符串。
// 只处理字符串参数，其余原样透传；不改变日志级别与调用形态。

const RULES = [
  // Windows 绝对路径（含盘符）
  [/[A-Za-z]:\\[^\s'"，,；;]*/g, '<path>'],
  // macOS / Linux 家目录
  [/\/Users\/[^\s'"，,；;]*/g, '<path>'],
  [/\/home\/[^\s'"，,；;]*/g, '<path>'],
  // 密钥样式
  [/\bsk-[A-Za-z0-9_-]{8,}/g, '<key>'],
  [/\bghp_[A-Za-z0-9]{8,}/g, '<key>'],
]

export function redact(text) {
  if (typeof text !== 'string') return text
  let out = text
  for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement)
  return out
}

/** 把 logger 包一层：所有字符串参数先脱敏。 */
export function redactLogger(logger) {
  const wrap = level => (...args) => {
    try {
      logger[level](...args.map(redact))
    } catch {
      // 日志本身失败不影响主流程
    }
  }
  return {
    info: wrap('info'),
    warn: wrap('warn'),
    error: wrap('error'),
    debug: wrap('debug'),
    trace: wrap('trace'),
  }
}
