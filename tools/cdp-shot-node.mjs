// cdp-shot-node.mjs — Node 18 + ws + Edge CDP，打开页面、等渲染、截图
// 用法: node cdp-shot-node.mjs <port> <url> <shotPath> [waitMs]
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const WebSocket = require('C:/Users/Administrator/.dsh/profiles/desktop/node_modules/ws')

const [, , portArg, url, shotPath, waitArg] = process.argv
const port = Number(portArg || 9223)
const waitMs = Number(waitArg || 7000)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function main() {
  console.log('START', new Date().toISOString(), 'port=' + port, 'url=' + url)
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  console.log('TARGETS', list.map(item => item.type + ':' + item.url).join(' | '))
  const page = list.find(item => item.type === 'page')
  if (!page) throw new Error('no page target')

  const ws = new WebSocket(page.webSocketDebuggerUrl)
  let id = 0
  const pending = new Map()
  const send = (method, params = {}, timeoutMs = 8000) => new Promise((resolve, reject) => {
    const msgId = ++id
    const timer = setTimeout(() => {
      pending.delete(msgId)
      reject(new Error('timeout ' + method))
    }, timeoutMs)
    pending.set(msgId, {
      resolve: value => { clearTimeout(timer); resolve(value) },
      reject: error => { clearTimeout(timer); reject(error) },
    })
    ws.send(JSON.stringify({ id: msgId, method, params }))
  })

  ws.on('message', data => {
    let msg
    try { msg = JSON.parse(data.toString()) } catch (error) { console.log('BAD_MSG', String(error)); return }
    if (msg.id && pending.has(msg.id)) {
      const item = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) item.reject(new Error(JSON.stringify(msg.error)))
      else item.resolve(msg.result)
    }
  })
  ws.on('close', (code, reason) => console.log('WS_CLOSE', code, reason.toString()))
  ws.on('error', error => console.log('WS_ERROR', String(error)))

  await new Promise((resolve, reject) => {
    ws.once('open', resolve)
    ws.once('error', reject)
  })
  console.log('WS_OPEN')

  await send('Page.enable')
  await send('Runtime.enable')
  console.log('ENABLED')
  await send('Page.navigate', { url })
  console.log('NAVIGATED')
  await sleep(waitMs)
  console.log('WAITED')

  try {
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, 10000)
    writeFileSync(shotPath, Buffer.from(shot.data, 'base64'))
    console.log('SHOT_OK', shotPath, String(Buffer.from(shot.data, 'base64').length))
  } catch (error) {
    console.log('SHOT_FAIL', String(error))
  }

  try {
    const title = await send('Runtime.evaluate', { expression: 'document.title', returnByValue: true }, 4000)
    const text = await send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true }, 4000)
    console.log('TITLE', title.result?.value ?? '')
    console.log('TEXT', String(text.result?.value ?? '').replace(/\n/g, ' | ').slice(0, 2000))
  } catch (error) {
    console.log('EVAL_FAIL', String(error))
  }

  try { await send('Browser.close', {}, 2000) } catch { }
  ws.close()
}

main().catch(error => {
  console.error('ERROR', error?.stack ?? String(error))
  process.exit(1)
})
