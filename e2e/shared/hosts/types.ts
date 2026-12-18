import type { Frame, FrameLocator, Locator, Page } from '@playwright/test'

export type Ext = Frame | FrameLocator

export interface HostAdapter {
  /** `teams` or `tableau`. */
  name: string
  /** Auth / deploy mode under test, e.g. `worker`, `local-pat`, `keypair-service`. */
  mode: string
  /** Features this host cannot exercise at all (reported as SKIP(n/a)). */
  notApplicable: string[]
  /** Opens a page, loads the chat UI and returns the frame that hosts it. */
  open(page: Page): Promise<Ext>
  /** Optional: agent FQN to select once open (falls back to the host default). */
  agentFqn?: string
  /** Optional: bring `target` into the top-level viewport when the host frame grows below the fold (Jira). */
  reveal?(page: Page, target: Locator): Promise<void>
}
