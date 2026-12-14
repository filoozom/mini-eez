// Only this subset of Prism Code Editor is shipped. Keep all site logic in dist/editor.mjs.
import 'prism-code-editor/layout.css'
import 'prism-code-editor/languages/solidity'
import 'prism-code-editor/prism/languages/solidity'

export {createEditor} from 'prism-code-editor'
export {languages} from 'prism-code-editor/prism'
export {defaultKeymap,editorCommands,editHistory} from 'prism-code-editor/commands'
export {cursorPosition} from 'prism-code-editor/cursor'
export {matchBrackets} from 'prism-code-editor/match-brackets'
export {highlightBracketPairs} from 'prism-code-editor/highlight-brackets'
export {insertText,setSelection} from 'prism-code-editor/utils'
