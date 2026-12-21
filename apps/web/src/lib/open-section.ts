const PAGES_UNDER: Record<string, string[]> = { runs: ['runs'], flaky: ['tests'] }

export const openSection = (
  pathname: string,
  project: string,
  section: string,
): 'page' | 'true' | undefined => {
  if (pathname === `${project}/${section}`) return 'page'
  const holdsThePage = PAGES_UNDER[section]?.some((path) =>
    pathname.startsWith(`${project}/${path}/`),
  )
  return holdsThePage ? 'true' : undefined
}
