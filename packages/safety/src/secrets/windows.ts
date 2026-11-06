import type { SecretsPort } from '@h1bot/contracts'
import { SafetyError } from '../errors.js'
import { nodeCommandRunner, type CommandRunner } from './command-runner.js'
import {
  SECRET_TARGET_PREFIX,
  decodeSecretValue,
  encodeSecretValue,
  validateSecretKey,
  validateSecretValue,
} from './keys.js'

/**
 * The PowerShell prelude talks to advapi32 directly: `cmdkey` cannot read a
 * secret back, and passing one on a command line would expose it in the process
 * list.
 *
 * The script goes to `powershell.exe -EncodedCommand` and the payload (name +
 * encoded value) travels on stdin. Both details are load-bearing: `-Command -`
 * (stdin mode) executes one line at a time and silently drops multi-line blocks
 * such as `try`/`switch`, which made every credential operation fail on a real
 * Windows machine, and argv must never carry the secret. `-EncodedCommand` takes
 * base64 UTF-16LE, so the script can contain any quotes or braces safely.
 */
const CREDENTIAL_SOURCE = String.raw`
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class H1Cred {
  private const int CRED_TYPE_GENERIC = 1;
  private const int CRED_PERSIST_LOCAL_MACHINE = 2;
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  private struct CREDENTIAL {
    public UInt32 Flags;
    public UInt32 Type;
    public IntPtr TargetName;
    public IntPtr Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public UInt32 CredentialBlobSize;
    public IntPtr CredentialBlob;
    public UInt32 Persist;
    public UInt32 AttributeCount;
    public IntPtr Attributes;
    public IntPtr TargetAlias;
    public IntPtr UserName;
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredWrite(ref CREDENTIAL credential, UInt32 flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredRead(string target, int type, int flags, out IntPtr credential);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredDelete(string target, int type, int flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredEnumerate(string filter, int flags, out UInt32 count, out IntPtr credentials);
  [DllImport("advapi32.dll")]
  private static extern void CredFree(IntPtr buffer);

  public static bool Write(string target, string secret) {
    IntPtr blob = Marshal.StringToCoTaskMemUni(secret);
    IntPtr targetPtr = Marshal.StringToCoTaskMemUni(target);
    IntPtr userPtr = Marshal.StringToCoTaskMemUni("h1bot");
    CREDENTIAL cred = new CREDENTIAL();
    cred.Type = CRED_TYPE_GENERIC;
    cred.TargetName = targetPtr;
    cred.CredentialBlob = blob;
    cred.CredentialBlobSize = (UInt32)(secret.Length * 2);
    cred.Persist = CRED_PERSIST_LOCAL_MACHINE;
    cred.UserName = userPtr;
    try { return CredWrite(ref cred, 0); }
    finally {
      Marshal.FreeCoTaskMem(blob);
      Marshal.FreeCoTaskMem(targetPtr);
      Marshal.FreeCoTaskMem(userPtr);
    }
  }

  public static string Read(string target) {
    IntPtr pointer;
    if (!CredRead(target, CRED_TYPE_GENERIC, 0, out pointer)) return null;
    try {
      CREDENTIAL cred = (CREDENTIAL)Marshal.PtrToStructure(pointer, typeof(CREDENTIAL));
      if (cred.CredentialBlobSize == 0) return "";
      byte[] bytes = new byte[cred.CredentialBlobSize];
      Marshal.Copy(cred.CredentialBlob, bytes, 0, bytes.Length);
      return Encoding.Unicode.GetString(bytes);
    } finally { CredFree(pointer); }
  }

  public static bool Delete(string target) {
    if (CredDelete(target, CRED_TYPE_GENERIC, 0)) return true;
    return Marshal.GetLastWin32Error() == 1168;
  }

  public static string[] List(string filter, string prefix) {
    UInt32 count;
    IntPtr pointer;
    if (!CredEnumerate(filter, 0, out count, out pointer)) return new string[0];
    try {
      string[] result = new string[count];
      for (UInt32 i = 0; i < count; i++) {
        IntPtr item = Marshal.ReadIntPtr(pointer, (int)i * IntPtr.Size);
        CREDENTIAL cred = (CREDENTIAL)Marshal.PtrToStructure(item, typeof(CREDENTIAL));
        string name = Marshal.PtrToStringUni(cred.TargetName);
        if (name != null && name.StartsWith(prefix, StringComparison.Ordinal)) {
          result[i] = name.Substring(prefix.Length);
        }
      }
      return result;
    } finally { CredFree(pointer); }
  }
}
`

const POWERSHELL_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__SOURCE__')))
$payload = [Console]::In.ReadToEnd() | ConvertFrom-Json
$prefix = 'h1bot/secrets/'
$op = [string]$payload.op
$key = [string]$payload.key
try {
  switch ($op) {
    'set' {
      if (-not [H1Cred]::Write($prefix + $key, [string]$payload.value)) { Write-Output '{"ok":false}'; exit 2 }
      Write-Output '{"ok":true}'
      exit 0
    }
    'get' {
      $value = [H1Cred]::Read($prefix + $key)
      if ($null -eq $value) { Write-Output '{"ok":true,"value":null}' }
      else { @{ ok = $true; value = $value } | ConvertTo-Json -Compress }
      exit 0
    }
    'delete' {
      [void][H1Cred]::Delete($prefix + $key)
      Write-Output '{"ok":true}'
      exit 0
    }
    'list' {
      $names = [H1Cred]::List($prefix + '*', $prefix)
      @{ ok = $true; names = @($names | Where-Object { $null -ne $_ }) } | ConvertTo-Json -Compress
      exit 0
    }
    default { Write-Output '{"ok":false}'; exit 3 }
  }
} catch {
  Write-Output '{"ok":false}'
  exit 4
}
`

export interface WindowsCredentialManagerOptions {
  readonly runner?: CommandRunner
  readonly timeoutMs?: number
}

interface ScriptResponse {
  readonly ok?: boolean
  readonly value?: string | null
  readonly names?: string[]
}

function parseResponse(stdout: string): ScriptResponse | null {
  const lines = stdout.split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]?.trim()
    if (!line || !line.startsWith('{')) continue
    try {
      const parsed = JSON.parse(line) as ScriptResponse
      if (typeof parsed === 'object' && parsed !== null && typeof parsed.ok === 'boolean') return parsed
    } catch {
      // Not our JSON line; keep looking.
    }
  }
  return null
}

/**
 * Windows Credential Manager backend (checklist P14). Generic credentials under
 * `h1bot/secrets/<name>`, machine-persisted, no plaintext on disk and no value
 * in any command line.
 */
export class WindowsCredentialManagerSecrets implements SecretsPort {
  readonly backend = 'windows-credential-manager'
  private readonly runner: CommandRunner
  private readonly timeoutMs: number

  constructor(options: WindowsCredentialManagerOptions = {}) {
    this.runner = options.runner ?? nodeCommandRunner
    this.timeoutMs = options.timeoutMs ?? 20_000
  }

  private async call(op: string, key: string, value?: string): Promise<ScriptResponse> {
    const source = Buffer.from(CREDENTIAL_SOURCE, 'utf8').toString('base64')
    const script = POWERSHELL_SCRIPT.replace('__SOURCE__', source)
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    const payload = JSON.stringify({ op, key, value })
    const result = await this.runner.run(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { input: payload, timeoutMs: this.timeoutMs },
    )
    if (result.code !== 0) {
      throw new SafetyError(
        'secret_store_failed',
        'Windows Credential Manager did not accept that request.',
      )
    }
    const parsed = parseResponse(result.stdout)
    if (!parsed || parsed.ok !== true) {
      throw new SafetyError(
        'secret_store_failed',
        'Windows Credential Manager did not return a usable answer.',
      )
    }
    return parsed
  }

  async set(key: string, value: string): Promise<void> {
    validateSecretKey(key)
    validateSecretValue(value)
    await this.call('set', key, encodeSecretValue(value))
  }

  async get(key: string): Promise<string | null> {
    validateSecretKey(key)
    const response = await this.call('get', key)
    if (typeof response.value !== 'string' || response.value.length === 0) return null
    return decodeSecretValue(response.value)
  }

  async has(key: string): Promise<boolean> {
    return (await this.get(key)) !== null
  }

  async delete(key: string): Promise<void> {
    validateSecretKey(key)
    await this.call('delete', key)
  }

  async list(): Promise<string[]> {
    const response = await this.call('list', '')
    const names = Array.isArray(response.names) ? response.names : []
    return names
      .filter((name): name is string => typeof name === 'string' && name.length > 0)
      .filter((name) => {
        try {
          validateSecretKey(name)
          return true
        } catch {
          return false
        }
      })
      .toSorted()
  }
}
