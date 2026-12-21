import React from 'react'
import ReactDOM from 'react-dom/client'
import { setHostAdapter } from '@snowflake-agents-embed/chat-core/host/hostAdapter'
import { TableauConfig } from './config/TableauConfig.js'
import { tableauHostAdapter } from './host/hostAdapter.js'
import '@snowflake-agents-embed/chat-core/styles/tokens.css'
import '@snowflake-agents-embed/chat-core/styles/fonts.css'
import './index.css'

// The admin-ceiling fetch goes through hostFetch, which reads the installed adapter.
setHostAdapter(tableauHostAdapter)

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <TableauConfig />
  </React.StrictMode>,
)
