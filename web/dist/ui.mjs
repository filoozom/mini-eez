export const $ = selector => document.querySelector(selector)
export const $$ = selector => [...document.querySelectorAll(selector)]
export const node = (tag, cls, text) => {
  const el = document.createElement(tag)
  if (cls) el.className = cls
  if (text !== undefined) el.textContent = text
  return el
}

export const unit = 10n ** 18n
export function amount(str) {
  const parts = /^(\d{1,7})(?:\.(\d{0,18}))?$/.exec(str.trim().replace(/^\./, '0.'))
  return parts && BigInt(parts[1]) * unit + BigInt((parts[2] || '').padEnd(18, '0'))
}

export function format(value, digits = 6) {
  const n = BigInt(value)
  const fraction = String(n % unit).padStart(18, '0').slice(0, digits).replace(/0+$/, '')
  if (n && n < 10n ** BigInt(18 - digits)) return '<0.' + '0'.repeat(digits - 1) + '1'
  return String(n / unit) + (fraction ? '.' + fraction : '')
}

export function quote(n, pool) {
  const taxed = n * 997n
  return taxed * BigInt(pool.b) / (BigInt(pool.a) * 1000n + taxed)
}

export const short = hash => hash ? hash.slice(0, 7) + '…' + hash.slice(-5) : '—'
export const numbered = n => Number(n).toLocaleString('en-US')
export const show = (el, visible) => { el.hidden = !visible }
export const press = (selector, property, selected) => {
  for (const el of $$(selector)) el.setAttribute('aria-pressed', String(el.dataset[property] === selected))
}

const lines = {
  vault: 'M3 9 12 4l9 5H3Zm2 3v5m5-5v5m4-5v5m5-5v5M3 20h18',
  approve: 'M12 3 4 6v5q0 6 8 10 8-4 8-10V6ZM8.5 11.5l2.4 2.4 4.7-5',
  pool: 'M3 8c0-5.3 18-5.3 18 0S3 13.3 3 8v8c0 5.3 18 5.3 18 0V8M3 12c0 5.3 18 5.3 18 0',
  unlock: 'M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2Zm1 0V7a5 5 0 0 1 10 0M12 14v3',
  ledger: 'M12 3 2 8l10 5 10-5ZM2 12l10 5 10-5M2 16l10 5 10-5',
  read: 'M4 4h12v5M4 4v16h8M7 8h6M7 12h2m10 3a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm-1 3 3 3',
  burn: 'M2.5 12a9.5 9.5 0 1 1 19 0 9.5 9.5 0 1 1-19 0ZM8 12h8',
  mint: 'M2.5 12a9.5 9.5 0 1 1 19 0 9.5 9.5 0 1 1-19 0ZM8 12h8m-4-4v8',
  done: 'M4 12l5 5L20 6',
  copy: 'M9 9h12v12H9zM4 15H3V3h12v1'
}
export function icon(name, size = 28) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('width', size)
  svg.setAttribute('height', size)
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', lines[name])
  svg.append(path)
  return svg
}
let timeout
export function notify(message) {
  const el = $('#toast')
  clearTimeout(timeout)
  el.textContent = message
  show(el, true)
  timeout = setTimeout(() => show(el, false), 3000)
}
export function copyButton(el, value, label, caption=short(value)) {
  el.title = value
  el.disabled = false
  el.replaceChildren(caption, icon('copy', 15))
  el.setAttribute('aria-label', 'Copy ' + label + ' ' + value)
  el.onclick = async () => {
    try {
      await navigator.clipboard.writeText(value)
      notify(label + ' copied')
    } catch { notify(value) }
  }
  return el
}
