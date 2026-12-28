'use client'

import { useRouter } from 'next/navigation'
import { type KeyboardEvent, useEffect, useId, useRef, useState, useTransition } from 'react'

import {
  type Destination,
  foundGroups,
  type FoundItem,
  nextOption,
  opensSearch,
  pagesNamed,
  type SearchAnswer,
} from '@/lib/quick-search'

import { ParamsChip } from './params-chip'

const PAUSE_MS = 150

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.matches('input, textarea, select'))

interface Answered {
  text: string
  answer: SearchAnswer | null
}

const NOTHING_ASKED: Answered = { text: '', answer: null }

export const QuickSearch = ({ project, pages }: { project: string; pages: Destination[] }) => {
  const router = useRouter()
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [text, setText] = useState('')
  const [answered, setAnswered] = useState(NOTHING_ASKED)
  const [chosenKey, setChosenKey] = useState<string | null>(null)
  const goesWhenAnswered = useRef(false)
  const [opening, startTransition] = useTransition()

  const asked = text.trim()

  useEffect(() => {
    const open = (event: globalThis.KeyboardEvent): void => {
      if (dialog.current?.open || !opensSearch(event, isTyping(event.target))) return
      event.preventDefault()
      dialog.current?.showModal()
    }
    document.addEventListener('keydown', open)
    return () => document.removeEventListener('keydown', open)
  }, [])

  useEffect(() => {
    if (!asked) return
    const request = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`${project}/search?q=${encodeURIComponent(asked)}`, {
          signal: request.signal,
          redirect: 'error',
        })
        const answer = response.ok ? ((await response.json()) as SearchAnswer) : null
        setAnswered({ text: asked, answer })
      } catch {
        if (!request.signal.aborted) setAnswered({ text: asked, answer: null })
      }
    }, PAUSE_MS)
    return () => {
      clearTimeout(timer)
      request.abort()
    }
  }, [asked, project])

  const waiting = asked !== '' && answered.text !== asked
  const groups = foundGroups(project, pagesNamed(pages, asked), asked ? answered.answer : null)
  const items = groups.flatMap((group) => group.items)
  const chosen = items.find(({ key }) => key === chosenKey) ?? items[0]
  const optionId = (item: FoundItem): string => `${id}-${item.key}`

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [chosen?.key])

  const status = ((): string => {
    if (!asked) return ''
    if (waiting) return 'Searching…'
    if (!answered.answer) return 'The search did not answer. Try again.'
    if (items.length === 0) return `Nothing has “${asked}” in its name.`
    return `${items.length} found`
  })()

  const go = (item: FoundItem, inNewTab: boolean): void => {
    if (inNewTab) {
      window.open(item.href, '_blank', 'noopener')
      return
    }
    dialog.current?.close()
    startTransition(() => router.push(item.href))
  }

  useEffect(() => {
    if (waiting || !goesWhenAnswered.current) return
    goesWhenAnswered.current = false
    if (chosen) go(chosen, false)
  })

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (waiting) goesWhenAnswered.current = true
      else if (chosen) go(chosen, event.metaKey || event.ctrlKey)
      return
    }
    const next = nextOption(event.key, items.indexOf(chosen as FoundItem), items.length)
    if (next === null) return
    event.preventDefault()
    setChosenKey(items[next]?.key ?? null)
  }

  return (
    <div className="quick-search" data-live="">
      <button
        type="button"
        className="quick-search-open"
        aria-keyshortcuts="/ Meta+K Control+K"
        onClick={() => dialog.current?.showModal()}
      >
        Search
        <kbd aria-hidden="true">/</kbd>
      </button>
      {opening ? <span className="progress" aria-hidden="true" /> : null}

      <dialog
        ref={dialog}
        className="palette"
        aria-label="Search this project"
        onClose={() => {
          setText('')
          setAnswered(NOTHING_ASKED)
          setChosenKey(null)
          goesWhenAnswered.current = false
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close()
        }}
      >
        <div className="palette-body">
          <input
            autoFocus
            type="text"
            role="combobox"
            aria-label="Search tests, runs and pages"
            aria-expanded={items.length > 0}
            aria-controls={`${id}-list`}
            aria-activedescendant={chosen ? optionId(chosen) : undefined}
            aria-autocomplete="list"
            placeholder="A test, a file, a branch or a commit"
            maxLength={200}
            autoComplete="off"
            spellCheck={false}
            value={text}
            onChange={(event) => {
              setText(event.target.value)
              setChosenKey(null)
              goesWhenAnswered.current = false
            }}
            onKeyDown={onKeyDown}
          />
          <div
            ref={list}
            className="palette-list"
            id={`${id}-list`}
            role="listbox"
            aria-label="Found"
            aria-busy={waiting}
          >
            {groups.map((group) => (
              <div key={group.label} role="group" aria-label={group.label}>
                <div className="palette-label" aria-hidden="true">
                  {group.label}
                </div>
                {group.items.map((item) => (
                  <div
                    key={item.key}
                    id={optionId(item)}
                    className="palette-item"
                    role="option"
                    aria-selected={item === chosen}
                    onMouseMove={() => setChosenKey(item.key)}
                    onClick={(event) => go(item, event.metaKey || event.ctrlKey)}
                  >
                    <span className="palette-title">
                      {item.title}
                      <ParamsChip label={item.variant} />
                    </span>
                    {item.detail ? <span className="palette-detail">{item.detail}</span> : null}
                  </div>
                ))}
              </div>
            ))}
          </div>
          <div className="palette-foot">
            <span role="status">{status}</span>
            <span className="palette-keys" aria-hidden="true">
              <kbd>↑</kbd> <kbd>↓</kbd> choose <kbd>↵</kbd> open <kbd>esc</kbd> close
            </span>
          </div>
        </div>
      </dialog>
    </div>
  )
}
