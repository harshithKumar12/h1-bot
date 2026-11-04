export * as H1BOTWorkerd from "./workerd"

import { Layer } from "effect"
import type { Config, Scope } from "effect"
import { WorkerdProfile } from "../internal/workerd"
import { H1BOT } from "./h1bot"

export type Configuration = WorkerdProfile.Configuration

export interface CreateOptions<R = never> extends WorkerdProfile.Options {
  readonly log?: H1BOT.CreateOptions["log"]
  readonly plugins?: H1BOT.CreateOptions["plugins"]
  readonly workspaceProviders?: H1BOT.CreateOptions["workspaceProviders"]
  readonly instances?: H1BOT.CreateOptions<R>["instances"]
}

export const create = <R = never>({ log, plugins, workspaceProviders, instances, ...options }: CreateOptions<R>) => {
  const profile = WorkerdProfile.make(options)
  return H1BOT.create(
    { ...profile.options, log, plugins, workspaceProviders, instances },
    { overrides: profile.replacements },
  )
}

export const layer = <R = never>(
  options: CreateOptions<R>,
): Layer.Layer<H1BOT.Service, Config.ConfigError | Error, Exclude<R, Scope.Scope>> =>
  Layer.effect(H1BOT.Service, create(options))

export type Interface = H1BOT.Interface
export type Requirements = Scope.Scope
