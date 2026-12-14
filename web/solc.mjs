// The Docker image pins this same official browser build with ADD --checksum.
// This cache is only used by the local preview, tests and optional Worker packaging.
import {createHash} from 'node:crypto'
import {readFile,mkdir,writeFile} from 'node:fs/promises'

const sha256='c8649f8d57f81b3244c7d2dd662efc0620d1ae296f623b347a2c616a6cfd11d8'
const url='https://binaries.soliditylang.org/wasm/soljson-v0.8.34+commit.80d5c536.js'
const folder=new URL('./.cache/',import.meta.url)
const file=new URL('solc-0.8.34.js',folder)
export async function compiler() {
  let data
  try { data=await readFile(file) }
  catch (error) {
    if (error.code!=='ENOENT') throw error
    const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(60000)})
    if (!response.ok) throw new Error('Solidity compiler unavailable.')
    data=Buffer.from(await response.arrayBuffer())
    check(data)
    await mkdir(folder,{recursive:true})
    await writeFile(file,data)
  }
  check(data)
  return data
}
function check(data){
  if (createHash('sha256').update(data).digest('hex')!==sha256) throw new Error('Compiler checksum mismatch.')
}
