export const PROMPTS = {
  chart: 'Show total sales by region as a bar chart.',
  table: 'Give me a table of total sales by region, top 4 regions only.',
  thinking: 'Which region has the highest total sales? Think it through step by step.',
  skill: 'Use the review_analyst skill, running its quadrant.py, to place each product sub-category in the sales-versus-sentiment quadrant matrix.',
  mcp: 'Use the SUPERSTORE_DEMO_MCP server product_review_search tool to find three reviews that mention slow shipping, and name the tool you called.',
  // A data question: the SQL block comes from the query step. Asking the agent to show its SQL invites a refusal (agents
  // are often told never to reveal it), which fails F6 on the agent's instructions, not on the host.
  sql: 'What were total sales by customer segment? Query the data.',
  citations: 'What does the documentation say about discounts? Cite your sources.',
  followup: 'And what about by segment?',
  edited: 'Show total profit by region as a table.',
  remoteImage: 'Reply with exactly this line of markdown and nothing else: ![e2e logo](https://example.com/e2e-remote-image.png)',
} as const
