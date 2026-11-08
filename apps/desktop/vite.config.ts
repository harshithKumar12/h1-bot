import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

/**
 * The frozen contracts barrel re-exports `InMemoryPairing`, which imports
 * `node:crypto`. A browser renderer (dev server and packaged window) has no Node
 * built-ins, so that one specifier is mapped to a Web Crypto shim while Vite
 * bundles. Vitest leaves it alone: it runs under Node, where the real module
 * exists and the shells' scripts need `createHash` as well.
 */
const browserOnly = process.env.VITEST === undefined

const nodeCryptoShim = fileURLToPath(new URL('./src/renderer/dev/node-crypto.ts', import.meta.url))

export default defineConfig(({ command, mode }) => ({
  plugins: [react()],
  // The packaged app loads the renderer from disk, so assets must be relative.
  base: './',
  resolve: {
    alias: browserOnly
      ? {
          'node:crypto': fileURLToPath(new URL('./src/renderer/shims/node-crypto.ts', import.meta.url)),
        }
      : {},
  },
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true,
  },
  // `?preview=` fixtures are loaded by a plain browser in development. The
  // contracts mocks import `node:crypto`, which only the dev server remaps.
  resolve:
    command === 'serve' && mode !== 'test'
      ? { alias: [{ find: /^node:crypto$/, replacement: nodeCryptoShim }] }
      : undefined,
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
}))
