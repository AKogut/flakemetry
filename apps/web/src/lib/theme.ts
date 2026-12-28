export const THEME_COOKIE = 'flakemetry-theme'

export const THEMES = ['system', 'light', 'dark'] as const

export type Theme = (typeof THEMES)[number]

export const themeOf = (stored: string | undefined): Theme =>
  THEMES.find((theme) => theme === stored) ?? 'system'

const A_YEAR_IN_SECONDS = 365 * 24 * 60 * 60

export const themeCookie = (theme: Theme): string =>
  theme === 'system'
    ? `${THEME_COOKIE}=; path=/; max-age=0; samesite=lax`
    : `${THEME_COOKIE}=${theme}; path=/; max-age=${A_YEAR_IN_SECONDS}; samesite=lax`
