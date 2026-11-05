// The release scripts are plain Node ESM (`.mjs`) executed by CI and by hand,
// not part of the TypeScript build. Tests import them, so declare the extension
// as untyped rather than teaching the compiler about Node-only code.
declare module '*.mjs'
