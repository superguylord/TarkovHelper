import type { QuestGuide, StoryNode } from '@shared/types'
import { readJson, writeJson } from './store'
import { httpFetch } from './http'
import { similarity } from './similarity'

// Гайды по квестам с tarkov.help: пошаговое прохождение со скриншотами мест.
// Ссылки на квесты берём со страниц торговцев, сам гайд — из их API (/api/ru/quests/<slug>).
const SITE = 'https://tarkov.help'
const TRADERS = [
  'prapor', 'therapist', 'fence', 'skier', 'peacemaker', 'mechanic',
  'ragman', 'jaeger', 'lightkeeper', 'ref', 'btr_driver', 'storyteller'
]
const INDEX_FILE = 'tarkovhelp-index.json'
const GUIDES_FILE = 'tarkovhelp-guides.json'
const INDEX_DAYS = 3
const GUIDE_DAYS = 3

type Index = { at: number; slugs: Record<string, string> } // нормализованное название -> slug
type Guides = Record<string, { at: number; guide: QuestGuide | null }>

let index: Index | null = null
let guides: Guides | null = null

const HEADERS = { 'User-Agent': 'Mozilla/5.0 TarkovHelper' }

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\[pvp zone\]/g, '')
    .replace(/[^a-zа-я0-9]+/g, '')

const decode = (s: string) =>
  s
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim()

async function loadIndex(force = false): Promise<Index> {
  index ??= readJson<Index>(INDEX_FILE, { at: 0, slugs: {} })
  if (!force && Date.now() - index.at < INDEX_DAYS * 86400_000 && Object.keys(index.slugs).length) return index
  // сайт иногда отдаёт страницу торговца не полностью — старые записи не выбрасываем
  const slugs: Record<string, string> = { ...index.slugs }
  const pages = await Promise.all(
    TRADERS.map((t) =>
      httpFetch(`${SITE}/ru/trader/${t}/quests`, { headers: HEADERS })
        .then((r) => (r.ok ? r.text() : ''))
        .catch(() => '')
    )
  )
  for (const html of pages) {
    for (const m of html.matchAll(/<a[^>]*href="\/ru\/quest\/([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
      const name = decode(m[2])
      if (name && name !== 'Читать далее') slugs[norm(name)] = m[1]
    }
  }
  if (!Object.keys(slugs).length) throw new Error('tarkov.help: список квестов не загрузился')
  index = { at: Date.now(), slugs }
  writeJson(INDEX_FILE, index)
  return index
}

/** slug квеста по названию: сначала точное совпадение, потом самое похожее. */
function findSlug(idx: Index, taskName: string): string | null {
  const key = norm(taskName)
  if (idx.slugs[key]) return idx.slugs[key]
  let best: [number, string] | null = null
  for (const [name, slug] of Object.entries(idx.slugs)) {
    const s = similarity(key, name)
    if (s >= 0.85 && (!best || s > best[0])) best = [s, slug]
  }
  return best?.[1] ?? null
}

/** Гайд по названию квеста; если известен адрес страницы (slug, как у глав сюжета) — сразу по нему. */
export async function getGuide(taskName: string, knownSlug?: string): Promise<QuestGuide | null> {
  guides ??= readJson<Guides>(GUIDES_FILE, {})
  const hit = guides[taskName]
  if (hit && Date.now() - hit.at < GUIDE_DAYS * 86400_000) return hit.guide

  let slug: string | null = knownSlug ?? null
  if (!slug) {
    let idx = await loadIndex()
    slug = findSlug(idx, taskName)
    // квест мог появиться на сайте недавно — один раз обновляем список (не чаще раза в час)
    if (!slug && Date.now() - idx.at > 3600_000) {
      idx = await loadIndex(true)
      slug = findSlug(idx, taskName)
    }
  }
  let guide: QuestGuide | null = null
  if (slug) {
    const res = await httpFetch(`${SITE}/api/ru/quests/${encodeURIComponent(slug)}`, { headers: HEADERS })
    if (!res.ok) throw new Error(`tarkov.help: HTTP ${res.status}`)
    const { data } = await res.json()
    guide = { url: `${SITE}/ru/quest/${slug}`, html: data?.guide || data?.guides || '' }
  }
  guides[taskName] = { at: Date.now(), guide }
  writeJson(GUIDES_FILE, guides)
  return guide
}

// ---------- сюжет ----------

const STORY_FILE = 'tarkovhelp-story.json'
type StoryCache = { at: number; nodes: StoryNode[] }
let story: StoryCache | null = null

/**
 * Главы сюжета: список — со страницы «Сюжет», связи между главами — из их API
 * (parent_quest / next_quest). Кэш на 3 дня; если сайт недоступен — отдаём прошлый кэш.
 */
export async function getStory(): Promise<StoryNode[]> {
  story ??= readJson<StoryCache>(STORY_FILE, { at: 0, nodes: [] })
  if (story.nodes.length && Date.now() - story.at < INDEX_DAYS * 86400_000) return story.nodes
  try {
    const page = await httpFetch(`${SITE}/ru/trader/storyteller/quests`, { headers: HEADERS })
    if (!page.ok) throw new Error(`tarkov.help: HTTP ${page.status}`)
    const html = await page.text()
    const slugs = [...new Set([...html.matchAll(/href="\/ru\/quest\/([^"]+)"/g)].map((m) => m[1]))]
    if (!slugs.length) throw new Error('tarkov.help: список сюжетных глав пуст')
    const raw = await Promise.all(
      slugs.map((slug) =>
        httpFetch(`${SITE}/api/ru/quests/${encodeURIComponent(slug)}`, { headers: HEADERS })
          .then((r) => (r.ok ? r.json() : null))
          .then((j) => j?.data ?? j)
          .catch(() => null)
      )
    )
    const known = new Set(slugs)
    const links = (list: any): string[] => (Array.isArray(list) ? list.map((x) => String(x.seo_link)).filter((s) => known.has(s)) : [])
    const nodes: StoryNode[] = []
    raw.forEach((q, i) => {
      if (!q?.name) return
      nodes.push({
        slug: slugs[i],
        name: decode(String(q.name)),
        parents: links(q.parent_quest),
        next: links(q.next_quest),
        goals: Array.isArray(q.goal) ? q.goal.map((g: any) => decode(String(g.name ?? ''))).filter(Boolean) : [],
        url: `${SITE}/ru/quest/${slugs[i]}`
      })
    })
    if (!nodes.length) throw new Error('tarkov.help: главы сюжета не загрузились')
    story = { at: Date.now(), nodes }
    writeJson(STORY_FILE, story)
  } catch (e) {
    if (!story.nodes.length) throw e
  }
  return story.nodes
}

// ---------- уровни лояльности ----------

// В текущей версии игры квесты торговцев открываются по уровням лояльности: tarkov.help ведёт страницы
// «Уровень лояльности - N (Торговец)» со списком квестов. В данных tarkov.dev у многих таких квестов
// требования лояльности нет — берём его отсюда.

export interface LoyaltyGroup {
  trader: string // имя торговца, как в игре на русском
  level: number
  quests: string[] // нормализованные названия квестов
}

const LOYALTY_FILE = 'tarkovhelp-loyalty.json'
type LoyaltyCache = { at: number; groups: LoyaltyGroup[] }
let loyalty: LoyaltyCache | null = null

/** Название квеста в виде для сравнения (как ключи индекса tarkov.help). */
export const questKey = (name: string) => norm(name)

export async function getLoyaltyGroups(): Promise<LoyaltyGroup[]> {
  loyalty ??= readJson<LoyaltyCache>(LOYALTY_FILE, { at: 0, groups: [] })
  if (loyalty.groups.length && Date.now() - loyalty.at < INDEX_DAYS * 86400_000) return loyalty.groups
  try {
    const find = (idx: Index) => Object.entries(idx.slugs).filter(([n]) => /^уровеньлояльности\d/.test(n)).map(([, s]) => s)
    let pages = find(await loadIndex())
    if (!pages.length) pages = find(await loadIndex(true))
    const groups: LoyaltyGroup[] = []
    for (const slug of pages) {
      const res = await httpFetch(`${SITE}/api/ru/quests/${encodeURIComponent(slug)}`, { headers: HEADERS }).catch(() => null)
      if (!res?.ok) continue
      const q = (await res.json())?.data
      const m = /(\d)\s*\(([^)]+)\)/.exec(decode(String(q?.name ?? '')))
      if (!m) continue
      const quests = (Array.isArray(q.next_quest) ? q.next_quest : [])
        .map((x: any) => decode(String(x.name ?? '')))
        .filter((n: string) => n && !/^Уровень лояльности/i.test(n))
        .map(norm)
      groups.push({ trader: m[2].trim(), level: Number(m[1]), quests })
    }
    if (!groups.length) throw new Error('tarkov.help: группы лояльности не загрузились')
    loyalty = { at: Date.now(), groups }
    writeJson(LOYALTY_FILE, loyalty)
  } catch (e) {
    if (!loyalty.groups.length) throw e
  }
  return loyalty.groups
}
