// Classic, short-lived, same-origin worker. It receives only public Solidity
// files. The compiler is pinned in the Docker image and the local dev server.
self.onmessage=({data})=>{
  try {
    importScripts('./solc-0.8.34.js')
    const version=Module.cwrap('solidity_version','string',[])()
    if (!version.startsWith(data.compilerVersion+'.')) throw new Error('Wrong compiler')
    const compile=Module.cwrap('solidity_compile','string',['string','number','number'])
    const output=JSON.parse(compile(JSON.stringify(data.stdJsonInput),0,0))
    self.postMessage({output})
  } catch {
    self.postMessage({error:'Solidity 0.8.34 could not compile this function. Refresh or try a shorter example.'})
  }
}
