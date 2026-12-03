/**
 * 上下文预算（纯函数）：按 UTF-8 字节算，不按字符。
 *
 * 口径来自行为对标：可用 = 窗口 − 原生占用 − 当前轮 − 附件 − 工作预留；
 * 工作预留取 25%，且不低于 16KB；单条上限 12KB（裁剪在 A2 实现）。
 *
 * @module @local/hive-bot/host/budget
 */

export const WORK_RESERVE_RATIO = 0.25
export const MIN_WORK_RESERVE_BYTES = 16 * 1024
export const MAX_ENTRY_BYTES = 12 * 1024

/** 工作预留：窗口的 25%，但不低于 16KB。 */
export function workReserve(windowBytes) {
  const window = Number(windowBytes)
  if (!Number.isFinite(window) || window <= 0) return MIN_WORK_RESERVE_BYTES
  return Math.max(MIN_WORK_RESERVE_BYTES, Math.floor(window * WORK_RESERVE_RATIO))
}

/** 可用的历史预算；任何一项缺失按 0 计，结果不为负。 */
export function availableBytes({ windowBytes, nativeBytes = 0, currentTurnBytes = 0, attachmentBytes = 0, reserveBytes } = {}) {
  const window = Number(windowBytes)
  if (!Number.isFinite(window) || window <= 0) return 0
  const reserve = reserveBytes === undefined ? workReserve(window) : Number(reserveBytes)
  const used = Number(nativeBytes ?? 0) + Number(currentTurnBytes ?? 0) + Number(attachmentBytes ?? 0)
  return Math.max(0, Math.floor(window - used - reserve))
}

/** 文本的 UTF-8 字节数。 */
export function byteLength(text) {
  return Buffer.byteLength(String(text ?? ''), 'utf8')
}

/**
 * 确定性裁剪：按 UTF-8 字节累加，超了就停；按码点切，不切半个字。
 * tailBytes > 0 时保留末尾对应字节，中间用省略号连接。
 * 返回 { text, bytes, truncated }。
 */
export function trimToBytes(text, limit, { tailBytes = 0 } = {}) {
  const source = String(text ?? '')
  const total = byteLength(source)
  if (total <= limit) return { text: source, bytes: total, truncated: false }

  const tailBudget = Math.min(Math.max(0, Math.floor(tailBytes)), Math.floor(limit / 2))
  // 省略号本身也占字节，必须从预算里扣掉，否则结果会超限。
  const ellipsisBytes = tailBudget > 0 ? byteLength('…') : 0
  const headBudget = Math.max(0, limit - tailBudget - ellipsisBytes)

  const chars = [...source]
  let head = ''
  let used = 0
  for (const ch of chars) {
    const size = byteLength(ch)
    if (used + size > headBudget) break
    head += ch
    used += size
  }

  let tail = ''
  let tailUsed = 0
  if (tailBudget > 0) {
    for (let i = chars.length - 1; i >= 0; i -= 1) {
      const size = byteLength(chars[i])
      if (tailUsed + size > tailBudget) break
      tail = chars[i] + tail
      tailUsed += size
    }
  }

  const out = tail === '' ? head : `${head}…${tail}`
  return { text: out, bytes: byteLength(out), truncated: true }
}
