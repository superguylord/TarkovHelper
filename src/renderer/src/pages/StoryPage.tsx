import { useEffect, useMemo, useState } from 'react'
import type { StoryNode, StoryPhoto } from '@shared/types'
import type { AppState } from '../useAppState'
import { DECISIONS, ENDINGS, endingStatus, type EndingStatus } from '../storyEndings'

const doneKey = (slug: string) => `story:${slug}`
const prepKey = (ending: string, i: number) => `story-prep:${ending}:${i}`
const stepKey = (slug: string, i: number) => `story-step:${slug}:${i}`

function loadEnding(profile: string): string | null {
  try {
    return localStorage.getItem(`storyEnding:${profile}`)
  } catch {
    return null
  }
}

/** Все главы, от которых зависит глава slug (она сама и её предки). */
function pathTo(slug: string | null, byslug: Map<string, StoryNode>): Set<string> {
  const path = new Set<string>()
  const walk = (s: string) => {
    if (path.has(s)) return
    path.add(s)
    for (const p of byslug.get(s)?.parents ?? []) walk(p)
  }
  if (slug) walk(slug)
  return path
}

const STATE_LABEL: Record<EndingStatus['state'], string> = { 'on-path': 'по пути', open: 'открыта', closed: 'закрыта' }

/**
 * Сюжет: главы и развилки (свои данные; цели глав — по фактам EFT Wiki). Два способа идти по сюжету:
 *  — выбрать концовку заранее: подсвечивается путь, видно, что выбрать на развилках и что подготовить;
 *  — решать по ходу: отмечаете решения, которые уже приняли в игре, и видно, какие концовки ещё открыты.
 * Клик по главе открывает прохождение (свой пересказ фактов вики), цели и ссылку на статью вики с фото мест.
 */
export function StoryPage({ s }: { s: AppState }) {
  const [nodes, setNodes] = useState<StoryNode[] | null>(null)
  const profile = s.live?.profile ?? 'pvp'
  const [ending, setEnding] = useState<string | null>(() => loadEnding(profile))
  useEffect(() => setEnding(loadEnding(profile)), [profile])
  const [selected, setSelected] = useState<string | null>(null) // открытая глава; null — маршрут
  const [view, setView] = useState<{ photos: StoryPhoto[]; i: number } | null>(null) // открытое фото
  useEffect(() => {
    if (!view) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setView(null)
      else if (e.key === 'ArrowRight') setView((v) => v && { ...v, i: (v.i + 1) % v.photos.length })
      else if (e.key === 'ArrowLeft') setView((v) => v && { ...v, i: (v.i - 1 + v.photos.length) % v.photos.length })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [view])

  useEffect(() => {
    let alive = true
    window.api.getStory().then((n) => alive && setNodes(n))
    return () => {
      alive = false
    }
  }, [])

  const byslug = useMemo(() => new Map((nodes ?? []).map((n) => [n.slug, n])), [nodes])
  // развилка — глава (не корень), после которой несколько продолжений: это выбор концовки
  const branch = useMemo(
    () => [...(nodes ?? [])].filter((n) => n.parents.length && n.next.length >= 2).sort((a, b) => b.next.length - a.next.length)[0] ?? null,
    [nodes]
  )
  const endings = (branch?.next ?? []).map((sl) => byslug.get(sl)).filter((n): n is StoryNode => !!n)
  const chosen = endings.find((e) => e.slug === ending) ?? null
  const path = useMemo(() => pathTo(chosen?.slug ?? null, byslug), [chosen, byslug])

  if (!nodes) return <div className="empty">Загружаю сюжет…</div>
  if (!nodes.length) return <div className="empty">Данных о сюжете нет.</div>

  const choices = s.progress.storyChoices ?? {}
  const status = (slug: string) => endingStatus(slug, choices)
  const roots = nodes.filter((n) => !n.parents.length)
  const current = selected ? byslug.get(selected) : null
  // у концовки своего прохождения нет: финальный рейд на Терминал у всех концовок общий — показываем его
  const guideOf = current && (current.guide ? current : endings.includes(current) ? branch : null)
  const guide = guideOf?.guide ?? null
  const isDone = (key: string) => !!s.progress.objectives[key]
  const pickEnding = (slug: string | null) => {
    setEnding(slug)
    setSelected(null)
    try {
      if (slug) localStorage.setItem(`storyEnding:${profile}`, slug)
      else localStorage.removeItem(`storyEnding:${profile}`)
    } catch {
      // выбор проживёт до закрытия окна
    }
  }
  // короткое имя концовки: «Билет. Керман. "Спаситель"» -> «Керман. "Спаситель"»
  const short = (n: StoryNode) => (branch && n.name.startsWith(branch.name + '.') ? n.name.slice(branch.name.length + 1).trim() : n.name)
  const chapterName = (slug: string) => byslug.get(slug)?.name ?? slug
  // куда ведут решения: сначала концовки «по пути», потом те, что ещё возможны (с оговорками)
  const reachable = endings.filter((e) => status(e.slug).state !== 'closed')
  const onPath = endings.filter((e) => status(e.slug).state === 'on-path')
  const stillOpen = reachable.filter((e) => !onPath.includes(e))
  const decidedCount = DECISIONS.filter((d) => choices[d.key]).length

  const seen = new Set<string>()
  const renderNode = (n: StoryNode, depth: number): React.ReactNode => {
    if (seen.has(n.slug)) return null
    seen.add(n.slug)
    const isEnding = endings.includes(n)
    // чужая концовка или закрытая решениями — не наш путь
    const offPath = isEnding && ((!!chosen && n !== chosen) || status(n.slug).state === 'closed')
    const cls = [
      'story-node',
      n.slug === selected ? 'active' : '',
      path.has(n.slug) ? 'on-path' : '',
      offPath ? 'dim' : '',
      isDone(doneKey(n.slug)) ? 'done' : ''
    ].join(' ')
    return (
      <div key={n.slug}>
        <div className={cls} style={{ marginLeft: depth * 16 }}>
          <input
            type="checkbox"
            checked={isDone(doneKey(n.slug))}
            onChange={(e) => window.api.setObjectiveDone(doneKey(n.slug), e.target.checked)}
            title="Глава пройдена"
          />
          <button onClick={() => setSelected(n.slug)}>{isEnding ? short(n) : n.name}</button>
        </div>
        {!offPath && n.next.map((sl) => byslug.get(sl)).map((c) => c && renderNode(c, depth + 1))}
      </div>
    )
  }

  const total = chosen ? path.size : 0
  const passed = chosen ? [...path].filter((sl) => isDone(doneKey(sl))).length : 0

  return (
    <div className="story">
      {view && (
        <div className="photo-view" onClick={() => setView(null)}>
          <img src={view.photos[view.i].full} alt={view.photos[view.i].caption} referrerPolicy="no-referrer" />
          <div className="photo-view-bar" onClick={(e) => e.stopPropagation()}>
            {view.photos.length > 1 && (
              <button onClick={() => setView({ ...view, i: (view.i - 1 + view.photos.length) % view.photos.length })}>←</button>
            )}
            <span>
              {view.photos[view.i].caption} <span className="muted">· {view.i + 1} из {view.photos.length}</span>
            </span>
            {view.photos.length > 1 && <button onClick={() => setView({ ...view, i: (view.i + 1) % view.photos.length })}>→</button>}
            <a href={view.photos[view.i].page} target="_blank" rel="noreferrer">
              EFT Wiki ↗
            </a>
            <button onClick={() => setView(null)}>✕</button>
          </div>
        </div>
      )}
      <aside className="story-side">
        <button className={selected ? 'story-route-link' : 'story-route-link active'} onClick={() => setSelected(null)}>
          Маршрут к концовке
        </button>
        <div className="eyebrow">Главы</div>
        {roots.map((r) => renderNode(r, 0))}
        {/* главы без связей с остальными */}
        {nodes.filter((n) => !seen.has(n.slug)).map((n) => renderNode(n, 0))}
      </aside>

      <section className="story-guide">
        {current ? (
          <>
            <h2>{current.name}</h2>
            {ENDINGS[current.slug] && (
              <>
                <div className="eyebrow">Что нужно для концовки</div>
                <ul className="story-goals">
                  {ENDINGS[current.slug].needs.map((n) => (
                    <li key={n.key}>{n.text}</li>
                  ))}
                  {ENDINGS[current.slug].prep.map((p, i) => (
                    <li key={i}>{p}</li>
                  ))}
                </ul>
              </>
            )}
            {guide && guideOf && (
              <>
                <div className="eyebrow">
                  {guideOf === current ? 'Как пройти' : `Финальный рейд — «${guideOf.name}», общий для всех концовок`}
                </div>
                <ol className="qg-steps story-steps">
                  {guide.map((st, i) => {
                    const key = stepKey(guideOf.slug, i)
                    const done = isDone(key)
                    return (
                      <li key={i} className={`qg-step${done ? ' done' : ''}`}>
                        <label className="qg-step-title">
                          <input type="checkbox" checked={done} onChange={(e) => window.api.setObjectiveDone(key, e.target.checked)} />
                          <span>
                            {i + 1}. {st.title}
                          </span>
                        </label>
                        {st.text.map((t, j) => (
                          <p key={j}>{t}</p>
                        ))}
                        {st.photos && (
                          <div className="story-photos">
                            {st.photos.map((ph, j) => (
                              <figure key={j} onClick={() => setView({ photos: st.photos!, i: j })} title={ph.caption || 'Открыть фото'}>
                                <img
                                  src={ph.thumb}
                                  alt={ph.caption}
                                  loading="lazy"
                                  referrerPolicy="no-referrer" // с чужим Referer вики отдаёт заглушку вместо фото
                                  onError={(e) => ((e.currentTarget.parentElement as HTMLElement).style.display = 'none')}
                                />
                                {ph.caption && <figcaption>{ph.caption}</figcaption>}
                              </figure>
                            ))}
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ol>
              </>
            )}
            {current.goals.length > 0 &&
              (guide ? (
                <details className="story-goals-all">
                  <summary>Все цели главы ({current.goals.length})</summary>
                  <ul className="story-goals">
                    {current.goals.map((g, i) => (
                      <li key={i}>{g}</li>
                    ))}
                  </ul>
                </details>
              ) : (
                <ul className="story-goals">
                  {current.goals.map((g, i) => (
                    <li key={i}>{g}</li>
                  ))}
                </ul>
              ))}
            {!guide && !current.goals.length && !ENDINGS[current.slug] && (
              <p className="muted">Прохождения главы в данных нет — подробности в статье вики.</p>
            )}
            <p className="small">
              <a href={(guideOf ?? current).url} target="_blank" rel="noreferrer">
                {guide ? 'Фото мест и подробности — в статье вики ↗' : 'Открыть главу в вики ↗'}
              </a>
            </p>
            <p className="muted small">
              Прохождение и цели глав — факты EFT Wiki (CC BY-NC-SA), пересказ своими словами. Фото — со страниц EFT Wiki,
              загружаются из вики.
            </p>
          </>
        ) : (
          <div className="route">
            <h2>Маршрут к концовке</h2>
            <p className="muted">
              Можно выбрать концовку заранее — подсветится путь и будет видно, что выбрать на развилках и что подготовить.
              А можно решать по ходу: отмечайте решения, которые уже приняли в игре, и здесь будет видно, какие концовки
              ещё открыты.
            </p>

            <div className="eyebrow">Решения по ходу игры</div>
            <div className="decisions">
              {DECISIONS.map((d) => {
                const picked = d.options.find((o) => o.value === choices[d.key])
                return (
                  <div key={d.key} className="decision">
                    <div className="decision-head">
                      <b>{d.title}</b>
                      <button className="link-btn" onClick={() => setSelected(d.chapter)} title="Открыть главу">
                        {chapterName(d.chapter)} →
                      </button>
                    </div>
                    <div className="seg seg-small">
                      <button className={!picked ? 'active' : ''} onClick={() => window.api.setStoryChoice(d.key, null)}>
                        Ещё не решил
                      </button>
                      {d.options.map((o) => (
                        <button key={o.value} className={picked === o ? 'active' : ''} onClick={() => window.api.setStoryChoice(d.key, o.value)}>
                          {o.label}
                        </button>
                      ))}
                    </div>
                    <div className="muted small">{picked ? picked.note : d.options.map((o) => `${o.label}: ${o.note}`).join(' ')}</div>
                  </div>
                )
              })}
            </div>
            {decidedCount > 0 && (
              <p className="route-summary">
                {reachable.length === 0
                  ? 'С такими решениями не подходит ни одна концовка — проверьте отметки.'
                  : [
                      onPath.length ? `Ваши решения ведут к ${onPath.map((e) => `«${short(e)}»`).join(', ')}.` : '',
                      stillOpen.length
                        ? `${onPath.length ? 'Ещё возможны' : 'Открыты'}: ${stillOpen.map((e) => `«${short(e)}»`).join(', ')}${stillOpen.some((e) => status(e.slug).warnings.length) ? ' — с оговорками, см. карточки ниже' : ''}.`
                        : ''
                    ]
                      .filter(Boolean)
                      .join(' ')}
              </p>
            )}

            <div className="eyebrow">Концовки · нажмите, чтобы выбрать цель</div>
            <div className="ending-cards">
              {endings.map((e) => {
                const st = status(e.slug)
                const info = ENDINGS[e.slug]
                const target = e === chosen
                return (
                  <div
                    key={e.slug}
                    className={`ending-card st-${st.state}${target ? ' target' : ''}`}
                    onClick={() => pickEnding(target ? null : e.slug)}
                    title={target ? 'Снять цель' : 'Сделать целью'}
                  >
                    <div className="ending-card-head">
                      <b>{short(e)}</b>
                      <span className={`tag ending-state-${st.state}`}>{target ? 'цель' : STATE_LABEL[st.state]}</span>
                    </div>
                    {info && (
                      <ul className="ending-needs">
                        {info.needs.map((n) => {
                          const c = choices[n.key]
                          const mark = !c ? '•' : c === n.value ? '✓' : n.strict ? '✗' : '!'
                          return (
                            <li key={n.key} className={!c ? '' : c === n.value ? 'ok' : n.strict ? 'bad' : 'warn'}>
                              <span className="need-mark">{mark}</span> {n.text}
                              {!n.strict && <span className="muted"> (желательно)</span>}
                            </li>
                          )
                        })}
                      </ul>
                    )}
                    {st.reasons.length > 0 && <div className="small ending-closed">Закрыта: {st.reasons.join('; ')}</div>}
                  </div>
                )
              })}
            </div>

            {chosen && (
              <div className="ending-prep">
                <div className="eyebrow">Подготовка к концовке «{short(chosen)}»</div>
                {(ENDINGS[chosen.slug]?.prep ?? []).map((p, i) => (
                  <label key={i} className="check">
                    <input
                      type="checkbox"
                      checked={isDone(prepKey(chosen.slug, i))}
                      onChange={(e) => window.api.setObjectiveDone(prepKey(chosen.slug, i), e.target.checked)}
                    />{' '}
                    {p}
                  </label>
                ))}
                <p className="muted small">
                  Путь к концовке подсвечен слева: пройдено {passed} из {total} глав. Подробности — на странице концовки:{' '}
                  <button className="link-btn" onClick={() => setSelected(chosen.slug)}>
                    открыть
                  </button>
                </p>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  )
}
