import { expect, test } from "bun:test"
import { isH1BOTEvent, H1BOTEvent, type H1BOTEventEncoded } from "../src/groups/event.js"

type JsonShape<Value> = Value extends string | number | boolean | null
  ? Value
  : Value extends undefined
    ? never
    : Value extends ReadonlyArray<infer Item>
      ? ReadonlyArray<JsonShape<Item>>
      : Value extends object
        ? {
            readonly [Key in keyof Value as undefined extends Value[Key] ? never : Key]: JsonShape<Value[Key]>
          } & {
            readonly [Key in keyof Value as undefined extends Value[Key] ? Key : never]?: JsonShape<
              Exclude<Value[Key], undefined>
            >
          }
        : Value

// JSON.stringify omits undefined object properties, so normalize them before
// requiring every runtime event shape to fit its encoded wire contract.
const wireReady: [JsonShape<H1BOTEvent>] extends [JsonShape<H1BOTEventEncoded>] ? true : false = true

test("classifies public events by type", () => {
  expect(isH1BOTEvent({ type: "server.connected" })).toBe(true)
  expect(isH1BOTEvent({ type: "mcp.status.changed" })).toBe(true)
  expect(isH1BOTEvent({ type: "mcp.resources.changed" })).toBe(true)
  expect(isH1BOTEvent({ type: "mcp.tools.changed" })).toBe(false)
  expect(isH1BOTEvent({ type: "acme.updated" })).toBe(false)
})

test("keeps public event runtime values within the encoded contract", () => {
  expect(wireReady).toBe(true)
})
