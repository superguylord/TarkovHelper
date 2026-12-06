import { useEffect, useRef, useState } from 'react'
import type { WikiPhoto } from '@shared/types'

/**
 * Лента фото с EFT Wiki: миниатюры с подписями, по клику — крупно (стрелки листают, Esc закрывает).
 * Картинки грузятся из вики без Referer: с чужим Referer вики отдаёт заглушку вместо фото.
 */

/**
 * Картинка с вики. Сервер вики иногда отказывает тегу img, хотя тот же файл
 * без проблем отдаётся обычным запросом, поэтому при ошибке пробуем ещё раз через fetch.
 * Если не вышло и так, вызываем onFail.
 */
function WikiImg({ src, alt, lazy, onFail }: { src: string; alt: string; lazy?: boolean; onFail?: () => void }) {
  const [url, setUrl] = useState(src)
  const tried = useRef(false)
  const alive = useRef(true)
  useEffect(() => () => void (alive.current = false), [])
  useEffect(() => () => void (url.startsWith('blob:') && URL.revokeObjectURL(url)), [url])
  const onError = async (): Promise<void> => {
    if (tried.current) return onFail?.()
    tried.current = true
    try {
      const r = await fetch(src, { referrerPolicy: 'no-referrer', cache: 'reload' })
      const b = await r.blob()
      if (!r.ok || !b.type.startsWith('image/')) throw new Error(String(r.status))
      if (alive.current) setUrl(URL.createObjectURL(b))
    } catch {
      if (alive.current) onFail?.()
    }
  }
  return <img src={url} alt={alt} loading={lazy ? 'lazy' : undefined} referrerPolicy="no-referrer" onError={onError} />
}

export function PhotoStrip({ photos, large, className }: { photos: WikiPhoto[]; large?: boolean; className?: string }) {
  const [i, setI] = useState<number | null>(null)
  const [bad, setBad] = useState<Set<number>>(() => new Set())
  const n = photos.length
  useEffect(() => {
    if (i === null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setI(null)
      else if (e.key === 'ArrowRight') setI((v) => (v === null ? v : (v + 1) % n))
      else if (e.key === 'ArrowLeft') setI((v) => (v === null ? v : (v - 1 + n) % n))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [i, n])
  if (!n) return null
  const cur = i === null ? null : photos[i]

  return (
    <>
      <div className={`photo-strip${large ? ' photo-strip-large' : ''}${className ? ` ${className}` : ''}`}>
        {photos.map((ph, j) =>
          bad.has(j) ? null : (
            <figure key={j} onClick={() => setI(j)} title={ph.caption || 'Открыть фото'}>
              <WikiImg src={ph.thumb} alt={ph.caption} lazy onFail={() => setBad((b) => new Set(b).add(j))} />
              {ph.caption && <figcaption>{ph.caption}</figcaption>}
            </figure>
          )
        )}
      </div>
      {cur && (
        <div className="photo-view" onClick={() => setI(null)}>
          <WikiImg key={cur.full} src={cur.full} alt={cur.caption} />
          <div className="photo-view-bar" onClick={(e) => e.stopPropagation()}>
            {n > 1 && <button onClick={() => setI(((i ?? 0) - 1 + n) % n)}>←</button>}
            <span>
              {cur.caption} <span className="muted">· {(i ?? 0) + 1} из {n}</span>
            </span>
            {n > 1 && <button onClick={() => setI(((i ?? 0) + 1) % n)}>→</button>}
            <a href={cur.page} target="_blank" rel="noreferrer">
              EFT Wiki ↗
            </a>
            <button onClick={() => setI(null)}>✕</button>
          </div>
        </div>
      )}
    </>
  )
}
