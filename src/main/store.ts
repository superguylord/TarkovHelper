import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

// Простое хранилище JSON-файлов в папке пользователя (%APPDATA%/TarkovHelper).
const dir = () => {
  const d = app.getPath('userData')
  if (!existsSync(d)) mkdirSync(d, { recursive: true })
  return d
}

export function readJson<T>(name: string, fallback: T): T {
  const file = join(dir(), name)
  try {
    if (existsSync(file)) return { ...fallback, ...JSON.parse(readFileSync(file, 'utf8')) }
  } catch (e) {
    console.error(`Не удалось прочитать ${name}:`, e)
  }
  return fallback
}

export function writeJson(name: string, value: unknown): void {
  const file = join(dir(), name)
  // пишем во временный файл и переименовываем, чтобы не испортить данные при сбое
  writeFileSync(file + '.tmp', JSON.stringify(value))
  renameSync(file + '.tmp', file)
}

/**
 * Удаляет кэши прошлых версий `<prefix>-v<N>-<режим>.json` (и самые старые, без версии).
 * Если у режима ещё нет файла текущей версии, самый свежий из старых остаётся — из него данные
 * покажутся до первой загрузки; уйдёт при следующем запуске. Файлы новее текущей версии не трогаем.
 */
export function pruneOldVersions(prefix: string, current: number): void {
  const re = new RegExp(`^${prefix}-(?:v(\\d+)-)?(.+)\\.json$`)
  const byMode = new Map<string, { file: string; v: number }[]>()
  for (const file of readdirSync(dir())) {
    const m = re.exec(file)
    if (!m) continue
    const list = byMode.get(m[2]) ?? []
    list.push({ file, v: m[1] ? Number(m[1]) : 0 })
    byMode.set(m[2], list)
  }
  for (const list of byMode.values()) {
    const older = list.filter((x) => x.v < current).sort((a, b) => b.v - a.v)
    const drop = list.some((x) => x.v === current) ? older : older.slice(1)
    for (const x of drop) {
      try {
        unlinkSync(join(dir(), x.file))
      } catch (e) {
        console.warn(`Не удалось удалить ${x.file}:`, e)
      }
    }
  }
}
