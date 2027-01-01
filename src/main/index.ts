import { app, BrowserWindow, dialog, globalShortcut, ipcMain, screen, shell } from 'electron'
import { existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { GameData, GameMode, GoonsState, LiveState, OverlayMode, Profile, Progress, Settings, TaskStatus, RebuildPlan } from '@shared/types'
import { FLEA_LEVEL, PROFILE_LABEL, dataMode } from '@shared/types'
import { extrasBuild, initExtras } from '@extras'
import { pruneOldVersions, readJson, writeJson } from './store'
import { detectGamePath } from './gamePath'
import { CACHE_VERSION, fetchGameData, fetchPrices, loadCached } from './tarkovData'
import { LogWatcher, statuses, type LogScan } from './logWatcher'
import { ScreenshotWatcher } from './screenshotWatcher'
import { scanPrice } from './priceScanner'
import { searchItems } from './priceMatch'
import { applyTips, applyWikiRequirements, extraTasks, kappaSpawns, storyNodes } from './ownData'
import { fetchGoons, toState } from './goons'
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
function setTaskFor(p: Profile, id: string, status: TaskStatus): void {
  if (p === profile) {
    if (progress.tasks[id] === status) return
    const known = !!publicData()?.tasks.some((t) => t.id === id)
    // квест выполнен — отметки его целей больше не нужны
    if (status === 'completed') {
      progress.tasks[id] = status
      pruneDoneMarks(progress)
    }
    setTask(id, status)
    // квест, которого не было в данных (новый, из своих данных), — окна должны получить его
    if (!known) send('data', publicData())
    return
  }
  const other = loadProgress(p)
  if (other.tasks[id] === status) return
  other.tasks[id] = status
  if (status === 'completed') pruneDoneMarks(other)
  writeJson(progressFile(p), other)
}

const PROFILES: Profile[] = ['pvp', 'season', 'pve']

/** Когда создан персонаж, к которому относится прогресс ('' — неизвестно). События до этого — прежнего персонажа. */
const bornOf = (p: Profile): string => (p === profile ? progress : loadProgress(p)).createdAt ?? ''

/**
 * Персонаж создан заново (новый сезон, вайп, сброс профиля): прогресс прежнего ему не принадлежит.
 * Прежний откладываем в файл, новый начинаем с квестов из логов после создания. Свои заметки к квестам остаются.
 */
function startOver(p: Profile, ts: string, tasks: Map<string, TaskStatus>): void {
  const old = p === profile ? progress : loadProgress(p)
  const backup = `progress-${p}.before-${ts.slice(0, 10)}-${ts.slice(11, 16).replace(':', '')}.json`
  writeJson(backup, old)
  const fresh: Progress = { ...emptyProgress(), createdAt: ts, ...(old.questNotes ? { questNotes: old.questNotes } : {}) }
  for (const [id, st] of tasks) fresh.tasks[id] = st
  if (p === profile) {
    progress = fresh
    raiseFromQuests()
    saveProgress()
    send('progress', progress)
    send('data', publicData()) // квесты из своих данных зависят от того, что знает персонаж
  } else writeJson(progressFile(p), fresh)
  const d = new Date(ts.replace(' ', 'T'))
  const at = `${d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })} в ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`
  live.notice = {
    title: `${PROFILE_LABEL[p]}: новый персонаж`,
    text: `Создан ${at} — прогресс начат заново`,
    detail: `Квесты, убежище и отметки прежнего персонажа не учитываются. Прежний прогресс сохранён в файл ${backup}`
  }
  pushLive()
}

/**
 * Последнее создание каждого персонажа по логам. Уже известное не трогаем. Когда проверка запускается
 * впервые (время создания ещё не записано), прогресс сбрасываем, только если в логах есть квесты
 * прежнего персонажа, — иначе весь прогресс и так принадлежит нынешнему.
 */
function checkNewCharacters(scan: LogScan): void {
  for (const p of PROFILES) {
    const ts = scan.created[p]
    const born = bornOf(p)
    if (!ts || ts <= born) continue
    if (born || scan.before[p]) startOver(p, ts, statuses(scan.events, p, ts))
    else if (p === profile) {
      progress.createdAt = ts
      saveProgress()
    } else writeJson(progressFile(p), { ...loadProgress(p), createdAt: ts })
  }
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
      applyWikiRequirements(data)
      applyTips(data)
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
    applyWikiRequirements(data)
    applyTips(data)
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

// Цены барахолки tarkov.dev перепроверяет постоянно (каждый предмет — не реже раза в час),
// поэтому между полными обновлениями отдельно подтягиваем только цены.
const PRICES_EVERY = 10 * 60 * 1000
let pricing = false
async function refreshPrices(): Promise<void> {
  const base = data
  if (!base || loading || pricing || base.gameMode !== effectiveMode()) return
  if (Date.now() - Math.max(base.fetchedAt, base.pricesAt ?? 0) < PRICES_EVERY - 60 * 1000) return
  pricing = true
  try {
    const next = await fetchPrices(base)
    if (data !== base) return // за это время данные обновились полностью — они свежее
    data = next
    live.dataStatus = `Цены обновлены ${new Date(next.pricesAt!).toLocaleTimeString('ru-RU')}`
    send('data', publicData())
    pushLive()
  } catch (e) {
    console.warn('цены не обновились:', e) // не страшно: попробуем при следующей проверке
  } finally {
    pricing = false
  }
}

// ---------- квесты из своих данных ----------

/**
 * Данные для окон: к квестам tarkov.dev добавляются квесты из своих данных, которых там ещё нет —
 * сезонные (для сезонного персонажа) и новые, о которых персонаж знает из логов.
 */
function publicData(): GameData | null {
  if (!data) return data
  const extra = extraTasks(data, { season: profile === 'season', known: new Set(Object.keys(progress.tasks)) })
  return extra.length ? { ...data, tasks: [...data.tasks, ...extra] } : data
}

// ---------- обновления ----------

const updater = initUpdater((state) => send('update', state), !extrasBuild)

// ---------- Кочевники ----------

let goons: GoonsState = { last: null, history: [], fetchedAt: 0, error: null }

const normName = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]/g, '')

/** Карта из доклада о Кочевниках -> карта приложения (по ключу или русскому названию). */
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
    goons = await fetchGoons(data?.gameMode === 'pve' ? 'pve' : 'regular', resolveGoonMap)
  } catch (e) {
    // API недоступен — последний доклад из данных карт (обновляются раз в час)
    const fallback = (data?.goonReports ?? []).map((r) => ({ ...r, map: r.map ?? resolveGoonMap('', r.mapName) }))
    goons = fallback.length ? { ...toState(fallback), fetchedAt: data!.fetchedAt } : { ...goons, error: String((e as Error).message ?? e) }
  }
  send('goons', goons)
}

// ---------- прогресс ----------

/**
 * Отметки целей (галочки и счётчики) у выполненных квестов убираем, чтобы не копились навсегда.
 * Отметки сюжета и прочие ключи не трогаем. Возвращает true, если что-то убрали.
 */
function pruneDoneMarks(pr: Progress): boolean {
  const tasks = publicData()?.tasks
  if (!tasks) return false
  const owner = new Map<string, string>()
  for (const t of tasks) for (const o of t.objectives) owner.set(o.id, t.id)
  // у целей из своих данных номер вида «<квест>:<n>»
  const isDone = (key: string) => pr.tasks[owner.get(key) ?? key.slice(0, Math.max(0, key.lastIndexOf(':')))] === 'completed'
  const objectives = Object.fromEntries(Object.entries(pr.objectives).filter(([k]) => !isDone(k)))
  const counts = Object.fromEntries(Object.entries(pr.objectiveCounts ?? {}).filter(([k]) => !isDone(k)))
  const removed = Object.keys(pr.objectives).length - Object.keys(objectives).length + Object.keys(pr.objectiveCounts ?? {}).length - Object.keys(counts).length
  if (!removed) return false
  pr.objectives = objectives
  pr.objectiveCounts = counts
  return true
}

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
  const own = statuses(logs.scan().events, profile, bornOf(profile))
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

/** Применяет события из логов после seenUntil ко всем персонажам. */
function catchUpLogs(scan: LogScan): void {
  // первый запуск с этой функцией: прошлое не трогаем (для него есть «Пересобрать из логов»),
  // только запоминаем, докуда логи уже есть
  if (seenUntil) {
    for (const p of PROFILES) {
      const born = bornOf(p)
      for (const [id, st] of statuses(scan.events, p, born > seenUntil ? born : seenUntil)) setTaskFor(p, id, st)
    }
  }
  markSeen(scan.lastTs)
}

/** Барахолка открыта у персонажа, если он пользовался ею после своего создания. */
function fleaFromLogs(scan: LogScan): void {
  for (const p of PROFILES) if ((scan.flea[p] ?? '') > bornOf(p)) markFlea(p)
}

/** Файлы прежних версий, которые больше не нужны: кэш tarkov.help и связи сезонных квестов. */
function removeOldCaches(): void {
  const dir = app.getPath('userData')
  for (const f of ['tarkovhelp-guides.json', 'tarkovhelp-index.json', 'tarkovhelp-season.json', 'tarkovhelp-story.json', 'tarkovhelp-loyalty.json', 'quest-links.json', 'guides.json']) {
    try {
      if (existsSync(join(dir, f))) unlinkSync(join(dir, f))
    } catch {
      /* не удалось — не страшно */
    }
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
  const raised = raiseFromQuests()
  const pruned = pruneDoneMarks(progress)
  if (!raised && !pruned) return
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
  onTask(id, status, p, ts) {
    // при запуске приложение читает текущую сессию с начала — уже учтённое пропускаем
    if (ts && ts <= seenUntil) return
    // событие прежнего персонажа (до того, как его создали заново)
    if (ts && ts <= bornOf(p)) return
    setTaskFor(p, id, status)
    markSeen(ts)
  },
  onFlea(p, ts) {
    if (ts > bornOf(p)) markFlea(p)
  },
  onCreate(p, ts) {
    // при запуске текущая сессия читается с начала — это создание уже учтено
    if (ts > bornOf(p)) startOver(p, ts, new Map())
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
  ipcMain.handle('story:get', () => storyNodes())
  ipcMain.handle('kappa:spawns', () => kappaSpawns())
  ipcMain.handle('progress:import', () => {
    // у каждого персонажа свои квесты: в текущего — в память, остальным — в их файлы
    const scan = logs.scan()
    let own = 0
    for (const p of PROFILES) {
      const list = statuses(scan.events, p, bornOf(p))
      for (const [id, st] of list) setTaskFor(p, id, st)
      if (p === profile) own = list.size
    }
    markSeen(scan.lastTs)
    fleaFromLogs(scan)
    raiseFromQuests()
    saveProgress()
    send('progress', progress)
    return own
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
  ipcMain.handle('progress:kappa-clear', () => {
    progress.kappaFound = []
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
      pruneDoneMarks(progress)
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
  pruneOldVersions('gamedata', CACHE_VERSION) // кэши прошлых версий приложения — по 5 МБ каждый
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
  removeOldCaches()
  progress = loadProgress(profile)
  live.profile = profile
  if (firstSplit) writeJson(progressFile('pvp'), loadProgress('pvp'))
  // один проход по всем сохранённым логам игры — для всего, что ниже
  try {
    const scan = logs.scan()
    if (firstSplit) for (const p of ['season', 'pve'] as Profile[]) for (const [id, st] of statuses(scan.events, p)) setTaskFor(p, id, st)
    // персонажа создали заново (новый сезон, вайп), пока приложение было закрыто
    checkNewCharacters(scan)
    // квесты из сессий, сыгранных, пока приложение было закрыто
    catchUpLogs(scan)
    // барахолка в старых сессиях игры: уровень персонажа не ниже 15-го
    fleaFromLogs(scan)
  } catch (e) {
    console.warn('Не удалось разобрать логи игры:', e)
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
  setInterval(() => loadData(), 15 * 60 * 1000) // полное обновление данных — раз в час (см. stale)
  // карты в докладах сопоставляются с данными игры — поэтому первый запрос после загрузки данных
  loadData().finally(() => {
    refreshGoons()
    refreshPrices()
  })
  setInterval(refreshPrices, PRICES_EVERY) // цены барахолки — раз в 10 минут
  setInterval(refreshGoons, 5 * 60 * 1000) // доклады о Кочевниках — раз в 5 минут
})

app.on('second-instance', () => {
  if (mainWin?.isMinimized()) mainWin.restore()
  mainWin?.focus()
})

app.on('will-quit', () => globalShortcut.unregisterAll())
