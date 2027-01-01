import { useState, type ReactNode } from 'react'
import { useAppState, type AppState } from './useAppState'
import type { RaidPlan } from './raidPlan'
import { BriefingPage } from './pages/BriefingPage'
import { PROFILE_LABEL } from '@shared/types'
import { StoryPage } from './pages/StoryPage'
import { KappaPage } from './pages/KappaPage'
import { HideoutPage } from './pages/HideoutPage'
import { MapPage } from './pages/MapPage'
import { QuestsPage } from './pages/QuestsPage'
import { PricesPage } from './pages/PricesPage'
import { TradersPage } from './pages/TradersPage'
import { SettingsPage } from './pages/SettingsPage'
import { extraSections } from '@extras'

export type Tab = 'briefing' | 'quests' | 'story' | 'kappa' | 'map' | 'hideout' | 'prices' | 'traders' | 'settings' | `x-${string}`

/** Переходы между разделами и план рейда (живёт, пока открыто окно). */
export interface Nav {
  go(tab: Tab): void
  plan: RaidPlan | null
  setPlan(plan: RaidPlan | null): void
  mapRequest: { map: string; at: number } | null // какую локацию открыть на карте
  openMap(map: string): void
}

// иконки — простые контуры, чтобы меню читалось без картинок
const icon = (d: string) => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
)

const BASE_SECTIONS: { title: string; items: [Tab, string, ReactNode][] }[] = [
  {
    title: 'Операции',
    items: [
      ['briefing', 'Брифинг', icon('M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z')],
      ['map', 'Карты', icon('M9 4L3 6v14l6-2 6 2 6-2V4l-6 2-6-2zM9 4v14M15 6v14')]
    ]
  },
  {
    title: 'Квесты',
    items: [
      ['quests', 'Задания', icon('M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01')],
      ['story', 'Сюжет', icon('M6 3v12M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 9c0 4-6 3-12 6')],
      ['kappa', 'Каппа', icon('M5 4h14v6a7 7 0 0 1-14 0zM9 21h6M12 17v4M8 9l3 3 5-5')]
    ]
  },
  {
    title: 'Экономика',
    items: [
      ['prices', 'Барахолка', icon('M12 3v18M17 7H9.5a3 3 0 0 0 0 6h5a3 3 0 0 1 0 6H6')],
      ['traders', 'Торговцы', icon('M4 9l1.5-5h13L20 9M4 9h16v11H4zM9 20v-6h6v6')],
      ['hideout', 'Убежище', icon('M3 20h18M5 20V10l7-5 7 5v10M10 20v-5h4v5')]
    ]
  },
  {
    title: 'Система',
    items: [['settings', 'Настройки', icon('M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12l2-1-2-4-2 1-2-1V5h-4v2l-2 1-2-1-2 4 2 1v0l-2 1 2 4 2-1 2 1v2h4v-2l2-1 2 1 2-4z')]]
  }
]

// дополнительные разделы своей сборки — перед «Системой»
const extraPages = extraSections.flatMap((sec) => sec.pages)
const SECTIONS = [
  ...BASE_SECTIONS.slice(0, -1),
  ...extraSections.map((sec) => ({
    title: sec.title,
    items: sec.pages.map((p): [Tab, string, ReactNode] => [`x-${p.id}`, p.label, icon(p.icon)])
  })),
  ...BASE_SECTIONS.slice(-1)
]

function TabContent({ tab, s, nav }: { tab: Tab; s: AppState; nav: Nav }) {
  const extra = extraPages.find((p) => `x-${p.id}` === tab)
  if (extra) return <extra.Page s={s} nav={nav} />
  if (tab === 'briefing') return <BriefingPage s={s} nav={nav} />
  if (tab === 'map') return <MapPage s={s} nav={nav} />
  if (tab === 'quests') return <QuestsPage s={s} />
  if (tab === 'story') return <StoryPage s={s} />
  if (tab === 'kappa') return <KappaPage s={s} />
  if (tab === 'hideout') return <HideoutPage s={s} />
  if (tab === 'prices') return <PricesPage s={s} />
  if (tab === 'traders') return <TradersPage s={s} />
  return <SettingsPage s={s} />
}

function Logo() {
  return (
    <div className="logo">
      <div className="logo-mark">T</div>
      <div>
        <div className="logo-title">
          TARKOV <span>HELPER</span>
        </div>
        <div className="logo-sub">полевой компаньон</div>
      </div>
    </div>
  )
}

function Status({ s }: { s: AppState }) {
  const { live, data } = s
  const mapName = data?.maps.find((m) => m.normalizedName === live?.currentMap)?.name
  return (
    <div className="side-status">
      <div className={live?.inRaid ? 'status-dot on' : 'status-dot'} />
      <div>
        <div className="status-main">{live?.inRaid ? `В рейде · ${mapName ?? '?'}` : 'В меню'}</div>
        <div className="status-sub">
          {PROFILE_LABEL[live?.profile ?? 'pvp']}
          {!live?.inRaid && mapName ? ` · последняя карта: ${mapName}` : ''}
        </div>
      </div>
    </div>
  )
}

/** Каркас приложения: меню слева и раздел справа. Один и тот же в окне и в оверлее. */
export function Shell({ s, overlay }: { s: AppState; overlay?: boolean }) {
  const [tab, setTab] = useState<Tab>('briefing')
  const [plan, setPlan] = useState<RaidPlan | null>(null)
  const [mapRequest, setMapRequest] = useState<Nav['mapRequest']>(null)
  // «персонаж создан заново» — до нажатия
  const notice = s.live?.notice
  const [hidden, setHidden] = useState<string | null>(null)
  const nav: Nav = {
    go: setTab,
    plan,
    setPlan,
    mapRequest,
    openMap(map) {
      setMapRequest({ map, at: Date.now() })
      setTab('map')
    }
  }

  return (
    <div className="shell">
      <aside className="sidebar">
        <Logo />
        {/* сигнал об обновлении — сразу под логотипом, чтобы его нельзя было не заметить */}
        {s.update?.status === 'ready' && (
          <button className="update-alert ready" onClick={() => window.api.installUpdate()} title="Приложение перезапустится и обновится">
            <span className="update-dot" />
            <span>
              <b>Вышла версия {s.update.version}</b>
              <small>Нажмите, чтобы обновить</small>
            </span>
          </button>
        )}
        {notice && notice.text !== hidden && (
          <button className="update-alert ready" onClick={() => setHidden(notice.text)} title={`${notice.detail}\nНажмите, чтобы скрыть`}>
            <span className="update-dot" />
            <span>
              <b>{notice.title}</b>
              <small>{notice.text}</small>
            </span>
          </button>
        )}
        {s.update?.status === 'downloading' && (
          <div className="update-alert">
            <span className="update-dot" />
            <span>
              <b>Вышла версия {s.update.version}</b>
              <small>Загружается — {s.update.percent ?? 0}%</small>
            </span>
          </div>
        )}
        {SECTIONS.map((sec) => (
          <div key={sec.title} className="side-section">
            <div className="side-title">
              {sec.title}
              {/* у каждого персонажа свои квесты — показываем, чьи сейчас открыты */}
              {sec.title === 'Квесты' && <span className="side-profile">{PROFILE_LABEL[s.live?.profile ?? 'pvp']}</span>}
            </div>
            {sec.items.map(([t, label, ic]) => (
              <button key={t} className={tab === t ? 'side-link active' : 'side-link'} onClick={() => setTab(t)}>
                {ic}
                {label}
              </button>
            ))}
          </div>
        ))}
        <div className="side-bottom">
          <Status s={s} />
          {overlay ? (
            <button className="btn" onClick={() => window.api.setOverlayMode('hidden')}>
              Закрыть оверлей <kbd>Esc</kbd>
            </button>
          ) : (
            <button className="btn btn-brass" onClick={() => window.api.setOverlayMode('full')}>
              Оверлей <kbd>{s.settings?.hotkeys.overlay}</kbd>
            </button>
          )}
        </div>
      </aside>
      <main className="content">
        <TabContent tab={tab} s={s} nav={nav} />
      </main>
    </div>
  )
}

export function MainApp() {
  const s = useAppState()
  return <Shell s={s} />
}
