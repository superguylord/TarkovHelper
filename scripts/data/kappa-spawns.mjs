// Где спавнятся предметы «Коллекционера» (Каппа): точки и шанс за рейд.
// Шансы — из дампов лута проекта SPT (сколько раз точка или контейнер были с лутом и с каким весом там
// каждый предмет), позиции контейнеров — из данных карт tarkov.dev. В итоговый файл попадают только числа
// (карта, координаты, шанс, тип контейнера) для предметов Каппы.
//
//   node scripts/data/kappa-spawns.mjs <папка для скачанного> [resources/data/kappa-spawns.json]
//
// Скачивается около 350 МБ (россыпь лута SPT лежит в Git LFS); повторный запуск берёт файлы из папки.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import dns from 'node:dns'
dns.setDefaultResultOrder('ipv4first')

const cacheDir = process.argv[2]
const outFile = process.argv[3] ?? 'resources/data/kappa-spawns.json'
if (!cacheDir) throw new Error('укажите папку для скачанных файлов')
mkdirSync(cacheDir, { recursive: true })

const UA = { 'User-Agent': 'TarkovHelper-dataset/1.0' }
const SPT_REPO = 'sp-tarkov/server-csharp'
const SPT_PATH = 'Libraries/SPTarkov.Server.Assets/SPT_Data/database/locations'
const SPT_RAW = `https://raw.githubusercontent.com/${SPT_REPO}/main/${SPT_PATH}`
const SPT_LFS = 'https://lfs.sp-tushonka.com/sp-tushonka/server-csharp/objects/batch'
// карты SPT → normalizedName tarkov.dev (ночной завод и Ground Zero 21+ — те же места, их не считаем)
const MAPS = {
  bigmap: 'customs',
  factory4_day: 'factory',
  interchange: 'interchange',
  laboratory: 'the-lab',
  labyrinth: 'the-labyrinth',
  lighthouse: 'lighthouse',
  rezervbase: 'reserve',
  sandbox: 'ground-zero',
  shoreline: 'shoreline',
  tarkovstreets: 'streets-of-tarkov',
  woods: 'woods'
}
const MIN_CHANCE = 2 // в десятитысячных: клетки реже 0,02% за рейд не храним
// соседние точки сводим в клетки 30×30 м (и по 3 м высоты — этажи не смешиваются); шанс клетки = 1 − Π(1 − шанс точки)
const CELL = 30
const CELL_H = 3
// карты tarkov.dev, которые не берём: это те же места, что и основные карты
const VARIANTS = new Set(['night-factory', 'the-lab-dark', 'ground-zero-21', 'ground-zero-tutorial', 'infected-factory', 'infected-lab'])

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function get(url, init) {
  for (let a = 0; ; a++) {
    try {
      const r = await fetch(url, { ...init, headers: { ...UA, ...init?.headers } })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      return r
    } catch (e) {
      if (a >= 3) throw new Error(`${url}: ${e.message}`)
      console.log('повтор', url, String(e.cause?.code ?? e.message))
      await wait(3000 * (a + 1))
    }
  }
}
/** Файл из кэша, а если его нет — скачать и сохранить. */
async function cached(name, load) {
  const f = join(cacheDir, name)
  if (!existsSync(f)) {
    console.log('скачиваю', name)
    writeFileSync(f, Buffer.from(await (await load()).arrayBuffer()))
  }
  return JSON.parse(readFileSync(f, 'utf8'))
}
const tarkovDev = (name) => cached(`tarkovdev-${name}.json`, () => get(`https://json.tarkov.dev/regular/${name}`))
const sptFile = (map, name) => cached(`spt-${map}-${name}`, () => get(`${SPT_RAW}/${map}/${name}`))
/** Россыпь лута SPT хранится в Git LFS на их сервере: сначала указатель, потом сам файл. */
const sptLoose = (map) =>
  cached(`spt-${map}-looseLoot.json`, async () => {
    const ptr = await (await get(`${SPT_RAW}/${map}/looseLoot.json`)).text()
    const oid = /oid sha256:(\w+)/.exec(ptr)?.[1]
    const size = Number(/size (\d+)/.exec(ptr)?.[1])
    if (!oid) throw new Error(`${map}: нет указателя LFS`)
    const batch = await (
      await get(SPT_LFS, {
        method: 'POST',
        headers: { Accept: 'application/vnd.git-lfs+json', 'Content-Type': 'application/vnd.git-lfs+json' },
        body: JSON.stringify({ operation: 'download', transfers: ['basic'], objects: [{ oid, size }] })
      })
    ).json()
    const href = batch.objects?.[0]?.actions?.download?.href
    if (!href) throw new Error(`${map}: LFS не отдал ссылку`)
    return get(href)
  })

// предметы «Коллекционера» — так же, как их берёт приложение
const tasks = await tarkovDev('tasks')
const collector = Object.values(tasks.data.tasks).find((t) => t.normalizedName === 'collector')
const idOf = (x) => (typeof x === 'string' ? x : String(x?.id ?? ''))
const kappa = new Set(collector.objectives.filter((o) => o.type === 'giveItem' && o.items?.length).map((o) => idOf(o.items[0])))
const mapsDev = Object.values((await tarkovDev('maps')).data.maps)
const mapsRu = (await tarkovDev('maps_ru')).data

// дата последнего обновления данных лута в SPT — для подписи
const commit = await (await get(`https://api.github.com/repos/${SPT_REPO}/commits?path=${SPT_PATH}/woods/looseLoot.json&per_page=1`)).json()
const dataDate = commit[0]?.commit?.committer?.date?.slice(0, 10) ?? ''

const containers = [] // типы контейнеров, в которых есть предметы Каппы: [{ id, name }]
const containerIdx = new Map()
const mapNames = Object.values(MAPS)
// клетки: id → ключ клетки → { m, точки (для средней позиции), шанс «ни разу» и вклад каждого источника }
const cells = {}
const add = (id, m, p, chance, c) => {
  if (!(chance > 0)) return
  const key = `${m}|${Math.floor(p.x / CELL)}|${Math.floor(p.z / CELL)}|${Math.floor(p.y / CELL_H)}`
  const all = (cells[id] ??= new Map())
  const cell = all.get(key) ?? { m, w: 0, x: 0, y: 0, z: 0, none: 1, src: new Map() }
  cell.w += chance
  cell.x += p.x * chance
  cell.y += p.y * chance
  cell.z += p.z * chance
  cell.none *= 1 - Math.min(1, chance)
  cell.src.set(c, (cell.src.get(c) ?? 0) + chance)
  all.set(key, cell)
}

for (const [spt, dev] of Object.entries(MAPS)) {
  const m = mapNames.indexOf(dev)
  // россыпь: шанс предмета в точке = как часто точка с лутом × доля веса предмета среди её вариантов
  const loose = await sptLoose(spt)
  for (const sp of [...loose.spawnpoints, ...(loose.spawnpointsForced ?? [])]) {
    const t = sp.template
    const dist = sp.itemDistribution ?? []
    if (dist.length) {
      const tplOf = new Map(t.Items.filter((x) => x.composedKey).map((x) => [x.composedKey, x._tpl]))
      const sum = dist.reduce((s, d) => s + d.relativeProbability, 0)
      for (const d of dist) {
        const tpl = tplOf.get(d.composedKey.key)
        if (kappa.has(tpl)) add(tpl, m, t.Position, (sp.probability * d.relativeProbability) / sum, -1)
      }
    } else {
      const root = t.Items.find((x) => x._id === t.Root) ?? t.Items[0]
      if (kappa.has(root?._tpl)) add(root._tpl, m, t.Position, sp.probability, -1)
    }
  }

  // контейнеры: шанс предмета = как часто контейнер такого типа с лутом × шанс, что он выпадет среди его предметов
  const loot = await sptFile(spt, 'staticLoot.json')
  const inst = (await sptFile(spt, 'staticContainers.json')).staticContainers ?? []
  const probOf = new Map()
  for (const c of inst) {
    const tpl = c.template?.Items?.[0]?._tpl
    if (!tpl) continue
    const a = probOf.get(tpl) ?? []
    a.push(c.probability)
    probOf.set(tpl, a)
  }
  const avgAll = inst.reduce((s, c) => s + c.probability, 0) / Math.max(1, inst.length)
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length
  const devMap = mapsDev.find((x) => x.normalizedName === dev)
  for (const c of devMap?.lootContainers ?? []) {
    const l = loot[c.lootContainer]
    if (!l?.itemDistribution?.length) continue
    const sum = l.itemDistribution.reduce((s, d) => s + d.relativeProbability, 0)
    const cnt = l.itemcountDistribution ?? []
    const cntSum = cnt.reduce((s, d) => s + d.relativeProbability, 0)
    const avgCount = cntSum ? cnt.reduce((s, d) => s + d.count * d.relativeProbability, 0) / cntSum : 1
    const pc = probOf.has(c.lootContainer) ? mean(probOf.get(c.lootContainer)) : avgAll
    for (const d of l.itemDistribution) {
      if (!kappa.has(d.tpl)) continue
      if (!containerIdx.has(c.lootContainer)) {
        containerIdx.set(c.lootContainer, containers.length)
        containers.push({ id: c.lootContainer, name: mapsRu[`${c.lootContainer} Name`] ?? c.lootContainer })
      }
      add(d.tpl, m, c.position, pc * (1 - Math.pow(1 - d.relativeProbability / sum, avgCount)), containerIdx.get(c.lootContainer))
    }
  }
  console.log(dev, 'готово')
}

// клетки → [карта, x, y, z, шанс в десятитысячных, главный источник: контейнер или -1 (россыпью)]
const items = {}
for (const [id, all] of Object.entries(cells)) {
  const list = []
  for (const c of all.values()) {
    const v = Math.round((1 - c.none) * 10000)
    if (v < MIN_CHANCE) continue
    const src = [...c.src].sort((a, b) => b[1] - a[1])[0][0]
    list.push([c.m, Math.round(c.x / c.w), Math.round(c.y / c.w), Math.round(c.z / c.w), v, src])
  }
  if (list.length) items[id] = list.sort((a, b) => b[4] - a[4])
}

// предметы новее данных SPT: у tarkov.dev есть точки россыпи, но без шансов — сводим в те же клетки и считаем точки
const noChance = {}
for (const id of kappa) {
  if (items[id]) continue
  const byCell = new Map()
  for (const mp of mapsDev) {
    if (VARIANTS.has(mp.normalizedName)) continue
    for (const l of mp.lootLoose ?? []) {
      if (!l.items.includes(id)) continue
      if (!mapNames.includes(mp.normalizedName)) mapNames.push(mp.normalizedName)
      const m = mapNames.indexOf(mp.normalizedName)
      const p = l.position
      const key = `${m}|${Math.floor(p.x / CELL)}|${Math.floor(p.z / CELL)}|${Math.floor(p.y / CELL_H)}`
      const c = byCell.get(key) ?? { m, x: 0, y: 0, z: 0, n: 0 }
      c.x += p.x
      c.y += p.y
      c.z += p.z
      c.n++
      byCell.set(key, c)
    }
  }
  if (byCell.size)
    noChance[id] = [...byCell.values()].map((c) => [c.m, Math.round(c.x / c.n), Math.round(c.y / c.n), Math.round(c.z / c.n), c.n])
}

const out = {
  source: `Шансы — дампы лута SPT (github.com/${SPT_REPO}, данные от ${dataDate}); позиции контейнеров и точки новых предметов — tarkov.dev`,
  note:
    'Только числа для предметов «Коллекционера», сведённые в клетки 30×30 м: items — [карта, x, y, z, шанс за рейд в десятитысячных, ' +
    'главный источник: номер контейнера или -1 — россыпью]; noChance — предметы новее данных SPT: [карта, x, y, z, сколько точек].',
  dataDate,
  builtAt: new Date().toISOString().slice(0, 10),
  maps: mapNames,
  containers: containers.map((c) => c.name),
  items,
  noChance
}
writeFileSync(outFile, JSON.stringify(out))
const n = Object.values(items).reduce((s, a) => s + a.length, 0)
console.log(`с шансами: ${Object.keys(items).length} из ${kappa.size} (клеток ${n}); только точки: ${Object.keys(noChance).length}; файл ${outFile}`)
console.log('без данных:', [...kappa].filter((id) => !items[id] && !noChance[id]).join(', ') || 'нет')
