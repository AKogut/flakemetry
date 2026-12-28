'use client'

import { useState } from 'react'

import { type Theme, themeCookie, THEMES } from '@/lib/theme'

const LABEL: Record<Theme, string> = { system: 'System', light: 'Light', dark: 'Dark' }

export const ThemeSwitch = ({ stored }: { stored: Theme }) => {
  const [chosen, setChosen] = useState(stored)

  const choose = (theme: Theme): void => {
    setChosen(theme)
    document.cookie = themeCookie(theme)
    if (theme === 'system') delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = theme
  }

  return (
    <div className="theme-switch" role="group" aria-label="Theme" data-live>
      {THEMES.map((theme) => (
        <button
          key={theme}
          type="button"
          aria-pressed={theme === chosen}
          onClick={() => choose(theme)}
        >
          {LABEL[theme]}
        </button>
      ))}
    </div>
  )
}
