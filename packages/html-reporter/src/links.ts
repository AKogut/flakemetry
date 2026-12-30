import type { ReportLink } from './data'

export const linksFromEnv = (env: Record<string, string | undefined>): ReportLink[] => {
  const { GITHUB_REPOSITORY: repository, GITHUB_RUN_ID: runId, GITHUB_SHA: sha } = env
  if (repository) {
    const home = `${env.GITHUB_SERVER_URL || 'https://github.com'}/${repository}`
    return [
      ...(runId ? [{ label: 'CI run', url: `${home}/actions/runs/${runId}` }] : []),
      ...(sha ? [{ label: 'Commit', url: `${home}/commit/${sha}` }] : []),
    ]
  }
  const url = env.CI_PIPELINE_URL || env.CIRCLE_BUILD_URL || env.BUILD_URL
  return url ? [{ label: 'CI run', url }] : []
}
