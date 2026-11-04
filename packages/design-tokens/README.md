# @h1bot/design-tokens

Owner: **S0 (extraction)**; consumed by **S1 (web)** and **S3 (desktop UI)**.

Design tokens mirrored from `docs/design.md`. The written spec is authoritative;
this package is its machine-readable copy.

- `src/tokens.ts` — typed token object (`colors`, `typography`, `radii`, `spacing`, `glass`, `breakpoints`).
- `src/tokens.css` — the same tokens as CSS custom properties (`:root { --sky: … }`).

Import in React:

```ts
import { colors, spacing } from '@h1bot/design-tokens'
import '@h1bot/design-tokens/css'
```

Do not redefine these values in app code; if the spec changes, S0 updates this
package.
