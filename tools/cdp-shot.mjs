// cdp-shot.mjs — 用 Edge CDP 打开页面、等渲染、截图
// 用法: ELECTRON_RUN_AS_NODE=1 <electron> cdp-shot.mjs <port> <url> <shotPath> [waitMs]
import { writeFileSync } from 'node:fs'

const [, , portArg, url, shotPath, waitArg] = process.argv
const port = Number(portArg || 9223)
const waitMs = Number(waitArg || 7000)
const logPath = shotPath + '.log'
const log = (...parts) => {
  try { writeFileSync(logPath, parts.join(' ') + '\n', { flag: 'a' }) } catch { }
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function main() {
  log('START', new Date().toISOString(), 'port=' + port, 'url=' + url)
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  log('TARGETS', list.map(item => item.type + ':' + item.url).join(' | '))
  const page = list.find(item => item.type === 'page')
  if (!page) throw new Error('no page target')

  const ws = new WebSocket(page.webSocketDebuggerUrl)
  let id = 0
  const pending = new Map()
  const send = (method, params = {}, timeoutMs = 6000) => new Promise((resolve, reject) => {
    const msgId = ++id
    const timer = setTimeout(() => {
      pending.delete(msgId)
      log('TIMEOUT', method, msgId)
      reject(new Error('timeout ' + method))
    }, timeoutMs)
    pending.set(msgId, {
      resolve: value => { clearTimeout(timer); resolve(value) },
      reject: error => { clearTimeout(timer); reject(error) },
    })
    ws.send(JSON.stringify({ id: msgId, method, params }))
  })

  ws.addEventListener('message', event => {
    let msg
    try { msg = JSON.parse(String(event.data)) } catch (error) { log('BAD_MSG', String(error)); return }
    if (msg.id && pending.has(msg.id)) {
      const item = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) item.reject(new Error(JSON.stringify(msg.error)))
      else item.resolve(msg.result)
    }
  })
  ws.addEventListener('close', event => log('WS_CLOSE', event.code, event.reason))
  ws.addEventListener('error', event => log('WS_ERROR', String(event.message ?? event.type)))

  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  log('WS_OPEN')

  await send('Page.enable')
  await send('Runtime.enable')
  log('ENABLED')
  await send('Page.navigate', { url })
  log('NAVIGATED')
  await sleep(waitMs)
  log('WAITED')

  try {
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, 8000)
    writeFileSync(shotPath, Buffer.from(shot.data, 'base64'))
    log('SHOT_OK', shotPath, String(Buffer.from(shot.data, 'base64').length))
  } catch (error) {
    log('SHOT_FAIL', String(error))
  }

  try {
    const title = await send('Runtime.evaluate', { expression: 'document.title', returnByValue: true }, 4000)
    const text = await send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true }, 4000)
    log('TITLE', title.result?.value ?? '')
    log('TEXT', String(text.result?.value ?? '').replace(/\n/g, ' | ').slice(0, 2000))
  } catch (error) {
    log('EVAL_FAIL', String(error))
  }

  try { await send('Browser.close', {}, 2000) } catch { }
  ws.close()
}

main().catch(error => {
  log('ERROR', error?.stack ?? String(error))
  process.exit(1)
})
