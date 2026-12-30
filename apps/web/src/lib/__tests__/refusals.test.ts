import { createPrismaClient } from '@flakemetry/db'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  grantProjectAccess,
  revokeProjectAccess,
  setProjectPublic,
  setProjectRestricted,
} from '../actions/access'
import { disableBadges, rotateBadgeToken } from '../actions/badges'
import { requestProjectErasure, requestWorkspaceErasure } from '../actions/erasure'
import { mergeTestIdentity, splitTestIdentity, unmergeTestIdentity } from '../actions/identity'
import {
  cancelInvitation,
  inviteMember,
  removeMemberFromWorkspace,
  updateMemberRole,
} from '../actions/members'
import {
  createNotificationChannel,
  deleteNotificationChannel,
  testNotificationChannel,
} from '../actions/notifications'
import { updateProjectPolicy, updateProjectRepository } from '../actions/policy'
import { createProject, createWorkspace } from '../actions/projects'
import { setTestQuarantine } from '../actions/quarantine'
import { submitRcaFeedback, updateClusterKnownIssue } from '../actions/rca'
import {
  addWorkspaceTeamMember,
  createWorkspaceTeam,
  deleteWorkspaceTeam,
  removeWorkspaceTeamMember,
  updateWorkspaceTeam,
} from '../actions/teams'
import { createIngestToken, revokeIngestToken } from '../actions/tokens'
import type { FormState } from '../form-state'

const signedIn = vi.hoisted(() => ({ id: '' }))

vi.mock('../session', () => ({
  requireUser: async () => ({ id: signedIn.id, name: null, email: null, image: null }),
}))
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }))
const request = vi.hoisted(() => ({ headers: {} as Record<string, string> }))

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: 'localhost:3000', ...request.headers }),
}))

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()
const NOBODY = '99999999-9999-4999-8999-999999999999'

type Role = 'owner' | 'admin' | 'member' | 'viewer'

const people = {} as Record<Role, string>
let orgId = ''
let projectId = ''

const form = (fields: Record<string, string>): FormData => {
  const data = new FormData()
  data.set('projectId', projectId)
  for (const [name, value] of Object.entries(fields)) data.set(name, value)
  return data
}

type Refusable = (previous: FormState, formData: FormData) => Promise<FormState>

const asRefusable =
  (action: (formData: FormData) => Promise<void>): Refusable =>
  async (_previous, formData) => {
    await action(formData)
    return null
  }

const expectRefusal = async (
  action: Refusable,
  fields: Record<string, string>,
  error: string | RegExp,
): Promise<void> => {
  const state = await action(null, form(fields))
  expect(state?.error).toMatch(error)
  for (const [name, value] of Object.entries(fields)) expect(state?.values[name]).toEqual([value])
}

const FORBIDDEN_TO_MEMBERS: Record<string, [Refusable, Record<string, string>]> = {
  setProjectRestricted: [asRefusable(setProjectRestricted), { restricted: 'on' }],
  setProjectPublic: [setProjectPublic, { public: 'on' }],
  grantProjectAccess: [grantProjectAccess, { role: 'viewer', userId: NOBODY }],
  'grantProjectAccess to a team': [grantProjectAccess, { role: 'viewer', teamId: NOBODY }],
  revokeProjectAccess: [asRefusable(revokeProjectAccess), { userId: NOBODY }],
  rotateBadgeToken: [asRefusable(rotateBadgeToken), {}],
  disableBadges: [asRefusable(disableBadges), {}],
  requestProjectErasure: [requestProjectErasure, { confirm: 'web' }],
  requestWorkspaceErasure: [requestWorkspaceErasure, { confirm: 'refusals' }],
  splitTestIdentity: [splitTestIdentity, { testId: NOBODY }],
  mergeTestIdentity: [mergeTestIdentity, { testId: NOBODY }],
  unmergeTestIdentity: [unmergeTestIdentity, { testId: NOBODY }],
  inviteMember: [
    async (_previous, formData) =>
      (await inviteMember({ link: null, refusal: null }, formData)).refusal,
    { email: 'a@example.com', role: 'viewer' },
  ],
  cancelInvitation: [cancelInvitation, { invitationId: NOBODY }],
  createNotificationChannel: [
    createNotificationChannel,
    { kind: 'slack', target: 'https://hooks.example.com/x' },
  ],
  deleteNotificationChannel: [asRefusable(deleteNotificationChannel), { channelId: NOBODY }],
  testNotificationChannel: [testNotificationChannel, { channelId: NOBODY }],
  updateProjectPolicy: [updateProjectPolicy, { minSamples: '9' }],
  updateProjectRepository: [updateProjectRepository, { repository: 'acme/web' }],
  setTestQuarantine: [asRefusable(setTestQuarantine), { testId: NOBODY, decision: 'auto' }],
  updateClusterKnownIssue: [asRefusable(updateClusterKnownIssue), { clusterId: NOBODY }],
  createWorkspaceTeam: [createWorkspaceTeam, { name: 'QA' }],
  updateWorkspaceTeam: [updateWorkspaceTeam, { name: 'QA', teamId: NOBODY }],
  deleteWorkspaceTeam: [asRefusable(deleteWorkspaceTeam), { teamId: NOBODY }],
  addWorkspaceTeamMember: [addWorkspaceTeamMember, { teamId: NOBODY, userId: NOBODY }],
  removeWorkspaceTeamMember: [
    asRefusable(removeWorkspaceTeamMember),
    { teamId: NOBODY, userId: NOBODY },
  ],
  createIngestToken: [
    asRefusable(async (formData) => {
      await createIngestToken({ token: null, refusal: null }, formData)
    }),
    { name: 'ci' },
  ],
  revokeIngestToken: [asRefusable(revokeIngestToken), { tokenId: NOBODY }],
}

describe.skipIf(!hasDb)('what the actions refuse', () => {
  beforeEach(async () => {
    await prisma.org.deleteMany()
    await prisma.user.deleteMany()
    for (const role of ['owner', 'admin', 'member', 'viewer'] as const) {
      const user = await prisma.user.create({ data: { name: role } })
      people[role] = user.id
    }
    const org = await prisma.org.create({
      data: {
        name: 'Refusals',
        slug: 'refusals',
        memberships: {
          create: Object.entries(people).map(([role, userId]) => ({ role: role as Role, userId })),
        },
        projects: { create: { name: 'Web', slug: 'web' } },
      },
      select: { id: true, projects: { select: { id: true } } },
    })
    orgId = org.id
    projectId = org.projects[0]!.id
    signedIn.id = people.owner
  })

  afterAll(async () => {
    await prisma.org.deleteMany()
    await prisma.user.deleteMany()
    await prisma.$disconnect()
  })

  describe.each(['member', 'viewer'] as const)('from a %s', (role) => {
    it.each(Object.entries(FORBIDDEN_TO_MEMBERS))('%s', async (_name, [action, fields]) => {
      signedIn.id = people[role]
      const before = await prisma.project.findUniqueOrThrow({ where: { id: projectId } })

      await expect(action(null, form(fields))).rejects.toThrow(/^(only|that|viewers)/)

      expect(await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).toEqual(before)
      expect(await prisma.auditEvent.count({ where: { orgId } })).toBe(0)
    })

    it.each([
      ['a role', updateMemberRole, { role: 'owner' }],
      ['a removal', removeMemberFromWorkspace, {}],
    ] as [string, Refusable, Record<string, string>][])('%s', async (_name, action, fields) => {
      signedIn.id = people[role]
      await expect(action(null, form({ ...fields, userId: people.admin }))).rejects.toThrow('only')
      expect(await prisma.membership.count({ where: { orgId } })).toBe(4)
    })

    it('another project', async () => {
      signedIn.id = people[role]
      await expect(createProject(null, form({ orgId, projectName: 'Mine' }))).rejects.toThrow(
        'only',
      )
      expect(await prisma.project.count({ where: { orgId } })).toBe(1)
    })
  })

  it('refuses the feedback of a viewer', async () => {
    signedIn.id = people.viewer
    await expect(
      submitRcaFeedback(form({ testId: NOBODY, reportId: NOBODY, verdict: 'helpful' })),
    ).rejects.toThrow('viewers cannot leave feedback')
  })

  it('refuses an admin what only an owner may do', async () => {
    signedIn.id = people.admin
    await expect(
      inviteMember({ link: null, refusal: null }, form({ email: 'a@example.com', role: 'admin' })),
    ).rejects.toThrow('only the workspace owner')
    await expect(
      updateMemberRole(null, form({ userId: people.member, role: 'viewer' })),
    ).rejects.toThrow('only the workspace owner')
    await expect(requestProjectErasure(null, form({ confirm: 'web' }))).rejects.toThrow(
      'only the workspace owner',
    )
  })

  it.each([
    [{ kind: 'slack', target: 'http://hooks.example.com/x' }, /https/],
    [{ kind: 'discord', target: 'https://10.0.0.4/hook' }, /private network/],
    [{ kind: 'teams', target: 'http://hooks.example.com/x' }, /https/],
    [{ kind: 'webhook', target: 'hooks.example.com/x' }, /https/],
    [{ kind: 'email', target: 'https://hooks.example.com/x' }, /email channel needs an address/],
    [
      { kind: 'slack', target: `https://hooks.example.com/${'x'.repeat(4_096)}` },
      /longer than 4096/,
    ],
    [{ kind: 'pager', target: 'https://hooks.example.com/x' }, /what kind of channel/],
  ] as [Record<string, string>, RegExp][])('hands the channel %j back', async (fields, error) => {
    await expectRefusal(createNotificationChannel, fields, error)
    expect(await prisma.notificationChannel.count({ where: { projectId } })).toBe(0)
  })

  it('adds a teams channel with its address as it was pasted', async () => {
    const target =
      'https://default0.00.environment.api.powerplatform.com:443/powerautomate/automations/direct/cu/20/workflows/0/triggers/manual/paths/invoke?api-version=1&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0&sig=a-b_c'

    expect(
      await createNotificationChannel(null, form({ kind: 'teams', target: ` ${target} ` })),
    ).toBeNull()
    expect(
      await prisma.notificationChannel.findMany({
        where: { projectId },
        select: { kind: true, target: true, secret: true },
      }),
    ).toEqual([{ kind: 'teams', target, secret: null }])
  })

  describe('a test of a channel', () => {
    const addChannel = (project: string) =>
      prisma.notificationChannel.create({
        data: { orgId, projectId: project, kind: 'discord', target: 'https://hooks.example.com/x' },
        select: { id: true },
      })
    const requestsOf = async (id: string) => {
      const { testState, testRequestedAt } = await prisma.notificationChannel.findUniqueOrThrow({
        where: { id },
      })
      return { testState, isRequested: testRequestedAt !== null }
    }
    const NOT_ASKED = { testState: null, isRequested: false }

    beforeEach(() => {
      request.headers = { 'next-action': 'from-a-script' }
    })

    afterEach(() => {
      request.headers = {}
    })

    it.each(['owner', 'admin'] as const)('is asked for by an %s, and recorded', async (role) => {
      signedIn.id = people[role]
      const { id } = await addChannel(projectId)

      expect(await testNotificationChannel(null, form({ channelId: id }))).toBeNull()

      expect(await requestsOf(id)).toEqual({ testState: 'pending', isRequested: true })
      expect(
        await prisma.auditEvent.findMany({
          where: { orgId },
          select: { projectId: true, actorId: true, action: true, target: true, details: true },
        }),
      ).toEqual([
        {
          projectId,
          actorId: people[role],
          action: 'channel.tested',
          target: 'discord',
          details: { channel: id },
        },
      ])
    })

    it.each(['member', 'viewer'] as const)('is not for a %s', async (role) => {
      signedIn.id = people[role]
      const { id } = await addChannel(projectId)

      await expect(testNotificationChannel(null, form({ channelId: id }))).rejects.toThrow(
        'only owners and admins',
      )

      expect(await requestsOf(id)).toEqual(NOT_ASKED)
      expect(await prisma.auditEvent.count({ where: { orgId } })).toBe(0)
    })

    it('waits ten seconds before the next one', async () => {
      const { id } = await addChannel(projectId)
      await testNotificationChannel(null, form({ channelId: id }))

      await expectRefusal(testNotificationChannel, { channelId: id }, /^Wait 10 seconds/)

      expect(await prisma.auditEvent.count({ where: { orgId } })).toBe(1)
    })

    it('needs a channel of the project it is asked for', async () => {
      const other = await prisma.project.create({ data: { orgId, name: 'Other', slug: 'other' } })
      const { id } = await addChannel(other.id)

      for (const channelId of [id, NOBODY, 'not-an-id']) {
        await expectRefusal(testNotificationChannel, { channelId }, /no longer in the project/)
      }

      expect(await requestsOf(id)).toEqual(NOT_ASKED)
      expect(await prisma.auditEvent.count({ where: { orgId } })).toBe(0)
    })

    it('leads a browser without scripts to a page it can reload', async () => {
      request.headers = {}
      const { id } = await addChannel(projectId)

      await expect(testNotificationChannel(null, form({ channelId: id }))).rejects.toMatchObject({
        digest: expect.stringContaining(`/projects/${projectId}/settings/notifications`),
      })

      expect(await requestsOf(id)).toEqual({ testState: 'pending', isRequested: true })
    })
  })

  it('hands a policy back instead of clearing what cannot be read', async () => {
    await expect(updateProjectPolicy(null, form({ minSamples: '9' }))).rejects.toThrow(
      'NEXT_REDIRECT',
    )

    await expectRefusal(
      updateProjectPolicy,
      { minSamples: 'nine', trackerAfterDays: '99999999999', flakyThreshold: '0.5' },
      /^Minimum samples has to be a whole number\. .*Days flaky before opening an issue cannot/,
    )

    expect(
      await prisma.projectPolicy.findUnique({
        where: { projectId },
        select: { minSamples: true, flakyThreshold: true },
      }),
    ).toEqual({ minSamples: 9, flakyThreshold: null })
  })

  it('hands back a repository, a confirmation and a name', async () => {
    await expectRefusal(updateProjectRepository, { repository: 'web' }, /owner\/name/)
    await expectRefusal(requestProjectErasure, { confirm: 'Web' }, /Type web to confirm/)
    await expectRefusal(requestWorkspaceErasure, { confirm: 'web' }, /Type refusals to confirm/)
    await expectRefusal(createProject, { orgId, projectName: ' ' }, /needs a name/)
    await expectRefusal(createWorkspace, { orgName: 'Acme', projectName: ' ' }, /need a name/)
    expect(await prisma.dataRequest.count({ where: { orgId } })).toBe(0)
    expect(await prisma.org.count()).toBe(1)
  })

  it.each([
    ['project', requestProjectErasure, 'web'],
    ['workspace', requestWorkspaceErasure, 'refusals'],
  ] as const)('asks to delete a %s once', async (subject, action, confirm) => {
    await expect(action(null, form({ confirm }))).rejects.toThrow('NEXT_REDIRECT')

    await expectRefusal(action, { confirm }, `A deletion is already queued for this ${subject}.`)

    expect(await prisma.dataRequest.count({ where: { orgId } })).toBe(1)
    expect(await prisma.auditEvent.count({ where: { orgId } })).toBe(1)
  })

  it('asks for another name when every address made from it is taken', async () => {
    await prisma.project.createMany({
      data: Array.from({ length: 49 }, (_, index) => ({
        orgId,
        name: 'Web',
        slug: `web-${index + 1}`,
      })),
    })
    await expectRefusal(createProject, { orgId, projectName: 'Web' }, /Choose another name/)
  })

  it('keeps the last owner and says what to do first', async () => {
    const self = { userId: people.owner }
    await expectRefusal(updateMemberRole, { ...self, role: 'admin' }, /at least one owner/)
    await expectRefusal(removeMemberFromWorkspace, self, /Make somebody else an owner first/)
    await expectRefusal(updateMemberRole, { userId: NOBODY, role: 'admin' }, /no longer in this/)
    await expectRefusal(removeMemberFromWorkspace, { userId: NOBODY }, /no longer in this/)
    expect(await prisma.membership.count({ where: { orgId, role: 'owner' } })).toBe(1)
  })

  it('keeps the link of the last invitation when the next one is refused', async () => {
    const first = await inviteMember(
      { link: null, refusal: null },
      form({ email: 'a@example.com', role: 'viewer' }),
    )
    expect(first).toMatchObject({ link: expect.stringContaining('/invite/fmk_'), refusal: null })

    const second = await inviteMember(first, form({ email: 'a@localhost', role: 'viewer' }))
    expect(second.link).toBe(first.link)
    expect(second.refusal).toMatchObject({
      error: expect.stringContaining('email address'),
      values: { email: ['a@localhost'], role: ['viewer'] },
    })
    expect(await prisma.invitation.count({ where: { orgId } })).toBe(1)
  })

  it('says that an invitation was used meanwhile, and records no cancelling', async () => {
    const invitation = await prisma.invitation.create({
      data: {
        orgId,
        email: 'a@example.com',
        role: 'viewer',
        tokenHash: 'used',
        invitedBy: people.owner,
        expiresAt: new Date(Date.now() + 60_000),
      },
    })
    const cancel = { invitationId: invitation.id }
    await prisma.invitation.update({
      where: { id: invitation.id },
      data: { acceptedAt: new Date() },
    })

    await expectRefusal(cancelInvitation, cancel, /no longer pending/)
    expect(await prisma.auditEvent.count({ where: { orgId } })).toBe(0)

    await prisma.invitation.update({ where: { id: invitation.id }, data: { acceptedAt: null } })
    expect(await cancelInvitation(null, form(cancel))).toBeNull()
    expect(await prisma.auditEvent.count({ where: { orgId } })).toBe(1)
  })

  it('records nothing about a test or a failure that is not in the project', async () => {
    await expect(
      setTestQuarantine(form({ testId: NOBODY, decision: 'quarantined' })),
    ).rejects.toThrow('NEXT_REDIRECT')
    await updateClusterKnownIssue(form({ clusterId: NOBODY, knownIssueRef: 'JIRA-1' }))

    expect(await prisma.auditEvent.count({ where: { orgId } })).toBe(0)
  })

  it('records a quarantine and a known issue that were saved', async () => {
    const tenant = { orgId, projectId }
    const test = await prisma.testIdentity.create({
      data: { ...tenant, fingerprint: 'x', filePath: 'a.spec.ts', suite: 'a', title: 'x' },
    })
    const cluster = await prisma.errorCluster.create({ data: { ...tenant, label: 'x' } })

    await expect(
      setTestQuarantine(form({ testId: test.id, decision: 'quarantined' })),
    ).rejects.toThrow('NEXT_REDIRECT')
    await updateClusterKnownIssue(form({ clusterId: cluster.id, knownIssueRef: 'JIRA-1' }))

    const events = await prisma.auditEvent.findMany({ where: { orgId }, select: { action: true } })
    expect(events.map(({ action }) => action).sort()).toEqual([
      'cluster.known_issue_set',
      'test.quarantine_set',
    ])
  })

  it('hands back an access that cannot be granted', async () => {
    const viewer = { role: 'viewer' }
    await expectRefusal(grantProjectAccess, { ...viewer, userId: NOBODY }, /person is no longer/)
    await expectRefusal(grantProjectAccess, { ...viewer, teamId: NOBODY }, /team is no longer/)
    await expectRefusal(grantProjectAccess, { ...viewer, userId: people.admin }, /already open/)
    await expectRefusal(grantProjectAccess, { role: 'owner', userId: people.member }, /or viewer/)
    expect(await prisma.projectGrant.count({ where: { projectId } })).toBe(0)

    await prisma.project.update({ where: { id: projectId }, data: { restricted: true } })
    await expectRefusal(setProjectPublic, { public: 'on' }, /restricted project cannot be public/)
  })

  it('hands back a team and the people for it', async () => {
    const create = (name: string, handle = '') =>
      createWorkspaceTeam(null, form({ name, handle })).then((state) => state?.error ?? null)
    expect(await create('QA', '@acme/qa')).toBeNull()
    expect(await create('!!!')).toMatch(/needs a name/)
    expect(await create('x'.repeat(81))).toMatch(/80 characters/)
    expect(await create('Web', 'no team')).toMatch(/@org\/team/)
    expect(await create('QA')).toMatch(/name already exists/)
    expect(await create('Web', '@acme/qa')).toMatch(/already uses/)

    const team = await prisma.team.findFirstOrThrow({ where: { orgId } })
    const teamId = team.id
    await expectRefusal(updateWorkspaceTeam, { teamId, name: ' ', handle: '' }, /needs a name/)
    await expectRefusal(updateWorkspaceTeam, { teamId: NOBODY, name: 'Web' }, /no longer in this/)
    await expectRefusal(addWorkspaceTeamMember, { teamId, userId: NOBODY }, /person is no longer/)
    await expectRefusal(addWorkspaceTeamMember, { teamId: NOBODY, userId: NOBODY }, /team is no/)
    expect(await prisma.team.count({ where: { orgId } })).toBe(1)
  })

  it('hands back a split, a merge and an undo that cannot be done', async () => {
    const test = { testId: NOBODY, sourceId: people.owner }
    for (const action of [splitTestIdentity, mergeTestIdentity, unmergeTestIdentity]) {
      await expectRefusal(action, test, /^Nothing changed: .+\.$/)
    }
    await expectRefusal(mergeTestIdentity, { ...test, sourceId: '' }, /^Choose the test/)
  })
})
