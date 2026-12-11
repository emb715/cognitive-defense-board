import '@xyflow/react/dist/style.css'
import './styles.css'
import { TOKENS_CSS } from '../../core/src/design/tokens.ts'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { applyAppearance, loadAppearance } from './appearance.tsx'

// The design tokens, shared with the docs site and exported pages, ahead of every stylesheet.
const tokens = document.createElement('style')
tokens.dataset.tokens = ''
tokens.textContent = TOKENS_CSS
document.head.prepend(tokens)
// This computer's theme, board background and accent, before the first paint.
applyAppearance(loadAppearance())

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
