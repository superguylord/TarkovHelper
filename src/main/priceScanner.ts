import { app, desktopCapturer, nativeImage, screen } from 'electron'
import { mkdir, readdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createWorker, PSM, type Worker } from 'tesseract.js'
import type { Item } from '@shared/types'
import { ambiguous, FULL_MAX_DIST, findMatches, lineDist, type Match, type OcrLine, type OcrWord } from './priceMatch'

// Цена по горячей клавише: снимок области экрана вокруг курсора -> OCR -> поиск предмета.
// Мы только смотрим на картинку экрана, в игру ничего не передаём.
//
// Русская модель читает всю область вокруг курсора. Если предмет не распознан уверенно, несколько строк
// у самого курсора дочитывает английская модель — латиница в названиях (бренды, модели). Английская
// читает только эти строки, а не всю область, поэтому почти не добавляет нагрузки. Ещё один проход —
// жёсткий порог: шрифт игры мелкий, фон бывает пёстрым, и один способ читает то, что пропускает другой.
//
// Нагрузка на систему: модели загружаются при первом нажатии и выгружаются после 15 минут без проверок;
// одновременно идёт только одна проверка; распознавание идёт в отдельных потоках tesseract.

const SCALE = 2 // увеличение перед OCR: мелкий шрифт игры так читается заметно лучше
// область вокруг курсора, px экрана: подсказка игры появляется справа-снизу, у края экрана — слева
const AREA = { left: 330, up: 150, right: 470, down: 170 }
const CONFIDENT = 0.93 // такое совпадение следующие проходы уже не улучшат
const ALT_LINES = 6 // сколько ближайших к курсору строк дочитывать английской моделью
const IDLE_MS = 15 * 60_000 // модели выгружаются, если F7 долго не нажимали
const SCAN_TIMEOUT = 12_000 // зависшее распознавание не держим — сбрасываем модели
const FAILS_DIR = 'scan-fails' // последние неудачные проверки — для настройки распознавания
const FAILS_KEEP = 20

type Lang = 'rus' | 'eng'
const workers: Partial<Record<Lang, Promise<Worker>>> = {}
let idleTimer: NodeJS.Timeout | null = null

// языковые данные OCR лежат в самом приложении (resources/ocr) — интернет для проверки цены не нужен
const ocrDataDir = () =>
  app.isPackaged ? join(process.resourcesPath, 'ocr') : join(app.getAppPath(), 'resources', 'ocr')

function getWorker(lang: Lang): Promise<Worker> {
  // Языки — отдельными моделями: смешанная модель путает похожие буквы (В/B, а/a) и читает хуже обеих.
  // Распакованная копия кэшируется в папке данных приложения.
  workers[lang] ??= createWorker(lang, 1, {
    langPath: ocrDataDir(),
    cachePath: app.getPath('userData'),
    // без обработчика tesseract.js бросает ошибку прямо в главный процесс и роняет приложение
    errorHandler: (e: unknown) => console.error(`OCR (${lang}):`, e)
  })
    .then(async (w) => {
      // русская читает разреженный текст интерфейса, английская — по одной строке
      await w.setParameters({
        tessedit_pageseg_mode: lang === 'rus' ? PSM.SPARSE_TEXT : PSM.SINGLE_LINE,
        // картинка уже «тёмный текст на светлом» — проверка перевёрнутого текста только тратит время
        tessedit_do_invert: '0'
      })
      return w
    })
    .catch((e) => {
      delete workers[lang] // не запустилась — попробуем снова при следующем нажатии клавиши
      throw e
    })
  return workers[lang]!
}

/** Выгружает модели (память — обратно системе). */
async function stopWorkers(): Promise<void> {
  const all = Object.values(workers)
  for (const k of Object.keys(workers) as Lang[]) delete workers[k]
  await Promise.all(all.map((p) => p!.then((w) => w.terminate()).catch(() => {})))
}

function scheduleIdleStop(): void {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => void stopWorkers(), IDLE_MS)
  idleTimer.unref?.()
}

interface Capture {
  raw: Electron.NativeImage // цветной снимок области, как на экране
  gray: Uint8Array // яркость увеличенного снимка, по байту на пиксель
  width: number
  height: number
  scale: number // во сколько раз увеличенный снимок больше экранных пикселей
  cursor: { x: number; y: number } // положение курсора в области, px экрана
}

/** Снимок области вокруг курсора, увеличенный для OCR. */
async function captureAroundCursor(): Promise<Capture> {
  const cursor = screen.getCursorScreenPoint()
  const display = screen.getDisplayNearestPoint(cursor)
  const sf = display.scaleFactor
  const full = { width: Math.round(display.size.width * sf), height: Math.round(display.size.height * sf) }
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: full })
  const src = sources.find((s) => s.display_id === String(display.id)) ?? sources[0]
  const img = src.thumbnail
  // если система отдала снимок другого размера, пересчитываем координаты под него
  const k = img.getSize().width / display.size.width

  const cx = (cursor.x - display.bounds.x) * k
  const cy = (cursor.y - display.bounds.y) * k
  const rect = clampRect(
    {
      x: Math.round(cx - AREA.left * k),
      y: Math.round(cy - AREA.up * k),
      width: Math.round((AREA.left + AREA.right) * k),
      height: Math.round((AREA.up + AREA.down) * k)
    },
    img.getSize()
  )
  return prepare(img.crop(rect), k, { x: (cx - rect.x) / k, y: (cy - rect.y) / k })
}

/** Увеличенная серая копия снимка для OCR. k — пикселей снимка на пиксель экрана, cursor — px экрана. */
function prepare(raw: Electron.NativeImage, k: number, cursor: { x: number; y: number }): Capture {
  const scaled = raw.resize({ width: Math.round((raw.getSize().width / k) * SCALE), quality: 'best' })
  const { width, height } = scaled.getSize()
  const bmp = scaled.toBitmap() // BGRA
  const gray = new Uint8Array(width * height)
  for (let i = 0, p = 0; i < bmp.length; i += 4, p++) gray[p] = 0.114 * bmp[i] + 0.587 * bmp[i + 1] + 0.299 * bmp[i + 2]
  return { raw, gray, width, height, scale: width / (raw.getSize().width / k), cursor }
}

function clampRect(r: Electron.Rectangle, size: Electron.Size): Electron.Rectangle {
  const x = Math.max(0, Math.min(r.x, size.width - 1))
  const y = Math.max(0, Math.min(r.y, size.height - 1))
  return { x, y, width: Math.min(r.width, size.width - x), height: Math.min(r.height, size.height - y) }
}

type LumMap = (lum: number) => number

/**
 * Картинка для OCR: тёмный текст на светлом. map переводит яркость экрана (0..255) в яркость картинки.
 * part — вырезать только этот прямоугольник (px увеличенного снимка).
 */
function toPng(cap: Capture, map: LumMap, part?: { x: number; y: number; width: number; height: number }): Buffer {
  const lut = new Uint8Array(256)
  for (let i = 0; i < 256; i++) lut[i] = Math.max(0, Math.min(255, Math.round(map(i))))
  const r = part ?? { x: 0, y: 0, width: cap.width, height: cap.height }
  const out = Buffer.alloc(r.width * r.height * 4)
  for (let y = 0, i = 0; y < r.height; y++) {
    const row = (r.y + y) * cap.width + r.x
    for (let x = 0; x < r.width; x++, i += 4) {
      const v = lut[cap.gray[row + x]]
      out[i] = out[i + 1] = out[i + 2] = v
      out[i + 3] = 255
    }
  }
  return nativeImage.createFromBitmap(out, { width: r.width, height: r.height }).toPNG()
}

// мягко: инверсия с растяжкой контраста — сохраняет сглаженные края букв, порог выбирает сам OCR
const soft: LumMap = (lum) => 255 - (lum - 40) * (255 / 160)
// жёстко: всё, что светлее серого, — текст. Спасает, когда под текстом пёстрый фон
const hard: LumMap = (lum) => (lum > 135 ? 0 : 255)

type Pass = OcrLine & { map: LumMap }

/** Строки русского прочтения всей области (координаты — px экрана). */
async function readLines(w: Worker, cap: Capture, map: LumMap): Promise<Pass[]> {
  const { data } = await w.recognize(toPng(cap, map), {}, { blocks: true })
  return (data.blocks ?? [])
    .flatMap((b) => b.paragraphs.flatMap((p) => p.lines))
    .map((l) => ({
      text: l.text.trim(),
      x0: l.bbox.x0 / cap.scale,
      y0: l.bbox.y0 / cap.scale,
      x1: l.bbox.x1 / cap.scale,
      y1: l.bbox.y1 / cap.scale,
      words: l.words.map((wd) => ({ text: wd.text, x0: wd.bbox.x0 / cap.scale, x1: wd.bbox.x1 / cap.scale })),
      map
    }))
    .filter((l) => l.text)
    .reduce(joinRow, [] as Pass[])
}

/**
 * OCR иногда режет одну строку подсказки на куски («Ам)» + «лет Посвященного»). Куски на одной высоте
 * с небольшим промежутком склеиваем обратно — иначе название не сравнить целиком.
 */
function joinRow(out: Pass[], l: Pass): Pass[] {
  const h = l.y1 - l.y0
  const prev = out.find(
    (p) => p.map === l.map && Math.abs(p.y0 - l.y0) < h * 0.5 && Math.abs(p.y1 - l.y1) < h * 0.6 && l.x0 - p.x1 > -2 && l.x0 - p.x1 < h * 1.5
  )
  if (!prev) {
    out.push(l)
    return out
  }
  prev.text = `${prev.text} ${l.text}`
  prev.x1 = l.x1
  prev.y0 = Math.min(prev.y0, l.y0)
  prev.y1 = Math.max(prev.y1, l.y1)
  prev.words = [...(prev.words ?? []), ...(l.words ?? [])]
  return out
}

/**
 * Дочитывает английской моделью строки у курсора: каждую строку — отдельной маленькой картинкой.
 * Строку, которую уже читали (другой проход нашёл её же), повторно не читаем.
 */
async function readAlt(w: Worker, cap: Capture, lines: Pass[], done: OcrLine[]): Promise<void> {
  const near = lines
    .filter((l) => !l.alt && lineDist(l, cap.cursor) <= FULL_MAX_DIST && /[\p{L}]/u.test(l.text))
    .sort((a, b) => lineDist(a, cap.cursor) - lineDist(b, cap.cursor))
    .slice(0, ALT_LINES)
  for (const l of near) {
    const same = done.find((d) => Math.abs(d.y0 - l.y0) < 4 && Math.min(d.x1, l.x1) - Math.max(d.x0, l.x0) > (l.x1 - l.x0) * 0.6)
    if (same) {
      l.alt = same.alt
      continue
    }
    const pad = { x: 6, y: 4 } // px экрана: OCR плохо читает буквы, прижатые к краю картинки
    const x = Math.max(0, Math.floor((l.x0 - pad.x) * cap.scale))
    const y = Math.max(0, Math.floor((l.y0 - pad.y) * cap.scale))
    const part = {
      x,
      y,
      width: Math.min(cap.width, Math.ceil((l.x1 + pad.x) * cap.scale)) - x,
      height: Math.min(cap.height, Math.ceil((l.y1 + pad.y) * cap.scale)) - y
    }
    if (part.width < 8 || part.height < 8) continue
    const { data } = await w.recognize(toPng(cap, l.map, part), {}, { blocks: true })
    const words: OcrWord[] = (data.blocks ?? [])
      .flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((ln) => ln.words)))
      .filter((wd) => wd.text.trim())
      .map((wd) => ({ text: wd.text, x0: (x + wd.bbox.x0) / cap.scale, x1: (x + wd.bbox.x1) / cap.scale }))
    l.alt = words
    done.push(l)
  }
}

/** Отладка: что увидел сканер — цветной снимок с отметкой курсора, картинка для OCR и прочитанные строки. */
async function saveDebug(cap: Capture, report: string[], failed: boolean): Promise<void> {
  const dir = app.getPath('userData')
  const { width, height } = cap.raw.getSize()
  const k = width / (cap.width / cap.scale)
  const bmp = cap.raw.toBitmap()
  const px = Math.round(cap.cursor.x * k)
  const py = Math.round(cap.cursor.y * k)
  for (let d = -8; d <= 8; d++) {
    for (const [x, y] of [[px + d, py], [px, py + d]]) {
      if (x < 0 || y < 0 || x >= width || y >= height) continue
      const i = (y * width + x) * 4
      bmp[i] = 0
      bmp[i + 1] = 0
      bmp[i + 2] = 255 // красный крестик (BGRA)
    }
  }
  const rawPng = nativeImage.createFromBitmap(bmp, { width, height }).toPNG()
  const text = report.join('\n')
  await Promise.all([
    writeFile(join(dir, 'last-scan-raw.png'), rawPng),
    writeFile(join(dir, 'last-scan.txt'), text, 'utf8')
  ]).catch(() => {})
  if (!failed) return
  // неудачные проверки копим (последние 20): по ним настраивается распознавание
  try {
    const fails = join(dir, FAILS_DIR)
    await mkdir(fails, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    await Promise.all([writeFile(join(fails, `${stamp}.png`), rawPng), writeFile(join(fails, `${stamp}.txt`), text, 'utf8')])
    const files = (await readdir(fails)).sort()
    const stamps = [...new Set(files.map((f) => f.replace(/\.(png|txt)$/, '')))]
    for (const old of stamps.slice(0, Math.max(0, stamps.length - FAILS_KEEP))) {
      await Promise.all([unlink(join(fails, `${old}.png`)), unlink(join(fails, `${old}.txt`))].map((p) => p.catch(() => {})))
    }
  } catch {
    /* журнал — не главное: без него проверка цены работает так же */
  }
}

type ScanResult = { text: string; item: Item | null; candidates: Item[]; report?: string[] }

async function scan(items: Item[], source: () => Promise<Capture>, useEng = true, debug = true): Promise<ScanResult> {
  // модели грузятся параллельно со снимком экрана (при первом нажатии после простоя)
  const rusP = getWorker('rus')
  const engP = useEng
    ? getWorker('eng').catch((e) => {
        console.warn('Английская модель OCR не запустилась — читаю только по-русски:', e)
        return null
      })
    : Promise.resolve(null)
  const started = Date.now()
  const cap = await source()
  const rus = await rusP

  const passes: string[] = []
  const done: OcrLine[] = []
  let lines: Pass[] = await readLines(rus, cap, soft)
  passes.push('русский')
  let matches = findMatches(items, lines, cap.cursor)
  const sure = () => matches.length > 0 && matches[0].score >= CONFIDENT && !ambiguous(matches)
  const eng = sure() ? null : await engP
  if (eng && !sure()) {
    await readAlt(eng, cap, lines, done)
    matches = findMatches(items, lines, cap.cursor)
    passes.push('английский у курсора')
  }
  if (!sure()) {
    const more = await readLines(rus, cap, hard)
    lines = [...lines, ...more]
    passes.push('жёсткий порог')
    if (eng) {
      await readAlt(eng, cap, more, done)
      passes.push('английский у курсора')
    }
    matches = findMatches(items, lines, cap.cursor)
  }

  // два разных предмета почти вровень — не угадываем, а показываем оба варианта
  const tie = ambiguous(matches)
  const top: Match | undefined = tie ? undefined : matches[0]
  const report = lines.map((l) => {
    const alt = l.alt?.length ? `  | англ.: ${l.alt.map((w) => w.text).join(' ')}` : ''
    return `${l.text}  [${Math.round(l.x0)},${Math.round(l.y0)}]${alt}`
  })
  report.push('', `Проходы: ${passes.join(' + ')} · ${Date.now() - started} мс`, `Курсор: ${Math.round(cap.cursor.x)},${Math.round(cap.cursor.y)}`)
  report.push(
    top
      ? `Выбрано: ${top.item.name} — строка «${top.text}», совпадение ${top.score.toFixed(2)} (${top.by === 'name' ? 'полное название' : 'короткое название'}), ${Math.round(top.dist)} px от курсора`
      : tie
        ? 'Выбрано: — (два предмета совпали почти одинаково — показываю варианты)'
        : 'Выбрано: — (ни одна строка не совпала с названием предмета достаточно точно)'
  )
  for (const m of matches.slice(top ? 1 : 0, 5)) report.push(`  ещё: ${m.item.name} — «${m.text}», ${m.score.toFixed(2)}, ${Math.round(m.dist)} px`)
  if (debug) void saveDebug(cap, report, !top)

  // ближайшие к курсору строки — чтобы в «не распознано» было видно, что прочитано
  const near = [...lines]
    .sort((a, b) => lineDist(a, cap.cursor) - lineDist(b, cap.cursor))
    .slice(0, 3)
    .map((l) => l.text)
    .join(' / ')
  if (tie) return { text: matches[0].text, item: null, candidates: matches.slice(0, 3).map((m) => m.item), report }
  if (!top) return { text: near, item: null, candidates: [], report }
  return { text: top.text, item: top.item, candidates: matches.slice(0, 5).map((m) => m.item), report }
}

/** Проверка по готовой картинке (для тестов распознавания): img — область экрана в px экрана, cursor — в ней. */
export function scanImage(items: Item[], img: Electron.NativeImage, cursor: { x: number; y: number }, useEng = true): Promise<ScanResult> {
  return scan(items, async () => prepare(img, 1, cursor), useEng, false)
}

/** Выгрузить модели (тесты). */
export const releaseOcr = stopWorkers

let running: Promise<ScanResult> | null = null

/**
 * Проверка цены. Пока идёт одна, повторные нажатия получают её же результат (не запускают новую);
 * зависшее распознавание через 12 секунд сбрасывается вместе с моделями.
 */
export function scanPrice(items: Item[]): Promise<ScanResult> {
  if (running) return running
  if (idleTimer) clearTimeout(idleTimer) // пока идёт проверка, модели не выгружаем
  // отчёт нужен только для файлов отладки — в окно не отправляем
  const work = scan(items, captureAroundCursor).then(({ report: _report, ...r }) => r)
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      void stopWorkers()
      reject(new Error('распознавание заняло слишком долго — попробуйте ещё раз'))
    }, SCAN_TIMEOUT)
  })
  work.catch(() => {}) // после тайм-аута ошибка прерванной проверки никому не нужна
  running = Promise.race([work, timeout]).finally(() => {
    clearTimeout(timer)
    running = null
    scheduleIdleStop()
  })
  return running
}
