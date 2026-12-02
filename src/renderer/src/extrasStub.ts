import type { ComponentType, ReactNode } from 'react'
import type { MapInfo } from '@shared/types'
import type { AppState } from './useAppState'
import type { Nav } from './MainApp'
import type { MapPoi } from './components/MapView'

// Дополнительные разделы меню своей сборки (см. electron.vite.config.ts). В публичной сборке их нет.

export interface ExtraPage {
  id: string
  label: string
  icon: string // контур значка (path в квадрате 24×24)
  Page: ComponentType<{ s: AppState; nav: Nav }>
}

export interface ExtraSection {
  title: string
  pages: ExtraPage[]
}

export const extraSections: ExtraSection[] = []

/** Дополнительные отметки на карте и их настройки (блок под слоями). */
export interface MapExtras {
  pois: MapPoi[]
  panel: ReactNode
}
const NO_MAP_EXTRAS: MapExtras = { pois: [], panel: null }

export function useMapExtras(_map: MapInfo | undefined, _s: AppState): MapExtras {
  return NO_MAP_EXTRAS
}
