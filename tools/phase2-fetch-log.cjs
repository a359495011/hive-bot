// phase2-fetch-log.cjs — 仅用于阶段二验收：记录发往官方模型接口的请求体
// 用法：NODE_OPTIONS=--require=<本文件> HIVE_PAYLOAD_LOG=<jsonl路径> dsh ...
// 注意：Authorization 头在落盘前删除；不记录响应体，避免把生成内容重复存。
const fs = require('node:fs')

const target = process.env.HIVE_PAYLOAD_LOG
if (target) {
  const original = globalThis.fetch
  if (typeof original === 'function') {
    globalThis.fetch = async (input, init = {}) => {
      try {
        const url = typeof input === 'string' ? input : String(input?.url ?? input)
        if (url.includes('api.deepseek.com')) {
          const headers = { ...(init.headers ?? {}) }
          for (const key of Object.keys(headers)) {
            const name = String(key).toLowerCase()
            const value = String(headers[key] ?? '')
            if (name === 'authorization' || name.includes('api-key') || name.includes('api_key') || name.includes('cookie') || name.includes('token') || value.startsWith('sk-')) {
              headers[key] = '<redacted>'
            }
          }
          let body = ''
          if (typeof init.body === 'string') body = init.body
          else if (init.body !== undefined && init.body !== null) body = String(init.body)
          fs.appendFileSync(target, JSON.stringify({
            ts: Date.now(),
            url,
            method: init.method ?? 'POST',
            headers,
            body: body.length > 20000 ? body.slice(0, 20000) + '…[truncated]' : body,
          }) + '\n')
        }
      } catch { /* 记录失败绝不影响请求 */ }
      return original(input, init)
    }
  }
}
