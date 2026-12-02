import { expect, it } from 'vitest'
import {
  parseAntigravityUsageEnvelope,
  parseAntigravityUsageStdout,
  readAntigravityErrorEnvelope,
  stdoutShowsModelTurn
} from './antigravity-usage-response'

const GEMINI_WEEKLY_RESET = Date.parse('2026-12-08T09:02:37Z')
const GEMINI_5H_RESET = Date.parse('2026-12-02T16:12:19Z')

it('parses multi-group agy /usage envelopes and drops epoch/zero sentinel reset timestamps', () => {
  const envelope = {
    conversation_id: '',
    status: 'SUCCESS',
    num_turns: 0,
    command: {
      name: 'usage',
      data: {
        description: 'Within each group, models share a weekly limit and a 5-hour limit.',
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              {
                id: 'gemini-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                remaining_fraction: 0.8319,
                reset_time: '2026-12-08T09:02:37Z'
              },
              {
                id: 'gemini-5h',
                name: 'Five Hour Limit Remaining',
                window: '5h',
                remaining_fraction: 0.9899,
                reset_time: '2026-12-02T16:12:19Z'
              }
            ]
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              {
                id: '3p-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                remaining_fraction: 1,
                reset_time: '1970-01-01T00:00:00Z'
              },
              {
                id: '3p-5h',
                name: 'Five Hour Limit Remaining',
                window: '5h',
                remaining_fraction: 1,
                reset_time: '0001-01-01T00:00:00Z'
              },
              {
                id: '3p-disabled',
                name: 'Disabled Limit',
                window: 'weekly',
                remaining_fraction: 0,
                reset_time: '2026-12-08T09:02:37Z',
                disabled: true
              }
            ]
          }
        ]
      }
    }
  }

  const reading = parseAntigravityUsageStdout(`startup log\n${JSON.stringify(envelope)}\n`)
  expect(reading).toEqual({
    weekly: {
      usedPercent: 17,
      windowMinutes: 10_080,
      resetsAt: GEMINI_WEEKLY_RESET,
      resetDescription: null
    },
    session: {
      usedPercent: 1,
      windowMinutes: 300,
      resetsAt: GEMINI_5H_RESET,
      resetDescription: null
    },
    buckets: [
      {
        id: 'gemini-weekly',
        name: 'Gemini Models · Weekly',
        group: 'Gemini Models',
        windowName: 'Weekly Limit Remaining',
        usedPercent: 17,
        windowMinutes: 10_080,
        resetsAt: GEMINI_WEEKLY_RESET,
        resetDescription: null
      },
      {
        id: 'gemini-5h',
        name: 'Gemini Models · Five Hour',
        group: 'Gemini Models',
        windowName: 'Five Hour Limit Remaining',
        usedPercent: 1,
        windowMinutes: 300,
        resetsAt: GEMINI_5H_RESET,
        resetDescription: null
      },
      {
        id: '3p-weekly',
        name: 'Claude and GPT models · Weekly',
        group: 'Claude and GPT models',
        windowName: 'Weekly Limit Remaining',
        usedPercent: 0,
        windowMinutes: 10_080,
        resetsAt: null,
        resetDescription: null
      },
      {
        id: '3p-5h',
        name: 'Claude and GPT models · Five Hour',
        group: 'Claude and GPT models',
        windowName: 'Five Hour Limit Remaining',
        usedPercent: 0,
        windowMinutes: 300,
        resetsAt: null,
        resetDescription: null
      }
    ],
    description: 'Within each group, models share a weekly limit and a 5-hour limit.'
  })
})

it('prefers a real reset timestamp when equally constrained buckets tie on usage', () => {
  const reading = parseAntigravityUsageEnvelope({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Claude and GPT models',
            buckets: [
              {
                id: '3p-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                remaining_fraction: 1,
                reset_time: '1970-01-01T00:00:00Z'
              }
            ]
          },
          {
            name: 'Gemini Models',
            buckets: [
              {
                id: 'gemini-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                remaining_fraction: 1,
                reset_time: '2026-12-08T09:02:37Z'
              }
            ]
          }
        ]
      }
    }
  })

  expect(reading?.weekly).toEqual({
    usedPercent: 0,
    windowMinutes: 10_080,
    resetsAt: GEMINI_WEEKLY_RESET,
    resetDescription: null
  })
  expect(reading?.buckets.map((bucket) => bucket.name)).toEqual([
    'Claude and GPT models',
    'Gemini Models'
  ])
})

it('extracts error envelopes and detects billed model turns on unsupported /usage', () => {
  const errorLine = JSON.stringify({ status: 'ERROR', error: 'quota backend unavailable' })
  expect(parseAntigravityUsageStdout(errorLine)).toBeNull()
  expect(readAntigravityErrorEnvelope(errorLine)).toBe('quota backend unavailable')

  const modelTurnLine = JSON.stringify({
    status: 'SUCCESS',
    conversation_id: 'conv-1',
    num_turns: 1,
    response: 'Here is how usage works'
  })
  expect(parseAntigravityUsageStdout(modelTurnLine)).toBeNull()
  expect(stdoutShowsModelTurn(modelTurnLine)).toBe(true)
})
