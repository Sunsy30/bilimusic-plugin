import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {access, readFile, stat} from 'node:fs/promises'
import {TESTBED_CONTRACT} from '../../contract.js'
import type {AndroidApkOptions, AndroidEnvironmentOptions} from '../../environment.js'
import {TestbedError} from '../../errors.js'
import {runAdb, runAdbShell} from './adb.js'
import type {AdbTool} from './adb.js'

const TESTBED_PACKAGE_PREFIX = 'app.bilimusic.mobile.testbed'
const SHA256_PATTERN = /^[0-9a-f]{64}$/u
const INSTALL_TIMEOUT_MS = 120_000

/** APK sidecar metadata frozen by the Android contract addendum. */
export interface ApkSidecar {
  applicationId: string
  versionName: string
  versionCode: number
  hostVersion: string
  hostApiVersion: number
  contract: string
  sha256: string
}

/** Local APK metadata after validating the sidecar and computing its sha256. */
export interface LoadedApk {
  path: string
  sidecar: ApkSidecar
  sha256: string
}

/** Installed package state parsed from `dumpsys package`. */
export interface InstalledPackageInfo {
  packageName: string
  versionName: string
  versionCode: number
  debuggable: boolean
}

/** Result of Android package preflight and optional installation. */
export interface PreparedAndroidPackage {
  packageName: string
  hostVersion: string
  hostApiVersion?: number
  sidecar?: ApkSidecar
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Validates that a value is a syntactically valid Android package name. */
export function isValidAndroidPackage(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 255) return false
  const segments = value.split('.')
  return segments.length >= 2 && segments.every(segment => /^[A-Za-z]\w*$/u.test(segment))
}

function parseSidecar(value: unknown): ApkSidecar {
  if (!isObject(value)) throw new TestbedError('invalid_argument', 'APK sidecar must be a JSON object')
  if (typeof value.contract !== 'string') {
    throw new TestbedError('invalid_argument', 'APK sidecar is missing contract')
  }
  if (value.contract !== TESTBED_CONTRACT) {
    throw new TestbedError('contract_mismatch', 'APK sidecar uses an unsupported contract')
  }
  if (!isValidAndroidPackage(value.applicationId)) {
    throw new TestbedError('invalid_argument', 'APK sidecar has an invalid applicationId')
  }
  if (typeof value.versionName !== 'string' || value.versionName.length === 0) {
    throw new TestbedError('invalid_argument', 'APK sidecar has an invalid versionName')
  }
  if (typeof value.versionCode !== 'number' || !Number.isInteger(value.versionCode) || value.versionCode <= 0) {
    throw new TestbedError('invalid_argument', 'APK sidecar has an invalid versionCode')
  }
  if (typeof value.hostVersion !== 'string' || value.hostVersion.length === 0) {
    throw new TestbedError('invalid_argument', 'APK sidecar has an invalid hostVersion')
  }
  if (
    typeof value.hostApiVersion !== 'number' ||
    !Number.isInteger(value.hostApiVersion) ||
    value.hostApiVersion <= 0
  ) {
    throw new TestbedError('invalid_argument', 'APK sidecar has an invalid hostApiVersion')
  }
  if (typeof value.sha256 !== 'string' || !SHA256_PATTERN.test(value.sha256)) {
    throw new TestbedError('invalid_argument', 'APK sidecar has an invalid sha256')
  }
  return {
    applicationId: value.applicationId,
    versionName: value.versionName,
    versionCode: value.versionCode,
    hostVersion: value.hostVersion,
    hostApiVersion: value.hostApiVersion,
    contract: value.contract,
    sha256: value.sha256
  }
}

async function readSidecarText(apkPath: string): Promise<string> {
  const candidates = [`${apkPath}.sidecar.json`, `${apkPath}.json`]
  for (const candidate of candidates) {
    try {
      return await readFile(candidate, 'utf8')
    } catch {
      // Try the next sidecar naming convention.
    }
  }
  throw new TestbedError('testbed_apk_missing', 'testbed APK sidecar could not be read')
}

async function computeFileSha256(path: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', () => reject(new TestbedError('testbed_apk_missing', 'testbed APK could not be read')))
  })
}

async function assertApkFile(path: string): Promise<void> {
  try {
    await access(path)
    const info = await stat(path)
    if (!info.isFile() || info.size === 0) {
      throw new TestbedError('testbed_apk_missing', 'testbed APK file is missing or empty')
    }
  } catch (error) {
    if (error instanceof TestbedError) throw error
    throw new TestbedError('testbed_apk_missing', 'testbed APK file could not be read')
  }
}

/** Reads and validates the local APK, its sidecar and digest. */
export async function loadApk(options: AndroidApkOptions): Promise<LoadedApk> {
  await assertApkFile(options.path)
  const text = await readSidecarText(options.path)
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new TestbedError('invalid_argument', 'APK sidecar is not valid JSON')
  }
  const sidecar = parseSidecar(parsed)
  const actual = await computeFileSha256(options.path)
  if (actual !== sidecar.sha256) {
    throw new TestbedError('apk_signature_mismatch', 'APK sha256 does not match its sidecar', {
      details: {expected: sidecar.sha256, actual}
    })
  }
  if (options.sha256 !== undefined) {
    if (!SHA256_PATTERN.test(options.sha256)) {
      throw new TestbedError('invalid_argument', 'Android apk sha256 must be 64 lowercase hex characters')
    }
    if (options.sha256 !== actual) {
      throw new TestbedError('apk_signature_mismatch', 'APK sha256 does not match the configured digest', {
        details: {expected: options.sha256, actual}
      })
    }
  }
  if (options.version !== undefined) {
    if (options.version.length === 0) {
      throw new TestbedError('invalid_argument', 'Android apk version must not be empty')
    }
    if (options.version !== sidecar.hostVersion && options.version !== sidecar.versionName) {
      throw new TestbedError('testbed_version_mismatch', 'APK sidecar version does not match the configured version', {
        details: {expected: options.version, actual: sidecar.hostVersion}
      })
    }
  }
  return {path: options.path, sidecar, sha256: actual}
}

function parseFlagsDebuggable(output: string): boolean {
  return /\bDEBUGGABLE\b/u.test(output)
}

/** Reads installed package version and debuggable state from `dumpsys package`. */
export async function getInstalledPackageInfo(
  adb: AdbTool,
  serial: string,
  packageName: string
): Promise<InstalledPackageInfo | undefined> {
  const result = await runAdbShell(adb, serial, `dumpsys package ${packageName}`, 10_000)
  if (result.exitCode !== 0) return undefined
  if (result.stdout.includes('Unable to find package') || !result.stdout.includes('Package [')) return undefined
  const versionName = /versionName=(\S+)/u.exec(result.stdout)?.[1]
  const versionCodeText = /versionCode=(\d+)/u.exec(result.stdout)?.[1]
  if (versionName === undefined || versionCodeText === undefined) return undefined
  return {
    packageName,
    versionName,
    versionCode: Number(versionCodeText),
    debuggable: parseFlagsDebuggable(result.stdout)
  }
}

async function listInstalledTestbedPackages(adb: AdbTool, serial: string): Promise<string[]> {
  const result = await runAdbShell(adb, serial, 'pm list packages', 10_000)
  if (result.exitCode !== 0) {
    throw new TestbedError('adb_unavailable', 'adb could not list installed packages')
  }
  const packages: string[] = []
  for (const line of result.stdout.split(/\r?\n/u)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('package:')) continue
    const name = trimmed.slice('package:'.length)
    if (name.startsWith(TESTBED_PACKAGE_PREFIX) && isValidAndroidPackage(name)) packages.push(name)
  }
  return packages.sort((left, right) => left.localeCompare(right))
}

function assertDebuggable(info: InstalledPackageInfo): void {
  if (!info.debuggable) {
    throw new TestbedError('testbed_not_debuggable', 'installed testbed package is not debuggable', {
      details: {package: info.packageName}
    })
  }
}

function installedMatchesSidecar(
  info: InstalledPackageInfo,
  apk: LoadedApk | undefined,
  expectedHostVersion: string | undefined
): boolean {
  if (apk !== undefined) {
    return info.versionName === apk.sidecar.versionName && info.versionCode === apk.sidecar.versionCode
  }
  return expectedHostVersion === undefined || info.versionName === expectedHostVersion
}

async function installApk(
  adb: AdbTool,
  serial: string,
  packageName: string,
  apk: LoadedApk,
  expectedHostVersion: string | undefined
): Promise<PreparedAndroidPackage> {
  const result = await runAdb(adb, ['install', '-r', apk.path], {serial, timeoutMs: INSTALL_TIMEOUT_MS})
  const output = `${result.stdout}\n${result.stderr}`
  const lower = output.toLowerCase()
  if (result.exitCode !== 0 || !lower.includes('success')) {
    if (
      lower.includes('update_incompatible') ||
      lower.includes('signatures do not match') ||
      lower.includes('signature') ||
      lower.includes('inconsistent_certificates')
    ) {
      throw new TestbedError('apk_signature_mismatch', 'APK installation failed because of a signature conflict')
    }
    throw new TestbedError('apk_install_failed', 'APK installation failed', {
      details: {exitCode: result.exitCode}
    })
  }
  const reread = await getInstalledPackageInfo(adb, serial, packageName)
  if (reread === undefined) {
    throw new TestbedError('apk_install_failed', 'installed APK could not be read back')
  }
  assertDebuggable(reread)
  if (!installedMatchesSidecar(reread, apk, expectedHostVersion)) {
    throw new TestbedError('testbed_version_mismatch', 'installed APK version does not match its sidecar', {
      details: {package: packageName, expected: apk.sidecar.versionName, actual: reread.versionName}
    })
  }
  return {
    packageName,
    hostVersion: apk.sidecar.hostVersion,
    hostApiVersion: apk.sidecar.hostApiVersion,
    sidecar: apk.sidecar
  }
}

function preparedFromPackage(
  info: InstalledPackageInfo,
  apk: LoadedApk | undefined,
  expectedHostVersion: string | undefined
): PreparedAndroidPackage {
  return {
    packageName: info.packageName,
    hostVersion: apk?.sidecar.hostVersion ?? expectedHostVersion ?? info.versionName,
    ...(apk === undefined ? {} : {hostApiVersion: apk.sidecar.hostApiVersion, sidecar: apk.sidecar})
  }
}

async function ensureNamedPackage(
  adb: AdbTool,
  serial: string,
  packageName: string,
  apk: LoadedApk | undefined,
  autoInstall: boolean,
  expectedHostVersion: string | undefined
): Promise<PreparedAndroidPackage> {
  const installed = await getInstalledPackageInfo(adb, serial, packageName)
  if (installed === undefined) {
    if (apk !== undefined && autoInstall) {
      return installApk(adb, serial, packageName, apk, expectedHostVersion)
    }
    throw new TestbedError('testbed_not_installed', 'testbed package is not installed on the Android device', {
      details: {package: packageName}
    })
  }
  assertDebuggable(installed)
  if (!installedMatchesSidecar(installed, apk, expectedHostVersion)) {
    if (apk !== undefined && autoInstall) {
      return installApk(adb, serial, packageName, apk, expectedHostVersion)
    }
    throw new TestbedError(
      'testbed_version_mismatch',
      'installed testbed version does not match the expected version',
      {
        details: {
          package: packageName,
          expected: apk?.sidecar.versionName ?? expectedHostVersion,
          actual: installed.versionName
        }
      }
    )
  }
  return preparedFromPackage(installed, apk, expectedHostVersion)
}

async function discoverPackage(
  adb: AdbTool,
  serial: string,
  expectedHostVersion: string | undefined
): Promise<PreparedAndroidPackage> {
  const names = await listInstalledTestbedPackages(adb, serial)
  if (names.length === 0) throw new TestbedError('testbed_not_installed', 'no testbed package is installed')
  const infos: InstalledPackageInfo[] = []
  for (const name of names) {
    const info = await getInstalledPackageInfo(adb, serial, name)
    if (info !== undefined) infos.push(info)
  }
  if (infos.length === 0) throw new TestbedError('testbed_not_installed', 'no testbed package is installed')
  const matched =
    expectedHostVersion === undefined ? infos : infos.filter(info => info.versionName === expectedHostVersion)
  if (matched.length === 0) {
    throw new TestbedError('testbed_version_mismatch', 'no installed testbed matches the expected version', {
      details: {expected: expectedHostVersion, available: infos.map(info => info.versionName)}
    })
  }
  if (matched.length > 1) {
    throw new TestbedError('instance_ambiguous', 'multiple installed testbed packages match', {
      details: {packages: matched.map(info => info.packageName)}
    })
  }
  const only = matched[0] as InstalledPackageInfo
  assertDebuggable(only)
  return preparedFromPackage(only, undefined, expectedHostVersion)
}

function validatePrepareOptions(options: AndroidEnvironmentOptions, hostVersion: string | undefined): void {
  if (options.package !== undefined && !isValidAndroidPackage(options.package)) {
    throw new TestbedError('invalid_argument', 'Android package override is not a valid package name')
  }
  if (hostVersion !== undefined && hostVersion.length === 0) {
    throw new TestbedError('invalid_argument', 'hostVersion must not be empty')
  }
  if (hostVersion !== undefined && options.apk?.version !== undefined && hostVersion !== options.apk.version) {
    throw new TestbedError('invalid_argument', 'env.hostVersion and Android apk version conflict')
  }
  if (options.autoInstall !== undefined && typeof options.autoInstall !== 'boolean') {
    throw new TestbedError('invalid_argument', 'Android autoInstall must be a boolean')
  }
}

function validateApkAgainstOptions(
  apk: LoadedApk | undefined,
  options: AndroidEnvironmentOptions,
  expectedHostVersion: string | undefined
): void {
  if (apk === undefined) return
  if (options.package !== undefined && options.package !== apk.sidecar.applicationId) {
    throw new TestbedError('invalid_argument', 'Android package override does not match the APK sidecar applicationId')
  }
  if (expectedHostVersion === undefined) return
  if (apk.sidecar.hostVersion !== expectedHostVersion && apk.sidecar.versionName !== expectedHostVersion) {
    throw new TestbedError('testbed_version_mismatch', 'APK sidecar version does not match env.hostVersion', {
      details: {expected: expectedHostVersion, actual: apk.sidecar.hostVersion}
    })
  }
}

/** Validates installed package state, optionally installing the configured APK. */
export async function prepareAndroidPackage(
  adb: AdbTool,
  serial: string,
  options: AndroidEnvironmentOptions,
  hostVersion?: string
): Promise<PreparedAndroidPackage> {
  validatePrepareOptions(options, hostVersion)
  const apk = options.apk === undefined ? undefined : await loadApk(options.apk)
  const expectedHostVersion = options.apk?.version ?? hostVersion
  validateApkAgainstOptions(apk, options, expectedHostVersion)
  const packageName = options.package ?? apk?.sidecar.applicationId
  if (packageName !== undefined) {
    const autoInstall = options.autoInstall ?? apk !== undefined
    return ensureNamedPackage(adb, serial, packageName, apk, autoInstall, expectedHostVersion)
  }
  return discoverPackage(adb, serial, expectedHostVersion)
}
