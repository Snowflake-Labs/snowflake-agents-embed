/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_ALLOW_LOCAL_PARENT?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
