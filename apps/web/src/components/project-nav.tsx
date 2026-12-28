'use client'

import { usePathname } from 'next/navigation'
import { useEffect, useId, useRef } from 'react'

import { openSection, sectionPath } from '@/lib/open-section'

import { AppLink } from './app-link'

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
    <AppLink
      key={path}
      href={sectionPath(project, path)}
      aria-current={openSection(pathname, project, path)}
    >
      {label}
    </AppLink>
  )

  return (
    <nav className="nav" ref={nav}>
      {linksToProjects ? <AppLink href="/projects">Projects</AppLink> : null}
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
