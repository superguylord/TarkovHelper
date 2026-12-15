import type { GameData, KappaSpawns } from '@shared/types'
import { placeOf } from './questGuide'

// Где искать предметы Каппы: места с самым большим шансом за рейд (точки сведены по зданиям и районам карт).

let loading: Promise<KappaSpawns | null> | null = null
/** Файл читается один раз за запуск окна — он нужен только вкладке «Каппа». */
export const loadKappaSpawns = (): Promise<KappaSpawns | null> => (loading ??= window.api.getKappaSpawns())

export interface SpawnPlace {
  map: string // название карты
  place: string // здание и этаж или район; '' — вне подписанных районов
  chance: number | null // шанс за рейд найти предмет хоть раз в этом месте (0…1), null — неизвестен
  spots: number // клеток (мест) с этим предметом здесь
  source: string // где чаще лежит: «россыпью» или тип контейнера
}

export interface SpawnSummary {
  kind: 'chance' | 'spots' | 'none'
  top: SpawnPlace[] // три самых частых места
  sure: SpawnPlace[] // места, где предмет есть всегда (100%)
}

const SURE = 9950 // ≥ 99,5% за рейд считаем «всегда»
const DISTRICT = 500 // м: точка вне зданий относится к району с ближайшей подписью в этих пределах

export function spawnSummary(id: string, sp: KappaSpawns, data: GameData): SpawnSummary {
  const withChance = sp.items[id]
  const cells = withChance ?? sp.noChance[id]
  if (!cells?.length) return { kind: 'none', top: [], sure: [] }
  const maps = new Map(data.maps.map((m) => [m.normalizedName, m]))
  const groups = new Map<string, { map: string; place: string; none: number; spots: number; src: Map<number, number> }>()
  const sure: SpawnPlace[] = []
  for (const c of cells) {
    const [m, x, y, z, v] = c
    const map = maps.get(sp.maps[m])
    const mapName = map?.name ?? sp.maps[m]
    // у карты без подписанных районов место — вся карта; у остальных точки вдали от районов — «другие места»
    const place = !map?.labels?.length ? '' : placeOf(map, { x, y, z }, DISTRICT) || 'другие места карты'
    const key = `${mapName}|${place}`
    const g = groups.get(key) ?? { map: mapName, place, none: 1, spots: 0, src: new Map() }
    g.spots += withChance ? 1 : v
    if (withChance) {
      g.none *= 1 - v / 10000
      const src = (c as number[])[5]
      g.src.set(src, (g.src.get(src) ?? 0) + v)
      if (v >= SURE) sure.push({ map: mapName, place, chance: 1, spots: 1, source: sourceName(sp, src) })
    }
    groups.set(key, g)
  }
  const top = [...groups.values()]
    .map((g) => ({
      map: g.map,
      place: g.place,
      chance: withChance ? 1 - g.none : null,
      spots: g.spots,
      source: withChance ? sourceName(sp, [...g.src].sort((a, b) => b[1] - a[1])[0][0]) : ''
    }))
    .sort((a, b) => (b.chance ?? 0) - (a.chance ?? 0) || b.spots - a.spots)
    .slice(0, 3)
  return { kind: withChance ? 'chance' : 'spots', top, sure }
}

const sourceName = (sp: KappaSpawns, src: number) => (src < 0 ? 'россыпью' : (sp.containers[src] ?? 'в контейнере'))

/** «6,2%», «17%», «<0,1%». */
export const pct = (p: number) =>
  p < 0.001 ? '<0,1%' : `${(p * 100).toLocaleString('ru-RU', { maximumFractionDigits: p < 0.1 ? 1 : 0 })}%`
