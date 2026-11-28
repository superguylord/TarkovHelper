import type { ComponentType } from 'react'
import type { AppState } from './useAppState'
import type { Nav } from './MainApp'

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
