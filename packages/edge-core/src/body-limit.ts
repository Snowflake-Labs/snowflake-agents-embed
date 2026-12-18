// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
export class BodyTooLargeError extends Error {}

/** Reads the request body as text, aborting as soon as it exceeds maxBytes (Content-Length can lie or be absent). */
export async function readTextCapped(request: Request, maxBytes: number): Promise<string> {
  const declared = Number(request.headers.get('Content-Length') ?? 0)
  if (declared > maxBytes) throw new BodyTooLargeError()
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new BodyTooLargeError()
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return new TextDecoder().decode(out)
}

/** Parses a capped JSON body. Returns null for invalid JSON; throws BodyTooLargeError when too large. */
export async function readJsonCapped(request: Request, maxBytes: number): Promise<unknown> {
  const text = await readTextCapped(request, maxBytes)
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export const MAX_TOKEN_BODY_BYTES = 16_384

export interface CappedBody {
  /** The request to forward: the original, or one whose body stream is metered. */
  request: Request
  /** True once the metered stream passed maxBytes. Checked instead of the error type, which differs by runtime. */
  exceeded(): boolean
}

/**
 * Caps a streamed request body without buffering it. A declared Content-Length over the cap is
 * rejected up front (returns null). A declared length within the cap is trusted, because both the
 * Node HTTP parser and Workers enforce it, and keeping the original stream keeps a fixed-length
 * upload. Only a body with no length (chunked) is metered through a TransformStream, which errors
 * the stream and sets exceeded() as soon as it passes maxBytes.
 */
export function capBody(request: Request, maxBytes: number): CappedBody | null {
  const declaredHeader = request.headers.get('Content-Length')
  if (declaredHeader !== null) {
    const declared = Number(declaredHeader)
    if (!Number.isFinite(declared) || declared > maxBytes) return null
    return { request, exceeded: () => false }
  }
  if (!request.body) return { request, exceeded: () => false }
  let total = 0
  let over = false
  const meter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      total += chunk.byteLength
      if (total > maxBytes) {
        over = true
        controller.error(new BodyTooLargeError())
        return
      }
      controller.enqueue(chunk)
    },
  })
  const init: RequestInit & { duplex: 'half' } = {
    method: request.method,
    headers: request.headers,
    body: request.body.pipeThrough(meter),
    duplex: 'half',
  }
  return { request: new Request(request.url, init), exceeded: () => over }
}

export function payloadTooLarge(): Response {
  return Response.json({ error: 'Payload too large' }, { status: 413, headers: { Connection: 'close' } })
}
