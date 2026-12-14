import { t } from '@shared/i18n'
import { AI_PROVIDER_IDS, AI_PROVIDERS, hasEditableBaseUrl, validateProviderBaseUrl, type AiProviderId, type AiProviderMeta, type AiSubscriptionStatus } from '@shared/ai'
import { createAnthropicAdapter } from './anthropic'
import { createCodexAdapter, type CodexAdapterOptions } from './codex'
import { createGeminiCliAdapter, type GeminiCliAdapterOptions } from './geminiCli'
import { createOllamaAdapter } from './ollama'
import { createOpenAiCompatibleAdapter } from './openaiCompatible'
import {
  AiHttpError,
  AiProviderError,
  AiStreamError,
  isSubscriptionAdapter,
  type AiChatTurn,
  type AiProviderAdapter,
  type AiStreamCallbacks,
  type AiSubscriptionAdapter,
  type AiToolRuntime,
  type FetchFn
} from './types'

export { AiProviderError, type AiErrorKind } from './types'

export const isAbortError = (err: unknown): boolean =>
  err instanceof Error && (err.name === 'AbortError' || (err as { code?: string }).code === 'ABORT_ERR')

/** The secrets of a call, and anything shaped like an API key, out of a provider's message. */
export function redactSecrets(text: string, secrets: (string | null | undefined)[] = []): string {
  let clean = text
  for (const secret of secrets) if (secret && secret.length >= 4) clean = clean.split(secret).join('••••')
  return clean
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, '••••')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, '••••')
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 ••••')
}

const NETWORK_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET'])

function isNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const cause = (err as { cause?: { code?: string } }).cause
  const code = (err as { code?: string }).code ?? cause?.code
  return (code !== undefined && NETWORK_CODES.has(code)) || (err.name === 'TypeError' && /fetch failed|network/i.test(err.message))
}

/** Turns whatever a call threw into an `AiProviderError` with a clear, key-free message. */
export function normalizeProviderError(err: unknown, providerId: AiProviderId, providerName: string, apiKey: string | null): AiProviderError {
  if (err instanceof AiProviderError) return err
  if (isAbortError(err)) return new AiProviderError('cancelled', t('Réponse arrêtée.'))
  const detail = (text: string): string => redactSecrets(text, [apiKey]).replace(/\s+/g, ' ').trim().slice(0, 300)
  if (err instanceof AiHttpError) {
    const { status } = err
    if (status === 401 || status === 403) {
      return new AiProviderError('auth', t('{provider} refuse la clé API. Vérifie-la dans les réglages de l’assistant.', { provider: providerName }), status)
    }
    if (status === 429) return new AiProviderError('rate_limit', t('{provider} limite les requêtes pour le moment. Réessaie dans un moment.', { provider: providerName }), status)
    if (status === 404) return new AiProviderError('not_found', t('Modèle ou adresse introuvable chez {provider}.', { provider: providerName }), status)
    if (status >= 500) {
      return new AiProviderError('server', t('{provider} ne répond pas correctement (erreur {status}). Réessaie dans un moment.', { provider: providerName, status }), status)
    }
    const said = detail(err.detail)
    return new AiProviderError(
      'bad_request',
      said ? t('{provider} a refusé la requête : {detail}', { provider: providerName, detail: said }) : t('{provider} a refusé la requête (erreur {status}).', { provider: providerName, status }),
      status
    )
  }
  if (err instanceof AiStreamError) {
    const said = detail(err.detail)
    return new AiProviderError('stream', said ? t('{provider} a interrompu la réponse : {detail}', { provider: providerName, detail: said }) : t('{provider} a interrompu la réponse.', { provider: providerName }))
  }
  if (isNetworkError(err)) {
    return new AiProviderError(
      'network',
      providerId === 'ollama'
        ? t('Impossible de joindre Ollama. Vérifie qu’il est lancé sur cet ordinateur.')
        : t('Impossible de joindre {provider}. Vérifie ta connexion et l’adresse du fournisseur.', { provider: providerName })
    )
  }
  // Anything else (a body that isn't what the protocol says): no internal message, which could
  // carry request details.
  return new AiProviderError('server', t('{provider} a renvoyé une réponse inattendue.', { provider: providerName }))
}

export interface AiCallTarget {
  providerId: AiProviderId
  /** As shown to the user (the custom provider's own name). */
  providerName: string
  baseUrl: string
  apiKey: string | null
}

export interface ProviderRegistryOptions {
  codex?: CodexAdapterOptions
  gemini?: GeminiCliAdapterOptions
  /** The empty private folder the CLIs run in (`<userData>/ai-sandbox`). */
  sandboxDir?: string
  /** Zak's version, as Codex is told. */
  clientVersion?: string
  /** The providers' catalog (unit tests: the « Bientôt » ones turned on, to test their adapters). */
  catalog?: Record<AiProviderId, AiProviderMeta>
}

/**
 * The provider adapters by id. Every call goes through here: the base URL is validated again
 * (config.json can be edited by hand), a missing key is caught before anything is sent, and errors
 * come out normalized. ChatGPT / Codex and Gemini go through the user's subscription (their
 * official CLI); the API-key providers stay wired but « Bientôt » (`comingSoon`) refuses them.
 */
export class ProviderRegistry {
  private readonly adapters: Record<AiProviderId, AiProviderAdapter>
  private readonly catalog: Record<AiProviderId, AiProviderMeta>

  constructor(
    fetchFn: FetchFn = (input, init) => fetch(input, init),
    overrides: Partial<Record<AiProviderId, AiProviderAdapter>> = {},
    options: ProviderRegistryOptions = {}
  ) {
    this.catalog = options.catalog ?? AI_PROVIDERS
    this.adapters = {
      codex: overrides.codex ?? createCodexAdapter({ sandboxDir: options.sandboxDir, clientVersion: options.clientVersion, ...options.codex }),
      gemini: overrides.gemini ?? createGeminiCliAdapter({ sandboxDir: options.sandboxDir, ...options.gemini }),
      openai: createOpenAiCompatibleAdapter('openai', fetchFn),
      deepseek: createOpenAiCompatibleAdapter('deepseek', fetchFn),
      mistral: createOpenAiCompatibleAdapter('mistral', fetchFn),
      openrouter: createOpenAiCompatibleAdapter('openrouter', fetchFn),
      custom: createOpenAiCompatibleAdapter('custom', fetchFn),
      anthropic: createAnthropicAdapter(fetchFn),
      ollama: createOllamaAdapter(fetchFn),
      ...overrides
    }
  }

  adapter(id: AiProviderId): AiProviderAdapter {
    return this.adapters[id]
  }

  private subscription(id: AiProviderId): AiSubscriptionAdapter | null {
    const adapter = this.adapters[id]
    return this.catalog[id].authMode === 'subscription' && isSubscriptionAdapter(adapter) ? adapter : null
  }

  /** The account of a subscription provider (null for an API-key provider). Never a token. */
  async getSubscriptionStatus(id: AiProviderId): Promise<AiSubscriptionStatus | null> {
    const adapter = this.subscription(id)
    if (!adapter) return null
    try {
      return await adapter.getAuthStatus()
    } catch (err) {
      throw normalizeProviderError(err, id, AI_PROVIDERS[id].name, null)
    }
  }

  async startLogin(id: AiProviderId, openUrl: (url: string) => void): Promise<AiSubscriptionStatus> {
    const adapter = this.subscription(id)
    if (!adapter) throw new AiProviderError('config', t('Fournisseur inconnu.'))
    try {
      return await adapter.startLogin((url) => {
        if (/^https:\/\//i.test(url)) openUrl(url)
      })
    } catch (err) {
      throw normalizeProviderError(err, id, AI_PROVIDERS[id].name, null)
    }
  }

  async logout(id: AiProviderId): Promise<AiSubscriptionStatus> {
    const adapter = this.subscription(id)
    if (!adapter) throw new AiProviderError('config', t('Fournisseur inconnu.'))
    try {
      return await adapter.logout()
    } catch (err) {
      throw normalizeProviderError(err, id, AI_PROVIDERS[id].name, null)
    }
  }

  /** A subscription account changed (sign-in finished in a tab or the Terminal, sign-out). */
  onAuthChanged(listener: (id: AiProviderId) => void): () => void {
    const offs = AI_PROVIDER_IDS.flatMap((id) => {
      const off = this.subscription(id)?.onAuthChanged?.(() => listener(id))
      return off ? [off] : []
    })
    return () => offs.forEach((off) => off())
  }

  /** Quitting: the CLIs kept running in the background stop. */
  dispose(): void {
    for (const id of AI_PROVIDER_IDS) this.subscription(id)?.dispose?.()
  }

  /**
   * Checks what can be checked before calling: address, key, model. A cloud provider is always
   * called at its own address, whatever the target says (only Ollama and the custom server move).
   * A provider still « Bientôt » is refused; a subscription provider needs neither address nor key.
   */
  private prepare(target: AiCallTarget): string {
    if (this.catalog[target.providerId].comingSoon) {
      throw new AiProviderError('config', t('{provider} sera bientôt disponible.', { provider: target.providerName }))
    }
    if (this.catalog[target.providerId].authMode === 'subscription') return ''
    if (!hasEditableBaseUrl(target.providerId)) target = { ...target, baseUrl: this.catalog[target.providerId].defaultBaseUrl }
    if (target.baseUrl.trim() === '') throw new AiProviderError('config', t('Indique l’adresse de {provider} dans les réglages de l’assistant.', { provider: target.providerName }))
    let baseUrl: string
    try {
      baseUrl = validateProviderBaseUrl(target.baseUrl)
    } catch (err) {
      throw new AiProviderError('config', (err as Error).message)
    }
    if (this.catalog[target.providerId].requiresApiKey && !target.apiKey) {
      throw new AiProviderError('config', t('Ajoute une clé API pour {provider} dans les réglages de l’assistant.', { provider: target.providerName }))
    }
    return baseUrl
  }

  async streamChat(
    target: AiCallTarget & { model: string; messages: AiChatTurn[]; maxTokens?: number; tools?: AiToolRuntime },
    callbacks: AiStreamCallbacks,
    signal: AbortSignal
  ): Promise<void> {
    const baseUrl = this.prepare(target)
    if (target.model.trim() === '' || target.model.trim().startsWith('-')) throw new AiProviderError('config', t('Choisis un modèle pour {provider}.', { provider: target.providerName }))
    try {
      await this.ensureSignedIn(target)
      await this.adapters[target.providerId].streamChat(
        {
          baseUrl,
          apiKey: target.apiKey,
          model: target.model.trim(),
          messages: target.messages,
          maxTokens: target.maxTokens,
          // Only Codex can call Zak's browser tools: no other adapter is ever given them.
          ...(target.tools && this.adapters[target.providerId].kind === 'codex' ? { tools: target.tools } : {})
        },
        callbacks,
        signal
      )
    } catch (err) {
      throw normalizeProviderError(err, target.providerId, target.providerName, target.apiKey)
    }
    if (signal.aborted) throw new AiProviderError('cancelled', t('Réponse arrêtée.'))
  }

  /** A subscription provider is asked for its account first: a clear message instead of a failed turn. */
  private async ensureSignedIn(target: AiCallTarget): Promise<void> {
    const adapter = this.subscription(target.providerId)
    if (!adapter) return
    const status = await adapter.getAuthStatus()
    if (!status.installed) {
      throw new AiProviderError(
        'config',
        target.providerId === 'codex'
          ? t('Installe Codex CLI (`npm install -g @openai/codex`) puis connecte ton compte ChatGPT dans les réglages.')
          : t('Installe Gemini CLI (`npm install -g @google/gemini-cli`) puis connecte ton compte Google dans les réglages.')
      )
    }
    if (!status.signedIn) {
      throw new AiProviderError(
        'auth',
        target.providerId === 'codex' ? t('Connecte ton compte ChatGPT dans les réglages de l’assistant.') : t('Connecte ton compte Google dans les réglages de l’assistant.')
      )
    }
  }

  /** The models the provider offers (installed ones for Ollama), sorted, without duplicates. */
  async listModels(target: AiCallTarget, signal: AbortSignal): Promise<string[]> {
    const baseUrl = this.prepare(target)
    const adapter = this.adapters[target.providerId]
    if (!adapter.listModels) return []
    try {
      await this.ensureSignedIn(target)
      const models = await adapter.listModels({ baseUrl, apiKey: target.apiKey }, signal)
      return [...new Set(models.map((m) => m.trim()).filter((m) => m !== ''))]
    } catch (err) {
      throw normalizeProviderError(err, target.providerId, target.providerName, target.apiKey)
    }
  }
}
