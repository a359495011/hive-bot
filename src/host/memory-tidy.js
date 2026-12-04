/**
 * 记忆整理（tidy）：只合并、只下沉，不删除。
 *
 * 三条口径（对齐对标结论）：
 *  1. 上限按「占模型窗口的比例」算，不按条数拍脑袋；
 *  2. 重复条目合并成一条，旧条目下沉到 retired（保留可反查）；
 *  3. 标了 pin 的条目永不淘汰。
 *
 * @module @local/hive-bot/host/memory-tidy
 */

export const WINDOW_SHARE = 0.02          // 记忆最多占窗口 2%
export const MIN_BUDGET_BYTES = 4 * 1024  // 再小也要给 4KB
export const MAX_ENTRIES = 60             // 单作用域最多 60 条

/** 归一化：去空白、标点、大小写，用于判重。 */
export function normalize(text) {
  return String(text ?? '')
    .replace(/[，。、；：！？,.;:!?"'“”‘’()（）\[\]【】\s]/g, '')
    .toLowerCase()
}

export function isPinned(entry) {
  const text = String(entry?.text ?? '')
  return /\[!?pin\]/i.test(text) || entry?.pinned === true
}

/** 预算：窗口的 2%，不低于 4KB。 */
export function budgetBytes(windowBytes) {
  const window = Number(windowBytes)
  if (!Number.isFinite(window) || window <= 0) return MIN_BUDGET_BYTES
  return Math.max(MIN_BUDGET_BYTES, Math.floor(window * WINDOW_SHARE))
}

/**
 * 整理一个作用域。纯函数：不落盘、不调用模型。
 * @param {Array<{id:string,text:string,addedAt?:number}>} entries
 * @param {{ windowBytes?: number, maxEntries?: number }} [options]
 * @returns {{ kept: Array, retired: Array, mergedCount: number }}
 */
export function tidyScope(entries = [], options = {}) {
  const maxEntries = options.maxEntries ?? MAX_ENTRIES
  const budget = budgetBytes(options.windowBytes)

  // 1) 判重：同一归一化文本只留最早那条（最新覆盖？留最新更贴近"现在"）
  const byKey = new Map()
  const retired = []
  for (const entry of entries) {
    const key = normalize(entry.text)
    if (key === '') { retired.push({ ...entry, reason: 'empty' }); continue }
    const seen = byKey.get(key)
    if (seen === undefined) {
      byKey.set(key, entry)
      continue
    }
    // 已有：保留较新的，较旧的退役
    const keepNew = (entry.addedAt ?? 0) >= (seen.addedAt ?? 0)
    if (keepNew) {
      retired.push({ ...seen, reason: 'duplicate', supersededBy: entry.id })
      byKey.set(key, entry)
    } else {
      retired.push({ ...entry, reason: 'duplicate', supersededBy: seen.id })
    }
  }

  // 2) 排序：pinned 优先，其余按新增时间倒序
  const kept = [...byKey.values()].sort((a, b) => {
    const pa = isPinned(a) ? 1 : 0
    const pb = isPinned(b) ? 1 : 0
    if (pa !== pb) return pb - pa
    return (b.addedAt ?? 0) - (a.addedAt ?? 0)
  })

  // 3) 超限：从尾部（最旧、非 pinned）下沉
  let bytes = kept.reduce((sum, item) => sum + Buffer.byteLength(String(item.text ?? ''), 'utf8') + 2, 0)
  while (kept.length > maxEntries || bytes > budget) {
    let index = -1
    for (let i = kept.length - 1; i >= 0; i -= 1) {
      if (!isPinned(kept[i])) { index = i; break }
    }
    if (index < 0) break   // 全是 pinned：宁可超预算，也不淘汰
    const [gone] = kept.splice(index, 1)
    bytes -= Buffer.byteLength(String(gone.text ?? ''), 'utf8') + 2
    retired.push({ ...gone, reason: 'over-budget' })
  }

  return { kept, retired, mergedCount: retired.filter(item => item.reason === 'duplicate').length }
}
