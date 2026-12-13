import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'

const address = '127.0.0.1'
const port = 4188
const origin = 'http://' + address + ':' + port
const types = {html:'text/html',css:'text/css',mjs:'text/javascript',json:'application/json',svg:'image/svg+xml',
  txt:'text/plain',woff2:'font/woff2',wasm:'application/wasm'}
const server = createServer(async (req,res) => {
  const close = status => { res.writeHead(status); res.end() }
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'")
  if (req.headers.host !== new URL(origin).host || (req.headers.origin && req.headers.origin !== origin)) return close(403)
  try {
    const url = new URL(req.url,origin)
    if (url.origin !== origin) return close(403)
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
    const type = types[file.split('.').at(-1)]
    if (req.method !== 'GET' || !/^[a-z0-9-]+\.[a-z0-9]+$/i.test(file) || !type) return close(404)
    const data = readFileSync(new URL('dist/'+file,import.meta.url))
    res.writeHead(200,{'Content-Type':type})
    res.end(data)
  } catch { close(404) }
})
server.listen(port,address,() => console.log('EEZ Mini · ' + origin))
