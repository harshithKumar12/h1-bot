import { useEffect, useState } from 'react'
import type { RuntimePort, Task } from '@h1bot/contracts'

/**
 * Reads one task through RuntimePort and keeps it live through the port's
 * event subscription. No renderer code calls the local HTTP API directly.
 */
export function useRuntimeTask(runtime: RuntimePort, taskId: string | undefined): Task | null {
  const [task, setTask] = useState<Task | null>(null)

  useEffect(() => {
    let active = true
    setTask(null)
    if (taskId === undefined) return

    const load = (): void => {
      void runtime
        .getTask(taskId)
        .then((next) => {
          if (active) setTask(next)
        })
        .catch(() => {
          if (active) setTask(null)
        })
    }

    load()
    const unsubscribe = runtime.subscribe(taskId, load)
    return () => {
      active = false
      unsubscribe()
    }
  }, [runtime, taskId])

  return task
}
