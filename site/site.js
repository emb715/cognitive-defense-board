// Copy buttons on code blocks, and a muted preview when the pointer rests on a video card.
for (const button of document.querySelectorAll('.code-copy')) {
  button.addEventListener('click', async () => {
    const code = button.dataset.copy ?? button.parentElement.querySelector('code').textContent
    await navigator.clipboard.writeText(code)
    button.textContent = 'Copied'
    setTimeout(() => (button.textContent = 'Copy'), 1200)
  })
}

const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
for (const thumb of reduced ? [] : document.querySelectorAll('.thumb[data-preview]')) {
  let video = null
  thumb.addEventListener('pointerenter', () => {
    video ??= Object.assign(document.createElement('video'), { src: thumb.dataset.preview, muted: true, loop: true, playsInline: true })
    video.currentTime = 6
    thumb.append(video)
    video.play().catch(() => {})
  })
  thumb.addEventListener('pointerleave', () => {
    video?.pause()
    video?.remove()
  })
}

// Highlight the section being read in the docs' table of contents.
const links = [...document.querySelectorAll('.toc a')]
if (links.length) {
  const byId = new Map(links.map(a => [a.hash.slice(1), a]))
  const observer = new IntersectionObserver(entries => {
    for (const e of entries) {
      if (!e.isIntersecting) continue
      for (const a of links) a.classList.toggle('is-active', a === byId.get(e.target.id))
    }
  }, { rootMargin: '0px 0px -70% 0px' })
  for (const id of byId.keys()) {
    const h = document.getElementById(id)
    if (h) observer.observe(h)
  }
}

// Chapters on a watch page jump the player to their time.
for (const button of document.querySelectorAll('[data-seek]')) {
  button.addEventListener('click', () => {
    const video = document.querySelector('.player video')
    video.currentTime = Number(button.dataset.seek)
    video.play().catch(() => {})
    video.scrollIntoView({ behavior: 'smooth', block: 'center' })
  })
}

// Sections fade in as they reach the screen.
const revealer = new IntersectionObserver(entries => {
  for (const e of entries) {
    if (!e.isIntersecting) continue
    e.target.classList.add('is-in')
    revealer.unobserve(e.target)
  }
}, { rootMargin: '0px 0px -12% 0px' })
for (const el of document.querySelectorAll('[data-reveal]')) revealer.observe(el)

