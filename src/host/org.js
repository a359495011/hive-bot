/**
 * 组织骨架 → 一句话建组织。
 *
 * 原创实现：只借「四类位 + 传活链路」的结构，不引用任何第三方代码。
 *
 * @module @local/hive-bot/host/org
 */

export const SLOTS = Object.freeze({ LEAD: 'lead', BUILD: 'build', REVIEW: 'review', GUARD: 'guard' })

/** 把骨架展开成成员计划（不落库）。 */
export function planFromSkeleton(skeleton) {
  const body = skeleton?.skeleton ?? {}
  const members = []
  if (body.lead) members.push({ slot: SLOTS.LEAD, ...body.lead })
  for (const item of body.build ?? []) members.push({ slot: SLOTS.BUILD, ...item })
  if (body.review) members.push({ slot: SLOTS.REVIEW, ...body.review })
  if (body.guard) members.push({ slot: SLOTS.GUARD, ...body.guard })
  return members
}

/** 校验：组长恰好 1、生产 ≥1、质检恰好 1、总数 ≤ 上限、职责不空、名字不重。 */
export function validatePlan(members, options = {}) {
  const max = options.maxMembers ?? 12
  const errors = []
  const count = slot => members.filter(item => item.slot === slot).length
  if (count(SLOTS.LEAD) !== 1) errors.push(`组长必须恰好 1 个（现在 ${count(SLOTS.LEAD)}）`)
  if (count(SLOTS.BUILD) < 1) errors.push('生产位至少 1 个')
  if (count(SLOTS.REVIEW) !== 1) errors.push(`质检必须恰好 1 个（现在 ${count(SLOTS.REVIEW)}）`)
  if (count(SLOTS.GUARD) > 1) errors.push('合规位最多 1 个')
  if (members.length > max) errors.push(`成员 ${members.length} 超过上限 ${max}`)
  const names = new Set()
  for (const item of members) {
    const name = String(item.name ?? '').trim()
    if (name === '') errors.push('存在没有名字的岗位')
    if (name.length > 8) errors.push(`名字过长：${name}`)
    if (names.has(name)) errors.push(`重名：${name}`)
    names.add(name)
    if (String(item.duty ?? '').trim() === '') errors.push(`${name} 没有职责`)
  }
  return { ok: errors.length === 0, errors }
}

/** 生成这个岗位的系统提示（原创模板，强调边界与产物）。 */
export function instructionsFor(member, groupName) {
  const duty = String(member.duty ?? '').trim()
  const output = String(member.output ?? '').trim()
  const boundary = member.slot === SLOTS.LEAD
    ? '你负责拆解、派活、汇总，不亲自干细节。'
    : member.slot === SLOTS.REVIEW
      ? '你只挑毛病，不替人重做；打回要说清理由，最多打回 2 次，第 3 次升级给组长。'
      : member.slot === SLOTS.GUARD
        ? '你只看红线，不做业务判断；不合规直接否决并说明依据。'
        : '你只做本职，超出范围退回组长，不横向找人。'
  return [
    `你是「${groupName}」的${member.name}。`,
    `职责：${duty}`,
    output === '' ? '' : `产物：${output}`,
    boundary,
    '回答简短、先给结论；不确定就说不确定，不编。',
  ].filter(Boolean).join('\n')
}

// 真正注册过的工具（与 index.js 一致）；白名单只允许出现这里的名字
export const KNOWN_TOOLS = new Set([
  'hive_call', 'hive_group_post', 'hive_group_log', 'hive_send',
  'hive_memory_add', 'hive_memory_search', 'hive_memory_tidy',
  'hive_bot_list', 'hive_bot_update', 'hive_queue_status',
  // 只有主管（lead）能拿到：建团队、调人
  'hive_team_add', 'hive_team_remove',
])

export const TEAM_TOOLS = ['hive_team_add', 'hive_team_remove']
// 主管还需要“看”的能力：查花名册、查群、看群记录，否则它报不出编制
export const LEAD_READ_TOOLS = ['hive_bot_list', 'hive_group_list', 'hive_group_log', 'hive_queue_status']

const DEFAULT_TOOLS = ['hive_call', 'hive_group_post', 'hive_send', 'hive_memory_search', 'hive_memory_add']

/** 过滤出真实存在的工具；一个都不剩时返回空数组（调用方决定是否失败）。 */
export function usableTools(names = DEFAULT_TOOLS) {
  return names.filter(name => KNOWN_TOOLS.has(name))
}

/**
 * 建组织：先建人、再建群，任何一步失败都回滚。
 * @returns {{ok:boolean, group?:object, bots?:Array, errors?:string[]}}
 */
export async function createOrganization({ skeleton, bots, groups, log, defaultModel }) {
  // 预检：没有可用模型路由就不建人（建出来也答不了话）
  const provider = String(defaultModel?.provider ?? '').trim()
  const model = String(defaultModel?.model ?? '').trim()
  if (provider === '' || model === '') {
    return { ok: false, errors: ['没有可用的模型路由（provider/model 为空），拒绝建人'] }
  }
  const members = planFromSkeleton(skeleton)
  const check = validatePlan(members, skeleton?.limits ?? {})
  if (!check.ok) return { ok: false, errors: check.errors }

  const groupName = String(skeleton?.title ?? '').trim() || '新组'
  const tools = usableTools()
  if (tools.length === 0) return { ok: false, errors: ['没有可用工具，拒绝建一个用不了的角色'] }
  const createdBots = []
  try {
    for (const member of members) {
      // 同名岗位已存在就直接复用，不重复建人（编制包里常有同名岗）
      const existing = typeof bots.find === 'function' ? bots.find(member.name) : undefined
      if (existing !== undefined) {
        createdBots.push(existing)
        continue
      }
      const bot = await bots.create({
        name: member.name,
        instructions: instructionsFor(member, groupName),
        allowedTools: member.slot === 'lead'
          ? [...new Set([...tools, ...TEAM_TOOLS, ...LEAD_READ_TOOLS])]
          : tools,
        tags: [groupName, member.slot],
      })
      createdBots.push(bot)
    }
    const group = groups.create({
      name: groupName,
      members: createdBots.map(bot => bot.id),
      tagline: String(skeleton?.scene ?? '新建组织').slice(0, 20),
    })
    return { ok: true, group, bots: createdBots }
  } catch (error) {
    // 回滚：删人、删群（群还没建就不用删）
    for (const bot of createdBots) {
      try { await bots.remove(bot.id) } catch (cleanupError) { log?.warn?.('回滚删人失败：%s', String(cleanupError?.message ?? cleanupError)) }
    }
    try {
      const group = typeof groups.find === 'function' ? groups.find(groupName) : undefined
      if (group !== undefined && typeof groups.remove === 'function') groups.remove(group.id)
    } catch { /* 群没建成就无所谓 */ }
    return { ok: false, errors: [String(error?.message ?? error)] }
  }
}
