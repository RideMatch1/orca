// @ts-nocheck -- throwaway proof harness for the fork CI (Fabrik#360); never part of an upstream PR.
// One bot with its Home Chat and one finished chat, both driven by the repo's Claude stub. `orca agent close`
// runs against this isolated instance as the host owner; the tab strip is captured before and after.
import { execFile } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { test } from './desktop/electron-fixtures/orca-app'
import { expect } from '@stablyai/playwright-test'
import { waitForSessionReady } from './desktop/renderer-probes/store'

const run = promisify(execFile)
const OUT = path.join(process.cwd(), 'i657-proof-out')

async function cli(userDataDir: string, args: string[]) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith('ORCA_') || key === 'ORCA_BACKGROUND_LAUNCH'
    )
  )
  env.ORCA_USER_DATA_PATH = userDataDir
  try {
    const { stdout } = await run(
      process.execPath,
      [path.join(process.cwd(), 'out', 'cli', 'index.js'), ...args],
      {
        env,
        timeout: 60_000
      }
    )
    return stdout
  } catch (error) {
    return `EXIT ${String(error.code)}\n${String(error.stdout ?? '')}\n${String(error.stderr ?? '')}`
  }
}

test('agent close hides the finished bot chat and keeps Home @headful', async ({
  orcaPage,
  electronApp
}) => {
  test.setTimeout(900_000)
  mkdirSync(OUT, { recursive: true })
  const userDataDir = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  await waitForSessionReady(orcaPage)

  // Claude stub as the bot's provider.
  const { writeClaudeStub, pointClaudeAtStub } =
    await import('../../config/scripts/performance/fleet-gate/fleet-gate-launch-burst.mjs')
  const stubDir = path.join(os.tmpdir(), `i657-stub-${Date.now()}`)
  const { command } = writeClaudeStub(stubDir, process.cwd())
  await pointClaudeAtStub(orcaPage, command)
  // The idle sweep (every 5 min) stops a finished chat's provider after this window; until then it is provider_running.
  await orcaPage.evaluate(() =>
    window.__store.getState().updateSettings({ nativeChatIdleStopMinutes: 0.5 })
  )

  const made = await orcaPage.evaluate(async () => {
    const created = await window.api.runtime.call({
      method: 'bots.create',
      params: { name: 'Proof Bot', agent: 'claude' }
    })
    const bot = created.result?.bot
    const home = await window.api.runtime.call({
      method: 'bots.chat.open',
      params: { botId: bot.id }
    })
    return { bot, home: home.result, created: created.ok, homeOk: home.ok }
  })
  writeFileSync(path.join(OUT, 'setup-bot.json'), JSON.stringify(made, null, 2))
  const folderId = made.bot.folderWorkspaceId

  // A second chat in the bot's home workspace; the stub finishes its turn in about half a second.
  const second = await orcaPage.evaluate(
    async ({ selector }) => {
      const canon = (value) =>
        value === null || typeof value !== 'object'
          ? JSON.stringify(value ?? null)
          : Array.isArray(value)
            ? `[${value.map(canon).join(',')}]`
            : `{${Object.entries(value)
                .filter(([, entry]) => entry !== undefined)
                .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
                .map(([key, entry]) => `${JSON.stringify(key)}:${canon(entry)}`)
                .join(',')}}`
      const sha = async (value) =>
        [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))]
          .map((byte) => byte.toString(16).padStart(2, '0'))
          .join('')
      const sessionId = crypto.randomUUID()
      const firstMessage = {
        clientMessageId: crypto.randomUUID(),
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'Finished chat of the proof bot' }]
        }
      }
      const fields = { worktree: selector, agent: 'claude', firstMessage }
      const params = {
        envelope: {
          sessionId,
          clientOperationId: `${Date.now()}-${crypto.randomUUID().replaceAll('-', '')}`,
          expectedRuntimeFence: null,
          payloadFingerprint: await sha(canon({ method: 'agentSession.create', sessionId, fields }))
        },
        ...fields
      }
      const reply = await window.api.runtime.call({ method: 'agentSession.create', params })
      return { sessionId, reply: JSON.stringify(reply).slice(0, 600) }
    },
    { selector: `id:folder:${folderId}` }
  )
  writeFileSync(path.join(OUT, 'setup-second-chat.json'), JSON.stringify(second, null, 2))

  // Show the bot's workspace with Home selected; the finished chat stays unselected.
  await orcaPage.evaluate((id) => window.__store.getState().setActiveFolderWorkspace(id), folderId)
  await orcaPage.waitForTimeout(2_000)
  const tabs = async () =>
    orcaPage.evaluate(() =>
      [...document.querySelectorAll('[data-testid="sortable-tab"]')].map((el) => ({
        title: el.getAttribute('data-tab-title'),
        active: el.getAttribute('data-active')
      }))
    )
  await orcaPage
    .getByRole('button', { name: 'Later' })
    .click({ timeout: 3_000 })
    .catch(() => {})
  writeFileSync(path.join(OUT, 'tabs-setup.json'), JSON.stringify(await tabs(), null, 2))

  // --older-than takes minutes at the least; poll the probe until the finished chat qualifies (idle sweep released it).
  let probe = ''
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await orcaPage.waitForTimeout(20_000)
    probe = await cli(userDataDir, [
      'agent',
      'close',
      '--state',
      'done',
      '--older-than',
      '1m',
      '--probe',
      '--json'
    ])
    writeFileSync(path.join(OUT, `probe-poll-${String(attempt).padStart(2, '0')}.json`), probe)
    try {
      if (JSON.parse(probe).candidates >= 1) {
        break
      }
    } catch {}
  }
  writeFileSync(path.join(OUT, 'probe-before.json'), probe)
  writeFileSync(path.join(OUT, 'tabs-before.json'), JSON.stringify(await tabs(), null, 2))
  await orcaPage.screenshot({ path: path.join(OUT, 'before.png') })
  const probed = JSON.parse(probe)
  expect(probed.candidates, 'finished bot chat qualifies').toBeGreaterThanOrEqual(1)
  expect(probed.skippedByReason?.home ?? 0, 'Home Chat is protected').toBeGreaterThanOrEqual(1)

  const closed = await cli(userDataDir, [
    'agent',
    'close',
    '--state',
    'done',
    '--older-than',
    '1m',
    '--json'
  ])
  writeFileSync(path.join(OUT, 'close.json'), closed)
  await orcaPage.waitForTimeout(3_000)
  writeFileSync(path.join(OUT, 'tabs-after.json'), JSON.stringify(await tabs(), null, 2))
  await orcaPage.screenshot({ path: path.join(OUT, 'after.png') })

  const again = await cli(userDataDir, [
    'agent',
    'close',
    '--state',
    'done',
    '--older-than',
    '1m',
    '--probe',
    '--json'
  ])
  writeFileSync(path.join(OUT, 'probe-after.json'), again)
  const chats = await cli(userDataDir, ['agent', 'list', '--json'])
  writeFileSync(path.join(OUT, 'agent-list-after.json'), chats)
  expect(JSON.parse(closed).closed).toBeGreaterThanOrEqual(1)
  expect(JSON.parse(again).candidates).toBe(0)
})
