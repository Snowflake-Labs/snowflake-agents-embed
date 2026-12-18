// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// happy-dom cannot load iframes in tests and logs every attempt past vitest's console capture. Keep
// iframe.src as a plain property so no load starts; tests stub contentWindow (see testkit.ts).
const srcs = new WeakMap<HTMLIFrameElement, string>()
Object.defineProperty(HTMLIFrameElement.prototype, 'src', {
  configurable: true,
  get(this: HTMLIFrameElement) {
    return srcs.get(this) ?? ''
  },
  set(this: HTMLIFrameElement, v: string) {
    srcs.set(this, String(v))
  },
})
