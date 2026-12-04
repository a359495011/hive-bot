// 本地预览静态站：node tools/serve-site.mjs [端口]
import { createServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { join, extname } from 'node:path'

const port = Number(process.argv[2] ?? 8123)
const root = join(process.cwd(), 'site')
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' }

createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '')
  const file = join(root, rel)
  if (!existsSync(file)) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    return res.end('404')
  }
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' })
  res.end(readFileSync(file))
}).listen(port, '127.0.0.1', () => {
  console.log(`site: http://127.0.0.1:${port}/`)
})
