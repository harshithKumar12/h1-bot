/**
 * Child processes must never inherit the parent environment: it can hold the
 * user's model keys (checklist P15). Only variables a shell or credential CLI
 * genuinely needs are forwarded.
 */
const ENV_ALLOWLIST = [
  'PATH',
  'Path',
  'PATHEXT',
  'SYSTEMROOT',
  'SystemRoot',
  'WINDIR',
  'windir',
  'COMSPEC',
  'ComSpec',
  'PSModulePath',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'OS',
  'TEMP',
  'TMP',
  'TMPDIR',
  'HOME',
  'USERPROFILE',
  'USERNAME',
  'USER',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'SHELL',
  'TERM',
  'APPDATA',
  'LOCALAPPDATA',
  'ProgramData',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'PROGRAMFILES',
] as const

export function childEnvironment(extra?: Readonly<Record<string, string>>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const name of ENV_ALLOWLIST) {
    const value = process.env[name]
    if (typeof value === 'string' && value.length > 0) env[name] = value
  }
  if (extra) {
    for (const [name, value] of Object.entries(extra)) {
      if (typeof value === 'string' && value.length > 0) env[name] = value
    }
  }
  return env
}
