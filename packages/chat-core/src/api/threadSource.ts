// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0

/** A thread this relay did not originate (native Cowork, another embed's relay, any other
 *  origin_application), tagged by the relay's secondary-origin merge. */
export const THREAD_SOURCE_COWORK = 'cowork'

/** ThreadSummary.source is an open slug so a new host needs no edit in chat-core. */
export const THREAD_SOURCE_RE = /^[a-z0-9_-]{1,32}$/
