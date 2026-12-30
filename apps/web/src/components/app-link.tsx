'use client'

import Link, { useLinkStatus } from 'next/link'
import type { ComponentProps } from 'react'

const Progress = () =>
  useLinkStatus().pending ? <span className="progress" aria-hidden="true" /> : null

export const AppLink = ({ children, ...link }: ComponentProps<typeof Link>) => (
  <Link prefetch={false} {...link}>
    {children}
    <Progress />
  </Link>
)
