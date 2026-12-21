/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_JIRA_AUTH_MODE?: string
  readonly VITE_JIRA_EDGE_URL?: string
  readonly VITE_ALLOW_FAKE_FORGE?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
