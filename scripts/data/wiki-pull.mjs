// Разовая выгрузка страниц квестов RU-вики (пачками по 50, с паузами) — сырьё для нашего набора данных
import { writeFileSync } from 'node:fs'
import dns from 'node:dns'
dns.setDefaultResultOrder('ipv4first')
const UA = { 'User-Agent': 'TarkovHelper-dataset/1.0 (personal, one-off; contact via GitHub superguylord/TarkovHelper)' }
const API = 'https://escapefromtarkov.fandom.com/ru/api.php'
const out = process.argv[2]
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const pages = new Map()
for (const cat of ['Категория:Квесты', 'Категория:Глава историй', 'Категория:Квест Сезон 1: KORD BREACH']) {
  let cont = {}
  for (let i = 0; i < 40; i++) {
    const p = new URLSearchParams({
      action: 'query', format: 'json', formatversion: '2', generator: 'categorymembers', gcmtitle: cat, gcmlimit: '50', gcmnamespace: '0',
      prop: 'revisions|categories', rvprop: 'content|timestamp', rvslots: 'main', cllimit: 'max', ...cont
    })
    let j
    for (let a = 0; a < 4; a++) {
      try { j = await (await fetch(`${API}?${p}`, { headers: UA })).json(); break } catch (e) { console.log('повтор', a + 1, String(e.cause?.code ?? e)); await wait(3000 * (a + 1)) }
    }
    if (!j) throw new Error('вики недоступна')
    for (const pg of j.query?.pages ?? []) {
      const rev = pg.revisions?.[0]
      if (rev) pages.set(pg.title, { title: pg.title, ts: rev.timestamp, text: rev.slots?.main?.content ?? '', cats: (pg.categories ?? []).map((c) => c.title), from: cat })
      else if (!pages.has(pg.title)) pages.set(pg.title, { title: pg.title, ts: '', text: '', cats: [], from: cat })
    }
    if (!j.continue) break
    cont = j.continue
    await wait(1200)
  }
  await wait(1500)
}
const list = [...pages.values()]
writeFileSync(out, JSON.stringify(list))
console.log('страниц', list.length, 'с текстом', list.filter((p) => p.text).length)
