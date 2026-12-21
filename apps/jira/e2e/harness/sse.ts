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

/** Markdown with one fenced jira-action block per action. */
export function actionMarkdown(actions: Record<string, unknown> | Array<Record<string, unknown>>, lead = 'Here you go.'): string {
  const fences = (Array.isArray(actions) ? actions : [actions]).map((a) => `\`\`\`jira-action\n${JSON.stringify(a)}\n\`\`\`\n`)
  return `${lead}\n\n${fences.join('\n')}`
}
