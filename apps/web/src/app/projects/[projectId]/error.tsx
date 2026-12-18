'use client'

import { SomethingWentWrong } from '@/components/something-went-wrong'

export default function ProjectErrorPage(props: { error: unknown; retry: () => void }) {
  return <SomethingWentWrong {...props} />
}
