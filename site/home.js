// The home page: a small working board, a tour video that follows the scroll, and reveals.
const stillMotion = matchMedia('(prefers-stillMotion-motion: reduce)').matches

// ---- Reveal on scroll.
const revealer = new IntersectionObserver(entries => {
  for (const e of entries) {
    if (!e.isIntersecting) continue
    e.target.classList.add('is-in')
    revealer.unobserve(e.target)
  }
}, { rootMargin: '0px 0px -12% 0px' })
for (const el of document.querySelectorAll('[data-reveal]')) revealer.observe(el)

// ---- The live board.
const board = document.querySelector('[data-live-board]')
if (board) liveBoard(board)

function liveBoard(board) {
  const canvas = board.querySelector('.lb-canvas')
  const svg = board.querySelector('.lb-edges')
  const cards = new Map([...board.querySelectorAll('.lb-card')].map(c => [c.dataset.card, c]))
  const home = new Map([...cards].map(([id, c]) => [id, { x: parseFloat(c.style.getPropertyValue('--x')), y: parseFloat(c.style.getPropertyValue('--y')) }]))
  const EDGES = [['short', 'how'], ['how', 'decision'], ['how', 'risk'], ['short', 'glossary']]
  const sources = JSON.parse(document.getElementById('lb-sources').textContent)

  // Edges: from the side of one card facing the other, as a soft curve.
  const paths = EDGES.map(([from, to]) => {
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    p.setAttribute('marker-end', 'url(#lb-arrow)')
    p.dataset.from = from
    p.dataset.to = to
    svg.append(p)
    return p
  })
  const anchor = (r, side) => ({
    left: [r.left, r.top + r.height / 2], right: [r.right, r.top + r.height / 2],
    top: [r.left + r.width / 2, r.top], bottom: [r.left + r.width / 2, r.bottom]
  })[side]
  function drawEdges() {
    const base = canvas.getBoundingClientRect()
    svg.setAttribute('viewBox', `0 0 ${base.width} ${base.height}`)
    for (const p of paths) {
      const a = cards.get(p.dataset.from).getBoundingClientRect()
      const b = cards.get(p.dataset.to).getBoundingClientRect()
      const dx = (b.left + b.width / 2) - (a.left + a.width / 2)
      const dy = (b.top + b.height / 2) - (a.top + a.height / 2)
      const across = Math.abs(dx) / (a.width + b.width) > Math.abs(dy) / (a.height + b.height)
      const [s1, s2] = across ? (dx > 0 ? ['right', 'left'] : ['left', 'right']) : (dy > 0 ? ['bottom', 'top'] : ['top', 'bottom'])
      const [x1, y1] = anchor(a, s1)
      const [x2, y2] = anchor(b, s2)
      const k = across ? Math.abs(x2 - x1) / 2 : Math.abs(y2 - y1) / 2
      const c1 = across ? [x1 + Math.sign(dx) * k, y1] : [x1, y1 + Math.sign(dy) * k]
      const c2 = across ? [x2 - Math.sign(dx) * k, y2] : [x2, y2 - Math.sign(dy) * k]
      const o = (x, y) => `${(x - base.left).toFixed(1)} ${(y - base.top).toFixed(1)}`
      p.setAttribute('d', `M${o(x1, y1)} C${o(...c1)} ${o(...c2)} ${o(x2, y2)}`)
    }
  }
  new ResizeObserver(drawEdges).observe(canvas)
  addEventListener('load', drawEdges)
  document.fonts?.ready.then(drawEdges)

  // Dragging a card by any part that isn't a button.
  for (const card of cards.values()) {
    card.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.target.closest('button, a, textarea')) return
      if (getComputedStyle(card).position !== 'absolute') return // stacked on a phone
      const base = canvas.getBoundingClientRect()
      const start = { x: e.clientX, y: e.clientY, cx: parseFloat(card.style.getPropertyValue('--x')), cy: parseFloat(card.style.getPropertyValue('--y')) }
      card.setPointerCapture(e.pointerId)
      card.classList.add('is-dragging')
      board.classList.add('was-touched')
      hidePopover()
      const move = ev => {
        const maxX = 100 - (card.offsetWidth / base.width) * 100
        const maxY = 100 - (card.offsetHeight / base.height) * 100
        const x = Math.min(maxX, Math.max(0, start.cx + ((ev.clientX - start.x) / base.width) * 100))
        const y = Math.min(maxY, Math.max(0, start.cy + ((ev.clientY - start.y) / base.height) * 100))
        card.style.setProperty('--x', `${x}%`)
        card.style.setProperty('--y', `${y}%`)
        drawEdges()
      }
      const up = () => {
        card.classList.remove('is-dragging')
        card.removeEventListener('pointermove', move)
        card.removeEventListener('pointerup', up)
        card.removeEventListener('pointercancel', up)
      }
      card.addEventListener('pointermove', move)
      card.addEventListener('pointerup', up)
      card.addEventListener('pointercancel', up)
    })
  }

  // Tidy: every card glides back to where it started.
  board.querySelector('[data-action="tidy"]').addEventListener('click', () => {
    board.classList.add('is-tidying')
    for (const [id, c] of cards) {
      c.style.setProperty('--x', `${home.get(id).x}%`)
      c.style.setProperty('--y', `${home.get(id).y}%`)
    }
    const started = performance.now()
    const follow = now => { drawEdges(); if (now - started < 650) requestAnimationFrame(follow); else board.classList.remove('is-tidying') }
    requestAnimationFrame(follow)
  })

  // A source opens the lines it cites.
  const pop = board.querySelector('.lb-popover')
  let popFor = null
  function showPopover(button) {
    if (board.classList.contains('is-testing')) return
    const s = sources[button.dataset.source]
    if (!s) return
    popFor = button
    pop.querySelector('.lb-pop-where').textContent = s.line ? `${s.where} · line ${s.line}` : s.where
    pop.querySelector('pre').textContent = s.code
    pop.hidden = false
    const base = canvas.getBoundingClientRect()
    const r = button.getBoundingClientRect()
    const w = pop.offsetWidth
    const h = pop.offsetHeight
    let x = r.left - base.left
    x = Math.max(8, Math.min(base.width - w - 8, x))
    let y = r.bottom - base.top + 8
    if (y + h > base.height - 8) y = r.top - base.top - h - 8
    pop.style.transform = `translate(${x}px, ${Math.max(8, y)}px)`
    requestAnimationFrame(() => pop.classList.add('is-open'))
  }
  function hidePopover() {
    popFor = null
    pop.classList.remove('is-open')
    pop.hidden = true
  }
  for (const b of board.querySelectorAll('.lb-cite')) {
    b.addEventListener('pointerenter', () => showPopover(b))
    b.addEventListener('focus', () => showPopover(b))
    b.addEventListener('click', () => (popFor === b ? hidePopover() : showPopover(b)))
    b.addEventListener('pointerleave', hidePopover)
    b.addEventListener('blur', hidePopover)
  }

  // Test yourself: the cards close, one question opens, a keyword check grades it.
  const testButton = board.querySelector('[data-action="test"]')
  const quiz = board.querySelector('.lb-quiz')
  const answer = quiz.querySelector('textarea')
  const grade = quiz.querySelector('.lb-grade')
  function setTesting(on) {
    board.classList.toggle('is-testing', on)
    testButton.setAttribute('aria-pressed', String(on))
    testButton.textContent = on ? 'Stop testing' : 'Test yourself'
    quiz.hidden = !on
    hidePopover()
    if (on) {
      grade.replaceChildren()
      answer.value = ''
      setTimeout(() => answer.focus({ preventScroll: true }), 250)
    }
  }
  testButton.addEventListener('click', () => setTesting(!board.classList.contains('is-testing')))

  const POINTS = [
    { said: /state|conflict|already|order.?s|window|refunded|not paid/i, point: 'A refusal conflicts with the order’s state' },
    { said: /well.?formed|valid|syntax|unprocessable|input|body|payload|nothing wrong/i, point: 'The request itself is well formed, so 422 doesn’t fit' },
    { said: /reason|why|RefundBlock|body|tell/i, point: 'The reason travels in the response body' }
  ]
  function showGrade(text) {
    const covered = POINTS.filter(p => p.said.test(text))
    const missed = POINTS.filter(p => !covered.includes(p))
    const [label, tone] = covered.length === 3 ? ['Can defend', 'ok'] : covered.length === 2 ? ['Mostly there', 'ok'] : covered.length === 1 ? ['Shaky', 'warn'] : ['Can’t explain yet', 'bad']
    const list = (title, items) => items.length ? `<p class="lb-grade-h">${title}</p><ul>${items.map(i => `<li>${i.point}</li>`).join('')}</ul>` : ''
    grade.innerHTML = `<p class="lb-grade-label" data-tone="${tone}">${label} · ${Math.round((covered.length / 3) * 100)}%</p>${list('You covered', covered)}${list('You missed', missed)}`
    grade.classList.remove('is-in')
    void grade.offsetWidth
    grade.classList.add('is-in')
  }
  quiz.addEventListener('submit', e => {
    e.preventDefault()
    if (answer.value.trim()) showGrade(answer.value)
    else answer.focus()
  })
  quiz.querySelector('[data-action="giveup"]').addEventListener('click', () => showGrade(''))

  // The board assembles once it is on screen.
  if (stillMotion) board.classList.add('is-live')
  else new IntersectionObserver(([e], o) => {
    if (!e.isIntersecting) return
    board.classList.add('is-live')
    o.disconnect()
  }, { threshold: 0.3 }).observe(board)
}

// ---- The scroll story: the tour plays the chapter you're reading.
const story = document.querySelector('.story')
if (story) scrollStory(story)

function scrollStory(story) {
  const video = story.querySelector('.story-video')
  const steps = [...story.querySelectorAll('.story-step')]
  const segs = [...story.querySelectorAll('.story-seg')]
  const sound = story.querySelector('.story-sound')
  const span = steps.map(s => ({ at: Number(s.dataset.at), until: Number(s.dataset.until) || Infinity }))
  let active = -1
  let visible = false

  function activate(i) {
    if (i === active) return
    active = i
    steps.forEach((s, j) => s.classList.toggle('is-active', j === i))
    segs.forEach((s, j) => { s.classList.toggle('is-active', j === i); s.classList.toggle('is-done', j < i) })
    story.style.setProperty('--chapter', i)
    if (!video.readyState) video.preload = 'auto'
    video.currentTime = span[i].at
    if (visible && !stillMotion) video.play().catch(() => {})
  }

  // The step nearest the middle of the screen is the one playing.
  const stepObserver = new IntersectionObserver(entries => {
    for (const e of entries) if (e.isIntersecting) activate(steps.indexOf(e.target))
  }, { rootMargin: '-45% 0px -45% 0px' })
  for (const s of steps) stepObserver.observe(s)

  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting
    if (!visible) video.pause()
    else if (active >= 0 && !stillMotion) video.play().catch(() => {})
  }, { threshold: 0.25 }).observe(story.querySelector('.story-stage'))

  // Each chapter loops on itself until you scroll on.
  video.addEventListener('timeupdate', () => {
    if (active < 0) return
    const { at, until } = span[active]
    if (video.currentTime >= until - 0.15 || video.currentTime < at - 1) video.currentTime = at
    const fill = Math.min(1, Math.max(0, (video.currentTime - at) / ((Number.isFinite(until) ? until : video.duration) - at)))
    segs[active].style.setProperty('--fill', fill.toFixed(3))
  })

  for (const [i, seg] of segs.entries()) {
    seg.addEventListener('click', () => steps[i].scrollIntoView({ behavior: stillMotion ? 'auto' : 'smooth', block: 'center' }))
  }

  sound.addEventListener('click', () => {
    video.muted = !video.muted
    sound.setAttribute('aria-pressed', String(!video.muted))
    sound.textContent = video.muted ? 'Sound off' : 'Sound on'
    if (!video.muted) video.play().catch(() => {})
  })
}

// ---- The hero board leans back as you scroll past it.
const hero = document.querySelector('.hero2')
if (hero && !stillMotion) {
  let ticking = false
  addEventListener('scroll', () => {
    if (ticking) return
    ticking = true
    requestAnimationFrame(() => {
      const p = Math.min(1, Math.max(0, scrollY / (hero.offsetHeight * 0.9)))
      hero.style.setProperty('--leave', p.toFixed(3))
      ticking = false
    })
  }, { passive: true })
}
