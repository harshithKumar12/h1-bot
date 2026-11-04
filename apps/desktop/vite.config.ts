import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  // The packaged app loads the renderer from disk, so assets must be relative.
  base: './',
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true,
  },
  server: {
    port: 5273,
    strictPort: true,
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./test/setup.ts'],
    include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
    css: false,
    // jsdom environment creation is slow on modest hardware; a capped pool keeps
    // parallel workers from starving each other into 5s timeouts.
    pool: 'threads',
    maxWorkers: 2,
    testTimeout: 15000,
    hookTimeout: 15000,
  },
})
