import { defineConfig } from 'vite'

// The site is a static build: hash routes need no server rewrites, so it can be
// hosted anywhere (S9 owns release hosting).
export default defineConfig({
  base: './',
  esbuild: {
    jsx: 'automatic',
  },
  build: {
    target: 'es2020',
    outDir: 'dist',
    assetsDir: 'assets',
  },
  server: {
    port: 5173,
  },
})
