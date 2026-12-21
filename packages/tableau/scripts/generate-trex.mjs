#!/usr/bin/env node
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = dirname(fileURLToPath(import.meta.url))
const edgeUrl = process.argv[2] || process.env.TABLEAU_EDGE_URL || 'http://localhost:5174'
const origin = edgeUrl.replace(/\/+$/, '')
const xml = `<?xml version="1.0" encoding="utf-8"?>
<manifest manifest-version="0.1" xmlns="http://www.tableau.com/xml/extension_manifest">
  <dashboard-extension id="com.snowflake.agents.tableau" extension-version="0.1.0">
    <default-locale>en_US</default-locale>
    <name resource-id="name"/>
    <description resource-id="description"/>
    <author name="Snowflake Inc." email="noreply@snowflake.com" organization="Snowflake" website="https://www.snowflake.com"/>
    <min-api-version>1.17</min-api-version>
    <source-location>
      <url>${origin}/index.html</url>
    </source-location>
    <icon/>
    <permissions>
      <permission>full data</permission>
    </permissions>
    <context-menu>
      <configure-context-menu-item />
    </context-menu>
  </dashboard-extension>
  <resources>
    <resource id="name">
      <text locale="en_US">Snowflake Agents for Tableau (Unofficial)</text>
    </resource>
    <resource id="description">
      <text locale="en_US">Chat with a Cortex Agent from a Tableau dashboard.</text>
    </resource>
  </resources>
</manifest>
`
const out = join(dir, '..', 'snowflake-agents.trex')
writeFileSync(out, xml)
console.log(`wrote ${out}`)
