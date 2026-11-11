import { fireEvent, render, screen, type RenderResult } from '@testing-library/react'
import type { HarnessClientPort } from '../src/renderer/data/harness'
import { HarnessPanel, type HarnessPanelProps } from '../src/renderer/components/harness/HarnessPanel'
import { ACCOUNT_NAME, BOT, TASK_ID } from './harness-fixtures'
import { NOW } from './helpers'

/** Render the real panel through its real composition, stubbing only the client. */
export function renderHarnessPanel(
  client: HarnessClientPort,
  overrides: Partial<HarnessPanelProps> = {},
): RenderResult {
  return render(
    <HarnessPanel
      client={client}
      bot={BOT}
      bots={[BOT]}
      taskId={TASK_ID}
      accountName={ACCOUNT_NAME}
      now={NOW}
      onClose={() => undefined}
      {...overrides}
    />,
  )
}

/** Click one harness tab by its visible label. */
export function openTab(label: string | RegExp): void {
  fireEvent.click(screen.getByRole('tab', { name: label }))
}
