import type { Item, Progress, Task } from '@shared/types'

export type QuestState = 'active' | 'available' | 'locked' | 'completed' | 'failed'

export const QUEST_STATE_LABEL: Record<QuestState, string> = {
  active: 'Активен',
  available: 'Доступен',
  locked: 'Закрыт',
  completed: 'Выполнен',
  failed: 'Провален'
}

export function questState(task: Task, progress: Progress): QuestState {
  const own = progress.tasks[task.id]
  if (own) return own
  if (task.minPlayerLevel > progress.playerLevel) return 'locked'
  // нужная лояльность торговцев (если не указана вручную или по квестам — считаем первой)
  if ((task.traderLevels ?? []).some((r) => (progress.traders?.[r.trader] ?? 1) < r.level)) return 'locked'
  const ok = task.requires.every((r) => {
    const st = progress.tasks[r.taskId]
    // status — список допустимых состояний предыдущего квеста (complete / active / failed)
    return r.status.some(
      (need) =>
        (need === 'complete' && st === 'completed') ||
        (need === 'active' && (st === 'active' || st === 'completed')) ||
        (need === 'failed' && st === 'failed')
    )
  })
  return ok ? 'available' : 'locked'
}

export const rub = (n: number | null | undefined) =>
  n == null ? '—' : `${Math.round(n).toLocaleString('ru-RU')} ₽`

/** Цена на барахолке сейчас: самое дешёвое предложение при последней проверке, иначе средняя за сутки. */
export const fleaPrice = (i: Item | undefined): number | null => i?.lastLowPrice ?? i?.avg24hPrice ?? null

/** «5 мин назад» — когда tarkov.dev последний раз проверял цену. */
export function priceAge(iso: string | undefined): string | null {
  if (!iso) return null
  const min = Math.round((Date.now() - Date.parse(iso)) / 60000)
  if (!Number.isFinite(min)) return null
  if (min < 1) return 'только что'
  if (min < 60) return `${min} мин назад`
  const h = Math.round(min / 60)
  return h < 24 ? `${h} ч назад` : `${Math.round(h / 24)} дн назад`
}
