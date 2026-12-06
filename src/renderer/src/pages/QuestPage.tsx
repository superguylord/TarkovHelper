import { useEffect, useMemo, useRef, useState } from 'react'
import type { GameData, MapStyle, Progress, Task } from '@shared/types'
import { QuestDetails } from '../components/QuestDetails'
import { MapView, type MapMarker } from '../components/MapView'
import { PhotoStrip } from '../components/PhotoStrip'
import { floorName, questGuide } from '../questGuide'

interface Props {
  task: Task
  progress: Progress
  data: GameData
  style: MapStyle
  map?: string
  onBack: () => void
  onShowOnMap?: () => void
}

/** Отдельная страница квеста: цели с галочками слева, свой гайд с мини-картой и заметками справа. */
export function QuestPage({ task, progress, data, style, map, onBack, onShowOnMap }: Props) {
  const guide = useMemo(() => questGuide(task, data), [task, data])
  // открытая на мини-карте локация: та, с которой пришли (если на ней есть цели), иначе первая с целями
  const [mapName, setMapName] = useState(() => (map && guide.maps.includes(map) ? map : guide.maps[0]) ?? null)
  const [step, setStep] = useState<number | null>(null)
  const mapInfo = data.maps.find((m) => m.normalizedName === mapName) ?? null

  const selected = step != null ? guide.steps[step - 1] : null
  const markers = useMemo((): MapMarker[] => {
    if (!mapInfo) return []
    return guide.steps.flatMap((s) =>
      s.spots
        .filter((sp) => sp.map === mapInfo.normalizedName)
        .flatMap((sp) =>
          sp.points.map((p, i) => ({
            id: `${s.obj.id}-${i}-${p.x}`,
            point: p,
            outline: p.outline,
            label: `${s.n}. ${s.obj.description}`,
            detail: sp.text,
            kind: s.n === step ? ('quest-selected' as const) : ('quest' as const),
            taskId: task.id
          }))
        )
    )
  }, [guide, mapInfo, step, task.id])
  // показываем выбранную цель (или все точки квеста на этой карте) и её этаж
  const focusPoints = useMemo(() => {
    if (!mapInfo) return null
    const own = (s: (typeof guide.steps)[number]) => s.spots.filter((sp) => sp.map === mapInfo.normalizedName).flatMap((sp) => sp.points)
    const pts = selected ? own(selected) : guide.steps.flatMap(own)
    return pts.length ? pts : null
  }, [guide, mapInfo, selected])
  const floor = mapInfo && selected && focusPoints?.length ? floorName(mapInfo, focusPoints[0]) : null

  const pick = (n: number) => {
    const s = guide.steps[n - 1]
    const own = s.spots.find((sp) => sp.map === mapName) ?? s.spots[0]
    if (own && own.map !== mapName) setMapName(own.map)
    setStep(step === n ? null : n)
  }

  return (
    <div className="quest-page">
      <div className="quest-page-bar">
        <button className="btn" onClick={onBack}>
          ← Назад
        </button>
        {onShowOnMap && (
          <button className="btn btn-brass" onClick={onShowOnMap}>
            Показать на карте
          </button>
        )}
        <span className="qg-links">
          <a href={task.wikiLink || `https://escapefromtarkov.fandom.com/ru/wiki/Special:Search?query=${encodeURIComponent(task.name)}`} target="_blank" rel="noreferrer">
            Открыть в вики ↗
          </a>
        </span>
      </div>
      <div className="quest-page-body">
        <section className="quest-page-side">
          <QuestDetails task={task} progress={progress} map={map} />
        </section>
        <section className="quest-page-guide">
          <div className="eyebrow">Как выполнить</div>
          {(guide.requires.length > 0 || guide.keys.length > 0) && (
            <div className="qg-head small">
              {guide.requires.length > 0 && <div>Открывается: {guide.requires.join(', ')}.</div>}
              {guide.keys.length > 0 && <div>Ключи: {guide.keys.join(', ')}.</div>}
            </div>
          )}

          {task.tips && task.tips.length > 0 && (
            <div className="qg-tipsbox">
              <div className="qg-tipsbox-title">Подсказки</div>
              <ul>
                {task.tips.map((t, i) => (
                  <li key={i}>{t}</li>
                ))}
              </ul>
              <div className="muted small">Факты EFT Wiki (CC BY-NC-SA), пересказ своими словами.</div>
            </div>
          )}

          {task.photos && task.photos.length > 0 && (
            <div className="qg-photos">
              <div className="qg-tipsbox-title">Пример готовой сборки</div>
              <PhotoStrip photos={task.photos} large />
              <div className="muted small">Один из подходящих вариантов · фото с EFT Wiki, нажмите, чтобы открыть крупно.</div>
            </div>
          )}

          {mapInfo && (
            <div className="qg-map">
              {guide.maps.length > 1 && (
                <div className="seg seg-small qg-map-tabs">
                  {guide.maps.map((n) => (
                    <button key={n} className={n === mapName ? 'active' : ''} onClick={() => setMapName(n)}>
                      {data.maps.find((m) => m.normalizedName === n)?.name ?? n}
                    </button>
                  ))}
                </div>
              )}
              <div className="qg-map-view">
                <MapView map={mapInfo} markers={markers} position={null} focus={focusPoints} focusZoom={2.5} style={style} layer={floor} />
              </div>
            </div>
          )}

          <ol className="qg-steps">
            {guide.steps.map((s) => {
              const done = !!progress.objectives[s.obj.id]
              const onMap = s.spots.length > 0
              return (
                <li
                  key={s.obj.id}
                  className={`qg-step${s.n === step ? ' active' : ''}${done ? ' done' : ''}${onMap ? ' clickable' : ''}`}
                  onClick={() => onMap && pick(s.n)}
                  title={onMap ? 'Показать на карте выше' : undefined}
                >
                  <div className="qg-step-title">
                    <span className="qg-n">{s.n}</span>
                    <span>
                      {s.obj.description}
                      {s.obj.optional && <span className="muted"> (необязательно)</span>}
                    </span>
                  </div>
                  <div className="qg-where small">
                    <b>Где:</b>{' '}
                    {s.spots.length
                      ? s.spots.length > 1
                        ? `одно из мест — ${s.spots.map((sp) => `${data.maps.find((m) => m.normalizedName === sp.map)?.name}: ${sp.text}`).join('; ')}`
                        : `${data.maps.find((m) => m.normalizedName === s.spots[0].map)?.name}: ${s.spots[0].text}`
                      : s.where}
                  </div>
                  {s.tips.length > 0 && (
                    <ul className="qg-tips small">
                      {s.tips.map((t, i) => (
                        <li key={i}>{t}</li>
                      ))}
                    </ul>
                  )}
                </li>
              )
            })}
          </ol>

          <Notes taskId={task.id} text={progress.questNotes?.[task.id] ?? ''} />
          {task.source === 'wiki' && (
            <p className="muted small qg-source">
              Квеста ещё нет в данных tarkov.dev — цели и связи по фактам{' '}
              <a href={task.wikiLink} target="_blank" rel="noreferrer">
                EFT Wiki
              </a>{' '}
              (CC BY-NC-SA).
            </p>
          )}
        </section>
      </div>
    </div>
  )
}

/** Свои заметки к квесту: хранятся в прогрессе персонажа, сохраняются сами. */
function Notes({ taskId, text }: { taskId: string; text: string }) {
  const [value, setValue] = useState(text)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => setValue(text), [taskId]) // eslint-disable-line react-hooks/exhaustive-deps
  const save = (v: string) => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => window.api.setQuestNote(taskId, v), 600)
  }
  return (
    <div className="qg-notes">
      <div className="eyebrow">Мои заметки</div>
      <textarea
        value={value}
        placeholder="Где лежит предмет, откуда удобнее заходить, что взять с собой…"
        onChange={(e) => {
          setValue(e.target.value)
          save(e.target.value)
        }}
        onBlur={() => {
          if (timer.current) clearTimeout(timer.current)
          if (value !== text) window.api.setQuestNote(taskId, value)
        }}
      />
    </div>
  )
}
