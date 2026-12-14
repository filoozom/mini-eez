// Populate a clean Sites Vinext checkout. Copy a fixed allowlist, never a project tree.
import {readFileSync,copyFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {compiler} from './solc.mjs'

const root = fileURLToPath(new URL('.',import.meta.url))
const dest = resolve(process.argv[2] || '.')
const manifest = dir => JSON.parse(readFileSync(resolve(dir,'.openai/hosting.json')))
if (dest === resolve(root) || manifest(root).project_id !== manifest(dest).project_id || manifest(dest).static)
  throw new Error('Use the separate Worker starter checkout for the same Site.')
const copy = (from,to=from) => copyFileSync(resolve(root,from),resolve(dest,to))
mkdirSync(resolve(dest,'public'),{recursive:true})
for (const name of ['app.mjs','architecture.mjs','stf.mjs','ui.mjs','explorer.mjs','rollup.mjs','wallet.mjs','transfer.mjs',
  'receipt.mjs','runtime.mjs','deployment.mjs','mini.wasm','mark.svg','layers.svg','styles.css',
  'builder.mjs','native.mjs','editor.mjs','prism-editor.mjs','prism-editor.css','guides.mjs',
  'verification.mjs','solidity.mjs','compiler.js','function-account.json','persistent-account.json',
  'geist.woff2','geist-mono.woff2','geist-LICENSE.txt','geist-mono-LICENSE.txt'])
  copy('dist/'+name,'public/'+name)
writeFileSync(resolve(dest,'public/solc-0.8.34.js'),await compiler())
for (const file of ['index.html','runtime.mjs','deployment.mjs']) copy('dist/'+file,'worker/'+file)
for (const name of ['index.ts','attester.wasm','chiado.mjs']) copy('worker/'+name)
copy('dist/mark.svg','public/favicon.svg')
// The Worker serves the same static HTML as local development. Keep the starter build's
// fallback route metadata consistent with that HTML.
writeFileSync(resolve(dest,'app/layout.tsx'),`export const metadata = { title:'MinEEZ', description:'Explore the EEZ synchronous rollup.' }
export default function Layout({children}:{children:React.ReactNode}) {
  return <html lang="en"><body>{children}</body></html>
}
`)
writeFileSync(resolve(dest,'app/page.tsx'),`export default function Page(){return <a href="/">MinEEZ</a>}\n`)
