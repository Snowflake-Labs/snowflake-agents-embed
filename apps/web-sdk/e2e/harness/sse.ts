// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
/** Minimal SSE bodies in the Cortex agent:run format. */
export function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`
}

/** One completed assistant turn whose text is `markdown`. */
export function sseBody(markdown: string): string {
  const id = Date.now()
  return [
    frame('metadata', { metadata: { role: 'user', message_id: id - 1 } }),
    frame('metadata', { metadata: { role: 'assistant', message_id: id }, sequence_number: 0 }),
    frame('response.text.delta', { content_index: 0, sequence_number: 1, text: markdown }),
    frame('response.text', { content_index: 0, sequence_number: 2, text: markdown }),
    frame('response', {
      role: 'assistant',
      status: 'completed',
      schema_version: 'v2',
      content: [{ type: 'text', text: markdown }],
      metadata: { thread_id: 990_000_001, assistant_message_id: id, user_message_id: id - 1 },
      sequence_number: 3,
    }),
    frame('done', '[DONE]'),
  ].join('')
}

/** Markdown with one fenced web-action block. */
export function actionMarkdown(action: Record<string, unknown>, lead = 'Here you go.'): string {
  return `${lead}\n\n\`\`\`web-action\n${JSON.stringify(action)}\n\`\`\`\n`
}
