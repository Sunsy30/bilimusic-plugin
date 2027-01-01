import type {CommandResult, EmulatorHandle} from '../../src/hosts/android/runtime.js'
import type {AndroidRuntime} from '../../src/hosts/android/runtime.js'

export interface FakeInstalledPackage {
  versionName: string
  versionCode: number
  debuggable?: boolean
}

export interface FakeAndroidDevice {
  serial: string
  state: string
  avd?: string
}

export interface FakeAdbCall {
  command: string
  args: string[]
}

export interface FakeBootstrapLaunch {
  launchId: string
  bootstrapPath?: string
  bootstrap?: Record<string, unknown>
}

export interface FakeAndroidState {
  devices: FakeAndroidDevice[]
  installed: Record<string, FakeInstalledPackage>
  pids: Record<string, number[]>
  readyText?: (launchId?: string) => string | undefined
  exitRecordText?: () => string | undefined
  tokenText?: () => string | undefined
  files: Map<string, string>
  writtenPaths: string[]
  launchIds: string[]
  latestLaunchId?: string
  onBootstrapLaunch?: (launch: FakeBootstrapLaunch) => void
  forwardPorts: Record<string, number>
  nextPort: number
  time: number
  bootCompleted: boolean
  launchComponent?: string
  resolveActivityResult?: CommandResult
  launchResult?: CommandResult
  failZeroForward: boolean
  failFallbackForward: boolean
  failRemoveForward: boolean
  installResult?: CommandResult | ((apkPath: string) => CommandResult | Promise<CommandResult>)
  onInstall?: (apkPath: string) => void | Promise<void>
  shellOverride?: (command: string, serial: string | undefined) => CommandResult | undefined
  failEmulatorSpawn: boolean
  emulatorSerial: string
  emulatorHandleStops: number
  emulatorStopCalls: number
  removedPaths: string[]
  forceStopped: string[]
  uninstalled: string[]
  cleared: string[]
  calls: FakeAdbCall[]
  spawnCalls: FakeAdbCall[]
  forwards: Map<number, string>
  removedForwards: number[]
}

export interface FakeAndroidOptions {
  devices?: FakeAndroidDevice[]
  installed?: Record<string, FakeInstalledPackage>
  pids?: Record<string, number[]>
  readyText?: (launchId?: string) => string | undefined
  exitRecordText?: () => string | undefined
  tokenText?: () => string | undefined
  files?: Map<string, string>
  onBootstrapLaunch?: (launch: FakeBootstrapLaunch) => void
  forwardPorts?: Record<string, number>
  bootCompleted?: boolean
  launchComponent?: string
  resolveActivityResult?: CommandResult
  launchResult?: CommandResult
  failZeroForward?: boolean
  failFallbackForward?: boolean
  failRemoveForward?: boolean
  installResult?: CommandResult | ((apkPath: string) => CommandResult | Promise<CommandResult>)
  onInstall?: (apkPath: string) => void | Promise<void>
  shellOverride?: (command: string, serial: string | undefined) => CommandResult | undefined
  failEmulatorSpawn?: boolean
  emulatorSerial?: string
}

function result(stdout = '', stderr = '', exitCode = 0): CommandResult {
  return {stdout, stderr, exitCode}
}

function serializeFlags(debuggable: boolean | undefined): string {
  return debuggable === false ? 'flags=[ HAS_CODE ]' : 'flags=[ DEBUGGABLE HAS_CODE ]'
}

/** Reverses POSIX single-quote escaping applied by `shellQuote`. */
function unquoteShellSingle(text: string): string {
  const trimmed = text.trim()
  if (!trimmed.startsWith("'") || !trimmed.endsWith("'")) return trimmed
  return trimmed.slice(1, -1).replaceAll("'\\''", "'")
}

function runAsFile(state: FakeAndroidState, path: string): CommandResult {
  const stored = state.files.get(path)
  if (stored !== undefined) return result(stored)
  let text: string | undefined
  if (path.endsWith('/run/ready.json')) text = state.readyText?.(state.latestLaunchId)
  else if (path.endsWith('/run/exit.json')) text = state.exitRecordText?.()
  else if (path.endsWith('/run/control.token')) text = state.tokenText?.()
  if (text === undefined) return result('', 'cat: No such file\n', 1)
  return result(text)
}

function runAsShell(state: FakeAndroidState, script: string): CommandResult {
  const writeMatch = /printf %s '([^']*)' \| base64 -d > '[^']*' && mv '[^']*' '([^']*)'$/u.exec(script)
  if (writeMatch !== null) {
    const encoded = writeMatch[1] ?? ''
    const target = writeMatch[2] ?? ''
    state.files.set(target, Buffer.from(encoded, 'base64').toString('utf8'))
    state.writtenPaths.push(target)
    return result()
  }
  return result('', 'unsupported run-as shell command\n', 1)
}

function runAsCommand(state: FakeAndroidState, command: string): CommandResult {
  const shellMatch = /^run-as (\S+) sh -c ([\s\S]+)$/u.exec(command)
  const packageName = shellMatch?.[1] ?? command.split(/\s+/u)[1]
  const isInstalled = packageName !== undefined && state.installed[packageName] !== undefined
  if (!isInstalled) return result('', 'run-as: package not debuggable or not found\n', 1)
  if (shellMatch !== null) return runAsShell(state, unquoteShellSingle(shellMatch[2] ?? ''))
  const parts = command.split(/\s+/u)
  if (parts[2] === 'cat' && parts[3] !== undefined) return runAsFile(state, parts.slice(3).join(' '))
  if (parts[2] === 'rm' && parts[3] === '-rf' && parts[4] !== undefined) {
    const removed = parts.slice(4).join(' ')
    state.removedPaths.push(removed)
    for (const key of [...state.files.keys()]) {
      if (key === removed || key.startsWith(`${removed}/`)) state.files.delete(key)
    }
    return result()
  }
  return result('', 'unsupported run-as command\n', 1)
}

function pidofOutput(state: FakeAndroidState, command: string): CommandResult {
  const name = command.slice('pidof '.length).trim()
  const pids = state.pids[name] ?? []
  return pids.length === 0 ? result('', '', 1) : result(`${pids.join(' ')}\n`)
}

function psOutput(state: FakeAndroidState): CommandResult {
  const lines = ['PID NAME']
  for (const [name, pids] of Object.entries(state.pids)) {
    for (const value of pids) lines.push(`${String(value)} ${name}`)
  }
  if (lines.length === 1) lines.push('300 unrelated')
  return result(`${lines.join('\n')}\n`)
}

function dumpsysOutput(state: FakeAndroidState, command: string): CommandResult {
  const packageName = command.slice('dumpsys package '.length).trim()
  const info = state.installed[packageName]
  if (info === undefined) return result(`Unable to find package: ${packageName}\n`)
  return result(
    `Package [${packageName}] (abc):\n` +
      `  versionCode=${String(info.versionCode)} minSdk=26\n` +
      `  versionName=${info.versionName}\n` +
      `  ${serializeFlags(info.debuggable)}\n`
  )
}

function pmListOutput(state: FakeAndroidState): CommandResult {
  const lines = Object.keys(state.installed)
    .sort((left, right) => left.localeCompare(right))
    .map(name => `package:${name}`)
  return result(`${lines.join('\n')}\n`)
}

function hasFlagPair(tokens: readonly string[], flag: string, value: string): boolean {
  const index = tokens.indexOf(flag)
  return index >= 0 && tokens[index + 1] === value
}

function resolveActivityOutput(state: FakeAndroidState, command: string): CommandResult {
  if (state.resolveActivityResult !== undefined) return state.resolveActivityResult
  const tokens = command.split(/\s+/u)
  const packageName = tokens.at(-1) ?? ''
  if (
    !hasFlagPair(tokens, '-a', 'android.intent.action.MAIN') ||
    !hasFlagPair(tokens, '-c', 'android.intent.category.LAUNCHER')
  ) {
    return result('Error: resolve-activity requires explicit MAIN/LAUNCHER filters\n', '', 1)
  }
  const component = state.launchComponent ?? `${packageName}/app.bilimusic.mobile.MainActivity`
  return result(`priority=0\n${component}\n`)
}

function onLaunch(state: FakeAndroidState, launchId: string | undefined): void {
  if (launchId === undefined || launchId.length === 0) return
  state.launchIds.push(launchId)
  state.latestLaunchId = launchId
  const bootstrapPath = [...state.files.keys()].find(key => key.endsWith(`/run/bootstrap/${launchId}.json`))
  const raw = bootstrapPath === undefined ? undefined : state.files.get(bootstrapPath)
  const bootstrap = raw === undefined ? undefined : (JSON.parse(raw) as Record<string, unknown>)
  state.onBootstrapLaunch?.({
    launchId,
    ...(bootstrapPath === undefined ? {} : {bootstrapPath}),
    ...(bootstrap === undefined ? {} : {bootstrap})
  })
}

function startApp(state: FakeAndroidState, command: string): CommandResult {
  if (state.launchResult !== undefined) return state.launchResult
  const match = /am start -W -n ([^\s]+)/u.exec(command)
  if (match === null) return result('Error: am start requires -W and -n <component>\n', '', 1)
  const component = match[1] ?? ''
  const packageName = component.split('/')[0] ?? ''
  const expectedComponent = state.launchComponent ?? `${packageName}/app.bilimusic.mobile.MainActivity`
  if (state.installed[packageName] === undefined || component !== expectedComponent) {
    return result('Error: Activity class does not exist.\n', '', 0)
  }
  const launchMatch = /--es bilimusic\.plugin\.testbed\.launchId (\S+)/u.exec(command)
  onLaunch(state, launchMatch === null ? undefined : unquoteShellSingle(launchMatch[1] ?? ''))
  return result(`Starting: Intent { cmp=${component} }\n`)
}

function forceStop(state: FakeAndroidState, command: string): CommandResult {
  const packageName = command.slice('am force-stop '.length).trim()
  state.forceStopped.push(packageName)
  for (const name of Object.keys(state.pids)) {
    if (name === packageName || name.startsWith(`${packageName}:`)) delete state.pids[name]
  }
  return result()
}

function uninstallOrClear(state: FakeAndroidState, command: string): CommandResult {
  if (command.includes('uninstall')) state.uninstalled.push(command)
  if (command.includes('clear')) state.cleared.push(command)
  return result('Success\n')
}

function shell(state: FakeAndroidState, command: string, serial: string | undefined): CommandResult {
  const override = state.shellOverride?.(command, serial)
  if (override !== undefined) return override
  if (command === 'getprop sys.boot_completed') return result(state.bootCompleted ? '1\n' : '0\n')
  if (command.startsWith('pidof ')) return pidofOutput(state, command)
  if (command === 'ps -A -o PID,NAME') return psOutput(state)
  if (command.startsWith('run-as ')) return runAsCommand(state, command)
  if (command.startsWith('dumpsys package ')) return dumpsysOutput(state, command)
  if (command === 'pm list packages') return pmListOutput(state)
  if (command.startsWith('cmd package resolve-activity ')) return resolveActivityOutput(state, command)
  if (command.startsWith('am start ')) return startApp(state, command)
  if (command.startsWith('am force-stop ')) return forceStop(state, command)
  if (/^(pm )?(uninstall|clear)\b/u.test(command)) return uninstallOrClear(state, command)
  return result()
}

function parseAdbArgs(args: string[]): {serial?: string; rest: string[]} {
  if (args[0] === '-s') {
    return {...(args[1] === undefined ? {} : {serial: args[1]}), rest: args.slice(2)}
  }
  return {rest: args}
}

function devicesOutput(state: FakeAndroidState): CommandResult {
  const lines = ['List of devices attached']
  for (const device of state.devices) {
    lines.push(`${device.serial}\t${device.state} product:test model:Pixel`)
  }
  return result(`${lines.join('\n')}\n\n`)
}

function emuCommand(state: FakeAndroidState, rest: string[], serial: string | undefined): CommandResult {
  if (rest[1] === 'avd' && rest[2] === 'name') {
    const device = state.devices.find(item => item.serial === serial)
    return device?.avd === undefined ? result('', 'unknown emulator\n', 1) : result(`${device.avd}\nOK\n`)
  }
  if (rest[1] === 'kill') {
    state.emulatorStopCalls += 1
    state.devices = state.devices.filter(item => item.serial !== serial)
    return result()
  }
  return result()
}

async function installCommand(state: FakeAndroidState, rest: string[]): Promise<CommandResult> {
  const apkPath = rest.at(-1) ?? ''
  const configured = state.installResult
  const installResult =
    typeof configured === 'function' ? await configured(apkPath) : (configured ?? result('Success\n'))
  if (installResult.exitCode === 0 && installResult.stdout.toLowerCase().includes('success')) {
    await state.onInstall?.(apkPath)
  }
  return installResult
}

function removeForward(state: FakeAndroidState, rest: string[]): CommandResult {
  if (state.failRemoveForward) return result('', 'remove failed\n', 1)
  const port = Number((rest[2] ?? '').replace(/^tcp:/u, ''))
  state.forwards.delete(port)
  state.removedForwards.push(port)
  return result()
}

function forwardCommand(state: FakeAndroidState, rest: string[]): CommandResult {
  const action = rest[1]
  if (action === '--remove') return removeForward(state, rest)
  if (action === 'tcp:0') {
    if (state.failZeroForward) return result('', 'tcp:0 unsupported\n', 1)
    const remote = rest[2] ?? ''
    const port = state.forwardPorts[remote] ?? state.nextPort++
    state.forwards.set(port, remote)
    return result(`${String(port)}\n`)
  }
  if (action?.startsWith('tcp:')) {
    if (state.failFallbackForward) return result('', 'forward failed\n', 1)
    const port = Number(action.slice('tcp:'.length))
    const remote = rest[2] ?? ''
    state.forwards.set(port, remote)
  }
  return result()
}

export function createFakeAndroid(options: FakeAndroidOptions = {}): {
  runtime: AndroidRuntime
  state: FakeAndroidState
} {
  const state: FakeAndroidState = {
    devices: options.devices ?? [{serial: 'emulator-5554', state: 'device', avd: 'Pixel_Test'}],
    installed: options.installed ?? {},
    pids: options.pids ?? {},
    ...(options.readyText === undefined ? {} : {readyText: options.readyText}),
    ...(options.exitRecordText === undefined ? {} : {exitRecordText: options.exitRecordText}),
    ...(options.tokenText === undefined ? {} : {tokenText: options.tokenText}),
    files: options.files ?? new Map<string, string>(),
    writtenPaths: [],
    launchIds: [],
    ...(options.onBootstrapLaunch === undefined ? {} : {onBootstrapLaunch: options.onBootstrapLaunch}),
    forwardPorts: options.forwardPorts ?? {},
    nextPort: 18080,
    time: 1_000_000,
    bootCompleted: options.bootCompleted ?? true,
    ...(options.launchComponent === undefined ? {} : {launchComponent: options.launchComponent}),
    ...(options.resolveActivityResult === undefined ? {} : {resolveActivityResult: options.resolveActivityResult}),
    ...(options.launchResult === undefined ? {} : {launchResult: options.launchResult}),
    failZeroForward: options.failZeroForward ?? false,
    failFallbackForward: options.failFallbackForward ?? false,
    failRemoveForward: options.failRemoveForward ?? false,
    ...(options.installResult === undefined ? {} : {installResult: options.installResult}),
    ...(options.onInstall === undefined ? {} : {onInstall: options.onInstall}),
    ...(options.shellOverride === undefined ? {} : {shellOverride: options.shellOverride}),
    failEmulatorSpawn: options.failEmulatorSpawn ?? false,
    emulatorSerial: options.emulatorSerial ?? 'emulator-5554',
    emulatorHandleStops: 0,
    emulatorStopCalls: 0,
    removedPaths: [],
    forceStopped: [],
    uninstalled: [],
    cleared: [],
    calls: [],
    spawnCalls: [],
    forwards: new Map(),
    removedForwards: []
  }

  const runtime: AndroidRuntime = {
    async run(command, args): Promise<CommandResult> {
      const copied = [...args]
      state.calls.push({command, args: copied})
      if (args[0] === 'devices') return devicesOutput(state)
      const {serial, rest} = parseAdbArgs(copied)
      const verb = rest[0]
      if (verb === 'emu') return emuCommand(state, rest, serial)
      if (verb === 'shell') return shell(state, rest.slice(1).join(' '), serial)
      if (verb === 'install') return installCommand(state, rest)
      if (verb === 'forward') return forwardCommand(state, rest)
      return result()
    },
    spawnEmulator(command, args): Promise<EmulatorHandle> {
      state.spawnCalls.push({command, args: [...args]})
      if (state.failEmulatorSpawn) return Promise.reject(new Error('emulator spawn failed'))
      const avdIndex = args.indexOf('-avd')
      const avd = avdIndex >= 0 ? args[avdIndex + 1] : undefined
      if (avd !== undefined) {
        state.devices = state.devices.filter(item => item.serial !== state.emulatorSerial)
        state.devices.push({
          serial: state.emulatorSerial,
          state: 'device',
          avd
        })
      }
      return Promise.resolve({
        stop(): Promise<void> {
          state.emulatorHandleStops += 1
          state.devices = state.devices.filter(item => item.serial !== state.emulatorSerial)
          return Promise.resolve()
        }
      })
    },
    sleep(milliseconds): Promise<void> {
      state.time += milliseconds
      return Promise.resolve()
    },
    now(): number {
      return state.time
    },
    freeLocalPort(): Promise<number> {
      return Promise.resolve(state.nextPort++)
    }
  }
  return {runtime, state}
}
