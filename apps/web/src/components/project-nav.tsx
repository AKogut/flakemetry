'use client'

import { usePathname } from 'next/navigation'
import { useEffect, useId, useRef } from 'react'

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
  settings,
  linksToProjects,
}: {
  project: string
  sections: ProjectSection[]
  settings: ProjectSection[]
  linksToProjects: boolean
}) => {
  const pathname = usePathname()
  const nav = useRef<HTMLElement>(null)
  const settingsLabel = useId()

  useEffect(() => {
    if (nav.current) showOpenSection(nav.current)
  }, [pathname])

  const linkTo = ({ path, label }: ProjectSection) => (
    <a key={path} href={`${project}/${path}`} aria-current={openSection(pathname, project, path)}>
      {label}
    </a>
  )

  return (
    <nav className="nav" ref={nav}>
      {linksToProjects ? <a href="/projects">Projects</a> : null}
      {sections.map(linkTo)}
      {settings.length > 0 ? (
        <div className="nav-group" role="group" aria-labelledby={settingsLabel}>
          <span className="nav-label" id={settingsLabel}>
            Settings
          </span>
          {settings.map(linkTo)}
        </div>
      ) : null}
    </nav>
  )
}
