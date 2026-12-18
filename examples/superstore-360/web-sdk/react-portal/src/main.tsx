// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.js'

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
