import {$$} from './ui.mjs'
import {setupArchitecture} from './architecture.mjs'

function current(selector, active) {
  for (const a of $$(selector)) {
    if (a.hash === '#' + active) a.setAttribute('aria-current','page')
    else a.removeAttribute('aria-current')
  }
}
function navigate() {
  const page = location.hash === '#architecture' ? 'architecture' : 'overview'
  current('nav a',page)
  if (page === 'overview' && location.hash !== '#content') window.scrollTo(0,0)
}
setupArchitecture()
window.addEventListener('hashchange', navigate)
navigate()
