const SHORT_ENOUGH_TO_SHOW = 24

const addressOnly = (target: string): string => {
  if (URL.canParse(target) && new URL(target).host) return `${new URL(target).host}/…`
  const at = target.lastIndexOf('@')
  return at === -1 ? '…' : `…${target.slice(at)}`
}

export const shownTarget = (target: string, canEdit: boolean): string => {
  if (!canEdit) return addressOnly(target)
  return target.length <= SHORT_ENOUGH_TO_SHOW
    ? target
    : `${target.slice(0, 20)}…${target.slice(-4)}`
}
