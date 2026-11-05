/** Standing instructions are prepended to the goal in one stable wrapper. */
export function buildRunPrompt(goal: string, instructions?: string): string {
  const trimmedGoal = goal.trim()
  const trimmedInstructions = instructions?.trim()
  if (!trimmedInstructions) return trimmedGoal
  return `<standing-instructions>\n${trimmedInstructions}\n</standing-instructions>\n\n${trimmedGoal}`
}

/** Short, stable session title so history is readable (G6). */
export function buildRunTitle(goal: string): string {
  const firstLine = goal.trim().split(/\r?\n/, 1)[0] ?? ''
  const compact = firstLine.replace(/\s+/g, ' ').trim()
  return compact.length === 0 ? 'H1BOT task' : compact.slice(0, 80)
}
