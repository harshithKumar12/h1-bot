/**
 * Public feedback and waitlist forms (S11), behind `VITE_FEEDBACK`.
 *
 * Off by default so a build that does not set the flag keeps exactly the site
 * it shipped before: no nav link, no landing section, and the two pages answer
 * as not found. The API has its own switch (`H1BOT_FEEDBACK_ENABLED`); the two
 * are enabled together.
 */

declare global {
  interface ImportMetaEnv {
    readonly VITE_FEEDBACK?: string
  }
}

function enabled(value: string | undefined): boolean {
  const flag = value?.trim().toLowerCase()
  return flag === '1' || flag === 'true' || flag === 'yes' || flag === 'on'
}

export const FEEDBACK_ENABLED = enabled(import.meta.env?.VITE_FEEDBACK)
