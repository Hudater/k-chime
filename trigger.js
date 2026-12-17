#!/usr/bin/env node
const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { getDefaultDataDir, loadConfig, resolveSoundForTime } = require('./scheduler')
const { playSound } = require('./audio')

function parseArgs(argv) {
  const args = {
    source: 'hook',
    event: 'approval_request',
    cwd: '',
    dataDir: '',
    stdoutJson: '',
    decision: '',
    playDirect: false
  }
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    const next = argv[i + 1]
    if (token === '--source' && next) { args.source = next; i++ }
    else if (token === '--event' && next) { args.event = next; i++ }
    else if (token === '--cwd' && next) { args.cwd = next; i++ }
    else if (token === '--data-dir' && next) { args.dataDir = next; i++ }
    else if (token === '--stdout' && next) { args.stdoutJson = next; i++ }
    else if (token === '--decision' && next) { args.decision = next; i++ }
    else if (token === '--play') { args.playDirect = true }
  }
  return args
}

function readStdinSafe(timeoutMs = 80) {
  return new Promise(resolve => {
    if (process.stdin.isTTY) return resolve('')
    let data = ''
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      process.stdin.removeAllListeners()
      try { process.stdin.pause() } catch {}
      resolve(data)
    }
    const timer = setTimeout(finish, timeoutMs)
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', chunk => {
      data += chunk
      if (data.length > 65536) finish()
    })
    process.stdin.on('end', finish)
    process.stdin.on('error', finish)
    process.stdin.resume()
  })
}

async function emitEvent(options = {}) {
  const dataDir = options.dataDir || getDefaultDataDir(options.homeDir || os.homedir())
  const eventsFile = path.join(dataDir, 'events.log')
  await fs.mkdir(dataDir, { recursive: true })

  // Rotate if events.log grows past 512 KB
  try {
    const stat = await fs.stat(eventsFile)
    if (stat.size > 512 * 1024) {
      await fs.rename(eventsFile, `${eventsFile}.old`).catch(() => {})
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }

  const payload = {
    id: options.id || crypto.randomBytes(6).toString('hex'),
    ts: Date.now(),
    source: options.source || 'hook',
    event: options.event || 'approval_request',
    cwd: options.cwd || undefined,
    workspacePaths: Array.isArray(options.workspacePaths) && options.workspacePaths.length
      ? options.workspacePaths
      : undefined
  }
  await fs.appendFile(eventsFile, JSON.stringify(payload) + '\n', 'utf8')
  return { eventsFile, payload }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const rawStdin = await readStdinSafe()
  let stdinJson = null
  if (rawStdin.trim()) {
    try { stdinJson = JSON.parse(rawStdin) } catch {}
  }

  const cwd = args.cwd || stdinJson?.cwd || ''
  const workspacePaths = Array.isArray(stdinJson?.workspacePaths) ? stdinJson.workspacePaths : []
  const eventName = stdinJson?.hookEventName || stdinJson?.hook_event_name || args.event
  const dataDir = args.dataDir || getDefaultDataDir()

  if (args.playDirect) {
    const config = await loadConfig(dataDir)
    const { soundPath } = resolveSoundForTime(config)
    if (soundPath) await playSound(soundPath)
  } else {
    await emitEvent({
      dataDir,
      source: args.source,
      event: eventName,
      cwd,
      workspacePaths
    })
  }

  if (args.stdoutJson) {
    process.stdout.write(args.stdoutJson + '\n')
  } else if (args.decision) {
    process.stdout.write(JSON.stringify({ decision: args.decision }) + '\n')
  } else if (stdinJson?.hookEventName === 'PreToolUse') {
    process.stdout.write(JSON.stringify({ decision: 'ask' }) + '\n')
  } else if (stdinJson && typeof stdinJson === 'object') {
    process.stdout.write('{}\n')
  }
}

if (require.main === module) {
  main().catch(err => {
    process.stderr.write(`approval-chime trigger error: ${err.message}\n`)
    process.exitCode = 1
  })
}

module.exports = { parseArgs, emitEvent }
