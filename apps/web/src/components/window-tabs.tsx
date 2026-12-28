import { AppLink } from './app-link'

export const WindowTabs = ({
  windows,
  days,
  query = '',
}: {
  windows: readonly number[]
  days: number
  query?: string
}) => (
  <div className="filters">
    {windows.map((window) => (
      <AppLink
        key={window}
        scroll={false}
        href={`?days=${window}${query}`}
        className="filter-tab"
        data-active={window === days}
        aria-current={window === days ? 'page' : undefined}
      >
        {window}d
      </AppLink>
    ))}
  </div>
)
