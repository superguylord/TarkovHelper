import { useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import type { MapInfo, MapLabel, MapStyle, PlayerPosition, Point3 } from '@shared/types'
import { availableLayers, layerOfPoint, usesTiles } from '../mapLayers'
import { paletteFor } from '../mapPalette'

// Проекция карт как на tarkov.dev: игровые координаты (x, z) -> lat/lng с поворотом
// и линейным преобразованием из maps.json.

function applyRotation(latLng: L.LatLng, rotation: number): L.LatLng {
  if (!latLng.lng && !latLng.lat) return L.latLng(0, 0)
  if (!rotation) return latLng
  const a = (rotation * Math.PI) / 180
  const cos = Math.cos(a)
  const sin = Math.sin(a)
  const { lng: x, lat: y } = latLng
  return L.latLng(x * sin + y * cos, x * cos - y * sin)
}

export function makeCrs(map: MapInfo): L.CRS {
  const [scaleX, marginX, scaleY, marginY] = map.transform
  return L.extend({}, L.CRS.Simple, {
    transformation: new L.Transformation(scaleX, marginX, -scaleY, marginY),
    projection: L.extend({}, L.Projection.LonLat, {
      project: (ll: L.LatLng) => L.Projection.LonLat.project(applyRotation(ll, map.coordinateRotation)),
      unproject: (p: L.Point) => applyRotation(L.Projection.LonLat.unproject(p), -map.coordinateRotation)
    })
  }) as L.CRS
}

const toLatLng =(p: Point3) => L.latLng(p.z, p.x)

const toBounds = (b: number[][] | undefined) =>
  b && b.length >= 2 ? L.latLngBounds([b[0][1], b[0][0]], [b[1][1], b[1][0]]) : undefined

export function mapBounds(map: MapInfo): L.LatLngBounds | undefined {
  return toBounds(map.bounds)
}

/** Прямоугольник, на который растянута векторная подложка. */
export function svgBoundsOf(map: MapInfo): L.LatLngBounds | undefined {
  return toBounds(map.svgBounds) ?? mapBounds(map)
}

export interface MapMarker {
  id: string
  point: Point3
  outline?: { x: number; z: number }[] // контур зоны квеста
  label: string
  detail?: string
  kind: 'quest' | 'quest-selected' | 'extract' | 'extract-shared' | 'transit'
  taskId?: string
}

// ---------- иконки маркеров ----------

const PIN = (fill: string, w: number, h: number) =>
  `<svg viewBox="0 0 28 36" width="${w}" height="${h}"><path d="M14 1.5C7.1 1.5 1.8 6.8 1.8 13.4 1.8 22.6 14 34.5 14 34.5s12.2-11.9 12.2-21.1C26.2 6.8 20.9 1.5 14 1.5z" fill="${fill}" stroke="#0a0f0c" stroke-width="2"/><circle cx="14" cy="13.2" r="4.6" fill="#0a0f0c"/></svg>`

// дверь со стрелкой наружу — знак эвакуации
const EXIT = (fill: string) =>
  `<svg viewBox="0 0 26 26" width="26" height="26"><rect x="1" y="1" width="24" height="24" rx="6" fill="${fill}" stroke="#0a0f0c" stroke-width="1.5"/><path d="M7.5 5.5h7v15h-7z" fill="none" stroke="#fff" stroke-width="1.8" stroke-linejoin="round"/><path d="M12 13h8.5M17.5 10l3 3-3 3" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`

const icon = (html: string, size: [number, number], anchor: [number, number]) =>
  L.divIcon({ className: 'map-icon', html, iconSize: size, iconAnchor: anchor })

// спаун ЧВК: маленький кружок с силуэтом бойца
/** Мелкая отметка на карте: замок с ключом или редкий лут. Как и спауны, видна на приближенной карте. */
export interface MapPoi {
  point: Point3
  kind: 'key' | 'key-quest' | 'container' | 'loot' | 'injector' | 'boss' | 'btr' | 'custom'
  label: string
  detail?: string
  svg?: string // для 'custom': значок (SVG 18×18)
  keep?: boolean // видна и на общем виде карты
}

// значки: кружок с рисунком внутри — ключ (синий; жёлтый — нужен для взятого квеста), сейф, драгоценность
const KEY_GLYPH = (c: string) =>
  `<circle cx="6.8" cy="9" r="2.4" fill="none" stroke="${c}" stroke-width="1.6"/><path d="M9.2 9h4.9M12.4 9v1.9M14.1 9v2.4" fill="none" stroke="${c}" stroke-width="1.6" stroke-linecap="round"/>`
const POI_SVG = (fill: string, glyph: string) =>
  `<svg viewBox="0 0 18 18" width="18" height="18"><circle cx="9" cy="9" r="8" fill="${fill}" stroke="#0a0f0c" stroke-width="1.3"/>${glyph}</svg>`
const poiIcon = (html: string) => L.divIcon({ className: 'map-icon poi-icon', html, iconSize: [18, 18], iconAnchor: [9, 9] })
// боссы и остановки БТР — крупнее и видны и на общем виде карты (их немного, а знать о них важно)
const bigIcon = (fill: string, glyph: string) =>
  L.divIcon({
    className: 'map-icon big-poi',
    html: `<svg viewBox="0 0 18 18" width="22" height="22"><circle cx="9" cy="9" r="8" fill="${fill}" stroke="#0a0f0c" stroke-width="1.2"/>${glyph}</svg>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11]
  })
const customIcons = new Map<string, L.DivIcon>()
function customIcon(p: MapPoi): L.DivIcon {
  const key = `${p.svg}|${p.keep}`
  let icon = customIcons.get(key)
  if (!icon) {
    icon = L.divIcon({
      className: `map-icon poi-icon${p.keep ? ' poi-keep' : ''}`,
      html: p.svg ?? POI_SVG('#8a8a8a', ''),
      iconSize: [18, 18],
      iconAnchor: [9, 9]
    })
    customIcons.set(key, icon)
  }
  return icon
}
const POI_ICONS: Record<Exclude<MapPoi['kind'], 'custom'>, L.DivIcon> = {
  key: poiIcon(POI_SVG('#4f93c4', KEY_GLYPH('#fff'))),
  'key-quest': poiIcon(POI_SVG('#d9b45a', KEY_GLYPH('#0a0f0c'))),
  container: poiIcon(
    POI_SVG('#c9853f', '<rect x="5" y="5" width="8" height="8" rx="1.2" fill="none" stroke="#fff" stroke-width="1.5"/><circle cx="9" cy="9" r="1.6" fill="none" stroke="#fff" stroke-width="1.4"/>')
  ),
  loot: poiIcon(POI_SVG('#b65fae', '<path d="M9 4.6l3.8 3.6L9 13.6 5.2 8.2z" fill="#fff"/>')),
  // шприц
  injector: poiIcon(
    POI_SVG('#2f9e8f', '<path d="M5.4 12.6l5.6-5.6M10.1 5.1l2.8 2.8M12.6 4.2l1.2 1.2M7.3 9.5l1.2 1.2" fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round"/>')
  ),
  // череп
  boss: bigIcon(
    '#a8382b',
    '<path d="M9 3.8c-2.7 0-4.6 1.9-4.6 4.4 0 1.5.7 2.7 1.8 3.3v1.9h5.6v-1.9c1.1-.6 1.8-1.8 1.8-3.3 0-2.5-1.9-4.4-4.6-4.4z" fill="#fff"/><circle cx="7.2" cy="8.4" r="1.15" fill="#a8382b"/><circle cx="10.8" cy="8.4" r="1.15" fill="#a8382b"/><path d="M8 13.4v-1.2M10 13.4v-1.2" stroke="#a8382b" stroke-width=".9"/>'
  ),
  // бронемашина
  btr: bigIcon(
    '#5f7d3a',
    '<path d="M3.6 11.2V8.6l1.6-1.9h7.4l1.8 1.9v2.6z" fill="#fff"/><rect x="7.3" y="4.9" width="3.6" height="1.9" rx=".5" fill="#fff"/><path d="M10.9 5.8h3" stroke="#fff" stroke-width=".9"/><circle cx="5.6" cy="12.3" r="1.25" fill="#fff" stroke="#5f7d3a" stroke-width=".7"/><circle cx="9" cy="12.3" r="1.25" fill="#fff" stroke="#5f7d3a" stroke-width=".7"/><circle cx="12.4" cy="12.3" r="1.25" fill="#fff" stroke="#5f7d3a" stroke-width=".7"/>'
  )
}

const SPAWN_ICON = L.divIcon({
  className: 'map-icon spawn-icon',
  html: `<svg viewBox="0 0 16 16" width="16" height="16"><circle cx="8" cy="8" r="7" fill="#c45b42" stroke="#0a0f0c" stroke-width="1.3"/><circle cx="8" cy="5.7" r="2.1" fill="#fff"/><path d="M4.4 12.3c.5-2.3 1.9-3.5 3.6-3.5s3.1 1.2 3.6 3.5z" fill="#fff"/></svg>`,
  iconSize: [16, 16],
  iconAnchor: [8, 8]
})

const ICONS: Record<MapMarker['kind'], L.DivIcon> = {
  quest: icon(PIN('#c4a665', 28, 36), [28, 36], [14, 35]),
  'quest-selected': icon(PIN('#ff9d3c', 36, 46), [36, 46], [18, 45]),
  extract: icon(EXIT('#3f9a52'), [26, 26], [13, 13]),
  'extract-shared': icon(EXIT('#5f8fa3'), [26, 26], [13, 13]),
  transit: icon(EXIT('#8a6fc0'), [26, 26], [13, 13])
}

// подпись появляется над иконкой: у пина точка внизу, у выхода — в центре
const TIP_OFFSET: Record<MapMarker['kind'], [number, number]> = {
  quest: [0, -34],
  'quest-selected': [0, -44],
  extract: [0, -12],
  'extract-shared': [0, -12],
  transit: [0, -12]
}

interface Props {
  map: MapInfo
  markers: MapMarker[]
  position: PlayerPosition | null
  focus?: Point3[] | null // показать эти точки целиком (например, выбранный квест)
  focusZoom?: number // насколько шагов ближе общего вида можно приблизиться к точкам (мини-карта — не вплотную)
  style: MapStyle
  layer: string | null // активный этаж; null — основной уровень
  labels?: MapLabel[] // подписи районов поверх карты
  spawns?: Point3[] // спауны ЧВК — видны только на приближенной карте
  pois?: MapPoi[] // ключи и редкий лут — тоже только на приближенной карте
  onMarkerClick?: (marker: MapMarker) => void
}

const svgCache = new Map<string, Promise<string>>()

/** Текст SVG-подложки (один запрос на карту за сеанс). */
export function loadSvg(path: string): Promise<string> {
  let p = svgCache.get(path)
  if (!p) {
    p = fetch(path).then((r) => r.text())
    p.catch(() => svgCache.delete(path))
    svgCache.set(path, p)
  }
  return p
}

export function MapView({ map, markers, position, focus, focusZoom, style, layer, labels, spawns, pois, onMarkerClick }: Props) {
  const el = useRef<HTMLDivElement>(null)
  const lmap = useRef<L.Map | null>(null)
  const markerLayer = useRef<L.LayerGroup | null>(null)
  const playerLayer = useRef<L.LayerGroup | null>(null)
  const labelLayer = useRef<L.LayerGroup | null>(null)
  const spawnLayer = useRef<L.LayerGroup | null>(null)
  const poiLayer = useRef<L.LayerGroup | null>(null)
  const fitZoom = useRef(0) // масштаб, при котором карта видна целиком
  const declutterRef = useRef<() => void>(() => {}) // перераскладка подписей, когда меняются значки
  const svgRef = useRef<SVGElement | null>(null) // векторная подложка (все этажи внутри)
  const baseTiles = useRef<L.TileLayer | null>(null)
  const floorTiles = useRef<L.TileLayer | null>(null)
  const [baseReady, setBaseReady] = useState(0) // SVG грузится асинхронно — после загрузки применяем этаж
  const tiles = usesTiles(map, style)
  const layers = availableLayers(map, style)

  // создание карты при смене локации
  useEffect(() => {
    if (!el.current) return
    const m = L.map(el.current, {
      crs: makeCrs(map),
      zoomSnap: 0.25,
      minZoom: (map.minZoom ?? 1) - 2,
      maxZoom: (map.maxZoom ?? 6) + 2
    })
    m.attributionControl?.setPrefix(false).addAttribution('Карты: tarkov.dev (CC BY-NC-SA 4.0)')
    const bounds = mapBounds(map)
    if (bounds) m.fitBounds(bounds)
    else m.setView([0, 0], 2)
    fitZoom.current = m.getZoom()

    let cancelled = false
    svgRef.current = null
    baseTiles.current = null
    floorTiles.current = null
    if (!tiles && map.svgPath && bounds) {
      loadSvg(map.svgPath).then((text) => {
        if (cancelled) return
        const svg = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement as unknown as SVGElement
        // подложка — в слой тайлов, иначе SVG ляжет поверх маркеров (он грузится позже них)
        L.svgOverlay(svg, svgBoundsOf(map) ?? bounds, { className: 'map-svg', pane: 'tilePane' }).addTo(m)
        svgRef.current = svg
        setBaseReady((n) => n + 1)
      }).catch(() => {})
    } else if (map.tilePath) {
      baseTiles.current = L.tileLayer(map.tilePath, {
        tileSize: map.tileSize ?? 256,
        bounds,
        maxNativeZoom: map.maxZoom ?? 6,
        maxZoom: (map.maxZoom ?? 6) + 2
      }).addTo(m)
      setBaseReady((n) => n + 1)
    }

    labelLayer.current = L.layerGroup().addTo(m)
    spawnLayer.current = L.layerGroup().addTo(m)
    poiLayer.current = L.layerGroup().addTo(m)
    markerLayer.current = L.layerGroup().addTo(m)
    playerLayer.current = L.layerGroup().addTo(m)
    lmap.current = m
    const ro = new ResizeObserver(() => m.invalidateSize())
    ro.observe(el.current)
    return () => {
      cancelled = true
      ro.disconnect()
      m.remove()
      lmap.current = null
    }
    // пересоздаём карту только при смене локации или подложки: обновление данных (цены раз в час,
    // сезонные квесты) присылает тот же объект заново — из-за этого карта сбрасывала приближение
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map.normalizedName, map.svgPath, map.tilePath, tiles])

  // свои цвета карты: стиль подмешивается внутрь SVG и перекрывает исходные классы
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    let el = svg.querySelector('style#th-palette')
    if (!el) {
      el = document.createElementNS('http://www.w3.org/2000/svg', 'style')
      el.id = 'th-palette'
      svg.appendChild(el)
    }
    el.textContent = paletteFor(style)
  }, [style, baseReady])

  // подписи районов. Крупные важнее мелких; подпись, которая налезла бы на уже показанную подпись,
  // значок или табличку выхода, прячем — при отдалении остаются главные районы, при приближении
  // появляются здания и магазины
  useEffect(() => {
    const m = lmap.current
    const group = labelLayer.current
    if (!m || !group) return
    group.clearLayers()
    const placed = [...(labels ?? [])]
      .sort((a, b) => (b.size ?? 100) - (a.size ?? 100))
      .map((l) => {
        const minor = (l.size ?? 100) < 100
        const font = (8 + (3 * (l.size ?? 100)) / 100).toFixed(1)
        const turn = l.rotation ? ` rotate(${l.rotation}deg)` : ''
        const marker = L.marker(L.latLng(l.z, l.x), {
          icon: L.divIcon({
            className: `map-label${minor ? ' map-label-minor' : ''}`,
            html: `<span style="font-size:${font}px;transform:translate(-50%,-50%)${turn}">${escapeHtml(l.text)}</span>`,
            iconSize: [0, 0]
          }),
          interactive: false,
          keyboard: false
        })
        group.addLayer(marker)
        return marker
      })
    const declutter = () => {
      // значки на карте и постоянные таблички выходов — подписи их не перекрывают
      const obstacles = [
        // маленькие значки спаунов подписи не сдвигают — иначе при приближении пропадёт половина подписей
        ...m.getPane('markerPane')!.querySelectorAll(':scope > :not(.map-label):not(.spawn-icon):not(.poi-icon)'),
        ...m.getPane('tooltipPane')!.children
      ].map((e) => e.getBoundingClientRect())
      const taken: DOMRect[] = []
      const near = (r: DOMRect, t: DOMRect, gx: number, gy: number) =>
        r.left < t.right + gx && r.right > t.left - gx && r.top < t.bottom + gy && r.bottom > t.top - gy
      for (const marker of placed) {
        const span = marker.getElement()?.firstElementChild as HTMLElement | null
        if (!span) continue
        const r = span.getBoundingClientRect()
        const hit = taken.some((t) => near(r, t, 18, 10)) || obstacles.some((t) => near(r, t, 4, 2))
        span.style.visibility = hit ? 'hidden' : ''
        if (!hit) taken.push(r)
      }
    }
    declutterRef.current = declutter
    declutter()
    m.on('zoomend', declutter)
    return () => {
      m.off('zoomend', declutter)
      declutterRef.current = () => {}
    }
  }, [labels, map, baseReady])

  // спауны ЧВК: маленькие значки, видны только на приближенной карте — на общем виде их прячем,
  // чтобы не загромождать карту. Спауны с другого этажа приглушены, как и остальные точки
  useEffect(() => {
    const m = lmap.current
    const group = spawnLayer.current
    if (!m || !group) return
    group.clearLayers()
    const active = layers.some((l) => l.name === layer) ? layer : null
    for (const p of spawns ?? []) {
      const other = layerOfPoint(layers, p) !== active
      const marker = L.marker(toLatLng(p), { icon: SPAWN_ICON, keyboard: false, opacity: other ? 0.4 : 1, zIndexOffset: -1000 })
      marker.bindTooltip('Спаун ЧВК', { className: 'mk-tip mk-tip-exit', direction: 'top', offset: [0, -8] })
      group.addLayer(marker)
    }
    const el = m.getContainer()
    // общий вид — масштаб «карта целиком»; одно нажатие «+» — и спауны появляются
    const update = () => el.classList.toggle('spawns-hidden', m.getZoom() < fitZoom.current + 0.99)
    update()
    m.on('zoomend', update)
    return () => {
      m.off('zoomend', update)
    }
  }, [spawns, map, layer, tiles]) // eslint-disable-line react-hooks/exhaustive-deps

  // ключи и редкий лут: как спауны — на общем виде карты спрятаны, с другого этажа приглушены
  useEffect(() => {
    const m = lmap.current
    const group = poiLayer.current
    if (!m || !group) return
    group.clearLayers()
    const active = layers.some((l) => l.name === layer) ? layer : null
    for (const p of pois ?? []) {
      const other = layerOfPoint(layers, p.point) !== active
      const marker = L.marker(toLatLng(p.point), {
        icon: p.kind === 'custom' ? customIcon(p) : POI_ICONS[p.kind],
        keyboard: false,
        opacity: other ? 0.4 : 1,
        // боссы и БТР — поверх мелких отметок, ключи для взятых квестов и видимые на общем виде — поверх остальных
        zIndexOffset: p.kind === 'boss' || p.kind === 'btr' ? -300 : p.kind === 'key-quest' || p.keep ? -500 : -900
      })
      const detail = p.detail ? `<br><small>${escapeHtml(p.detail)}</small>` : ''
      const big = p.kind === 'boss' || p.kind === 'btr'
      marker.bindTooltip(`<b>${escapeHtml(p.label)}</b>${detail}`, { className: 'mk-tip mk-tip-exit', direction: 'top', offset: [0, big ? -10 : -8] })
      group.addLayer(marker)
    }
    const el = m.getContainer()
    const update = () => el.classList.toggle('pois-hidden', m.getZoom() < fitZoom.current + 0.99)
    update()
    m.on('zoomend', update)
    return () => {
      m.off('zoomend', update)
    }
  }, [pois, map, layer, tiles]) // eslint-disable-line react-hooks/exhaustive-deps

  // этаж: показываем его слой поверх основного уровня, основной приглушаем
  useEffect(() => {
    const m = lmap.current
    if (!m) return
    const active = layers.find((l) => l.name === layer) ?? null
    const svg = svgRef.current
    if (svg) {
      for (const l of map.layers ?? []) {
        if (!l.svgLayer) continue
        svg.querySelector(`[id="${l.svgLayer}"]`)?.setAttribute('display', l === active ? 'inline' : 'none')
      }
      if (map.svgLayer) svg.querySelector(`[id="${map.svgLayer}"]`)?.setAttribute('opacity', active ? '0.3' : '1')
    }
    floorTiles.current?.remove()
    floorTiles.current = null
    baseTiles.current?.setOpacity(active ? 0.35 : 1)
    if (tiles && active?.tilePath) {
      floorTiles.current = L.tileLayer(active.tilePath, {
        tileSize: map.tileSize ?? 256,
        bounds: mapBounds(map),
        maxNativeZoom: map.maxZoom ?? 6,
        maxZoom: (map.maxZoom ?? 6) + 2,
        zIndex: 2
      }).addTo(m)
    }
  }, [layer, map, tiles, baseReady]) // eslint-disable-line react-hooks/exhaustive-deps

  // маркеры квестов и выходов
  useEffect(() => {
    const group = markerLayer.current
    if (!group) return
    group.clearLayers()
    const isQuest = (k: MapMarker['kind']) => k === 'quest' || k === 'quest-selected'
    // выходы под квестами, выбранный квест — поверх всех
    const weight = (k: MapMarker['kind']) => (k === 'quest-selected' ? 2 : isQuest(k) ? 1 : 0)
    const sorted = [...markers].sort((a, b) => weight(a.kind) - weight(b.kind))
    for (const mk of sorted) {
      // точки с другого этажа приглушаем, но не прячем — видно, что там что-то есть
      const pointLayer = layerOfPoint(layers, mk.point)
      const other = pointLayer !== (layers.some((l) => l.name === layer) ? layer : null)
      if (mk.outline) {
        group.addLayer(
          L.polygon(
            mk.outline.map((p) => L.latLng(p.z, p.x)),
            { className: `zone zone-${mk.kind}${other ? ' zone-dim' : ''}`, interactive: false }
          )
        )
      }
      const marker = L.marker(toLatLng(mk.point), {
        icon: ICONS[mk.kind],
        zIndexOffset: weight(mk.kind) * 1000 - (other ? 500 : 0),
        riseOnHover: true,
        opacity: other ? 0.4 : 1
      })
      const detail = mk.detail ? (isQuest(mk.kind) ? `<br>${escapeHtml(mk.detail)}` : `<br><small>${escapeHtml(mk.detail)}</small>`) : ''
      const floor = pointLayer ? `<br><small>${escapeHtml(pointLayer)}</small>` : ''
      marker.bindTooltip(`<b>${escapeHtml(mk.label)}</b>${detail}${floor}`, {
        className: `mk-tip${isQuest(mk.kind) ? '' : ' mk-tip-exit'}`,
        direction: 'top',
        offset: TIP_OFFSET[mk.kind],
        permanent: !isQuest(mk.kind)
      })
      if (onMarkerClick) marker.on('click', () => onMarkerClick(mk))
      group.addLayer(marker)
    }
    const frame = requestAnimationFrame(() => declutterRef.current())
    return () => cancelAnimationFrame(frame)
  }, [markers, map, layer, tiles, onMarkerClick]) // eslint-disable-line react-hooks/exhaustive-deps

  // приблизить к выбранным точкам
  useEffect(() => {
    const m = lmap.current
    if (!m || !focus?.length) return
    const b = L.latLngBounds(focus.map(toLatLng))
    // сразу после открытия раздела контейнер карты ещё не получил размер — ждём кадр
    const t = setTimeout(() => {
      m.invalidateSize()
      const maxZoom = Math.min((map.maxZoom ?? 6) - 1, focusZoom != null ? fitZoom.current + focusZoom : Infinity)
      m.flyToBounds(b.pad(0.15), { maxZoom, duration: 0.6 })
    }, 80)
    return () => clearTimeout(t)
  }, [focus, map, focusZoom])

  // позиция игрока: стрелка, повёрнутая по направлению взгляда
  useEffect(() => {
    const m = lmap.current
    const layer = playerLayer.current
    if (!m || !layer) return
    layer.clearLayers()
    if (!position) return
    const here = toLatLng(position)
    // направление считаем через проекцию, чтобы учесть поворот конкретной карты
    const rad = (position.yaw * Math.PI) / 180
    const ahead = toLatLng({ x: position.x + Math.sin(rad) * 10, y: 0, z: position.z + Math.cos(rad) * 10 })
    const a = m.latLngToLayerPoint(here)
    const b = m.latLngToLayerPoint(ahead)
    const angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI + 90
    // конус обзора: широкий сектор в сторону взгляда, его не спутать с точкой
    const icon = L.divIcon({
      className: 'player-icon',
      html: `<div class="player-cone" style="transform: rotate(${angle}deg)">${CONE_SVG}</div>`,
      iconSize: [96, 96],
      iconAnchor: [48, 48]
    })
    layer.addLayer(L.marker(here, { icon, interactive: false }))
    m.panTo(here)
  }, [position, map])

  return <div ref={el} className={`map style-${style}${tiles ? ' map-tiles' : ''}`} />
}

const CONE_SVG = `<svg viewBox="0 0 96 96" width="96" height="96">
  <defs><radialGradient id="cone-g" cx="48" cy="48" r="46" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#dfbd70" stop-opacity="0.85"/><stop offset="1" stop-color="#dfbd70" stop-opacity="0"/>
  </radialGradient></defs>
  <path d="M48 48 L21 6 A46 46 0 0 1 75 6 Z" fill="url(#cone-g)"/>
  <circle cx="48" cy="48" r="8" fill="#dfbd70" stroke="#0a0f0c" stroke-width="2.5"/>
  <path d="M48 36 L53 45 L43 45 Z" fill="#0a0f0c"/>
</svg>`

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
}
