# plugin testbed contract client / E2E driver

`@bilimusic/plugin-testbed-client` 是 BiliMusic 插件测试床合同 `bilimusic.plugin-testbed/1` 的客户端与 E2E 驱动。它负责连接本机 testbed、完成一次性的 Bearer token 控制握手、管理会话生命周期，并在需要时自行启动与清理 testbed 进程。

## 安装

发布到 npm 后安装为开发依赖：

```sh
pnpm add -D @bilimusic/plugin-testbed-client@{{version}}
# 或
npm install --save-dev @bilimusic/plugin-testbed-client@{{version}}
```

还没有发布到 npm 的版本，可以安装本次 GitHub Release 的 tarball：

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

### `TestbedEnv`

`TestbedEnv` 与宿主构建层的 `E2eEnvironment` 使用相同字段名；`createTestbed({env})` 只读取下表字段，`watch`、`reload`、`cdp` 等其余字段会被忽略：

| 字段                         | 说明                                                                                                     |
| ---------------------------- | -------------------------------------------------------------------------------------------------------- |
| `endpoint`                   | `'auto'`、`'spawn'`、`{ws, tokenFile?}` 或 `{readyFile}`，默认 `'auto'`                                  |
| `testbed`                    | 可执行文件路径，或 `{command, args?}` 启动规格；目录会报 `testbed_unavailable` 并提示 D-38，不会静默构建 |
| `offline`                    | 提供时严格断言 `hello.environment.offline`；`true` 时向子进程设置 `BILIMUSIC_PLUGIN_TESTBED_OFFLINE=1`   |
| `cacheDir` / `cacheMaxBytes` | 提供时分别严格断言 `hello.environment` 对应字段                                                          |
| `hostVersion`                | 提供时严格断言 `hello.hostVersion`；不提供时不比较                                                       |
| `instanceId`                 | 实例发现选择器                                                                                           |
| `runDir` / `dataDir`         | 实例发现根目录；`dataDir` 同时是显式指定的 testbed profile 目录                                          |

宿主 `hello` 或 ready 记录与断言不一致时抛出 `environment_mismatch`（`details` 包含 `field`、`expected`、`actual`）。当前宿主仅支持 `offline: true`。

#### 自行启动 testbed

`env.testbed` 为字符串时按可执行文件路径直接启动，`{command, args?}` 不经过 shell。客户端总会追加 `--profile <profileDir>`：

- 子进程环境中会先移除父进程的 `BILIMUSIC_PLUGIN_TESTBED*`，再设置 `BILIMUSIC_PLUGIN_TESTBED_CONTRACT`、`BILIMUSIC_PLUGIN_TESTBED_READY_FILE`、`BILIMUSIC_PLUGIN_TESTBED_PARENT_PID`；仅在 `offline === true` 时设置 `BILIMUSIC_PLUGIN_TESTBED_OFFLINE=1`。不会同时设置 `BILIMUSIC_PLUGIN_TESTBED=1` 或 `BILIMUSIC_PLUGIN_TESTBED_DATA_DIR`（宿主会拒绝冲突组合）。
- 显式提供 `env.dataDir` 时 profile 使用该目录，退出时保留；否则在系统临时目录创建隔离工作目录与 profile，退出时连同 ready 文件一起删除。
- 等待 ready 记录超时抛出 `ready_timeout`；进程在发布记录前退出抛出 `spawn_failed`（`details.exitCode`）；两种情况都会终止进程树并清理临时目录。

`host-testbed.json` 的来源构建、版本 pin 与 `--testbed-bin` 解析尚未实现（D-38）；当前只接受已构建的可执行文件。

### 会话与生命周期

- `testbed.openSession({target?, root?, evalConfig?, reset?})` 建立单会话控制连接。每次连接都会重新读取 ready/ready 记录中的 token 文件；token 在首次握手时被宿主消费，断开后宿主轮换。
- 同一 testbed 同时只接受一个活动会话；第二个连接收到宿主 `busy`。
- `reset` 默认 `'both'`：进入时与退出时执行 `state` + 逐项 `uninstall {id, retainPrivate: false}`，覆盖已安装与激活插件。`'enter'` / `'exit'` 只执行一侧，`false` 跳过。`target` 或 `root` 变化时要求 `reset` 为 `'enter'` 或 `'both'`，否则在连接前抛出 `target_change_requires_reset`。
- `session.shutdown(code?)` 发送 `shutdown` 请求；`code` 必须是 `0..125` 的整数，默认 `0`。成功后连接关闭；再次调用抛出 `session_closed`。
- `TestbedOptions` 的 `readyTimeoutMs`、`requestTimeoutMs`、`resolveTimeoutMs` 是客户端扩展，默认均为 30000ms，必须是正的有限数。

### 错误

所有客户端与远程错误都是 `TestbedError`（可用 `isTestbedError` 判断），调用方应按 `error.code` 分支，不要解析 `message`。远程错误保留宿主返回的 `code`、`message` 与可选 `details`。客户端本地错误码包括：

`auth_required`、`invalid_token`、`busy`、`stopped`（HTTP 握手透传）；`contract_mismatch`、`environment_mismatch`、`instance_ambiguous`、`instance_not_found`、`ready_file_not_found`、`invalid_ready_file`、`auth_token_unavailable`、`testbed_unavailable`、`spawn_failed`、`ready_timeout`、`request_timeout`、`connection_closed`、`protocol_error`、`frame_too_large`、`invalid_argument`、`session_closed`、`target_change_requires_reset`。

## 兼容矩阵与已知缺口

按 testbed 合同版本与宿主版本维护的兼容矩阵（支持的方法、能力位、fixture revision、共享行为场景覆盖与已知缺口）记录在项目 pm-channel 文档 `plugin-testbed-client-compat-matrix` 中。当前临时口径与缺口：

- `runDir` / `dataDir` 下的 `instances/*.json` 发现逻辑是临时口径，宿主尚未写入实例记录；
- `hostVersion` 只有调用方提供时才比较；hello 中缺失 `hostVersion` 仍按协议错误处理；
- `env.testbed` 暂不解析 D-38 的 `host-testbed.json` pin，也没有源码构建回退；
- 宿主目前仅支持 `offline: true`；
- 本地失败清理依赖进程树终止（Windows 使用系统 `taskkill /T /F`），不读取或修改用户默认数据目录。

## 测试

```sh
pnpm exec vitest run --project contract packages/plugin-testbed-client
```

仓库内测试使用 `test/helpers/stub-server.ts` 作为内部合同测试替身，不随包发布。它与真实宿主的合同一致性由共享场景 ID 与后续的 pinned fixture 副本/真实宿主 E2E 共同约束；stub 通过不等于真实宿主覆盖。
