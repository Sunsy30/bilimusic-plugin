import {describe, expect, it} from 'vitest'

const androidApk = process.env.BILIMUSIC_TESTBED_ANDROID_APK?.trim()
const configured = androidApk !== undefined && androidApk.length > 0

// Gap registration: host-dev-2's Android implementation decisions r2 confirmed
// the launch component resolution, runtime versioned applicationId authority
// and adb-webview renderer pid/target discovery rules (client synced with fake
// adb contract tests). Real emulator ('Medium_Phone_36') E2E is wired only
// after host-dev-2 Android host phase 1 lands and both the APK sidecar and
// device/emulator are available; real plugin page SurfaceControlViewHost CDP
// evaluate/screenshot/dom is verified there as well. CI has no device/APK and
// skips explicitly; no fake-adb result counts as real Android host evidence.
describe('real testbed Android emulator e2e (gap: pending host-dev-2 Android host phase 1)', {timeout: 180_000}, () => {
  it.skipIf(!configured)('full-flow/android: install v1 -> update v2 -> reload -> uninstall', () => {
    expect(androidApk?.length ?? 0).toBeGreaterThan(0)
    throw new Error(
      'Android real-host E2E is not wired yet: Android r2 decisions are recorded and the client validates launchable component, runtime applicationId/ready.identifier and adb-webview renderer targets; waiting for host-dev-2 Android host phase 1 implementation and Medium_Phone_36 emulator validation, including mounted/visible plugin WebView CDP evaluate/screenshot/dom'
    )
  })
})
