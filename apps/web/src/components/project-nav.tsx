'use client'

import { usePathname } from 'next/navigation'
import { useEffect, useRef } from 'react'

import { openSection } from '@/lib/open-section'

export interface ProjectSection {
  path: string
  label: string
}

const showOpenSection = (nav: HTMLElement): void => {
  const open = nav.querySelector('[aria-current]')
  if (!open) return
  const link = open.getBoundingClientRect()
  const bar = nav.getBoundingClientRect()
  nav.scrollLeft += link.left - bar.left - (bar.width - link.width) / 2
}

export const ProjectNav = ({
  project,
  sections,
  linksToProjects,
}: {
  project: string
  sections: ProjectSection[]
  linksToProjects: boolean
}) => {
  const pathname = usePathname()
  const nav = useRef<HTMLElement>(null)

  useEffect(() => {
    if (nav.current) showOpenSection(nav.current)
  }, [pathname])

  return (
    <nav className="nav" ref={nav}>
      {linksToProjects ? <a href="/projects">Projects</a> : null}
      {sections.map(({ path, label }) => (
        <a
          key={path}
          href={`${project}/${path}`}
          aria-current={openSection(pathname, project, path)}
        >
          {label}
        </a>
      ))}
    </nav>
  )
}
