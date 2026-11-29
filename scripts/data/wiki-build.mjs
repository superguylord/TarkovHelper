// Наш набор данных о квестах из выгрузки RU-вики: только факты (номер квеста в игре, торговец, связи,
// требования, цели), разметка вики убрана. Источник и лицензия указываются в приложении.
//   node scripts/data/wiki-pull.mjs <папка>/wiki-ru-raw.json      — разовая выгрузка (пачками, с паузами)
//   node scripts/data/wiki-build.mjs <папка>/wiki-ru-raw.json resources/data/wiki-quests.json
import { readFileSync, writeFileSync } from 'node:fs'
const [rawFile, outFile] = process.argv.slice(2)
const raw = JSON.parse(readFileSync(rawFile, 'utf8'))

const clean = (s) => {
  let t = String(s ?? '')
  t = t.replace(/<!--[\s\S]*?-->/g, '').replace(/<ref[^>]*\/>/g, '').replace(/<ref[\s\S]*?<\/ref>/g, '')
  for (let i = 0; i < 4; i++) t = t.replace(/\{\{[^{}]*\}\}/g, '') // шаблоны
  t = t.replace(/\[\[(?:Файл|File|Изображение|Image):[^\]]*\]\]/gi, '')
  t = t.replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, '$1').replace(/\[\[([^\]]*)\]\]/g, '$1')
  t = t.replace(/\[https?:\/\/\S+ ([^\]]*)\]/g, '$1')
  t = t.replace(/'''?/g, '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')
  return t.replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim()
}
const links = (s) => [...String(s ?? '').matchAll(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g)].map((m) => m[1].trim())

function infobox(text) {
  const i = text.search(/\{\{\s*(Infobox quest|Инфобокс квест)/i)
  if (i < 0) return {}
  // конец инфобокса — парная }}
  let depth = 0
  let end = i
  for (let k = i; k < text.length - 1; k++) {
    if (text[k] === '{' && text[k + 1] === '{') { depth++; k++ } else if (text[k] === '}' && text[k + 1] === '}') { depth--; k++; if (depth === 0) { end = k; break } }
  }
  const body = text.slice(i + 2, end - 1)
  const out = {}
  for (const line of body.split('\n')) {
    const m = line.match(/^\s*\|\s*([^=]+?)\s*=\s*(.*)$/)
    if (m) out[m[1].trim()] = m[2].trim()
  }
  return out
}
const section = (text, re) => {
  const m = text.match(new RegExp(`==\\s*(?:${re})\\s*==([\\s\\S]*?)(?:\\n==[^=]|$)`))
  return m?.[1] ?? ''
}
const bullets = (s) => {
  const out = []
  for (const line of s.split('\n')) {
    const m = line.match(/^(\*+)\s*(.*)$/)
    if (!m) continue
    const t = clean(m[2])
    if (!t) continue
    // вложенные пункты — отдельные цели (часто «(опционально) …»), а не хвост основной цели
    out.push(t)
  }
  return out
}

const quests = []
for (const p of raw) {
  if (!p.text || /^#(REDIRECT|перенаправление)/i.test(p.text)) continue
  const ib = infobox(p.text)
  const id = (ib.node ?? '').match(/[0-9a-f]{24}/)?.[0] ?? null
  const req = section(p.text, 'Требования')
  const reqLines = bullets(req)
  const level = reqLines.map((l) => l.match(/(?:достичь|Уровень персонажа:?)\s*(\d+)/i)?.[1]).find(Boolean)
  const loyalty = []
  for (const l of req.split('\n')) {
    if (!/лояльн/i.test(l)) continue
    const lvl = l.match(/(\d)\s*уровн[яь]\s*лояльност|лояльности[^\d]*?(\d)/i)
    const tr = links(l)[0]
    if (lvl && tr) loyalty.push({ trader: tr, level: Number(lvl[1] ?? lvl[2]) })
  }
  const prevRaw = ib.previous ?? ''
  const prevStatus = /^\s*Принять/i.test(prevRaw) ? 'active' : /^\s*Провалить/i.test(prevRaw) ? 'failed' : 'complete'
  const cats = p.cats.join('|')
  quests.push({
    id,
    name: p.title,
    trader: clean(ib['given by']) || null,
    location: clean(ib.location) || null,
    previous: links(prevRaw),
    previousStatus: prevStatus,
    next: links(ib['leads to']),
    kappa: /Да/i.test(ib.reqkappa ?? '') ? true : /Нет/i.test(ib.reqkappa ?? '') ? false : null,
    level: level ? Number(level) : null,
    loyalty,
    requirements: reqLines,
    objectives: bullets(section(p.text, 'Цель\\(и\\)|Цели|Цель')),
    season: /KORD BREACH/i.test(cats) || /Квест Сезон 1 KORD BREACH/.test(p.text) ? 'KORD BREACH' : null,
    story: /Глава историй/.test(cats) || /глава сюжетной истории/i.test(p.text),
    wiki: `https://escapefromtarkov.fandom.com/ru/wiki/${encodeURIComponent(p.title.replace(/ /g, '_'))}`,
    updated: p.ts
  })
}
const data = {
  source: 'Escape from Tarkov Wiki (escapefromtarkov.fandom.com/ru)',
  license: 'CC BY-NC-SA',
  licenseUrl: 'https://www.fandom.com/ru/licensing-ru',
  builtAt: new Date().toISOString(),
  quests
}
writeFileSync(outFile, JSON.stringify(data))
const stats = {
  квестов: quests.length,
  с_номером: quests.filter((q) => q.id).length,
  KORD: quests.filter((q) => q.season).length,
  сюжет: quests.filter((q) => q.story).length,
  с_уровнем: quests.filter((q) => q.level).length,
  с_лояльностью: quests.filter((q) => q.loyalty.length).length,
  без_целей: quests.filter((q) => !q.objectives.length).length,
  размер_кб: Math.round(JSON.stringify(data).length / 1024)
}
console.log(JSON.stringify(stats))
console.log(JSON.stringify(quests.find((q) => q.name === 'Звонки без ответа'), null, 1))
console.log(JSON.stringify(quests.filter((q) => q.story).map((q) => `${q.name} <- ${q.previous.join(',')} -> ${q.next.join(',')}`)))
