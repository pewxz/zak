import { enabledTools } from '@shared/tools'
import { appearanceCss } from '@shared/appearance'
import { shouldShowPostUpdateNotes } from '@shared/updates'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, components, dialog, ipcMain, nativeTheme, shell, webContents, type IpcMainInvokeEvent } from 'electron'
import { DOWNLOADS_PAGE_URL, NEWTAB_PAGE_URL, SETTINGS_PAGE_URL, UPDATES_PAGE_URL, WELCOME_PAGE_URL, type InvokeChannel, type InvokeChannels, type SendChannel, type SendChannels } from '@shared/ipc'
import type { GeneralSettings, McpState, WidevineStatus } from '@shared/types'
import { resolveLang, setLang, t, type LangSetting } from '@shared/i18n'
import { chromeUserAgent, identitySettled } from './userAgent'
import { SessionManager } from './sessions/SessionManager'
import { WindowManager } from './windows/WindowManager'
import { TranslateTool } from './tools/TranslateTool'
import { ScreenshotTool } from './tools/ScreenshotTool'
import { RecordTool } from './tools/RecordTool'
import { ColorTool } from './tools/ColorTool'
import { ColorsStore } from './store/colors'
import { colorRoutes } from './tools/colorRoutes'
import { Recordings } from './tools/Recordings'
import { ZakShare } from './share/ZakShare'
import { recordingRoutes } from './tools/recordingRoutes'
import { RecordingsStore } from './store/recordings'
import { ExtensionsHost } from './extensions/ExtensionsHost'
import { PipController } from './pip/PipController'
import { MiniPlayer } from './pip/MiniPlayer'
import { enableAdBlocker } from './adblock/AdBlocker'
import { SafeBrowsing, leaveDangerousPage } from './safety/SafeBrowsing'
import { detectBrowsers, isProfileOf, listProfiles, readChromiumBookmarks, readChromiumHistory, type InstalledBrowser } from './import/chromium'
import { PasswordStore } from './passwords/PasswordStore'
import { startCrashReporter } from './support/report'
import { DEFAULT_PROFILE_ID, Profiles } from './profiles/Profiles'
import { PasswordManager } from './passwords/PasswordManager'
import { Headlines } from './newtab/headlines'
import { keychainCipher, keychainIsSafe, passwordRoutes } from './passwords/routes'
import type { ImportProfiles } from '@shared/types'

/** Where the AI agents keep their configuration (ZAK_AGENTS_HOME: a fake home for the e2e tests). */
function agentPaths(): AgentPaths {
  const home = process.env['ZAK_AGENTS_HOME'] ?? app.getPath('home')
  const appData = process.env['ZAK_AGENTS_HOME'] ? join(home, 'AppData') : app.getPath('appData')
  return { home, platform: process.platform, appData }
}

/**
 * The welcome page opens once, at the first launch without a previous session. Not in the e2e
 * tests (they expect a new tab), unless ZAK_ONBOARDING asks for it.
 */
function shouldWelcome(settings: SettingsStore): boolean {
  if (process.env['ZAK_E2E'] === '1' && process.env['ZAK_ONBOARDING'] !== '1') return false
  return !settings.isOnboarded()
}

/**
 * Chromium browsers to import from, found without reading their data (ZAK_IMPORT_HOME: a fake
 * home folder for the e2e tests, its Applications folder only).
 */
function importBrowsers(): InstalledBrowser[] {
  const fakeHome = process.env['ZAK_IMPORT_HOME']
  const home = fakeHome ?? app.getPath('home')
  const localAppData = fakeHome ?? process.env['LOCALAPPDATA']
  return detectBrowsers({ platform: process.platform, home, localAppData, appDirs: fakeHome ? [join(fakeHome, 'Applications')] : undefined })
}

/** A browser's profiles, read on the user's click. */
function importProfiles(browserId: string): ImportProfiles {
  const browser = importBrowsers().find((b) => b.id === browserId)
  if (!browser) throw new Error(t('Profil inconnu'))
  return listProfiles(browser.userData)
}

/** Privacy & Security → Files & Folders, where Zak can be let read the other browsers' data. */
function openFilesPrivacy(): null {
  if (process.platform === 'darwin') void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders')
  return null
}
import { installAppMenu } from './menu/AppMenu'
import { showSplash } from './windows/Splash'
import { Updater } from './updates/Updater'
import { installShortcuts } from './shortcuts/Shortcuts'
import { openDatabase } from './store/db'
import { AiController } from './ai/AiController'
import { AiKeyStore } from './ai/AiKeyStore'
import { SqliteAiConversationStore } from './ai/AiConversationStore'
import { ProviderRegistry } from './ai/providers/registry'
import { FavoritesStore } from './store/favorites'
import { HistoryStore } from './store/history'
import { DownloadsStore } from './store/downloads'
import { SitesStore } from './store/sites'
import { SessionStore } from './store/sessions'
import { SessionRestore } from './sessions/SessionRestore'
import { enterQuietMode } from './windows/quietMode'
import { fetchSiteIcon } from './sidebar/siteIcon'
import { HttpAuth } from './auth/HttpAuth'
import { reloadPage, TabManager } from './tabs/TabManager'
import { twoFingerSwipeEnabled } from './tabs/swipeSetting'
import { toUrl } from '@shared/url'
import { SiteColorScheme } from './tabs/colorScheme'
import { CookieTool } from './tools/CookieTool'
import { recordHistory } from './history/HistoryRecorder'
import { FindController } from './find/FindController'
import { ZoomController } from './tabs/zoom'
import { PermissionsHandler } from './permissions/PermissionsHandler'
import { ScreenShare } from './permissions/ScreenShare'
import { DownloadsManager } from './downloads/DownloadsManager'
import { MediaController } from './media/MediaController'
import { suggest } from './omnibox/suggest'
import { SettingsStore } from './store/settings'
import { SidebarController } from './sidebar/SidebarController'
import { handleInternalProtocol, registerInternalScheme, setNewtabOverride, type InternalApiHandlers } from './internal/InternalProtocol'
import { ModsManager } from './mods/ModsManager'
import { ZakMcpServer } from './mcp/ZakMcpServer'
import { zakControl } from './mcp/control'
import { agentStatus, connectAgent, launcher, writeBridge, writeConnection, type AgentPaths } from './mcp/connect'
import { randomBytes } from 'node:crypto'
import { defaultBrowserStatus, LinkReceiver, makeDefaultBrowser } from './system/DefaultBrowser'

// Separate profile for the e2e tests (tests/e2e), so they never touch the real one.
// Downloads too, so tests never write into the real Downloads folder.
const testProfile = process.env['ZAK_USER_DATA']
if (testProfile) {
  app.setPath('userData', testProfile)
  mkdirSync(join(testProfile, 'Downloads'), { recursive: true })
  app.setPath('downloads', join(testProfile, 'Downloads'))
}

// Profiles (profiles/Profiles.ts): each one its own user data folder and process.
const profiles = new Profiles(process.env['ZAK_PROFILES_DIR'] ?? join(app.getPath('appData'), 'Zak Profiles'))
const currentProfile = testProfile ? DEFAULT_PROFILE_ID : Profiles.fromArgv(process.argv)
if (currentProfile !== DEFAULT_PROFILE_ID) app.setPath('userData', profiles.dir(currentProfile))

// Must be set before any session/webContents exists (CLAUDE.md §6.5).
app.userAgentFallback = chromeUserAgent()
// e2e tests: no Dock icon, windows that don't take the focus (windows/quietMode.ts).
enterQuietMode()
// zak://extensions… (privileged schemes must be registered before ready).
registerInternalScheme()
// Links from other apps once Zak is the default browser (they can arrive before ready).
// One process per profile: a second launch hands its URLs to this one and quits.
// Crashes are written locally, never uploaded (support/report.ts).
startCrashReporter()
const links = new LinkReceiver()
const primaryInstance = links.install()

let widevine: WidevineStatus = { ready: false, detail: 'pending' }

const WIDEVINE_WAIT_MS = 20_000

async function waitForWidevine(): Promise<void> {
  try {
    // castLabs ECS: downloads/registers the Widevine CDM on first launch (can take a few seconds).
    // Never wait forever (offline, captive portal, slow server): open the browser after 20 s, the
    // download goes on and DRM videos play once it's done.
    const ready = components.whenReady().then(() => true)
    const late = new Promise<false>((resolve) => setTimeout(() => resolve(false), WIDEVINE_WAIT_MS).unref())
    if (!(await Promise.race([ready, late]))) {
      widevine = { ready: false, detail: 'still downloading' }
      void ready.then(() => (widevine = { ready: true, detail: JSON.stringify(components.status()) })).catch(() => {})
      return
    }
    widevine = { ready: true, detail: JSON.stringify(components.status()) }
  } catch (err) {
    widevine = { ready: false, detail: String(err) }
  }
  console.log('[widevine]', widevine)
}

function handle<C extends InvokeChannel>(
  channel: C,
  fn: (event: IpcMainInvokeEvent, ...args: InvokeChannels[C]['args']) => InvokeChannels[C]['result'] | Promise<InvokeChannels[C]['result']>
): void {
  ipcMain.handle(channel, (event, ...args) => fn(event, ...(args as InvokeChannels[C]['args'])))
}

function on<C extends SendChannel>(channel: C, fn: (event: Electron.IpcMainEvent, payload: SendChannels[C]) => void): void {
  ipcMain.on(channel, (event, payload) => fn(event, payload as SendChannels[C]))
}

interface Services {
  windows: WindowManager
  sidebar: SidebarController
  favorites: FavoritesStore
  history: HistoryStore
  settings: SettingsStore
  find: FindController
  zoom: ZoomController
  permissions: PermissionsHandler
  downloads: DownloadsManager
  passwords: PasswordManager
  translateTool: TranslateTool
  screenshotTool: ScreenshotTool
  recordTool: RecordTool
  colorTool: ColorTool
  recordings: Recordings
  media: MediaController
  miniPlayer: MiniPlayer
  ai: AiController
}

function registerIpc({ windows, sidebar, favorites, history, settings, find, zoom, permissions, downloads, passwords, translateTool, screenshotTool, recordTool, colorTool, recordings, media, miniPlayer, ai }: Services): void {
  const windowOf = (event: IpcMainInvokeEvent | Electron.IpcMainEvent) => {
    const handle = windows.fromWebContents(event.sender)
    if (!handle) throw new Error('IPC from unknown window')
    return handle
  }
  const tabsOf = (event: IpcMainInvokeEvent | Electron.IpcMainEvent) => windowOf(event).tabs

  handle('tabs:create', (e, url) => {
    if (url !== undefined) return tabsOf(e).create(url).id
    windows.newTab(windowOf(e))
    return tabsOf(e).getActiveId()!
  })
  handle('tabs:detach', (e, id, point) => windows.detachTab(windowOf(e), id, point))
  handle('launcher:go', (e, input) => {
    const handle = windowOf(e)
    handle.overlay.close()
    const text = input.trim()
    if (text === '') windows.newTab(handle)
    else handle.tabs.create(toUrl(text, TabManager.searchEngine()))
  })
  handle('tabs:activate', (e, id, focusPage) => tabsOf(e).activate(id, focusPage !== false))
  handle('tabs:close', (e, id) => tabsOf(e).close(id))
  handle('tabs:navigate', (e, id, input) => tabsOf(e).navigate(id, input))
  handle('tabs:back', (e, id) => tabsOf(e).get(id)?.navigationHistory.goBack())
  handle('tabs:forward', (e, id) => tabsOf(e).get(id)?.navigationHistory.goForward())
  handle('tabs:reload', (e, id) => {
    const wc = tabsOf(e).get(id)
    if (wc) reloadPage(wc)
  })
  handle('tabs:stop', (e, id) => tabsOf(e).get(id)?.stop())
  handle('tabs:closeAll', (e) => tabsOf(e).closeAllButActive())
  handle('tabs:setPinned', (e, id, pinned) => tabsOf(e).setPinned(id, pinned))
  handle('tabs:toggleMute', (e, id) => tabsOf(e).toggleMute(id))
  handle('tabs:move', (e, id, index) => tabsOf(e).move(id, index))
  handle('tabs:split', (e, targetId, otherId) => void tabsOf(e).split(targetId, otherId))
  handle('tabs:setSplitRatio', (e, splitId, ratio) => tabsOf(e).setSplitRatio(splitId, ratio))
  handle('tabs:scrollTo', (e, id, top, smooth) => tabsOf(e).scrollTo(id, top, smooth))
  handle('tabs:showContextMenu', (e, id) => windows.showTabMenu(windowOf(e), id))
  handle('tabGroups:update', (e, groupId, changes) => tabsOf(e).updateGroup(groupId, changes))
  handle('tabGroups:showMenu', (e, groupId) => windows.showGroupMenu(windowOf(e), groupId))
  handle('tabs:getState', (e) => tabsOf(e).getState())
  handle('widevine:getStatus', () => widevine)

  handle('sidebar:getState', (e) => sidebar.state(windowOf(e)))
  handle('sidebar:setLayout', (e, layout) => {
    sidebar.setLayout(layout, windowOf(e))
  })
  handle('favorites:add', (_e, input) => sidebar.change(() => favorites.addFavorite(input, undefined, input.row)))
  handle('favorites:addFromTab', (e, tabId, folderId, index, row) => sidebar.addFromTab(windowOf(e), tabId, folderId, index, row))
  handle('favorites:update', (_e, id, input) => sidebar.change(() => favorites.updateFavorite(id, input)))
  handle('favorites:fetchIcon', (e, url) => {
    windowOf(e) // Zak's own interface only: this fetches from the main process.
    return fetchSiteIcon(url)
  })
  handle('favorites:remove', (_e, id) => sidebar.removeFavorite(id))
  handle('favorites:move', (_e, id, folderId, index, row) => sidebar.change(() => favorites.moveFavorite(id, folderId, index, row)))
  handle('favorites:open', (e, id, disposition) => sidebar.open(windowOf(e), id, disposition))
  handle('favorites:showContextMenu', (e, id) => sidebar.showFavoriteMenu(windowOf(e), id))
  handle('folders:add', (_e, input) => sidebar.change(() => favorites.addFolder(input)))
  handle('folders:update', (_e, id, input) => sidebar.change(() => favorites.updateFolder(id, input)))
  handle('folders:setCollapsed', (_e, id, collapsed) => sidebar.change(() => favorites.setFolderCollapsed(id, collapsed)))
  handle('folders:move', (_e, id, index) => sidebar.change(() => favorites.moveFolder(id, index)))
  handle('folders:showContextMenu', (e, id) => sidebar.showFolderMenu(windowOf(e), id))
  handle('overlay:open', (e, request) => windowOf(e).overlay.open(request))
  handle('overlay:close', (e) => windowOf(e).overlay.close())
  handle('overlay:hide', (e, kind) => {
    const { overlay } = windowOf(e)
    if (overlay.showing()?.kind === kind) overlay.hide()
  })
  handle('overlay:resize', (e, height, kind) => windowOf(e).overlay.resize(height, kind))
  handle('tools:translate', (_e, text, target, chosen) => translateTool.translateForReader(text, target, chosen))
  handle('tools:screenshot', (e, mode, rect) => screenshotTool.capture(windowOf(e), mode, rect))
  handle('tools:screenshotReveal', () => screenshotTool.reveal())
  handle('tools:screenshotCopy', () => screenshotTool.copyAgain())
  handle('tools:run', (e, tool) => {
    const handle = windowOf(e)
    if (tool === 'screenshot') screenshotTool.start(handle)
    else if (tool === 'record') recordTool.start(handle)
    else if (tool === 'colors') void colorTool.pick(handle)
    else if (tool === 'brand') void colorTool.scan(handle)
    else translateTool.translatePage(handle)
  })
  handle('colors:copy', (_e, hex, format) => colorTool.copy(hex, format))
  handle('colors:setFavorite', (_e, id, favorite) => colorTool.setFavorite(id, favorite))
  handle('colors:open', (e) => colorTool.openPage(windowOf(e)))
  handle('colors:privacy', () => colorTool.openPrivacy())
  // The eyedropper's own windows (not browser windows): each call checks its sender.
  handle('colorpicker:setup', (e) => colorTool.setup(e.sender))
  handle('colorpicker:pick', (e, hex) => colorTool.choose(e.sender, hex))
  handle('record:sources', () => recordTool.sources())
  handle('record:access', (_e, ask) => recordTool.access(ask))
  handle('record:openPrivacy', (_e, kind) => recordTool.openPrivacy(kind))
  handle('record:settings', () => recordTool.settingsNow())
  handle('record:account', () => recordings.account())
  handle('record:openAccount', (e) => {
    const handle = windowOf(e)
    handle.overlay.close()
    recordings.openAccount(handle)
  })
  handle('record:start', (e, request) => recordTool.begin(windowOf(e), request))
  // The recorder's own windows (not browser windows): each call checks its sender.
  handle('record:setup', (e) => recordTool.setup(e.sender))
  handle('record:begin', (e, extension) => recordTool.open(e.sender, extension))
  handle('record:finish', (e, thumbnail, seconds) => recordTool.finish(e.sender, thumbnail, seconds))
  handle('recordings:open', (e) => recordings.openPage(windowOf(e)))
  handle('recordings:share', (_e, id) => void recordings.share(id))
  handle('recordings:copyLink', (_e, id) => recordings.copyLink(id))
  handle('record:discard', (e) => recordTool.discard(e.sender))
  handle('omnibox:suggest', (_e, text) => suggest(text, settings.getGeneral().searchEngine, favorites, history))
  handle('find:query', (e, tabId, text, forward, findNext) => find.query(windowOf(e), tabId, text, forward, findNext))
  handle('find:close', (e) => windowOf(e).overlay.close())
  handle('permission:answer', (_e, requestId, granted) => permissions.answer(requestId, granted))
  handle('passwords:answer', (_e, promptId, choice) => passwords.answer(promptId, choice))
  handle('downloads:getState', (e) => downloads.stateFor(windowOf(e).session))
  handle('media:getState', (e) => media.state(windowOf(e)))
  handle('media:action', (e, action) => media.act(windowOf(e), action))
  handle('media:setVolume', (e, volume) => media.setVolume(windowOf(e), volume))
  handle('downloads:action', (e, id, action) => downloads.act(id, action, windowOf(e).session))
  handle('downloads:openPage', (e) => {
    const handle = windowOf(e)
    handle.overlay.close()
    handle.tabs.create(DOWNLOADS_PAGE_URL)
  })
  handle('tabs:resetZoom', (e, id) => {
    const wc = tabsOf(e).get(id)
    if (wc) zoom.change(wc, 0)
  })

  on('layout:update', (e, insets) => tabsOf(e).setInsets(insets))
  on('downloads:drag', (e, id) => downloads.drag(e.sender, id))
  on('tools:screenshotDrag', (e) => screenshotTool.drag(e.sender))
  on('record:chunk', (e, chunk) => recordTool.write(e.sender, chunk))
  on('miniplayer:move', (e, { x, y }) => miniPlayer.moveTo(e.sender, x, y))
  handle('miniplayer:state', (e) => miniPlayer.state(e.sender))
  handle('miniplayer:action', (e, action) => miniPlayer.act(e.sender, action))
  handle('miniplayer:seek', (e, time) => miniPlayer.seek(e.sender, time))
  handle('miniplayer:position', (e) => miniPlayer.position(e.sender))

  // AI assistant sidebar: browser windows only (windowOf throws for any other sender).
  handle('ai:getState', (e) => ai.state(windowOf(e)))
  handle('ai:setSettings', (e, patch) => ai.setSettings(windowOf(e), patch))
  handle('ai:setApiKey', (e, providerId, key) => ai.setApiKey(windowOf(e), providerId, key))
  handle('ai:clearApiKey', (e, providerId) => ai.clearApiKey(windowOf(e), providerId))
  handle('ai:listModels', (e, providerId) => {
    windowOf(e)
    return ai.listModels(providerId)
  })
  handle('ai:login', (e, providerId) => ai.login(windowOf(e), providerId))
  handle('ai:logout', (e, providerId) => ai.logout(windowOf(e), providerId))
  handle('ai:refreshAuth', (e, providerId) => ai.refreshAuth(windowOf(e), providerId))
  handle('ai:newConversation', (e) => ai.newConversation(windowOf(e)))
  handle('ai:selectConversation', (e, id) => ai.selectConversation(windowOf(e), id))
  handle('ai:deleteConversation', (e, id) => ai.deleteConversation(windowOf(e), id))
  handle('ai:clearHistory', (e) => ai.clearHistory(windowOf(e)))
  handle('ai:sendMessage', (e, input) => ai.sendMessage(windowOf(e), input))
  handle('ai:cancel', (e) => ai.cancel(windowOf(e)))
  handle('ai:setControlTab', (e, enabled) => ai.setControlTab(windowOf(e), enabled))
  handle('ai:confirmAction', (e, id, allow) => ai.confirmAction(windowOf(e), id, allow))
}

// The screen recorder's « Son de l'ordinateur » on macOS: system audio through ScreenCaptureKit.
if (process.platform === 'darwin') app.commandLine.appendSwitch('enable-features', 'MacLoopbackAudioForScreenShare,MacSckSystemAudioLoopbackOverride')

// E2E tests of the screen recorder: a made-up camera and microphone, no system prompt.
if (process.env['ZAK_E2E'] === '1' && process.env['ZAK_RECORD_FAKE'] === '1') {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream')
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream')
}

app.whenReady().then(async () => {
  if (!primaryInstance) return
  const settings = new SettingsStore()
  // Interface language (ZAK_LANG: forced by the e2e tests, whose selectors are in French).
  setLang(resolveLang((process.env['ZAK_LANG'] as LangSetting | undefined) ?? settings.getGeneral().language, app.getLocale()))
  // Packaged builds get the icon from the bundle; in development, show it in the Dock too.
  if (!app.isPackaged && process.platform === 'darwin') app.dock?.setIcon(join(__dirname, '../../build/icon.png'))
  // Usually instant; on first launch the CDM download takes a few seconds: show why nothing opens.
  let splash: BrowserWindow | null = null
  const splashTimer = setTimeout(() => (splash = showSplash()), 400)
  const swipeEnabled = twoFingerSwipeEnabled()
  await waitForWidevine()
  clearTimeout(splashTimer)

  const sessions = new SessionManager()
  const browsingSession = sessions.getMain()
  // Not awaited: the cached lists load in a moment, the first download must not delay the window.
  const safeBrowsing = new SafeBrowsing(() => settings.getGeneral().safeBrowsing)
  void safeBrowsing.start()
  const guard = safeBrowsing.guard.bind(safeBrowsing)
  void enableAdBlocker(browsingSession, guard)
  const pip = new PipController(() => settings.getPip())
  const windows = new WindowManager(sessions, pip)
  const miniPlayer = new MiniPlayer(windows)
  pip.miniPlayer = miniPlayer
  const translateTool = new TranslateTool(settings)
  windows.translateTool = translateTool
  const screenshotTool = new ScreenshotTool(settings, () => settings.getGeneral().downloadDir)
  windows.screenshotTool = screenshotTool
  const recordTool = new RecordTool(settings, windows, screenshotTool, () => settings.getGeneral().downloadDir)
  windows.recordTool = recordTool
  const db = openDatabase(app.getPath('userData'))
  // AI assistant sidebar: keys encrypted by the keychain, normal windows' conversations in SQLite.
  const ai = new AiController({
    windows,
    settings,
    keys: new AiKeyStore(db, keychainCipher, keychainIsSafe),
    persistent: new SqliteAiConversationStore(db),
    registry: new ProviderRegistry(undefined, {}, { sandboxDir: join(app.getPath('userData'), 'ai-sandbox'), clientVersion: app.getVersion() }),
    keychainAvailable: keychainIsSafe
  })
  windows.on('window-closing', (handle) => ai.windowClosing(handle))
  aiController = ai
  const colorsStore = new ColorsStore(db)
  const colorTool = new ColorTool(settings, windows, colorsStore)
  windows.colorTool = colorTool
  const recordings = new Recordings(new RecordingsStore(db), new ZakShare(app.getPath('userData')), windows)
  recordTool.recordings = recordings
  const favorites = new FavoritesStore(db)
  const history = new HistoryStore(db)
  const sites = new SitesStore(db)
  const session = new SessionRestore(new SessionStore(db), windows)
  sessionRestore = session
  TabManager.searchEngine = () => settings.getGeneral().searchEngine
  TabManager.sleepAfterMinutes = () => settings.getGeneral().sleepTabsAfter || null
  // e2e tests (ZAK_USER_DATA): put idle tabs to sleep now instead of waiting for the timer.
  if (testProfile) {
    Object.assign(globalThis, { zakSleepIdleTabs: () => windows.all().forEach((w) => w.tabs.sleepIdleTabs(Date.now() + 864e5)) })
  }
  // Zak's theme for its own windows; web pages get the computer's light or dark mode (or the
  // one chosen in Réglages), whatever Zak's theme (tabs/colorScheme.ts).
  const siteScheme = new SiteColorScheme(() => settings.getGeneral().sitesTheme)
  TabManager.colorScheme = siteScheme
  // Before the first window: its first page gets the swipe too (a few ms).
  // ZAK_SWIPE: 1 / 0 forces it on / off (e2e tests).
  TabManager.swipeNavigation = process.env['ZAK_SWIPE'] === '1' || ((await swipeEnabled) && process.env['ZAK_SWIPE'] !== '0')
  // Cookie banners answered by Zak (§6.8), in every tab.
  const cookieTool = new CookieTool(() => settings.getTools().cookies)
  TabManager.cookies = cookieTool
  if (testProfile) Object.assign(globalThis, { zakCookiesAnswered: () => cookieTool.answered })
  const refreshSiteScheme = (): void => windows.all().forEach((w) => w.tabs.refreshColorScheme())
  siteScheme.onSystemChange(refreshSiteScheme)
  const applyTheme = (general: GeneralSettings): void => {
    nativeTheme.themeSource = general.theme
    refreshSiteScheme()
  }
  applyTheme(settings.getGeneral())
  recordHistory(windows, history)
  const sidebar = new SidebarController(favorites, settings, windows)
  windows.setTabsPosition(settings.getSidebar().tabs)
  // Mods (docs/customize/): a theme for Zak itself, a new tab page of one's own.
  const mods = new ModsManager({ get: () => settings.getMods(), set: (m) => settings.setMods(m) })
  // Zak's own colors and fonts (zak://appearance), over the mod's theme.
  let shownAppearance = appearanceCss(settings.getAppearance())
  mods.appearanceCss = () => shownAppearance
  mods.start()
  setNewtabOverride((pathname) => mods.newtabResponse(pathname))
  // Zak's MCP server (Settings → Customize): off by default, on 127.0.0.1 only, behind a token.
  const zakMcp = new ZakMcpServer(
    zakControl({
      windows,
      favorites,
      sidebar,
      settings,
      mods,
      extensions: () => extensions,
      applySettings: applyTheme
    })
  )
  let mcpError: string | null = null
  const syncMcp = async (): Promise<void> => {
    const config = settings.getMcp()
    mcpError = null
    if (!config.enabled) {
      writeConnection(app.getPath('userData'), null)
      return zakMcp.stop()
    }
    try {
      const port = await zakMcp.start(config.port, config.token)
      if (port !== config.port) settings.setMcp({ ...config, port })
      // For the bridge the agents launch (mcp/connect.ts): where Zak listens, with which token.
      writeConnection(app.getPath('userData'), { port, token: config.token })
    } catch (err) {
      // The port is taken (another profile, another app): pick a free one next time.
      mcpError = String(err)
      settings.setMcp({ ...config, port: 0 })
    }
  }
  const mcpState = (): McpState => {
    const config = settings.getMcp()
    return {
      enabled: config.enabled,
      url: zakMcp.running ? `http://127.0.0.1:${config.port}/mcp` : null,
      token: config.token,
      error: mcpError
    }
  }
  writeBridge(app.getPath('userData'))
  void syncMcp()
  // A new tab page changed: the new tabs open show it at once.
  mods.onChange(() => {
    for (const wc of webContents.getAllWebContents()) if (wc.getURL().startsWith(NEWTAB_PAGE_URL)) wc.reload()
  })
  // The settings file can be edited outside Zak (by hand, Claude Code, Codex): apply it at once.
  settings.markSchema()
  const headlines = new Headlines(() => settings.getGeneral())
  headlines.warmUp()
  const toolsInMenu = (): string => `${settings.getTools().screenshot.enabled}/${settings.getTools().record.enabled}/${settings.getTools().colors.enabled}`
  let shownInMenu = toolsInMenu()
  settings.onChange(() => {
    headlines.warmUp()
    applyTheme(settings.getGeneral())
    cookieTool.refresh()
    // The screenshot or recording tool switched on or off: its menu entry (and shortcut) comes or goes.
    if (toolsInMenu() !== shownInMenu) {
      shownInMenu = toolsInMenu()
      refreshMenu()
    }
    sidebar.broadcast()
    ai.settingsChanged()
    const css = appearanceCss(settings.getAppearance())
    if (css !== shownAppearance) {
      shownAppearance = css
      mods.reapply()
    }
  })
  const find = new FindController(windows)
  const zoom = new ZoomController(sites, windows)
  TabManager.siteZoom = (url) => zoom.siteZoom(url)
  const permissions = new PermissionsHandler(sites, windows)
  const httpAuth = new HttpAuth(windows)
  handle('httpAuth:answer', (_e, requestId, credentials) => httpAuth.answer(requestId, credentials))
  const screenShare = new ScreenShare(windows, recordTool)
  handle('screenShare:sources', (_e, requestId) => screenShare.sources(requestId))
  handle('screenShare:answer', (_e, requestId, choice) => screenShare.answer(requestId, choice))
  const downloads = new DownloadsManager(windows, {
    store: new DownloadsStore(db),
    defaultSession: browsingSession,
    downloadDir: () => settings.getGeneral().downloadDir,
    askWhereToSave: () => settings.getGeneral().askWhereToSave,
    isDangerous: (url) => safeBrowsing.check(url) !== null,
    allow: (url) => safeBrowsing.allow(url)
  })
  permissions.attach(browsingSession, false)
  screenShare.attach(browsingSession)
  downloads.attach(browsingSession, true)
  const passwordStore = new PasswordStore(db, keychainCipher)
  const passwords = new PasswordManager(passwordStore, windows, () => settings.getGeneral().savePasswords && keychainIsSafe())
  registerIpc({ windows, sidebar, favorites, history, settings, find, zoom, permissions, downloads, passwords, translateTool, screenshotTool, recordTool, colorTool, recordings, media: new MediaController(windows), miniPlayer, ai })
  // zak://updates: the tab already open is brought back (and read again).
  const updater = new Updater(() => {
    const handle = windows.focusedNormal()
    const open = handle.tabs.webContentsList().find((wc) => wc.getURL().startsWith(UPDATES_PAGE_URL))
    if (open) {
      handle.tabs.activate(open.id)
      open.reload()
    } else handle.tabs.create(UPDATES_PAGE_URL)
  })
  const menuCommands = {
    find,
    zoom,
    session,
    updater,
    profiles: {
      list: () => profiles.list(),
      current: currentProfile,
      open: (id: string) => openProfile(id),
      manage: () => void windows.focusedNormal().tabs.create(`${SETTINGS_PAGE_URL}#profiles`)
    },
    screenshot: { enabled: () => screenshotTool.enabled(), start: (handle: Parameters<ScreenshotTool['start']>[0]) => screenshotTool.start(handle) },
    record: { enabled: () => recordTool.enabled(), recording: () => recordTool.recording(), start: (handle: Parameters<RecordTool['start']>[0]) => recordTool.start(handle), library: (handle: Parameters<RecordTool['start']>[0]) => recordings.openPage(handle) },
    colors: {
      enabled: () => colorTool.enabled(),
      pick: (handle: Parameters<ColorTool['scan']>[0]) => void colorTool.pick(handle),
      scan: (handle: Parameters<ColorTool['scan']>[0]) => void colorTool.scan(handle),
      open: (handle: Parameters<ColorTool['openPage']>[0]) => colorTool.openPage(handle)
    }
  }
  const refreshMenu = (): void => installAppMenu(windows, menuCommands)
  recordTool.onChange = refreshMenu
  const profileState = () => ({ current: currentProfile, list: profiles.list() })
  /** The menu lists the profiles; window titles show this one's name once there are several. */
  const profilesChanged = (): void => {
    const all = profiles.list()
    const mine = all.find((p) => p.id === currentProfile)
    WindowManager.profileLabel = () => (all.length > 1 && mine ? `${mine.emoji} ${mine.name}` : null)
    refreshMenu()
  }
  profilesChanged()
  /** Another profile opens in its own process (the running one shows a window instead). */
  const openProfile = (id: string): void => {
    if (id === currentProfile) windows.openFromSystem([])
    // e2e tests: record the launch instead of starting a process they can't control.
    else if (process.env['ZAK_E2E'] === '1') (globalThis as { zakOpenedProfiles?: string[] }).zakOpenedProfiles = [id]
    else {
      // The test profile override must not leak into the profile's own process.
      const { ZAK_USER_DATA: _ignored, ...env } = process.env
      profiles.open(id, { execPath: process.execPath, appPath: app.isPackaged ? null : app.getAppPath(), env })
    }
  }
  // The badge of the tab strip lists the spaces: switch to one, or manage them.
  handle('profiles:list', () => profileState())
  handle('profiles:open', (e, id) => {
    windows.fromWebContents(e.sender)?.overlay.close()
    if (profiles.get(id)) openProfile(id)
  })
  handle('profiles:manage', (e) => {
    const handle = windows.fromWebContents(e.sender)
    handle?.overlay.close()
    ;(handle ?? windows.focusedNormal()).tabs.create(`${SETTINGS_PAGE_URL}#profiles`)
  })
  installShortcuts(windows)

  const extensions = new ExtensionsHost(browsingSession, windows, settings)
  await extensions.init()
  const importProfile = (profile: string, bookmarks: boolean, withHistory: boolean) => {
    // Only a profile folder of an installed browser: the page cannot make main read any folder.
    if (!importBrowsers().some((b) => isProfileOf(profile, b.userData))) throw new Error(t('Profil inconnu'))
    const parsed = bookmarks ? readChromiumBookmarks(profile) : null
    const added = parsed ? sidebar.importParsed(parsed) : { favorites: 0, folders: 0 }
    const pages = withHistory ? history.importVisits(readChromiumHistory(profile)) : 0
    return { ...added, pages }
  }
  /** zak://downloads routes, for the session the page belongs to (private windows: their own list). */
  const downloadRoutes = (ses: Electron.Session) =>
    ({
      'downloads/list': ({ query, before }) => downloads.list(ses, query, before),
      'downloads/action': ({ id, action }) => {
        downloads.act(id, action, ses)
        return null
      },
      'downloads/clear': () => {
        downloads.clear(ses)
        return null
      },
      'downloads/openFolder': async () => {
        await shell.openPath(settings.getGeneral().downloadDir)
        return null
      }
    }) satisfies Pick<InternalApiHandlers, 'downloads/list' | 'downloads/action' | 'downloads/clear' | 'downloads/openFolder'>
  const internalApi: InternalApiHandlers = {
    'extensions/list': () => extensions.list(),
    'extensions/tools': () => settings.getTools(),
    'extensions/setTranslate': (patch) => {
      const tools = settings.getTools()
      return settings.setTools({ ...tools, translate: { ...tools.translate, ...patch } })
    },
    'extensions/setScreenshot': (patch) => {
      const tools = settings.getTools()
      return settings.setTools({ ...tools, screenshot: { ...tools.screenshot, ...patch } })
    },
    'extensions/setRecord': (patch) => {
      const tools = settings.getTools()
      return settings.setTools({ ...tools, record: { ...tools.record, enabled: patch.enabled !== false } })
    },
    'extensions/setColors': (patch) => {
      const tools = settings.getTools()
      return settings.setTools({ ...tools, colors: { ...tools.colors, ...patch } })
    },
    'extensions/setCookies': (patch) => {
      const tools = settings.getTools()
      return settings.setTools({ ...tools, cookies: { ...tools.cookies, ...patch } })
    },
    ...colorRoutes(colorsStore, colorTool, settings, windows),
    ...recordingRoutes(recordings, windows, recordTool),
    'updates/state': () => updater.state(),
    'updates/install': () => {
      updater.install()
      return null
    },
    'extensions/bar': () => settings.getExtensionBar(),
    'extensions/setBar': (bar) => settings.setExtensionBar(bar),
    'extensions/setEnabled': async ({ id, enabled }) => {
      await extensions.setEnabled(id, enabled)
      return null
    },
    'extensions/uninstall': async ({ id }) => {
      await extensions.uninstall(id)
      return null
    },
    'extensions/openOptions': ({ id }) => {
      extensions.openOptions(id)
      return null
    },
    'extensions/openStore': () => {
      extensions.openStore()
      return null
    },
    'extensions/loadUnpacked': async () => {
      const result = await dialog.showOpenDialog({ title: t('Charger une extension non empaquetée'), properties: ['openDirectory'] })
      return result.canceled || !result.filePaths[0] ? null : extensions.loadUnpacked(result.filePaths[0])
    },
    'extensions/reload': async ({ id }) => {
      await extensions.reload(id)
      return null
    },
    'extensions/requests': () => ({ requests: extensions.ownRequests(), revision: extensions.revision }),
    'extensions/answerRequest': async ({ folder, allow }) => {
      await extensions.answerOwn(folder, allow)
      return null
    },
    'settings/get': () => ({
      general: settings.getGeneral(),
      pip: settings.getPip(),
      permissions: sites.permissions(),
      sidebar: settings.getSidebar(),
      extensionBar: settings.getExtensionBar()
    }),
    'settings/listExtensions': async () => ({ tools: enabledTools(settings.getTools()), extensions: await extensions.list() }),
    'settings/setExtensionBar': (bar) => settings.setExtensionBar(bar),
    'settings/importBookmarks': async () => {
      const result = await dialog.showOpenDialog({
        title: t('Importer des favoris'),
        properties: ['openFile'],
        filters: [{ name: t('Favoris (HTML)'), extensions: ['html', 'htm'] }]
      })
      return result.canceled || !result.filePaths[0] ? null : sidebar.importBookmarks(result.filePaths[0])
    },
    'settings/mcp': () => mcpState(),
    'settings/mcpTools': () => zakMcp.tools(),
    'settings/setMcp': async ({ enabled }) => {
      const current = settings.getMcp()
      settings.setMcp({ ...current, enabled, token: current.token || randomBytes(24).toString('base64url') })
      await syncMcp()
      return mcpState()
    },
    'settings/newMcpToken': async () => {
      settings.setMcp({ ...settings.getMcp(), token: randomBytes(24).toString('base64url') })
      await syncMcp()
      return mcpState()
    },
    'settings/agents': () => agentStatus(agentPaths()),
    'settings/connectAgent': async ({ agent }) => {
      // Connecting means wanting it on.
      const current = settings.getMcp()
      if (!current.enabled) {
        settings.setMcp({ ...current, enabled: true, token: current.token || randomBytes(24).toString('base64url') })
        await syncMcp()
      }
      await connectAgent(agent, agentPaths(), launcher(process.execPath, app.getPath('userData')))
      return { agents: agentStatus(agentPaths()), mcp: mcpState() }
    },
    'settings/mods': () => ({ dir: mods.dir, mods: mods.list() }),
    'settings/selectMod': ({ kind, id }) => {
      mods.select(kind, id)
      return { dir: mods.dir, mods: mods.list() }
    },
    'settings/openModsFolder': async () => {
      await shell.openPath(mods.dir)
      return null
    },
    'settings/customizeInfo': () => ({ settingsPath: settings.path }),
    'settings/openSettingsFile': async ({ reveal }) => {
      if (reveal) shell.showItemInFolder(settings.path)
      else await shell.openPath(settings.path)
      return null
    },
    'settings/profiles': () => profileState(),
    'settings/createProfile': ({ name, emoji, open }) => {
      const profile = profiles.create(name, emoji)
      profilesChanged()
      if (open) openProfile(profile.id)
      return profileState()
    },
    'settings/updateProfile': ({ id, name, emoji }) => {
      profiles.update(id, { name, emoji })
      profilesChanged()
      return profileState()
    },
    'settings/removeProfile': ({ id }) => {
      profiles.remove(id, currentProfile)
      profilesChanged()
      return profileState()
    },
    'settings/openProfile': ({ id }) => {
      openProfile(id)
      return null
    },
    'settings/importSources': () => importBrowsers().map((b) => ({ id: b.id, browser: b.name })),
    'settings/importProfiles': ({ browser }) => importProfiles(browser),
    'settings/openFilesPrivacy': () => openFilesPrivacy(),
    'settings/importFrom': ({ profile, bookmarks, history: withHistory }) => importProfile(profile, bookmarks, withHistory),
    'welcome/state': () => ({
      sources: importBrowsers().map((b) => ({ id: b.id, browser: b.name })),
      defaultBrowser: defaultBrowserStatus(),
      language: settings.getGeneral().language
    }),
    'welcome/importProfiles': ({ browser }) => importProfiles(browser),
    'welcome/openFilesPrivacy': () => openFilesPrivacy(),
    'welcome/importFrom': ({ profile }) => importProfile(profile, true, true),
    'welcome/makeDefaultBrowser': () => makeDefaultBrowser(),
    'welcome/setLanguage': ({ language }) => {
      settings.setGeneral({ language })
      return null
    },
    // Réglages → « Barre latérale réduite »: the window the settings are open in.
    'settings/setSidebar': ({ collapsed, side, tabs }) => sidebar.setLayout({ collapsed, side, tabs }, collapsed === undefined ? undefined : windows.focusedNormal()),
    'appearance/get': () => ({
      appearance: settings.getAppearance(),
      theme: settings.getGeneral().theme,
      sidebar: settings.getSidebar(),
      modTheme: mods.list().find((m) => m.themeActive)?.name ?? null
    }),
    // Saved, then applied everywhere by the settings change listener (live while a color is dragged).
    'appearance/set': (patch) => settings.setAppearance(patch),
    'appearance/reset': () => settings.setAppearance({}, true),
    'appearance/setTheme': ({ theme }) => {
      applyTheme(settings.setGeneral({ theme }))
      return null
    },
    'appearance/setLayout': ({ side, tabs }) => sidebar.setLayout({ side, tabs }),
    'settings/setGeneral': (patch) => {
      // The folder only changes through the picker below.
      const { downloadDir: _ignored, ...rest } = patch
      const general = settings.setGeneral(rest)
      applyTheme(general)
      return general
    },
    'settings/chooseDownloadDir': async () => {
      const current = settings.getGeneral()
      const result = await dialog.showOpenDialog({
        title: t('Dossier de téléchargement'),
        defaultPath: current.downloadDir,
        properties: ['openDirectory', 'createDirectory']
      })
      return result.canceled || !result.filePaths[0] ? current : settings.setGeneral({ downloadDir: result.filePaths[0] })
    },
    'settings/removePermission': ({ origin, permission }) => {
      sites.removePermission(origin, permission)
      return sites.permissions()
    },
    'settings/clearData': async ({ period, history: clearHistory, siteData, cache, downloads: clearDownloads }) => {
      if (clearHistory) {
        history.clear(period)
        // The assistant's conversations name the tabs read (titles, addresses) and what they said.
        ai.clearPersistentHistory(period)
      }
      if (clearDownloads) downloads.clearHistory(period)
      // Electron can't clear site data or cache by time range: these are always cleared entirely.
      if (siteData) await browsingSession.clearStorageData()
      if (cache) await browsingSession.clearCache()
      return null
    },
    'settings/setPip': (pip) => settings.setPip(pip),
    'settings/defaultBrowser': () => defaultBrowserStatus(),
    'settings/makeDefaultBrowser': () => makeDefaultBrowser(),
    'history/search': ({ query, before }) => history.search(query, before),
    'history/remove': ({ ids }) => {
      history.remove(ids)
      return null
    },
    'history/clear': ({ period }) => {
      history.clear(period)
      return null
    },
    ...downloadRoutes(browsingSession),
    'newtab/headline': () => headlines.next(),
    'newtab/state': () => ({ canReopenSession: session.canReopenPrevious(), recent: history.recentByHost(4) }),
    'newtab/suggest': ({ text }) => suggest(text, settings.getGeneral().searchEngine, favorites, history),
    'newtab/reopenSession': () => {
      session.reopenPrevious()
      return null
    },
    ...passwordRoutes(passwordStore),
    'error/proceed': ({ url }) => {
      safeBrowsing.allow(url)
      return null
    },
    'error/leave': ({ page }) => {
      leaveDangerousPage(page)
      return null
    }
  }
  handleInternalProtocol(browsingSession, internalApi)
  // Private windows (§6.3): internal pages and the built-in ad blocker, but no extensions.
  sessions.onPrivateSession = (ses) => {
    // zak://downloads of a private window lists that window's downloads only.
    handleInternalProtocol(ses, { ...internalApi, ...downloadRoutes(ses) })
    void enableAdBlocker(ses, guard)
    permissions.attach(ses, true)
    screenShare.attach(ses)
    downloads.attach(ses, false)
  }

  const restored = session.launchWindows(settings.getGeneral().startup)
  // A link that launched the app opens after the restored tabs (in the last window), or alone.
  const launchUrls = links.takePending()
  // After an update, show what the new version brings in a tab, once per installed version.
  // Saving the version right away ensures it never opens twice; fresh installs just seed it.
  const currentVersion = app.getVersion()
  const lastSeenVersion = settings.getLastSeenVersion()
  const showPostUpdate = shouldShowPostUpdateNotes(currentVersion, lastSeenVersion)
  if (showPostUpdate || lastSeenVersion !== currentVersion) settings.setLastSeenVersion(currentVersion)
  const postUpdateUrl = showPostUpdate ? `${UPDATES_PAGE_URL}?updated=1` : null
  if (restored.length > 0) {
    restored.forEach((tabs, i) => {
      const last = i === restored.length - 1
      const opened = last ? launchUrls : []
      const notes = last && postUpdateUrl !== null
      const added = [
        ...opened.map((url, j) => ({ url, title: url, pinned: false, active: !notes && j === 0 })),
        ...(notes && postUpdateUrl ? [{ url: postUpdateUrl, title: t('Nouveautés de Zak'), pinned: false, active: true }] : [])
      ]
      const kept = added.length > 0 ? tabs.map((tab) => ({ ...tab, active: false })) : tabs
      windows.create([], { tabs: [...kept, ...added] })
    })
  } else if (launchUrls.length === 0 && postUpdateUrl === null && shouldWelcome(settings)) {
    settings.setOnboarded()
    windows.create([WELCOME_PAGE_URL])
  } else if (postUpdateUrl !== null) {
    // The new tab (or the links that launched Zak) behind the release notes, which come in front.
    const tabs = [
      ...launchUrls.map((url) => ({ url, title: url, pinned: false, active: false })),
      ...(launchUrls.length === 0 ? [{ url: NEWTAB_PAGE_URL, title: t('Nouvel onglet'), pinned: false, active: false }] : []),
      { url: postUpdateUrl, title: t('Nouveautés de Zak'), pinned: false, active: true }
    ]
    windows.create([], { tabs })
  } else windows.create(launchUrls)
  links.start((urls) => windows.openFromSystem(urls))
  // Closed only now: on Windows/Linux, no window at all would quit the app.
  ;(splash as BrowserWindow | null)?.destroy()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) windows.create()
  })
})

// Quitting while a tab's CDP setup is in flight would hang the process (userAgent.ts): let it finish.
let quitting = false
let sessionRestore: SessionRestore | null = null
/** Kept for quitting: the warm `codex app-server` must not outlive Zak. */
let aiController: AiController | null = null
app.on('before-quit', (event) => {
  // Saved before the windows start closing (each close would drop its tabs from the session).
  sessionRestore?.freeze()
  aiController?.dispose()
  aiController = null
  if (quitting) return
  event.preventDefault()
  quitting = true
  // Never stuck quitting: if the setup doesn't settle (or quitting hangs anyway), exit after a while.
  const settled = Promise.race([identitySettled(), new Promise<void>((resolve) => setTimeout(resolve, 3_000))])
  void settled.then(() => {
    setTimeout(() => app.exit(0), 10_000).unref()
    app.quit()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
