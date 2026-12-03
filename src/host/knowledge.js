/**
 * 知识沉淀（第 6 项：产出可沉淀 · 资产复利层第一块砖）
 *
 * 三条硬约束（写在数据最近处，不靠调用方自觉）：
 *   1. id 由 runId + seq 派生 —— 有规则必有来源，不产生无主规则
 *   2. confidence 初始只能是 draft —— v1 不允许自动升 validated
 *   3. provenance.sourceNode 必填 —— 二级反查的落点
 *
 * 两条实现约束：
 *   - seq 从**持久化**读取（内存计数重启会归零，重复产出 rule-<runId>-1）
 *   - sourceNode 填最终产出该规则的节点，输入来源记 derivedFrom
 *
 * @module @local/hive-bot/host/knowledge
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const SCHEMA_VERSION = 1
const MAX_RULES = 2000

/** 知识库：单文件 JSON，路径与应用状态同目录。 */
export class KnowledgeStore {
  /**
   * @param {{ home: string, log: object }} options
   */
  constructor(home, log) {
    this.path = join(home, 'knowledge.json')
    this.log = log
    this.state = this.load()
  }

  load() {
    try {
      const raw = readFileSync(this.path, 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed?.schemaVersion === SCHEMA_VERSION && Array.isArray(parsed.rules)) return parsed
    } catch { /* 首次运行或文件损坏：从空库开始 */ }
    return { schemaVersion: SCHEMA_VERSION, rules: [] }
  }

  save() {
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      writeFileSync(this.path, JSON.stringify(this.state, null, 2), 'utf8')
    } catch (error) {
      this.log.warn('知识库落盘失败：%s', String(error))
    }
  }

  /** 该 run 已产出的规则数（从磁盘读，不从内存计数器读）。 */
  countByRun(runId) {
    return this.state.rules.filter(rule => rule.provenance?.sourceRun === runId).length
  }

  /** 去重键：三元组。跨行业不得互相去重。 */
  static dedupeKey(rule) {
    return `${rule.industry ?? ''}|${rule.scene ?? ''}|${rule.hookPattern ?? ''}`
  }

  /**
   * 写入规则（只允许 draft）。
   * @returns {{ created: string[], skipped: Array<{reason: string, key?: string}> }}
   */
  sink(input, resolveRun) {
    const runId = String(input?.runId ?? '')
    const nodeId = String(input?.nodeId ?? '')
    const mode = input?.mode ?? 'draft_only'
    const created = []
    const skipped = []

    if (mode !== 'draft_only') {
      throw new Error(`v1 只支持 mode=draft_only，收到：${String(mode)}`)
    }
    if (runId === '') throw new Error('runId 必填')
    if (nodeId === '') throw new Error('nodeId 必填（来源节点，二级反查靠它）')

    // 先确认这个 run 真实存在——否则写进去的就是孤儿规则
    const run = resolveRun(runId)
    if (run === undefined) throw new Error(`没有这次运行：${runId}（不能沉淀不存在的 run）`)

    const incoming = Array.isArray(input?.rules) ? input.rules : []
    let seq = this.countByRun(runId)

    for (const raw of incoming) {
      const rule = {
        industry: String(raw?.industry ?? '').trim(),
        scene: String(raw?.scene ?? '').trim(),
        owner: String(raw?.owner ?? '').trim(),
        hookPattern: String(raw?.hookPattern ?? raw?.hook_pattern ?? '').trim(),
        derivedFrom: Array.isArray(raw?.derivedFrom) ? raw.derivedFrom.map(String) : [],
      }
      if (rule.industry === '' || rule.scene === '' || rule.hookPattern === '') {
        skipped.push({ reason: 'missing-required-field' })
        continue
      }
      const key = KnowledgeStore.dedupeKey(rule)
      if (this.state.rules.some(existing => KnowledgeStore.dedupeKey(existing) === key)) {
        skipped.push({ reason: 'duplicate', key })
        continue
      }
      seq += 1
      const record = {
        id: `rule-${runId}-${seq}`,
        ...rule,
        provenance: {
          sourceRun: runId,
          sourceNode: nodeId,          // 最终产出节点（必填）
          derivedFrom: rule.derivedFrom, // 输入来源节点
        },
        confidence: 'draft',           // 硬约束：v1 只能 draft
        result: null,
        createdAt: Date.now(),
      }
      delete record.derivedFrom
      this.state.rules.push(record)
      created.push(record.id)
    }

    if (this.state.rules.length > MAX_RULES) {
      this.state.rules = this.state.rules.slice(-MAX_RULES)
    }
    if (created.length > 0) {
      this.save()
      this.log.info('知识沉淀：%s 条（run=%s node=%s）', created.length, runId, nodeId)
    }
    return { created, skipped }
  }

  /**
   * 反查：规则 → 运行 → 来源节点。
   * 空返回分三种，不能混成一种。
   */
  trace(ruleId, resolveRun) {
    const rule = this.state.rules.find(entry => entry.id === ruleId)
    if (rule === undefined) return { ok: false, error: 'not_found' }

    const runId = rule.provenance?.sourceRun
    const sourceNode = rule.provenance?.sourceNode
    if (typeof runId !== 'string' || runId === '' || typeof sourceNode !== 'string' || sourceNode === '') {
      return { ok: false, error: 'empty_provenance', ruleId }
    }

    const run = resolveRun(runId)
    return {
      ok: true,
      rule,
      run: run === undefined ? undefined : { runId: run.id, state: run.state, name: run.name },
      sourceNode,
      producedAt: rule.createdAt,
    }
  }

  /**
   * 以 validated 身份收编一条来自编制包的规则。
   * 包里只可能带 validated——draft 在导出侧就被过滤了，这里再挡一次。
   */
  adoptValidated(rule) {
    if (rule?.confidence !== undefined && rule.confidence !== 'validated') {
      throw new Error('编制包只允许 validated 规则')
    }
    const record = {
      industry: String(rule?.industry ?? '').trim(),
      scene: String(rule?.scene ?? '').trim(),
      owner: String(rule?.owner ?? '').trim(),
      hookPattern: String(rule?.hookPattern ?? '').trim(),
      provenance: {
        sourceRun: rule?.provenance?.sourceRun ?? 'imported-pack',
        sourceNode: rule?.provenance?.sourceNode ?? 'imported-pack',
        derivedFrom: Array.isArray(rule?.derivedFrom) ? rule.derivedFrom.map(String) : [],
      },
    }
    if (record.industry === '' || record.scene === '' || record.hookPattern === '') {
      throw new Error('规则缺 industry/scene/hookPattern')
    }
    const key = KnowledgeStore.dedupeKey(record)
    if (this.state.rules.some(existing => KnowledgeStore.dedupeKey(existing) === key)) return undefined
    const record2 = {
      id: `rule-pack-${this.state.rules.length + 1}-${Date.now().toString(36)}`,
      ...record,
      confidence: 'validated',
      result: null,
      createdAt: Date.now(),
    }
    this.state.rules.push(record2)
    this.save()
    this.log.info('收编编制包规则：%s（%s/%s）', record2.id, record.industry, record.scene)
    return record2.id
  }

  /**
   * 晋升：draft → validated。
   * 这是「主公审批」的动作，由人触发（工具调用即审批），不由 Agent 自己升。
   */
  promote(ruleId, note) {
    const rule = this.state.rules.find(entry => entry.id === ruleId)
    if (rule === undefined) throw new Error(`没有这条规则：${ruleId}`)
    if (rule.confidence === 'validated') return { id: rule.id, confidence: rule.confidence, changed: false }
    if (rule.confidence !== 'draft') throw new Error(`只有 draft 能晋升，当前是 ${rule.confidence}`)
    rule.confidence = 'validated'
    rule.promotedAt = Date.now()
    rule.promotedNote = note === undefined ? '' : String(note)
    this.save()
    this.log.info('规则晋升为 validated：%s', ruleId)
    return { id: rule.id, confidence: rule.confidence, changed: true }
  }

  /**
   * 蒸馏：把多条冗长的历史规则提炼成一条高密度规则，并把旧规则软废弃。
   *
   * 为什么需要：只追加会让知识库变废纸篓——同一条经验攒 5 条、10 条，
   * 检索时互相重复、prompt 被撑爆。人类复盘的做法是"合并成一条，旧的归档"。
   *
   * 不硬删：旧规则标 supersededBy，保留审计痕迹；检索默认跳过它们。
   *
   * @param {{industry:string, scene:string, hookPattern:string, owner?:string, fromRuleIds?:string[], note?:string}} input
   * @returns {{id:string, superseded:string[], remaining:number}}
   */
  distill(input) {
    const industry = String(input?.industry ?? '').trim()
    const scene = String(input?.scene ?? '').trim()
    const hookPattern = String(input?.hookPattern ?? '').trim()
    const owner = String(input?.owner ?? '').trim()
    if (industry === '' || scene === '' || hookPattern === '') {
      throw new Error('蒸馏结果缺 industry/scene/hookPattern（三者必填）')
    }

    const fromRuleIds = Array.isArray(input?.fromRuleIds) ? input.fromRuleIds.map(String) : []
    const id = `rule-distill-${Date.now().toString(36)}-${this.state.rules.length + 1}`

    const record = {
      id,
      industry,
      scene,
      owner,
      hookPattern,
      provenance: {
        sourceRun: 'distill',
        sourceNode: 'distill',
        derivedFrom: fromRuleIds,
        note: input?.note === undefined ? '' : String(input.note),
      },
      confidence: 'draft',
      result: null,
      createdAt: Date.now(),
    }

    // 软废弃：只标记，不删除（审计与反查仍可追）
    const superseded = []
    for (const rid of fromRuleIds) {
      const old = this.state.rules.find(rule => rule.id === rid)
      if (old === undefined || old.supersededBy !== undefined) continue
      old.supersededBy = id
      old.supersededAt = Date.now()
      superseded.push(rid)
    }

    this.state.rules.push(record)
    if (this.state.rules.length > MAX_RULES) this.state.rules = this.state.rules.slice(-MAX_RULES)
    this.save()
    this.log.info('知识蒸馏：%s ← 废弃 %s 条', id, superseded.length)

    const remaining = this.state.rules.filter(rule => rule.supersededBy === undefined).length
    return { id, superseded, remaining }
  }

  list(limit = 20) {
    return this.state.rules.slice(-limit)
  }

  /**
   * 检索历史规则（供编排层注入节点 prompt）。
   * v1 允许返回 draft，但会带上 confidence，让下游知道自己引的是不是"已验证"的。
   * @param {{industry?:string, scene?:string, limit?:number}} query
   */
  retrieve(query = {}) {
    const limit = Math.min(Math.max(Number(query.limit ?? 5), 1), 20)
    const industry = typeof query.industry === 'string' ? query.industry.trim() : ''
    const scene = typeof query.scene === 'string' ? query.scene.trim() : ''
    const matched = this.state.rules.filter(rule => {
      if (rule.supersededBy !== undefined) return false   // 蒸馏后归档的旧规则不再参与检索
      if (industry !== '' && rule.industry !== industry) return false
      if (scene !== '' && rule.scene !== scene) return false
      return true
    })
    // 新的更相关：从后往前取
    return matched.slice(-limit).reverse()
  }
}
