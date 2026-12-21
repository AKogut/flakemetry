const LONGEST_SHOWN = 120

export const ParamsChip = ({ label }: { label: string | null | undefined }) => {
  if (!label) return null
  const cut = label.length > LONGEST_SHOWN
  return (
    <>
      {' '}
      <span className="pill" title={cut ? label : undefined}>
        {cut ? `${label.slice(0, LONGEST_SHOWN)}…` : label}
      </span>
    </>
  )
}
