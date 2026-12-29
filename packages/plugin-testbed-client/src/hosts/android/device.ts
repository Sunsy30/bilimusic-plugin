import type {AndroidDeviceOption} from '../../environment.js'
import {TestbedError} from '../../errors.js'
import {resolveEmulatorExecutable, runAdb, runAdbShell} from './adb.js'
import type {AdbTool} from './adb.js'
import type {EmulatorHandle} from './runtime.js'

const EMULATOR_BOOT_TIMEOUT_MS = 120_000
const DEVICE_POLL_INTERVAL_MS = 250

/** One device reported by `adb devices -l`. */
export interface AdbDevice {
  serial: string
  state: string
  details?: string
}

/** Selected device plus ownership information for cleanup. */
export interface SelectedDevice {
  serial: string
  emulatorStarted: boolean
  keepRunning: boolean
  emulator?: EmulatorHandle
}

function parseDevices(output: string): AdbDevice[] {
  const devices: AdbDevice[] = []
  for (const line of output.split(/\r?\n/u)) {
    const trimmed = line.trim()
    if (trimmed.length === 0 || trimmed.startsWith('List of devices') || trimmed.startsWith('* daemon')) continue
    const parts = trimmed.split(/\s+/u)
    if (parts.length < 2) continue
    const serial = parts[0]
    const state = parts[1]
    if (serial === undefined || state === undefined) continue
    const details = parts.length > 2 ? parts.slice(2).join(' ') : undefined
    devices.push({serial, state, ...(details === undefined ? {} : {details})})
  }
  return devices
}

/** Lists devices currently known to adb. */
export async function listAdbDevices(adb: AdbTool): Promise<AdbDevice[]> {
  const result = await runAdb(adb, ['devices', '-l'])
  if (result.exitCode !== 0) {
    throw new TestbedError('adb_unavailable', 'adb could not list devices', {details: {exitCode: result.exitCode}})
  }
  return parseDevices(result.stdout)
}

function assertDeviceState(device: AdbDevice): void {
  if (device.state === 'device') return
  if (device.state === 'unauthorized') {
    throw new TestbedError('device_unauthorized', 'Android device is not authorized for adb', {
      details: {serial: device.serial}
    })
  }
  if (device.state === 'offline') {
    throw new TestbedError('device_offline', 'Android device is offline', {details: {serial: device.serial}})
  }
  throw new TestbedError('device_offline', 'Android device is not ready for adb', {
    details: {serial: device.serial, state: device.state}
  })
}

function selectFromDevices(devices: AdbDevice[], option: AndroidDeviceOption): SelectedDevice {
  if (option === 'auto') {
    const online = devices.filter(device => device.state === 'device')
    if (online.length === 1) {
      return {serial: (online[0] as AdbDevice).serial, emulatorStarted: false, keepRunning: false}
    }
    if (online.length > 1) {
      throw new TestbedError('device_ambiguous', 'multiple authorized Android devices are connected', {
        details: {serials: online.map(device => device.serial)}
      })
    }
    if (devices.length === 1) assertDeviceState(devices[0] as AdbDevice)
    if (devices.length > 1) {
      throw new TestbedError('device_ambiguous', 'multiple Android devices are connected but none is ready', {
        details: {serials: devices.map(device => device.serial)}
      })
    }
    throw new TestbedError('device_not_found', 'no Android device is connected')
  }
  if ('serial' in option) {
    const device = devices.find(item => item.serial === option.serial)
    if (device === undefined) {
      throw new TestbedError('device_not_found', 'no Android device matches the requested serial', {
        details: {serial: option.serial}
      })
    }
    assertDeviceState(device)
    return {serial: device.serial, emulatorStarted: false, keepRunning: false}
  }
  throw new TestbedError('invalid_argument', 'Android device option is invalid')
}

async function emulatorAvdName(adb: AdbTool, serial: string): Promise<string | undefined> {
  const result = await runAdb(adb, ['emu', 'avd', 'name'], {serial, timeoutMs: 3000})
  if (result.exitCode !== 0) return undefined
  const name = result.stdout
    .split(/\r?\n/u)
    .map(line => line.trim())
    .find(line => line.length > 0 && line !== 'OK')
  return name
}

async function isBootCompleted(adb: AdbTool, serial: string): Promise<boolean> {
  const result = await runAdbShell(adb, serial, 'getprop sys.boot_completed', 3000)
  return result.exitCode === 0 && result.stdout.trim() === '1'
}

async function waitForBoot(adb: AdbTool, serial: string, deadline: number): Promise<void> {
  const runtime = adb.runtime
  for (;;) {
    if (await isBootCompleted(adb, serial)) return
    if (runtime.now() >= deadline) {
      throw new TestbedError('launch_failed', 'Android emulator did not finish booting in time', {
        details: {serial}
      })
    }
    await runtime.sleep(DEVICE_POLL_INTERVAL_MS)
  }
}

async function findAvdSerial(adb: AdbTool, devices: AdbDevice[], avd: string): Promise<string | undefined> {
  for (const device of devices) {
    if (device.state !== 'device') continue
    if ((await emulatorAvdName(adb, device.serial)) === avd) return device.serial
  }
  return undefined
}

async function findRunningAvd(
  adb: AdbTool,
  option: {avd: string; keepRunning?: boolean},
  timeoutMs: number
): Promise<SelectedDevice | undefined> {
  const devices = await listAdbDevices(adb)
  const serial = await findAvdSerial(adb, devices, option.avd)
  if (serial === undefined) return undefined
  await waitForBoot(adb, serial, adb.runtime.now() + timeoutMs)
  return {serial, emulatorStarted: false, keepRunning: option.keepRunning === true}
}

async function waitForAvdInAdb(adb: AdbTool, avd: string, deadline: number): Promise<string> {
  const runtime = adb.runtime
  for (;;) {
    const devices = await listAdbDevices(adb)
    const serial = await findAvdSerial(adb, devices, avd)
    if (serial !== undefined) return serial
    if (runtime.now() >= deadline) {
      throw new TestbedError('launch_failed', 'Android emulator did not appear in adb in time', {
        details: {avd}
      })
    }
    await runtime.sleep(DEVICE_POLL_INTERVAL_MS)
  }
}

async function startAvd(
  adb: AdbTool,
  option: {avd: string; cold?: boolean; keepRunning?: boolean},
  timeoutMs: number
): Promise<SelectedDevice> {
  const running = await findRunningAvd(adb, option, timeoutMs)
  if (running !== undefined) return running
  const emulatorArgs = ['-avd', option.avd]
  if (option.cold === true) emulatorArgs.push('-no-snapshot-load')
  let handle: EmulatorHandle
  try {
    handle = await adb.runtime.spawnEmulator(resolveEmulatorExecutable(), emulatorArgs)
  } catch {
    throw new TestbedError('launch_failed', 'unable to launch the Android emulator')
  }
  const deadline = adb.runtime.now() + timeoutMs
  try {
    const serial = await waitForAvdInAdb(adb, option.avd, deadline)
    await waitForBoot(adb, serial, deadline)
    return {
      serial,
      emulatorStarted: true,
      keepRunning: option.keepRunning === true,
      emulator: handle
    }
  } catch (error) {
    await handle.stop().catch(() => undefined)
    throw error
  }
}

/** Resolves or launches the configured Android device. */
export async function selectAndroidDevice(
  adb: AdbTool,
  option: AndroidDeviceOption = 'auto',
  timeoutMs = EMULATOR_BOOT_TIMEOUT_MS
): Promise<SelectedDevice> {
  if (typeof option === 'object' && 'avd' in option) return startAvd(adb, option, timeoutMs)
  const devices = await listAdbDevices(adb)
  return selectFromDevices(devices, option)
}
