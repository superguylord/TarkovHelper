import type { GoonReport, GoonsState } from '@shared/types'
import { httpFetch } from './http'

// Где сейчас Кочевники (Отступники): доклады игроков из публичного API tarkov.dev (те же доклады, что
// на сайте tarkov.dev). Запрос маленький — его можно делать часто; если API недоступен, приложение
// показывает последний доклад из обычного обновления данных карт.
const API = 'https://api.tarkov.dev/graphql'

export async function fetchGoons(
  mode: 'regular' | 'pve',
  resolveMap: (key: string, name: string) => string | null
): Promise<GoonsState> {
  const query = `{ goonReports(lang: ru, gameMode: ${mode}, limit: 20) { map { normalizedName name } timestamp } }`
  const res = await httpFetch(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'TarkovHelper' },
    body: JSON.stringify({ query })
  })
  // 422/5xx — сбой на стороне tarkov.dev («GraphQL server unavailable»), а не ошибка запроса
  if (!res.ok) throw new Error(res.status === 422 || res.status >= 500 ? `tarkov.dev временно недоступен (HTTP ${res.status})` : `tarkov.dev: HTTP ${res.status}`)
  const body = await res.json()
  const list: any[] = body?.data?.goonReports ?? []
  if (!Array.isArray(list) || !list.length) throw new Error(body?.errors?.[0]?.message ?? body?.errors?.[0] ?? 'tarkov.dev: докладов о Кочевниках нет')
  return toState(
    list
      .filter((r) => r?.map && r.timestamp)
      .map((r) => ({ map: resolveMap(String(r.map.normalizedName ?? ''), String(r.map.name ?? '')), mapName: String(r.map.name ?? ''), reporter: '', at: Number(r.timestamp) }))
  )
}

/** Состояние по готовому списку докладов (например, из данных карт). */
export function toState(reports: GoonReport[]): GoonsState {
  const history = [...reports].filter((r) => Number.isFinite(r.at)).sort((a, b) => b.at - a.at)
  return { last: history[0] ?? null, history, fetchedAt: Date.now(), error: null }
}
