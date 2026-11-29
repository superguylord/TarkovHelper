import type { GameData, MapInfo, Progress, Task, TaskObjective } from '@shared/types'
import type { MapMarker } from './components/MapView'
import { questState } from './questLogic'

export type Faction = 'pmc' | 'scav'

/** Сторона, за которую играет пользователь (выбирается на карте, помним между запусками). */
export function loadFaction(): Faction {
  try {
    return localStorage.getItem('faction') === 'scav' ? 'scav' : 'pmc'
  } catch {
    return 'pmc'
  }
}

export interface MarkerOptions {
  quests: boolean
  extracts: boolean
  faction: Faction
  selectedTask: string | null
  hiddenTasks?: ReadonlySet<string> // квесты, которые не показываем (нужный предмет отмечен «Нету»)
}

// задания на убийство не привязаны к точке — маркер для них только мешает
const isKill = (o: TaskObjective) => o.type === 'shoot'

// цели, которые делаются у торговца или в меню, а не в рейде: «передать», «продать», уровень и т.п.
export const OFF_RAID = new Set([
  'giveItem',
  'giveQuestItem',
  'sellItem',
  'traderLevel',
  'traderStanding',
  'taskStatus',
  'playerLevel',
  'skill',
  'experience',
  'buildWeapon',
  'dialogue'
])

/**
 * Цель относится к этой карте: у неё здесь точки или карта в данных. Цель без карты (например, «найти
 * в рейде») относим к карте квеста — кроме тех, что делаются вне рейда (сдать предметы торговцу).
 */
export function objectiveHere(o: TaskObjective, task: Task, map: string): boolean {
  if (o.points.some((p) => p.map === map) || o.maps.includes(map)) return true
  return !o.maps.length && !o.points.length && task.map === map && !OFF_RAID.has(o.type)
}

/**
 * Взятые квесты, по которым на этой карте есть что делать. Отмеченные галочкой цели не считаются;
 * если отмечены все обязательные цели, квест остаётся только сдать — на картах его нет.
 */
export function questsOnMap(data: GameData, map: MapInfo, progress: Progress): Task[] {
  return data.tasks.filter((t) => {
    if (questState(t, progress) !== 'active') return false
    const required = t.objectives.filter((o) => !o.optional)
    if (required.length && required.every((o) => progress.objectives[o.id])) return false
    return t.objectives.some((o) => !progress.objectives[o.id] && objectiveHere(o, t, map.normalizedName))
  })
}

/** Маркеры для карты: точки квестов (кроме убийств и выполненных целей) и выходы. */
export function buildMarkers(data: GameData, map: MapInfo, progress: Progress, opts: MarkerOptions): MapMarker[] {
  const out: MapMarker[] = []
  if (opts.quests) {
    for (const task of questsOnMap(data, map, progress)) {
      if (opts.hiddenTasks?.has(task.id)) continue
      const selected = task.id === opts.selectedTask
      for (const obj of task.objectives) {
        if (isKill(obj) || progress.objectives[obj.id]) continue
        obj.points.forEach((p, i) => {
          if (p.map !== map.normalizedName) return
          out.push({
            id: `${obj.id}-${i}`,
            point: p,
            outline: p.outline,
            label: task.name,
            detail: obj.description,
            kind: selected ? 'quest-selected' : 'quest',
            taskId: task.id
          })
        })
      }
    }
  }
  if (opts.extracts) {
    map.extracts.forEach((e, i) => {
      if (!e.position) return
      if (e.faction !== 'shared' && e.faction !== 'transit' && e.faction !== opts.faction) return
      out.push({
        id: `ex-${i}`,
        point: e.position,
        label: e.name,
        detail: e.note,
        kind: e.faction === 'transit' ? 'transit' : e.faction === 'shared' ? 'extract-shared' : 'extract'
      })
    })
  }
  return out
}
