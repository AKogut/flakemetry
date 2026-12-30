import {
  POLICY_DEFAULTS,
  POLICY_VARIABLE_OF,
  type PolicyField,
  type PolicySource,
  type ResolvedPolicyField,
} from '@flakemetry/contracts'
import { getPrismaClient } from '@flakemetry/db'
import { getEffectiveProjectPolicy, listPolicyChanges } from '@flakemetry/queries'

import { ActionForm, FormInput, FormSelect } from '@/components/action-form'
import { AppLink } from '@/components/app-link'
import { updateProjectPolicy, updateProjectRepository } from '@/lib/actions/policy'
import { formatWhen } from '@/lib/format'
import { POLICY_LABELS } from '@/lib/policy-form'
import { retentionOf } from '@/lib/retention'
import { requireUser } from '@/lib/session'
import { requireProjectAccess } from '@/lib/tenant'

const prisma = getPrismaClient()

const sourceLabel = (source: PolicySource): string =>
  source === 'ui' ? 'UI' : source === 'env' ? 'env' : 'default'

function SourceBadge({ source }: { source: PolicySource }) {
  return <span className={`src src-${source}`}>{sourceLabel(source)}</span>
}

function Effective({ value, source }: ResolvedPolicyField<number | boolean | string>) {
  const shown = typeof value === 'boolean' ? (value ? 'on' : 'off') : String(value)
  return (
    <div className="policy-effective">
      effective <span className="mono">{shown}</span>
      <SourceBadge source={source} />
    </div>
  )
}

function EnvNote({ field, source }: { field: PolicyField; source: PolicySource }) {
  if (source !== 'env') return null
  return (
    <p className="policy-help" style={{ color: 'var(--flaky)' }}>
      <span className="mono">{POLICY_VARIABLE_OF[field]}</span> is set on the server and wins. What
      you save here has no effect until the variable is removed.
    </p>
  )
}

const keptFor = (days: number | null): string => (days === null ? 'forever' : `${days} days`)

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
  const retention = retentionOf(stored)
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
        overrides both. Leave a field blank to inherit the default. Retention is the exception:
        there the variable is only the default, and a value you set here wins.
      </p>

      <div className="card" style={{ marginBottom: '1.25rem' }}>
        <ActionForm action={updateProjectRepository}>
          <input type="hidden" name="projectId" value={projectId} />
          <div className="policy-field">
            <div>
              <label htmlFor="repository">Repository</label>
              <FormInput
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
            <button className="btn btn-secondary" type="submit" style={{ marginTop: '1rem' }}>
              Save repository
            </button>
          ) : null}
        </ActionForm>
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
        <ActionForm action={updateProjectPolicy}>
          <input type="hidden" name="projectId" value={projectId} />
          <fieldset disabled={!canEdit} style={{ border: 'none', margin: 0, padding: 0 }}>
            <div className="policy-field">
              <div>
                <label htmlFor="flakyThreshold">{POLICY_LABELS.flakyThreshold}</label>
                <FormInput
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
              <Effective {...eff.flakyThreshold} />
              <p className="policy-help">
                A test scoring at or above this is flagged as a quarantine candidate. Feeds scoring
                directly. Range 0–1.
              </p>
              <EnvNote field="flakyThreshold" source={eff.flakyThreshold.source} />
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="minSamples">{POLICY_LABELS.minSamples}</label>
                <FormInput
                  id="minSamples"
                  name="minSamples"
                  type="number"
                  step="1"
                  min="1"
                  placeholder="5 (default)"
                  defaultValue={numberValue('minSamples')}
                />
              </div>
              <Effective {...eff.minSamples} />
              <p className="policy-help">
                Executions required before a score can flag a test. Feeds scoring directly.
              </p>
              <EnvNote field="minSamples" source={eff.minSamples.source} />
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="quarantineEnabled">{POLICY_LABELS.quarantineEnabled}</label>
                <FormSelect
                  id="quarantineEnabled"
                  name="quarantineEnabled"
                  defaultValue={tristateValue('quarantineEnabled')}
                >
                  <option value="inherit">Default (off)</option>
                  <option value="on">On</option>
                  <option value="off">Off</option>
                </FormSelect>
              </div>
              <Effective {...eff.quarantineEnabled} />
              <p className="policy-help">
                When on, a test that stays a quarantine candidate is automatically quarantined so it
                stops failing the build. Enforced during scoring.
              </p>
              <EnvNote field="quarantineEnabled" source={eff.quarantineEnabled.source} />
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="quarantineCooldownRuns">
                  {POLICY_LABELS.quarantineCooldownRuns}
                </label>
                <FormInput
                  id="quarantineCooldownRuns"
                  name="quarantineCooldownRuns"
                  type="number"
                  step="1"
                  min="1"
                  placeholder="20 (default)"
                  defaultValue={numberValue('quarantineCooldownRuns')}
                />
              </div>
              <Effective {...eff.quarantineCooldownRuns} />
              <p className="policy-help">
                Consecutive clean runs a quarantined test needs before it is automatically released.
                Enforced during scoring.
              </p>
              <EnvNote field="quarantineCooldownRuns" source={eff.quarantineCooldownRuns.source} />
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="aiRcaEnabled">{POLICY_LABELS.aiRcaEnabled}</label>
                <FormSelect
                  id="aiRcaEnabled"
                  name="aiRcaEnabled"
                  defaultValue={tristateValue('aiRcaEnabled')}
                >
                  <option value="inherit">Default (on)</option>
                  <option value="on">On</option>
                  <option value="off">Off</option>
                </FormSelect>
              </div>
              <Effective {...eff.aiRcaEnabled} />
              <p className="policy-help">
                When on, each failure signature without an analysis gets one from the AI provider.
                Enforced by the worker.
              </p>
              <EnvNote field="aiRcaEnabled" source={eff.aiRcaEnabled.source} />
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="aiDailyTokenBudget">{POLICY_LABELS.aiDailyTokenBudget}</label>
                <FormInput
                  id="aiDailyTokenBudget"
                  name="aiDailyTokenBudget"
                  type="number"
                  step="1"
                  min="0"
                  placeholder="200000 (default)"
                  defaultValue={numberValue('aiDailyTokenBudget')}
                />
              </div>
              <Effective {...eff.aiDailyTokenBudget} />
              <p className="policy-help">
                Tokens this project may spend on root-cause analysis per UTC day. Once they are
                spent, or the next request needs more than what is left, analysis pauses until
                midnight UTC. 0 turns analysis off. Enforced by the worker.
              </p>
              <EnvNote field="aiDailyTokenBudget" source={eff.aiDailyTokenBudget.source} />
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="executionRetentionDays">
                  {POLICY_LABELS.executionRetentionDays}
                </label>
                <FormInput
                  id="executionRetentionDays"
                  name="executionRetentionDays"
                  type="number"
                  step="1"
                  min="1"
                  placeholder="server default"
                  defaultValue={numberValue('executionRetentionDays')}
                />
              </div>
              <Effective
                value={keptFor(retention.executions.days)}
                source={retention.executions.source}
              />
              <p className="policy-help">
                Days raw executions are kept before the worker prunes them; rollups persist. Your
                value wins here. Blank takes{' '}
                <span className="mono">{POLICY_VARIABLE_OF.executionRetentionDays}</span> from the
                server, and without it everything is kept.
              </p>
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="artifactRetentionDays">{POLICY_LABELS.artifactRetentionDays}</label>
                <FormInput
                  id="artifactRetentionDays"
                  name="artifactRetentionDays"
                  type="number"
                  step="1"
                  min="1"
                  placeholder="server default"
                  defaultValue={numberValue('artifactRetentionDays')}
                />
              </div>
              <Effective
                value={keptFor(retention.artifacts.days)}
                source={retention.artifacts.source}
              />
              <p className="policy-help">
                Days stored artifacts are kept, and never shorter than the executions they belong
                to. Your value wins here. Blank takes{' '}
                <span className="mono">{POLICY_VARIABLE_OF.artifactRetentionDays}</span> from the
                server.
                {retention.artifacts.heldByExecutions
                  ? ' Right now the execution retention decides.'
                  : ''}
              </p>
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="storageMaxExecutions">{POLICY_LABELS.storageMaxExecutions}</label>
                <FormInput
                  id="storageMaxExecutions"
                  name="storageMaxExecutions"
                  type="number"
                  step="1"
                  min="0"
                  placeholder="0 (no cap)"
                  defaultValue={numberValue('storageMaxExecutions')}
                />
              </div>
              <Effective {...eff.storageMaxExecutions} />
              <p className="policy-help">
                When the project stores more raw executions than this, the worker removes the oldest
                until it fits. Trends and scores keep their history in the daily rollups. 0 means no
                cap.
              </p>
              <EnvNote field="storageMaxExecutions" source={eff.storageMaxExecutions.source} />
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="storageMaxArtifactMb">{POLICY_LABELS.storageMaxArtifactMb}</label>
                <FormInput
                  id="storageMaxArtifactMb"
                  name="storageMaxArtifactMb"
                  type="number"
                  step="1"
                  min="0"
                  placeholder="0 (no cap)"
                  defaultValue={numberValue('storageMaxArtifactMb')}
                />
              </div>
              <Effective {...eff.storageMaxArtifactMb} />
              <p className="policy-help">
                When the project's screenshots, videos and traces take more than this, the worker
                deletes the oldest until they fit. 0 means no cap.
              </p>
              <EnvNote field="storageMaxArtifactMb" source={eff.storageMaxArtifactMb.source} />
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="ciMinuteCost">{POLICY_LABELS.ciMinuteCost}</label>
                <FormInput
                  id="ciMinuteCost"
                  name="ciMinuteCost"
                  type="number"
                  step="0.001"
                  min="0"
                  placeholder={`${POLICY_DEFAULTS.ciMinuteCost} (default)`}
                  defaultValue={numberValue('ciMinuteCost')}
                />
              </div>
              <Effective {...eff.ciMinuteCost} />
              <p className="policy-help">
                What a minute on your runners costs. Drives the CI half of{' '}
                <AppLink href={`/projects/${projectId}/cost`}>Cost of flakiness</AppLink>. The
                default is GitHub&apos;s published rate for a 2-core Linux runner; larger runners
                and self-hosted fleets cost differently, so this is worth setting.
              </p>
              <EnvNote field="ciMinuteCost" source={eff.ciMinuteCost.source} />
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="developerHourCost">{POLICY_LABELS.developerHourCost}</label>
                <FormInput
                  id="developerHourCost"
                  name="developerHourCost"
                  type="number"
                  step="1"
                  min="0"
                  placeholder={`${POLICY_DEFAULTS.developerHourCost} (default)`}
                  defaultValue={numberValue('developerHourCost')}
                />
              </div>
              <Effective {...eff.developerHourCost} />
              <p className="policy-help">
                Fully-loaded hourly cost, used to price the time a flaky failure interrupts. Set it
                to 0 to report CI spend only.
              </p>
              <EnvNote field="developerHourCost" source={eff.developerHourCost.source} />
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="investigationMinutes">{POLICY_LABELS.investigationMinutes}</label>
                <FormInput
                  id="investigationMinutes"
                  name="investigationMinutes"
                  type="number"
                  step="1"
                  min="0"
                  placeholder={`${POLICY_DEFAULTS.investigationMinutes} (default)`}
                  defaultValue={numberValue('investigationMinutes')}
                />
              </div>
              <Effective {...eff.investigationMinutes} />
              <p className="policy-help">
                How long someone loses to a red build that turns out to mean nothing. This is the
                one assumption in the cost figure that is not measured, which is why it is yours to
                set rather than ours to guess.
              </p>
              <EnvNote field="investigationMinutes" source={eff.investigationMinutes.source} />
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="trackerEnabled">{POLICY_LABELS.trackerEnabled}</label>
                <FormSelect
                  id="trackerEnabled"
                  name="trackerEnabled"
                  defaultValue={tristateValue('trackerEnabled')}
                >
                  <option value="inherit">Default (off)</option>
                  <option value="on">On</option>
                  <option value="off">Off</option>
                </FormSelect>
              </div>
              <Effective {...eff.trackerEnabled} />
              <p className="policy-help">
                Opens one issue per test that stays flaky, keeps it updated, and closes it when the
                test recovers. Needs a repository on the project and{' '}
                <span className="mono">FLAKEMETRY_TRACKER_TOKEN</span> on the instance — without
                both it stays inert rather than half-filing anything.
              </p>
              <EnvNote field="trackerEnabled" source={eff.trackerEnabled.source} />
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="trackerAfterDays">{POLICY_LABELS.trackerAfterDays}</label>
                <FormInput
                  id="trackerAfterDays"
                  name="trackerAfterDays"
                  type="number"
                  step="1"
                  min="1"
                  placeholder={`${POLICY_DEFAULTS.trackerAfterDays} (default)`}
                  defaultValue={numberValue('trackerAfterDays')}
                />
              </div>
              <Effective {...eff.trackerAfterDays} />
              <p className="policy-help">
                How long a test must stay flaky before it earns a ticket. Measured from the start of
                the current flaky spell, so a test that recovers and flakes again starts over.
              </p>
              <EnvNote field="trackerAfterDays" source={eff.trackerAfterDays.source} />
            </div>

            <div className="policy-field">
              <div>
                <label htmlFor="trackerRecoveryDays">{POLICY_LABELS.trackerRecoveryDays}</label>
                <FormInput
                  id="trackerRecoveryDays"
                  name="trackerRecoveryDays"
                  type="number"
                  step="1"
                  min="1"
                  placeholder={`${POLICY_DEFAULTS.trackerRecoveryDays} (default)`}
                  defaultValue={numberValue('trackerRecoveryDays')}
                />
              </div>
              <Effective {...eff.trackerRecoveryDays} />
              <p className="policy-help">
                How long it must stay stable before the issue closes. A re-flaking test reopens the
                same issue rather than getting a new one.
              </p>
              <EnvNote field="trackerRecoveryDays" source={eff.trackerRecoveryDays.source} />
            </div>

            {canEdit ? (
              <button className="btn" type="submit" style={{ marginTop: '1.25rem' }}>
                Save policy
              </button>
            ) : null}
          </fieldset>
        </ActionForm>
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
                  <td className="muted nowrap">{formatWhen(change.createdAt)}</td>
                  <td>{POLICY_LABELS[change.field as PolicyField] ?? change.field}</td>
                  <td className="mono name">
                    {change.oldValue ?? 'default'} → {change.newValue ?? 'default'}
                  </td>
                  <td className="muted name">{change.actor ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  )
}
