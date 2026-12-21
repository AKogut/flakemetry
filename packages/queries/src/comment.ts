const LONGEST_COMMENT_ON_GITHUB = 65_536

interface CommentParts {
  head: string[]
  rows: string[]
  foot?: string[]
}

const noteOf = (left: number): string =>
  `**${left} more ${left === 1 ? 'test is' : 'tests are'} not listed**, because a comment on GitHub can hold ${LONGEST_COMMENT_ON_GITHUB.toLocaleString('en')} characters.`

export const fitComment = ({ head, rows, foot = [] }: CommentParts): string => {
  const whole = [...head, ...rows, ...foot].join('\n')
  if (whole.length <= LONGEST_COMMENT_ON_GITHUB) return whole

  const around = [...head, '', noteOf(rows.length), ...foot].join('\n').length
  let room = LONGEST_COMMENT_ON_GITHUB - around
  const listed = rows.filter((row) => {
    const length = row.length + 1
    if (length > room) return false
    room -= length
    return true
  })
  return [...head, ...listed, '', noteOf(rows.length - listed.length), ...foot].join('\n')
}
