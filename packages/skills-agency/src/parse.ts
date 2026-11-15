import { createHash } from 'node:crypto'
import type {
  ExampleDocument,
  RoleAgent,
  RoleSkill,
  RoleToolNeed,
  ToolNeed,
} from './types.js'

/** A vendored file that does not match the shape the catalog promises. */
export class CatalogParseError extends Error {
  readonly file: string

  constructor(file: string, message: string) {
    super(`${file}: ${message}`)
    this.name = 'CatalogParseError'
    this.file = file
  }
}

export interface ParsedMarkdown {
  readonly data: Readonly<Record<string, string>>
  readonly body: string
  readonly hasFrontMatter: boolean
}

export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function normalise(raw: string): string {
  return raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

function unquote(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length >= 2) {
    const first = trimmed[0]
    const last = trimmed[trimmed.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1)
    }
  }
  return trimmed
}

/** Split YAML-ish front matter (`key: value` lines) from the prompt body. */
export function parseMarkdown(raw: string, file: string): ParsedMarkdown {
  const text = normalise(raw)
  if (!text.startsWith('---\n') && text !== '---') {
    return { data: {}, body: text, hasFrontMatter: false }
  }
  const lines = text.split('\n')
  const close = lines.indexOf('---', 1)
  if (close === -1) {
    throw new CatalogParseError(file, 'front matter opens with --- but never closes')
  }
  const data: Record<string, string> = {}
  for (let index = 1; index < close; index += 1) {
    const line = lines[index] ?? ''
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue
    const separator = line.indexOf(':')
    if (separator <= 0) {
      throw new CatalogParseError(file, `front matter line ${index + 1} is not key: value`)
    }
    const key = line.slice(0, separator).trim()
    if (!/^[A-Za-z0-9_-]+$/.test(key)) {
      throw new CatalogParseError(file, `front matter key "${key}" is not a simple name`)
    }
    data[key] = unquote(line.slice(separator + 1))
  }
  const body = lines.slice(close + 1).join('\n').replace(/^\n+/, '')
  return { data, body, hasFrontMatter: true }
}

/** Remove markdown decoration and collapse whitespace for catalog fields. */
export function cleanLine(line: string): string {
  return line
    .replace(/^[\s>*+-]+/, '')
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function cleanHeading(heading: string): string {
  return heading
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/^Your\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const NOT_A_SKILL = /identity|memory|communication|success metric|learning/i

/** H2 sections become skills; their first bullets become the skill items. */
export function extractSkills(body: string): readonly RoleSkill[] {
  const skills: RoleSkill[] = []
  let current: { title: string; items: string[] } | null = null

  const flush = (): void => {
    if (current === null) return
    if (current.items.length > 0) {
      skills.push({ title: current.title, items: Object.freeze(current.items.slice(0, 8)) })
    }
    current = null
  }

  for (const line of body.split('\n')) {
    if (line.startsWith('## ')) {
      flush()
      const title = cleanHeading(line.slice(3))
      if (title !== '' && !NOT_A_SKILL.test(title)) current = { title, items: [] }
      continue
    }
    if (current !== null) {
      const bullet = /^\s*[-*]\s+(.*)$/.exec(line)
      if (bullet !== null) {
        const item = cleanLine(bullet[1] ?? '')
        if (item !== '' && item.length <= 240) current.items.push(item)
      }
    }
  }
  flush()
  return Object.freeze(skills)
}

const NEED_PATTERNS: Readonly<Record<ToolNeed, RegExp>> = Object.freeze({
  workspace_read:
    /\b(read|review|inspect|audit|analy[sz]e|diagnos|debug|trace|scan|explore|onboard|understand|research|compare)\w*/i,
  workspace_write:
    /\b(write|edit|implement|refactor|create|build|patch|migrate|scaffold|draft|document|code)\w*/i,
  shell:
    /\b(shell|bash|command line|terminal|cli|script|git|ci\/cd|npm|pnpm|bun|yarn|docker|kubectl|deploy)\b/i,
  network:
    /\b(api|endpoint|http|https|webhook|fetch|curl|integration|cloud|saas|remote|oauth|rest|graphql)\b/i,
  browser: /\b(browser|playwright|puppeteer|end-to-end|e2e|screenshot|web ui|dom)\b/i,
  secrets:
    /\b(secret|credential|api key|password|token|encrypt|certificate|oauth|auth(?:entication|orization)?)\b/i,
  delegation: /\b(delegate|hand off|hand-off|sub-?agent|orchestrat|multi-agent|agents? team)\b/i,
})

/**
 * Tool needs are inferred from the role prompt, with the matching lines kept as
 * evidence. This is a deterministic classifier, not a model call: the same
 * snapshot always produces the same catalog.
 */
export function detectToolNeeds(body: string): readonly RoleToolNeed[] {
  const evidence = new Map<ToolNeed, string[]>()
  for (const line of body.split('\n')) {
    const cleaned = cleanLine(line)
    if (cleaned.length < 8) continue
    for (const [need, pattern] of Object.entries(NEED_PATTERNS) as [ToolNeed, RegExp][]) {
      if (!pattern.test(cleaned)) continue
      const found = evidence.get(need) ?? []
      if (found.length < 2 && !found.includes(cleaned.slice(0, 160))) {
        found.push(cleaned.slice(0, 160))
        evidence.set(need, found)
      }
    }
  }
  const needs: RoleToolNeed[] = []
  for (const need of Object.keys(NEED_PATTERNS) as ToolNeed[]) {
    const found = evidence.get(need)
    if (found !== undefined) needs.push({ need, evidence: Object.freeze(found) })
  }
  return Object.freeze(needs)
}

function requireField(data: Readonly<Record<string, string>>, key: string, file: string): string {
  const value = data[key]
  if (value === undefined || value.trim() === '') {
    throw new CatalogParseError(file, `front matter is missing "${key}"`)
  }
  return value.trim()
}

export function parseRoleAgent(raw: string, file: string, id: string): RoleAgent {
  const parsed = parseMarkdown(raw, file)
  if (!parsed.hasFrontMatter) {
    throw new CatalogParseError(file, 'a role agent needs front matter')
  }
  const color = parsed.data.color
  const emoji = parsed.data.emoji
  const vibe = parsed.data.vibe
  if (parsed.body.trim() === '') throw new CatalogParseError(file, 'the role prompt is empty')
  if (detectToolNeeds(parsed.body).length === 0) {
    throw new CatalogParseError(file, 'no tool need could be inferred from the role prompt')
  }
  return Object.freeze({
    id,
    division: 'engineering' as const,
    name: requireField(parsed.data, 'name', file),
    description: requireField(parsed.data, 'description', file),
    ...(color === undefined || color === '' ? {} : { color }),
    ...(emoji === undefined || emoji === '' ? {} : { emoji }),
    ...(vibe === undefined || vibe === '' ? {} : { vibe }),
    file,
    skills: extractSkills(parsed.body),
    toolNeeds: detectToolNeeds(parsed.body),
    prompt: parsed.body,
    sha256: sha256(raw),
  })
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function parseExample(
  raw: string,
  file: string,
  id: string,
  roles: readonly RoleAgent[],
): ExampleDocument {
  const parsed = parseMarkdown(raw, file)
  const titleLine = parsed.body.split('\n').find((line) => line.startsWith('# '))
  const title = titleLine === undefined ? id : cleanLine(titleLine.slice(2))
  const text = parsed.body.toLowerCase()
  const roleIds = roles
    .filter((role) => {
      const name = role.name.replace(/\s*\([^)]*\)\s*$/, '').trim()
      if (name.length < 3) return false
      return new RegExp(`\\b${escapeRegExp(name.toLowerCase())}\\b`).test(text)
    })
    .map((role) => role.id)
  return Object.freeze({
    id,
    kind: id.startsWith('workflow-') ? ('workflow' as const) : ('document' as const),
    title,
    file,
    roleIds: Object.freeze(roleIds),
    content: parsed.body,
    sha256: sha256(raw),
  })
}
