import { net } from 'electron'

// Сетевые запросы через Chromium (как в браузере), а не через fetch из Node:
// у Node жёсткий таймаут подключения 10 с, и медленные серверы (json.tarkov.dev бывает таким)
// «падают», хотя в браузере открываются. Плюс один повтор при сетевой ошибке.
// cache: 'no-cache' — каждый раз сверяться с сервером. json.tarkov.dev отдаёт выгрузки с max-age на 8 дней,
// и без этого Chromium отдаёт копию с диска, даже не спрашивая сервер, — цены и квесты «замирают».
// Если файл не менялся, сервер отвечает коротким 304, и заново он не скачивается.
export async function httpFetch(url: string, init?: RequestInit, retries = 1): Promise<Response> {
  try {
    return await net.fetch(url, { cache: 'no-cache', ...init })
  } catch (e) {
    if (retries <= 0) throw e
    await new Promise((r) => setTimeout(r, 1500))
    return httpFetch(url, init, retries - 1)
  }
}
