/**
 * The mark: a pair of braces closed around one orange point, the idea held with the code shut.
 * One source for the site's header, the site's favicon and the app's tab icon.
 */
import { dark } from './tokens.ts'

const BRACES = 'M8 4.5H6.5a2 2 0 0 0-2 2v3.2c0 1-.6 1.8-1.5 2.3.9.5 1.5 1.3 1.5 2.3v3.2a2 2 0 0 0 2 2H8M16 4.5h1.5a2 2 0 0 1 2 2v3.2c0 1 .6 1.8 1.5 2.3-.9.5-1.5 1.3-1.5 2.3v3.2a2 2 0 0 1-2 2H16'

/** Inline mark: braces in the text colour, the point in the page's accent. */
export function logoSvg(size = 22): string {
  return `<svg class="logo" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" aria-hidden="true"><path d="${BRACES}" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><circle cx="12" cy="12" r="2.4" fill="var(--accent-light, var(--accent))"/></svg>`
}

/** A standalone icon for browser tabs: a dark tile, heavier strokes so it reads at 16px. */
export const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><rect width="24" height="24" rx="6" fill="${dark.paper}"/><g transform="translate(2.4 2.4) scale(0.8)"><path d="${BRACES}" stroke="${dark.ink}" stroke-width="2.4" stroke-linecap="round"/><circle cx="12" cy="12" r="3.1" fill="${dark.accent}"/></g></svg>`

export const FAVICON_DATA_URL = `data:image/svg+xml,${encodeURIComponent(FAVICON_SVG)}`
