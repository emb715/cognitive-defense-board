import { useRef, type RefObject } from 'react'
import { dark, light } from '../../core/src/design/tokens.ts'
import { useDismiss } from './Panels.tsx'

/**
 * How the app looks on this computer: light, dark or the system's choice, and, if picked, the board's
 * background and the accent colour. Kept in localStorage; the design tokens stay the defaults.
 */
export type Theme = 'system' | 'light' | 'dark'
export type Appearance = { theme: Theme; paper: string | null; accent: string | null }

export const DEFAULT_APPEARANCE: Appearance = { theme: 'system', paper: null, accent: null }
const KEY = 'cdb.appearance'
const HEX = /^#[0-9a-f]{6}$/i

export const PAPERS = ['#ffffff', '#f4f1ea', '#e8eef6', '#2b2b30', '#1d2433', '#0d0d0f']
export const ACCENTS = ['#2f6fed', '#0e9f6e', '#0891b2', '#d97706', '#e11d48', '#65a30d']

const color = (value: unknown) => (typeof value === 'string' && HEX.test(value) ? value.toLowerCase() : null)

export function loadAppearance(storage: Pick<Storage, 'getItem'> = localStorage): Appearance {
  try {
    const saved = JSON.parse(storage.getItem(KEY) ?? 'null') as Partial<Appearance> | null
    const theme = saved?.theme === 'light' || saved?.theme === 'dark' ? saved.theme : 'system'
    return { theme, paper: color(saved?.paper), accent: color(saved?.accent) }
  } catch {
    return DEFAULT_APPEARANCE
  }
}

export function saveAppearance(appearance: Appearance, storage: Pick<Storage, 'setItem'> = localStorage) {
  storage.setItem(KEY, JSON.stringify(appearance))
}

/** Relative luminance (WCAG) of a #rrggbb colour, 0 for black to 1 for white. */
export function luminance(hex: string) {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

/**
 * Black or white text for the colour. The pure WCAG crossover is 0.18; up to 0.22 white still reaches
 * 4.4:1 and reads as usual on a mid blue or green, so white wins there.
 */
export const inkOn = (hex: string) => (luminance(hex) > 0.22 ? '#111111' : '#ffffff')

/** The token overrides for an appearance; empty when it is all defaults. */
export function appearanceCss({ paper, accent }: Appearance) {
  const rules: string[] = []
  if (paper) {
    // The dot grid is the background shifted toward its opposite, so it shows on any colour.
    rules.push(`--paper: ${paper};`, `--paper-dot: color-mix(in srgb, ${paper}, ${inkOn(paper)} 16%);`)
  }
  if (accent) {
    rules.push(`--accent: ${accent};`, `--accent-ink: ${inkOn(accent)};`, `--accent-soft: color-mix(in srgb, ${accent} 12%, transparent);`)
  }
  return rules.length ? `:root, :root[data-theme] {\n  ${rules.join('\n  ')}\n}\n` : ''
}

/** Puts an appearance on the page: the theme on <html>, the overrides in a style element after the tokens. */
export function applyAppearance(appearance: Appearance, doc: Document = document) {
  const root = doc.documentElement
  if (appearance.theme === 'system') root.removeAttribute('data-theme')
  else root.dataset.theme = appearance.theme
  let style = doc.head.querySelector<HTMLStyleElement>('style[data-appearance]')
  if (!style) {
    style = doc.createElement('style')
    style.dataset.appearance = ''
    const tokens = doc.head.querySelector('style[data-tokens]')
    if (tokens) tokens.after(style)
    else doc.head.prepend(style)
  }
  style.textContent = appearanceCss(appearance)
}

function ColorRow({
  label,
  value,
  presets,
  fallback,
  onChange
}: {
  label: string
  value: string | null
  presets: string[]
  fallback: string
  onChange: (value: string | null) => void
}) {
  return (
    <div className="appearance-row">
      <span className="appearance-label">{label}</span>
      <div className="swatch-set" role="radiogroup" aria-label={label}>
        <button className="swatch swatch-default" role="radio" aria-checked={value === null} aria-label="Default" title="Default" style={{ background: fallback }} onClick={() => onChange(null)} />
        {presets.map(c => (
          <button key={c} className="swatch" role="radio" aria-checked={value === c} aria-label={c} title={c} style={{ background: c }} onClick={() => onChange(c)} />
        ))}
        <label className="swatch swatch-custom" title="Any colour" data-checked={value !== null && !presets.includes(value) ? '' : undefined} style={value && !presets.includes(value) ? { background: value } : undefined}>
          <input type="color" aria-label={`${label}: any colour`} value={value ?? '#888888'} onChange={e => onChange(e.target.value.toLowerCase())} />
        </label>
      </div>
    </div>
  )
}

/** The default for a token, shown half light and half dark. */
const both = (name: string) => `linear-gradient(135deg, ${light[name]} 50%, ${dark[name]} 50%)`
const isDefault = (a: Appearance) => a.theme === 'system' && !a.paper && !a.accent

/** Theme, board background and accent colour, from the top bar. */
export function AppearanceMenu({
  appearance,
  trigger,
  onChange,
  onClose
}: {
  appearance: Appearance
  trigger?: RefObject<HTMLElement | null>
  onChange: (appearance: Appearance) => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useDismiss(ref, trigger, onClose)
  const set = (patch: Partial<Appearance>) => onChange({ ...appearance, ...patch })
  return (
    <div className="menu appearance" ref={ref} role="dialog" aria-label="Appearance" style={{ top: 48, right: 12 }}>
      <div className="appearance-row">
        <span className="appearance-label">Theme</span>
        <div className="bar-group" role="radiogroup" aria-label="Theme">
          {(['system', 'light', 'dark'] as const).map(t => (
            <button key={t} className="btn" data-size="sm" role="radio" aria-checked={appearance.theme === t} aria-pressed={appearance.theme === t} onClick={() => set({ theme: t })}>
              {t === 'system' ? 'System' : t === 'light' ? 'Light' : 'Dark'}
            </button>
          ))}
        </div>
      </div>
      <ColorRow label="Board background" value={appearance.paper} presets={PAPERS} fallback={both('paper')} onChange={paper => set({ paper })} />
      <ColorRow label="Accent" value={appearance.accent} presets={ACCENTS} fallback={both('accent')} onChange={accent => set({ accent })} />
      <p className="appearance-note">Text on the board follows the theme: pick a light background for Light, a dark one for Dark.</p>
      <div className="menu-divider" />
      <button className="menu-item" onClick={() => onChange(DEFAULT_APPEARANCE)} disabled={isDefault(appearance)}>
        <span>Reset to the defaults</span>
      </button>
    </div>
  )
}
