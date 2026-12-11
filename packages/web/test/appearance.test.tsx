import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, test } from 'vitest'
import {
  AppearanceMenu,
  appearanceCss,
  applyAppearance,
  DEFAULT_APPEARANCE,
  inkOn,
  loadAppearance,
  saveAppearance,
  type Appearance
} from '../src/appearance.tsx'

afterEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  document.head.querySelectorAll('style[data-appearance]').forEach(s => s.remove())
})

describe('appearance', () => {
  test('defaults change nothing', () => {
    expect(loadAppearance()).toEqual(DEFAULT_APPEARANCE)
    expect(appearanceCss(DEFAULT_APPEARANCE)).toBe('')
  })

  test('is kept, and a bad saved value falls back to the defaults', () => {
    saveAppearance({ theme: 'dark', paper: '#1D2433', accent: '#2f6fed' })
    expect(loadAppearance()).toEqual({ theme: 'dark', paper: '#1d2433', accent: '#2f6fed' })
    localStorage.setItem('cdb.appearance', JSON.stringify({ theme: 'neon', paper: 'red', accent: 'url(x)' }))
    expect(loadAppearance()).toEqual(DEFAULT_APPEARANCE)
    localStorage.setItem('cdb.appearance', '{not json')
    expect(loadAppearance()).toEqual(DEFAULT_APPEARANCE)
  })

  test('text on the accent is whichever of black or white reads better', () => {
    expect(inkOn('#ffffff')).toBe('#111111')
    expect(inkOn('#fdeb8b')).toBe('#111111')
    expect(inkOn('#1d2433')).toBe('#ffffff')
    expect(inkOn('#2f6fed')).toBe('#ffffff')
  })

  test('a background and an accent override the tokens, in either theme', () => {
    const css = appearanceCss({ theme: 'system', paper: '#1d2433', accent: '#0e9f6e' })
    expect(css).toContain(':root, :root[data-theme]')
    expect(css).toContain('--paper: #1d2433;')
    expect(css).toContain('--paper-dot: color-mix(in srgb, #1d2433, #ffffff 16%);')
    expect(css).toContain('--accent: #0e9f6e;')
    expect(css).toContain('--accent-ink: #111111;')
  })

  test('applying sets the theme on <html> and the overrides after the tokens', () => {
    const tokens = document.createElement('style')
    tokens.dataset.tokens = ''
    document.head.append(tokens)
    applyAppearance({ theme: 'light', paper: null, accent: '#e11d48' })
    expect(document.documentElement.dataset.theme).toBe('light')
    const style = document.head.querySelector('style[data-appearance]')!
    expect(tokens.nextElementSibling).toBe(style)
    expect(style.textContent).toContain('--accent: #e11d48;')
    applyAppearance(DEFAULT_APPEARANCE)
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
    expect(document.head.querySelectorAll('style[data-appearance]')).toHaveLength(1)
    expect(style.textContent).toBe('')
    tokens.remove()
  })

  test('the menu picks a theme, a background, an accent, and resets', () => {
    function Host() {
      const [a, setA] = useState<Appearance>(DEFAULT_APPEARANCE)
      return (
        <>
          <output data-testid="value">{JSON.stringify(a)}</output>
          <AppearanceMenu appearance={a} onChange={setA} onClose={() => {}} />
        </>
      )
    }
    render(<Host />)
    const value = () => JSON.parse(screen.getByTestId('value').textContent!) as Appearance
    expect(screen.getByRole('button', { name: 'Reset to the defaults' })).toHaveProperty('disabled', true)

    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }))
    fireEvent.click(screen.getByRole('radiogroup', { name: 'Board background' }).querySelector('[aria-label="#1d2433"]')!)
    fireEvent.change(screen.getByLabelText('Accent: any colour'), { target: { value: '#123ABC' } })
    expect(value()).toEqual({ theme: 'dark', paper: '#1d2433', accent: '#123abc' })
    expect(screen.getByRole('radio', { name: 'Dark' }).getAttribute('aria-checked')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: 'Reset to the defaults' }))
    expect(value()).toEqual(DEFAULT_APPEARANCE)
  })
})
