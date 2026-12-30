'use client'

import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useRef, useTransition } from 'react'

const PAUSE_MS = 250

export const SearchField = ({
  label,
  value,
  keep = {},
}: {
  label: string
  value: string
  keep?: Record<string, string>
}) => {
  const router = useRouter()
  const pathname = usePathname()
  const [pending, startTransition] = useTransition()
  const input = useRef<HTMLInputElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => () => clearTimeout(timer.current), [])
  useEffect(() => {
    const field = input.current
    if (field && field !== document.activeElement) field.value = value
  }, [value])

  const search = (): void => {
    clearTimeout(timer.current)
    const text = input.current?.value.trim() ?? ''
    const query = new URLSearchParams({ ...keep, ...(text ? { q: text } : {}) }).toString()
    startTransition(() =>
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false }),
    )
  }

  return (
    <form
      className="search-field"
      role="search"
      data-live=""
      aria-busy={pending}
      onSubmit={(event) => {
        event.preventDefault()
        search()
      }}
    >
      {Object.entries(keep).map(([name, kept]) => (
        <input key={name} type="hidden" name={name} value={kept} />
      ))}
      <input
        ref={input}
        type="search"
        name="q"
        aria-label={label}
        placeholder={label}
        defaultValue={value}
        maxLength={200}
        autoComplete="off"
        spellCheck={false}
        onChange={() => {
          clearTimeout(timer.current)
          timer.current = setTimeout(search, PAUSE_MS)
        }}
      />
      {pending ? <span className="progress" aria-hidden="true" /> : null}
    </form>
  )
}
