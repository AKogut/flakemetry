import { test } from '@playwright/test'

throw new Error('sentinel-load')

test('never runs', () => {})
