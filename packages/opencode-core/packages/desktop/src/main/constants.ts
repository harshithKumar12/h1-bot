import { app } from "electron"

type Channel = "local" | "dev" | "beta" | "prod"

const raw = import.meta.env.H1BOT_CHANNEL

export const CHANNEL: Channel = raw === "local" || raw === "dev" || raw === "beta" || raw === "prod" ? raw : "dev"

export const VERSION = app.isPackaged ? app.getVersion() : (process.env.H1BOT_VERSION ?? app.getVersion())

const appNames: Record<string, string> = {
  dev: "H1BOT Dev",
  beta: "H1BOT Beta",
  prod: "H1BOT",
}

const appIDs: Record<string, string> = {
  dev: "ai.h1bot.desktop.dev",
  beta: "ai.h1bot.desktop.beta",
  prod: "ai.h1bot.desktop",
}

// Local renderer/server mode keeps the dev application identity.
export const APP_NAME = app.isPackaged ? appNames[CHANNEL] : "H1BOT Dev"

export const APP_ID = app.isPackaged ? appIDs[CHANNEL] : "ai.h1bot.desktop.dev"
