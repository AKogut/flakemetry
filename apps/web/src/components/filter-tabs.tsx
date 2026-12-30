import { AppLink } from './app-link'

export interface FilterTab {
  key: string
  label: string
  href: string
  count?: number
}

export const FilterTabs = ({
  label,
  tabs,
  chosen,
  live = false,
}: {
  label: string
  tabs: readonly FilterTab[]
  chosen: string
  live?: boolean
}) => (
  <div className="filters" role="group" aria-label={label} data-live={live ? '' : undefined}>
    {tabs.map(({ key, label: name, href, count }) => (
      <AppLink
        key={key}
        href={href}
        scroll={false}
        className="filter-tab"
        data-active={key === chosen}
        aria-current={key === chosen ? 'page' : undefined}
      >
        {name}
        {count === undefined ? null : (
          <span className="filter-count"> {count.toLocaleString('en')}</span>
        )}
      </AppLink>
    ))}
  </div>
)
