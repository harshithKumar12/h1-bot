/**
 * PGlite is a devDependency of `apps/api` (its store tests run Postgres in
 * WASM); the repo root has no hoisted link, so QA imports the installed copy
 * directly. QA already reaches into package sources by relative path.
 */
export { PGlite } from '../../apps/api/node_modules/@electric-sql/pglite/dist/index.js'
