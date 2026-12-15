import type { GameData, MapInfo, MapPoint, Point3, Task, TaskObjective } from '@shared/types'
import { OFF_RAID } from './mapMarkers'

// Свой гайд к квесту — только из фактов наших данных: точки целей, подписи районов, здания и этажи карт,
// ключи, предметы, боссы рядом. Чужих текстов и скриншотов здесь нет.

export interface GuideSpot {
  map: string // normalizedName
  text: string // «здание «Общага», 3 этаж» / «район «Аптека 1»»
  points: MapPoint[]
}

export interface GuideStep {
  n: number
  obj: TaskObjective
  where: string // общее описание места, если точек нет
  spots: GuideSpot[]
  tips: string[]
}

export interface QuestGuideData {
  requires: string[]
  keys: string[]
  maps: string[] // карты с точками целей (normalizedName), по порядку целей
  steps: GuideStep[]
}

const LABEL_NEAR = 35 // м: точка в самом районе
const LABEL_AROUND = 120 // м: «рядом с районом»
const BOSS_NEAR = 150 // м: босс может появиться рядом с целью

const dist = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z)

/** Этаж и здание по высоте точки (зоны этажей карты). */
function floorOf(map: MapInfo, p: Point3): { floor: string; building: string } | null {
  for (const layer of map.layers ?? []) {
    for (const e of layer.extents) {
      if (p.y < e.height[0] || p.y > e.height[1]) continue
      if (!e.areas.length) return { floor: layer.name, building: '' }
      for (const a of e.areas) {
        const [x1, z1, x2, z2] = a.rect
        if (p.x >= Math.min(x1, x2) && p.x <= Math.max(x1, x2) && p.z >= Math.min(z1, z2) && p.z <= Math.max(z1, z2)) {
          return { floor: layer.name, building: a.name }
        }
      }
    }
  }
  return null
}

/** Описание места точки: здание и этаж, иначе ближайший район карты. */
function describe(map: MapInfo, p: Point3): string {
  const parts: string[] = []
  const f = floorOf(map, p)
  if (f?.building) parts.push(`здание «${f.building}»`)
  else {
    let best: { text: string; d: number } | null = null
    for (const l of map.labels ?? []) {
      const d = dist(l, p)
      if (d < LABEL_AROUND && (!best || d < best.d)) best = { text: l.text, d }
    }
    if (best) parts.push(best.d < LABEL_NEAR ? `район «${best.text}»` : `рядом с районом «${best.text}»`)
  }
  if (f) parts.push(f.floor.toLowerCase())
  return parts.join(', ') || 'место отмечено на карте'
}

export function questGuide(task: Task, data: GameData): QuestGuideData {
  const maps = new Map(data.maps.map((m) => [m.normalizedName, m]))
  const taskName = (id: string) => data.tasks.find((t) => t.id === id)?.name
  const requires = [
    task.minPlayerLevel > 1 ? `уровень ${task.minPlayerLevel}` : '',
    ...(task.traderLevels ?? []).filter((r) => r.level > 1).map((r) => `${r.trader}: лояльность ${r.level}`),
    ...task.requires.map((r) => taskName(r.taskId)).filter(Boolean).map((n) => `после «${n}»`)
  ].filter(Boolean)
  const keys = [...new Set(task.neededKeys.flatMap((k) => k.keys))]

  const usedMaps: string[] = []
  const steps = task.objectives.map((o, i): GuideStep => {
    // точки одной цели группируем по описанию места («одно из мест: …»)
    const spots: GuideSpot[] = []
    for (const p of o.points) {
      const m = maps.get(p.map)
      if (!m) continue
      if (!usedMaps.includes(m.normalizedName)) usedMaps.push(m.normalizedName)
      const text = describe(m, p)
      const same = spots.find((s) => s.map === m.normalizedName && s.text === text)
      if (same) same.points.push(p)
      else spots.push({ map: m.normalizedName, text, points: [p] })
    }
    const mapName = (n: string) => maps.get(n)?.name ?? n
    let where = ''
    if (!spots.length) {
      if (OFF_RAID.has(o.type)) where = 'у торговца, вне рейда'
      else if (o.maps.length) where = `${o.maps.map(mapName).join(', ')} — точного места в данных нет`
      else if (task.map) where = `${mapName(task.map)} — в рейде`
      else where = 'любая карта'
    }

    const tips = [...(o.hints ?? [])]
    if ((o.count ?? 1) > 1 && !tips.some((h) => /×\d/.test(h))) tips.push(`Нужно: ${o.count}`)
    const bosses = new Set<string>()
    for (const s of spots) {
      const m = maps.get(s.map)
      for (const b of m?.bossSpawns ?? []) {
        if (s.points.some((p) => dist(b, p) < BOSS_NEAR)) bosses.add(`${b.name} (${Math.round(b.chance * 100)}% за рейд)`)
      }
    }
    if (bosses.size) tips.push(`Рядом может быть: ${[...bosses].join(', ')}`)
    return { n: i + 1, obj: o, where, spots, tips }
  })
  return { requires, keys, maps: usedMaps, steps }
}

/**
 * Короткое имя места для сводок: «Общага, 3 этаж», «Лесопилка» или '' — далеко от подписанных районов.
 * Точка вне зданий относится к району с ближайшей подписью (в пределах radius метров).
 */
export function placeOf(map: MapInfo, p: Point3, radius = LABEL_AROUND): string {
  const f = floorOf(map, p)
  // «Складской бункер, бункеры» — этаж уже в названии здания, второй раз не пишем
  if (f?.building) return f.building.toLowerCase().includes(f.floor.toLowerCase().slice(0, 5)) ? f.building : `${f.building}, ${f.floor.toLowerCase()}`
  let best: { text: string; d: number } | null = null
  for (const l of map.labels ?? []) {
    const d = dist(l, p)
    if (d < radius && (!best || d < best.d)) best = { text: l.text, d }
  }
  if (!best) return f ? f.floor : ''
  return f ? `${best.text}, ${f.floor.toLowerCase()}` : best.text
}

/** Этаж, на котором стоит точка (для переключения этажа на мини-карте). */
export function floorName(map: MapInfo, p: Point3): string | null {
  return floorOf(map, p)?.floor ?? null
}
