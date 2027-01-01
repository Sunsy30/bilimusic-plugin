import {describe, expect, it} from 'vitest'

const androidApk = process.env.BILIMUSIC_TESTBED_ANDROID_APK?.trim()
const configured = androidApk !== undefined && androidApk.length > 0

// Gap registration (2027-01-02 host-dev-1 ruling):
// - Android host phase 1 is the minimal control mode only: the main window is
//   about:blank, it does not load the main frontend, does not mount the real
//   plugin page and adds no Android-specific control method; hello truthfully
//   reports frontend.kind=none/frontendCdp=false and plugin-ui skips through
//   the capability gate with a gap pending testbed-android-visible-host.
// - Phase 1 is wired on Medium_Phone_36 once the APK sidecar and host land:
//   launch/ready/hello(platform:android)/control plane/shutdown/exit records/
//   lock/bootstrap single-use+TTL/ordinary-start isolation/cold and warm start,
//   plus the install v1 -> update v2 -> reload -> uninstall lifecycle.
// - Real plugin page (SurfaceControlViewHost) CDP evaluate/dom/screenshot is a
//   required acceptance in the follow-up testbed-android-visible-host step:
//   embedded production frontend, real BiliMusic frontend opens the plugin page
//   via extension_open_view/extension_layout_view, and the client adb-forwards
//   the renderer devtools socket. plugin-ui stops skipping there.
// - Deterministic testbed-only auto-open of the target plugin page, if added to
//   a visible host, must share the extension_open_view runtime path and be
//   recorded in contract/fixtures/matrix for Windows and Android; otherwise
//   E2E opens the page through real UI/CDP interaction.
// CI has no device/APK and skips explicitly; fake-adb results are not Android
// host evidence.
describe(
  'real testbed Android emulator e2e (gap: pending Android host phase 1 minimal control mode; plugin page CDP pending testbed-android-visible-host)',
  {timeout: 180_000},
  () => {
    it.skipIf(!configured)('full-flow/android: install v1 -> update v2 -> reload -> uninstall', () => {
      expect(androidApk?.length ?? 0).toBeGreaterThan(0)
      throw new Error(
        'Android real-host E2E is not wired yet: Android r2 decisions are recorded and phase 1 is the minimal control mode (about:blank, no frontend, no plugin page, frontend.kind=none/frontendCdp=false); waiting for host-dev-2 phase 1 APK/sidecar to run the minimal control and lifecycle flow on Medium_Phone_36. Real plugin page (SurfaceControlViewHost) CDP evaluate/dom/screenshot belongs to testbed-android-visible-host, not phase 1.'
      )
    })
  }
)
