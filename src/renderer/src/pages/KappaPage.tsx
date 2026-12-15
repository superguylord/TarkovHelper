import { useEffect, useState, type CSSProperties } from 'react'
import type { AppState } from '../useAppState'
import { PROFILE_LABEL, type GameData, type KappaSpawns } from '@shared/types'
import { fleaPrice } from '../questLogic'
import { loadKappaSpawns, pct, spawnSummary } from '../kappaSpawns'

const marksWord = (n: number) =>
  n % 10 === 1 && n % 100 !== 11 ? 'отметку' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'отметки' : 'отметок'

const rubShort = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace('.0', '')} млн ₽` : n >= 1000 ? `${Math.round(n / 1000)} тыс ₽` : `${Math.round(n)} ₽`

const spotsWord = (n: number) =>
  n % 10 === 1 && n % 100 !== 11 ? 'точка' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'точки' : 'точек'
const MONTHS = ['янв.', 'февр.', 'марта', 'апр.', 'мая', 'июня', 'июля', 'авг.', 'сент.', 'окт.', 'нояб.', 'дек.']
const monthYear = (iso: string) => (iso ? `${MONTHS[Number(iso.slice(5, 7)) - 1] ?? ''} ${iso.slice(0, 4)}` : '')

const TIP_W = 330

/** Подсказка у плитки: цена и три места, где предмет чаще всего спавнится (и есть ли 100%). */
function KappaTip(p: { id: string; rect: DOMRect; name: string; price: number; found: boolean; sp: KappaSpawns | null; data: GameData }) {
  const sum = p.sp ? spawnSummary(p.id, p.sp, p.data) : null
  const below = p.rect.bottom + 250 < window.innerHeight
  const style: CSSProperties = {
    left: Math.max(8, Math.min(p.rect.left, window.innerWidth - TIP_W - 8)),
    ...(below ? { top: p.rect.bottom + 6 } : { bottom: window.innerHeight - p.rect.top + 6 })
  }
  const sure = [...new Set((sum?.sure ?? []).map((x) => `${x.map}${x.place ? ` · ${x.place}` : ''}`))]
  return (
    <div className="kappa-tip" style={style}>
      <div className="kappa-tip-name">{p.name}</div>
      {p.price > 0 && <div className="muted small">На барахолке ~{rubShort(p.price)}</div>}
      {!sum ? (
        <p className="muted small">Загружаю места спавна…</p>
      ) : sum.kind === 'none' ? (
        <p className="muted small">Данных о спавне нет: предмет новее данных о шансах, а точек спавна на картах для него не найдено.</p>
      ) : (
        <>
          <div className="kappa-tip-title">{sum.kind === 'chance' ? 'Где чаще всего · шанс за рейд' : 'Где встречается · точек спавна'}</div>
          <ol className="kappa-tip-list">
            {sum.top.map((x, i) => (
              <li key={i}>
                <span>
                  {x.place ? `${x.map} · ${x.place}` : x.map}
                  {x.source && <small>{x.source}</small>}
                </span>
                <b>{x.chance != null ? pct(x.chance) : `${x.spots} ${spotsWord(x.spots)}`}</b>
              </li>
            ))}
          </ol>
          {sum.kind === 'chance' && (
            <div className={sure.length ? 'kappa-tip-sure' : 'muted small'}>
              {sure.length ? `100%: ${sure.join('; ')}` : 'Гарантированного спавна (100%) нет'}
            </div>
          )}
          <div className="kappa-tip-src">
            {sum.kind === 'chance'
              ? `Шансы — по дампам лута SPT (${monthYear(p.sp!.dataDate)}), Ледокола и Терминала в них нет`
              : 'Предмет новее данных о шансах — места по точкам спавна tarkov.dev'}
          </div>
        </>
      )}
      <div className="kappa-tip-src">{p.found ? 'Найден — нажмите, чтобы снять отметку' : 'Нажмите, когда найдёте в рейде'}</div>
    </div>
  )
}

/** Предметы для «Коллекционера» (Каппа): отмечайте найденные в рейде — у каждого персонажа свои отметки. */
export function KappaPage({ s }: { s: AppState }) {
  const { data, progress, live } = s
  const [confirmClear, setConfirmClear] = useState(false)
  const [spawns, setSpawns] = useState<KappaSpawns | null>(null)
  const [hover, setHover] = useState<{ id: string; rect: DOMRect } | null>(null)
  const profile = live?.profile ?? 'pvp'
  useEffect(() => {
    loadKappaSpawns().then(setSpawns)
  }, [])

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
  const price = (id: string) => fleaPrice(items.get(id)) ?? 0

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
      {!questDone && (
        <div className="toolbar">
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
              <button className="btn" disabled={found.size === 0} onClick={() => setConfirmClear(true)} title="Снять отметки «найден» со всех предметов">
                Снять все отметки
              </button>
            )}
          </div>
        </div>
      )}
      <div className="kappa-grid" onWheel={() => setHover(null)}>
        {all.map((k) => (
          <button
            key={k.id}
            className={`kappa-item${isFound(k.id) ? ' found' : ''}`}
            onClick={() => toggle(k.id)}
            onMouseEnter={(e) => setHover({ id: k.id, rect: e.currentTarget.getBoundingClientRect() })}
            onMouseLeave={() => setHover(null)}
          >
            <span className="kappa-icon">{k.item?.iconLink ? <img src={k.item.iconLink} alt="" loading="lazy" /> : null}</span>
            <span className="kappa-name">{k.item?.shortName ?? k.id}</span>
            {isFound(k.id) && <span className="kappa-check">✓</span>}
          </button>
        ))}
      </div>
      {hover && (
        <KappaTip
          id={hover.id}
          rect={hover.rect}
          name={items.get(hover.id)?.name ?? hover.id}
          price={price(hover.id)}
          found={isFound(hover.id)}
          sp={spawns}
          data={data}
        />
      )}
    </div>
  )
}
