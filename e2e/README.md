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
- 真实宿主/真机 E2E：设置 `BILIMUSIC_TESTBED_BIN` 时运行真实 testbed 二进制连接测试，覆盖 token 轮换/重连、`shutdown` 退出码、`state`、`install`（目标插件 + 本地依赖的 `resolvePackage` 二进制帧、preview/apply、重复 apply `changed: false`）、`activate`/`deactivate`、`catalog.revoke`/`catalog.expire`（经 `Session.request`）与 `uninstall`。2027-01-01 已在本地 Windows debug `0.7.0` 宿主通过（非 CI）；未设置 `BILIMUSIC_TESTBED_BIN` 时（包括 CI）显式 skip，并在[兼容矩阵](../docs/testbed-compatibility.md)记为 gap，不能用 stub/fake 结果冒充通过。`busy-single-session`、`resolve-timeout-late-frame`、ready 超时清理、`patchInstall`/`eval` 与真实 Android 设备/模拟器 E2E 仍待宿主可用后补，无设备 CI 显式 skip。

该套件属于 `ci-local.ts push` 检查（`pnpm run e2e` 在 `test` 之后、`package` 之前运行）：本地 pre-push 钩子与 PR CI 的 Ubuntu Node 24 `checks` job 都会执行；Windows 与 Node 22 的 `push-runtime` 不重复运行。真实宿主/真机场景在对应环境变量或设备缺失时显式 skip，不影响 PR 通过，但始终在[兼容矩阵](../docs/testbed-compatibility.md)中记为 gap。本地如需跑真实宿主，将 `BILIMUSIC_TESTBED_BIN` 设为本机 Windows debug testbed 可执行文件路径后运行 `pnpm run e2e`（非 CI，结果单独记录，不计作 CI 通过）。

失败输出与断言不得打印 token、凭据或用户内容；场景结果按 stub/wire/fake adb 与真实宿主/真机分开记录。
