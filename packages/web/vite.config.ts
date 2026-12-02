import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Production is served by `cdb serve`, which writes the API token into index.html.
export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: true }
})
