/**
 * The design tokens: the one place colour, type, space, radius and shadow are decided.
 * Everything drawn uses these, by name:
 *
 *   - the app (packages/web/src/main.tsx puts TOKENS_CSS in the page before its stylesheet),
 *   - the docs site (site/build.ts writes it to tokens.css),
 *   - the HTML the board exports and the brief (export.ts, defense/brief.ts).
 *
 * The look: neutral greys, one orange accent, black-or-white primary buttons, thin borders.
 * Light and dark are the same names with different values; nothing else changes between them.
 * Change a value here and every surface follows. Add a token only for a new job, with a line below.
 */

type Scheme = Record<string, string>

/** Values that are the same in light and dark. */
export const shared: Scheme = {
  font: "'Geist', 'Inter', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif",
  'font-mono': "'Geist Mono', ui-monospace, 'SF Mono', Menlo, monospace",
  'font-hand': "'Segoe Print', 'Bradley Hand', 'Marker Felt', ui-rounded, var(--font)",
  'text-xs': '11px',
  'text-sm': '13px',
  'text-md': '15px',
  'text-lg': '22px',
  'text-xl': '36px',
  's-1': '4px',
  's-2': '8px',
  's-3': '12px',
  's-4': '16px',
  's-5': '24px',
  's-6': '32px',
  's-7': '48px',
  's-8': '80px',
  'r-sm': '6px',
  'r-md': '10px',
  'r-lg': '16px',
  // Sticky notes keep their paper colours in the dark, as paper does. Their names are stored on boards.
  'note-yellow': '#fdeb8b',
  'note-peach': '#ffcfa8',
  'note-pink': '#f9c4d8',
  'note-green': '#c7eab1',
  'note-blue': '#bfdcf7',
  'note-purple': '#ddd0f6',
  'note-ink': '#26231b',
  ring: '0 0 0 2px var(--accent)'
}

/**
 * ink, ink-2, ink-3   text: main, secondary, faint
 * paper, paper-dot    the canvas and its dot grid; the page behind everything
 * surface, surface-2  things on the page (cards, panels, menus) and their raised or hovered state
 * line, line-strong   borders: quiet, and for controls or hover
 * accent, accent-ink  the orange: selection, focus, highlights, pins, the active tab; text on it
 * accent-soft         a wash of the accent behind something highlighted
 * primary, primary-ink the main button: ink on paper, inverted
 * danger, ok, warn    can't explain / defended / shaky, errors, removed and added lines
 * lane-*              who or what a piece of evidence came from
 * shadow-1, shadow-2  resting and floating
 */
export const light: Scheme = {
  ink: '#171717',
  'ink-2': '#525252',
  'ink-3': '#8f8f8f',
  paper: '#fafafa',
  'paper-dot': '#dedede',
  surface: '#ffffff',
  'surface-2': '#f3f3f3',
  line: '#e6e6e6',
  'line-strong': '#d4d4d4',
  accent: '#d4570d',
  'accent-ink': '#ffffff',
  'accent-soft': 'rgb(247 107 21 / 0.10)',
  primary: '#171717',
  'primary-ink': '#ffffff',
  danger: '#d1242f',
  ok: '#1a7f37',
  warn: '#9a6700',
  'lane-claude': '#c8643f',
  'lane-transcript': '#c4336e',
  'lane-git': '#1a7f37',
  'lane-github': '#0b6bcb',
  'lane-plan': '#0f7f72',
  'shadow-1': '0 1px 2px rgb(0 0 0 / 0.05), 0 0 0 1px rgb(0 0 0 / 0.03)',
  'shadow-2': '0 12px 32px -8px rgb(0 0 0 / 0.16), 0 0 0 1px rgb(0 0 0 / 0.04)'
}

export const dark: Scheme = {
  ink: '#ededed',
  'ink-2': '#a1a1a1',
  'ink-3': '#707070',
  paper: '#1c1c1f',
  'paper-dot': '#34343a',
  surface: '#252528',
  'surface-2': '#2f2f33',
  line: '#36363a',
  'line-strong': '#4a4a4f',
  accent: '#ff7b2b',
  'accent-ink': '#111111',
  'accent-soft': 'rgb(255 123 43 / 0.12)',
  primary: '#ededed',
  'primary-ink': '#111111',
  danger: '#ff6166',
  ok: '#3fb950',
  warn: '#e3b341',
  'lane-claude': '#e8936f',
  'lane-transcript': '#f06ba0',
  'lane-git': '#3fb950',
  'lane-github': '#52a8ff',
  'lane-plan': '#2ec4b0',
  'shadow-1': '0 1px 2px rgb(0 0 0 / 0.5)',
  'shadow-2': '0 16px 40px -8px rgb(0 0 0 / 0.7), 0 0 0 1px rgb(255 255 255 / 0.04)'
}

const block = (scheme: Scheme, indent: string) =>
  Object.entries(scheme).map(([name, value]) => `${indent}--${name}: ${value};`).join('\n')

/**
 * The tokens as CSS custom properties. They follow the system's light or dark setting, unless the page
 * sets data-theme="light" or "dark" on <html> (the app's Appearance menu, the docs site).
 */
export const TOKENS_CSS = `:root {
  color-scheme: light dark;
${block(shared, '  ')}
${block(light, '  ')}
}
@media (prefers-color-scheme: dark) {
  :root {
${block(dark, '    ')}
  }
}
:root[data-theme='light'] {
  color-scheme: light;
${block(light, '  ')}
}
:root[data-theme='dark'] {
  color-scheme: dark;
${block(dark, '  ')}
}
`
