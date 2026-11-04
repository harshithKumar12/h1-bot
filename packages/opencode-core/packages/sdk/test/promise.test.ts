import { expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { H1BOT, Session } from "../src"

test("Promise host uses the embedded router", async () => {
  await using directory = await tmpdir("h1bot-promise-sdk-")
  const config = join(directory.path, "config")
  await mkdir(config)
  const h1bot = await H1BOT.create({
    events: { persist: true },
    config: { directory: config, project: false, content: "{}" },
  })

  try {
    const location = { directory: directory.path }
    const session = await h1bot.sessions.create({ location })
    const selected = await h1bot.sessions.get({ sessionID: session.id })
    const page = await h1bot.sessions.list({ directory: directory.path })
    const events = Array.fromAsync(h1bot.experimental.session.log({ sessionID: session.id }))

    expect(selected.id).toBe(session.id)
    expect(page.data.some((item) => item.id === session.id)).toBe(true)
    expect((await events).some((event) => event.type === "session.created")).toBe(true)

    const missingSessionID = Session.ID.create()
    const missing = await h1bot.sessions.get({ sessionID: missingSessionID }).catch((error: unknown) => error)
    expect(missing).toMatchObject({ _tag: "SessionNotFoundError", sessionID: missingSessionID })
  } finally {
    await h1bot.close()
    await h1bot.close()
  }
})

test("Promise event streams support cancellation", async () => {
  await using directory = await tmpdir("h1bot-promise-stream-")
  const config = join(directory.path, "config")
  await mkdir(config)
  {
    await using h1bot = await H1BOT.create({ config: { directory: config, project: false, content: "{}" } })
    const controller = new AbortController()
    const events = h1bot.events.subscribe({ signal: controller.signal })[Symbol.asyncIterator]()
    expect(await events.next()).toMatchObject({ value: { type: "server.connected" }, done: false })
    const pending = events.next()
    controller.abort()
    // A caller abort ends only this subscriber; client tests pin closing the shared transport after the last one.
    expect(await pending).toEqual({ done: true, value: undefined })
    await events.return?.()
  }
})

test("closing cancels active Promise event streams", async () => {
  await using directory = await tmpdir("h1bot-promise-stream-close-")
  const config = join(directory.path, "config")
  await mkdir(config)
  const h1bot = await H1BOT.create({ config: { directory: config, project: false, content: "{}" } })
  const events = h1bot.events.subscribe()[Symbol.asyncIterator]()
  expect(await events.next()).toMatchObject({ value: { type: "server.connected" }, done: false })
  const pending = events.next()

  await h1bot.close()
  const error = await pending.catch((error: unknown) => error)
  expect(error).toMatchObject({ name: "ClientError", reason: "Transport" })
})
