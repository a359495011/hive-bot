/**
 * 极简 YAML 子集解析：只服务 `.hive-workflow.yml` 需要的形状。
 *
 * 为什么自己写：项目硬约束是「运行时零私有依赖」，只允许 Node 标准库 +
 * `@deepseek-ai/*`。为了一个 workflow 文件去装 js-yaml 不划算，也违背边界。
 *
 * 支持的子集（写清楚，免得用户写不支持的语法后静默出错）：
 *   - 块映射           `key: value`
 *   - 块序列           `- item` / `- key: value`（后者展开成一条映射）
 *   - 行内数组         `after: [a, b]`
 *   - 标量             `"..."` 双引号（支持 \n \" \\ 转义）、`'...'` 单引号原样、数字、布尔、null
 *   - 多行块标量       `prompt: |`（保留换行）、`prompt: >`（折叠成一行）
 *   - 注释             `#` 行首整行注释，或值后 ` # 注释`（引号内不算）
 *
 * 不支持：锚点/别名、多文档、`{}` 流式映射、制表符缩进。
 * 限制：块标量内部以 `#` 开头的行会被当成注释丢掉——多行提示词里别用行首 #。
 *
 * @module @local/hive-bot/host/workflow-yaml
 */

/** 找到第一个不在引号内的 `:`，并判断它是否构成 `key: value`。 */
function splitKey(text) {
  let quote
  let depth = 0
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote !== undefined) {
      if (ch === '\\' && quote === '"') { i += 1; continue }
      if (ch === quote) quote = undefined
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (ch === '[' || ch === '{') { depth += 1; continue }
    if (ch === ']' || ch === '}') { depth -= 1; continue }
    if (ch !== ':' || depth > 0) continue
    if (i === 0) return undefined
    const rest = text.slice(i + 1)
    if (rest === '' || rest.startsWith(' ')) {
      return { key: unquoteKey(text.slice(0, i).trim()), value: rest.trim() }
    }
  }
  return undefined
}

function unquoteKey(key) {
  if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
    return key.slice(1, -1)
  }
  return key
}

/** 是不是一个映射项的开头（用于判断 `- xxx` 是标量还是映射）。 */
function isMappingStart(text) {
  return splitKey(text) !== undefined
}

/** 去掉行尾注释：只在引号外、且 `#` 前面是空白时生效。 */
function stripComment(text) {
  let quote
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote !== undefined) {
      if (ch === '\\' && quote === '"') { i += 1; continue }
      if (ch === quote) quote = undefined
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (ch === '#' && (i === 0 || /\s/.test(text[i - 1])) && /\s/.test(text[i + 1] ?? ' ') === true) {
      return text.slice(0, i).trimEnd()
    }
  }
  return text
}

/** 切分成 token 序列：每一行保留缩进与是否序列项。 */
function tokenize(source) {
  const items = []
  for (const raw of String(source ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    if (raw.trim() === '') { items.push({ blank: true }); continue }
    if (/^\s*#/.test(raw)) continue
    if (/^\s*\t/.test(raw)) throw new Error('缩进请用空格，不要用制表符')
    const indent = raw.length - raw.trimStart().length
    const rawText = raw.trimStart()
    const content = stripComment(rawText)
    if (content === '') continue
    if (content.startsWith('-') && (content.length === 1 || content[1] === ' ')) {
      const rest = content.slice(1).trim()
      if (rest === '') { items.push({ indent, dash: true, text: '', raw: rawText }); continue }
      if (isMappingStart(rest)) {
        // `- id: a` → 一条占位横线 + 一个更深缩进的映射项
        items.push({ indent, dash: true, text: '', raw: rawText })
        items.push({ indent: indent + 2, text: rest, raw: rawText })
        continue
      }
      items.push({ indent, dash: true, text: rest, raw: rawText })
      continue
    }
    items.push({ indent, text: content, raw: rawText })
  }
  return items
}

/** 标量解析：引号、行内数组、数字、布尔、null。 */
export function parseScalar(text) {
  const value = String(text ?? '').trim()
  if (value === '' || value === '~' || value === 'null') return null
  if (value === 'true') return true
  if (value === 'false') return false
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    return value.slice(1, -1)
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\')
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) return value.slice(1, -1)
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1).trim()
    if (inner === '') return []
    return splitInline(inner).map(entry => parseScalar(entry))
  }
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value)
  return value
}

/** 行内数组切分：逗号分隔，但不切引号内的逗号。 */
function splitInline(text) {
  const parts = []
  let current = ''
  let quote
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote !== undefined) {
      current += ch
      if (ch === '\\' && quote === '"') { current += text[i + 1] ?? ''; i += 1; continue }
      if (ch === quote) quote = undefined
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; current += ch; continue }
    if (ch === ',') { parts.push(current); current = ''; continue }
    current += ch
  }
  if (current.trim() !== '') parts.push(current)
  return parts.map(part => part.trim()).filter(part => part !== '')
}

function peek(items, i) {
  let index = i
  while (index < items.length) {
    if (items[index].blank !== true) return index
    index += 1
  }
  return index
}

/** 块标量：`|` 保留换行、`>` 折叠成一行。 */
function parseBlockScalar(items, i, blockIndent) {
  const chunks = []
  let index = i
  let seen = false
  while (index < items.length) {
    const item = items[index]
    if (item.blank === true) { chunks.push(''); index += 1; continue }
    if (item.indent <= blockIndent) break
    seen = true
    chunks.push(item.raw ?? item.text ?? '')
    index += 1
  }
  if (!seen) return { value: '', index }
  // 去掉尾部多余空行
  while (chunks.length > 0 && chunks[chunks.length - 1] === '') chunks.pop()
  return { value: chunks.join('\n'), index }
}

function parseSeq(items, i, indent) {
  const arr = []
  let index = i
  while (index < items.length) {
    const item = items[index]
    if (item.blank === true) { index += 1; continue }
    if (item.dash !== true || item.indent !== indent) break
    index += 1
    if (item.text === '') {
      const at = peek(items, index)
      if (at >= items.length || items[at].indent <= indent) { arr.push(null); continue }
      const child = parseBlock(items, at, items[at].indent)
      arr.push(child.value)
      index = child.index
      continue
    }
    arr.push(parseScalar(item.text))
  }
  return { value: arr, index }
}

function parseMap(items, i, indent) {
  const obj = {}
  let index = i
  while (index < items.length) {
    const item = items[index]
    if (item.blank === true) { index += 1; continue }
    if (item.dash === true || item.indent !== indent) break
    const kv = splitKey(item.text)
    if (kv === undefined) throw new Error(`无法解析这一行：${item.text}`)
    index += 1
    if (kv.value === '' || kv.value === '|' || kv.value === '|-' || kv.value === '>') {
      const at = peek(items, index)
      if (kv.value === '|' || kv.value === '|-' || kv.value === '>') {
        const scalar = parseBlockScalar(items, index, indent)
        obj[kv.key] = scalar.value
        index = scalar.index
        continue
      }
      if (at >= items.length || items[at].indent <= indent) { obj[kv.key] = null; continue }
      const child = parseBlock(items, at, items[at].indent)
      obj[kv.key] = child.value
      index = child.index
      continue
    }
    obj[kv.key] = parseScalar(kv.value)
  }
  return { value: obj, index }
}

function parseBlock(items, i, indent) {
  const at = peek(items, i)
  if (at >= items.length) return { value: undefined, index: at }
  if (items[at].indent < indent) return { value: undefined, index: at }
  return items[at].dash === true
    ? parseSeq(items, at, items[at].indent)
    : parseMap(items, at, items[at].indent)
}

/**
 * 解析 YAML 子集。
 * @param {string} source
 * @returns {unknown} 顶层对象/数组
 */
export function parseYaml(source) {
  const items = tokenize(source)
  const at = peek(items, 0)
  if (at >= items.length) return undefined
  return parseBlock(items, at, items[at].indent).value
}
