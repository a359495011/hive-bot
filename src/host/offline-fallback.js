/**
 * 断网兜底：模型不可用时，用本地 FAQ 给出"能答的答案 + 不会瞎编的兜底话"。
 *
 * 为什么需要（交付基线 4）：
 *   盒子断网 = 模型不可用。如果没有本地兜底，客户看到的是"它不回我"，
 *   比答错更糟——客户会以为系统坏了。
 *
 * 三层降级里的第 2、3 层：
 *   模型可用 → 正常回答
 *   模型不可用 + 命中 FAQ → 本地答案
 *   模型不可用 + 未命中 → 固定话术「我确认后回复您」，绝不编
 *
 * @module @local/hive-bot/host/offline-fallback
 */

/** 未命中时的固定话术（不承诺、不猜测，也不谎报"网络状态"）。 */
export const CANNED_REPLY = '这个问题我需要确认一下，稍后回复您。'

/** 关键词切分：中文按 2 字滑窗，英文按单词。 */
export function tokenize(text) {
  const source = String(text ?? '').toLowerCase().replace(/[\s，。！？、；：,.!?;:"'（）()【】\[\]]/g, ' ').trim()
  const tokens = new Set()
  for (const chunk of source.split(' ')) {
    if (chunk === '') continue
    if (/^[a-z0-9]+$/.test(chunk)) { tokens.add(chunk); continue }
    for (let i = 0; i < chunk.length; i += 1) {
      if (i + 2 <= chunk.length) tokens.add(chunk.slice(i, i + 2))
    }
  }
  return tokens
}

/** 一个条目与问题的匹配分：命中的二元组数量 / 问题二元组数量。 */
export function scoreEntry(question, entry) {
  const q = tokenize(question)
  if (q.size === 0) return 0
  const target = tokenize(`${entry?.q ?? ''} ${entry?.a ?? ''}`)
  let hit = 0
  for (const token of q) if (target.has(token)) hit += 1
  return hit / q.size
}

/**
 * 本地作答。
 * @param {string} question
 * @param {Array<{q:string, a:string}>} entries
 * @param {{minScore?:number}} [options]
 * @returns {{text:string, matched:boolean, score:number, entry?:object}}
 */
export function answerLocally(question, entries, options = {}) {
  const minScore = options.minScore ?? 0.34
  const list = Array.isArray(entries) ? entries : []
  let best = null
  for (const entry of list) {
    if (entry === null || typeof entry !== 'object') continue
    if (typeof entry.q !== 'string' || typeof entry.a !== 'string') continue
    const score = scoreEntry(question, entry)
    if (best === null || score > best.score) best = { entry, score }
  }
  if (best !== null && best.score >= minScore) {
    return { text: best.entry.a, matched: true, score: best.score, entry: best.entry }
  }
  return { text: CANNED_REPLY, matched: false, score: best?.score ?? 0 }
}

/** 把知识规则也纳入候选（规则没有标准问法，用 hookPattern 当答案、scene 当问题线索）。 */
export function rulesAsEntries(rules) {
  return (Array.isArray(rules) ? rules : [])
    .filter(rule => rule !== null && typeof rule === 'object' && typeof rule.hookPattern === 'string')
    .map(rule => ({
      q: `${rule.scene ?? ''} ${rule.industry ?? ''}`.trim(),
      a: rule.hookPattern,
      source: 'knowledge',
      ruleId: rule.id,
    }))
}
