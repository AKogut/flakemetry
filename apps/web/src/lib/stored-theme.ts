import { cookies } from 'next/headers'

import { type Theme, THEME_COOKIE, themeOf } from './theme'

export const storedTheme = async (): Promise<Theme> =>
  themeOf((await cookies()).get(THEME_COOKIE)?.value)
