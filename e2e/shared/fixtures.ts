import { test as base } from '@playwright/test'
import { ChatPage } from './chat.js'
import type { HostAdapter } from './hosts/types.js'

/** One page per worker: the host's token exchange is rate limited, so don't re-open per test. */
export function makeTest(host: HostAdapter) {
  return base.extend<object, { chat: ChatPage }>({
    chat: [
      async ({ browser }, use) => {
        const ctx = await browser.newContext({ acceptDownloads: true, ignoreHTTPSErrors: true })
        const page = await ctx.newPage()
        const ext = await host.open(page)
        const chat = new ChatPage(page, ext, host.reveal)
        await chat.newChat()
        await use(chat)
        await ctx.close()
      },
      { scope: 'worker' },
    ],
  })
}
