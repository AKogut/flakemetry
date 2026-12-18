import { expect, test } from '../support/fixtures'

const SETTINGS = [
  { page: 'policy', heading: 'Policy', says: 'You have read-only access.' },
  { page: 'tokens', heading: 'Ingest tokens', says: 'You have read-only access.' },
  { page: 'notifications', heading: 'Notifications', says: 'You have read-only access.' },
  { page: 'badges', heading: 'Badges', says: 'Badges' },
  { page: 'members', heading: 'Members', says: 'Owners and admins manage' },
  { page: 'teams', heading: 'Teams', says: 'A team groups people in the' },
  { page: 'data', heading: 'Data', says: 'Only the workspace owner can delete a project.' },
] as const

for (const role of ['member', 'viewer'] as const) {
  for (const { page: name, heading, says } of SETTINGS) {
    test(`the ${name} settings give a ${role} nothing to submit`, async ({
      memberPage,
      viewerPage,
      seeded,
    }) => {
      const page = role === 'member' ? memberPage : viewerPage
      await page.goto(`${seeded.project}/settings/${name}`)
      const main = page.getByRole('main')

      await expect(main.getByRole('heading', { level: 1, name: heading })).toBeVisible()
      await expect(main).toContainText(says)
      await expect(main.getByRole('button')).toHaveCount(0)
    })
  }
}

test('a viewer reads the root-cause analysis without being asked for feedback', async ({
  memberPage,
  viewerPage,
  seeded,
}) => {
  await memberPage.goto(seeded.tests.regression.path)
  await expect(memberPage.getByRole('button', { name: 'Not helpful' })).toBeVisible()

  await viewerPage.goto(seeded.tests.regression.path)
  await expect(viewerPage.getByText('Root cause analysis')).toBeVisible()
  await expect(viewerPage.getByRole('button', { name: 'Not helpful' })).toHaveCount(0)
})
