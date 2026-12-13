import {$, $$, show} from './ui.mjs'
import {setupArchitecture} from './architecture.mjs'
import {explorer, loadingExplorer} from './explorer.mjs'

let sample, view = 0
function current(selector, active) {
  for (const a of $$(selector)) {
    if (a.hash === '#' + active) a.setAttribute('aria-current','page')
    else a.removeAttribute('aria-current')
  }
}
function failure(error) {
  $('#failure p').textContent = error.message
  show($('#failure'),true)
}
async function navigate() {
  const request = ++view
  const parts = location.hash.slice(1).split('/')
  const [route, number] = parts
  const page = route === 'example' ? 'example' : route === 'architecture' ? 'architecture' : 'overview'
  show($('#activity'),page === 'example')
  show($('#home'),page !== 'example')
  current('nav a',page)
  document.title = 'EEZ Mini · ' + ({swap:'Swap tokens',activity:'Activity',example:'Recorded run',architecture:'Architecture',overview:'Synchronous rollup'})[page]
  if (page === 'architecture') $('#architecture').scrollIntoView()
  else if (route !== 'content') window.scrollTo(0,0)
  show($('#failure'), false)
  if (page === 'example' || page === 'activity') loadingExplorer()
  if (page === 'example') {
    try {
      if (!sample) {
        const response = await fetch('./example.json')
        if (!response.ok) throw new Error('Unable to open the recorded run.')
        sample = await response.json()
      }
      if (request === view) explorer(sample,true,Number(number))
    } catch (e) { if (request === view) failure(e) }
  }
}
$('#retry').onclick = navigate
setupArchitecture()
window.addEventListener('hashchange', navigate)
navigate()
