import { app, BrowserWindow, dialog, globalShortcut, ipcMain, screen, shell } from 'electron'
import { existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { GameData, GameMode, GoonsState, LiveState, OverlayMode, Profile, Progress, Settings, TaskStatus, RebuildPlan } from '@shared/types'
import { FLEA_LEVEL, dataMode, isRepeatableTemplate } from '@shared/types'
import { extrasBuild, initExtras } from '@extras'
import { readJson, writeJson } from './store'
import { detectGamePath } from './gamePath'
import { fetchGameData, loadCached } from './tarkovData'
import { LogWatcher } from './logWatcher'
import { ScreenshotWatcher } from './screenshotWatcher'
import { scanPrice } from './priceScanner'
import { searchItems } from './priceMatch'
import { getGuide, getLoyaltyGroups, getStory, questKey, type LoyaltyGroup } from './tarkovHelp'
import { getSeasonQuests, toSeasonTask, type SeasonQuest } from './seasonQuests'
import { fetchGoons } from './goons'
import { initUpdater } from './updater'

// ---------- состояние ----------

const defaultSettings = (): Settings => ({
  mapStyle: 'scheme',
  gamePath: detectGamePath(),
  screenshotsPath: join(app.getPath('documents'), 'Escape from Tarkov', 'Screenshots'),
  gameMode: 'auto',
  hotkeys: { overlay: 'F8', price: 'F7' },
  settingsVersion: 2,
  deleteScreenshots: true
})

let settings: Settings
// У каждого персонажа (PvP, сезон, PvE) свой файл прогресса. До разделения был один progress.json —
// он достаётся обычному PvP, чтобы ничего не потерялось.
const emptyProgress = (): Progress => ({ playerLevel: 1, tasks: {}, objectives: {}, hideout: {} })
const progressFile = (p: Profile) => `progress-${p}.json`
function loadProgress(p: Profile): Progress {
  const own = readJson<Progress | null>(progressFile(p), null)
  if (own) return { ...emptyProgress(), ...own }
  return p === 'pvp' ? readJson<Progress>('progress.json', emptyProgress()) : emptyProgress()
}
let profile: Profile = 'pvp'
let progress: Progress = emptyProgress()
const saveProgress = () => writeJson(progressFile(profile), progress)
let data: GameData | null = null
let overlayMode: OverlayMode = 'hidden'
const live: LiveState = {
  currentMap: null,
  inRaid: false,
  detectedMode: null,
  position: null,
  logStatus: 'Логи ещё не прочитаны',
  dataStatus: 'Загрузка данных…',
  profile: 'pvp',
  hotkeyProblems: []
}

let mainWin: BrowserWindow | null = null
let overlayWin: BrowserWindow | null = null

const effectiveProfile = (): Profile => (settings.gameMode === 'auto' ? (live.detectedMode ?? profile) : settings.gameMode)
const effectiveMode = (): GameMode => dataMode(profile)

/** Переключает приложение на персонажа: его прогресс и данные его режима. */
function applyProfile(): void {
  const next = effectiveProfile()
  if (next !== profile) {
    profile = next
    progress = loadProgress(profile)
    writeJson('last-profile.json', { profile })
    send('progress', progress)
    // у сезонного персонажа свой список квестов (добавляются сезонные)
    send('data', publicData())
  }
  live.profile = profile
  pushLive()
  loadData()
}

/** Статус квеста для персонажа, который сейчас не открыт: правим его файл напрямую. */
function setTaskFor(p: Profile, id: string, status: TaskStatus, trader = ''): void {
  // торговец квеста нужен для квестов, которых нет в данных: по нему предлагаем, какой это квест
  const withTrader = (pr: Progress): boolean => {
    if (!trader || isRepeatableTemplate(id) || pr.questTraders?.[id] === trader) return false
    pr.questTraders = { ...pr.questTraders, [id]: trader }
    return true
  }
  if (p === profile) {
    const traderChanged = withTrader(progress)
    if (progress.tasks[id] !== status) setTask(id, status)
    else if (traderChanged) saveProgress()
    if (p === 'season' && autoLinkSeason()) {
      send('data', publicData())
      syncFromQuests()
    }
    return
  }
  const other = loadProgress(p)
  const traderChanged = withTrader(other)
  if (other.tasks[id] === status && !traderChanged) return
  other.tasks[id] = status
  writeJson(progressFile(p), other)
}

function send(channel: string, payload: unknown): void {
  for (const w of [mainWin, overlayWin]) {
    if (w && !w.isDestroyed()) w.webContents.send(channel, payload)
  }
}
const pushLive = () => send('live', live)

// ---------- данные tarkov.dev ----------

let loading = false
async function loadData(force = false): Promise<void> {
  const mode = effectiveMode()
  if (!data || data.gameMode !== mode) {
    data = loadCached(mode) ?? (mode === 'pvp-season' ? loadCached('regular') : null)
    if (data) {
      applyLoyalty()
      autoLinkSeason()
      send('data', publicData())
      resolveMap()
      syncFromQuests()
    }
  }
  const stale = !data || data.gameMode !== mode || !!data.outdated || Date.now() - data.fetchedAt > 60 * 60 * 1000
  if ((!stale && !force) || loading) return
  loading = true
  live.dataStatus = 'Обновляю данные с tarkov.dev…'
  pushLive()
  try {
    const r = await fetchGameData(mode, data)
    data = r.data
    applyLoyalty()
    autoLinkSeason()
    if (r.complete) {
      live.dataStatus = `Данные обновлены ${new Date(data.fetchedAt).toLocaleTimeString('ru-RU')}`
    } else {
      live.dataStatus = 'tarkov.dev отвечает с ошибками — часть данных из кэша, повторю через 5 минут'
      setTimeout(() => loadData(), 5 * 60 * 1000)
    }
    send('data', publicData())
    resolveMap()
    syncFromQuests()
  } catch (e) {
    console.error(e)
    live.dataStatus = data
      ? `tarkov.dev недоступен, использую кэш от ${new Date(data.fetchedAt).toLocaleString('ru-RU')}`
      : 'tarkov.dev недоступен и кэша нет — повторю через минуту'
    setTimeout(() => loadData(), data ? 5 * 60 * 1000 : 60 * 1000)
  } finally {
    loading = false
    pushLive()
  }
}

// ---------- уровни лояльности квестов ----------

// группы квестов по уровню лояльности с tarkov.help (для PvP-данных: так помечены на сайте)
let loyaltyGroups: LoyaltyGroup[] = []

/** Дописывает квестам требование лояльности из групп tarkov.help (если в данных tarkov.dev его нет или оно ниже). */
function applyLoyalty(): void {
  if (!data || data.gameMode === 'pve' || !loyaltyGroups.length) return
  const need = new Map<string, { trader: string; level: number }>()
  for (const g of loyaltyGroups) {
    if (g.level < 2) continue // первый уровень есть у всех с самого начала
    for (const q of g.quests) if ((need.get(q)?.level ?? 0) < g.level) need.set(q, { trader: g.trader, level: g.level })
  }
  for (const t of data.tasks) {
    const r = need.get(questKey(t.name))
    if (!r) continue
    const own = t.traderLevels?.find((x) => x.trader === r.trader)
    if (own) own.level = Math.max(own.level, r.level)
    else t.traderLevels = [...(t.traderLevels ?? []), { ...r }]
  }
}

async function refreshLoyalty(): Promise<void> {
  try {
    loyaltyGroups = await getLoyaltyGroups()
    applyLoyalty()
    send('data', publicData())
    syncFromQuests()
  } catch (e) {
    console.warn('Уровни лояльности квестов не загрузились:', e)
  }
}

// ---------- сезонные квесты ----------

// квесты сезона (KORD BREACH) с tarkov.help: показываются только сезонному персонажу
let seasonQuests: SeasonQuest[] = []
async function refreshSeasonQuests(): Promise<void> {
  try {
    seasonQuests = await getSeasonQuests()
    autoLinkSeason()
    if (profile === 'season') {
      send('data', publicData())
      syncFromQuests()
    }
  } catch (e) {
    console.warn('Сезонные квесты не загрузились:', e)
  }
}

/** Данные для окон: сезонному персонажу к обычным квестам добавляются сезонные. */
function publicData(): GameData | null {
  if (!data || profile !== 'season' || !seasonQuests.length) return data
  const d = data
  const linked = new Map(Object.entries(questLinks).map(([gameId, slug]) => [slug, gameId]))
  const idOf = (slug: string) => linked.get(slug) ?? `kord:${slug}`
  return { ...d, tasks: [...d.tasks, ...seasonQuests.map((q) => toSeasonTask(q, d, idOf))] }
}

// ---------- связь сезонных квестов с номерами из игры ----------

// У сезонных квестов с tarkov.help нет игровых номеров, поэтому по логам их не узнать.
// Связь «номер из логов -> квест» хранится здесь (одна на все персонажи: номера квестов в игре общие).
const LINKS_FILE = 'quest-links.json'
let questLinks: Record<string, string> = readJson<Record<string, string>>(LINKS_FILE, {})

function setQuestLink(gameId: string, slug: string | null): void {
  const next = { ...questLinks }
  // один квест — один номер: старую связь этого квеста снимаем
  for (const [g, s] of Object.entries(next)) if (s === slug || g === gameId) delete next[g]
  if (slug) next[gameId] = slug
  questLinks = next
  writeJson(LINKS_FILE, questLinks)
}

/**
 * Связывает сам то, что однозначно: если у торговца ровно один ещё не связанный сезонный квест,
 * а в логах сезонного персонажа есть незнакомый квест этого торговца — это он.
 * Возвращает true, если появилась новая связь.
 */
function autoLinkSeason(): boolean {
  if (!data || profile !== 'season' || !seasonQuests.length) return false
  const known = new Set(data.tasks.map((t) => t.id))
  const linkedSlugs = new Set(Object.values(questLinks))
  let changed = false
  for (const [id, trader] of Object.entries(progress.questTraders ?? {})) {
    if (known.has(id) || questLinks[id] || isRepeatableTemplate(id) || !progress.tasks[id]) continue
    const candidates = seasonQuests.filter((q) => q.traderId === trader && !linkedSlugs.has(q.slug))
    if (candidates.length !== 1) continue
    setQuestLink(id, candidates[0].slug)
    linkedSlugs.add(candidates[0].slug)
    changed = true
  }
  return changed
}

// ---------- обновления ----------

const updater = initUpdater((state) => send('update', state), !extrasBuild)

// ---------- Кочевники ----------

let goons: GoonsState = { last: null, history: [], fetchedAt: 0, error: null }

const normName = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]/g, '')

/** Карта из доклада tarkov.help -> карта приложения (по ключу или русскому названию). */
function resolveGoonMap(key: string, name: string): string | null {
  const maps = data?.maps ?? []
  const k = normName(key)
  return (
    maps.find((m) => normName(m.normalizedName) === k || m.nameIds.some((id) => normName(id) === k))?.normalizedName ??
    maps.find((m) => normName(m.name) === normName(name))?.normalizedName ??
    null
  )
}

async function refreshGoons(): Promise<void> {
  try {
    goons = await fetchGoons(resolveGoonMap)
  } catch (e) {
    goons = { ...goons, error: String((e as Error).message ?? e) }
  }
  send('goons', goons)
}

// ---------- прогресс ----------

function setTask(id: string, status: TaskStatus | null): void {
  if (status) progress.tasks[id] = status
  else delete progress.tasks[id]
  raiseFromQuests()
  saveProgress()
  send('progress', progress)
}

/**
 * Своего уровня и лояльности торговцев в логах игры нет. Но взятые и выполненные квесты там есть,
 * а квест нельзя взять без нужного уровня и лояльности — значит, они у игрока не ниже требований
 * таких квестов. Поднимаем значения до этой границы (вручную выставленное выше не трогаем).
 * Возвращает true, если что-то изменилось.
 */
function raiseFromQuests(): boolean {
  const tasks = publicData()?.tasks
  if (!tasks) return false
  let changed = false
  // квест нельзя взять, не выполнив предыдущие: если он взят или выполнен, то и они выполнены.
  // Так восстанавливаются выполненные квесты, о которых логи не сообщили (например, сыграно без приложения)
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const stack = tasks.filter((t) => progress.tasks[t.id] === 'active' || progress.tasks[t.id] === 'completed')
  while (stack.length) {
    const t = stack.pop()!
    for (const r of t.requires) {
      // только требование «предыдущий выполнен»; варианты «взят или выполнен» и «провален» не трогаем
      if (r.status.length !== 1 || r.status[0] !== 'complete') continue
      const st = progress.tasks[r.taskId]
      if (st === 'completed' || st === 'failed') continue
      progress.tasks[r.taskId] = 'completed'
      changed = true
      const prev = byId.get(r.taskId)
      if (prev) stack.push(prev)
    }
  }
  for (const t of tasks) {
    const st = progress.tasks[t.id]
    if (st !== 'active' && st !== 'completed') continue
    if (t.minPlayerLevel > progress.playerLevel) {
      progress.playerLevel = t.minPlayerLevel
      changed = true
    }
    for (const r of t.traderLevels ?? []) {
      if (r.level > (progress.traders?.[r.trader] ?? 1)) {
        progress.traders = { ...progress.traders, [r.trader]: Math.min(4, r.level) }
        changed = true
      }
    }
  }
  return changed
}
/**
 * Пересборка квестов открытого персонажа: статусы по его событиям во всех сохранённых логах.
 * Ничего не удаляет: логи игра хранит не все, а квесты у всех персонажей одни и те же, поэтому по логам
 * нельзя сказать, что квест «чужой» — его мог раньше выполнить и этот персонаж.
 */
function rebuildPlan(): RebuildPlan {
  const own = logs.importAll().byProfile[profile]
  const plan: RebuildPlan = { profile, update: [], same: 0 }
  for (const [id, st] of own) {
    if (progress.tasks[id] === st) plan.same++
    else plan.update.push({ id, from: progress.tasks[id] ?? null, to: st })
  }
  return plan
}

// ---------- события из логов, сыгранные без приложения ----------

// время последнего учтённого события в логах: при запуске догоняем всё, что было позже
// (сессии, сыгранные с закрытым приложением), а повторно уже учтённое не применяем —
// иначе при перезапуске логи перетирали бы статусы, исправленные вручную
const LOG_STATE = 'log-state.json'
let seenUntil = readJson<{ seenUntil: string }>(LOG_STATE, { seenUntil: '' }).seenUntil
function markSeen(ts: string): void {
  if (!ts || ts <= seenUntil) return
  seenUntil = ts
  writeJson(LOG_STATE, { seenUntil })
}

/** Применяет события из логов после seenUntil ко всем персонажам. Возвращает, сколько квестов затронуто. */
function catchUpLogs(): number {
  const { byProfile, lastTs, traders } = logs.importAll(seenUntil)
  rememberTraders(traders)
  if (!seenUntil) {
    // первый запуск с этой функцией: прошлое не трогаем (для него есть «Пересобрать из логов»),
    // только запоминаем, докуда логи уже есть
    markSeen(lastTs)
    return 0
  }
  let n = 0
  for (const p of Object.keys(byProfile) as Profile[]) {
    for (const [id, st] of byProfile[p]) {
      setTaskFor(p, id, st, traders.get(id))
      n++
    }
  }
  markSeen(lastTs)
  return n
}

/**
 * Торговцы квестов по всем сохранённым логам — и для событий, учтённых раньше. Нужны для квестов,
 * которых нет в данных: по торговцу видно, что это за квест, и с ним связывается сезонный квест.
 */
function rememberTraders(traders: Map<string, string>): void {
  for (const p of ['pvp', 'season', 'pve'] as Profile[]) {
    const pr = p === profile ? progress : loadProgress(p)
    let changed = false
    for (const id of Object.keys(pr.tasks)) {
      const trader = traders.get(id)
      if (!trader || isRepeatableTemplate(id) || pr.questTraders?.[id] === trader) continue
      pr.questTraders = { ...pr.questTraders, [id]: trader }
      changed = true
    }
    if (!changed) continue
    if (p === profile) {
      saveProgress()
      send('progress', progress)
    } else writeJson(progressFile(p), pr)
  }
}

/** Отметки «Каппы» из прежней сборки лежали в отдельном файле — переносим их в прогресс персонажей. */
function migrateKappaMarks(): void {
  const OLD = 'extras-progress.json'
  const file = join(app.getPath('userData'), OLD)
  if (!existsSync(file)) return
  const old = readJson<Partial<Record<Profile, { kappa?: string[] }>>>(OLD, {})
  for (const p of ['pvp', 'season', 'pve'] as Profile[]) {
    const marks = old[p]?.kappa ?? []
    if (!marks.length) continue
    const pr = loadProgress(p)
    pr.kappaFound = [...new Set([...(pr.kappaFound ?? []), ...marks])]
    writeJson(progressFile(p), pr)
  }
  try {
    unlinkSync(file)
  } catch {
    /* не удалось удалить — при следующем запуске отметки просто сольются ещё раз */
  }
}

/** Персонаж пользовался барахолкой: она открыта, а уровень — не ниже 15-го. */
function markFlea(p: Profile): void {
  const apply = (pr: Progress): boolean => {
    if (pr.fleaOpen && pr.playerLevel >= FLEA_LEVEL) return false
    pr.fleaOpen = true
    pr.playerLevel = Math.max(pr.playerLevel, FLEA_LEVEL)
    return true
  }
  if (p === profile) {
    if (!apply(progress)) return
    saveProgress()
    send('progress', progress)
    return
  }
  const other = loadProgress(p)
  if (apply(other)) writeJson(progressFile(p), other)
}

function syncFromQuests(): void {
  if (!raiseFromQuests()) return
  saveProgress()
  send('progress', progress)
}

// ---------- слежение за игрой ----------

// локация из логов может прийти раньше, чем загрузятся данные карт
let lastLocation: string | null = null
function resolveMap(): void {
  const map = lastLocation ? data?.maps.find((m) => m.nameIds.includes(lastLocation!)) : null
  if (map && live.currentMap !== map.normalizedName) live.currentMap = map.normalizedName
  pushLive()
}

const logs = new LogWatcher(() => settings.gamePath, {
  onMap(nameId) {
    lastLocation = nameId
    live.position = null // старая позиция относится к прошлому рейду
    resolveMap()
  },
  onRaid(inRaid) {
    live.inRaid = inRaid
    pushLive()
  },
  onMode(p) {
    if (live.detectedMode === p) return
    live.detectedMode = p
    applyProfile()
  },
  onTask(id, status, p, ts, trader) {
    // при запуске приложение читает текущую сессию с начала — уже учтённое пропускаем
    if (ts && ts <= seenUntil) return
    setTaskFor(p, id, status, trader)
    markSeen(ts)
  },
  onFlea(p) {
    markFlea(p)
  },
  onStatus(text) {
    if (live.logStatus === text) return
    live.logStatus = text
    pushLive()
  }
})

const shots = new ScreenshotWatcher(
  () => settings.screenshotsPath,
  () => settings.deleteScreenshots,
  (p) => {
    live.position = { ...p, map: live.currentMap, at: Date.now() }
    pushLive()
  }
)

// ---------- окна ----------

const preload = join(__dirname, '../preload/index.js')

function loadPage(win: BrowserWindow, view: 'main' | 'overlay'): void {
  if (process.env['ELECTRON_RENDERER_URL']) win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}?view=${view}`)
  else win.loadFile(join(__dirname, '../renderer/index.html'), { query: { view } })
}

function createMainWindow(): void {
  mainWin = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#0b0c08',
    title: 'TarkovHelper',
    autoHideMenuBar: true,
    webPreferences: { preload }
  })
  mainWin.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })
  loadPage(mainWin, 'main')
  mainWin.on('closed', () => {
    mainWin = null
    app.quit()
  })
}

function createOverlayWindow(): void {
  const { bounds } = screen.getPrimaryDisplay()
  overlayWin = new BrowserWindow({
    ...bounds,
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    show: false,
    webPreferences: { preload, backgroundThrottling: false }
  })
  overlayWin.setAlwaysOnTop(true, 'screen-saver')
  // оверлей не попадает в снимки экрана: иначе сканер цены читал бы собственную карточку прошлого предмета
  overlayWin.setContentProtection(true)
  overlayWin.setIgnoreMouseEvents(true, { forward: true })
  loadPage(overlayWin, 'overlay')
  overlayWin.once('ready-to-show', () => overlayWin?.showInactive())
}

function setOverlayMode(mode: OverlayMode): void {
  if (!overlayWin) return
  overlayMode = mode
  const interactive = mode === 'full'
  overlayWin.setIgnoreMouseEvents(!interactive, { forward: true })
  overlayWin.setFocusable(interactive)
  overlayWin.showInactive()
  if (interactive) overlayWin.focus()
  else overlayWin.blur()
  send('overlay-mode', mode)
}

async function checkPrice(): Promise<void> {
  if (!data) return
  try {
    const r = await scanPrice(data.items)
    send('price', { ...r, at: Date.now() })
  } catch (e) {
    console.error(e)
    send('price', { at: Date.now(), text: 'Ошибка распознавания: ' + String(e), item: null, candidates: [] })
  }
}

function registerHotkeys(): void {
  globalShortcut.unregisterAll()
  const problems: string[] = []
  const bind = (key: string, fn: () => void) => {
    if (!key) return
    try {
      if (!globalShortcut.register(key, fn)) problems.push(`${key} — занята другой программой`)
    } catch {
      problems.push(`${key} — неверная запись клавиши`)
    }
  }
  bind(settings.hotkeys.overlay, () => setOverlayMode(overlayMode === 'full' ? 'hidden' : 'full'))
  bind(settings.hotkeys.price, () => checkPrice())
  // показываем в настройках, иначе непонятно, почему клавиша «не работает»
  live.hotkeyProblems = problems
  pushLive()
}

// ---------- IPC ----------

function registerIpc(): void {
  ipcMain.handle('data:get', () => publicData())
  ipcMain.handle('data:refresh', () => loadData(true))
  ipcMain.handle('settings:get', () => settings)
  ipcMain.handle('settings:set', (_e, patch: Partial<Settings>) => {
    const prev = settings
    settings = { ...settings, ...patch, hotkeys: { ...settings.hotkeys, ...patch.hotkeys } }
    writeJson('settings.json', settings)
    if (prev.gamePath !== settings.gamePath) logs.start()
    if (prev.screenshotsPath !== settings.screenshotsPath) shots.start()
    else if (!prev.deleteScreenshots && settings.deleteScreenshots) shots.cleanup()
    if (prev.gameMode !== settings.gameMode) applyProfile()
    registerHotkeys()
    send('settings', settings)
    return settings
  })
  ipcMain.handle('progress:get', () => progress)
  ipcMain.handle('progress:task', (_e, id: string, status: TaskStatus | null) => {
    setTask(id, status)
    return progress
  })
  ipcMain.handle('progress:level', (_e, level: number) => {
    progress.playerLevel = level
    saveProgress()
    send('progress', progress)
    return progress
  })
  ipcMain.handle('progress:hideout', (_e, id: string, level: number) => {
    if (level > 0) progress.hideout[id] = level
    else delete progress.hideout[id]
    saveProgress()
    send('progress', progress)
    return progress
  })
  ipcMain.handle('progress:objective', (_e, id: string, done: boolean) => {
    if (done) progress.objectives[id] = true
    else delete progress.objectives[id]
    saveProgress()
    send('progress', progress)
    return progress
  })
  // цель с количеством: сколько сделано; дошло до нужного — цель выполнена
  ipcMain.handle('progress:objective-count', (_e, id: string, count: number, total: number) => {
    const n = Math.max(0, Math.min(total, Math.round(count) || 0))
    const counts = { ...progress.objectiveCounts }
    if (n > 0) counts[id] = n
    else delete counts[id]
    progress.objectiveCounts = counts
    if (n >= total) progress.objectives[id] = true
    else delete progress.objectives[id]
    saveProgress()
    send('progress', progress)
    return progress
  })
  initExtras({ ipcMain, getData: () => data, getProgress: () => progress, profile: () => profile, mode: effectiveMode })
  ipcMain.handle('goons:get', () => goons)
  ipcMain.handle('update:get', () => updater.get())
  ipcMain.handle('update:check', () => updater.check())
  ipcMain.handle('update:install', () => updater.install())
  ipcMain.handle('progress:trader', (_e, trader: string, level: number) => {
    progress.traders = { ...progress.traders, [trader]: Math.max(1, Math.min(4, level)) }
    saveProgress()
    send('progress', progress)
    return progress
  })
  ipcMain.handle('story:get', async () => {
    try {
      return await getStory()
    } catch (e) {
      console.warn('Сюжет не загрузился:', e)
      return []
    }
  })
  ipcMain.handle('guide:get', async (_e, name: string, slug?: string) => {
    try {
      return await getGuide(name, slug)
    } catch (e) {
      console.warn('Гайд не загрузился:', e)
      return null
    }
  })
  ipcMain.handle('progress:import', () => {
    // у каждого персонажа свои квесты: в текущего — в память, остальным — в их файлы
    const { byProfile, lastTs } = logs.importAll()
    for (const p of Object.keys(byProfile) as Profile[]) for (const [id, st] of byProfile[p]) setTaskFor(p, id, st)
    markSeen(lastTs)
    for (const p of logs.fleaHistory()) markFlea(p)
    raiseFromQuests()
    saveProgress()
    send('progress', progress)
    return byProfile[profile].size
  })
  // «У меня есть» / «Нету» из плана рейда: у предмета одна отметка из двух
  ipcMain.handle('progress:note', (_e, id: string, text: string) => {
    const notes = { ...progress.questNotes }
    if (text.trim()) notes[id] = text
    else delete notes[id]
    progress.questNotes = notes
    saveProgress()
    send('progress', progress)
    return progress
  })
  ipcMain.handle('progress:kappa', (_e, id: string, found: boolean) => {
    const set = new Set(progress.kappaFound ?? [])
    if (found) set.add(id)
    else set.delete(id)
    progress.kappaFound = [...set]
    saveProgress()
    send('progress', progress)
    return progress
  })
  ipcMain.handle('progress:item-mark', (_e, name: string, mark: 'owned' | 'lost' | null) => {
    const owned = (progress.ownedItems ?? []).filter((n) => n !== name)
    const lost = (progress.lostItems ?? []).filter((n) => n !== name)
    if (mark === 'owned') owned.push(name)
    if (mark === 'lost') lost.push(name)
    progress.ownedItems = owned
    progress.lostItems = lost
    saveProgress()
    send('progress', progress)
    return progress
  })
  ipcMain.handle('quests:link', (_e, gameId: string, slug: string | null) => {
    setQuestLink(gameId, slug)
    send('data', publicData())
    syncFromQuests()
  })
  ipcMain.handle('progress:story-choice', (_e, key: string, value: string | null) => {
    const choices = { ...progress.storyChoices }
    if (value) choices[key] = value
    else delete choices[key]
    progress.storyChoices = choices
    saveProgress()
    send('progress', progress)
    return progress
  })
  ipcMain.handle('progress:rebuild', (_e, apply: boolean) => {
    const plan = rebuildPlan()
    if (apply && plan.update.length) {
      // прежний прогресс — в отдельный файл, чтобы пересборку можно было откатить
      plan.backup = `progress-${profile}.backup.json`
      writeJson(plan.backup, progress)
      for (const u of plan.update) progress.tasks[u.id] = u.to
      raiseFromQuests()
      saveProgress()
      send('progress', progress)
    }
    return plan
  })
  ipcMain.handle('live:get', () => live)
  ipcMain.handle('live:map', (_e, map: string | null) => {
    live.currentMap = map
    pushLive()
  })
  ipcMain.handle('price:check', () => checkPrice())
  ipcMain.handle('items:search', (_e, q: string) => (data ? searchItems(data.items, q, 12) : []))
  ipcMain.handle('overlay:mode', (_e, mode: OverlayMode) => setOverlayMode(mode))
  ipcMain.handle('dialog:folder', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  })
}

// ---------- запуск ----------

// вторая копия приложения сразу закрывается: её стартовый код не должен писать файлы прогресса
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) app.quit()

app.whenReady().then(() => {
  if (!gotLock) return
  const defaults = defaultSettings()
  const saved = readJson<Partial<Settings>>('settings.json', {})
  // берём только известные поля — так из старых настроек пропадают удалённые функции (мини-карта)
  const pick = <T extends object>(base: T, from: any): T =>
    Object.fromEntries(Object.keys(base).map((k) => [k, from?.[k] ?? (base as any)[k]])) as T
  settings = { ...pick(defaults, saved), hotkeys: pick(defaults.hotkeys, saved.hotkeys) }
  // версия 2: цена предмета переехала с F9 на F7 (меняем, только если клавишу не настраивали сами)
  if ((saved.settingsVersion ?? 1) < 2) {
    if (settings.hotkeys.price === 'F9') settings.hotkeys.price = 'F7'
    settings.settingsVersion = 2
    writeJson('settings.json', settings)
  }
  // раньше режимов было два (regular / pve) — теперь три персонажа
  if ((settings.gameMode as string) === 'regular') settings.gameMode = 'pvp'
  // открываем того персонажа, что был в прошлый раз (логи уточнят через секунду)
  const lastProfile = readJson<{ profile: Profile }>('last-profile.json', { profile: 'pvp' }).profile
  profile = settings.gameMode === 'auto' ? (['pvp', 'season', 'pve'].includes(lastProfile) ? lastProfile : 'pvp') : settings.gameMode
  // первое разделение: квесты сезона и PvE восстанавливаем из логов игры, PvP получает прежний общий прогресс
  const firstSplit = !existsSync(join(app.getPath('userData'), progressFile('pvp')))
  migrateKappaMarks()
  progress = loadProgress(profile)
  live.profile = profile
  if (firstSplit) {
    writeJson(progressFile('pvp'), loadProgress('pvp'))
    try {
      const { byProfile } = logs.importAll()
      for (const p of ['season', 'pve'] as Profile[]) for (const [id, st] of byProfile[p]) setTaskFor(p, id, st)
    } catch (e) {
      console.warn('Не удалось разобрать логи при разделении прогресса:', e)
    }
  }
  // квесты из сессий, сыгранных, пока приложение было закрыто
  try {
    catchUpLogs()
  } catch (e) {
    console.warn('Не удалось догнать логи:', e)
  }
  // барахолка в старых сессиях игры: уровень персонажа не ниже 15-го
  try {
    for (const p of logs.fleaHistory()) markFlea(p)
  } catch (e) {
    console.warn('Не удалось проверить барахолку по логам:', e)
  }
  // убранные виды карты («Классика», «Хаки», «Тёмная») заменяем «Схемой»
  if (settings.mapStyle !== 'scheme' && settings.mapStyle !== 'detailed') settings.mapStyle = 'scheme'
  // игру переустановили или настройки перенесли с другого компьютера — ищем папку заново
  if (!existsSync(settings.gamePath)) {
    const found = detectGamePath()
    if (existsSync(found)) {
      settings.gamePath = found
      writeJson('settings.json', settings)
    } else live.logStatus = 'Папка игры не найдена — укажите её в настройках'
  }

  registerIpc()
  createMainWindow()
  createOverlayWindow()
  registerHotkeys()
  logs.start()
  shots.start()
  setInterval(() => loadData(), 15 * 60 * 1000) // цены меняются — освежаем раз в час (см. stale)
  // карты в докладах сопоставляются с данными игры — поэтому первый запрос после загрузки данных
  loadData().finally(refreshGoons)
  setInterval(refreshGoons, 2 * 60 * 1000) // доклады о Кочевниках приходят часто — проверяем каждые 2 минуты
  refreshSeasonQuests()
  refreshLoyalty()
  setInterval(refreshSeasonQuests, 6 * 3600_000) // статья сезона дополняется — раз в сутки обновляем (кэш на сутки)
})

app.on('second-instance', () => {
  if (mainWin?.isMinimized()) mainWin.restore()
  mainWin?.focus()
})

app.on('will-quit', () => globalShortcut.unregisterAll())
