const os = require('node:os')
const path = require('node:path')
const { AUDIO_EXTENSIONS, convertToWav, playSound } = require('./audio')
const {
  getDefaultDataDir,
  ensureStorage,
  loadConfig,
  loadConfigSync,
  saveConfig,
  resolveSoundForTime
} = require('./scheduler')
const providers = require('./providers')
const { createWebviewManager, installAntigravityHook } = require('./webview')

exports.activate = context => {
  const { commands, window, workspace, env, extensions, StatusBarAlignment } = require('vscode')
  const homeDir = os.homedir()
  const dataDir = getDefaultDataDir(homeDir)
  const clipsDir = path.join(dataDir, 'clips')
  const bundled = path.join(__dirname, 'chime.wav')
  const triggerScript = path.join(__dirname, 'trigger.js')

  let listener = null
  let starting = null

  function readSettings() {
    const cfg = workspace.getConfiguration('approvalChime')
    return {
      provider: cfg.get('provider', 'auto'),
      customLogPath: cfg.get('customLogPath', ''),
      customPattern: cfg.get('customPattern', ''),
      cooldownMs: cfg.get('cooldownMs', 250)
    }
  }

  function buildContext(config) {
    return {
      appName: env.appName || '',
      logDir: path.dirname(context.logUri.fsPath),
      homeDir,
      dataDir,
      extensions: extensions.all.map(ext => ext.id.toLowerCase()),
      workspacePaths: (workspace.workspaceFolders || []).map(f => f.uri.fsPath),
      settings: readSettings(),
      config,
      triggerScript
    }
  }

  function describeActiveSound(config) {
    const resolved = resolveSoundForTime(config)
    if (resolved.schedule) {
      return `${resolved.schedule.label} (${resolved.schedule.startTime}–${resolved.schedule.endTime})`
    }
    return `Default (${config.defaultOriginalName || 'chime.wav'})`
  }

  function triggerChime() {
    const config = loadConfigSync(dataDir)
    const { soundPath } = resolveSoundForTime(config)
    if (!soundPath) return
    playSound(soundPath).catch(err => window.showErrorMessage(`Approval Chime — ${err.message}`))
  }

  const statusBar = window.createStatusBarItem(StatusBarAlignment.Right, 50)
  statusBar.command = 'chime.configure'
  context.subscriptions.push(statusBar)

  function updateStatusBar(enabled = context.workspaceState.get('enabled', true)) {
    const config = loadConfigSync(dataDir)
    const activeSound = describeActiveSound(config)
    const providerLabel = listener?.provider?.displayName || (enabled ? 'Starting' : 'Disabled')
    statusBar.text = enabled ? '$(bell) Chime' : '$(bell-slash) Chime'
    statusBar.tooltip = `Approval Chime (${providerLabel})\nActive sound: ${activeSound}\nClick to configure time-of-day sounds & IDE provider`
    statusBar.show()
  }

  async function start() {
    if (env.remoteName || !workspace.isTrusted || listener) return
    if (starting) return starting
    starting = (async () => {
      await ensureStorage(dataDir, bundled, homeDir)
      const config = await loadConfig(dataDir)
      const ctx = buildContext(config)
      listener = await providers.createListener(ctx, triggerChime)
      await listener.ready
      updateStatusBar(true)
    })()
    try {
      await starting
    } finally {
      starting = null
    }
  }

  async function restartListener() {
    listener?.dispose()
    listener = null
    if (context.workspaceState.get('enabled', true)) {
      await start()
    } else {
      updateStatusBar(false)
    }
  }

  const webviewManager = createWebviewManager({
    vscode: { window, ViewColumn: require('vscode').ViewColumn },
    dataDir,
    clipsDir,
    bundledSound: bundled,
    homeDir,
    triggerScript,
    restartListener,
    getStateSummary: async config => ({
      ctx: buildContext(config),
      statusText: listener?.status() || 'Disabled'
    })
  })

  context.subscriptions.push({
    dispose() {
      listener?.dispose()
      listener = null
    }
  })

  context.subscriptions.push(
    workspace.onDidChangeConfiguration(ev => {
      if (ev.affectsConfiguration('approvalChime')) {
        restartListener().catch(err => window.showErrorMessage(`Approval Chime — ${err.message}`))
      }
    })
  )

  updateStatusBar(context.workspaceState.get('enabled', true))
  if (context.workspaceState.get('enabled', true)) {
    start().catch(err => window.showErrorMessage(`Approval Chime — ${err.message}`))
  }

  async function runSetupHook() {
    await ensureStorage(dataDir, bundled, homeDir)
    const config = await loadConfig(dataDir)
    const ctx = buildContext(config)
    const recipes = providers.getAllHookRecipes(ctx)

    const items = [
      {
        label: '$(tools) Install Antigravity Global Hook (~/.gemini/config/hooks.json)',
        description: 'Recommended for Antigravity IDE / Antigravity 2.0',
        action: 'install-antigravity'
      },
      ...recipes.map(r => ({
        label: `$(clippy) Copy ${r.title}`,
        description: r.notes,
        action: 'copy',
        recipe: r
      })),
      {
        label: '$(gear) Open Sounds & IDE Settings UI',
        description: 'Configure providers, custom log watchers, and time-of-day audio',
        action: 'configure'
      }
    ]

    const picked = await window.showQuickPick(items, {
      placeHolder: 'Select an IDE integration to set up or copy'
    })
    if (!picked) return

    if (picked.action === 'install-antigravity') {
      const hooksPath = await installAntigravityHook(homeDir, triggerScript)
      window.showInformationMessage(`Approval Chime hook installed in ${hooksPath}`)
    } else if (picked.action === 'copy') {
      await env.clipboard.writeText(picked.recipe.snippet)
      window.showInformationMessage(`Copied hook snippet for ${picked.recipe.title} to clipboard.`)
    } else if (picked.action === 'configure') {
      await webviewManager.open()
    }
  }

  async function run(id) {
    if (env.remoteName || !workspace.isTrusted) {
      throw Error('Open a trusted local project.')
    }
    if (id === 'configure') {
      await ensureStorage(dataDir, bundled, homeDir)
      return webviewManager.open()
    }
    if (id === 'setupHook') {
      return runSetupHook()
    }
    if (id === 'status') {
      await ensureStorage(dataDir, bundled, homeDir)
      const config = await loadConfig(dataDir)
      const active = describeActiveSound(config)
      const base = listener?.status() || 'Disabled'
      return window.showInformationMessage(`${base} · Active sound: ${active}`)
    }
    if (id === 'enable' || id === 'disable') {
      const enabled = id === 'enable'
      await context.workspaceState.update('enabled', enabled)
      if (enabled) await start()
      else {
        listener?.dispose()
        listener = null
        updateStatusBar(false)
      }
      return window.showInformationMessage(`Approval Chime ${id}d for this workspace.`)
    }

    await ensureStorage(dataDir, bundled, homeDir)
    const config = await loadConfig(dataDir)

    if (id === 'choose' || id === 'reset') {
      let input = bundled
      let originalName = 'chime.wav'
      if (id === 'choose') {
        const pick = await window.showOpenDialog({
          canSelectMany: false,
          filters: { Audio: AUDIO_EXTENSIONS }
        })
        if (!pick) return
        input = pick[0].fsPath
        originalName = path.basename(input)
      }
      await convertToWav(input, config.defaultSound, dataDir)
      config.defaultOriginalName = originalName
      await saveConfig(dataDir, config)
      updateStatusBar()
      await webviewManager.pushState()
      await playSound(config.defaultSound)
      return
    }

    if (id === 'preview') {
      const { soundPath } = resolveSoundForTime(config)
      if (soundPath) await playSound(soundPath)
    }
  }

  for (const id of ['configure', 'setupHook', 'choose', 'preview', 'reset', 'disable', 'status', 'enable']) {
    context.subscriptions.push(
      commands.registerCommand('chime.' + id, () =>
        run(id).catch(err => {
          window.showErrorMessage(`Approval Chime — ${err.message}`)
        })
      )
    )
  }
}
