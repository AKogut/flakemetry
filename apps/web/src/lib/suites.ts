import {
  isSuiteDurationRegressed,
  isSuiteRegressed,
  type SuiteHealthRow,
} from '@flakemetry/queries'

export const SUITES_SHOWN = 100

export const suitesToShow = (suites: SuiteHealthRow[]): SuiteHealthRow[] =>
  suites.filter(
    (suite, index) =>
      index < SUITES_SHOWN || isSuiteRegressed(suite.days) || isSuiteDurationRegressed(suite.days),
  )
