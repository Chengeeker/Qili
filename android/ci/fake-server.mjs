// CI only. Use the real Worker routes with a throwaway SQLite store, bound to loopback.
import { createServer } from 'node:http'
import { strict as assert } from 'node:assert'
import worker from '../../src/index.js'
import { memoryEnv } from '../../test/database.js'
import { stretch } from '../../public/password.js'

const port = Number(process.env.QILI_CI_PORT)
assert(Number.isInteger(port) && port >= 1024 && port <= 65535)
const env = memoryEnv()
const origin = 'https://calendar.example'
const call = (path, options) => worker.fetch(new Request(origin + path, options), env)
const { salt } = await (await call('/api/salt')).json()
const username = '青禾 A'
const setup = await call('/api/setup', {
  method: 'POST',
  headers: { Origin: origin, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    username, password: await stretch(username, '日历!🌅密钥', salt), token: env.SETUP_TOKEN,
  }),
})
assert.equal(setup.status, 200)

createServer(async (request, response) => {
  try {
    const { method, url } = request
    if (method === 'GET' && url === '/ready') return response.end('ready')
    if (!['/api/salt', '/api/login', '/api/devices', '/api/logout'].includes(url) &&
        !url.startsWith('/dav/calendars/')) return response.writeHead(404).end()
    const headers = new Headers()
    for (const name of ['origin', 'content-type', 'authorization', 'cookie', 'if-match', 'if-none-match', 'depth']) {
      if (request.headers[name]) headers.set(name, request.headers[name])
    }
    const parts = []
    let size = 0
    for await (const part of request) {
      if ((size += part.length) > 1024 * 1024) return response.writeHead(413).end()
      parts.push(part)
    }
    const result = await call(url, { method, headers, body: size ? Buffer.concat(parts) : undefined })
    response.writeHead(result.status, Object.fromEntries(result.headers))
    response.end(Buffer.from(await result.arrayBuffer()))
  } catch {
    response.writeHead(500).end()
  }
}).listen(port, '127.0.0.1')
