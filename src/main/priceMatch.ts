import type { Item } from '@shared/types'
import { similarity } from './similarity'

// Подбор предмета по тексту, прочитанному с экрана. Главное правило: лучше ответить
// «не распознано», чем показать цену другого предмета. Поэтому совпадение засчитывается, только если
//  — строка почти полностью совпала с полным названием (подсказка игры возле курсора), или
//  — короткая надпись рядом с курсором точно совпала с коротким названием (подпись на ячейке).
// Строка, которая лишь немного похожа на какое-то название, предметом не считается.
//
// Больше половины названий смешанные: «Магазин HK "PM Gen.2 STANAG" на 30 патронов». Русская модель
// OCR не читает латиницу, английская — кириллицу. Поэтому строки у курсора читаются обеими, а название
// сравнивается по словам: русские слова — с русским прочтением, латинские — с английским (для каждого
// слова берётся лучшее из двух прочтений того же места строки).

export interface OcrWord {
  text: string
  x0: number
  x1: number
}

export interface OcrLine {
  text: string
  x0: number
  y0: number
  x1: number
  y1: number
  words?: OcrWord[] // слова русского прочтения (x — px экрана)
  alt?: OcrWord[] // та же строка, прочитанная английской моделью
}

export interface Match {
  item: Item
  score: number // 0..1, насколько текст совпал с названием
  dist: number // расстояние от курсора до строки, px экрана
  text: string
  by: 'name' | 'short'
}

const FULL_MIN = 0.82 // полное название: допускаем пару ошибок OCR на строку
export const FULL_MAX_DIST = 420 // подсказка игры всегда рядом с курсором
const SHORT_MAX_DIST = 150 // подпись на ячейке — над курсором, в пределах самой ячейки
const AMBIGUOUS = 0.02 // два разных предмета с почти равным совпадением — лучше «не распознано» и варианты
const TOKEN_NAME_MIN = 0.8 // по словам: доля названия, найденная в строке
const TOKEN_LINE_MIN = 0.6 // по словам: доля строки, которую объясняет название
const TOKEN_SIM = 0.75 // слово с ошибкой OCR ещё считается этим словом
const MAX_TOKEN_CANDIDATES = 150

// латинские буквы, которые OCR путает с кириллицей, приводим к одному виду
const LOOKALIKE: Record<string, string> = {
  a: 'а', b: 'в', c: 'с', e: 'е', h: 'н', k: 'к', m: 'м', o: 'о', p: 'р', t: 'т', x: 'х', y: 'у'
}

export const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[abcehkmoptxy]/g, (c) => LOOKALIKE[c])
    .replace(/[^a-zа-я0-9]+/g, ' ')
    .trim()

const letters = (s: string) => (s.match(/[a-zа-я]/g) ?? []).length

/** Расстояние от курсора до строки, px экрана (0 — курсор над строкой). */
export function lineDist(l: { x0: number; y0: number; x1: number; y1: number }, cursor: { x: number; y: number }): number {
  const dx = Math.max(l.x0 - cursor.x, 0, cursor.x - l.x1)
  const dy = Math.max(l.y0 - cursor.y, 0, cursor.y - l.y1)
  return Math.hypot(dx, dy)
}

// ---------- индекс названий ----------

interface Indexed {
  item: Item
  name: string
  short: string
  toks: string[] // слова названия (после norm)
  total: number // сумма длин слов
}

interface Index {
  items: Indexed[]
  byToken: Map<string, number[]> // слово -> предметы, в названии которых оно есть
  vocab: Map<number, string[]> // все слова названий по длине — к ним «притягиваем» слова с ошибками OCR
  idf: Map<string, number> // редкое слово весит больше при отборе кандидатов
}

const indexCache = new WeakMap<Item[], Index>()
function indexOf(items: Item[]): Index {
  let idx = indexCache.get(items)
  if (idx) return idx
  const list: Indexed[] = items.map((item) => {
    const name = norm(item.name)
    const toks = name.split(' ').filter(Boolean)
    return { item, name, short: norm(item.shortName), toks, total: toks.reduce((n, t) => n + t.length, 0) }
  })
  const byToken = new Map<string, number[]>()
  list.forEach((x, i) => {
    for (const t of new Set(x.toks)) {
      if (t.length < 2) continue
      const arr = byToken.get(t)
      if (arr) arr.push(i)
      else byToken.set(t, [i])
    }
  })
  const vocab = new Map<number, string[]>()
  const idf = new Map<string, number>()
  for (const [t, ids] of byToken) {
    idf.set(t, Math.log(list.length / ids.length))
    if (t.length < 4) continue
    const arr = vocab.get(t.length)
    if (arr) arr.push(t)
    else vocab.set(t.length, [t])
  }
  idx = { items: list, byToken, vocab, idf }
  indexCache.set(items, idx)
  return idx
}

/** Ближайшее слово из названий предметов (для слова с ошибкой OCR) или null. */
function snap(idx: Index, w: string): string | null {
  if (idx.byToken.has(w)) return w
  if (w.length < 4) return null
  let best: string | null = null
  let bestS = TOKEN_SIM
  for (let len = w.length - 2; len <= w.length + 2; len++) {
    for (const t of idx.vocab.get(len) ?? []) {
      // ошибка OCR редко задевает сразу и начало, и конец слова — так отсекаем почти весь словарь
      if (t[0] !== w[0] && t[1] !== w[1] && t[t.length - 1] !== w[w.length - 1]) continue
      const s = similarity(w, t)
      if (s > bestS) {
        bestS = s
        best = t
      }
    }
  }
  return best
}

// ---------- сравнение по словам ----------

/** Место в строке: слова двух прочтений, которые стоят на одном месте (перекрываются по x). */
interface Group {
  alts: string[]
  len: number
}

function fuse(line: OcrLine): Group[] {
  const words = [...(line.words ?? []), ...(line.alt ?? [])].filter((w) => norm(w.text)).sort((a, b) => a.x0 - b.x0)
  if (!words.length) {
    // строка без разбивки на слова — одно прочтение, слова по пробелам
    return norm(line.text)
      .split(' ')
      .filter(Boolean)
      .map((t) => ({ alts: [t], len: t.length }))
  }
  const groups: { alts: string[]; len: number; end: number }[] = []
  for (const w of words) {
    const toks = norm(w.text).split(' ').filter(Boolean)
    const len = toks.reduce((n, t) => n + t.length, 0)
    const g = groups[groups.length - 1]
    const width = Math.max(1, w.x1 - w.x0)
    if (g && Math.min(g.end, w.x1) - w.x0 > width * 0.3) {
      g.alts.push(...toks)
      g.len = Math.max(g.len, len)
      g.end = Math.max(g.end, w.x1)
    } else groups.push({ alts: toks, len, end: w.x1 })
  }
  return groups.map(({ alts, len }) => ({ alts, len }))
}

const tokSim = (t: string, a: string) => {
  if (t === a) return 1
  if (t.length === 3 && a.length >= 2 && a.length <= 4) return similarity(t, a) >= 0.66 ? 0.5 : 0
  if (t.length < 4 || a.length < 4 || Math.abs(t.length - a.length) > 2) return 0
  const s = similarity(t, a)
  return s >= TOKEN_SIM ? s : 0
}

/** Насколько строка (места с вариантами прочтения) совпала с названием по словам. */
function tokenScore(x: Indexed, groups: Group[]): number {
  if (!x.total) return 0
  const explained = new Array<boolean>(groups.length).fill(false)
  let got = 0
  for (const t of x.toks) {
    let best = 0
    let at = -1
    for (let g = 0; g < groups.length && best < 1; g++) {
      for (const a of groups[g].alts) {
        const s = tokSim(t, a)
        if (s > best) {
          best = s
          at = g
          if (s === 1) break
        }
      }
    }
    got += t.length * best
    if (at >= 0 && best >= TOKEN_SIM) explained[at] = true
  }
  const nameCov = got / x.total
  const lineLen = groups.reduce((n, g) => n + g.len, 0)
  const lineCov = lineLen ? groups.reduce((n, g, i) => n + (explained[i] ? g.len : 0), 0) / lineLen : 0
  if (nameCov < TOKEN_NAME_MIN || lineCov < TOKEN_LINE_MIN) return 0
  return nameCov * (0.8 + 0.2 * lineCov)
}

/** Предметы, с которыми у строки есть общие слова, — самые вероятные первыми (по редкости общих слов). */
function tokenCandidates(idx: Index, groups: Group[]): Indexed[] {
  const weight = new Map<number, number>()
  const seen = new Set<string>()
  for (const g of groups) {
    for (const a of g.alts) {
      const t = snap(idx, a)
      if (!t || seen.has(t)) continue
      seen.add(t)
      const w = idx.idf.get(t) ?? 0
      for (const i of idx.byToken.get(t) ?? []) weight.set(i, (weight.get(i) ?? 0) + w)
    }
  }
  return [...weight.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_TOKEN_CANDIDATES)
    .map(([i]) => idx.items[i])
}

// ---------- поиск ----------

/** Насколько строка совпала с полным названием. Учитываем лишние слова по краям (соседняя надпись в той же строке). */
function fullScore(q: string, name: string): number {
  if (q === name) return 1
  let s = similarity(q, name)
  // название целиком внутри строки: OCR захватил соседнюю надпись
  const short = Math.min(q.length, name.length)
  const long = Math.max(q.length, name.length)
  if (short >= 8 && q.includes(name) && short / long >= 0.6) s = Math.max(s, 0.86 + 0.14 * (short / long))
  // строка — почти всё название (OCR обрезал край). Короткий обрывок вроде «Плакат и» — это подпись
  // на ячейке другого предмета, а не начало названия, поэтому нужно не меньше 10 букв и 3/4 названия
  else if (short >= 10 && name.includes(q) && short / long >= 0.75) s = Math.max(s, 0.86 + 0.14 * (short / long))
  // строка длиннее названия: ищем название среди подряд идущих слов
  if (q.length > name.length + 3 && name.length >= 8) {
    const words = q.split(' ')
    const n = name.split(' ').length
    const rest = 0.12 * (1 - name.length / q.length)
    for (let i = 0; i + n <= words.length; i++) s = Math.max(s, similarity(words.slice(i, i + n).join(' '), name) - 0.02 - rest)
  }
  return s
}

const altText = (l: OcrLine) => (l.alt ?? []).map((w) => w.text).join(' ')

/**
 * Все правдоподобные совпадения, лучшие первыми.
 * lines — строки OCR в координатах экрана (px), cursor — положение курсора там же.
 */
export function findMatches(items: Item[], lines: OcrLine[], cursor: { x: number; y: number }): Match[] {
  const idx = indexOf(items)

  // длинное название подсказка переносит на вторую строку — пробуем и склейку соседних строк
  type Cand = OcrLine & { parts: OcrLine[] }
  const cands: Cand[] = lines.map((l) => ({ ...l, parts: [l] }))
  for (const a of lines) {
    for (const b of lines) {
      if (a === b) continue
      const h = a.y1 - a.y0
      const below = b.y0 >= a.y0 + h * 0.5 && b.y0 - a.y1 <= h * 1.2
      const overlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0
      // вторая строка подсказки — настоящий текст, а не обрывок вроде «и» под подписью ячейки
      if (below && overlap && letters(norm(b.text)) >= 3) {
        cands.push({ text: `${a.text} ${b.text}`, x0: Math.min(a.x0, b.x0), y0: a.y0, x1: Math.max(a.x1, b.x1), y1: b.y1, parts: [a, b] })
      }
    }
  }

  const found = new Map<string, Match>()
  const keep = (m: Match) => {
    const cur = found.get(m.item.id)
    if (!cur || rank(m) > rank(cur)) found.set(m.item.id, m)
  }
  // где может быть подпись наведённого предмета (или подсказка из одного слова — справа-снизу от курсора)
  const labelSpot = (l: OcrLine) =>
    (l.x1 >= cursor.x - 4 && l.y1 <= cursor.y + 8) ||
    (l.y0 >= cursor.y - 8 && l.y0 - cursor.y <= 60 && l.x0 >= cursor.x - 30 && l.x0 - cursor.x <= 60)

  for (const line of cands) {
    const dist = lineDist(line, cursor)
    if (dist > FULL_MAX_DIST) continue // подсказка и подпись всегда рядом с курсором
    const asLabel = dist <= SHORT_MAX_DIST && labelSpot(line)
    const q = norm(line.text)
    const alt = line.parts.map(altText).filter(Boolean).join(' ')
    const qa = norm(alt)
    if (letters(q) < 3 && letters(qa) < 3) continue // цифры или мусор
    const shown = alt ? `${line.text.trim()} / ${alt}` : line.text.trim()

    for (const { item, name, short } of idx.items) {
      // Название из одного короткого слова («Болты») выглядит так же, как подпись на ячейке соседнего
      // предмета. Такое совпадение считаем подписью: только рядом с курсором и слабее настоящей подсказки.
      const labelLike = name === short || (!name.includes(' ') && name.length <= 12)
      if (labelLike) {
        if (asLabel) {
          const s = Math.max(labelScore(q, name), labelScore(qa, name))
          if (s >= 0.85) keep({ item, score: 0.8 * s, dist, text: shown, by: 'short' })
        }
      } else if (Math.abs(q.length - name.length) <= Math.max(q.length, name.length) * 0.6) {
        const s = fullScore(q, name)
        if (s >= FULL_MIN) keep({ item, score: s, dist, text: shown, by: 'name' })
      }
      if (asLabel && short.length >= 3 && short !== name) {
        const s = Math.max(shortScore(q, short), shortScore(qa, short))
        if (s >= 0.85) keep({ item, score: 0.8 * s, dist, text: shown, by: 'short' })
      }
    }

    // по словам — для названий со смешанной кириллицей и латиницей (нужно второе прочтение)
    if (!alt) continue
    const groups = line.parts.flatMap(fuse)
    for (const x of tokenCandidates(idx, groups)) {
      if (x.name === x.short || (!x.name.includes(' ') && x.name.length <= 12)) continue // подписи — выше
      const s = tokenScore(x, groups)
      if (s >= FULL_MIN) keep({ item: x.item, score: s, dist, text: shown, by: 'name' })
    }
  }
  return [...found.values()].sort((a, b) => rank(b) - rank(a))
}

/** Первые два совпадения — разные предметы с почти одинаковой уверенностью (одинаковые названия не в счёт). */
export function ambiguous(matches: Match[]): boolean {
  const [a, b] = matches
  return !!a && !!b && a.item.name !== b.item.name && rank(a) - rank(b) < AMBIGUOUS
}

const labelScore = (q: string, name: string) => (!q ? 0 : q === name ? 1 : name.length >= 6 ? similarity(q, name) : 0)
const shortScore = (q: string, short: string) => (!q ? 0 : q === short ? 1 : short.length >= 5 && q.length >= 5 ? similarity(q, short) : 0)

// ближняя строка важнее: каждые 100 px от курсора снимают 0,05
const rank = (m: Match) => m.score - Math.min(m.dist / 2000, 0.25)

/** Ручной поиск по названию на странице «Цены»: тут ищем и по части слова. */
export function searchItems(items: Item[], query: string, limit = 12): Item[] {
  const q = norm(query)
  if (letters(q) < 2) return []
  const scored: [Item, number][] = []
  for (const { item, name, short } of indexOf(items).items) {
    let s = Math.max(similarity(q, name), q === short ? 0.95 : 0)
    if (name.includes(q)) s = Math.max(s, 0.75 + 0.25 * (q.length / name.length))
    else if (short.includes(q)) s = Math.max(s, 0.7)
    if (s >= 0.6) scored.push([item, s])
  }
  return scored.sort((a, b) => b[1] - a[1]).slice(0, limit).map(([item]) => item)
}
