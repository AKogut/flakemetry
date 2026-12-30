import './styles/tokens.css'
import './globals.css'
import './styles/charts.css'
import './styles/pages.css'
import './styles/trace.css'
import './styles/search.css'

import type { Metadata, Viewport } from 'next'
import type { ReactNode } from 'react'

import { storedTheme } from '@/lib/stored-theme'

export const metadata: Metadata = {
  title: 'Flakemetry',
  description: 'OpenTelemetry-native test intelligence',
}

export const viewport: Viewport = { colorScheme: 'light dark' }

export default async function RootLayout({ children }: { children: ReactNode }) {
  const theme = await storedTheme()
  return (
    <html lang="en" data-theme={theme === 'system' ? undefined : theme}>
      <body>{children}</body>
    </html>
  )
}
