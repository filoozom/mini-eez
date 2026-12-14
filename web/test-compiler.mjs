// Load the exact compiler used in the page, only after validating its checksum.
import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
import {compiler} from './solc.mjs'
import {compilerInput,compilerVersion,checkedOutput} from './dist/solidity.mjs'

await compiler()
const module=createRequire(import.meta.url)('./.cache/solc-0.8.34.js')
assert.ok(module.cwrap('solidity_version','string',[])().startsWith(compilerVersion+'.'))
const build=module.cwrap('solidity_compile','string',['string','number','number'])
const reset=module.cwrap('solidity_reset',null,[])

export function standard(input) {
  try { return JSON.parse(build(JSON.stringify(input),0,0)) }
  finally { reset() }
}

export function compile(text,deployment,state){
  const metadata=compilerInput(text,deployment,state)
  return checkedOutput(metadata,standard(metadata.stdJsonInput))
}
