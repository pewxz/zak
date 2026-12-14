import type { AiPromptMessage, AiProviderId, AiProviderKind, AiSubscriptionStatus } from '@shared/ai'

/** One message of the conversation sent to a provider (the system prompt included). */
export type AiChatTurn = AiPromptMessage

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>

export interface AiStreamRequest {
  /** Validated (validateProviderBaseUrl), without a trailing slash. */
  baseUrl: string
  /** null: none needed (Ollama, a local server). */
  apiKey: string | null
  model: string
  messages: AiChatTurn[]
  maxTokens?: number
  /** Control tab mode (Codex only): the browser tools the model may call during this turn. */
  tools?: AiToolRuntime
}

/** A tool the model may call (Codex `dynamicTools`). */
export interface AiDynamicTool {
  name: string
  description: string
  /** JSON Schema of its arguments. */
  inputSchema: unknown
}

/** What a tool call answers the model. */
export interface AiToolResult {
  success: boolean
  text: string
}

/** The tools of one turn and how to run them (Zak's TabController). */
export interface AiToolRuntime {
  tools: AiDynamicTool[]
  /** Runs one call; never throws (a failure is a result with `success: false`). */
  call(name: string, args: unknown, signal: AbortSignal): Promise<AiToolResult>
}

export interface AiStreamCallbacks {
  /** The next piece of the answer, and of its reasoning when the model shows it. */
  onDelta(text: string, reasoning?: string): void
}

export interface AiListModelsOptions {
  baseUrl: string
  apiKey: string | null
}

/** One wire protocol. Throws `AiHttpError` for a refused request; resolves once the answer is complete. */
export interface AiProviderAdapter {
  id: AiProviderId
  kind: AiProviderKind
  streamChat(request: AiStreamRequest, callbacks: AiStreamCallbacks, signal: AbortSignal): Promise<void>
  listModels?(options: AiListModelsOptions, signal: AbortSignal): Promise<string[]>
}

/**
 * A provider reached through the user's own subscription (an official CLI signed in to their
 * account): no key, an account instead.
 */
export interface AiSubscriptionAdapter extends AiProviderAdapter {
  getAuthStatus(): Promise<AiSubscriptionStatus>
  /** Starts the provider's own sign-in; `openUrl` shows its page (https only). */
  startLogin(openUrl: (url: string) => void): Promise<AiSubscriptionStatus>
  logout(): Promise<AiSubscriptionStatus>
  /** The account changed (a sign-in finished, a sign-out): read the status again. */
  onAuthChanged?(listener: () => void): () => void
  /** Stops whatever runs in the background (quitting Zak). */
  dispose?(): void
}

export const isSubscriptionAdapter = (adapter: AiProviderAdapter): adapter is AiSubscriptionAdapter =>
  typeof (adapter as Partial<AiSubscriptionAdapter>).getAuthStatus === 'function'

/** The provider answered with an HTTP error (`detail`: its own message, if any, as it gave it). */
export class AiHttpError extends Error {
  constructor(
    readonly status: number,
    readonly detail: string
  ) {
    super(`HTTP ${status}${detail ? `: ${detail}` : ''}`)
    this.name = 'AiHttpError'
  }
}

export type AiErrorKind = 'auth' | 'rate_limit' | 'not_found' | 'network' | 'bad_request' | 'server' | 'stream' | 'config' | 'cancelled'

/** An error ready for the user: its message names the provider and what to do, never a key. */
export class AiProviderError extends Error {
  constructor(
    readonly kind: AiErrorKind,
    message: string,
    readonly status?: number
  ) {
    super(message)
    this.name = 'AiProviderError'
  }
}

/** The provider reported an error in the middle of the stream. */
export class AiStreamError extends Error {
  constructor(readonly detail: string) {
    super(detail)
    this.name = 'AiStreamError'
  }
}

/** The response's error, read from its body (`{ error: { message } }`, `{ error: "…" }`, `{ message }`). */
export async function throwForStatus(response: Response): Promise<void> {
  if (response.ok) return
  let body = ''
  try {
    body = (await response.text()).slice(0, 4_000)
  } catch {
    // No body to read: the status says enough.
  }
  throw new AiHttpError(response.status, errorDetail(body))
}

export function errorDetail(body: string): string {
  try {
    const json = JSON.parse(body) as unknown
    const pick = (value: unknown): string | null => {
      if (typeof value === 'string') return value
      if (typeof value === 'object' && value !== null) {
        const o = value as Record<string, unknown>
        return pick(o['message']) ?? pick(o['error'])
      }
      return null
    }
    const found = Array.isArray(json) ? pick(json[0]) : pick(json)
    if (found) return found.slice(0, 500)
  } catch {
    // Not JSON: a short plain-text body is still useful.
  }
  return body.trim().startsWith('<') ? '' : body.trim().slice(0, 300)
}

export const jsonHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
  ...extra
})
