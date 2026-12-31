# Testbed 兼容矩阵

> 适用包：`@bilimusic/plugin-testbed-client`
> 当前合同：`bilimusic.plugin-testbed/1`（控制协议 `v: 1`）
> 当前客户端版本：`0.1.0`（workspace，尚未首次发布到 npm）
> 维护方：plugin-dev
> 最近核对：2027-01-01
> 相关文档：[plugin-testbed-client README](../packages/plugin-testbed-client/README.md)、[E2E 场景说明](../e2e/README.md)、[版本与发布](releasing.md)

本文件是 testbed 兼容矩阵的仓库内规范来源。矩阵按 **testbed 合同版本 × 宿主版本/发行版本 × 客户端版本** 维护，列出支持的方法、能力位、共享 fixtures 来源与 revision、共享行为场景覆盖和已知缺口。项目 pm-channel 文档 `plugin-testbed-client-compat-matrix` 同步记录历史变更，两者内容不一致时以本文件为准并修正另一方。

**严格口径：** 客户端只接受 `contract === 'bilimusic.plugin-testbed/1'` 且控制协议 `v === 1` 的宿主。本文件未列出的合同版本或控制协议版本一律不受支持：`hello.contract` 不匹配报 `contract_mismatch`，控制帧 `v !== 1` 也报 `contract_mismatch`。新增或破坏性修改合同必须更新本矩阵、客户端常量 `src/contract.ts`、宿主合同实现、fixtures 与校验测试；不能只改其中一侧。

## 1. 版本矩阵

| Testbed 合同版本             | 控制协议                         | 宿主版本 / 发行版本                                                                                                                     | 宿主平台与构建                                                                                                                               | 客户端版本范围                                                                   | 状态与说明                                                                                      |
| ---------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `bilimusic.plugin-testbed/1` | `v: 1`（`PROTOCOL_VERSION = 1`） | BiliMusic Desktop `0.7.0`：本矩阵核对 `upstream/main` `1be03a785e49b333e7c1b894b6916b0fef33785d`；最新正式发行 `v0.7.0` 标签 `f337d803` | Windows debug 构建，Cargo feature `plugin-testbed`（非默认 feature，release 构建启用会编译失败）；Android 宿主实现未合入；macOS/Linux 未实现 | `@bilimusic/plugin-testbed-client@0.1.0`（workspace 当前唯一版本；未发布到 npm） | 当前唯一支持的 testbed 合同版本。正式发行版不包含 testbed；真实宿主与真机 E2E 仍为 gap（见 §5） |

版本口径：

- 宿主 `hello.hostVersion` / ready 记录的 `hostVersion` 取自桌面应用包版本（本矩阵核对时为 `0.7.0`）；准备 Android APK 时可用 sidecar 的 `hostVersion` 或 `versionName` 与预期版本比对。fixtures 内使用 `0.0.0-fixture` 作为占位版本，不代表真实发行版。
- 宿主 `hostApiVersion` 当前为 `2`（由宿主 ready 记录与 Android APK sidecar 提供）。客户端在 Android 路径上，当 prepared sidecar 与 ready/hello 都提供 `hostApiVersion` 时要求一致，否则报 `testbed_version_mismatch`；本地路径当前仅解析并保留可选字段，不强制校验（见 §5 G3）。
- 正式发行版（含 `v0.7.0`）走 release 构建，不包含 `plugin-testbed` feature，因此不提供 testbed 端点或控制方法；不要把正式发行版当作 testbed 宿主。
- 平台：Windows 宿主的 `hello.platform` 当前省略（字段可选），ready 记录 `platform` 为运行平台；Android 宿主必须上报 `platform: "android"`，客户端 Android 环境强制校验，缺失或不符按 fail-closed 报错。
- 未列出的宿主版本不等于“不支持合同”；同一合同版本下，宿主只要合同与控制协议匹配即可连接，但能力位和方法支持以 §1.1、§1.2 与宿主实际响应为准。每次宿主版本或合同变更都要更新本表。

### 1.1 能力位（`hello.capabilities.*`）

六个标准能力位在宿主 `upstream/main` `1be03a78` 的 `Capabilities::default()` 中均为 `false`；客户端解析 `hello` 时保留这些字段并忽略未知字段。能力位为 `false` 不代表控制方法一定不可用（例如 `state`/`install` 当前已实现但没有对应能力位），客户端不应仅凭能力位拒绝这些方法；调用宿主未实现的方法由宿主返回 `unsupported_capability`。

| 能力位              | 宿主 `0.7.0`（`1be03a78`） | 客户端 `0.1.0` 处理                                         | 说明                                                     |
| ------------------- | -------------------------- | ----------------------------------------------------------- | -------------------------------------------------------- |
| `executablePlugins` | `false`                    | 解析并保留，不据此阻断                                      | 可执行插件能力尚未启用                                   |
| `blob`              | `false`                    | 解析并保留，不据此阻断                                      | 大对象/blob 能力未启用                                   |
| `mcp`               | `false`                    | 解析并保留，不据此阻断                                      | MCP 能力未启用                                           |
| `eval`              | `false`                    | 解析并保留；`session.eval` 已实现但真实宿主尚无 `eval` 方法 | 宿主对 `eval` 返回 `unsupported_capability`（见 §5 G11） |
| `audit`             | `false`                    | 解析并保留，不据此阻断                                      | 审计能力未启用                                           |
| `frontendCdp`       | `false`                    | 解析并保留；CDP 辅助仍按前端描述与 `env.cdp` 决定可用性     | 宿主前端 CDP 能力未启用                                  |

### 1.2 方法兼容性

方向列中 `client→host` 表示客户端发送的控制请求，`host→client` 表示宿主发起的请求。宿主列为 `upstream/main` `1be03a78`（`0.7.0` debug）的实际实现；客户端列为 `0.1.0` 的公开 API 与合同测试覆盖。

| 方法             | 方向                | 宿主支持（`0.7.0` / `1be03a78`）                                                                                                                                     | 客户端 `0.1.0`                                                                             | 验证与缺口                                                                           |
| ---------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| `hello`          | host→client（握手） | 支持；要求 `contract`、`hostVersion`、`sessionId`、`capabilities`、`frontend`、`environment.offline: true`；Windows 省略 `platform`                                  | 支持并校验合同、必填字段与环境断言；Android 环境要求 `platform: "android"`                 | 合同测试 `lifecycle`/`android`、全链路 E2E stub/spawn/fake adb；真实宿主 gap         |
| `shutdown`       | client→host         | 支持；`params.code` 缺省 `0`，允许 `0..=125`，越界返回 `invalid_request`                                                                                             | 实现 `testbed.close()`/会话关闭，校验退出码范围                                            | 合同测试 `lifecycle`、E2E stub 与 spawn；真实宿主 gap                                |
| `state`          | client→host         | 支持；返回目录/已安装/激活/授权状态快照                                                                                                                              | 实现 `testbed.state()`，严格校验返回结构                                                   | 合同测试 `install`（含 revoked/catalog 形状）、E2E stub；真实宿主 gap                |
| `install`        | client→host         | 支持；`preview`/`apply`、`grants`、`localOverrides` 与 `resolvePackage` 往返                                                                                         | 实现 `testbed.install()`、preview 与本地覆盖快照                                           | 合同测试 `install`/`local-packages`/`resolve-protocol`、E2E stub+spawn；真实宿主 gap |
| `activate`       | client→host         | 支持；`params.id`                                                                                                                                                    | 实现 `testbed.activate()`                                                                  | 合同测试 `install`、E2E stub；真实宿主 gap                                           |
| `deactivate`     | client→host         | 支持；`params.id`                                                                                                                                                    | 实现 `testbed.deactivate()`                                                                | 合同测试 `install`、E2E stub；真实宿主 gap                                           |
| `uninstall`      | client→host         | 支持；`params.id` 与可选 `retainPrivate`（缺省 `true`）                                                                                                              | 实现 `testbed.uninstall()`                                                                 | 合同测试 `install`、E2E stub；真实宿主 gap                                           |
| `catalog.expire` | client→host         | 支持；无业务参数，客户端 API 当前未暴露                                                                                                                              | 无公开客户端包装（M-DEV-01 范围外）                                                        | 宿主 `control.rs` 测试；合同测试未覆盖该请求（通过 `state` 覆盖过期目录形状）        |
| `catalog.revoke` | client→host         | 支持；`params.id` 与 `params.version`（semver）                                                                                                                      | 无公开客户端包装（M-DEV-01 范围外）                                                        | 宿主 `control.rs` 测试；客户端通过 `state` 覆盖 revoked 形状                         |
| `resolvePackage` | host→client         | 支持发起；宿主 `client_error` 白名单已包含 `plugin_path_not_found`、`plugin_build_not_found`、`local_package_ambiguous`、`package_incompatible`（`1be03a78` 已合入） | 支持同一会话内应答：result header + 二进制帧或 `not_found`；并发、超时与迟到结果按合同处理 | 合同测试 `resolve-protocol`/`local-packages`/`install`、E2E stub+spawn；真实宿主 gap |
| `patchInstall`   | client→host         | 未实现；宿主对未知方法返回 `unsupported_capability`                                                                                                                  | 已按确认的 wire 合同实现 `testbed.patchInstall()`                                          | 合同测试 `install`（stub 覆盖）；宿主实现与真实 E2E 待补（§5 G10）                   |
| `eval`           | client→host         | 未实现；`capabilities.eval: false`，返回 `unsupported_capability`                                                                                                    | 已实现 `session.eval()`、`hideDeep` 哨兵与大小上限校验                                     | 合同测试 `eval`、E2E stub；宿主实现与真实 E2E 待补（§5 G11）                         |

其他握手/传输合同：

- HTTP 握手：端点 `/health` 与 `/session`（一次性 token、`401`/`403`/`409`/`429`/`503` 等认证/忙等错误透传）；会话关闭后宿主轮换 token，客户端需重读 token 文件。由合同测试 `lifecycle`、`ws` 与 E2E stub 覆盖；真实宿主 gap。
- 帧限制：`FRAME_LIMIT = 8 MiB`；超过限制报 `frame_too_large`。`shutdown` 退出码上限 `MAX_SHUTDOWN_CODE = 125`。
- 默认超时：ready / request / resolve 均为 `30_000 ms`，可通过环境配置覆盖（`request_timeout`、`resolve_timeout`、`ready_timeout`）。

## 2. Fixtures 来源、revision 与 pin

共享合同与行为 fixture 由宿主仓库 `licpp/BiliMusic-Desktop` 的 `testbed-contract-fixtures` 提供（客户端不自行定义 canonical 副本）。本包当前**尚未**把 pinned fixture 文件副本纳入仓库，客户端合同测试通过内部 stub 与共享场景 ID 对齐；建立 pinned 副本并校验 hash 仍为 gap（§5 G7）。在此之前，本矩阵记录已核对的来源 revision 与 SHA-256：

| Fixture 文件                                                | 来源 revision / 状态                                                                                                                       | SHA-256                                                            | 内容摘要                                                                                                                                                                      |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src-tauri/tests/fixtures/plugin-testbed/v1/contract.json`  | `licpp/BiliMusic-Desktop` `upstream/main` `1be03a785e49b333e7c1b894b6916b0fef33785d`（已合入基线）                                         | `5b8d644a4338f7dc35c5d2f7f56804ab6a2db17c2d834eccb1f12ebc75089ed3` | 合同版本、信封/错误形状、hello/ready/exit 基础样例                                                                                                                            |
| `src-tauri/tests/fixtures/plugin-testbed/v1/scenarios.json` | `licpp/BiliMusic-Desktop` `upstream/main` `1be03a785e49b333e7c1b894b6916b0fef33785d`（已合入基线）                                         | `123466c7ab2dc3dc643c50969e3ea1f1ceba9f30534be729b3a6be25588b9801` | 10 个共享行为场景（仅 `auth-token-rotation`、`shutdown-exit-code` 为 `covered`，其余为 `gap`）                                                                                |
| `src-tauri/tests/fixtures/plugin-testbed/v1/contract.json`  | PR `licpp/BiliMusic-Desktop#514` head `Sunsy30/BiliMusic-Desktop` `4867b2890df6264b2d5304b586afc18459351020`（2027-01-01 为 OPEN，待合入） | `ae1d4c523b8ed935ac3b3781f0fa252409ae5c4b0217d6ea109470b8bb44274d` | 增加 `control.methods` 请求/响应信封（`state`、`activate`、`deactivate`、`uninstall`、`catalog.expire`、`catalog.revoke`）与状态快照（uninitialized/empty/installed/revoked） |
| `src-tauri/tests/fixtures/plugin-testbed/v1/scenarios.json` | PR `licpp/BiliMusic-Desktop#514` head `4867b2890df6264b2d5304b586afc18459351020`（OPEN）                                                   | `cb698be9da0305e426162f9483618ef3c57bb044a45d492363b8232cbdbae934` | 增加第 11 个场景 `launch-single-instance-dual-task`（`gap`）；其余状态同上                                                                                                    |
| `src-tauri/tests/fixtures/plugin-testbed/v1/android.json`   | PR `licpp/BiliMusic-Desktop#514` head `4867b2890df6264b2d5304b586afc18459351020`（OPEN）                                                   | `4dfff09b42c4072b7da5ee0dcd06a15bffd968e6f5773bb4ef81ab2b0d8c4d49` | Android r4 样例：`ready`/`readyWithCdp`、`hello`/`helloWithCdp`、`bootstrap`、5 条 `launchFailures`、5 条 `exits`、`sidecar`                                                  |

pin 规则：

- PR #514 合入后，立即把来源 revision 改为合入后的 `upstream/main` commit 并重新核对 SHA-256；合入前若 PR head 变更，同样更新本表。
- 测试、fixture 与本文件不得引用本机绝对路径、worktree 或本地开发目录；需要外部文件时使用相对占位路径、固定 upstream commit/版本且校验 hash 的 pinned 副本，或公开地址。
- 客户端引入 pinned 副本时，需在 `packages/plugin-testbed-client/test/contract/` 下按共享场景 ID 对齐，并在本文件更新“客户端已引入”状态。

## 3. 共享行为场景覆盖

宿主 `scenarios.json` 的 `status` 反映宿主侧实现覆盖；客户端列区分内部合同测试（stub/fake）与全链路 E2E（真实 WebSocket wire、真实子进程、fake adb，不连接真实宿主）。真实宿主与真实 Android 设备/模拟器均为 gap（§5 G5/G6）。

| 场景 ID                            | 宿主 `scenarios.json` 状态（PR #514 head `4867b289`） | 客户端内部合同测试（stub/fake）                 | 客户端全链路 E2E（stub wire / spawn / fake adb）     | 真实宿主 / 真机                |
| ---------------------------------- | ----------------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------- | ------------------------------ |
| `auth-token-rotation`              | `covered`                                             | `lifecycle`、`ws`                               | `stub wire`：同用例标题                              | gap（真实宿主）                |
| `busy-single-session`              | `gap`                                                 | `lifecycle`                                     | `stub wire`：同用例标题                              | gap（真实宿主）                |
| `resolve-package-adjacent-binary`  | `gap`                                                 | `resolve-protocol`、`local-packages`、`install` | `stub wire`：同用例标题                              | gap（真实宿主）                |
| `resolve-timeout-late-frame`       | `gap`                                                 | `resolve-protocol`（超时与迟到结果忽略）        | 未单独覆盖                                           | gap（真实宿主）                |
| `install-idempotent-changed-false` | `gap`                                                 | `install`                                       | `stub wire`：同用例标题                              | gap（真实宿主）                |
| `state-after-revoke`               | `gap`                                                 | `install`                                       | `stub wire`：同用例标题                              | gap（真实宿主）                |
| `eval-hide-deep-oracle`            | `gap`                                                 | `eval`                                          | `stub wire`：同用例标题                              | gap（宿主无 `eval` 方法）      |
| `eval-result-too-large`            | `gap`                                                 | `eval`                                          | `stub wire`：同用例标题                              | gap（宿主无 `eval` 方法）      |
| `spawn-ready-timeout-cleanup`      | `gap`                                                 | `spawn`                                         | `spawned process`：正常连接与 ready 超时清理两个用例 | gap（真实宿主）                |
| `shutdown-exit-code`               | `covered`                                             | `lifecycle`                                     | `stub wire`：同用例标题                              | gap（真实宿主）                |
| `launch-single-instance-dual-task` | `gap`（PR #514 新增）                                 | `android`（双任务 `lock_busy`）                 | `fake adb`：同用例标题                               | gap（Android 宿主/真机未实现） |

客户端其他非共享场景覆盖（由内部合同测试与 E2E 覆盖，不计入宿主 `scenarios.json`）：

- `test/contract/lifecycle.test.ts`：一次性 token 附着与关闭后轮换、HTTP 认证错误透传、第二连接 `busy`、hello 前错误信封、hello 合同/版本/环境断言、ready 文件与环境变量优先级、`instances/*.json` 发现/歧义/选择、`enter`/`exit` 目标变更 reset、shutdown 参数校验。
- `test/contract/ws.test.ts`：WebSocket 帧、id 关联、协议错误、超时/关闭语义。
- `test/contract/install.test.ts`：`install` preview/apply、grants 与 `localOverrides` 上送、`patchInstall` 完整快照与省略缺失 optional、`state`/`activate`/`deactivate`/`uninstall`、幂等与 revoked 状态、错误透传与畸形响应拒绝。
- `test/contract/local-packages.test.ts`、`resolve-protocol.test.ts`：本地包（`.bmplugin`、目录、dev/production 回退）解析、缺失/损坏/不匹配/范围/平台错误、服务端 `resolvePackage` 协议往返、并发与超时、错误码映射与截断、未知方法 `unsupported_capability`。
- `test/contract/eval.test.ts`：默认参数与优先级、`hideDeep` 指针恢复与哨兵语义、成功/失败帧、`maxLength` 精确计算（含截断指针元数据）、本地参数校验、关闭后拒绝。
- `test/contract/android.test.ts`、`cdp.test.ts`、`semver.test.ts`、`spawn.test.ts`：Android 设备选择/AVD/sidecar/安装/forward/生命周期/清理/双任务/launch failure 与 exit 归属；CDP 发现、目标选择、自定义 connector 与 fail-closed；semver；本地进程 spawn 与进程树清理。
- `e2e/testbed-client.spec.ts`：见上表与 `e2e/README.md`；设置 `BILIMUSIC_TESTBED_BIN` 时运行真实 testbed 二进制连接测试，未设置显式 skip。

## 4. 已确认的合同口径（非临时）

- **错误只按 `code` 分支：** `message` 不保证稳定，测试与调用方不得断言具体 `message` 文案；远程错误保留 `code`/`message`/可选 `details`，未知 resolve 错误码按 fail-closed 映射为 `invalid_package`。宿主 `resolve.rs` 的 `client_error` 白名单已包含 `plugin_path_not_found`、`plugin_build_not_found`、`local_package_ambiguous`、`package_incompatible`（已于 `1be03a78` 合入）。
- **`patchInstall` wire 合同：** `{override: Record<id, range>, remove, localOverrides?, grants?}`，不含 `target` 或 `preview`；`remove` 优先，同一 id 不会同时出现在 `override` 与 `remove`；缺失路径的 optional 条目会被跳过且不写入 `override`/`remove`，也不删除当前已安装依赖。宿主尚未实现。
- **`localOverrides`：** 列出所有通过 `resolvePackage` override 提供字节的插件 id，包含目标插件（宿主按 `*` 解析，目标 id 不出现在 `dependencies` 与 `patchInstall.override` 中）及非目标路径固定直接依赖。
- **`eval` 结果：** 成功响应 `{value, hideDeep}`（当前合同不要求也不生成 `ok`/`durationMs`，未知字段忽略）；`{ok: false, error}` 或仅含 `error` 的帧抛 `TestbedError`；`hideDeep` 的 RFC 6901 指针必须指向 `null` 占位符，客户端替换为隐藏深度哨兵；大小按 `JSON.stringify({value, hideDeep})` 的 UTF-8 字节数校验 `maxLength`。宿主尚未实现 `eval` 方法且 `capabilities.eval` 为 `false`。
- **Grant 形状：** 当前合同为 `{name, scope?}`（宿主 `deny_unknown_fields`）；`allowDangerous`/审计扩展属于宿主 DEV-02b，客户端暂不发送或校验，保留扩展点。
- **合同演进纪律：** 同一合同版本只允许向后兼容变更（可选字段、新能力位、新方法）；新增必填字段、删除字段或改变既有语义必须升级合同版本或控制协议版本。临时口径必须在下节列明解除条件，不能默默当成稳定合同。

## 5. 临时口径与已知缺口

每条缺口在解除前都必须保留在本节；对应宿主能力或测试落地后，更新状态、验证方式与日期，并把已稳定内容移入 §4 或 §1。

| 编号 | 类别               | 当前临时口径 / 缺口                                                                                                                                                                                                                                                                              | 状态与解除条件                                                                      |
| ---- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| G1   | 实例发现           | `runDir`/`dataDir` 下的 `instances/*.json` 发现逻辑是临时口径，宿主尚未写入实例记录                                                                                                                                                                                                              | 临时口径；宿主实现实例记录后按实际目录对齐客户端与测试                              |
| G2   | 版本比对           | `hostVersion` 只有调用方提供（`env.hostVersion`）时才比较；hello 缺失 `hostVersion` 仍按 `protocol_error`，畸形值按协议错误                                                                                                                                                                      | 临时口径；D-38 落地后评估是否强制或改为范围匹配                                     |
| G3   | `hostApiVersion`   | 仅 Android 路径在 prepared sidecar 与 ready/hello 都提供时比对 `hostApiVersion`；本地路径仅保留可选字段，不强制校验                                                                                                                                                                              | 临时口径；宿主/客户端约定必填后改为强制比对并更新测试                               |
| G4   | 本地启动 pin       | `env.testbed` 暂不解析 D-38 的 `host-testbed.json` pin，也没有源码构建回退；只支持已有可执行文件/端点，传入目录报 `testbed_unavailable`                                                                                                                                                          | 临时口径；D-38 落地后补解析与错误映射                                               |
| G5   | 真实宿主 E2E       | `BILIMUSIC_TESTBED_BIN` 未设置时真实 testbed 二进制连接测试显式 skip；stub/fake 结果不代表真实宿主通过                                                                                                                                                                                           | 缺口；宿主 Windows debug testbed 可用后运行真实二进制并覆盖共享场景，结果同步本矩阵 |
| G6   | Android 真机 E2E   | Android 第一版仅由 fake adb/runtime 单元与 stub 合同测试覆盖，尚未在真实设备/模拟器执行；无设备 CI 必须显式跳过并记录                                                                                                                                                                            | 缺口；Android 宿主可用后补真机/模拟器 E2E；不得用 fake 结果冒充真机通过             |
| G7   | Fixtures pin       | 共享 fixtures 目前记录来源 revision/hash（§2），但本包尚未纳入 pinned 副本并按共享场景 ID 对齐                                                                                                                                                                                                   | 缺口；`testbed-contract-fixtures` 落地后按固定 revision/hash 引入副本并加校验       |
| G8   | 离线限制           | 宿主目前仅支持 `environment.offline: true`；客户端环境断言要求 `offline` 为 `true`                                                                                                                                                                                                               | 宿主限制；宿主支持在线前不宣称在线能力，客户端保持 fail-closed                      |
| G9   | 测试替身边界       | stub server、fake adb、fake Playwright 仅用于合同/全链路测试，证明客户端实现符合合同，不证明宿主或真机行为                                                                                                                                                                                       | 长期约束；真实宿主/真机结果必须单独记录                                             |
| G10  | `patchInstall`     | wire 合同已确认，客户端已实现并有 stub 合同测试；宿主 `1be03a78` 未实现该方法，返回 `unsupported_capability`                                                                                                                                                                                     | 缺口；宿主实现合入后跑真实宿主 E2E 并更新 §1.2                                      |
| G11  | `eval`             | 客户端已实现 `session.eval()`、哨兵与大小上限；宿主 `capabilities.eval: false` 且无 `eval` 方法，返回 `unsupported_capability`                                                                                                                                                                   | 缺口；宿主实现后跑真实宿主 E2E 并更新 §1.1/§1.2                                     |
| G12  | 授权扩展           | Grant 仅 `{name, scope?}`；`allowDangerous`/审计扩展属宿主 DEV-02b，客户端不发送也不校验                                                                                                                                                                                                         | 缺口；宿主 DEV-02b 落地并确认合同后扩展类型、测试与矩阵                             |
| G13  | Android 宿主行为   | Android bootstrap 使用 `run-as` 私有文件 `<profile>/run/bootstrap/<launchId>.json`，Intent 仅传一次性 `bilimusic.plugin.testbed.launchId`；客户端 fake adb 合同测试覆盖启动失败记录、全局单实例锁、bootstrap 一次性消费/TTL、profile marker 与 exit 归属（含双任务场景），但宿主侧对应行为未合入 | 缺口；Android 宿主实现后以真机/模拟器 E2E 验证，fake 结果不替代                     |
| G14  | Android 清理语义   | 归属未确认时客户端保守清理，不 `force-stop`、不删除 ephemeral profile；被拒绝的第二次启动或失败启动可能遗留空的临时 profile 目录，v1 接受该行为                                                                                                                                                  | 临时口径；需宿主或后续清理工具按 marker 回收，并补对应合同测试                      |
| G15  | Android `launchId` | Android 宿主必须上报 `ready.launchId`；缺少 `launchId` 的 ready 按 fail-closed 忽略并在超时后报 `ready_timeout`；其他 launchId 的 exit 记录不推断退出码                                                                                                                                          | 合同约束；宿主实现后由真机/模拟器 E2E 验证                                          |
| G16  | Android sidecar    | 规范路径为 `<apk>.sidecar.json`；旧 `<apk>.json` 仅作兼容回退并已弃用                                                                                                                                                                                                                            | 临时兼容；Android 宿主 canonical sidecar 落地后的下一个小版本移除旧回退             |
| G17  | 默认 CDP connector | 只能通过 Playwright 公共 Page API 的 URL/title 映射目标，无法读取 CDP target id；同一端点上 URL 与 title 均相同的多个页面、或目标不是 page/webview 时 fail-closed 报 `cdp_target_not_found`，需自定义 connector                                                                                  | 已知限制；Playwright 提供稳定 target 映射或宿主补齐信息后解除                       |
| G18  | Android 关闭语义   | 仅对仍打开的会话发送 `shutdown` 才等待 exit 记录；若调用方先手动关闭会话再调用 `Testbed.close()`，客户端只读取一次已有 `exit.json`，没有记录时返回 `{observed: 'none'}` 并执行清理                                                                                                               | 合同口径；宿主 Android 实现后由真机/模拟器 E2E 验证                                 |
| G19  | 宿主能力位与方法   | 六个标准能力位均为 `false`，但 `state`/`install`/`activate`/`deactivate`/`uninstall`/`catalog.*` 已可用；客户端不按能力位阻断这些方法，未知能力位忽略                                                                                                                                            | 临时口径；宿主启用对应能力位或建立方法级能力声明后同步本矩阵与客户端判断            |
| G20  | 宿主侧场景实现     | 宿主 `scenarios.json` 中仅 `auth-token-rotation`、`shutdown-exit-code` 为 `covered`，其余 9 个（含新增 `launch-single-instance-dual-task`）为 `gap`                                                                                                                                              | 缺口；宿主按场景补实现与 Rust 测试，更新 §3 状态列                                  |

## 6. 变更纪律与校验

本矩阵的变更规则：

1. **合同或控制协议版本变更：** 必须同时更新 §1 版本矩阵、客户端常量/类型、宿主合同实现、fixtures pin（§2）、共享场景（§3）与 `compat-matrix.test.ts`，并发布 pm-channel 文档 `plugin-testbed-client-compat-matrix` 新 revision。
2. **宿主版本或发行版变更：** 更新 §1 的宿主版本/来源 revision/日期，并核对 §1.1、§1.2、§3、§5 是否仍与宿主代码一致；正式发行版包含 testbed 或平台扩展时更新“发行版不含 testbed”的口径。
3. **客户端方法、能力位处理或错误码变更：** 同步更新 §1.2/§1.1/§4/§5 与 `packages/plugin-testbed-client/README.md`；行为变更必须带测试。
4. **缺口解除：** 不能直接删除 §5 行，应改为已解除说明、补验证测试/证据，再更新状态；真实宿主/真机 gap 只有在对应环境实际运行并通过后才能标记覆盖。
5. **README 链接：** `packages/plugin-testbed-client/README.md` 的“兼容矩阵与已知缺口”必须持续链接本文件；由校验测试检查。

自动校验入口（`packages/plugin-testbed-client/test/contract/compat-matrix.test.ts`，属于 contract 项目，随 `pnpm test` 与 CI 执行）：

- 读取本文件与 `src/contract.ts`、`packages/plugin-testbed-client/package.json`，断言本文件包含当前 `TESTBED_CONTRACT`、`PROTOCOL_VERSION` 对应的控制协议 `v: <n>`、当前客户端包名与版本号；
- 断言 §1.2 方法表包含当前客户端/合同列出的全部方法行（`shutdown`、`state`、`install`、`activate`、`deactivate`、`uninstall`、`catalog.expire`、`catalog.revoke`、`resolvePackage`、`patchInstall`、`eval`），§1.1 能力位表包含全部六个能力位行，§3 共享场景表包含全部共享场景 ID 行；
- 断言包 README 链接 `docs/testbed-compatibility.md`；
- 新增合同版本、方法、能力位或共享场景时，必须同时更新本文件与该校验测试，否则 CI 失败，防止矩阵遗漏当前合同版本。

本地常用验证命令（仓库根目录执行）：

```sh
pnpm exec vitest run --project contract packages/plugin-testbed-client
pnpm exec vitest run --project contract packages/plugin-testbed-client/test/contract/compat-matrix.test.ts
pnpm run e2e
pnpm test
pnpm run format:check
pnpm run lint
pnpm run typecheck
pnpm run check:readme
pnpm run check:changelog
pnpm run check:package
```

CI 覆盖：`ci-local.ts push`（本地 pre-push 与 PR CI 的 Ubuntu Node 24 job）依次运行 secrets、build、lint、format、typecheck、host-sdk、proto-drift、readme、changelog、test（unit + contract，含本矩阵校验）、e2e、package。真实宿主测试需要设置 `BILIMUSIC_TESTBED_BIN`；真实 Android 设备/模拟器 E2E 尚无 CI 环境，均按 §5 G5/G6 显式记为 gap，不用 skip 或 stub/fake 结果冒充通过。

## 7. 版本历史

| 日期       | 文档 / pm 文档版本                       | 合同版本                               | 宿主版本 / 来源                                                                                                                                                                            | 客户端版本                         | 变更                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------- | ---------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-12-29 | r1（初稿）                               | `bilimusic.plugin-testbed/1`           | 宿主 2026-12-29 开发分支                                                                                                                                                                   | 0.1.0 开发中（PR1）                | 建立矩阵、临时口径 gap 与共享场景覆盖表；fixture pin 待补                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 2026-12-29 | r2（PR2）                                | `bilimusic.plugin-testbed/1`           | 宿主 2026-12-29 开发分支                                                                                                                                                                   | 0.1.0 开发中（PR1+PR2）            | 更新方法与本地解析覆盖；记录 target `localOverrides`、`patchInstall` wire、resolve 错误码、Grant/eval 宿主缺口；补齐共享场景 stub 覆盖                                                                                                                                                                                                                                                                                                                                                                                         |
| 2026-12-29 | r3（PR2 口径确认）                       | `bilimusic.plugin-testbed/1`           | 宿主 2026-12-29 开发分支                                                                                                                                                                   | 0.1.0 开发中（PR1+PR2）            | 按 host-dev-1 确认：`localOverrides` 含目标为合同；`patchInstall` wire 合同固定（无 target/preview、remove 优先、optional 缺失保留状态，宿主实现待合入）；`package_incompatible` 宿主白名单更新待合入；eval canonical `{value, hideDeep}` 不要求 ok/durationMs；Grant 当前仅 `{name, scope?}`                                                                                                                                                                                                                                  |
| 2026-12-29 | r4（PR3 Android/CDP）                    | `bilimusic.plugin-testbed/1`           | `testbed-android-support-proposal@r3`（`5d2cd5b42b7f`）；`testbed-android-phase1-handoff@r2`（`ac37f89f9e3f`）                                                                             | 0.1.0 开发中（PR1+PR2+PR3）        | 新增 E2E 环境联合/Android 设备/AVD/APK/多版本/run-as/bootstrap/forward/exit/清理与 CDP 辅助支持范围和客户端 fake/stub 覆盖；记录真机 E2E、无设备 CI 显式 skip、bootstrap 载体与 sidecar 位置待 spike、Android 关闭语义、跨仓库 fixture 禁本机路径约束                                                                                                                                                                                                                                                                          |
| 2026-12-29 | r5（PR #118 评审修正）                   | `bilimusic.plugin-testbed/1`           | 同 r4；peer `playwright-core >=1.66.0 <2`（宿主基线 1.66.0，测试基线 1.66.1）                                                                                                              | 0.1.0 开发中（PR1+PR2+PR3）        | 默认 CDP connector 按已选 target 的 URL/title 匹配 Page，多页面不取第一页，无法唯一匹配关闭 browser 并报 `cdp_target_not_found`；登记同 URL/title 多页面与非 page/webview 目标的 fail-closed gap；补充假 Playwright 模块多页面/标题消歧/fail-closed 测试                                                                                                                                                                                                                                                                       |
| 2026-12-30 | r6（PR #122，licpp #407 评审修正）       | `bilimusic.plugin-testbed/1`           | `testbed-android-support-proposal@r4`（`a40a633fd471`）                                                                                                                                    | 0.1.0 开发中（PR #122 客户端修正） | 对齐 r4：一次性 128-bit `launchId` 全链路、profile `marker.json` 校验、`run-as` 私有 bootstrap 文件（Intent 仅传 launchId）、按次 `run/launches/<launchId>.json` 失败记录轮询（`lock_busy`→5、bootstrap 无效/过期/已消费→2、`startup_failed`→3）、ready/exit 归属校验与不推断退出码、归属未确认不 force-stop/不删目录、sidecar 规范 `<apk>.sidecar.json`（旧 `<apk>.json` 兼容回退并弃用）、双任务场景 `launch-single-instance-dual-task`；保留真实宿主/真机 E2E gap 与宿主侧单实例锁/bootstrap 消费/失败记录/遗留临时目录 gap |
| 2026-12-30 | r7（PR #122 review 修正）                | `bilimusic.plugin-testbed/1`           | 同 r6（`testbed-android-support-proposal@r4`）                                                                                                                                             | 0.1.0 开发中（PR #122）            | 清理前同时校验 marker、profile `run/ready.json` 的 launchId/instanceId 与存活 pids；存活进程不含已连接 ready pid 时不 force-stop、不删 profile；去除无 launchId 的 legacy ready 接受（fail-closed 至 `ready_timeout`）；宿主失败记录 reason 限定 r4 五值；旧 owner exit 归属忽略带 launchId 记录；v1 接受未确认归属遗留临时目录；暂留 `<apk>.json` 回退，下一小版本移除                                                                                                                                                        |
| 2026-12-31 | r8（客户端全链路 E2E，PR #123）          | `bilimusic.plugin-testbed/1`           | 同 r6/r7（`testbed-android-support-proposal@r4`）                                                                                                                                          | 0.1.0 开发中                       | 新增 `e2e/testbed-client.spec.ts`（`pnpm run e2e`）走真实 stub WebSocket wire、真实 fake testbed 子进程与 fake adb 覆盖共享场景（除 `resolve-timeout-late-frame` 外的 10 个）；真实宿主测试仅在 `BILIMUSIC_TESTBED_BIN` 设置时运行否则显式 skip                                                                                                                                                                                                                                                                                |
| 2026-12-31 | r9（PR #123 合并与 CI 接入）             | `bilimusic.plugin-testbed/1`           | 同 r6/r7（`testbed-android-support-proposal@r4`）                                                                                                                                          | 0.1.0 开发中                       | PR #123 合并为 `ee85fcac`；客户端全链路 E2E 纳入 `ci-local.ts push`（PR CI Ubuntu Node 24 job 与本地 pre-push 执行 `pnpm run e2e`）；E2E 补 `shutdown(126)`/`shutdown(-1)` `invalid_argument`、stub client 关闭清理与全量 `FAKE_TESTBED_*` 隔离恢复                                                                                                                                                                                                                                                                            |
| 2026-12-31 | r10（canonical fixtures r4 增补）        | `bilimusic.plugin-testbed/1`           | fixtures 基于 `upstream/main` `6e06e50c`；PR #514 head `Sunsy30/BiliMusic-Desktop` `4867b289`（待合入）                                                                                    | 0.1.0 开发中                       | `contract.json` 新增 state 快照（uninitialized/empty/installed/revoked）与 `control.methods`；`android.json` 新增 r4 ready/hello/bootstrap/5 条按次 launch failure/5 条 owner launchId exit/sidecar 样例；`scenarios.json` 新增 `launch-single-instance-dual-task`（gap）；更新 §1 宿主覆盖与 §2 fixture pin（待合入后以固定 hash 接入）                                                                                                                                                                                       |
| 2027-01-01 | 本文档 v1（仓库化，pm 文档待同步为 r11） | `bilimusic.plugin-testbed/1`（`v: 1`） | BiliMusic Desktop `0.7.0`；`upstream/main` `1be03a785e49b333e7c1b894b6916b0fef33785d`；正式发行 `v0.7.0` `f337d803` 不含 testbed；fixtures 基线同 revision，PR #514 head `4867b289` 待合入 | `0.1.0`（workspace，未发布 npm）   | 在仓库落地 `docs/testbed-compatibility.md`：同步 resolve 错误白名单已于 `1be03a78` 合入、核对宿主当前方法/能力位（`patchInstall`/`eval` 未实现，六个能力位均 `false`）、记录 fixtures 来源 revision/SHA-256 与 11 个场景覆盖、G1–G20 编号缺口、README 链接与 `compat-matrix.test.ts` 校验测试                                                                                                                                                                                                                                  |
