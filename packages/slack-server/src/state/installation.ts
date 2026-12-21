// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto'
import type { KvStore } from './store.js'

export interface Installation {
  teamId?: string
  botToken: string
  botUserId?: string
}

/** One installation per workspace. v1 has a single env-backed workspace; multi-workspace adds a table. */
export interface InstallationStore {
  /** Local lookup, safe before the ack: no network I/O. */
  get(teamId: string | undefined): Promise<Installation | undefined>
  /** The authoritative check (may read the state table); run after the ack, before any work. */
  active(teamId: string | undefined): Promise<boolean>
  revoke(teamId: string | undefined): Promise<void>
}

export class EnvInstallationStore implements InstallationStore {
  private revoked = false
  constructor(protected readonly install: Installation) {}

  protected matches(teamId: string | undefined): boolean {
    return !this.install.teamId || !teamId || teamId === this.install.teamId
  }

  async get(teamId: string | undefined): Promise<Installation | undefined> {
    if (this.revoked || !this.matches(teamId)) return undefined
    return this.install
  }

  async active(teamId: string | undefined): Promise<boolean> {
    return (await this.get(teamId)) !== undefined
  }

  /** Stops using the token in this process. The admin must also rotate SLACK_BOT_TOKEN. */
  async revoke(teamId: string | undefined): Promise<void> {
    if (this.matches(teamId)) this.revoked = true
  }

  setBotUserId(id: string): void {
    this.install.botUserId = id
  }
}

function fingerprint(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 16)
}

/**
 * The env installation plus a revocation record in the state table, so every replica (and a
 * restarted pod) stops using a revoked token. The record names the token's fingerprint: installing
 * a new SLACK_BOT_TOKEN clears the revocation without touching the table.
 */
export class DurableInstallationStore extends EnvInstallationStore {
  constructor(install: Installation, private readonly kv: KvStore, private readonly now: () => number = Date.now) {
    super(install)
  }

  private key(): string {
    return `install:${this.install.teamId ?? '*'}`
  }

  override async active(teamId: string | undefined): Promise<boolean> {
    if (!(await super.active(teamId))) return false
    const raw = await this.kv.get(this.key())
    if (!raw) return true
    try {
      const rec = JSON.parse(raw) as { token?: string }
      return rec.token !== fingerprint(this.install.botToken)
    } catch {
      return true
    }
  }

  override async revoke(teamId: string | undefined): Promise<void> {
    if (!this.matches(teamId)) return
    await super.revoke(teamId)
    await this.kv.set(this.key(), JSON.stringify({ revokedAt: new Date(this.now()).toISOString(), token: fingerprint(this.install.botToken) }))
  }
}
