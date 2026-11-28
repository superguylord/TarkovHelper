import type { Hotkeys, Settings } from '@shared/types'
import { PROFILE_LABEL } from '@shared/types'
import type { AppState } from '../useAppState'

const HOTKEY_LABELS: [keyof Hotkeys, string][] = [
  ['overlay', 'Оверлей (карта, квесты, цены)'],
  ['price', 'Цена предмета под курсором']
]

const UPDATE_TEXT: Record<string, string> = {
  dev: 'режим разработки, обновления отключены',
  local: 'своя сборка — обновляется пересборкой, а не с GitHub',
  idle: 'проверка обновлений скоро начнётся',
  checking: 'проверяю обновления…',
  none: 'установлена последняя версия',
  downloading: 'загружается обновление',
  ready: 'обновление скачано',
  error: 'не удалось проверить обновления'
}

export function SettingsPage({ s }: { s: AppState }) {
  const { settings, live, data } = s
  if (!settings) return null
  const set = (patch: Partial<Settings>) => window.api.setSettings(patch)
  const pick = async (key: 'gamePath' | 'screenshotsPath') => {
    const dir = await window.api.pickFolder()
    if (dir) set({ [key]: dir })
  }

  return (
    <div className="page settings">
      <section className="panel">
        <div className="eyebrow">Игра</div>
        <label className="field">
          <span>Папка игры (там лежат логи)</span>
          <div className="row">
            <input value={settings.gamePath} onChange={(e) => set({ gamePath: e.target.value })} />
            <button className="btn" onClick={() => pick('gamePath')}>Выбрать…</button>
          </div>
        </label>
        <label className="field">
          <span>Папка скриншотов (по ним определяется позиция)</span>
          <div className="row">
            <input value={settings.screenshotsPath} onChange={(e) => set({ screenshotsPath: e.target.value })} />
            <button className="btn" onClick={() => pick('screenshotsPath')}>Выбрать…</button>
          </div>
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.deleteScreenshots}
            onChange={(e) => set({ deleteScreenshots: e.target.checked })}
          />{' '}
          Убирать скриншоты из игры в Корзину после того, как позиция прочитана
        </label>
        <label className="field">
          <span>Персонаж (у каждого свои квесты, убежище и уровень)</span>
          <select value={settings.gameMode} onChange={(e) => set({ gameMode: e.target.value as Settings['gameMode'] })}>
            <option value="auto">Автоматически по логам{live?.detectedMode ? ` (сейчас ${PROFILE_LABEL[live.detectedMode]})` : ''}</option>
            <option value="pvp">PvP</option>
            <option value="season">PvP Сезон</option>
            <option value="pve">PvE</option>
          </select>
        </label>
      </section>

      <section className="panel">
        <div className="eyebrow">Горячие клавиши</div>
        <p className="muted small">
          Формат Electron: <code>F8</code>, <code>Alt+M</code>, <code>Ctrl+Shift+P</code>. Клавиша перестаёт работать в игре, пока
          TarkovHelper запущен. Игра должна быть в режиме «Оконный без рамки», иначе оверлей не виден.
        </p>
        {(live?.hotkeyProblems?.length ?? 0) > 0 && (
          <p className="hotkey-warn">Не работает: {live!.hotkeyProblems.join('; ')}. Выберите другую клавишу.</p>
        )}
        {HOTKEY_LABELS.map(([k, label]) => (
          <label key={k} className="field inline">
            <span>{label}</span>
            <input
              className="hotkey"
              defaultValue={settings.hotkeys[k]}
              onBlur={(e) => set({ hotkeys: { ...settings.hotkeys, [k]: e.target.value.trim() } })}
            />
          </label>
        ))}
      </section>

      <section className="panel">
        <div className="eyebrow">Версия</div>
        <p className="small">
          TarkovHelper {s.update?.current ?? '—'} · {UPDATE_TEXT[s.update?.status ?? 'idle']}
          {s.update?.status === 'downloading' ? ` (${s.update.version}, ${s.update.percent ?? 0}%)` : ''}
          {s.update?.status === 'ready' ? ` — версия ${s.update.version}` : ''}
        </p>
        {s.update?.status === 'error' && <p className="small muted">Ошибка: {s.update.error}</p>}
        <div className="row-buttons">
          <button className="btn" onClick={() => window.api.checkUpdate()} disabled={s.update?.status === 'dev' || s.update?.status === 'local'}>
            Проверить обновления
          </button>
          {s.update?.status === 'ready' && (
            <button className="btn btn-brass" onClick={() => window.api.installUpdate()}>
              Перезапустить и обновить
            </button>
          )}
        </div>
      </section>

      <section className="panel">
        <div className="eyebrow">Состояние</div>
        <p className="small">Данные: {live?.dataStatus}</p>
        <p className="small">Логи: {live?.logStatus}</p>
        {data && (
          <p className="small muted">
            Квестов: {data.tasks.length}, предметов: {data.items.length}, карт: {data.maps.length}
          </p>
        )}
        <button className="btn" onClick={() => window.api.refreshData()}>Обновить данные сейчас</button>
      </section>
    </div>
  )
}
