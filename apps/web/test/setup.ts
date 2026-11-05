/**
 * DOM for component tests. Bun runs this before the test files; React Testing
 * Library needs a real document, so happy-dom supplies one per test process.
 */
import { Window } from 'happy-dom'

const window = new Window({ url: 'http://localhost/' })
const target = globalThis as unknown as Record<string, unknown>

target.window = window
target.document = window.document
target.navigator = window.navigator
target.location = window.location
target.history = window.history
target.sessionStorage = window.sessionStorage
target.localStorage = window.localStorage
target.HTMLElement = window.HTMLElement
target.HTMLInputElement = window.HTMLInputElement
target.HTMLButtonElement = window.HTMLButtonElement
target.Element = window.Element
target.Node = window.Node
target.Event = window.Event
target.CustomEvent = window.CustomEvent
target.MouseEvent = window.MouseEvent
target.KeyboardEvent = window.KeyboardEvent
target.getComputedStyle = window.getComputedStyle.bind(window)
target.requestAnimationFrame = window.requestAnimationFrame.bind(window)
target.cancelAnimationFrame = window.cancelAnimationFrame.bind(window)
target.scrollTo = window.scrollTo.bind(window)
target.matchMedia =
  window.matchMedia?.bind(window) ??
  (() => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent() {
      return false
    },
  }))
