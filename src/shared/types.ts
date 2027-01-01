// Типы, общие для main-процесса и интерфейса.

// режимы данных tarkov.dev: обычный PvP, PvE и PvP-сезон (свой набор квестов и своя барахолка)
export type GameMode = 'regular' | 'pve' | 'pvp-season'

/** Персонаж: обычный PvP, сезонный PvP и PvE — у каждого свои квесты, убежище и уровень. */
export type Profile = 'pvp' | 'season' | 'pve'
export const PROFILE_LABEL: Record<Profile, string> = { pvp: 'PvP', season: 'PvP Сезон', pve: 'PvE' }
/** Какие данные tarkov.dev нужны персонажу. */
export const dataMode = (p: Profile): GameMode => (p === 'pve' ? 'pve' : p === 'season' ? 'pvp-season' : 'regular')

/**
 * Номер квеста из логов, который не является обычным квестом: шаблоны ежедневных и еженедельных
 * заданий созданы в 2021 году, а всё, что старше 2024, в данных tarkov.dev уже есть. Номер квеста —
 * ObjectId: первые 8 символов — время создания.
 */
export const isRepeatableTemplate = (id: string) =>
  /^[0-9a-f]{24}$/.test(id) && parseInt(id.slice(0, 8), 16) * 1000 < Date.UTC(2024, 0, 1)

export interface Point3 {
  x: number
  y: number
  z: number
}

export interface MapPoint extends Point3 {
  map: string // normalizedName карты
  outline?: { x: number; z: number }[] // контур зоны, если он известен
}

export interface Extract {
  name: string
  faction: string // pmc | scav | shared | transit
  position: Point3 | null
  note?: string // условие выхода: оплата, предмет, переход на другую карту
}

export interface MapLabel {
  x: number
  z: number
  text: string
  size?: number // относительный размер шрифта, 100 — обычный (у мелких подписей 60–90)
  rotation?: number // поворот в градусах (названия улиц)
}

export interface MapLock extends Point3 {
  key: string // id ключа
  keyName: string
  kind: 'door' | 'trunk' | 'container'
  power: boolean // открывается только при включённом электричестве
}

export interface MapLoot extends Point3 {
  // container — сейф/ящик; loose — редкая находка; injector — инъекторы
  kind: 'container' | 'loose' | 'injector'
  name: string // название контейнера; у рассыпного лута — пусто
  items: string[] // id предметов этой категории, которые тут могут лежать (у рассыпного лута)
}

/** Место появления босса: центр его точек появления в этой зоне. */
export interface BossSpawn extends Point3 {
  name: string
  zone: string // название места по-русски, если есть в данных
  chance: number // шанс, что босс появится именно здесь, за рейд (0..1)
  bossChance: number // шанс, что босс вообще будет на карте
  approx?: boolean // в данных нет точек — отметка стоит на подписи района с тем же названием
}

export interface MapBoss {
  name: string
  chance: number // 0..1
  zones: string[] // где появляется (если в данных есть названия мест)
}

/** Глава сюжета (свои данные): связи «что открывает что» дают ветки и концовки. */
export interface StoryNode {
  slug: string
  name: string
  parents: string[] // slug глав, после которых открывается
  next: string[] // slug следующих глав
  goals: string[] // цели главы
  guide?: StoryStep[] // как пройти главу (свой пересказ)
  url: string
}

/** Шаг прохождения главы сюжета. */
export interface StoryStep {
  title: string
  text: string[]
  photos?: WikiPhoto[]
}

/** Фото со страницы EFT Wiki (места в главах сюжета, сборки «Оружейника»): грузится из вики, в приложение не входит. */
/**
 * Где обычно лежат предметы «Коллекционера» (resources/data/kappa-spawns.json): на земле или в каких контейнерах.
 * items: [номер источника в sources, сколько раз в среднем выпадает за рейд], от частого к редкому;
 * sure — источники с гарантированным спавном; noChance — предметы новее данных о шансах: сколько у них точек на земле на картах.
 */
export interface KappaSpawns {
  dataDate: string
  sources: string[] // «На земле», «Спортивные сумки», «Куртки»…
  items: Record<string, [number, number][]>
  sure: Record<string, number[]>
  noChance: Record<string, number>
}

export interface WikiPhoto {
  thumb: string // превью ~480 px
  full: string // для просмотра, до 1600 px
  caption: string
  page: string // страница файла на вики (источник)
}

export interface MapInfo {
  normalizedName: string
  name: string
  nameIds: string[] // идентификаторы локации из логов игры (bigmap, factory4_day...)
  svgPath?: string
  svgLayer?: string // слой основного уровня внутри SVG
  layers: MapLayer[] // этажи и подземные уровни
  labels: MapLabel[] // подписи районов и зданий
  spawns?: Point3[] // спауны ЧВК (близкие точки одного места слиты в одну)
  bosses?: MapBoss[] // боссы локации с шансом появления
  bossSpawns?: BossSpawn[] // где именно появляются боссы (точка на каждое место)
  btrStops?: (Point3 & { name: string })[] // остановки БТР (Лес, Улицы)
  locks?: MapLock[] // запертые двери, багажники и контейнеры с ключами
  loot?: MapLoot[] // редкий лут: сейфы, ящики снабжения и места, где может лежать дорогой предмет
  tilePath?: string
  tileSize?: number
  minZoom?: number
  maxZoom?: number
  transform: number[]
  coordinateRotation: number
  bounds: number[][]
  svgBounds?: number[][] // у некоторых карт (Резерв) SVG привязан к своему прямоугольнику
  extracts: Extract[]
}

/** Этаж карты: свой слой в SVG и/или свои тайлы, плюс зоны, где он «включается» по высоте. */
export interface MapLayer {
  name: string
  svgLayer?: string
  tilePath?: string
  // по высоте y и зонам зданий (прямоугольники [x1, z1, x2, z2]) определяем, на каком этаже точка;
  // пустой список зон — этаж занимает всю карту
  extents: { height: [number, number]; areas: MapArea[] }[]
}

export interface MapArea {
  name: string // здание, по-русски, если известно
  rect: [number, number, number, number]
}

export interface TaskObjective {
  id: string
  type: string
  description: string
  optional: boolean
  count?: number // сколько нужно (принести, найти, убить), если больше одного
  maps: string[]
  points: MapPoint[]
  hints: string[] // что взять с собой и на что обратить внимание
  bring: BringItem[] // что нужно иметь при себе в рейде для этой цели
}

/** Предмет, который нужно взять в рейд: ключ, закладка, маркер и т.п. */
export interface BringItem {
  name: string // несколько подходящих предметов — через «или»
  count: number
  kind: 'key' | 'plant' | 'mark' | 'use' | 'questItem'
}

export interface Task {
  id: string
  name: string
  trader: string
  map: string | null
  minPlayerLevel: number
  kappaRequired: boolean
  traderLevels?: { trader: string; level: number }[] // лояльность торговцев, без которой квест не взять
  wikiLink: string
  requires: { taskId: string; status: string[] }[]
  neededKeys: { map: string | null; keys: string[] }[] // ключи, которые понадобятся, по картам
  objectives: TaskObjective[]
  season?: string // сезонный квест (например, KORD BREACH) — из своих данных, статус по логам
  source?: 'wiki' // квест из своих данных (по фактам EFT Wiki) — в данных tarkov.dev его ещё нет
  tips?: string[] // свои подсказки к квесту (факты EFT Wiki своими словами)
  photos?: WikiPhoto[] // фото с вики (пример сборки «Оружейника»)
}

export interface Item {
  id: string
  name: string
  shortName: string
  avg24hPrice: number | null // средняя цена на барахолке за сутки
  lastLowPrice: number | null // самое дешёвое предложение на барахолке при последней проверке tarkov.dev
  offers?: number // сколько было предложений при этой проверке
  priceUpdated?: string // когда tarkov.dev проверял цену (ISO)
  basePrice: number
  width: number
  height: number
  iconLink: string
  bestTrader: { name: string; price: number } | null
  sellTo: TraderPrice[] // сколько дают торговцы, от большего к меньшему
  buyFrom: TraderOffer[] // где купить у торговцев, от дешёвого к дорогому
  usedInTasks: string[]
}

export interface TraderPrice {
  trader: string
  price: number // в валюте торговца
  currency: string // RUB | USD | EUR
  priceRUB: number
}

export interface TraderOffer extends TraderPrice {
  level: number // нужный уровень лояльности
  taskUnlock: string | null // квест, который открывает товар
  buyLimit: number | null
}

export interface TraderInfo {
  id: string
  name: string
  normalizedName: string
  resetTime: string | null // когда обновится ассортимент (ISO)
}

export interface HideoutLevel {
  level: number
  constructionTime: number // секунды
  items: { itemId: string; name: string; count: number; fir: boolean }[]
  stations: { stationId: string; name: string; level: number }[]
  traders: { name: string; level: number }[]
  skills: { name: string; level: number }[]
}

export interface HideoutStation {
  id: string
  name: string
  image?: string // значок зоны как в игре
  area?: number // номер зоны в игре — в этом порядке зоны идут на панели убежища
  levels: HideoutLevel[]
}

export interface GameData {
  fetchedAt: number
  pricesAt?: number // когда отдельно обновлялись цены барахолки (между полными обновлениями)
  outdated?: boolean // кэш прошлой версии приложения — обновить при первой возможности
  gameMode: GameMode
  traders: TraderInfo[]
  maps: MapInfo[]
  tasks: Task[]
  items: Item[]
  hideout: HideoutStation[]
  goonReports?: GoonReport[] // последние доклады о Кочевниках из данных карт tarkov.dev
  collector?: { taskId: string; items: { id: string; count: number }[] } // предметы для «Коллекционера» (Каппа)
}

export type TaskStatus = 'active' | 'completed' | 'failed'

export interface Progress {
  playerLevel: number
  tasks: Record<string, TaskStatus>
  objectives: Record<string, boolean> // цели, отмеченные выполненными вручную
  objectiveCounts?: Record<string, number> // сколько уже сделано у целей с количеством
  hideout: Record<string, number> // построенный уровень модуля убежища
  traders?: Record<string, number> // уровень лояльности торговца (по имени); не задан — 1
  fleaOpen?: boolean // в логах видно, что персонаж пользовался барахолкой — значит, она открыта
  storyChoices?: Record<string, string> // решения в сюжете: что сделано с кейсом, Керманом, Смотрителем
  ownedItems?: string[] // отмечено в плане рейда «У меня есть»
  kappaFound?: string[] // предметы «Коллекционера», отмеченные найденными
  questNotes?: Record<string, string> // свои заметки к квестам (id квеста -> текст)
  lostItems?: string[] // отмечено «Нету»: предмета нет, а купить негде — такие квесты не показываются на картах
  createdAt?: string // когда создан персонаж, к которому относится прогресс (время из логов игры)
}

export const FLEA_LEVEL = 15 // с этого уровня открывается барахолка

/** Что изменит пересборка квестов персонажа по логам игры. */
export interface RebuildPlan {
  profile: Profile
  update: { id: string; from: TaskStatus | null; to: TaskStatus }[] // статус в логах этого персонажа другой
  same: number // квесты, у которых статус уже совпадает с логами
  backup?: string // куда сохранён прежний прогресс (после применения)
}

export interface Hotkeys {
  overlay: string // показать/скрыть оверлей
  price: string // цена предмета под курсором
}

// scheme — своя перерисованная векторная карта, detailed — подробная подложка (вид сверху, как со спутника)
export type MapStyle = 'scheme' | 'detailed'

export interface Settings {
  mapStyle: MapStyle
  gamePath: string
  screenshotsPath: string
  gameMode: 'auto' | Profile // какой персонаж сейчас: по логам или выбранный вручную
  hotkeys: Hotkeys
  deleteScreenshots: boolean // удалять скриншоты после чтения позиции
  settingsVersion: number // для разовых переносов старых настроек
}

export interface PlayerPosition extends Point3 {
  map: string | null
  yaw: number // градусы, 0 = север игры (+z)
  at: number
}

export interface PriceResult {
  at: number
  text: string // что распознал OCR
  item: Item | null
  candidates: Item[]
}

export interface LiveState {
  currentMap: string | null
  inRaid: boolean
  detectedMode: Profile | null // персонаж по логам игры
  profile: Profile // персонаж, чей прогресс сейчас показан
  position: PlayerPosition | null
  logStatus: string
  dataStatus: string
  hotkeyProblems: string[] // клавиши, которые не удалось занять (заняты другой программой или записаны неверно)
  notice?: { title: string; text: string; detail: string } // разовое сообщение: персонаж создан заново
}

/** Доклад о Кочевниках (Отступники: Big Pipe, Birdeye, Knight) из tarkov.dev. */
export interface GoonReport {
  map: string | null // normalizedName карты в приложении
  mapName: string
  reporter: string
  at: number // примерное время доклада, мс
}

export interface GoonsState {
  last: GoonReport | null
  history: GoonReport[] // все доклады за последние часы, новые первыми
  fetchedAt: number
  error: string | null
}

/** Состояние автообновления. */
export interface UpdateState {
  status: 'dev' | 'local' | 'idle' | 'checking' | 'none' | 'downloading' | 'ready' | 'error'
  current: string // установленная версия
  version?: string // новая версия
  percent?: number
  error?: string
}

export type OverlayMode = 'hidden' | 'full'

export interface Api {
  getData(): Promise<GameData | null>
  refreshData(): Promise<void>
  getSettings(): Promise<Settings>
  setSettings(patch: Partial<Settings>): Promise<Settings>
  getProgress(): Promise<Progress>
  setTaskStatus(taskId: string, status: TaskStatus | null): Promise<Progress>
  setPlayerLevel(level: number): Promise<Progress>
  setObjectiveDone(objectiveId: string, done: boolean): Promise<Progress>
  setObjectiveCount(objectiveId: string, count: number, total: number): Promise<Progress>
  setHideoutLevel(stationId: string, level: number): Promise<Progress>
  setTraderLevel(trader: string, level: number): Promise<Progress>
  getStory(): Promise<StoryNode[]>
  getKappaSpawns(): Promise<KappaSpawns | null>
  getGoons(): Promise<GoonsState>
  getUpdate(): Promise<UpdateState>
  checkUpdate(): Promise<void>
  installUpdate(): Promise<void>
  importFromLogs(): Promise<number>
  rebuildFromLogs(apply: boolean): Promise<RebuildPlan>
  setStoryChoice(key: string, value: string | null): Promise<Progress>
  setItemMark(name: string, mark: 'owned' | 'lost' | null): Promise<Progress>
  setKappaFound(itemId: string, found: boolean): Promise<Progress>
  clearKappaFound(): Promise<Progress> // снять все отметки «Каппы» у персонажа
  setQuestNote(taskId: string, text: string): Promise<Progress>
  getLive(): Promise<LiveState>
  setCurrentMap(map: string | null): Promise<void>
  checkPrice(): Promise<void>
  searchItems(query: string): Promise<Item[]>
  setOverlayMode(mode: OverlayMode): Promise<void>
  pickFolder(): Promise<string | null>
  invokeExtra<T = unknown>(channel: string, ...args: unknown[]): Promise<T> // разделы своей сборки
  on(
    channel: 'data' | 'live' | 'progress' | 'price' | 'overlay-mode' | 'settings' | 'goons' | 'update',
    cb: (payload: any) => void
  ): () => void
}
