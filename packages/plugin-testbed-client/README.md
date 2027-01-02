# plugin testbed contract client / E2E driver

`@bilimusic/plugin-testbed-client` 是 BiliMusic 插件测试床合同 `bilimusic.plugin-testbed/1` 的客户端与 E2E 驱动。它负责连接本机 testbed 或 Android 测试床、完成一次性的 Bearer token 控制握手、管理会话生命周期、在需要时启动与清理 testbed 进程/设备资源，并提供可选的 CDP 前端发现与连接辅助。

## 安装

从 npm 安装为开发依赖：

```sh
pnpm add -D @bilimusic/plugin-testbed-client@{{version}}
# 或
npm install --save-dev @bilimusic/plugin-testbed-client@{{version}}
```

尚未发布到 npm 的版本（包括首次发布前），可以安装本次 GitHub Release 的 tarball：

```json
{
  "devDependencies": {
    "@bilimusic/plugin-testbed-client": "{{release-url}}"
  }
}
```

```sh
pnpm install
```

默认 CDP 连接器惰性加载可选 peer 依赖 `playwright-core`（`>=1.66.0 <2`，宿主基线 1.66.0，当前测试基线 1.66.1）；不安装时仍可使用自定义 connector，只有在调用默认 CDP 连接且缺少该依赖时才报 `cdp_connector_unavailable`。

在仓库内开发时先构建：

```sh
pnpm --filter @bilimusic/plugin-testbed-client run build
```

## 用法

```ts
import {createTestbed} from '@bilimusic/plugin-testbed-client'

await using testbed = await createTestbed({
  env: {
    endpoint: 'auto',
    testbed: '/path/to/bilimusic-testbed',
    offline: true
  }
})
const session = await testbed.openSession()
console.log(session.hello.hostVersion, session.sessionId)
```

`createTestbed` 返回的 `Testbed` 是异步可释放的；`close()` 会关闭会话，并在 testbed 由本客户端启动时请求 `shutdown`、终止进程树、清理临时工作目录。

### 连接端点与优先级

连接目标按以下顺序解析，命中后不再继续：

1. `createTestbed({endpoint})` 显式传入的端点；
2. `env.endpoint`（默认 `'auto'`；`'spawn'` 强制自行启动，跳过所有附着发现）；
3. `BILIMUSIC_PLUGIN_TESTBED_READY_FILE` 环境变量指向的 ready 文件；
4. `runDir/instances/*.json` 与 `dataDir/run/instances/*.json` 中的存活实例记录（**临时口径**，宿主尚未写入 `instances` 文件）；
5. 根据 `env.testbed` 启动 testbed。

`endpoint` 可以是：

- `'auto'`：按上面顺序自动选择；
- `'spawn'`：直接启动；
- `{ws: string; tokenFile?: string}`：直接连接 WebSocket。省略 `tokenFile` 时不发送 `Authorization`，401 会原样以 `auth_required` 暴露；
- `{readyFile: string}`：读取 ready 记录后连接；记录无效或不是 loopback 时抛出带明确 code 的错误。

实例发现只接受 loopback 地址、`bilimusic.plugin-testbed/1` 合同且 `/health` 探测通过的进程；失效记录会被忽略。指定 `env.instanceId` 但没有匹配实例时抛出 `instance_not_found`，不会回退到启动进程；没有选择器且存在多个存活实例时抛出 `instance_ambiguous`（`details.instanceIds` 按字典序排列，不包含路径）。

### `E2eEnvironment`

`E2eEnvironment` 与宿主构建层使用相同字段名，分为本地（`LocalE2eEnvironment`）与 Android（`AndroidE2eEnvironment`）两个分支；`TestbedEnv` 保留为本地环境类型的兼容别名。`createTestbed({env})` 读取下表的通用/本地字段，`watch`、`reload` 会被忽略；`cdp` 用于 CDP 辅助配置：

| 字段                         | 说明                                                                                                                                                             |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `endpoint`                   | 本地：`'auto'`、`'spawn'`、`{ws, tokenFile?}` 或 `{readyFile}`，默认 `'auto'`；Android 使用 `{android: ...}`（见 Android 测试床）                                |
| `testbed`                    | 本地：可执行文件路径，或 `{command, args?}` 启动规格；目录会报 `testbed_unavailable` 并提示 D-38，不会静默构建；Android 环境禁止设置                             |
| `offline`                    | 本地：提供时严格断言 `hello.environment.offline`；`true` 时向子进程设置 `BILIMUSIC_PLUGIN_TESTBED_OFFLINE=1`。Android：只支持离线，`false` 报 `invalid_argument` |
| `cacheDir` / `cacheMaxBytes` | 提供时分别严格断言 `hello.environment` 对应字段                                                                                                                  |
| `hostVersion`                | 提供时严格断言 `hello.hostVersion`；不提供时不比较；Android 还用于匹配 ready/已安装 APK 版本                                                                     |
| `cdp`                        | `{enabled?, target?}`：是否启用前端 CDP、默认目标选择器（见 CDP 辅助）；Android 默认启用                                                                         |
| `instanceId`                 | 本地实例发现选择器                                                                                                                                               |
| `runDir` / `dataDir`         | 本地实例发现根目录；`dataDir` 同时是显式指定的 testbed profile 目录                                                                                              |

宿主 `hello` 或 ready 记录与断言不一致时抛出 `environment_mismatch`（`details` 包含 `field`、`expected`、`actual`）。当前宿主仅支持 `offline: true`。

#### 自行启动 testbed

`env.testbed` 为字符串时按可执行文件路径直接启动，`{command, args?}` 不经过 shell。客户端总会追加 `--profile <profileDir>`：

- 子进程环境中会先移除父进程的 `BILIMUSIC_PLUGIN_TESTBED*`，再设置 `BILIMUSIC_PLUGIN_TESTBED_CONTRACT`、`BILIMUSIC_PLUGIN_TESTBED_READY_FILE`、`BILIMUSIC_PLUGIN_TESTBED_PARENT_PID`；仅在 `offline === true` 时设置 `BILIMUSIC_PLUGIN_TESTBED_OFFLINE=1`。不会同时设置 `BILIMUSIC_PLUGIN_TESTBED=1` 或 `BILIMUSIC_PLUGIN_TESTBED_DATA_DIR`（宿主会拒绝冲突组合）。
- 显式提供 `env.dataDir` 时 profile 使用该目录，退出时保留；否则在系统临时目录创建隔离工作目录与 profile，退出时连同 ready 文件一起删除。
- 等待 ready 记录超时抛出 `ready_timeout`；进程在发布记录前退出抛出 `spawn_failed`（`details.exitCode`）；两种情况都会终止进程树并清理临时目录。

`host-testbed.json` 的来源构建、版本 pin 与 `--testbed-bin` 解析尚未实现（D-38）；当前只接受已构建的可执行文件。

### Android 测试床

Android 环境使用 `E2eEnvironment` 的 Android 分支（`endpoint.android`），由 `AndroidHostAdapter` 通过
`adb` 和可选的 `emulator` 完成设备选择、APK 预检/安装、启动、端口转发与清理。第一版不依赖本机预先启动
testbed，也不要求 CI 连接真实设备；无设备环境应显式跳过或记录 gap。

```ts
import {createTestbed, defineE2eEnvironmentConfig} from '@bilimusic/plugin-testbed-client'

const env = defineE2eEnvironmentConfig({
  offline: true,
  hostVersion: '1.2.3',
  cdp: {enabled: true, target: {plugin: 'bilimusic.demo'}},
  endpoint: {
    android: {
      // 'auto' 要求仅连接一台已授权且在线设备；也可写 {serial: '...'}
      device: {avd: 'Pixel_Test', cold: false, keepRunning: false},
      adb: 'adb', // 可选；默认读取 ANDROID_HOME / ANDROID_SDK_ROOT / PATH
      // 可选：提供 APK 时按 sidecar 校验版本与 sha256
      apk: {path: './build/bilimusic-testbed.apk', version: '1.2.3'},
      autoInstall: true, // 配置 apk 时默认 true
      profile: {mode: 'ephemeral'}, // 或 {mode: 'named', name: 'persist-one'}
      idleTimeoutMs: 60000
    }
  }
})

await using testbed = await createTestbed({env})
```

Android 环境只支持离线模式：`offline: false` 会以 `invalid_argument` 拒绝；`hello.platform` 必须为
`'android'`，`hello.environment.offline` 必须为 `true`（否则报 `environment_mismatch`）。`env.testbed`
不能被 Android 环境设置，显式 `createTestbed({endpoint})` 对 Android 环境也会报 `invalid_argument`。

#### 设备与 AVD

- `device: 'auto'`（默认）：仅当存在唯一已授权在线设备时选中；多台在线设备报 `device_ambiguous`，
  `unauthorized` / `offline` 分别报 `device_unauthorized` / `device_offline`，无设备报 `device_not_found`。
- `{serial}`：按序列号选择并校验其在线状态。
- `{avd, cold?, keepRunning?}`：先查找已在线且 AVD 名称匹配的模拟器并复用；否则从
  `ANDROID_HOME` / `ANDROID_SDK_ROOT`（`emulator/emulator(.exe)`）或 `PATH` 启动 `emulator`。
  `cold: true` 追加 `-no-snapshot-load`；等待 `sys.boot_completed=1`，超时报 `launch_failed`。
  客户端启动的 AVD 默认在关闭时停止（`adb emu kill` 并兜底终止子进程）；`keepRunning: true` 时保留。
  复用的既有 AVD 不会被客户端停止。

#### APK、版本与多版本共存

- APK sidecar 规范路径为 `<apk>.sidecar.json`；旧版 `<apk>.json` 仅作为兼容回退保留并已弃用。
  字段为 `{applicationId, versionName, versionCode, hostVersion, hostApiVersion, contract, sha256}`；
  合同不匹配报 `contract_mismatch`，APK 文件或 sidecar 缺失报 `testbed_apk_missing`，
  sha256 不符或安装签名冲突报 `apk_signature_mismatch`，APK 文本无法解析报 `invalid_argument`。
- 未指定 `package` 时使用 sidecar 的 `applicationId`；包名必须符合 Android 包名形状。Android testbed 的运行时包名以版本化 `applicationId`（`app.bilimusic.mobile.testbed.v<versionCode>` 等）为权威：sidecar 的 `applicationId`、显式 `package` 覆盖、profile `marker.json` 的 `applicationId` 与 `ready.identifier` 必须一致（显式 `package` 与 sidecar 不一致报 `invalid_argument`）。
  指定包名或 APK 时先读取 `dumpsys package`：要求已安装、`DEBUGGABLE` 且版本匹配，
  否则按需 `adb install -r` 并回读校验。缺失且不允许安装报 `testbed_not_installed`，
  非 debug 包报 `testbed_not_debuggable`，版本不符报 `testbed_version_mismatch`，
  安装失败报 `apk_install_failed`。安装失败输出包含签名冲突模式时映射为 `apk_signature_mismatch`。
- 未指定 `package` 与 `apk` 时，从 `pm list packages` 中查找
  `app.bilimusic.mobile.testbed*` 已安装包，按 `env.hostVersion` 过滤；多个候选报
  `instance_ambiguous`，无匹配报 `testbed_not_installed` / `testbed_version_mismatch`。
- 不同版本使用不同 `applicationId`（例如 `app.bilimusic.mobile.testbed.v<versionCode>`）即可共存。
  客户端不会自动 `uninstall`、`pm clear` 或删除其它版本/其它 profile 的数据；同一包名重装只使用
  `adb install -r`，不清理应用数据。

#### 启动、文件与端口转发

- 每次启动请求生成一次性、不可猜测的 `launchId`（128-bit，32 位小写 hex）。客户端先校验或写入
  profile 归属标记 `<profile>/marker.json`（`{contract, profileId, applicationId, mode, createdAt}`），
  已有标记与当前 profile/包名不匹配时报 `launch_failed`（客户端诊断字段
  `details.diagnostic: 'profile_owner_mismatch'`，与宿主按次启动失败记录的 `reason` 词表分开）。
- 客户端启动前通过 `cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER <pkg>` 解析唯一可启动组件，严格读取返回的 `<pkg>/<class>`；activity 类名属于 Gradle namespace，不能假设其前缀等于版本化 `applicationId`，也不得硬编码或回退 `<pkg>/.MainActivity`（例如返回 `app.bilimusic.mobile.testbed.v70000/app.bilimusic.mobile.MainActivity`）。解析失败、非零退出或结果不是唯一可启动组件时报 `launch_failed`（`details` 含 `diagnostic: 'resolve_activity_failed'`、`package`、`exitCode`，`message` 提示检查 MAIN/LAUNCHER 声明与可复现的 `resolve-activity` 命令）。解析成功后用 `am start -W -n <pkg>/<class> --es bilimusic.plugin.testbed.launchId '<launchId>'` 唤起应用；`am start` 非零、错误行或 `Exception` / `Unable to find` / `does not exist` 映射为 `launch_failed`（`details.diagnostic: 'am_start_failed'`）。
- 客户端经 `run-as <pkg>` 将 bootstrap 以 0600 原子写入应用私有文件
  `<profile>/run/bootstrap/<launchId>.json`，内容为
  `{contract, launchId, profile: 'profiles/<id>', offline: true, cdp: boolean, idleTimeoutMs, createdAt}`，
  不含 token 或凭据；Intent 只负责唤起应用并传 `--es bilimusic.plugin.testbed.launchId '<launchId>'`。
  宿主负责按 `launchId` 定位、校验 contract/profile/offline/TTL/未消费并一次性原子消费 bootstrap；
  重复唤起、过期或无效请求必须拒绝且不接管已有会话（宿主侧行为，客户端在 fake adb 合同中模拟）。
- 设备端文件位于应用数据目录 `bilimusic-testbed/profiles/<id>/` 下：
  `marker.json`、`run/ready.json`、`run/exit.json`、`run/control.token`、
  `run/bootstrap/<launchId>.json`、`run/launches/<launchId>.json`，均通过 `run-as <pkg>` 读写。
  profile 默认每次随机生成 `ephemeral-<hex>`；`{mode: 'named', name}` 接受
  `[A-Za-z0-9][A-Za-z0-9._-]{0,63}` 并在关闭时保留。
- 等待 ready 时同时轮询本 `launchId` 的按次启动失败记录 `run/launches/<launchId>.json`
  （`{contract, launchId, ok: false, code, reason, at}`），命中即报 `launch_failed` 并携带
  `details.{reason, code}`，不 `force-stop`、不删除目录。reason 为 `lock_busy`（code 5）、
  `bootstrap_invalid` / `bootstrap_expired` / `bootstrap_consumed`（code 2）或 `startup_failed`（code 3）。
- ready 记录必须报告 `platform: 'android'`、合法端口、非空 `identifier` 且等于运行时版本化 `applicationId`（即已准备的包名；缺失报 `invalid_ready_file`，不一致报 `testbed_version_mismatch`，`details` 含 `field: 'identifier'`、`expected`、`actual`），并与期望的 `hostVersion` / 已知 `hostApiVersion` 一致（不匹配报 `testbed_version_mismatch`）；轮询超时报 `ready_timeout`。
  客户端只接受 `ready.launchId` 与本任务 `launchId` 一致且 marker 归属匹配的 ready 记录，并以此确认
  实例归属；Android 宿主必须上报 `launchId`，缺少 `launchId` 或携带其它 `launchId` 的 ready 记录会被
  忽略并继续轮询（fail-closed），超时报 `ready_timeout`。
  宿主按次启动失败记录（`run/launches/<launchId>.json`）的 `reason` 仅限 `lock_busy` /
  `bootstrap_invalid` / `bootstrap_expired` / `bootstrap_consumed` / `startup_failed`，其它值按
  `protocol_error` 处理；客户端自身诊断（如 `profile_owner_mismatch`）使用 `details.diagnostic`。
  客户端使用设备端固定的 `run/control.token` 路径，忽略 ready 中仅用于本地协议的 `tokenFile`。
- 控制端口通过 `adb forward tcp:0 tcp:<ready.port>`（不支持时回退到本机空闲端口 +
  `adb forward tcp:<port> ...`）绑定 loopback，并把 ready 中的 WebSocket URL 重写为
  `ws://127.0.0.1:<localPort>/<path>`；全部转发在关闭或失败清理时移除。

#### 关闭、exit 记录与清理

- `Testbed.close(): Promise<TestbedCloseResult>` 幂等；返回 `{observed: 'process' | 'record' | 'none', code?, reason?}`。
  Android 关闭时先关闭本客户端创建的 CDP 会话/配置，再对仍打开的会话发送 `shutdown(0)`，
  最多等待约 3 秒读取 `<profile>/run/exit.json`（原子写入的
  `{contract, instanceId, launchId?, code, reason, at}`；`code` 为 `0..125` 整数）。
  客户端只归属 `instanceId` 匹配、且当 ready 带 `launchId` 时 `launchId` 与 owner 一致的 exit 记录；
  属于其它 launch/任务的记录会被忽略。读到归属记录返回 `{observed: 'record', code, reason}`。
- 若本应有 shutdown 的打开会话未写出归属 exit 记录（例如进程被强杀、崩溃或记录不属于本任务），
  清理后抛出 `terminated_without_record`，不根据进程状态推断退出码。没有打开会话时只读取一次现有
  exit 记录；没有归属记录则清理并返回 `{observed: 'none'}`。
- 清理顺序：始终移除全部 `adb forward`；清理前对本次已确认归属的实例重新校验
  `<profile>/marker.json` 仍匹配当前 profile/包名、该 profile 的 `run/ready.json` 仍报告本任务
  `launchId` 与已连接 `instanceId`，并发现目标包当前进程（`pidof <pkg>` 与
  `pidof <pkg>:plugin_renderer`；任一查询无结果时用 `ps -A -o PID,NAME` 回退补齐）。仅当这些校验全部通过时才继续：
  若存活 pids 包含已连接 ready 的 `pid`，对其执行 `am force-stop` 并删除 ephemeral profile；
  若存活 pids 不包含该 `pid`（例如本任务实例已崩溃/退出，同包由另一 launchId 的新实例运行），
  不 `force-stop`、不删除任何目录，保留另一实例的进程与文件；若目标包已无存活进程，不发
  `force-stop`，在 marker 与 ready 归属仍匹配时删除本任务的 ephemeral profile。归属未确认
  （启动失败、ready 超时、双任务被已有实例拒绝、ready 无 `launchId`）或任一校验失败时不得强停
  已有实例、不得删除目录。对客户端启动且未设置 `keepRunning` 的 AVD 仍执行 `adb emu kill`/终止进程。
  清理不执行 uninstall、clear 或删除命名 profile。

### CDP 辅助

`testbed.cdp` 提供与宿主前端相关的 CDP 发现与连接辅助；默认连接器惰性加载可选 peer
`playwright-core`（`>=1.66.0 <2`，宿主基线 1.66.0，当前测试基线 1.66.1；未安装时仍可使用自定义 connector）。

```ts
const config = await testbed.cdp.config()
console.log(
  config.transport,
  config.targets.map(target => target.id)
)

const cdp = await testbed.cdp.connect({
  target: {plugin: 'bilimusic.demo'}, // 或 url/title/id/index/predicate；默认使用 env.cdp.target
  timeoutMs: 10000
})
// 使用 cdp.page（默认 connector 为 Playwright Page）...
await cdp.close()
```

- `config()`：读取并校验 hello（若尚未打开会话，会建立一次临时控制连接以获取 hello，依赖宿主
  一次性 token 轮换），要求 `frontend.kind === 'cdp'`、`capabilities.frontendCdp === true`；
  `env.cdp.enabled === false`、前端不支持 CDP、URL 非 loopback/非 HTTP 或没有可达端点时报
  `cdp_unavailable`。
  - 本地 transport 为 `direct`（省略时按 direct）：从 `frontend.url` 请求 `/json/list`，
    限制单响应 8 MiB、最多 256 个目标；目标附带 `endpointUrl`。
  - Android transport 必须为 `adb-webview`：主进程 WebView socket 为
    `@webview_devtools_remote_<main pid>`，插件页面位于 `:plugin_renderer` 进程（`pidof <pkg>` 只返回主进程，
    客户端同时查询 `pidof <pkg>:plugin_renderer`，任一缺失/失败时用 `ps -A -o PID,NAME` 回退补齐）。
    每次 `config()`（包括插件 reload/重装后）都重新动态发现当前进程 pid，并对每个进程创建
    `adb forward tcp:0 localabstract:webview_devtools_remote_<pid>`（回退本机空闲端口）再聚合可达目标，
    不复用旧 pid/socket。无响应或非 DevTools 的陈旧 socket 会被跳过，所有端点都不可达时报
    `cdp_unavailable`；目标附带 `pid` 与 `socket`。`hello.capabilities.frontendCdp` 不为 `true`、
    `frontend.kind` 非 `cdp` 或 transport 非 `adb-webview` 时返回 `cdp_unavailable` 且不创建转发。
    `/json/list` 可能同时包含主 WebView 与插件 WebView 目标，必须用稳定字段选择插件页目标，
    不得依赖目标顺序或数量；未知目标或不稳定选择时 fail-closed。真实插件页（SurfaceControlViewHost）的
    CDP evaluate/dom/screenshot 归后续 `testbed-android-visible-host` Android 可见窗口宿主（内嵌生产前端，经 `extension_open_view`/`extension_layout_view` 挂载插件页）在模拟器/真机验证；Android phase 1 最小控制模式不挂载插件页（`frontend.kind=none`/`frontendCdp=false`），`config()` 返回 `cdp_unavailable`；截图要求插件 WebView 已挂载且可见，
    未挂载时宿主侧截图会超时/不可用。调试开关仅在 testbed/debug 构建且 testbed 模式下由宿主开启，正式版关闭。
  - 返回的 `CdpConfig` 包含 `{url, endpoints, targets, capabilities, transport, close}`；
    `close()` 幂等并释放该配置创建的 Android 转发。`testbed.close()` 会关闭仍被跟踪的配置。
- `connect(options?)`：按 `options.target`（否则 `env.cdp.target`；都未提供时仅当恰好一个目标时选中）
  选择目标；`plugin` 对目标 `id`/`title`/`url` 做不区分大小写的子串匹配，`url`/`title` 支持精确字符串
  或 `RegExp`，`id` 精确匹配，`index` 为过滤后目标的零基下标，`predicate` 为自定义函数。
  无匹配报 `cdp_target_not_found`，多个匹配报 `cdp_target_ambiguous`，选择器形状错误报
  `invalid_argument`。
- connector：`options.connector(url, target)` 可返回 `{page, browser?, close?}`（同步或 Promise），
  也可使用默认 `chromium.connectOverCDP(url)`。默认连接器会把已选 `target` 传入，并按
  `target.url`（多个页面共享 URL 时再用 `target.title`）匹配 Playwright 页面，绝不默认取第一页；
  仅当该端点只有一个页面且与已知 URL/title 不冲突时接受该页。目标不是 page/webview、端点无页面
  或无法唯一匹配时，关闭浏览器连接并报 `cdp_target_not_found`。Playwright 公共 Page API 不暴露
  CDP target id，因此同一端点上 URL 与 title 均相同的多个页面无法区分（fail-closed，需使用自定义
  connector）。未安装 `playwright-core`、缺少 `connectOverCDP` 或 connector 抛错/未返回合法 page
  报 `cdp_connector_unavailable`；连接超时或 CDP 连接失败报 `cdp_unavailable`，失败时自动关闭
  配置释放转发。
- 返回的 `CdpSession` 为 `{page, browser?, target, config, close}`；`close()` 幂等，依次关闭 connector
  与配置（并释放 Android 转发）。`testbed.close()` 也会关闭仍打开的 `CdpSession`。Android 上主进程与
  插件页可能同时出现在聚合目标中：`connect()` 未提供选择器且目标不唯一时报 `cdp_target_ambiguous`，
  E2E 使用 `{target: {plugin: '<plugin id>'}}` 或 `url`/`title` 等稳定字段选择，不使用 `index`/顺序/数量。

### 会话与生命周期

- `testbed.openSession({target?, root?, evalConfig?, reset?})` 建立单会话控制连接。每次连接都会重新读取 ready/ready 记录中的 token 文件；token 在首次握手时被宿主消费，断开后宿主轮换。
- 同一 testbed 同时只接受一个活动会话；第二个连接收到宿主 `busy`。
- `reset` 默认 `'both'`：进入时与退出时执行 `state` + 逐项 `uninstall {id, retainPrivate: false}`，覆盖已安装与激活插件。`'enter'` / `'exit'` 只执行一侧，`false` 跳过。`target` 或 `root` 变化时要求 `reset` 为 `'enter'` 或 `'both'`，否则在连接前抛出 `target_change_requires_reset`。
- `session.shutdown(code?)` 发送 `shutdown` 请求；`code` 必须是 `0..125` 的整数，默认 `0`。成功后连接关闭；再次调用抛出 `session_closed`。
- `TestbedOptions` 的 `readyTimeoutMs`、`requestTimeoutMs`、`resolveTimeoutMs` 是客户端扩展，默认均为 30000ms，必须是正的有限数。
- `Testbed.close(): Promise<TestbedCloseResult>` 幂等；`await using` 退出时调用同一关闭流程。本地自启动进程返回 `{observed: 'process', code?}`，附着连接返回 `{observed: 'none'}`，Android 返回 exit 记录结果（见 Android 测试床）。

### 安装、激活与状态

- `session.state()` 返回 `TestbedState`：`catalog`（或 `null`；`revision` 与 `expiresAt` 为非负安全整数）、`installed`、`active` 与 `mcp`；响应结构不完整时抛出 `protocol_error`。
- `session.activate(id)` / `session.deactivate(id)` 返回 `{ok, id, active}`，`session.uninstall(id, {retainPrivate?})` 返回 `{ok, id}`；`id` 必须是 `author.tool` 形式。
- `session.reload(id?)` 发送 `reload`：省略 `id` 时发 `{}`（由宿主解析当前安装 target），指定时发 `{id}`；返回 `{ok: true, id, active: true}`，`id` 是宿主实际重载的插件 id（省略时以宿主返回值为准）。reload 只执行 deactivate/activate 并重建后端上下文，不重新安装；更换目标插件版本应重新 `install` 新版本本地包，修改直接依赖用 `patchInstall`，仅重建上下文用 `reload`。host PR #538（R1，`a62ed0c5`，依赖 P1a 安装记录）已在 Windows testbed 实现（2027-01-02 R1 真实宿主 E2E 通过）；上游 `upstream/main` 与 Android phase 1 旧 APK 尚未实现，返回 `unsupported_capability`。
- `session.install(options?)` 加载目标包并发送 `install`：
  - 目标包默认取会话的 `target`/`root` 解析结果，支持 `.bmplugin` 文件、含 `manifest.json` 的包目录，以及包含 `dist/plugin/dev/build`（优先）或 `dist/plugin/production/build` 的插件项目目录；不会隐式构建，路径或构建缺失分别抛出 `plugin_path_not_found`、`plugin_build_not_found`。目录会按 `@bilimusic/plugin-tools/core` 的 `buildPluginArchive` 打包并校验。
  - 未显式传入 `dependencies` 时，从目标目录向上查找最近的 `bmplugin.config.{ts,mts,mjs,js}` 并读取 `dependencies` 与 `fallbackPaths`；显式选项覆盖对应配置字段，配置仅在被隐式需要时必填，缺失抛出 `invalid_argument`。
  - `dependencies` 最多 24 项，值可以是 semver 范围字符串，或 `{range, optional?, platforms?, path?, fallbackPath?}`。`path`、`fallbackPath` 与 `platforms` 只用于客户端本地解析，不会作为字段发给宿主；目标插件 id 出现在依赖中抛出 `target_in_dependencies`。`omit` 中的 id 不进入安装计划，且不能包含目标插件。
  - 带 `path` 的 `optional` 依赖在路径缺失或目录中没有构建时会被跳过并加入 `omit`；路径存在但包损坏仍是硬错误。
  - 本地 `path` 依赖通过宿主发起的 `resolvePackage`（`source: 'override'`）回传归档字节与 header；`fallbackPath` 与顶层 `fallbackPaths` 依次作为 `source: 'fallback'` 的候选根，递归最多 4 层、最多 256 个候选、单个包不超过 16 MiB，忽略 `node_modules`、`.git`、`.bilimusic`。不匹配 id/范围/平台或损坏的候选会被跳过，同 id+version 不同 sha256 抛出 `local_package_ambiguous`，多个匹配版本取满足范围的最高版本，未找到回 `{not_found: true}`。线上 `localOverrides` 列出所有通过 `resolvePackage` override 提供字节的插件 id：包含目标插件 id（宿主按范围 `*` 解析目标，且目标 id 不出现在 `dependencies` 中）以及带 `path` 的直接依赖。
  - `preview: true` 只返回 `{plan}`；应用后返回 `{plan, snapshot, resolved, changed, granted}`，并把本次有效配置记为后续 `patchInstall` 的基线。
- `session.patchInstall({override?, remove?, grants?})` 在当前配置（尚无则为发现的配置）上合并直接依赖：`override` 覆盖或新增依赖，值为不带 `path` 的范围字符串/对象时取消本地 pin；`remove` 中的 id 被移除且不能包含目标插件；返回完整的 `InstallResult`。线上形状为 `{override: Record<id, range>, remove: string[], localOverrides?, grants?}`，不含 `target` 或 `preview`；`remove` 优先，同一 id 不会同时写入 `override` 与 `remove`；`localOverrides` 只列非目标且带 `path` 的直接依赖；缺失本地路径的 optional 条目会被跳过，不写入 `override`/`remove`，也不会删除当前已安装的依赖。
- 目标插件版本更新通过重新 `install` 实现：重建目标本地包（如更新 `manifest.json` 的 `version` 与入口代码）后再次调用 `session.install()`，线上 `localOverrides` 含目标 id，宿主按 `*` 选取新版本并全量重置；`patchInstall` 没有 target 字段，目标 id 不能出现在 `override`/`remove`/`localOverrides` 中。`install` 应用成功并激活后，重复相同版本返回 `changed: false`。
- `grants` 默认 `'declared'`；`'none'` 发送 `{}`；也可传 `Record<pluginId, Array<{name, scope?}>>`，`scope` 必须是 JSON 可序列化值。宿主目前只接受 `{name, scope?}` 形式的 Grant 对象。
- `resolvePackage` 协议：宿主发来 `{id, range, platform, source}`；客户端回 `{v:1, id, result: {id, version, sha256, size}}` 并紧跟同一条连接的二进制帧，或 fallback 未命中时只回 `{result: {not_found: true}}`。回复在执行 `install`/`patchInstall` 请求期间有效，同一时间只接受一个未完成的解析请求（并发请求回 `invalid_request`），超时按 `resolveTimeoutMs` 回 `resolve_timeout`。宿主只收到错误 `code` 与截断后的 `message`（非 `TestbedError` 统一映射为 `invalid_package`，不泄露本地路径或内部异常）；header 的 id/version/sha256/size 不一致或二进制长度不符时回 `local_package_invalid`。

### `eval`

`session.eval<Value>(expression, options?)` 调用宿主 `eval` 并返回 `Raw` 值。配置优先级为调用参数 > `openSession` 的 `evalConfig` > `createTestbed` 的 `evalConfig` > 默认值：`maxDepth` 默认 5（整数且 ≥2），`maxLength` 默认 `FRAME_LIMIT`（1..`FRAME_LIMIT`），`timeoutMs` 默认 2000（1..10000 的整数）；`plugin` 省略时由宿主使用会话目标插件。每次请求都会发送解析后的 `{expression, timeoutMs, maxDepth, maxLength, plugin?}`，本地参数不合法直接抛出 `invalid_argument`，不发送请求。

成功响应为 `{value, hideDeep}`（当前合同不要求也不生成 `ok`、`durationMs`，未知字段会被忽略）；`{ok: false, error}` 或仅含 `error` 的帧会抛出保留 `code`、`message`、`details` 的 `TestbedError`。`hideDeep` 中的 RFC 6901 指针必须指向 `null` 占位符，客户端会把这些位置替换为隐藏深度哨兵：

- 哨兵可用 `isHiddenDeep(value)` 判断；读取 `path`、`reason`（当前为 `'maxDepth'`）或 `HIDE_DEEP` 符号返回元数据，其余属性读取或数值转换抛出 `hide_deep_access`（`details` 包含 `path`、`property`）。
- `JSON.stringify`、`toString()`、`String()`、模板字符串与 `util.inspect` 显示为 `<hideDeep>`；哨兵没有 `then`，`Promise.resolve` 不会误判；`structuredClone` 会失败。
- 结果按 `JSON.stringify({value, hideDeep})` 的 UTF-8 字节数校验 `maxLength`，超出抛出 `eval_result_too_large`（`details` 包含 `estimatedLength`、`maxLength`）；响应结构或指针不合法抛出 `protocol_error`。

### 错误

所有客户端与远程错误都是 `TestbedError`（可用 `isTestbedError` 判断），调用方应按 `error.code` 分支，不要解析 `message`。远程错误保留宿主返回的 `code`、`message` 与可选 `details`。客户端本地错误码包括：

`auth_required`、`invalid_token`、`busy`、`stopped`（HTTP 握手透传）；`contract_mismatch`、`environment_mismatch`、`instance_ambiguous`、`instance_not_found`、`ready_file_not_found`、`invalid_ready_file`、`auth_token_unavailable`、`testbed_unavailable`、`spawn_failed`、`ready_timeout`、`request_timeout`、`connection_closed`、`protocol_error`、`frame_too_large`、`invalid_argument`、`session_closed`、`target_change_requires_reset`、`hide_deep_access`、`eval_result_too_large`、`target_in_dependencies`、`plugin_path_not_found`、`plugin_build_not_found`、`local_package_invalid`、`local_package_id_mismatch`、`dependency_range_unsatisfied`、`package_incompatible`、`local_package_ambiguous`、`resolve_timeout`。

Android 与 CDP 相关错误码：`adb_unavailable`、`device_not_found`、`device_unauthorized`、`device_offline`、`device_ambiguous`、`testbed_not_installed`、`testbed_version_mismatch`、`testbed_not_debuggable`、`testbed_apk_missing`、`apk_install_failed`、`apk_signature_mismatch`、`launch_failed`、`forward_failed`、`cdp_unavailable`、`cdp_target_not_found`、`cdp_target_ambiguous`、`cdp_connector_unavailable`、`terminated_without_record`。

## 兼容矩阵与已知缺口

按 testbed 合同版本与宿主版本维护的兼容矩阵（支持的方法、能力位、fixture revision、共享行为场景覆盖与已知缺口）以仓库内 [docs/testbed-compatibility.md](https://github.com/Sunsy30/bilimusic-plugin/blob/main/docs/testbed-compatibility.md) 为准（项目 pm-channel 文档 `plugin-testbed-client-compat-matrix` 同步记录变更历史）。当前临时口径与缺口摘要（完整编号 G1–G20 与解除条件见兼容矩阵）：

- `runDir` / `dataDir` 下的 `instances/*.json` 发现逻辑是临时口径，宿主尚未写入实例记录；
- `hostVersion` 只有调用方提供时才比较；hello 中缺失 `hostVersion` 仍按协议错误处理；
- `hostApiVersion` 仅在 Android 路径上，当 prepared sidecar 与 ready/hello 都提供时比对；本地路径不强制校验（G3）；
- `env.testbed` 暂不解析 D-38 的 `host-testbed.json` pin，也没有源码构建回退；
- 宿主目前仅支持 `offline: true`；
- 本地失败清理依赖进程树终止（Windows 使用系统 `taskkill /T /F`），不读取或修改用户默认数据目录；
- 宿主 `upstream/main`（`0.7.0`）尚未实现 `patchInstall`、`eval` 与 `reload`（`hello.capabilities.eval` 仍为 `false`；C1 / 宿主 PR #534 起 Windows testbed 的 `executablePlugins=true`，其余五位仍为 `false`；Android phase 1 最小控制模式六位全 `false`）：客户端按已确认的合同实现并通过 stub 合同测试覆盖；host PR 栈 P1a #536（`dc3c57b4`，含 `2350a9d3`）/ P1b #537（`3ae21c4d`）/ R1 #538（`a62ed0c5`，基于 C1 `b2472342` 与 `upstream/main` `1be03a78`）已在 Windows testbed 实现 `patchInstall` 与专用 `reload`，并于 2027-01-02 在本地 R1 debug 构建（非 CI）通过真实宿主 `full-flow/patch-install` 与 `full-flow/lifecycle`（专用 `reload`），待维护者合入；Android phase 1 旧 APK 的 `reload` 仍降级并记 gap、`patchInstall` 以 `patch-install-host` gap skip；其余已实现方法（`state`/`install`/`activate`/`deactivate`/`uninstall`/`catalog.expire`/`catalog.revoke`/`resolvePackage`）已在本地 Windows debug `0.7.0` 宿主通过真实宿主 E2E（非 CI，见兼容矩阵 §5 G5）。
- 目标插件更新与 `reload` 口径：更换目标插件版本 = 重新 `install`（`localOverrides` 含 target，宿主按 `*` 解析新版本），不是 `patchInstall`，也不是 reload；`patchInstall` 只改非目标直接依赖/移除。`reload {id?}` 只 deactivate/activate 并重建后端上下文、不重新安装，等价一次 `deactivate` + `activate`；eval 上下文在 reload/reset/runtime 停止后返回 `stale_context`。wire 与 host-dev-2 对齐：请求 `{id?}`，成功 `{ok:true,id,active:true}`（省略 id 返回宿主解析的 target），错误沿用 `invalid_request`/`not_installed`/`stale_context`，不新增错误码；host PR #538（R1，`a62ed0c5`）已在 Windows testbed 实现，真实宿主 E2E 直接走专用 `reload`；不支持该方法的旧宿主/Android phase 1 APK 仍显式降级为 `deactivate` + `activate` 并在产物与矩阵记录 gap。
- 宿主 `state().catalog` 为 `{revision, expiresAt, expired} | null`，其中 `revision` 与 `expiresAt` 是 JSON 数字（非负安全整数），`expired` 为布尔值；该口径已由本地真实宿主与 PR #514 state fixtures 确认，客户端按数值校验。
- `patchInstall` wire 合同已确认：`{override: Record<id, range>, remove, localOverrides?, grants?}`，不含 `target` 或 `preview`；`remove` 优先，同一 id 不会同时出现在 `override` 与 `remove`；缺失路径的 optional 条目会被跳过且不会写入 `override`/`remove` 或删除当前已安装依赖；宿主 PR #537（P1b，`3ae21c4d`，依赖 P1a #536 安装记录）已在 Windows testbed 实现（target 禁用、effective direct deps = `override` 减 `remove` 加 `localOverrides`、保存安装记录 `{target, omit, dependencies}`、清理旧直接依赖、重复幂等 `changed:false`、无/坏记录或 target 未激活/未安装返回 `stale_context`），2027-01-02 R1 真实宿主 `full-flow/patch-install` 通过，待维护者合入；Android phase 1 旧 APK 以 `patch-install-host` gap skip；
- `localOverrides` 合同已确认：列出所有通过 `resolvePackage` override 提供字节的插件 id，包含目标插件（宿主按 `*` 解析，且目标 id 不出现在 `dependencies` 与 `patchInstall.override` 中）及非目标路径固定直接依赖；
- resolve 错误白名单中的 `plugin_path_not_found`、`plugin_build_not_found`、`package_incompatible`、`local_package_ambiguous` 已在宿主 `upstream/main` 合入（`1be03a78`）；客户端对未登记错误码仍按 fail-closed 映射为 `invalid_package`；
- Grant 当前合同为 `{name, scope?}`（宿主 `deny_unknown_fields`）；`allowDangerous`/审计扩展属于宿主 DEV-02b，客户端暂不发送或校验，保留扩展点；
- 共享合同场景 fixture 由 `testbed-contract-fixtures` 提供（来源 revision 与 SHA-256 见兼容矩阵 §2；PR `licpp/BiliMusic-Desktop#514` 于 2027-01-01 为 OPEN，待合入）；本包的 stub 合同测试目前为客户端内部实现，fixture 落地后需按固定 revision/hash 引入并对齐共享场景 ID。测试、fixture 与文档示例不得引用本机绝对路径、worktree 或本地开发目录；需要外部文件时使用相对占位路径或固定 upstream commit/version 的 pinned 副本（校验 hash）或公开地址。
  Android 客户端逻辑由 fake adb/runtime 单元与 stub 合同测试覆盖；2027-01-02 起 `e2e/real-host/android.spec.ts` 可通过 `BILIMUSIC_TESTBED_ANDROID_APK` 在 `Medium_Phone_36` 模拟器（host-dev-2 本地签名 phase 1 debug APK，修复 `views.open` 兼容性竞态后 sha256 `c131cbac…`，canonical sidecar，产物不入库、非 CI）串行连续 3 次跑通 phase 1 最小控制模式的能力诚实性与 lifecycle（当时每次 4 passed / 2 skipped；2027-01-02 加入 `patch-install` 规格后旧 APK 为 4 passed / 3 skipped）；无设备 CI 或未设置 `BILIMUSIC_TESTBED_ANDROID_APK` 时仍显式跳过并记录该 gap，不能以 fake 测试冒充真机通过。真实插件页（SurfaceControlViewHost）CDP evaluate/dom/screenshot 归后续 `testbed-android-visible-host`（Android 可见窗口宿主，经 `extension_open_view`/`extension_layout_view` 挂载真实插件页）；真实 Android 设备未测。旧 APK（sha256 `6e4774c3…`）重复运行时曾复现宿主启动期 `views.open` 兼容性标志异步初始化竞态（首个 `install.preview` 间歇返回 `package_incompatible`）；host-dev-2 在 `PluginSurfaceBridge` init 同步判定 `setPrivateWebViewSupported(supportsPrivatePluginWebView(activity))` 修复后的新 APK（sha256 `c131cbac…`）上串行连续 3 次完整套件全绿（每次 4 passed / 2 skipped），旧 APK 已作废。
- Android bootstrap 使用 `run-as` 私有文件 `<profile>/run/bootstrap/<launchId>.json`，Intent 仅传一次性 `bilimusic.plugin.testbed.launchId`；启动失败记录、宿主全局单实例锁、bootstrap 一次性消费/TTL、profile marker 写入与 exit 记录归属均已在客户端实现并由 fake adb 合同测试覆盖（含双任务 `launch-single-instance-dual-task` 场景），host-dev-2 Android phase 1 已在模拟器脚本验证这些宿主侧行为（锁/`lock_busy`/bootstrap 一次性消费/TTL/失败记录/普通启动隔离/owner exit，见 `testbed-android-implementation-decisions@r3` §6，独立记录），plugin-dev 的 `android/phase1` E2E 也在 `Medium_Phone_36` 模拟器经真实 adb 验证 ready/launchId 归属与关闭 exit 记录；宿主实现分支尚未合入，真机未测，客户端 fake 测试不代表真机通过。
- Android 在归属未确认时按合同保守清理，不 `force-stop`、不删除 ephemeral profile；被拒绝的第二次启动或失败启动可能遗留空的临时 profile 目录，v1 接受该行为，需宿主/后续清理工具按 marker 回收。Android 宿主必须上报 `ready.launchId`；缺少 `launchId` 的 ready 按 fail-closed 忽略并在超时后报 `ready_timeout`。APK sidecar 旧 `<apk>.json` 回退在本阶段保留，计划在 Android 宿主 canonical `<apk>.sidecar.json` 落地后的下一个小版本移除。
- Android sidecar 规范路径为 `<apk>.sidecar.json`，旧 `<apk>.json` 仅作兼容回退并已弃用（G16）；
- 默认 CDP connector 只能通过 Playwright 公共 Page API 的 URL/title 映射目标，无法读取 CDP target id；同一端点上 URL 与 title 均相同的多个页面、或目标不是 page/webview 时会 fail-closed 报 `cdp_target_not_found`，需使用自定义 connector（明确 gap）。
- Android 关闭时仅对仍打开的会话发送 `shutdown` 才等待 exit 记录；若调用方先手动关闭了会话再调用 `Testbed.close()`，客户端只读取一次已有 `exit.json`，没有记录时返回 `{observed: 'none'}` 并执行清理。
- Android 真机/模拟器限制：Android 调试开关只在 testbed/debug 构建且 testbed 模式开启，正式版关闭；客户端不负责开启该开关，也不得在正式版上期待 `adb-webview` CDP。`/json/list` 目标顺序和数量不稳定，选择器必须按 `plugin`/`url`/`title`/`id` 等稳定字段；同一端点上 URL 与 title 均相同的多个页面仍无法用 Playwright 公共 Page API 区分（需自定义 connector）。

## 测试

```sh
pnpm exec vitest run --project contract packages/plugin-testbed-client
```

仓库内测试使用 `test/helpers/stub-server.ts` 作为内部合同测试替身，不随包发布；Android 测试通过 `test/helpers/fake-android.ts` 注入 fake adb/模拟器 runtime，不要求本机安装 adb 或连接设备。CDP 测试使用本地 loopback HTTP 测试桩、注入的假 Playwright 模块与自定义 connector（覆盖多页面目标映射与 fail-closed），并在未安装 `playwright-core` 时显式跳过默认连接器安装测试。它们与真实宿主的合同一致性由共享场景 ID 与后续的 pinned fixture 副本/真实宿主/真实设备 E2E 共同约束；stub 与 fake 测试通过不等于真实宿主或真机覆盖。

客户端全链路 E2E 位于仓库 `e2e/testbed-client.spec.ts`，通过 `pnpm run e2e` 运行（已纳入 `ci-local.ts push`，本地 pre-push 与 PR CI 的 Ubuntu Node 24 job 都会执行）：走真实 WebSocket wire、真实子进程与 fake adb，测试名引用共享场景 ID；设置 `BILIMUSIC_TESTBED_BIN` 时运行真实 testbed 二进制连接测试，未设置时显式 skip（在兼容矩阵记为 gap，不用 stub/fake 结果冒充）。

真实宿主全流程 E2E 位于 `e2e/real-host/`（结构说明见 `e2e/README.md`）：按 Playwright 风格提供隔离 fixture、轮询 locator、trace/日志/结果/截图产物、重试与单用例复现命令，流程为 `install v1 → 重新 install 更新 v2 → reload → uninstall`。`full-flow.spec.ts` 的 lifecycle 用例在支持专用 `reload` 的 Windows R1 宿主上直接走 `reload`，仅在不支持 `reload` 的旧宿主/Android phase 1 APK 上显式降级 `deactivate` + `activate` 并记录 `reload-dedicated-method` gap；`patch-install.spec.ts` 覆盖依赖移除、path-pinned `localOverrides` override、重复 `changed:false`、记录清理与 uninstall 后 `stale_context`，非 Windows/旧宿主以 `patch-install-host` gap skip；`business`（需 `capabilities.eval=true`）与 `plugin-ui.spec.ts`（需 `frontend.kind=cdp` 与 `frontendCdp=true`）在无对应能力的最小宿主上显式 skip 并写入产物 gap，不冒充通过；`capabilities.spec.ts` 验证 `frontendCdp === (frontend.kind === 'cdp')`、Windows local 目标 `executablePlugins=true` 与 false 能力位返回 `unsupported_capability`/`cdp_unavailable`；`android.spec.ts` 通过 `BILIMUSIC_TESTBED_ANDROID_APK` 接入真实 `endpoint.android` fixture（默认 AVD `Medium_Phone_36`，ephemeral profile，adb 转发；设置该变量时 `vitest.config.mts` 关闭 e2e 文件并行避免应用级单实例锁 `lock_busy`），在模拟器 phase 1 最小模式验证 `android/phase1`（hello/platform/offline/frontend/capabilities、state、`cdp_unavailable`）与 `full-flow/android`（install v1 → 更新 v2 → reload 降级 → 重复 install changed:false → deactivate/activate → uninstall，close 观察到 owner exit record code 0）；`plugin-ui` 在 Android phase 1 最小模式按能力位 skip 并记 gap（pending `testbed-android-visible-host` 真实插件页 CDP evaluate/dom/screenshot）；未设置 `BILIMUSIC_TESTBED_ANDROID_APK` 时显式 skip 并登记 gap，`BILIMUSIC_TESTBED_BIN` 与 `BILIMUSIC_TESTBED_ANDROID_APK` 二选一（同时设置报错）；旧 APK 整套通过后重复运行曾复现宿主启动期 `views.open` 兼容性竞态（`package_incompatible`）；host-dev-2 在 `PluginSurfaceBridge` init 同步判定修复后，新 APK（sha256 `c131cbac…`）上完整真实宿主套件串行连续 3 次通过（当时每次 4 passed / 2 skipped）；2027-01-02 加入 `patch-install` 规格后旧 APK 回归通过（4 passed / 3 skipped，`patch-install` 以 `patch-install-host` gap skip）。`e2e/harness.spec.ts` 还覆盖 fixture 失败时 `result.json` 必须记录 `failed` 与 sanitized errors（回归测试）。默认产物写入被忽略的 `.local/e2e-artifacts/<run-id>/<test>/`。

本地真实宿主验证（2027-01-01，非 CI）：将 `BILIMUSIC_TESTBED_BIN` 指向 Windows debug `0.7.0` testbed 可执行文件后，真实宿主用例在本地通过，覆盖 `hello`/token 轮换、`shutdown`（越界码拒绝与 `close()` 观察到退出码 0）、`state`、`install`（含目标与本地路径依赖的 `resolvePackage` 二进制帧、preview/apply 与幂等 `changed: false`）、`activate`/`deactivate`、`catalog.revoke`/`catalog.expire`（经 `Session.request`）与 `uninstall`；`e2e/real-host/full-flow.spec.ts` 的 lifecycle 全流程（install v1 → 重新 install v2 → reload 降级为 `deactivate`+`activate` → 重复 install `changed:false` → `uninstall`）与 `capabilities.spec.ts` 能力诚实性用例通过，business/UI 用例按 hello 能力位显式 skip 并记录 gap。2027-01-02 在 C1（宿主 PR #534，当前 head `b2472342`；原 `3d38fa05` 因 #520 test-root 修复 rebase 强推）构建的 Windows debug testbed（非 CI，产物不入库）上：`capabilities/honesty` 观察到 `executablePlugins=true`、`frontend.kind=none`/`frontendCdp=false`，完整真实宿主套件通过（2 passed / 4 skipped，`plugin-runtime-execution` gap 不再登记）；Android phase 1 APK 在收紧后的六位全 `false` 断言下回归通过（4 passed / 2 skipped）。2027-01-02 在 `Medium_Phone_36` 模拟器（Android API 36）上：先用 host-dev-2 本地签名 phase 1 debug APK（sha256 `6e4774c3…`，canonical sidecar，产物不入库、非 CI）通过 `e2e/real-host/android.spec.ts` 的 `android/phase1` 与 `full-flow/android`、`capabilities.spec.ts` 与 `full-flow.spec.ts` lifecycle（真实宿主完整套件 4 passed / 2 skipped），`frontend.kind=none`/`frontendCdp=false` 使 `plugin-ui` 按能力位 skip 并写 gap；Windows 套件在更新后的 fixture 上也通过（2 passed / 4 skipped）。重复该 Android 套件时复现宿主启动期竞态（`install.preview` 偶发 `package_incompatible`：`views.open` 兼容性依赖 Kotlin `PluginSurfaceBridge.load` 异步设置的 `PRIVATE_WEBVIEW_SUPPORTED`）；host-dev-2 在 `PluginSurfaceBridge` init 同步调用 `setPrivateWebViewSupported(supportsPrivatePluginWebView(activity))` 修复并重出 debug APK（sha256 `c131cbac633d3861e5e49da273014c50fb62c7bce55e1ef78cb3d2902c93b6e8`，canonical sidecar，产物不入库、非 CI），在该新 APK 上串行连续 3 次完整真实宿主套件全绿（每次 4 passed / 2 skipped，无残留进程），旧 APK 已作废。2027-01-02 在 host PR 栈 P1a #536（`dc3c57b4`，含 `2350a9d3`）/ P1b #537（`3ae21c4d`）/ R1 #538（`a62ed0c5`，基于 C1 `b2472342` 与 `upstream/main` `1be03a78`）构建的 Windows debug testbed（sha256 `0b891e2b…`，非 CI，产物不入库）上：完整 `pnpm run e2e` 20 passed / 1 expected fail / 4 skipped（真实宿主 3 passed / 4 skipped），`full-flow/lifecycle` 使用专用 `reload`（省略 id 由安装记录解析 target）且无 `reload-dedicated-method` gap，`full-flow/patch-install` 通过（初始 manifest 依赖移除、path-pinned `localOverrides` v2 override、重复 `changed:false`、记录依赖移除、uninstall 后 `stale_context`）；Android phase 1 旧 APK 回归完整 `pnpm run e2e` 19 passed / 1 expected fail / 5 skipped（真实宿主 4 passed / 3 skipped，`full-flow/android` 仍降级 reload 并记 gap，`patch-install` 以 `patch-install-host` gap skip）。CI 未设置 `BILIMUSIC_TESTBED_BIN`/`BILIMUSIC_TESTBED_ANDROID_APK` 时仍显式 skip，不把本地结果计入 CI；`busy-single-session`、`resolve-timeout-late-frame`、`spawn-ready-timeout-cleanup` 的 ready 超时清理、`eval`、业务与前端 CDP 真实验证（需宿主 E1b/E2/visible-window-host）、Android 旧 APK 的 `patchInstall`/专用 `reload` 以及真实 Android 设备与可见宿主插件页 CDP 仍是 gap。
