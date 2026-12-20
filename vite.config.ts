import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  base: '/koshalaya/',
  plugins: [react(), tailwindcss()],
  // dist/.vite/manifest.json: the chunk graph scripts/check-bundle-size.mjs
  // reads to find what the first page load downloads.
  build: { manifest: true },
})
