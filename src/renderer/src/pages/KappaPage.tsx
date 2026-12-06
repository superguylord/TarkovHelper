import { useState } from 'react'
import type { AppState } from '../useAppState'
import { PROFILE_LABEL } from '@shared/types'

type Filter = 'left' | 'found' | 'all'
const FILTERS: [Filter, string][] = [
  ['left', 'Не найдены'],
  ['found', 'Найдены'],
  ['all', 'Все']
]

const marksWord = (n: number) =>
  n % 10 === 1 && n % 100 !== 11 ? 'отметку' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'отметки' : 'отметок'

const rubShort = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace('.0', '')} млн ₽` : n >= 1000 ? `${Math.round(n / 1000)} тыс ₽` : `${Math.round(n)} ₽`

/** Предметы для «Коллекционера» (Каппа): отмечайте найденные в рейде — у каждого персонажа свои отметки. */
export function KappaPage({ s }: { s: AppState }) {
  const { data, progress, live } = s
  const [filter, setFilter] = useState<Filter>('left')
  const [query, setQuery] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)
  const profile = live?.profile ?? 'pvp'

  if (!data) return <div className="empty">Данные ещё загружаются…</div>
  if (!data.collector?.items.length) return <div className="empty">Список предметов «Коллекционера» загружается с tarkov.dev…</div>

  const items = new Map(data.items.map((i) => [i.id, i]))
  const found = new Set(progress.kappaFound ?? [])
  const questDone = progress.tasks[data.collector.taskId] === 'completed'
  const isFound = (id: string) => questDone || found.has(id)
  const toggle = (id: string) => {
    if (!questDone) window.api.setKappaFound(id, !found.has(id))
  }
  const all = data.collector.items.map((k) => ({ ...k, item: items.get(k.id) }))
  const left = all.filter((k) => !isFound(k.id))
  const price = (id: string) => items.get(id)?.avg24hPrice || items.get(id)?.lastLowPrice || 0
  const q = query.trim().toLowerCase()
  const shown = all.filter(
    (k) =>
      (filter === 'all' || (filter === 'found') === isFound(k.id)) &&
      (!q || `${k.item?.name ?? ''} ${k.item?.shortName ?? ''}`.toLowerCase().includes(q))
  )

  return (
    <div className="page kappa">
      <div className="kappa-head">
        <div>
          <div className="eyebrow">Коллекционер · {PROFILE_LABEL[profile]}</div>
          <div className="kappa-count">
            {all.length - left.length} <span className="muted">/ {all.length}</span>
          </div>
          <div className="muted small">
            {questDone
              ? 'Квест «Коллекционер» выполнен — всё собрано.'
              : `Осталось найти ${left.length} — на барахолке это ~${rubShort(left.reduce((n, k) => n + price(k.id), 0))}. Нужны найденные в рейде.`}
          </div>
        </div>
        <div className="kappa-progress">
          <div style={{ width: `${((all.length - left.length) / Math.max(1, all.length)) * 100}%` }} />
        </div>
      </div>
      <div className="toolbar">
        <div className="seg">
          {FILTERS.map(([f, label]) => (
            <button key={f} className={filter === f ? 'active' : ''} onClick={() => setFilter(f)}>
              {label}
            </button>
          ))}
        </div>
        <input className="search" placeholder="Поиск предмета" value={query} onChange={(e) => setQuery(e.target.value)} />
        {!questDone && found.size > 0 && (
          <div className="kappa-clear">
            {confirmClear ? (
              <>
                <span className="small">
                  Снять {found.size} {marksWord(found.size)} у персонажа «{PROFILE_LABEL[profile]}»?
                </span>
                <button
                  className="btn btn-danger"
                  onClick={() => {
                    window.api.clearKappaFound()
                    setConfirmClear(false)
                  }}
                >
                  Снять
                </button>
                <button className="btn" onClick={() => setConfirmClear(false)}>
                  Отмена
                </button>
              </>
            ) : (
              <button className="btn" onClick={() => setConfirmClear(true)} title="Снять отметки «найден» со всех предметов">
                Снять все отметки
              </button>
            )}
          </div>
        )}
      </div>
      <div className="kappa-grid">
        {shown.map((k) => (
          <button
            key={k.id}
            className={`kappa-item${isFound(k.id) ? ' found' : ''}`}
            onClick={() => toggle(k.id)}
            title={`${k.item?.name ?? k.id}${price(k.id) ? ` — ~${rubShort(price(k.id))}` : ''}\n${isFound(k.id) ? 'Найден — нажмите, чтобы снять отметку' : 'Нажмите, когда найдёте в рейде'}`}
          >
            <span className="kappa-icon">{k.item?.iconLink ? <img src={k.item.iconLink} alt="" loading="lazy" /> : null}</span>
            <span className="kappa-name">{k.item?.shortName ?? k.id}</span>
            {isFound(k.id) && <span className="kappa-check">✓</span>}
          </button>
        ))}
        {shown.length === 0 && <div className="empty">{filter === 'left' ? 'Всё найдено!' : 'Ничего не найдено.'}</div>}
      </div>
    </div>
  )
}
