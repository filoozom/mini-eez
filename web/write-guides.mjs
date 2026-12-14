// Regenerate the standalone walkthroughs from the builder's text and live code.
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {examples} from './dist/solidity.mjs'
import {guides,shared,demos as receipts,spending} from './dist/guides.mjs'

const dir=new URL('../docs/examples/',import.meta.url)
const check=process.argv.includes('--check')
if (!check) mkdirSync(dir,{recursive:true})
assert.deepEqual(Object.keys(examples).sort(),Object.keys(guides).sort())
const receipt=(label,id)=>'['+label+'](https://mineez.gcd.ovh/#explorer/'+receipts[id]+') · [Chiado Blockscout](https://gnosis-chiado.blockscout.com/tx/'+receipts[id]+')'
for (const [name,g] of Object.entries(guides)) {
  const file=new URL(name+'.md',dir)
  const text=[
    '# '+g.title,
    '[Open in Builder](https://mineez.gcd.ovh/#builder/'+name+') · [Compare examples](../BUILDER.md) · [L2 interfaces](../../contracts/src/interfaces/IMiniModules.sol)',
    g.result,
    ...(receipts[name]?[receipt('Inspect this run without a wallet',name)]:[]),
    '## Who can spend next?',
    g.next,
    '## Run it',
    shared.run,
    '```solidity\n'+examples[name]+'\n```',
    'Inside the function, `msg.sender` and `walletProxy` both mean your wallet’s reusable L2 account. `browser` is your local ML-DSA account.',
    '## Follow the calls',
    g.steps.map(([layer,title,body],i)=>String(i+1)+'. **'+title+'** ('+layer+')\n\n   '+body).join('\n\n'),
    '## What to look for in Explorer',
    g.evidence,
    ...(g.follow?.some(id=>receipts[id])?['## See how the next payment works',
      ...g.follow.filter(id=>receipts[id]).flatMap(id=>[spending[id].detail,receipt(spending[id].label,id)])]:[]),
    '## Try a variation',
    g.change,
    g.caution,
    '## What EEZ does',
    shared.eez,
    shared.limits,
    '[Compare with '+guides[g.compare].title+']('+g.compare+'.md)'
  ].join('\n\n')+'\n'
  if (check) assert.equal(readFileSync(file,'utf8'),text,'Run node web/write-guides.mjs to update '+name)
  else writeFileSync(file,text)
}
