import program from './attester.wasm'
import { runtime } from './runtime.mjs'
import { client, handle } from './chiado.mjs'
import deployment from './deployment.mjs'
import home from './index.html?raw'

const rpc = client('https://rpc.chiadochain.net')
function homepage() {
  // The host can attach its per-request verification script with this nonce.
  const nonce = crypto.randomUUID().replaceAll('-', '')
  const headers = {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'self'; connect-src 'self' https://sourcify.dev; script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval'; worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'`,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'private, no-store'
  }
  return new Response(home.replace('<script type="module"', `<script nonce="${nonce}" type="module"`), {headers})
}

export default {
  async fetch(request: Request, env: { MINI_ATTESTER?: string }) {
    const { pathname } = new URL(request.url)
    if (pathname === '/' || pathname === '/index.html') return homepage()
    if (!pathname.startsWith('/api/')) return new Response('Not found', {status:404})
    // Sites provides this header only for the authenticated visitor. Even if the Site is
    // later made public, anonymous callers still cannot obtain an attestation.
    if (request.method !== 'GET' && !request.headers.get('oai-authenticated-user-id')) return Response.json({error:'Sign in to use Chiado.'}, {status:401})
    const sign = env.MINI_ATTESTER && ((data: object) => {
      // Use a fresh instance per request. Its memory is never shared with a client.
      return runtime(program)({...data, secret:env.MINI_ATTESTER})
    })
    return handle(request, deployment, rpc, sign)
  }
}
