export const available = true

export async function resolveBinary() {
  return process.env.H1BOT_PTY_BIN || "h1bot-pty"
}
