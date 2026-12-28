const MAX_EXCERPT_CHARS = 200

export const errorExcerpt = async (response: Response): Promise<string> => {
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader()
  if (!reader) return ''
  let text = ''
  try {
    while (text.length < MAX_EXCERPT_CHARS) {
      const { done, value } = await reader.read()
      if (done) break
      text += value
    }
  } catch {
    return text.slice(0, MAX_EXCERPT_CHARS)
  } finally {
    reader.cancel().catch(() => undefined)
  }
  return text.slice(0, MAX_EXCERPT_CHARS)
}

export const dropBody = (response: Response): void => {
  response.body?.cancel().catch(() => undefined)
}
