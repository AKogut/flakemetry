const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS

export const FAILED_REQUESTS_BEFORE_A_PAUSE = 2

export interface ProviderPause {
  isOn: () => boolean
  answered: () => void
  failed: () => void
}

export const createProviderPause = (clock: () => number = () => Date.now()): ProviderPause => {
  let failedInARow = 0
  let until = 0

  return {
    isOn: () => clock() < until,
    answered: () => {
      failedInARow = 0
      until = 0
    },
    failed: () => {
      failedInARow += 1
      const pauses = failedInARow - FAILED_REQUESTS_BEFORE_A_PAUSE
      if (pauses >= 0) until = clock() + Math.min(MINUTE_MS * 2 ** pauses, HOUR_MS)
    },
  }
}
