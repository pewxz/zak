import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import type { AiSubscriptionStatus } from '@shared/ai'
import { t } from '@shared/i18n'
import { buildCliEnv, ensureSandboxDir, formatConversationForCli, resolveAppCli, spawnCommand } from './cliBin'
import { AiProviderError, AiStreamError, type AiSubscriptionAdapter, type AiToolRuntime } from './types'

export type SpawnFn = (command: string, args: string[], options: SpawnOptions) => ChildProcess

export interface CodexAdapterOptions {
  spawn?: SpawnFn
  /** The `codex` binary, or null when it is not installed. */
  resolveBin?: () => string | null
  env?: NodeJS.ProcessEnv
  /**
   * Empty private folder the app-server works in (never the user's files: it is a chat, not a
   * coding agent). Zak passes `<userData>/ai-sandbox`; without it (unit tests), a private temp one.
   */
  sandboxDir?: string
  clientVersion?: string
  /** Longest wait for an answer to a request (not for a whole turn). */
  requestTimeoutMs?: number
  /** Longest silence during a turn (no text, no reasoning, no event) before it is given up. */
  turnTimeoutMs?: number
  /** Longest line the app-server may send (a runaway output must not fill the memory). */
  maxLineLength?: number
  platform?: NodeJS.Platform
}

/**
 * Everything that lets Codex act on its own, turned off for the whole app-server: shell and exec
 * tools, web search, apps, plugins, hooks (`~/.codex/hooks.json`), browser and computer use,
 * images, sub-agents…
 */
const CODEX_BASE_LOCKDOWN_ARGS = [
  'app-server',
  '-c',
  'web_search="disabled"',
  '-c',
  'features.shell_tool=false',
  '-c',
  'features.unified_exec=false',
  '-c',
  'features.apps=false',
  '-c',
  'features.plugins=false',
  '-c',
  'features.hooks=false',
  '-c',
  'features.browser_use=false',
  '-c',
  'features.computer_use=false',
  '-c',
  'features.image_generation=false',
  '-c',
  'features.view_image=false',
  '-c',
  'features.sleep_tool=false',
  '-c',
  'features.multi_agent=false'
]

/**
 * The read-only app-server: Zak's assistant only reads what Zak puts in the prompt and writes
 * text (no dynamic tool either).
 */
export const CODEX_LOCKDOWN_ARGS = [...CODEX_BASE_LOCKDOWN_ARGS, '-c', 'features.code_mode_host=false']

/**
 * The « Contrôler l'onglet » app-server, started only when the user turns it on: the same
 * lockdown (shell, exec, MCP, hooks, apps, plugins, browser_use, computer_use and web search stay
 * off), with Codex's code mode left on so that it can call the six browser tools Zak registers in
 * the thread (`dynamicTools`), which Zak runs itself on the one tab it locked. Code mode is
 * Codex's own sandboxed JavaScript `exec` (no file, process or network access of its own): any
 * other tool item still stops the turn, and Zak answers no other server request.
 */
export const CODEX_CONTROL_LOCKDOWN_ARGS = [...CODEX_BASE_LOCKDOWN_ARGS]

/**
 * The items a turn of Zak's assistant may hold: the question, the answer, the model's reasoning
 * (and the summary Codex makes of a long context). Anything else is a tool: the turn is stopped.
 */
const ALLOWED_ITEMS = new Set(['userMessage', 'agentMessage', 'reasoning', 'contextCompaction'])
/** A control turn may also call the browser tools Zak registered (and nothing else). */
const ALLOWED_CONTROL_ITEMS = new Set([...ALLOWED_ITEMS, 'dynamicToolCall'])

/** How a Codex account that is not a ChatGPT subscription is shown. */
const OTHER_ACCOUNTS: Record<string, () => string> = {
  apiKey: () => t('Clé API'),
  amazonBedrock: () => 'Amazon Bedrock',
  gcp: () => 'Google Cloud'
}

type Json = Record<string, unknown>
type ServerKind = 'read' | 'control'
type NotificationListener = (method: string, params: Json, source: Server) => void
/** Answers one `item/tool/call` request of the control server (its JSON-RPC id, its params). */
type ToolCallHandler = (id: string | number, params: Json) => void

interface Pending {
  resolve(value: unknown): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
}

interface Server {
  kind: ServerKind
  child: ChildProcess
  pending: Map<number, Pending>
  ready: Promise<void>
  alive: boolean
}

/** Sent to the listeners of a running turn when the app-server stops. */
const EXIT = '\u0000exit'

const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The app-server refused a request: its message is shown as the provider's own. */
class CodexRpcError extends AiStreamError {
  constructor(
    readonly code: number | null,
    message: string
  ) {
    super(message)
    this.name = 'CodexRpcError'
  }
}

/**
 * ChatGPT (Plus / Pro…) through the user's own Codex CLI: one `codex app-server` kept warm in the
 * background (JSON-RPC over stdio, one JSON object per line), started on the first call and again
 * after a crash. « Contrôler l'onglet » uses a second one (CODEX_CONTROL_LOCKDOWN_ARGS), started
 * only when turned on (and stopped on sign-out or another sign-in), whose threads may call Zak's
 * browser tools. Each question is an ephemeral, read-only thread: no shell, hook or MCP server is
 * turned on (the user's MCP servers disabled in the thread), no approval is ever granted, and a
 * turn that starts any other tool is stopped. The sign-in is OpenAI's own page, opened in a Zak
 * tab; the tokens stay in Codex's files and never reach Zak.
 */
export function createCodexAdapter(options: CodexAdapterOptions = {}): AiSubscriptionAdapter {
  const spawn = options.spawn ?? nodeSpawn
  const resolveBin = options.resolveBin ?? (() => resolveAppCli('codex'))
  const requestTimeoutMs = options.requestTimeoutMs ?? 30_000
  const turnTimeoutMs = options.turnTimeoutMs ?? 120_000
  const maxLineLength = options.maxLineLength ?? 10 * 1024 * 1024
  let sandbox: string | null = null
  const cwd = (): string => (sandbox ??= ensureSandboxDir(options.sandboxDir))
  const listeners = new Set<NotificationListener>()
  const authListeners = new Set<() => void>()
  /** The read-only server, and the control one (started only for « Contrôler l'onglet »). */
  const servers: Record<ServerKind, Server | null> = { read: null, control: null }
  /** The running control turns, by thread: the only ones whose tool calls Zak answers. */
  const toolHandlers = new Map<string, ToolCallHandler>()
  let nextId = 1
  let loggingIn = false
  let loginId: string | null = null

  const authChanged = (): void => {
    for (const listener of [...authListeners]) listener()
  }

  const notify = (method: string, params: Json, source: Server): void => {
    if (method === 'account/login/completed') {
      if (!loginId || params['loginId'] === null || params['loginId'] === undefined || params['loginId'] === loginId) {
        loggingIn = false
        loginId = null
      }
      // Another account signed in: the control server must not keep the old one's session.
      if (source.kind !== 'control') stopServer('control')
      authChanged()
    } else if (method === 'account/updated') authChanged()
    for (const listener of [...listeners]) listener(method, params, source)
  }

  function write(target: Server, message: Json): void {
    if (!target.alive || !target.child.stdin || target.child.stdin.destroyed) throw new AiStreamError('Codex is not running.')
    target.child.stdin.write(JSON.stringify(message) + '\n')
  }

  function call<T>(target: Server, method: string, params: unknown, timeoutMs = requestTimeoutMs): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const id = nextId++
      const timer = setTimeout(() => {
        target.pending.delete(id)
        reject(new AiStreamError(`Codex did not answer (${method}).`))
      }, timeoutMs)
      target.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer })
      try {
        write(target, { id, method, params })
      } catch (err) {
        clearTimeout(timer)
        target.pending.delete(id)
        reject(err as Error)
      }
    })
  }

  function stopped(target: Server, reason: string): void {
    if (!target.alive) return
    target.alive = false
    if (servers[target.kind] === target) servers[target.kind] = null
    for (const { reject, timer } of target.pending.values()) {
      clearTimeout(timer)
      reject(new AiStreamError(reason))
    }
    target.pending.clear()
    for (const listener of [...listeners]) listener(EXIT, { reason }, target)
    if (loggingIn) {
      loggingIn = false
      loginId = null
      authChanged()
    }
  }

  function handleLine(target: Server, line: string): void {
    if (line.trim() === '') return
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (!isRecord(message)) return
    const { id, method } = message
    if (typeof method === 'string') {
      const params = isRecord(message['params']) ? message['params'] : {}
      if (id !== undefined && id !== null) {
        // A call of one of Zak's browser tools, in a running control turn: that turn answers it.
        const handler =
          target.kind === 'control' && method === 'item/tool/call' && typeof params['threadId'] === 'string' ? toolHandlers.get(params['threadId']) : undefined
        if (handler && (typeof id === 'string' || typeof id === 'number')) return handler(id, params)
        // Any other request from the server (approvals, other tools…): Zak grants nothing.
        refuse(target, id)
        return
      }
      notify(method, params, target)
      return
    }
    if (typeof id !== 'number') return
    const pending = target.pending.get(id)
    if (!pending) return
    target.pending.delete(id)
    clearTimeout(pending.timer)
    if (isRecord(message['error'])) {
      const error = message['error']
      pending.reject(new CodexRpcError(typeof error['code'] === 'number' ? error['code'] : null, typeof error['message'] === 'string' ? error['message'] : 'Codex error'))
    } else pending.resolve(message['result'])
  }

  /** Stops one of the two servers (the next call that needs it starts a fresh one). */
  function stopServer(kind: ServerKind): void {
    const target = servers[kind]
    if (!target) return
    stopped(target, 'Codex stopped.')
    target.child.stdin?.end()
    target.child.kill('SIGTERM')
    const force = setTimeout(() => {
      if (target.child.exitCode === null && target.child.signalCode === null) target.child.kill('SIGKILL')
    }, 2_000)
    force.unref?.()
  }

  function refuse(target: Server, id: unknown): void {
    try {
      write(target, { id, error: { code: -32601, message: 'Not supported by Zak.' } })
    } catch {
      // The server is gone: nothing to answer.
    }
  }

  function start(kind: ServerKind = 'read'): Server {
    const running = servers[kind]
    if (running?.alive) return running
    const bin = resolveBin()
    if (!bin) throw new AiProviderError('config', t('Installe Codex CLI (`npm install -g @openai/codex`) puis connecte ton compte ChatGPT dans les réglages.'))
    const launch = spawnCommand(bin, kind === 'control' ? CODEX_CONTROL_LOCKDOWN_ARGS : CODEX_LOCKDOWN_ARGS, options.platform)
    const child = spawn(launch.command, launch.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...buildCliEnv(bin, options.env ?? process.env), ...launch.extraEnv },
      cwd: cwd(),
      windowsHide: true
    })
    const target: Server = { kind, child, pending: new Map(), ready: Promise.resolve(), alive: true }
    servers[kind] = target
    let buffer = ''
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      if (!target.alive) return
      buffer += chunk
      let newline = buffer.indexOf('\n')
      while (newline !== -1) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        handleLine(target, line)
        newline = buffer.indexOf('\n')
      }
      // A line that never ends: the server is stopped (the next call starts a new one).
      if (buffer.length > maxLineLength) {
        buffer = ''
        stopped(target, 'Codex sent an answer that is too large.')
        child.kill('SIGTERM')
      }
    })
    // Read and dropped: never logged (it could hold account details).
    child.stderr?.on('data', () => {})
    child.stdin?.on('error', () => stopped(target, 'Codex stopped.'))
    child.on('error', () => stopped(target, 'Codex could not start.'))
    child.on('exit', () => stopped(target, 'Codex stopped unexpectedly.'))
    target.ready = (async () => {
      await call(target, 'initialize', {
        clientInfo: { name: 'zak', title: 'Zak', version: options.clientVersion ?? '0.0.0' },
        // `dynamicTools` are an experimental part of the protocol: only the control server asks for them.
        capabilities: kind === 'control' ? { experimentalApi: true, requestAttestation: false } : null
      })
      write(target, { method: 'initialized' })
    })()
    // A failed start leaves no half-initialized server behind.
    target.ready.catch(() => {
      if (target.alive) {
        stopped(target, 'Codex could not start.')
        target.child.kill('SIGTERM')
      }
    })
    return target
  }

  async function rpc<T>(method: string, params: unknown, timeoutMs?: number, kind: ServerKind = 'read'): Promise<T> {
    const target = start(kind)
    await target.ready
    return call<T>(target, method, params, timeoutMs)
  }

  const missing = (): AiSubscriptionStatus => ({ installed: false, signedIn: false, account: null, plan: null, loggingIn: false })

  /** The account as shown: the ChatGPT e-mail, or what else Codex is signed in with (never a raw enum). */
  function accountLabel(account: Json): string {
    if (account['type'] === 'chatgpt') return typeof account['email'] === 'string' && account['email'] !== '' ? account['email'] : 'ChatGPT'
    const other = typeof account['type'] === 'string' ? OTHER_ACCOUNTS[account['type']] : undefined
    return other ? other() : 'Codex'
  }

  async function getAuthStatus(): Promise<AiSubscriptionStatus> {
    if (!servers.read?.alive && !resolveBin()) return missing()
    const res = await rpc<{ account?: unknown }>('account/read', { refreshToken: false })
    const account = isRecord(res?.account) ? res.account : null
    const chatgpt = account?.['type'] === 'chatgpt'
    return {
      installed: true,
      signedIn: account !== null,
      account: account ? accountLabel(account) : null,
      plan: chatgpt && typeof account['planType'] === 'string' ? account['planType'] : null,
      loggingIn
    }
  }

  /**
   * The MCP servers of the user's Codex config (`~/.codex/config.toml`), to turn each one off in
   * Zak's threads. A server too old to answer `config/read` has none Zak can name.
   */
  async function configuredMcpServers(kind: ServerKind): Promise<string[]> {
    try {
      const res = await rpc<{ config?: unknown }>('config/read', { cwd: cwd() }, undefined, kind)
      const servers = isRecord(res) && isRecord(res.config) ? res.config['mcp_servers'] : null
      return isRecord(servers) ? Object.keys(servers) : []
    } catch (err) {
      if (err instanceof CodexRpcError) return []
      throw err
    }
  }

  return {
    id: 'codex',
    kind: 'codex',
    getAuthStatus,

    async startLogin(openUrl) {
      const res = await rpc<{ type?: string; loginId?: string; authUrl?: string }>('account/login/start', { type: 'chatgpt' })
      const url = typeof res?.authUrl === 'string' ? res.authUrl : ''
      if (!/^https:\/\//i.test(url)) throw new AiProviderError('auth', t('Codex n’a pas donné de page de connexion valide.'))
      loggingIn = true
      loginId = typeof res.loginId === 'string' ? res.loginId : null
      openUrl(url)
      return getAuthStatus()
    },

    async logout() {
      await rpc('account/logout', {})
      // The control server signed in with that account: gone with it.
      stopServer('control')
      loggingIn = false
      loginId = null
      const status = await getAuthStatus()
      authChanged()
      return status
    },

    onAuthChanged(listener) {
      authListeners.add(listener)
      return () => authListeners.delete(listener)
    },

    async listModels() {
      const res = await rpc<{ data?: unknown }>('model/list', { limit: 50 })
      const data = Array.isArray(res?.data) ? res.data.filter(isRecord) : []
      return data
        .filter((m) => m['hidden'] !== true && typeof m['model'] === 'string')
        .sort((a, b) => Number(b['isDefault'] === true) - Number(a['isDefault'] === true))
        .map((m) => m['model'] as string)
    },

    async streamChat(request, { onDelta }, signal) {
      if (signal.aborted) return
      const { systemPrompt, userPrompt } = formatConversationForCli(request.messages)
      // « Contrôler l'onglet »: the control server, with Zak's browser tools registered in the thread.
      const tools: AiToolRuntime | null = request.tools && request.tools.tools.length > 0 ? request.tools : null
      const kind: ServerKind = tools ? 'control' : 'read'
      const mcpServers = await configuredMcpServers(kind)
      // `on-request`: anything that would need an approval asks for it, and Zak refuses every ask
      // (`never` would let the model run commands without asking).
      const thread = await rpc<{ thread?: { id?: unknown } }>(
        'thread/start',
        {
          model: request.model,
          ephemeral: true,
          approvalPolicy: 'on-request',
          sandbox: 'read-only',
          cwd: cwd(),
          baseInstructions: systemPrompt,
          ...(mcpServers.length > 0 ? { config: { mcp_servers: Object.fromEntries(mcpServers.map((name) => [name, { enabled: false }])) } } : {}),
          ...(tools ? { dynamicTools: tools.tools.map((tool) => ({ type: 'function', name: tool.name, description: tool.description, inputSchema: tool.inputSchema })) } : {})
        },
        undefined,
        kind
      )
      const threadId = thread?.thread?.id
      if (typeof threadId !== 'string') throw new AiStreamError('Codex did not start a conversation.')
      const target = servers[kind]
      const call = <T>(method: string, params: unknown): Promise<T> => rpc<T>(method, params, undefined, kind)
      // Stopped while the thread was starting: no turn at all.
      if (signal.aborted) {
        void call('thread/unsubscribe', { threadId }).catch(() => {})
        return
      }
      const allowedItems = tools ? ALLOWED_CONTROL_ITEMS : ALLOWED_ITEMS
      await new Promise<void>((resolve, reject) => {
        let turnId: string | null = null
        let done = false
        /** The answer's current text item: a new one starts a new paragraph. */
        let messageItem: string | null = null
        let wroteText = false
        let watchdog: ReturnType<typeof setTimeout> | null = null
        /** Tool calls being run (or waiting for the user's « Autoriser »): the watchdog waits too. */
        let toolsRunning = 0
        const interrupt = (): void => {
          if (turnId) void call('turn/interrupt', { threadId, turnId }).catch(() => {})
        }
        /** Silence for too long (a stuck server, a lost turn): the answer is given up. */
        const arm = (): void => {
          if (watchdog) clearTimeout(watchdog)
          watchdog = null
          if (toolsRunning > 0) return
          watchdog = setTimeout(() => {
            interrupt()
            finish(new AiStreamError('Codex stopped answering.'))
          }, turnTimeoutMs)
        }
        const finish = (err?: Error): void => {
          if (done) return
          done = true
          if (watchdog) clearTimeout(watchdog)
          listeners.delete(listener)
          if (toolHandlers.get(threadId) === onToolCall) toolHandlers.delete(threadId)
          signal.removeEventListener('abort', onAbort)
          // The thread is not needed any more: the server can forget it.
          if (target?.alive) void call('thread/unsubscribe', { threadId }).catch(() => {})
          if (err) reject(err)
          else resolve()
        }
        const onAbort = (): void => {
          interrupt()
          finish()
        }
        /** One of Zak's browser tools, called by the model: run by Zak, its result sent back. */
        const onToolCall: ToolCallHandler = (id, params) => {
          const name = typeof params['tool'] === 'string' ? params['tool'] : ''
          // Only this turn's calls (once its id is known): never one of an older turn of the thread.
          const otherTurn = turnId !== null && params['turnId'] !== turnId
          if (!tools || done || target === null || otherTurn || !tools.tools.some((tool) => tool.name === name)) {
            if (target) refuse(target, id)
            return
          }
          toolsRunning++
          arm()
          void tools
            .call(name, params['arguments'], signal)
            .catch(() => ({ success: false, text: 'The tool failed.' }))
            .then((result) => {
              toolsRunning--
              try {
                write(target, { id, result: { success: result.success, contentItems: [{ type: 'inputText', text: result.text }] } })
              } catch {
                // The server is gone: the turn ends with it.
              }
              if (!done) arm()
            })
        }
        // Listening before the turn starts: its first pieces are never missed.
        const listener: NotificationListener = (method, params, source) => {
          if (source !== target) return
          if (method === EXIT) return finish(new AiStreamError(String(params['reason'] ?? 'Codex stopped.')))
          if (params['threadId'] !== threadId || done) return
          arm()
          const delta = typeof params['delta'] === 'string' ? params['delta'] : ''
          switch (method) {
            case 'item/started':
            case 'item/completed': {
              const item = isRecord(params['item']) ? params['item'] : {}
              if (!allowedItems.has(String(item['type']))) {
                // A tool call (command, file, MCP, web…): Zak's assistant only writes text (and, in
                // control mode, calls Zak's own browser tools).
                if (!turnId && typeof params['turnId'] === 'string') turnId = params['turnId']
                interrupt()
                finish(new AiStreamError('Codex tried to use a tool; Zak’s assistant only answers with text.'))
              }
              break
            }
            case 'item/agentMessage/delta': {
              if (!delta) break
              const itemId = typeof params['itemId'] === 'string' ? params['itemId'] : null
              let text = delta
              if (itemId !== null && itemId !== messageItem) {
                if (messageItem !== null && wroteText) text = '\n\n' + delta
                messageItem = itemId
              }
              wroteText = true
              onDelta(text)
              break
            }
            case 'item/reasoning/summaryTextDelta':
            case 'item/reasoning/textDelta':
              if (delta) onDelta('', delta)
              break
            case 'turn/started': {
              const turn = isRecord(params['turn']) ? params['turn'] : {}
              if (typeof turn['id'] === 'string') turnId = turn['id']
              break
            }
            case 'turn/completed': {
              const turn = isRecord(params['turn']) ? params['turn'] : {}
              const error = isRecord(turn['error']) ? turn['error'] : {}
              if (turn['status'] === 'failed') finish(new AiStreamError(typeof error['message'] === 'string' && error['message'] ? error['message'] : 'Codex failed'))
              else finish()
              break
            }
          }
        }
        listeners.add(listener)
        if (tools) toolHandlers.set(threadId, onToolCall)
        signal.addEventListener('abort', onAbort, { once: true })
        arm()
        call<{ turn?: { id?: unknown } }>('turn/start', {
          threadId,
          model: request.model,
          input: [{ type: 'text', text: userPrompt, text_elements: [] }]
        }).then(
          (res) => {
            if (typeof res?.turn?.id === 'string') turnId = res.turn.id
            // Stopped (or rejected by the tool guard) while the turn was starting: interrupt now that it has an id.
            if (signal.aborted || done) interrupt()
          },
          (err: Error) => finish(err)
        )
      })
    },

    dispose() {
      stopServer('read')
      stopServer('control')
    }
  }
}
