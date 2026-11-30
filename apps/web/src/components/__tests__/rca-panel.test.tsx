import type { RcaGetResult } from '@flakemetry/contracts'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import { RcaPanel } from '../rca-panel'

vi.mock('@/lib/actions/rca', () => ({ submitRcaFeedback: async () => undefined }))

const report: NonNullable<RcaGetResult> = {
  id: '55555555-5555-4555-8555-555555555555',
  projectId: '11111111-1111-4111-8111-111111111111',
  executionId: '44444444-4444-4444-8444-444444444444',
  signatureId: '66666666-6666-4666-8666-666666666666',
  summary: 'The cart total is read before the price service answers',
  likelyCause: 'A race between the cart and the price service',
  suggestedAction: 'Wait for the price response before reading the total',
  confidence: 0.7,
  similarPast: [],
  llmModel: 'claude-test',
  tokenCost: 120,
  createdAt: new Date('2026-11-03T14:31:00Z'),
}

describe('RcaPanel', () => {
  it('says which failure the analysis was written for when it was another one', () => {
    const markup = renderToStaticMarkup(
      <RcaPanel
        report={report}
        occurrence={{
          writtenFor: {
            executionId: report.executionId,
            testIdentityId: '22222222-2222-4222-8222-222222222222',
            testTitle: 'adds an item to the cart',
            startedAt: new Date('2026-11-03T14:30:00Z'),
            reachable: true,
          },
          shown: {
            testIdentityId: '22222222-2222-4222-8222-222222222222',
            startedAt: new Date('2026-11-20T09:00:00Z'),
          },
          projectId: report.projectId,
        }}
      />,
    )

    expect(markup).toContain('Written for an earlier failure with the same error')
    expect(markup).toContain(`?execution=${report.executionId}`)
    expect(markup).toContain(report.summary)
  })

  it('says nothing about another failure when the analysis is for this one', () => {
    const markup = renderToStaticMarkup(<RcaPanel report={report} occurrence={null} />)

    expect(markup).toContain(report.summary)
    expect(markup).not.toContain('Written for')
  })
})
