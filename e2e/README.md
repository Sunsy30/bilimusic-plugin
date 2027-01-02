# e2e

契约 E2E：MCP 客户端 ↔ mock host，不驱动真实 UI。

必测场景（首个 E2E PR 落地）：

1. `initialize → tools/list → tools/call`，含分页与结构化错误。
2. 工具注册、重复注册冲突、注销与重载。
3. 未在 `tools/list` 列出的工具仍可调用，但调用前重校验权限。
4. 插件停用/卸载/撤权后工具消失、在途调用被取消、迟到结果丢弃；账号切换终止客户端会话。
5. FTS 构建 → 序列化 → 加载 → 查询 → 命中回到原文。
6. 产物检查：`.bmplugin` 只含允许文件、权限是 SDK 权限子集、`minAppVersion` 过闸。

失败输出必须包含场景名、脱敏后的请求/响应摘要与 mock host 状态转储；不打印用户内容或 token。

## @bilimusic/plugin-testbed-client 客户端全链路 E2E

`e2e/testbed-client.spec.ts` 在 e2e 项目（`pnpm run e2e`）中走真实 WebSocket wire、真实子进程与 fake adb，覆盖客户端全链路；测试名引用共享场景 ID：

- `auth-token-rotation` / `busy-single-session` / `shutdown-exit-code`：stub server 真实连接、一次性 token 轮换、单会话 busy、shutdown 退出码与会话关闭。
- `resolve-package-adjacent-binary` / `install-idempotent-changed-false` / `state-after-revoke`：本地包 resolvePackage 相邻二进制帧、幂等 install 与 revoked state。
- `eval-hide-deep-oracle` / `eval-result-too-large`：hideDeep 哨兵还原与大小限制拒绝。
- `spawn-ready-timeout-cleanup`：真实 fake testbed 子进程的 ready 文件连接、超时错误与进程树/临时目录清理。
- `launch-single-instance-dual-task`：fake adb 双任务，第二次启动 `lock_busy` 不影响首个会话/记录/清理。
- 真实宿主/真机 E2E：设置 `BILIMUSIC_TESTBED_BIN`（本地 Windows 可执行文件）或 `BILIMUSIC_TESTBED_ANDROID_APK`（本地 Android 签名 debug APK 及其 canonical sidecar，AVD 默认 `Medium_Phone_36`，可用 `BILIMUSIC_TESTBED_ANDROID_AVD`/`BILIMUSIC_TESTBED_ANDROID_ADB` 覆盖）时运行真实宿主连接测试，覆盖 token 轮换/重连、`shutdown` 退出码、`state`、`install`（目标插件 + 本地依赖的 `resolvePackage` 二进制帧、preview/apply、重复 apply `changed: false`）、`activate`/`deactivate`、`catalog.revoke`/`catalog.expire`（经 `Session.request`）与 `uninstall`。2027-01-01 已在本地 Windows debug `0.7.0` 宿主通过（非 CI）；2027-01-02 在 `Medium_Phone_36` 模拟器（host-dev-2 本地签名 phase 1 debug APK，产物不入库）首次整套通过 `real-host/android.spec.ts` 的 phase 1 能力诚实与 lifecycle 流程及完整真实宿主套件（4 passed / 2 skipped），重复运行时复现宿主启动期 `views.open` 兼容性标志异步初始化竞态（首个 `install.preview` 间歇返回 `package_incompatible`）；host-dev-2 在 `PluginSurfaceBridge` init 同步判定修复并重出 APK（sha256 `c131cbac…`）后，完整真实宿主套件串行连续 3 次全绿（每次 4 passed / 2 skipped，无残留进程，旧 APK `6e4774c3…` 已作废）；结果与 fake adb 合同测试分开记录（非 CI，真机未测）。两个真实宿主目标都未设置时（包括 CI）显式 skip，并在[兼容矩阵](../docs/testbed-compatibility.md)记为 gap，不能用 stub/fake 结果冒充通过；同时设置两个目标会明确报错。`busy-single-session`、`resolve-timeout-late-frame`、ready 超时清理、`patchInstall`/`eval` 与真实 Android 可见插件页 CDP 仍待宿主可用后补，无设备 CI 显式 skip。

该套件属于 `ci-local.ts push` 检查（`pnpm run e2e` 在 `test` 之后、`package` 之前运行）：本地 pre-push 钩子与 PR CI 的 Ubuntu Node 24 `checks` job 都会执行；Windows 与 Node 22 的 `push-runtime` 不重复运行。真实宿主/真机场景在对应环境变量或设备缺失时显式 skip，不影响 PR 通过，但始终在[兼容矩阵](../docs/testbed-compatibility.md)中记为 gap。本地如需跑真实宿主，将 `BILIMUSIC_TESTBED_BIN` 设为本机 Windows debug testbed 可执行文件路径，或将 `BILIMUSIC_TESTBED_ANDROID_APK` 设为本地 Android 签名 debug APK 路径（附 `<apk>.sidecar.json`，模拟器 `Medium_Phone_36` 可通过 `ANDROID_HOME`/`ANDROID_AVD_HOME` 或已启动设备提供）后运行 `pnpm run e2e`（非 CI，结果单独记录，不计作 CI 通过）。Android 包有应用级单实例锁，设置 `BILIMUSIC_TESTBED_ANDROID_APK` 时 `vitest.config.mts` 自动关闭 e2e 文件并行，避免并发启动触发 `lock_busy`。

失败输出与断言不得打印 token、凭据或用户内容；场景结果按 stub/wire/fake adb 与真实宿主/真机分开记录。

## 真实宿主全流程 E2E（`e2e/real-host/`）

`e2e/real-host/` 提供面向插件真实宿主测试的全流程 spec 结构，对齐 Playwright E2E 的工作方式，插件作者可直接复制到自己的插件仓库：

| Playwright 习惯                     | 本仓库实现                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test.extend` fixtures / 每用例隔离 | `fixtures/real-host.ts` 的 `test` 扩展：每个用例临时创建探针插件项目（`fixtures/plugin-project.ts`，含 `bmplugin.config.mjs` 与 `dist/plugin/dev/build`）；Windows 以 `endpoint: 'spawn'` 启动独立 testbed 临时 profile，Android 以 `endpoint.android` 选择 `Medium_Phone_36` AVD/APK、ephemeral profile 并经 adb 转发控制连接；用例结束关闭 CDP/会话/进程或 Android 实例并清理临时目录，Android 关闭校验 owner `exit.json`（`observed:'record'`、`code:0`），卸载/重置与清理失败会使用例失败 |
| `page.getBy...` 与自动等待断言      | `fixtures/driver.ts` 的 `pluginState(driver, id)`（`toBeInstalled`/`toHaveVersion`/`toHaveActive`/`toBeAbsent`）、`businessProbe(driver)` 与 `evalLocator(...)`：基于 `expect.poll` 轮询 `state`/`eval`，失败时附最近观测值；错误断言只按 `code` 分支                                                                                                                                                                                                                                         |
| trace / screenshot / 日志产物       | `fixtures/artifacts.ts` 为每次尝试在 `.local/e2e-artifacts/<run-id>/<test>-<pid>-<attempt>-<rand>/` 写入 `trace.ndjson`、`logs.txt`、`result.json`、真实 CDP 截图 PNG（仅作 UI 调试与布局断言证据）与单用例复现命令；敏感键值（token/authorization/secret/password/cookie/credential/apiKey）统一脱敏，超长字符串/数组截断                                                                                                                                                                    |
| retries / timeouts                  | `realHostTestOptions()` 读取 `BILIMUSIC_E2E_RETRIES`（默认 0）与 `BILIMUSIC_E2E_TEST_TIMEOUT_MS`（默认 120000）；`BILIMUSIC_E2E_READY_TIMEOUT_MS`、`BILIMUSIC_E2E_REQUEST_TIMEOUT_MS`、`BILIMUSIC_E2E_RESOLVE_TIMEOUT_MS`、`BILIMUSIC_E2E_POLL_TIMEOUT_MS`、`BILIMUSIC_E2E_POLL_INTERVAL_MS` 分别控制启动、请求、本地包解析与轮询                                                                                                                                                             |
| 单用例复现                          | 失败产物 `result.json` 的 `repro` 字段给出可复制命令：`pnpm exec vitest run --project e2e <文件> -t "^<完整用例名>$"`；设置 `BILIMUSIC_E2E_RUN_ID` 可固定产物子目录                                                                                                                                                                                                                                                                                                                           |
| 能力缺失显式 skip + gap 登记        | `requireEvalCapability` / `requireFrontendCdp` 读取 `hello.capabilities`，不满足时记录 gap（写入 `result.json` 的 `gaps` 与 `trace.ndjson`）、调用 `ctx.skip(reason)` 并标记产物为 skipped；未设置真实宿主目标（`BILIMUSIC_TESTBED_BIN` 与 `BILIMUSIC_TESTBED_ANDROID_APK`）时真实宿主用例在 CI 显式 skip，stub/fake 不算真实宿主通过                                                                                                                                                         |

用例与流程（`install v1 → 更新 v2 → reload → 再验证业务 → uninstall`）：

- `full-flow.spec.ts` 的 `full-flow/lifecycle`：在真实宿主上验证 `preview` 不改状态、`install` v1（`changed:true`、解析 1.0.0、激活且 enabled）、目标更新为 v2（重建本地包后重新 `install`，`changed:true`、解析 2.0.0、不重复安装）、`reload`（Windows R1 宿主走专用 `reload`，省略 id 按安装记录解析 target；旧宿主/Android phase 1 APK 降级 `deactivate`+`activate` 并记 `reload-dedicated-method` gap）、重复 `install` 同版本 `changed:false`、`deactivate`/`activate`、`uninstall` 清空状态。
- `patch-install.spec.ts` 的 `full-flow/patch-install`：需要宿主支持 `patchInstall`（Windows R1 栈；Android phase 1 旧 APK 不支持时记录 `patch-install-host` gap 并 skip，`e2e/real-host/patch-install.spec.ts`）。先验证未安装时 `patchInstall()` 返回 `stale_context`；`install` 带 manifest 直接依赖 `e2e.dep` `^1.0.0` 的目标、解析并激活双方、目标 manifest dependencies 对齐；`patchInstall({remove})` 移除初始依赖（覆盖安装记录尚无 `dependencies` 时从 catalog manifest 推导旧依赖）；用 `localOverrides` 以 path-pinned `^2.0.0` override 依赖到 2.0.0，重复相同请求断言 `changed:false`；再移除依赖验证安装记录 `dependencies` 清理；`uninstall` 后 `patchInstall()` 返回 `stale_context`。
- `full-flow.spec.ts` 的 `full-flow/business`：需要 `capabilities.eval=true`。在 install v1、更新 v2、reload 后分别用 `session.eval('plugin.businessProbe()')` 断言版本与 `activationCount`（新上下文重新从 1 开始，证明 reload 重建后端上下文而非仅前端刷新）；`deactivate` 后 eval 必须返回 `stale_context`，再次 `activate` 后探针恢复；最后 `uninstall`。最小 r6 宿主无 eval 时显式 skip 并记 gap，必须在宿主 E1b/E2/visible-window-host（Windows 优先，随后 Android 模拟器）真实运行通过。
- `plugin-ui.spec.ts`：需要 `frontend.kind="cdp"` 且 `capabilities.frontendCdp=true`。install 后以稳定目标字段 `{target: {plugin: '<plugin id>'}}` 选择插件页（Android `adb-webview` 的 `/json/list` 可能同时聚合主 WebView 与插件 WebView 目标，不依赖目标顺序、数量或 `index`；无匹配/多目标时客户端 fail-closed）、捕获 `ui-after-install` 截图，更新 v2 并 reload 后再捕获 `ui-after-reload` 截图，最后卸载；截图要求插件 WebView 已挂载且可见。Android phase 1 最小控制模式主窗口为 `about:blank`、不挂载插件页且如实上报 `frontend.kind=none`/`frontendCdp=false`，因此 `plugin-ui` 在该模式按能力位显式 skip 并记 gap（pending `testbed-android-visible-host`）；真实插件页（SurfaceControlViewHost）CDP evaluate/dom/screenshot 在 `testbed-android-visible-host` 的 Android 可见窗口宿主验收（内嵌生产前端，真实 BiliMusic 前端经 `extension_open_view`/`extension_layout_view` 挂载，届时不再 skip）。若 Windows/Android 可见宿主实现 testbed-only 自动打开 target 插件声明页，必须走与 `extension_open_view` 相同运行时路径并写入合同/fixtures/矩阵；否则 E2E 通过真实 UI/CDP 交互开页。Windows 最小宿主无 CDP 时同样显式 skip 并记 gap，不得用 stub 页面或假截图替代。
- `capabilities.spec.ts`：校验六个能力位为布尔值及 `frontendCdp === (frontend.kind === "cdp")`；本地 Windows 目标（C1 / 宿主 PR #534 起）断言 `executablePlugins=true`；宿主声明 `eval:false` 时真实 `session.eval` 必须返回 `unsupported_capability`，`frontendCdp:false` 或 `frontend.kind!=="cdp"` 时 `testbed.cdp.config()` 必须返回 `cdp_unavailable`，把能力诚实性固化为真实宿主断言。
- `android.spec.ts`：phase 1 最小控制模式锁定六个能力位全 `false`（`frontendCdp === (frontend.kind === "cdp")`）并通过真实 `endpoint.android` fixture 连接 Android 模拟器（默认 `Medium_Phone_36`）上的本地签名 phase 1 debug APK（需同时提供 canonical `<apk>.sidecar.json`，本地产物不入库；未设置 `BILIMUSIC_TESTBED_ANDROID_APK` 时显式 skip 并登记 gap）。覆盖：① `android/phase1`——启动组件由客户端 `resolve-activity` 解析、run-as bootstrap、版本化 `applicationId` 的 ready/`hello.platform="android"`、`environment.offline:true`、`frontend:{kind:"none",capabilities:[]}`、`capabilities.frontendCdp:false` 与六项能力位为布尔值、`state` 可用、`testbed.cdp.config()` 返回 `cdp_unavailable`；② `full-flow/android`——在 phase 1 最小模式上执行 `install v1 → 更新 v2 → reload（旧 APK 未实现专用方法时降级 `deactivate`+`activate` 并记 gap）→ uninstall` 全流程；`patch-install` 在旧 APK 上以 `patch-install-host` gap skip。每个用例 teardown 都校验 `shutdown` 后观察到 owner `exit.json`（`code:0`、`observed:'record'`）并完成 ephemeral profile/转发清理。phase 1 不加载主前端、不挂载真实插件页，`plugin-ui` 按能力位 skip 并记 gap（pending `testbed-android-visible-host`）；真实插件页（SurfaceControlViewHost）CDP evaluate/dom/screenshot 归后续 `testbed-android-visible-host`（Android 可见窗口宿主内嵌生产前端，经 `extension_open_view`/`extension_layout_view` 挂载），届时在 `Medium_Phone_36` 上跑通后 `plugin-ui` 不再 skip。host-dev-2 另以模拟器脚本验证 host 侧锁/`lock_busy`/bootstrap 一次性消费/TTL/普通启动隔离/冷热启动等行为（见决策 `testbed-android-implementation-decisions@r3` §6），与客户端 E2E 及 fake adb 结果分开记录。
- `e2e/harness.spec.ts`：CI 中运行的结构自检，覆盖 artifact 脱敏/截断、`result.json`/`trace.ndjson`/`logs.txt`/截图写入、失败重试元数据、复现命令与探针插件生成代码；并含 fixture 失败状态回归测试（失败用例在清理阶段被标记，`result.json` 必须为 `failed` 且含脱敏 `errors`，不能写成 `passed`）与 manifest dependencies/本地依赖包生成回归（`e2e/fixtures/plugin-project.ts` 支持 `dependencies` 与 `./deps/<id>` 本地依赖包，`writeDependencyBuild` 可更新依赖版本）。

合同依据与降级状态（2027-01-01 host-dev-1 裁定，journal #1463；wire 与 host-dev-2 对齐；2027-01-02 增补 Android 最小模式/可见宿主分段裁定）：

- **Android 最小控制模式与可见宿主分段（2027-01-02 host-dev-1 裁定）：** Android phase 1（`testbed-android-host-phase1`）只做最小控制模式：主窗口 `about:blank`、不加载主前端、不挂载真实插件页、不新增 Android 专属控制方法，如实上报 `frontend.kind=none`/`frontendCdp=false`；`plugin-ui` 在 Android 最小模式上按能力位 skip 并记 gap（不算失败也不算通过）。真实插件页 CDP 是必修验收，归 `testbed-android-visible-host`（owner host-dev-2，collaborator plugin-dev，dependsOn phase 1）：Android 可见窗口宿主内嵌生产前端，真实 BiliMusic 前端经既有 `extension_open_view`/`extension_layout_view` 挂载插件页，客户端经 adb 转发 `@webview_devtools_remote_<renderer pid>` 连接插件页 WebView，evaluate/dom/截图在 `Medium_Phone_36` 上验收，届时 `plugin-ui` 不再 skip。确定性 testbed-only 自动开页若实现须走与 `extension_open_view` 相同运行时路径并写入合同/fixtures/矩阵，Windows 与 Android 共享；否则 E2E 用真实 UI/CDP 交互开页。
- **目标插件更新** = 用新版本重新 `install`（`localOverrides` 含 target，宿主按 `*` 解析新版本并全量重置），**不是** `patchInstall`（无 target 字段，target 不得出现在 `override`/`remove`/`localOverrides`），也没有 `update`/`rollback` 方法。
- **reload** = 共享计划的 `reload {id?}`：只 deactivate/activate 并重建后端上下文，不重新安装，等价一次 `deactivate` + `activate`；请求 `{id?}`，成功 `{ok:true,id,active:true}`（省略 id 返回宿主解析的当前 target），错误沿用 `invalid_request`/`not_installed`/`stale_context`，不新增错误码。客户端 `session.reload(id?)` 已实现并有 stub 合同测试；host PR #538（R1，`a62ed0c5`，依赖 P1a 安装记录）已在 Windows testbed 实现（省略 id 由安装记录解析当前 target；显式未知/未安装 id 返回 `not_installed`；无/坏记录或 target 未激活/未安装返回 `stale_context`），2027-01-02 R1 Windows 真实宿主 E2E 直接走专用 `reload`；#514 fixtures 仍未补 reload 样例。对仍不支持该方法的旧宿主/Android phase 1 旧 APK，`TestbedSessionDriver.reload(id)` 收到 `unsupported_capability` 时显式降级为 `deactivate` + `activate`（省略 id 直接重抛），在 trace/`result.json` 记录 `reload-dedicated-method` gap，并在兼容矩阵 G5/G19/G20 标注；宿主实现后自动改走真实 `reload`。
- **patchInstall**：host PR #537（P1b，`3ae21c4d`，依赖 P1a #536 安装记录）已在 Windows testbed 实现，`TestbedSessionDriver.patchInstall(options)` 包装 `session.patchInstall`；target 不得出现在 `override`/`remove`/`localOverrides`，只改非目标直接依赖，重复请求幂等 `changed:false`，缺失/坏记录或 target 未激活/未安装返回 `stale_context`；Android phase 1 旧 APK 以 `patch-install-host` gap skip。

运行方式：

```sh
# CI / 无真实宿主：真实宿主用例显式 skip，harness 自检运行
pnpm run e2e

# 本地 Windows 真实宿主（非 CI；结果单独记录，不计作 CI 通过）
BILIMUSIC_TESTBED_BIN=<path-to-debug-testbed.exe> pnpm run e2e

# 本地 Android 模拟器真实宿主（非 CI；本地签名 debug APK + <apk>.sidecar.json，不入库）
ANDROID_HOME=<android-sdk> ANDROID_AVD_HOME=<avd-root> \
BILIMUSIC_TESTBED_ANDROID_APK=<path-to-testbed-debug.apk> pnpm run e2e

# 可选：显式 AVD / adb 路径，或固定产物目录 / 开启重试或单用例复现
BILIMUSIC_TESTBED_ANDROID_APK=<path> BILIMUSIC_TESTBED_ANDROID_AVD=Medium_Phone_36 \
BILIMUSIC_TESTBED_ANDROID_ADB=<path-to-adb> pnpm run e2e
BILIMUSIC_TESTBED_BIN=<path> BILIMUSIC_E2E_RUN_ID=local-run BILIMUSIC_E2E_RETRIES=1 pnpm run e2e
```

`BILIMUSIC_TESTBED_BIN` 与 `BILIMUSIC_TESTBED_ANDROID_APK` 二选一；Android 运行时如果模拟器尚未启动，客户端会按 `ANDROID_HOME` 解析 `emulator` 并用 AVD 名启动 `Medium_Phone_36`（`ANDROID_AVD_HOME`/已有设备亦可）。已启动模拟器直接复用，不停止其他任务。

产物默认写入 `.local/e2e-artifacts/`（已被 git 忽略，不提交）；每次尝试的 `result.json` 记录 `status`（passed/failed/skipped）、`host` 身份与能力位、`gaps`、`errors`、`artifacts` 与 `repro`。失败时 fixture 会在清理阶段读取 task 失败状态标记 failed（`result.json` 为 `failed` 并含脱敏 `errors`），并在关闭 CDP 前若宿主支持 frontend CDP 则额外截取 `failure` 截图，否则记录 `screenshot.unavailable`；真实宿主用例在关闭时会校验 Windows 自启动 testbed 以退出码 0 结束且无残留进程，Android 则校验关闭返回 `observed:'record'` 且 `code:0` 并完成临时 profile/转发清理。
