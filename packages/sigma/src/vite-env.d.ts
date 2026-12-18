/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SIGMA_AUTH_MODE?: string
  /** '1' lets a production build fall back to direct mode (no edge). Harness bundle only. */
  readonly VITE_SIGMA_ALLOW_DIRECT?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
