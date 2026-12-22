// Unit checks of the pane's figures. No engine:
//   node --test mod/test/view.unit.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { daysToReset, percentLeft, perDay } from '../hooks/view.ts'

const kst = s => Date.parse(`${s}+09:00`)

test('days to the reset count to the next 1st on Korean time', () => {
  assert.equal(daysToReset(kst('2026-12-22T18:00:00')), 10)
  assert.equal(daysToReset(kst('2026-12-31T23:59:59')), 1)
  assert.equal(daysToReset(kst('2027-01-01T00:00:00')), 31)
  assert.equal(daysToReset(kst('2027-02-01T00:00:00')), 28)
})

test('percent stays within 0 to 100, and a little left is not 0', () => {
  assert.equal(percentLeft(5120), 64)
  assert.equal(percentLeft(8000), 100)
  assert.equal(percentLeft(9000), 100)
  assert.equal(percentLeft(3), 1)
  assert.equal(percentLeft(0), 0)
  assert.equal(percentLeft(-5), 0)
})

test('per day spreads the balance over the days left', () => {
  assert.equal(perDay(5120, kst('2026-12-22T18:00:00')), 512)
  assert.equal(perDay(700, kst('2026-12-31T12:00:00')), 700)
  assert.equal(perDay(-5, kst('2026-12-31T12:00:00')), 0)
})
