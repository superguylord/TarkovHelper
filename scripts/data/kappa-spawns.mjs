// Где обычно лежат предметы «Коллекционера» (Каппа): на земле или в каких контейнерах (спортивные сумки,
// куртки, сейфы…) и какая доля находок приходится на каждый источник.
// Шансы — из дампов лута проекта SPT: как часто точка россыпи или контейнер бывают с лутом и с каким весом
// там выпадает каждый предмет. В итоговый файл попадают только посчитанные числа для предметов Каппы.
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
// карты SPT (ночной завод и Ground Zero 21+ — те же места, их не считаем)
const MAPS = ['bigmap', 'factory4_day', 'interchange', 'laboratory', 'labyrinth', 'lighthouse', 'rezervbase', 'sandbox', 'shoreline', 'tarkovstreets', 'woods']
// варианты карт tarkov.dev, которые не считаем (для предметов новее данных SPT)
const VARIANTS = new Set(['night-factory', 'the-lab-dark', 'ground-zero-21', 'ground-zero-tutorial', 'infected-factory', 'infected-lab'])
const LOOSE = 'На земле' // россыпь: предмет лежит сам по себе, не в контейнере
const OTHER = 'Другие контейнеры'
// названия контейнеров во множественном числе — так читается «где искать»
const PLURAL = {
  Куртка: 'Куртки',
  'Спортивная сумка': 'Спортивные сумки',
  Сейф: 'Сейфы',
  'Банковский сейф': 'Банковские сейфы',
  'Выдвижной ящик': 'Выдвижные ящики',
  'Ящик для инструментов': 'Ящики для инструментов',
  'Оружейный кофр': 'Оружейные кофры',
  'Большой оружейный кофр': 'Большие оружейные кофры',
  'Черный оружейный ящик': 'Чёрные оружейные ящики',
  'Зеленый оружейный ящик': 'Зелёные оружейные ящики',
  'Ящик техснабжения': 'Ящики техснабжения',
  'Ящик с продовольствием': 'Ящики с продовольствием',
  'Закопанный ящик': 'Закопанные ящики',
  'Закопанная бочка': 'Закопанные бочки',
  'Пластиковый чемодан': 'Пластиковые чемоданы',
  'Труп бойца ЧВК': 'Трупы ЧВК',
  'Труп дикого': 'Трупы диких',
  'Труп гражданского': 'Трупы гражданских'
}
const SURE = 0.995 // предмет в этом контейнере или точке почти всегда — считаем «100%»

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
const containerName = (tpl) => {
  const ru = mapsRu[`${tpl} Name`]
  return ru ? (PLURAL[ru] ?? ru) : OTHER
}

// дата последнего обновления данных лута в SPT — для подписи
const commit = await (await get(`https://api.github.com/repos/${SPT_REPO}/commits?path=${SPT_PATH}/woods/looseLoot.json&per_page=1`)).json()
const dataDate = commit[0]?.commit?.committer?.date?.slice(0, 10) ?? ''

// id → источник → сколько раз в среднем предмет выпадает за рейд (если пройти по разу каждую карту)
const finds = {}
const sure = {} // id → источники, где он бывает почти всегда
const add = (id, src, chance) => {
  if (!(chance > 0)) return
  const m = (finds[id] ??= new Map())
  m.set(src, (m.get(src) ?? 0) + chance)
  if (chance >= SURE) (sure[id] ??= new Set()).add(src)
}

for (const map of MAPS) {
  // россыпь: шанс предмета в точке = как часто точка с лутом × доля веса предмета среди её вариантов
  const loose = await sptLoose(map)
  for (const sp of [...loose.spawnpoints, ...(loose.spawnpointsForced ?? [])]) {
    const t = sp.template
    const dist = sp.itemDistribution ?? []
    if (dist.length) {
      const tplOf = new Map(t.Items.filter((x) => x.composedKey).map((x) => [x.composedKey, x._tpl]))
      const sum = dist.reduce((s, d) => s + d.relativeProbability, 0)
      for (const d of dist) {
        const tpl = tplOf.get(d.composedKey.key)
        if (kappa.has(tpl)) add(tpl, LOOSE, (sp.probability * d.relativeProbability) / sum)
      }
    } else {
      const root = t.Items.find((x) => x._id === t.Root) ?? t.Items[0]
      if (kappa.has(root?._tpl)) add(root._tpl, LOOSE, sp.probability)
    }
  }

  // контейнеры: шанс предмета = как часто контейнер с лутом × шанс, что он окажется среди его предметов
  const loot = await sptFile(map, 'staticLoot.json')
  const inst = (await sptFile(map, 'staticContainers.json')).staticContainers ?? []
  for (const c of inst) {
    const tpl = c.template?.Items?.[0]?._tpl
    const l = loot[tpl]
    if (!l?.itemDistribution?.length) continue
    const sum = l.itemDistribution.reduce((s, d) => s + d.relativeProbability, 0)
    const cnt = l.itemcountDistribution ?? []
    const cntSum = cnt.reduce((s, d) => s + d.relativeProbability, 0)
    const avgCount = cntSum ? cnt.reduce((s, d) => s + d.count * d.relativeProbability, 0) / cntSum : 1
    for (const d of l.itemDistribution) {
      if (kappa.has(d.tpl)) add(d.tpl, containerName(tpl), c.probability * (1 - Math.pow(1 - d.relativeProbability / sum, avgCount)))
    }
  }
  console.log(map, 'готово')
}

// источники → номера в общем списке; у предмета — [номер, находок за рейд], от частого к редкому
const sources = []
const srcIdx = (name) => {
  if (!sources.includes(name)) sources.push(name)
  return sources.indexOf(name)
}
const items = {}
for (const [id, m] of Object.entries(finds)) {
  items[id] = [...m].sort((a, b) => b[1] - a[1]).map(([name, v]) => [srcIdx(name), Number(v.toPrecision(3))])
}
const sureOut = Object.fromEntries(Object.entries(sure).map(([id, s]) => [id, [...s].map(srcIdx)]))

// предметы новее данных SPT: у tarkov.dev есть точки россыпи на картах, но без шансов — только их число
const noChance = {}
for (const id of kappa) {
  if (items[id]) continue
  let n = 0
  for (const mp of mapsDev) if (!VARIANTS.has(mp.normalizedName)) for (const l of mp.lootLoose ?? []) if (l.items.includes(id)) n++
  if (n) noChance[id] = n
}

const out = {
  source: `Дампы лута SPT (github.com/${SPT_REPO}, данные от ${dataDate}); точки новых предметов — tarkov.dev`,
  note:
    'Только числа для предметов «Коллекционера»: items — [номер источника в sources, сколько раз в среднем выпадает за рейд, ' +
    'если пройти по разу каждую карту]; sure — источники с гарантированным спавном; noChance — предметы новее данных SPT: ' +
    'сколько точек на земле у них на картах tarkov.dev.',
  dataDate,
  builtAt: new Date().toISOString().slice(0, 10),
  sources,
  items,
  sure: sureOut,
  noChance
}
writeFileSync(outFile, JSON.stringify(out))
console.log(`с шансами: ${Object.keys(items).length} из ${kappa.size}; только точки: ${Object.keys(noChance).length}; источники: ${sources.join(', ')}`)
console.log('без данных:', [...kappa].filter((id) => !items[id] && !noChance[id]).length)
