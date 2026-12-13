import deployment from '../dist/deployment.mjs'
import {askSigner} from './socket.mjs'

if (process.argv[2]==='signer') {
  const {address} = await askSigner({action:'identity'})
  if (address.toLowerCase()!==deployment.proofSigner.toLowerCase()) process.exitCode = 1
} else {
  const r = await fetch('http://127.0.0.1:8081/healthz',{signal:AbortSignal.timeout(3000)})
  if (!r.ok) process.exitCode = 1
}
