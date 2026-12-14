import {$, notify} from './ui.mjs'
import {bodyOf, functionSource, indent, starterBody} from './solidity.mjs'
import {
  createEditor, cursorPosition, defaultKeymap, editorCommands, editHistory,
  highlightBracketPairs, insertText, languages, matchBrackets, setSelection
} from './prism-editor.mjs'

languages.solidity.constant=/\b(?:l[12]|msg|A|B|ONE|browser|walletProxy)\b/
const maxBody=4096-functionSource('').length
const leading=line=>line.match(/^ */)[0]
const lineStart=(text,pos)=>pos?text.lastIndexOf('\n',pos-1)+1:0
const before=(text,pos)=>text.slice(lineStart(text,pos),pos)
const endOfLine=(text,pos)=>(text+'\n').indexOf('\n',pos)
const fits=value=>value.length<=maxBody && new TextEncoder().encode(value).length<=maxBody

// Keep the two-space floor in the actual Solidity text. Empty separator lines
// stay empty so a loaded example retains its exact verified source.
function align(value,start,end){
  let at=0,from=start,to=end
  const lines=value.split('\n').map(line=>{
    const active=start===end && start===at
    const add=!line && !active?'':indent.slice(leading(line).length)
    if(at<=start) from+=add.length
    if(at<=end) to+=add.length
    at+=line.length+1
    return add+line
  })
  return {value:lines.join('\n'),from,to}
}

function edit(editor,text,from,to,caret=from+text.length){
  const value=editor.value.slice(0,from)+text+editor.value.slice(to)
  if(!fits(value)) notify('Shorten the function to fit the 4,096 byte limit.')
  else {
    insertText(editor,text,from,to,caret)
    editor.extensions.cursor.scrollIntoView()
  }
  return true
}

function newline(editor,e){
  if(e.isComposing || editor.options.readOnly) return false
  const [start,end]=editor.getSelection(), value=editor.value
  const head=before(value,start)
  const base=leading(head).padEnd(indent.length)
  // Prism's bracket tokens omit braces inside comments and string literals.
  const {brackets,pairs}=editor.extensions.matchBrackets
  const last=start-head.length+head.trimEnd().length
  const open=brackets.findIndex(b=>b[5] && b[2]===last)
  const next=brackets[pairs[open]]
  const split=next && next[1]>=end && /^ *$/.test(value.slice(end,next[1]))
  const line='\n'+base+(open===-1?'':indent)
  return edit(editor,line+(split?'\n'+base:''),start,split?next[1]:end,start+line.length)
}

// Use the nearest enclosing opener for a closing delimiter typed on its own
// line. Reuse an auto-inserted closer even if Enter left a blank line before it.
function closeBlock(editor,char,pos){
  const {value}=editor
  const head=before(value,pos)
  if(head.trim()) return false
  const {brackets,pairs}=editor.extensions.matchBrackets
  const index=brackets.findLastIndex((b,i)=>b[5] && b[2]<=pos &&
    (pairs[i]==null || brackets[pairs[i]][1]>=pos))
  const open=brackets[index], close=brackets[pairs[index]]
  if(!open || '([{'.indexOf(open[4])!==')]}'.indexOf(char)) return false
  if(close && value.slice(pos,close[1]).trim()) return false
  const margin=leading(before(value,open[1])).padEnd(indent.length)
  if(close?.[1]===pos && head===margin) return false
  return edit(editor,margin+char,pos-head.length,close?.[2]??pos)
}

function inLiteral(editor,pos){
  let at=0
  for(const token of editor.tokens){
    if(at>=pos) break
    at+=token.length
    if(at>=pos && (token.type==='comment' || token.type==='string'))
      return at>pos || token.content.startsWith('//')
  }
  return false
}

function indentBlock(text,margin){
  const lines=text.split('\n').map(s=>s.replace(/^\t+/,tabs=>indent.repeat(tabs.length)))
  const offset=Math.min(...lines.filter(s=>s.trim()).map(s=>leading(s).length))
  return lines.map(s=>s.trim()?margin+s.slice(offset):'').join('\n')
}

// Native paste into the middle of a statement should act like ordinary typing.
// For a whole block, rebase its relative indentation at the current line.
function paste(editor,event){
  if(editor.options.readOnly) return
  const raw=event.clipboardData?.getData('text/plain').replace(/\r\n?/g,'\n')
  if(!raw) return
  if(raw.length>4096){
    event.preventDefault()
    event.stopImmediatePropagation()
    return notify('Shorten the function to fit the 4,096 byte limit.')
  }
  const value=editor.value
  let [start,end]=editor.getSelection()
  let text=raw
  if(/^function\b/.test(raw.trimStart())){
    const match=/^function\s+executeCrossChain\s*\(\s*\)\s*\{([\s\S]*)\}$/.exec(raw.trim())
    event.preventDefault()
    event.stopImmediatePropagation()
    if(!match) return notify('Paste just the lines inside executeCrossChain().')
    text=match[1].replace(/^\n|\n$/g,'')
    // Keep an exact copy of our own source, including the starter's blank lines.
    if(/^(?:\t| ?\S)/m.test(text)) text=indentBlock(text,indent)
    start=0
    end=value.length
  }else if(!before(value,start).trim() && (raw.includes('\n') || /^[ \t]/.test(raw))){
    const levels=before(value,start).padEnd(indent.length)
    text=indentBlock(raw,levels)
    start-=before(value,start).length
  }else if(fits(value.slice(0,start)+text+value.slice(end))) return
  event.preventDefault()
  event.stopImmediatePropagation()
  edit(editor,text,start,end)
}

function insertCall(editor,text){
  const value=editor.value
  // Two clicks should insert two usable reads without shadowing a local.
  if(text.startsWith('uint256 n =')){
    const names=new Set(value.match(/\b[A-Za-z_$][\w$]*/g))
    let n='n'
    for(let i=2;names.has(n);i++) n='n'+i
    text=text.replace('uint256 n =','uint256 '+n+' =')
  }
  let [start,end]=editor.getSelection()
  if(start===end){
    const head=before(value,start)
    const last=endOfLine(value,start)
    const space=leading(head).padEnd(indent.length)
    if(head.trim()){
      start=end=last
      text='\n'+space+text
    }else{
      start-=head.length
      text=space+text
      if(value.slice(end,last).trim()) return edit(editor,text+'\n'+head,start,end,start+text.length)
    }
  }
  edit(editor,text,start,end)
}

export function createBodyEditor(onChange){
  const narrow=matchMedia('(max-width:540px)')
  const history=editHistory(150)
  const keys={...defaultKeymap, Enter:newline, '8+Enter':newline}
  const editor=createEditor($('#function-body'),{
    value:starterBody, language:'solidity', tabSize:indent.length, insertSpaces:true,
    wordWrap:narrow.matches, lineNumbers:!narrow.matches
  },cursorPosition(),matchBrackets(false),highlightBracketPairs(),
    editorCommands(keys,['""',"''",'()','[]','{}']),history)
  const code=editor.textarea
  code.id='function-code'
  code.setAttribute('autocorrect','off')
  code.setAttribute('aria-label','Body of executeCrossChain')
  code.setAttribute('aria-describedby','lock-hint editor-help code-tip code-message')
  narrow.onchange=()=>editor.setOptions({wordWrap:narrow.matches,lineNumbers:!narrow.matches})
  for(const [char,original] of Object.entries(editor.inputCommandMap)){
    editor.inputCommandMap[char]=(e,selection,value)=>{
      if(e.isComposing) return false
      const [start,end]=selection
      if(start===end){
        if(inLiteral(editor,start)) return char===value[start] && /['"]/.test(char) &&
          !setSelection(editor,start+1)
        if(')]}'.includes(char) && closeBlock(editor,char,start)) return true
      }
      return original(e,selection,value)
    }
  }

  const hasCode=()=>editor.tokens.some(t=>typeof t==='string'?Boolean(t.trim()):t.type!=='comment')
  const pristine=()=>code.value===starterBody || !code.value.trim()
  const lock=readOnly=>{
    if(code.readOnly===readOnly) return
    code.readOnly=readOnly
    editor.setOptions({readOnly})
  }
  function clampCaret(){
    const start=code.selectionStart
    if(start!==code.selectionEnd) return
    const at=lineStart(code.value,start)
    if(start<at+indent.length && code.value.startsWith(indent,at))
      code.setSelectionRange(at+indent.length,at+indent.length)
  }
  function position(){
    const [start,end,dir]=editor.getSelection()
    const pos=dir==='backward'?start:end
    const column=before(code.value,pos).length
    const row=code.value.slice(0,pos).split('\n').length+1
    $('#caret-position').textContent='Ln '+row+', Col '+(column+1)
    $('#last-line').textContent=String(editor.lines.length+1)
  }

  let restoring=false
  function replace(source,keepStatus=false){
    const value=bodyOf(source)
    restoring=keepStatus
    if(value===editor.value) onChange(keepStatus)
    else editor.setOptions({value})
    restoring=false
    setSelection(editor,value===starterBody?value.length:leading(value).length)
    history.clear()
    editor.container.scrollTo(0,0)
    position()
  }
  setSelection(editor,starterBody.length)
  history.clear()
  position()
  editor.on('selectionChange',position)
  editor.on('update',()=>onChange(restoring))
  code.addEventListener('selectionchange',()=>{clampCaret();position()},true)
  code.addEventListener('keyup',position)

  // Capture before the library records the edit. The text it highlights,
  // copies, stores for undo and passes to solc must always agree.
  code.addEventListener('input',e=>{
    if(e.isComposing) return
    const [start,end,dir]=editor.getSelection()
    const next=align(code.value,start,end)
    if(!fits(next.value)){
      code.value=editor.value
      code.setSelectionRange(Math.min(start,editor.value.length),Math.min(end,editor.value.length))
      notify('Shorten the function to fit the 4,096 byte limit.')
    }else if(code.value!==next.value){
      code.value=next.value
      code.setSelectionRange(next.from,next.to,dir)
    }
  },true)
  code.addEventListener('paste',e=>paste(editor,e),true)
  // Mobile keyboards often send an input event without an Enter keydown.
  code.addEventListener('beforeinput',e=>{
    if(!e.cancelable || e.isComposing || code.readOnly) return
    clampCaret()
    if(e.inputType==='insertLineBreak' || e.inputType==='insertParagraph'){
      e.preventDefault()
      e.stopImmediatePropagation()
      newline(editor,e)
    }
  },true)
  code.addEventListener('keydown',e=>{
    if(code.readOnly || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
    const [start,end]=editor.getSelection()
    if(start!==end) return
    const value=code.value, prefix=before(value,start)
    if(e.key==='Home'){
      const at=start-prefix.length
      const first=leading(value.slice(at)).length
      setSelection(editor,at+(prefix.length===first?Math.min(first,indent.length):first))
    }else if(e.key==='Backspace' && !prefix.trim() && prefix.length<=indent.length){
      if(start>prefix.length) edit(editor,'',start-prefix.length-1,start)
    }else if(e.key==='ArrowLeft' && prefix===indent){
      if(start>indent.length) setSelection(editor,start-indent.length-1)
    }else return
    e.preventDefault()
    e.stopImmediatePropagation()
    editor.extensions.cursor.scrollIntoView()
  },true)
  // Keep the first click on the starter from putting new code in the comment.
  let entering=false
  code.addEventListener('pointerdown',()=>{entering=!editor.focused && code.value===starterBody})
  code.addEventListener('click',()=>{
    if(entering && code.selectionStart===code.selectionEnd) setSelection(editor,starterBody.length)
    entering=false
  })
  $('.code-pad').onclick=e=>{
    if(e.target!==code && !editor.focused) code.focus({preventScroll:true})
  }
  const selectLine=line=>{
    const lines=code.value.split('\n')
    const index=Math.max(0,Math.min(lines.length-1,line-2))
    const start=lines.slice(0,index).join('\n').length+(index?1:0)
    code.focus()
    setSelection(editor,start,start+lines[index].length)
    editor.extensions.cursor.scrollIntoView()
  }
  return {code,replace,pristine,hasCode,lock,selectLine,insert:text=>insertCall(editor,text)}
}
