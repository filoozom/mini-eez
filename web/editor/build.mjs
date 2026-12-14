// Docker, the dev server and the static site all use the same checked-in files.
import {build} from 'esbuild'
import {readFileSync,writeFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

const root=fileURLToPath(new URL('.',import.meta.url))
const read=name=>readFileSync(root+'node_modules/prism-code-editor/'+name,'utf8')
const {version}=JSON.parse(read('package.json'))
const license=read('LICENSE').replaceAll('\r\n','\n').trim()
const banner='/*! Prism Code Editor '+version+' | Built with web/editor/build.mjs\n'+license+'\n*/'
const result=await build({
  absWorkingDir:root,entryPoints:['vendor.mjs'],bundle:true,format:'esm',target:'es2022',
  minify:true,banner:{js:banner,css:banner},outfile:'../dist/prism-editor.mjs',write:false
})
// The cursor measurement element is the only inline style in this subset.
// Extract it so the browser can enforce the same strict CSP on every page.
const cursor='position:absolute;top:0;opacity:0;padding-inline-end:inherit'
for(const file of result.outputFiles){
  let contents=file.text
  if(file.path.endsWith('.mjs')){
    if(!contents.includes('style='+cursor)) throw new Error('Review the cursor template before upgrading')
    contents=contents.replace('style='+cursor,'class=pce-position')
  }else contents+='\n.pce-position{'+cursor+'}\n'
  if(process.argv.includes('--check')){
    if(readFileSync(file.path,'utf8')!==contents) throw new Error('Rebuild '+file.path+' with npm run build')
  }else writeFileSync(file.path,contents)
}
