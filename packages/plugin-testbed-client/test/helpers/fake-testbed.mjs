// Test fixture: mimics a testbed executable launched by the client. It records
// how it was launched, publishes the ready record supplied by the test via
// environment variables, and optionally polls a stub /health endpoint.
import {spawn} from 'node:child_process'
import {mkdirSync, renameSync, writeFileSync} from 'node:fs'
import http from 'node:http'
import {dirname, join} from 'node:path'

const args = process.argv.slice(2)

function argValue(name) {
  const index = args.indexOf(name)
  if (index < 0) return undefined
  return args[index + 1]
}

function writeJson(path, value) {
  mkdirSync(dirname(path), {recursive: true})
  writeFileSync(path, `${JSON.stringify(value)}\n`, 'utf8')
}

const profile = argValue('--profile')
if (profile !== undefined) {
  mkdirSync(profile, {recursive: true})
  writeFileSync(join(profile, 'profile-marker.txt'), 'ok', 'utf8')
}
const readyFile = process.env.BILIMUSIC_PLUGIN_TESTBED_READY_FILE
const markerFile = process.env.FAKE_TESTBED_MARKER
const mode = process.env.FAKE_TESTBED_MODE ?? 'normal'

let grandchildPid
if (process.env.FAKE_TESTBED_GRANDCHILD === '1') {
  const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
    windowsHide: true
  })
  grandchildPid = grandchild.pid
}

if (markerFile !== undefined) {
  writeJson(markerFile, {
    pid: process.pid,
    grandchildPid,
    profile,
    args,
    env: {
      contract: process.env.BILIMUSIC_PLUGIN_TESTBED_CONTRACT,
      readyFile,
      parentPid: process.env.BILIMUSIC_PLUGIN_TESTBED_PARENT_PID,
      offline: process.env.BILIMUSIC_PLUGIN_TESTBED_OFFLINE,
      mode: process.env.BILIMUSIC_PLUGIN_TESTBED
    }
  })
}

if (mode === 'exit-early') {
  process.exit(Number(process.env.FAKE_TESTBED_EXIT_CODE ?? 3))
}

if (mode === 'timeout') {
  setInterval(() => {}, 1000)
} else {
  const ws = process.env.FAKE_TESTBED_WS
  const tokenFile = process.env.FAKE_TESTBED_TOKEN_FILE
  const instanceId = process.env.FAKE_TESTBED_INSTANCE_ID ?? `fake-${String(process.pid)}`
  const hostVersion = process.env.FAKE_TESTBED_HOST_VERSION ?? '0.0.0-stub'
  const offline = process.env.FAKE_TESTBED_OFFLINE === '1'
  const record = {
    contract: process.env.BILIMUSIC_PLUGIN_TESTBED_CONTRACT,
    instanceId,
    pid: process.pid,
    port: ws === undefined ? 0 : Number(new URL(ws).port),
    url: ws === undefined ? '' : ws.replace(/^ws/u, 'http').replace(/\/session$/u, ''),
    ws,
    tokenFile,
    identifier: 'app.bilimusic.fake',
    dataDir: profile,
    hostVersion,
    hostApiVersion: 2,
    platform: process.platform,
    frontend: {kind: 'none', capabilities: []},
    capabilities: {},
    environment: {offline, capabilities: []}
  }
  if (mode === 'invalid-ready') {
    writeFileSync(readyFile, '{not-json', 'utf8')
  } else if (mode === 'timeout') {
    // Handled above.
  } else {
    const tempPath = `${readyFile}.tmp`
    writeFileSync(tempPath, `${JSON.stringify(record)}\n`, 'utf8')
    renameSync(tempPath, readyFile)
  }
  if (process.env.FAKE_TESTBED_EXIT_AFTER_READY === '1') {
    setTimeout(() => process.exit(0), 50)
  }
  if (process.env.FAKE_TESTBED_WATCH_HEALTH === '1' && ws !== undefined) {
    const url = new URL(ws)
    const healthUrl = `http://${url.host}/health`
    setInterval(() => {
      const request = http.get(healthUrl, response => {
        response.resume()
        if (response.statusCode !== 200) process.exit(0)
      })
      request.on('error', () => process.exit(0))
      request.setTimeout(200, () => request.destroy())
    }, 25)
  }
  if (process.env.FAKE_TESTBED_STAY === '1' || process.env.FAKE_TESTBED_WATCH_HEALTH === '1') {
    setInterval(() => {}, 1000)
  } else {
    setTimeout(() => process.exit(0), 0)
  }
}
