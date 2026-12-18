import type { PolicySource } from '@flakemetry/contracts'
import { getPrismaClient } from '@flakemetry/db'
import { getEffectiveProjectPolicy, listPolicyChanges } from '@flakemetry/queries'

import { updateProjectPolicy, updateProjectRepository } from '@/lib/actions/policy'
import { requireUser } from '@/lib/session'
import { requireProjectAccess } from '@/lib/tenant'

const prisma = getPrismaClient()

const FIELD_LABELS: Record<string, string> = {
  flakyThreshold: 'Flaky threshold',
  minSamples: 'Minimum samples',
  quarantineEnabled: 'Auto-quarantine',
  quarantineCooldownRuns: 'Quarantine cooldown (runs)',
  aiRcaEnabled: 'AI root-cause analysis',
  aiDailyTokenBudget: 'Daily LLM token budget',
  executionRetentionDays: 'Execution retention (days)',
  artifactRetentionDays: 'Artifact retention (days)',
  ciMinuteCost: 'CI cost per minute',
  developerHourCost: 'Developer cost per hour',
  investigationMinutes: 'Minutes lost per interruption',
  trackerEnabled: 'Open tracker issues for flakes',
  trackerAfterDays: 'Days flaky before opening an issue',
  trackerRecoveryDays: 'Days stable before closing it',
  storageMaxExecutions: 'Most executions to keep',
  storageMaxArtifactMb: 'Most artifact storage (MB)',
}

const formatDateTime = (date: Date): string =>
  new Intl.DateTimeFormat('en', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  }).format(date)

const sourceLabel = (source: PolicySource): string =>
  source === 'ui' ? 'UI' : source === 'env' ? 'env' : 'default'

function SourceBadge({ source }: { source: PolicySource }) {
  return <span className={`src src-${source}`}>{sourceLabel(source)}</span>
}

function Effective({ value, source }: { value: number | boolean; source: PolicySource }) {
  const shown = typeof value === 'boolean' ? (value ? 'on' : 'off') : String(value)
  return (
    <div className="policy-effective">
      effective <span className="mono">{shown}</span>
      <SourceBadge source={source} />
    </div>
  )
}

function EnvNote({ source }: { source: PolicySource }) {
  if (source !== 'env') return null
  return (
    <p className="policy-help" style={{ color: 'var(--flaky)' }}>
      An environment variable currently overrides this — the value above is what scoring uses.
    </p>
  )
}

export default async function PolicyPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>
  searchParams: Promise<{ saved?: string; repository?: string }>
}) {
  const { projectId } = await params
  const { saved, repository: repositorySaved } = await searchParams
  const user = await requireUser()
  const project = await requireProjectAccess(user.id, projectId)
  const canEdit = project.role === 'owner' || project.role === 'admin'

  const { effective, stored } = await getEffectiveProjectPolicy(prisma, projectId)
  const changes = await listPolicyChanges(prisma, projectId)
  const repository = await prisma.project.findUnique({
    where: { id: projectId },
    select: { repository: true },
  })

  const eff = effective
  const numberValue = (
    key:
      | 'flakyThreshold'
      | 'minSamples'
      | 'quarantineCooldownRuns'
      | 'aiDailyTokenBudget'
      | 'executionRetentionDays'
      | 'artifactRetentionDays'
      | 'ciMinuteCost'
      | 'developerHourCost'
      | 'investigationMinutes'
      | 'trackerAfterDays'
      | 'trackerRecoveryDays'
      | 'storageMaxExecutions'
      | 'storageMaxArtifactMb',
  ): string => (stored[key] === undefined ? '' : String(stored[key]))
  const tristateValue = (key: 'quarantineEnabled' | 'aiRcaEnabled' | 'trackerEnabled'): string =>
    stored[key] === undefined ? 'inherit' : stored[key] ? 'on' : 'off'

  return (
    <>
      <h1 className="page-title">Policy</h1>
      <p className="page-subtitle">
        Scoring and quarantine thresholds for this project. Precedence is{' '}
        <span className="mono">defaults → UI → env</span>: a value you set here overrides the
        built-in default, and an <span className="mono">FLAKEMETRY_*</span> environment variable
        overrides both. Leave a field blank to inherit the default.
      </p>

      <div className="card" style={{ marginBottom: '1.25rem' }}>
        <form action={updateProjectRepository}>
          <input type="hidden" name="projectId" value={projectId} />
          <div className="policy-field">
            <div>
              <label htmlFor="repository">Repository</label>
              <input
                id="repository"
                name="repository"
                placeholder="owner/name or gitlab:group/name"
                defaultValue={repository?.repository ?? ''}
                disabled={!canEdit}
              />
            </div>
            <p className="policy-help">
              Where tracker issues are filed. Leave blank to file nowhere.
              {repositorySaved ? ' Saved.' : ''}
            </p>
          </div>
          {canEdit ? (
            <button className="btn btn-secondary" type="submit">
              Save repository
            </button>
          ) : null}
        </form>
      </div>

      {saved ? (
        <div className="notice-box">
          {Number(saved) > 0
            ? `Saved — ${saved} field${Number(saved) === 1 ? '' : 's'} updated. New values apply on the next run.`
            : 'No changes to save.'}
        </div>
      ) : null}

      {!canEdit ? (
        <div className="notice-box" style={{ borderLeftColor: 'var(--muted)' }}>
          You have read-only access. Only owners and admins can change policy.
        </div>
      ) : null}

      <div className="card" style={{ marginBottom: '1.5rem' }}>
        <form action={updateProjectPolicy}>
          <input type="hidden" name="projectId" value={projectId} />
          <fieldset disabled={!canEdit} style={{ border: 'none', margin: 0, padding: 0 }}>
            <div className="policy-field">
              <div>
                <label htmlFor="flakyThreshold">{FIELD_LABELS.flakyThreshold}</label>
                <input
                  id="flakyThreshold"
                  name="flakyThreshold"
                  type="number"
                  step="0.01"
                  min="0"
                  max="1"
                  placeholder="0.8 (default)"
                  defaultValue={numberValue('flakyThreshold')}
                />
              </div>
              <Effective value={eff.flakyThreshold.value} source={eff.flakyThreshold.source} />
              <p className="policy-help">
                A test scoring at or above this is flagged as a quarantine candidate. Feeds scoring
                directly. Range 0–1.
              </p>
              <EnvNote source={eff.flakyThreshold.source} />
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="minSamples">{FIELD_LABELS.minSamples}</label>
                <input
                  id="minSamples"
                  name="minSamples"
                  type="number"
                  step="1"
                  min="1"
                  placeholder="5 (default)"
                  defaultValue={numberValue('minSamples')}
                />
              </div>
              <Effective value={eff.minSamples.value} source={eff.minSamples.source} />
              <p className="policy-help">
                Executions required before a score can flag a test. Feeds scoring directly.
              </p>
              <EnvNote source={eff.minSamples.source} />
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="quarantineEnabled">{FIELD_LABELS.quarantineEnabled}</label>
                <select
                  id="quarantineEnabled"
                  name="quarantineEnabled"
                  defaultValue={tristateValue('quarantineEnabled')}
                >
                  <option value="inherit">Default (off)</option>
                  <option value="on">On</option>
                  <option value="off">Off</option>
                </select>
              </div>
              <Effective
                value={eff.quarantineEnabled.value}
                source={eff.quarantineEnabled.source}
              />
              <p className="policy-help">
                When on, a test that stays a quarantine candidate is automatically quarantined so it
                stops failing the build. Enforced during scoring.
              </p>
              <EnvNote source={eff.quarantineEnabled.source} />
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="quarantineCooldownRuns">
                  {FIELD_LABELS.quarantineCooldownRuns}
                </label>
                <input
                  id="quarantineCooldownRuns"
                  name="quarantineCooldownRuns"
                  type="number"
                  step="1"
                  min="1"
                  placeholder="20 (default)"
                  defaultValue={numberValue('quarantineCooldownRuns')}
                />
              </div>
              <Effective
                value={eff.quarantineCooldownRuns.value}
                source={eff.quarantineCooldownRuns.source}
              />
              <p className="policy-help">
                Consecutive clean runs a quarantined test needs before it is automatically released.
                Enforced during scoring.
              </p>
              <EnvNote source={eff.quarantineCooldownRuns.source} />
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="aiRcaEnabled">{FIELD_LABELS.aiRcaEnabled}</label>
                <select
                  id="aiRcaEnabled"
                  name="aiRcaEnabled"
                  defaultValue={tristateValue('aiRcaEnabled')}
                >
                  <option value="inherit">Default (on)</option>
                  <option value="on">On</option>
                  <option value="off">Off</option>
                </select>
              </div>
              <Effective value={eff.aiRcaEnabled.value} source={eff.aiRcaEnabled.source} />
              <p className="policy-help">
                When on, each failure signature without an analysis gets one from the AI provider.
                Enforced by the worker.
              </p>
              <EnvNote source={eff.aiRcaEnabled.source} />
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="aiDailyTokenBudget">{FIELD_LABELS.aiDailyTokenBudget}</label>
                <input
                  id="aiDailyTokenBudget"
                  name="aiDailyTokenBudget"
                  type="number"
                  step="1"
                  min="0"
                  placeholder="200000 (default)"
                  defaultValue={numberValue('aiDailyTokenBudget')}
                />
              </div>
              <Effective
                value={eff.aiDailyTokenBudget.value}
                source={eff.aiDailyTokenBudget.source}
              />
              <p className="policy-help">
                Tokens this project may spend on root-cause analysis per UTC day. Once spent,
                analysis pauses until midnight UTC. 0 turns analysis off. Enforced by the worker.
              </p>
              <EnvNote source={eff.aiDailyTokenBudget.source} />
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="executionRetentionDays">
                  {FIELD_LABELS.executionRetentionDays}
                </label>
                <input
                  id="executionRetentionDays"
                  name="executionRetentionDays"
                  type="number"
                  step="1"
                  min="1"
                  placeholder="inherits FLAKEMETRY_EXECUTION_RETENTION_DAYS"
                  defaultValue={numberValue('executionRetentionDays')}
                />
              </div>
              <p className="policy-help">
                Days raw executions are kept for this project before the worker prunes them; rollups
                persist. Blank inherits the global{' '}
                <span className="mono">FLAKEMETRY_EXECUTION_RETENTION_DAYS</span> (unset = keep
                everything).
              </p>
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="artifactRetentionDays">{FIELD_LABELS.artifactRetentionDays}</label>
                <input
                  id="artifactRetentionDays"
                  name="artifactRetentionDays"
                  type="number"
                  step="1"
                  min="1"
                  placeholder="inherits FLAKEMETRY_ARTIFACT_RETENTION_DAYS"
                  defaultValue={numberValue('artifactRetentionDays')}
                />
              </div>
              <p className="policy-help">
                Days stored artifacts are kept for this project. Never expires before execution
                retention. Blank inherits the global{' '}
                <span className="mono">FLAKEMETRY_ARTIFACT_RETENTION_DAYS</span>.
              </p>
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="storageMaxExecutions">{FIELD_LABELS.storageMaxExecutions}</label>
                <input
                  id="storageMaxExecutions"
                  name="storageMaxExecutions"
                  type="number"
                  step="1"
                  min="0"
                  placeholder="0 (no cap)"
                  defaultValue={numberValue('storageMaxExecutions')}
                />
              </div>
              <Effective
                value={eff.storageMaxExecutions.value}
                source={eff.storageMaxExecutions.source}
              />
              <p className="policy-help">
                When the project stores more raw executions than this, the worker removes the oldest
                until it fits. Trends and scores keep their history in the daily rollups. 0 means no
                cap.
              </p>
              <EnvNote source={eff.storageMaxExecutions.source} />
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="storageMaxArtifactMb">{FIELD_LABELS.storageMaxArtifactMb}</label>
                <input
                  id="storageMaxArtifactMb"
                  name="storageMaxArtifactMb"
                  type="number"
                  step="1"
                  min="0"
                  placeholder="0 (no cap)"
                  defaultValue={numberValue('storageMaxArtifactMb')}
                />
              </div>
              <Effective
                value={eff.storageMaxArtifactMb.value}
                source={eff.storageMaxArtifactMb.source}
              />
              <p className="policy-help">
                When the project's screenshots, videos and traces take more than this, the worker
                deletes the oldest until they fit. 0 means no cap.
              </p>
              <EnvNote source={eff.storageMaxArtifactMb.source} />
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="ciMinuteCost">{FIELD_LABELS.ciMinuteCost}</label>
                <input
                  id="ciMinuteCost"
                  name="ciMinuteCost"
                  type="number"
                  step="0.001"
                  min="0"
                  placeholder="inherits FLAKEMETRY_CI_MINUTE_COST"
                  defaultValue={numberValue('ciMinuteCost')}
                />
              </div>
              <p className="policy-help">
                What a minute on your runners costs. Drives the CI half of{' '}
                <a href={`/projects/${projectId}/cost`}>Cost of flakiness</a>. The default is
                GitHub&apos;s published rate for a 2-core Linux runner; larger runners and
                self-hosted fleets cost differently, so this is worth setting.
              </p>
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="developerHourCost">{FIELD_LABELS.developerHourCost}</label>
                <input
                  id="developerHourCost"
                  name="developerHourCost"
                  type="number"
                  step="1"
                  min="0"
                  placeholder="inherits FLAKEMETRY_DEVELOPER_HOUR_COST"
                  defaultValue={numberValue('developerHourCost')}
                />
              </div>
              <p className="policy-help">
                Fully-loaded hourly cost, used to price the time a flaky failure interrupts. Set it
                to 0 to report CI spend only.
              </p>
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="investigationMinutes">{FIELD_LABELS.investigationMinutes}</label>
                <input
                  id="investigationMinutes"
                  name="investigationMinutes"
                  type="number"
                  step="1"
                  min="0"
                  placeholder="inherits FLAKEMETRY_INVESTIGATION_MINUTES"
                  defaultValue={numberValue('investigationMinutes')}
                />
              </div>
              <p className="policy-help">
                How long someone loses to a red build that turns out to mean nothing. This is the
                one assumption in the cost figure that is not measured, which is why it is yours to
                set rather than ours to guess.
              </p>
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="trackerEnabled">{FIELD_LABELS.trackerEnabled}</label>
                <select
                  id="trackerEnabled"
                  name="trackerEnabled"
                  defaultValue={tristateValue('trackerEnabled')}
                >
                  <option value="inherit">Inherit ({String(eff.trackerEnabled.value)})</option>
                  <option value="on">On</option>
                  <option value="off">Off</option>
                </select>
              </div>
              <p className="policy-help">
                Opens one issue per test that stays flaky, keeps it updated, and closes it when the
                test recovers. Needs a repository on the project and{' '}
                <span className="mono">FLAKEMETRY_TRACKER_TOKEN</span> on the instance — without
                both it stays inert rather than half-filing anything.
              </p>
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="trackerAfterDays">{FIELD_LABELS.trackerAfterDays}</label>
                <input
                  id="trackerAfterDays"
                  name="trackerAfterDays"
                  type="number"
                  step="1"
                  min="1"
                  placeholder="inherits FLAKEMETRY_TRACKER_AFTER_DAYS"
                  defaultValue={numberValue('trackerAfterDays')}
                />
              </div>
              <p className="policy-help">
                How long a test must stay flaky before it earns a ticket. Measured from the start of
                the current flaky spell, so a test that recovers and flakes again starts over.
              </p>
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="trackerRecoveryDays">{FIELD_LABELS.trackerRecoveryDays}</label>
                <input
                  id="trackerRecoveryDays"
                  name="trackerRecoveryDays"
                  type="number"
                  step="1"
                  min="1"
                  placeholder="inherits FLAKEMETRY_TRACKER_RECOVERY_DAYS"
                  defaultValue={numberValue('trackerRecoveryDays')}
                />
              </div>
              <p className="policy-help">
                How long it must stay stable before the issue closes. A re-flaking test reopens the
                same issue rather than getting a new one.
              </p>
            </div>

            {canEdit ? (
              <button className="btn" type="submit" style={{ marginTop: '1.25rem' }}>
                Save policy
              </button>
            ) : null}
          </fieldset>
        </form>
      </div>

      <h2 className="page-title" style={{ fontSize: '1.1rem' }}>
        Change history
      </h2>
      <div className="card">
        {changes.length === 0 ? (
          <div className="empty">No policy changes yet.</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>When (UTC)</th>
                <th>Field</th>
                <th>Change</th>
                <th>By</th>
              </tr>
            </thead>
            <tbody>
              {changes.map((change) => (
                <tr key={change.id}>
                  <td className="muted">{formatDateTime(change.createdAt)}</td>
                  <td>{FIELD_LABELS[change.field] ?? change.field}</td>
                  <td className="mono">
                    {change.oldValue ?? 'default'} → {change.newValue ?? 'default'}
                  </td>
                  <td className="muted">{change.actor ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  )
}
