/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SALESFORCE_AUTH_MODE?: string
  readonly VITE_ALLOW_LOCAL_PARENT?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
