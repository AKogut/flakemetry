'use client'

import { Brand } from '@/components/brand'
import { SomethingWentWrong } from '@/components/something-went-wrong'

export default function ErrorPage(props: { error: unknown; retry: () => void }) {
  return (
    <main className="center">
      <div className="card">
        <Brand />
        <SomethingWentWrong {...props} />
      </div>
    </main>
  )
}
