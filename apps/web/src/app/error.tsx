'use client'

import { SomethingWentWrong } from '@/components/something-went-wrong'

export default function ErrorPage(props: { error: unknown; retry: () => void }) {
  return (
    <main className="center">
      <div className="card">
        <div className="brand" style={{ marginBottom: '0.5rem' }}>
          flake<span>metry</span>
        </div>
        <SomethingWentWrong {...props} />
      </div>
    </main>
  )
}
