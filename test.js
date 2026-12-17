const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const monitor = require('./monitor')
const scheduler = require('./scheduler')
const providers = require('./providers')
const { matchesWorkspace, claimEventLock } = require('./providers/signal')
const { emitEvent } = require('./trigger')
const { installAntigravityHook, getWebviewHtml } = require('./webview')

async function testMonitorLegacyAndCustom() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-mon-'))
  const file = path.join(root, 'test.log')
  const event = '2026-12-17 12:48:22.192 [info] acp.tool_approval.request {"toolId":"run_command"}\n'
  fs.writeFileSync(file, event)

  let count = 0
  const mon = monitor(file, () => count++)
  try {
    await mon.ready
    fs.appendFileSync(file, event.replace('request', 'response') + event.slice(0, 39))
    await mon.poll()
    assert.equal(count, 0)

    fs.appendFileSync(file, event.slice(39))
    await mon.poll()
    await mon.poll()
    assert.equal(count, 1)

    fs.renameSync(file, file + '.old')
    fs.writeFileSync(file, event)
    await mon.poll()
    assert.equal(count, 2)
  } finally {
    mon.dispose()
    fs.rmSync(root, { recursive: true, force: true })
  }

  // Custom regex matcher test
  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-custom-mon-'))
  const customFile = path.join(root2, 'custom.log')
  fs.writeFileSync(customFile, 'init\n')
  let customHits = 0
  const mon2 = monitor({ file: customFile, match: /APPROVAL_NEEDED/ }, () => customHits++)
  try {
    await mon2.ready
    fs.appendFileSync(customFile, 'normal line\nAPPROVAL_NEEDED tool=bash\n')
    await mon2.poll()
    assert.equal(customHits, 1)
  } finally {
    mon2.dispose()
    fs.rmSync(root2, { recursive: true, force: true })
  }
}

async function testSchedulerAndMigration() {
  assert.equal(scheduler.parseTimeToMinutes('00:00'), 0)
  assert.equal(scheduler.parseTimeToMinutes('23:59'), 1439)
  assert.equal(scheduler.parseTimeToMinutes('24:00'), null)
  assert.equal(scheduler.parseTimeToMinutes('bad'), null)

  // Daytime [09:00, 17:00)
  assert.equal(scheduler.matchesTimeRange(9 * 60, 9 * 60, 17 * 60), true)
  assert.equal(scheduler.matchesTimeRange(16 * 60 + 59, 9 * 60, 17 * 60), true)
  assert.equal(scheduler.matchesTimeRange(17 * 60, 9 * 60, 17 * 60), false)

  // Overnight [22:00, 06:00)
  assert.equal(scheduler.matchesTimeRange(23 * 60, 22 * 60, 6 * 60), true)
  assert.equal(scheduler.matchesTimeRange(2 * 60, 22 * 60, 6 * 60), true)
  assert.equal(scheduler.matchesTimeRange(6 * 60, 22 * 60, 6 * 60), false)
  assert.equal(scheduler.matchesTimeRange(12 * 60, 22 * 60, 6 * 60), false)

  // Legacy Kiro sound migration + config save/load
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-home-'))
  try {
    const legacyDir = scheduler.getLegacyKiroDir(fakeHome)
    fs.mkdirSync(legacyDir, { recursive: true })
    fs.writeFileSync(path.join(legacyDir, 'sound.wav'), 'LEGACY_WAV')

    const dataDir = scheduler.getDefaultDataDir(fakeHome)
    const storage = await scheduler.ensureStorage(dataDir, path.join(__dirname, 'chime.wav'), fakeHome)
    assert.equal(fs.readFileSync(storage.defaultSound, 'utf8'), 'LEGACY_WAV')

    const morningClip = path.join(storage.clipsDir, 'morn.wav')
    const nightClip = path.join(storage.clipsDir, 'night.wav')
    fs.writeFileSync(morningClip, 'MORN')
    fs.writeFileSync(nightClip, 'NIGHT')

    const saved = await scheduler.saveConfig(dataDir, {
      provider: 'antigravity',
      defaultSound: storage.defaultSound,
      schedules: [
        { id: 'm', label: 'Morning', startTime: '08:00', endTime: '12:00', soundPath: morningClip, enabled: true },
        { id: 'd', label: 'Disabled', startTime: '12:00', endTime: '14:00', soundPath: nightClip, enabled: false },
        { id: 'n', label: 'Night', startTime: '22:00', endTime: '06:00', soundPath: nightClip, enabled: true },
        { id: 'missing', label: 'Missing', startTime: '15:00', endTime: '16:00', soundPath: path.join(dataDir, 'nope.wav'), enabled: true }
      ]
    })

    const reloaded = await scheduler.loadConfig(dataDir)
    assert.equal(reloaded.provider, 'antigravity')
    assert.equal(reloaded.schedules.length, 4)

    const at0930 = new Date(2026, 0, 1, 9, 30)
    assert.equal(scheduler.resolveSoundForTime(saved, at0930).soundPath, morningClip)

    const at1300 = new Date(2026, 0, 1, 13, 0)
    assert.equal(scheduler.resolveSoundForTime(saved, at1300).isDefault, true)

    const at1530 = new Date(2026, 0, 1, 15, 30)
    assert.equal(scheduler.resolveSoundForTime(saved, at1530).isDefault, true)

    const at0130 = new Date(2026, 0, 1, 1, 30)
    assert.equal(scheduler.resolveSoundForTime(saved, at0130).soundPath, nightClip)
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true })
  }
}

async function testProvidersAndSignalBridge() {
  // Interface validation
  assert.throws(() => providers.validateProvider({ id: 'bad' }), TypeError)

  const reg = providers.createRegistry()
  const kiroDetected = await reg.resolveProvider({
    appName: 'Kiro',
    extensions: ['kiro.kiroagent'],
    settings: { provider: 'auto' }
  })
  assert.equal(kiroDetected.id, 'kiro')

  const agyDetected = await reg.resolveProvider({
    appName: 'Antigravity',
    extensions: ['google.google-antigravity'],
    settings: { provider: 'auto' }
  })
  assert.equal(agyDetected.id, 'antigravity')

  const vscDetected = await reg.resolveProvider({
    appName: 'Visual Studio Code',
    extensions: ['github.copilot-chat'],
    settings: { provider: 'auto' }
  })
  assert.equal(vscDetected.id, 'vscode')

  const customDetected = await reg.resolveProvider({
    appName: 'Cursor',
    extensions: [],
    settings: { provider: 'auto' }
  })
  assert.equal(customDetected.id, 'custom')

  // Registering a new IDE provider dynamically via interface
  reg.registerProvider({
    id: 'cursor',
    displayName: 'Cursor',
    priority: 80,
    detect: ctx => /cursor/i.test(ctx.appName || ''),
    createListener: () => ({ ready: Promise.resolve(), status: () => 'Listening', dispose() {} })
  })
  const cursorDetected = await reg.resolveProvider({ appName: 'Cursor', extensions: [], settings: { provider: 'auto' } })
  assert.equal(cursorDetected.id, 'cursor')

  // Workspace scoping + atomic dedupe + trigger.js end-to-end
  assert.equal(matchesWorkspace({ cwd: '/repo/sub' }, ['/repo']), true)
  assert.equal(matchesWorkspace({ cwd: '/other' }, ['/repo']), false)
  assert.equal(matchesWorkspace({}, ['/repo']), true)

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-sig-'))
  try {
    const dedupeDir = path.join(root, 'dedupe')
    assert.equal(await claimEventLock(dedupeDir, 'evt1'), true)
    assert.equal(await claimEventLock(dedupeDir, 'evt1'), false)

    const customLog = path.join(root, 'ide.log')
    fs.writeFileSync(customLog, '')

    let triggers = 0
    const listener = await providers.createListener(
      {
        appName: 'Antigravity',
        extensions: [],
        logDir: root,
        homeDir: root,
        dataDir: root,
        workspacePaths: ['/ws/project'],
        settings: { provider: 'antigravity', cooldownMs: 0 },
        config: {
          customWatchers: [
            { id: 'w1', name: 'MyIDE', logPath: customLog, pattern: 'NEED_APPROVAL', enabled: true }
          ]
        }
      },
      () => { triggers++ }
    )

    try {
      await listener.ready
      await emitEvent({ dataDir: root, source: 'antigravity', cwd: '/ws/project/sub', id: 'sig-1' })
      await emitEvent({ dataDir: root, source: 'antigravity', cwd: '/elsewhere', id: 'sig-2' })
      fs.appendFileSync(customLog, 'NEED_APPROVAL now\n')

      // Wait briefly for async lock + poll
      await listener.poll()
      await new Promise(r => setTimeout(r, 80))
      assert.equal(triggers, 2)
    } finally {
      listener.dispose()
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

async function testWebviewAndHookInstall() {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-hook-'))
  try {
    const configDir = path.join(fakeHome, '.gemini', 'config')
    fs.mkdirSync(configDir, { recursive: true })
    fs.writeFileSync(
      path.join(configDir, 'hooks.json'),
      JSON.stringify({ 'existing-hook': { Stop: [{ command: 'echo ok' }] } })
    )

    const hooksPath = await installAntigravityHook(fakeHome, '/ext/trigger.js')
    const parsed = JSON.parse(fs.readFileSync(hooksPath, 'utf8'))
    assert.ok(parsed['existing-hook'])
    assert.ok(parsed['approval-chime']?.PreToolUse?.[0]?.hooks?.[0]?.command.includes('/ext/trigger.js'))
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true })
  }

  const html = getWebviewHtml('test-nonce')
  assert.ok(html.includes('script-src \'nonce-test-nonce\''))
  assert.ok(html.includes('type = \'time\''))
}

function testPackageJson() {
  const pkg = require('./package.json')
  const palette = pkg.contributes.commands
  const expected = {
    configure: 'Configure Sounds & Schedule',
    setupHook: 'Setup IDE Hook / Integration',
    choose: 'Choose Sound',
    preview: 'Preview Sound',
    reset: 'Restore Default Sound',
    disable: 'Disable for Workspace',
    status: 'Status',
    enable: 'Enable for Workspace'
  }
  assert.equal(palette.length, Object.keys(expected).length)
  for (const [id, label] of Object.entries(expected)) {
    assert.equal(palette.find(c => c.command === 'chime.' + id)?.title, 'Approval Chime: ' + label)
  }
  assert.ok(pkg.contributes.configuration.properties['approvalChime.provider'])
}

;(async () => {
  await testMonitorLegacyAndCustom()
  await testSchedulerAndMigration()
  await testProvidersAndSignalBridge()
  await testWebviewAndHookInstall()
  testPackageJson()
  console.log('passed')
})().catch(err => {
  console.error(err)
  process.exitCode = 1
})
