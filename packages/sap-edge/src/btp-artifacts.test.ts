// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
// Static checks of the Work Zone artefacts (apps/sap/btp): they can't be built here (mbt, cf), so pin what matters.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const btp = resolve(process.cwd(), '../../apps/sap/btp')
const read = (p: string) => readFileSync(resolve(btp, p), 'utf8')
const json = (p: string) => JSON.parse(read(p)) as Record<string, any>

describe('xs-security.json', () => {
  it('has one scope, a role template over it and a role collection', () => {
    const x = json('xs-security.json')
    expect(x.xsappname).toBe('sfagents')
    expect(x.scopes.map((s: { name: string }) => s.name)).toEqual(['$XSAPPNAME.User'])
    expect(x['role-templates'][0]['scope-references']).toEqual(['$XSAPPNAME.User'])
    expect(x['role-collections'][0]['role-template-references']).toEqual(['$XSAPPNAME.SnowflakeAgentsUser'])
  })
})

describe('approuter routes', () => {
  for (const app of ['plugin', 'card']) {
    it(`${app}: only POST /session/xsuaa reaches the edge, behind XSUAA login`, () => {
      const [edge, rest] = json(`${app}/webapp/xs-app.json`).routes
      expect(edge).toMatchObject({ source: '^/edge/session/xsuaa$', target: '/session/xsuaa', destination: 'sfagents-edge', authenticationType: 'xsuaa', httpMethods: ['POST'] })
      expect(rest.service).toBe('html5-apps-repo-rt')
    })
  }
})

describe('manifests', () => {
  it('carry placeholder edge origins only, and the plugin is a flp plugin', () => {
    for (const app of ['plugin', 'card']) {
      const m = json(`${app}/webapp/manifest.json`)
      expect(m['sap.ui5'].config.edgeOrigin).toBe('https://edge.example')
      expect(m['sap.cloud'].service).toBe('sfagents')
    }
    expect(json('plugin/webapp/manifest.json')['sap.flp'].type).toBe('plugin')
    expect(json('card/webapp/manifest.json')['sap.card'].type).toBe('Component')
  })
})

describe('mta.yaml', () => {
  const mta = read('mta.yaml')
  it('forwards the auth token on the edge destination and takes the URL from a parameter', () => {
    expect(mta).toMatch(/Name: sfagents-edge[\s\S]*URL: \$\{edge-url\}[\s\S]*HTML5\.ForwardAuthToken: true/)
    expect(mta).toMatch(/edge-url: https:\/\/edge\.example/)
  })
  it('deploys both apps through the content module and syncs the bridge first', () => {
    expect(mta).toContain('sync-bridge.mjs')
    expect(mta).toContain('artifacts: [sfagentsplugin.zip]')
    expect(mta).toContain('artifacts: [sfagentscard.zip]')
  })
})

describe('sync-bridge.mjs', () => {
  it('keeps the generated copies identical to the single source', () => {
    execFileSync('node', [resolve(btp, 'sync-bridge.mjs')])
    expect(execFileSync('node', [resolve(btp, 'sync-bridge.mjs'), '--check']).toString()).toContain('in sync')
  })
})
