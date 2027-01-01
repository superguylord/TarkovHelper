import { app } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { GameData, KappaSpawns, StoryNode, StoryStep, Task, WikiPhoto } from '@shared/types'

// Свой набор данных о квестах (resources/data/wiki-quests.json): квесты, которых ещё нет в данных
// tarkov.dev (сезонные, новые квесты обновлений), требования и главы сюжета. Собран из фактов
// EFT Wiki (лицензия CC BY-NC-SA, источник указывается в приложении). Само приложение вики не читает —
// файл обновляется вместе с приложением.

export interface WikiQuest {
  id: string | null // номер квеста в игре (тот же, что в логах)
  name: string
  trader: string | null
  location: string | null
  previous: string[]
  previousStatus: 'complete' | 'active' | 'failed'
  next: string[]
  kappa: boolean | null
  level: number | null
  loyalty: { trader: string; level: number }[]
  requirements: string[]
  objectives: string[]
  season: string | null
  story: boolean
  wiki: string
  updated: string
}

interface WikiData {
  source: string
  license: string
  licenseUrl: string
  builtAt: string
  quests: WikiQuest[]
}

const dataDir = () => (app.isPackaged ? join(process.resourcesPath, 'data') : join(app.getAppPath(), 'resources', 'data'))

let cache: WikiData | null = null
function wiki(): WikiData {
  if (cache) return cache
  try {
    cache = JSON.parse(readFileSync(join(dataDir(), 'wiki-quests.json'), 'utf8')) as WikiData
  } catch (e) {
    console.warn('Свои данные о квестах не прочитались:', e)
    cache = { source: '', license: '', licenseUrl: '', builtAt: '', quests: [] }
  }
  return cache
}

export const WIKI_ATTRIBUTION = 'EFT Wiki (CC BY-NC-SA)'

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Квест из своих данных в виде квеста приложения. idOfName — номер квеста по названию (для связей). */
function toTask(q: WikiQuest, data: GameData, idOfName: (name: string) => string | undefined): Task {
  const id = q.id ?? `wiki:${q.name}`
  const mapsIn = (text: string) =>
    data.maps.filter((m) => new RegExp(`(^|[^а-яё])${escapeRe(m.name)}([^а-яё]|$)`, 'i').test(text)).map((m) => m.normalizedName)
  const objectives = q.objectives.map((text, i) => ({
    id: `${id}:${i}`,
    type: 'wiki',
    description: text,
    optional: /опционально|необязательно/i.test(text),
    maps: mapsIn(text),
    points: [],
    hints: [],
    bring: []
  }))
  const locMaps = q.location ? mapsIn(q.location) : []
  const maps = [...new Set([...locMaps, ...objectives.flatMap((o) => o.maps)])]
  const status = q.previousStatus === 'active' ? ['active'] : q.previousStatus === 'failed' ? ['failed'] : ['complete']
  return {
    id,
    name: q.name,
    trader: q.trader ?? '',
    map: maps.length === 1 ? maps[0] : null,
    minPlayerLevel: q.level ?? 0,
    kappaRequired: !!q.kappa,
    traderLevels: q.loyalty.filter((r) => r.level > 1),
    wikiLink: q.wiki,
    requires: q.previous.map((n) => idOfName(n)).filter((x): x is string => !!x).map((taskId) => ({ taskId, status })),
    neededKeys: [],
    objectives,
    ...(q.season ? { season: q.season } : {}),
    ...(tips()[id] ? { tips: tips()[id] } : {}),
    ...(questPhotos()[id] ? { photos: questPhotos()[id] } : {}),
    source: 'wiki'
  }
}

function nameIndex(data: GameData): (name: string) => string | undefined {
  const ids = new Map<string, string>()
  for (const t of data.tasks) ids.set(t.name, t.id)
  for (const q of wiki().quests) if (!ids.has(q.name)) ids.set(q.name, q.id ?? `wiki:${q.name}`)
  return (name) => ids.get(name)
}

// Когда заканчиваются сезоны сезонного PvP (EFT Wiki, «Сезоны»). Квесты закончившегося сезона
// выполнить уже нельзя — их не показываем.
const SEASON_END: Record<string, string> = { 'KORD BREACH': '2026-12-07T09:00:00Z' }
const seasonOver = (season: string | null) => !!season && !!SEASON_END[season] && Date.now() > Date.parse(SEASON_END[season])

/**
 * Квесты из своих данных, которых нет в данных tarkov.dev: сезонные (для сезонного персонажа) и те,
 * о которых персонаж уже знает из логов (новые квесты обновлений, ещё не попавшие в tarkov.dev).
 */
export function extraTasks(data: GameData, opts: { season: boolean; known: ReadonlySet<string> }): Task[] {
  const have = new Set(data.tasks.map((t) => t.id))
  const idOfName = nameIndex(data)
  const out: Task[] = []
  for (const q of wiki().quests) {
    if (q.story || (q.id && have.has(q.id)) || seasonOver(q.season)) continue
    const wanted = (q.season && opts.season) || (!!q.id && opts.known.has(q.id))
    if (wanted) out.push(toTask(q, data, idOfName))
  }
  return out
}

// ---------- свои подсказки ----------

let tipsCache: Record<string, string[]> | null = null
function tips(): Record<string, string[]> {
  if (tipsCache) return tipsCache
  try {
    tipsCache = (JSON.parse(readFileSync(join(dataDir(), 'quest-tips.json'), 'utf8')).tips ?? {}) as Record<string, string[]>
  } catch {
    tipsCache = {}
  }
  return tipsCache
}

/** Подсказки к квестам (по номеру квеста) — квестам из данных tarkov.dev. */
let photosCache: Record<string, WikiPhoto[]> | null = null
/** Где спавнятся предметы Каппы. Не кэшируем: файл нужен только вкладке «Каппа», и она держит его у себя. */
export function kappaSpawns(): KappaSpawns | null {
  try {
    return JSON.parse(readFileSync(join(dataDir(), 'kappa-spawns.json'), 'utf8')) as KappaSpawns
  } catch {
    return null
  }
}

function questPhotos(): Record<string, WikiPhoto[]> {
  if (photosCache) return photosCache
  try {
    photosCache = (JSON.parse(readFileSync(join(dataDir(), 'quest-photos.json'), 'utf8')).photos ?? {}) as Record<string, WikiPhoto[]>
  } catch {
    photosCache = {}
  }
  return photosCache
}

/** Подсказки и фото (пример сборки «Оружейника») — квестам из данных tarkov.dev. */
export function applyTips(data: GameData): void {
  const all = tips()
  const photos = questPhotos()
  for (const t of data.tasks) {
    if (all[t.id]) t.tips = all[t.id]
    if (photos[t.id]) t.photos = photos[t.id]
  }
}

/** Требования лояльности из своих данных — квестам tarkov.dev, где их нет (по номеру квеста). */
export function applyWikiRequirements(data: GameData): void {
  const byId = new Map(wiki().quests.filter((q) => q.id && q.loyalty.length).map((q) => [q.id!, q]))
  for (const t of data.tasks) {
    const q = byId.get(t.id)
    if (!q) continue
    for (const r of q.loyalty) {
      if (r.level < 2) continue
      const own = t.traderLevels?.find((x) => x.trader === r.trader)
      if (own) own.level = Math.max(own.level, r.level)
      else t.traderLevels = [...(t.traderLevels ?? []), { ...r }]
    }
  }
}

// ---------- сюжет ----------

// Главы сюжета и развилка концовок. Идентификаторы глав — свои (по ним хранятся отметки прохождения и
// подсказки концовок), названия и цели — из своих данных, ссылка — на статью вики.
const ROOT = 'reliz-escape-from-tarkov-10'
const STORY: { slug: string; name: string; wiki: string; parents: string[] }[] = [
  { slug: ROOT, name: 'Начало сюжета (релиз 1.0)', wiki: 'Главы истории', parents: [] },
  { slug: 'tur', name: 'Тур', wiki: 'Тур', parents: [ROOT] },
  { slug: 'nebesa-v-ogne', name: 'Небеса в огне', wiki: 'Небеса в огне', parents: ['tur'] },
  { slug: 'bilet', name: 'Билет', wiki: 'Билет', parents: ['nebesa-v-ogne'] },
  { slug: 'bilet-kerman', name: 'Билет. Керман. «Спаситель»', wiki: 'Концовки', parents: ['bilet'] },
  { slug: 'bilet-prapor', name: 'Билет. Прапор. «Падший»', wiki: 'Концовки', parents: ['bilet'] },
  { slug: 'bilet-smotritel-mayaka-ostatsya-v-tarkove', name: 'Билет. Смотритель Маяка. «Остаться в Таркове»', wiki: 'Концовки', parents: ['bilet'] },
  { slug: 'bilet-prapor-bistro', name: 'Билет. Прапор. Быстрая концовка. «Выживший»', wiki: 'Концовки', parents: ['bilet'] },
  { slug: 'oni-uje-zdes', name: 'Они уже здесь', wiki: 'Они уже здесь', parents: [ROOT] },
  { slug: 'batya', name: 'Батя', wiki: 'Батя', parents: [ROOT] },
  { slug: 'sluchainiy-svidetel', name: 'Случайный свидетель', wiki: 'Случайный свидетель', parents: [ROOT] },
  { slug: 'siniy-ogon', name: 'Синий огонь', wiki: 'Синий Огонь', parents: [ROOT] },
  { slug: 'neizvestnye', name: 'Неизвестные', wiki: 'Неизвестные', parents: [ROOT] },
  { slug: 'labirint', name: 'Лабиринт', wiki: 'Лабиринт (глава истории)', parents: [ROOT] },
  { slug: 'borey', name: 'Борей', wiki: 'Борей', parents: [ROOT] }
]
const wikiUrl = (title: string) => `https://escapefromtarkov.fandom.com/ru/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`

let guidesCache: Record<string, StoryStep[]> | null = null
function storyGuides(): Record<string, StoryStep[]> {
  if (guidesCache) return guidesCache
  try {
    guidesCache = (JSON.parse(readFileSync(join(dataDir(), 'story-guides.json'), 'utf8')).guides ?? {}) as Record<string, StoryStep[]>
  } catch {
    guidesCache = {}
  }
  return guidesCache
}

export function storyNodes(): StoryNode[] {
  const byName = new Map(wiki().quests.map((q) => [q.name, q]))
  const guides = storyGuides()
  return STORY.map((c) => ({
    slug: c.slug,
    name: c.name,
    parents: c.parents,
    next: STORY.filter((x) => x.parents.includes(c.slug)).map((x) => x.slug),
    goals: c.wiki === 'Концовки' ? [] : (byName.get(c.wiki)?.objectives ?? []),
    guide: guides[c.slug],
    url: wikiUrl(c.wiki)
  }))
}
