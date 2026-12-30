import { storedTheme } from '@/lib/stored-theme'

import { Brand } from './brand'
import { ThemeSwitch } from './theme-switch'

export const TopBar = async () => (
  <header className="topbar">
    <Brand />
    <ThemeSwitch stored={await storedTheme()} />
  </header>
)
