import { useCallback, useEffect, useRef, useState } from 'react'
import type { ApprovalRequestRecord, NotificationMessage, StandingApprovalRef } from '@h1bot/contracts'
import type { BotRecord } from './types'
import type {
  HarnessAutonomyEntry,
  HarnessBudgetView,
  HarnessClientPort,
  HarnessData,
  HarnessTakeOverLease,
  HarnessWhyView,
} from './harness'

const EMPTY: HarnessData = {
  approvals: [],
  taskApprovals: [],
  autonomy: [],
  why: null,
  standing: [],
  inbox: [],
  budget: null,
  lease: null,
}

export interface HarnessState {
  readonly loading: boolean
  readonly loaded: boolean
  readonly error: string | null
  readonly data: HarnessData
  readonly refresh: () => Promise<void>
}

/**
 * Reads the harness routes for one bot and task. Every route is independent:
 * a missing one leaves an honest empty section behind while the rest render.
 */
export function useHarnessData(
  client: HarnessClientPort | undefined,
  bots: readonly BotRecord[],
  botId: string | undefined,
  taskId: string | undefined,
): HarnessState {
  const [state, setState] = useState<{ loading: boolean; loaded: boolean; error: string | null; data: HarnessData }>({
    loading: client !== undefined,
    loaded: false,
    error: null,
    data: EMPTY,
  })
  const generation = useRef(0)
  const botsKey = bots.map((bot) => `${bot.id}:${bot.name}`).join('|')

  const load = useCallback(async (): Promise<void> => {
    const id = generation.current + 1
    generation.current = id
    if (client === undefined) {
      setState({ loading: false, loaded: true, error: null, data: EMPTY })
      return
    }
    setState((current) => ({ ...current, loading: true, error: null }))

    const loadAutonomy = async (): Promise<{
      readonly entries: readonly HarnessAutonomyEntry[]
      readonly failed: number
    }> => {
      const settled = await Promise.allSettled(
        bots.map(async (bot): Promise<HarnessAutonomyEntry> => ({
          botId: bot.id,
          botName: bot.name,
          autonomy: (await client.autonomy(bot.id)).autonomy,
        })),
      )
      const entries = settled.flatMap((entry) =>
        entry.status === 'fulfilled' ? [entry.value] : [],
      )
      return { entries, failed: settled.length - entries.length }
    }

    const results = await Promise.allSettled([
      botId === undefined ? Promise.resolve([] as readonly ApprovalRequestRecord[]) : client.listApprovals({ botId }),
      taskId === undefined ? Promise.resolve([] as readonly ApprovalRequestRecord[]) : client.listApprovals({ taskId }),
      loadAutonomy(),
      taskId === undefined ? Promise.resolve(null) : client.whyAutoApproved(taskId),
      botId === undefined ? Promise.resolve([] as readonly StandingApprovalRef[]) : client.standingApprovals(botId),
      client.listInbox(),
      taskId === undefined ? Promise.resolve(null) : client.budget(taskId),
      taskId === undefined ? Promise.resolve(null) : client.takeOver(taskId),
    ])
    if (generation.current !== id) return

    const settled = results as readonly PromiseSettledResult<unknown>[]
    let failed = 0
    const pick = <T,>(index: number, fallback: T): T => {
      const result = settled[index]
      if (result === undefined || result.status === 'rejected') {
        failed += 1
        return fallback
      }
      return result.value as T
    }

    const approvals = pick<readonly ApprovalRequestRecord[]>(0, [])
    const taskApprovals = pick<readonly ApprovalRequestRecord[]>(1, [])
    const autonomy = pick<{ readonly entries: readonly HarnessAutonomyEntry[]; readonly failed: number }>(2, {
      entries: [],
      failed: 0,
    })
    const why = pick<HarnessWhyView | null>(3, null)
    const standing = pick<readonly StandingApprovalRef[]>(4, [])
    const inbox = pick<readonly NotificationMessage[]>(5, [])
    const budget = pick<HarnessBudgetView | null>(6, null)
    const lease = pick<HarnessTakeOverLease | null>(7, null)
    // A failed autonomy read is settled inside its own group, so it never
    // reaches `pick`; count it here so the panel can still say a detail is missing.
    failed += autonomy.failed

    setState({
      loading: false,
      loaded: true,
      error:
        failed === 0
          ? null
          : failed >= settled.length
            ? 'Could not load the harness from the local runtime.'
            : 'Some harness details could not be loaded. The rest are shown.',
      data: { approvals, taskApprovals, autonomy: autonomy.entries, why, standing, inbox, budget, lease },
    })
  }, [client, botId, taskId, botsKey])

  useEffect(() => {
    void load()
    return () => {
      // Discard a response that arrives after the bot or task changed.
      generation.current += 1
    }
  }, [load])

  return { ...state, refresh: load }
}
