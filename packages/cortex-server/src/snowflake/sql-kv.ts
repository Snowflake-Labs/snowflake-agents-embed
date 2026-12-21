// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { parseSnowflakeHost, snowflakeBase, snowflakeHeaders } from './credential.js'
import { SQL_API_FETCH_TIMEOUT_MS, SQL_API_STATEMENT_TIMEOUT_SEC } from './fetch-timeout.js'
import type { ServiceCredential } from './service-credential.js'

export type SqlFetch = (input: string | URL, init?: RequestInit) => Promise<Response>

/** A flat string KV with a first-writer-wins claim (dedupe, run-once). */
export interface ClaimKv {
  get(key: string): Promise<string | undefined>
  /** `undefined` deletes the key. */
  set(key: string, value: string | undefined): Promise<void>
  /** True for exactly one caller until the claim expires after `ttlS` seconds. */
  claim(key: string, ttlS: number): Promise<boolean>
}

const SWEEP_EVERY_MS = 10 * 60_000

/** Run once at install; the server never creates the table itself. EXPIRES_AT is NULL for durable keys. */
export function kvTableDdl(table: string): string {
  return `CREATE TABLE IF NOT EXISTS ${table} (K STRING NOT NULL PRIMARY KEY, V STRING NOT NULL, UPDATED_AT TIMESTAMP_NTZ, EXPIRES_AT TIMESTAMP_NTZ)`
}

/**
 * KV over a Snowflake table through the SQL API. `table` must already be validated as plain
 * identifiers (it cannot be bound); keys and values always go through bindings. The SPCS session
 * token goes to the internal SNOWFLAKE_HOST (the public host refuses it with 401); a PAT goes to
 * the account host. Times are UTC (SYSDATE).
 *
 * `claim` is one MERGE: it inserts a missing key or takes over an expired one, and the claim is won
 * only when the MERGE reports a changed row. Snowflake serializes MERGEs on a table, so two
 * concurrent claims cannot both change the row.
 */
export class SqlKv implements ClaimKv {
  private lastSweep = Number.NEGATIVE_INFINITY

  constructor(
    private readonly account: string,
    private readonly table: string,
    private readonly credential: () => Promise<ServiceCredential>,
    private readonly fetchImpl: SqlFetch = (i, init) => fetch(i, init),
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly now: () => number = Date.now,
  ) {}

  private base(cred: ServiceCredential): string {
    return cred.spcs ? `https://${parseSnowflakeHost(this.env.SNOWFLAKE_HOST)}` : snowflakeBase(this.account, this.env)
  }

  private async exec(statement: string, values: string[]): Promise<string[][]> {
    const bindings = Object.fromEntries(values.map((value, i) => [String(i + 1), { type: 'TEXT', value }]))
    const cred = await this.credential()
    const res = await this.fetchImpl(`${this.base(cred)}/api/v2/statements`, {
      method: 'POST',
      headers: snowflakeHeaders(cred),
      body: JSON.stringify({ statement, timeout: SQL_API_STATEMENT_TIMEOUT_SEC, bindings }),
      signal: AbortSignal.timeout(SQL_API_FETCH_TIMEOUT_MS),
    })
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      throw new Error(`Snowflake SQL API error: ${res.status}`)
    }
    const data = (await res.json()) as { data?: string[][] }
    return data.data ?? []
  }

  async get(key: string): Promise<string | undefined> {
    const rows = await this.exec(`SELECT V FROM ${this.table} WHERE K = :1 AND (EXPIRES_AT IS NULL OR EXPIRES_AT > SYSDATE())`, [key])
    return rows[0]?.[0] ?? undefined
  }

  async set(key: string, value: string | undefined): Promise<void> {
    if (value === undefined) {
      await this.exec(`DELETE FROM ${this.table} WHERE K = :1`, [key])
      return
    }
    await this.exec(
      `MERGE INTO ${this.table} AS t USING (SELECT :1 AS K, :2 AS V) AS s ON t.K = s.K ` +
        'WHEN MATCHED THEN UPDATE SET V = s.V, UPDATED_AT = SYSDATE(), EXPIRES_AT = NULL ' +
        'WHEN NOT MATCHED THEN INSERT (K, V, UPDATED_AT, EXPIRES_AT) VALUES (s.K, s.V, SYSDATE(), NULL)',
      [key, value],
    )
  }

  async claim(key: string, ttlS: number): Promise<boolean> {
    if (!Number.isSafeInteger(ttlS) || ttlS <= 0) throw new Error('claim ttlS must be a positive integer')
    this.maybeSweep()
    const rows = await this.exec(
      `MERGE INTO ${this.table} AS t USING (SELECT :1 AS K) AS s ON t.K = s.K ` +
        'WHEN MATCHED AND t.EXPIRES_AT IS NOT NULL AND t.EXPIRES_AT <= SYSDATE() THEN ' +
        "UPDATE SET V = '1', UPDATED_AT = SYSDATE(), EXPIRES_AT = DATEADD(second, TO_NUMBER(:2), SYSDATE()) " +
        "WHEN NOT MATCHED THEN INSERT (K, V, UPDATED_AT, EXPIRES_AT) VALUES (s.K, '1', SYSDATE(), DATEADD(second, TO_NUMBER(:2), SYSDATE()))",
      [key, String(ttlS)],
    )
    // One row: [rows inserted, rows updated].
    return (rows[0] ?? []).some((n) => Number(n) > 0)
  }

  /** Expired claims are dead weight; drop them in the background now and then. */
  private maybeSweep(): void {
    const t = this.now()
    if (t - this.lastSweep < SWEEP_EVERY_MS) return
    this.lastSweep = t
    this.exec(`DELETE FROM ${this.table} WHERE EXPIRES_AT IS NOT NULL AND EXPIRES_AT <= SYSDATE()`, []).catch((e) =>
      console.warn(`[state] sweep failed: ${e instanceof Error ? e.message : String(e)}`),
    )
  }
}
