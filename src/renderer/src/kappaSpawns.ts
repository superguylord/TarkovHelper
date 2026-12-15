import type { KappaSpawns } from '@shared/types'

// Где обычно лежат предметы Каппы: на земле или в каких контейнерах, и какая доля находок на каждый источник.

let loading: Promise<KappaSpawns | null> | null = null
/** Файл читается один раз за запуск окна — он нужен только вкладке «Каппа». */
export const loadKappaSpawns = (): Promise<KappaSpawns | null> => (loading ??= window.api.getKappaSpawns())

export interface SpawnSummary {
  kind: 'chance' | 'spots' | 'none'
  top: { name: string; share: number }[] // три самых частых источника, доля находок 0…1
  sure: string[] // источники, где предмет есть всегда (100%)
  spots: number // для предметов новее данных о шансах: точек на земле на картах
}

export function spawnSummary(id: string, sp: KappaSpawns): SpawnSummary {
  const list = sp.items[id]
  if (list?.length) {
    const total = list.reduce((s, [, v]) => s + v, 0)
    return {
      kind: 'chance',
      top: list.slice(0, 3).map(([src, v]) => ({ name: sp.sources[src] ?? '?', share: v / total })),
      sure: (sp.sure[id] ?? []).map((src) => sp.sources[src] ?? '?'),
      spots: 0
    }
  }
  const spots = sp.noChance[id] ?? 0
  return { kind: spots ? 'spots' : 'none', top: [], sure: [], spots }
}

/** «38%», «<1%». */
export const pct = (p: number) => (p < 0.01 ? '<1%' : `${Math.round(p * 100)}%`)
