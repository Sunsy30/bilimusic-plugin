# @bilimusic/vite-bmplugin

BiliMusic 的 Vite 适配器：把插件的入口、视图、主题、命令、设置与资源构建成一个可执行的
`.bmplugin` 包，并在构建期校验 manifest、贡献与 slot。适配器优先按约定发现内容，
通常不需要维护注册表或在 `bmplugin.config.ts` 里逐项声明。

## 约定式自动发现

`vite build` 期间会扫描下面的位置，把发现结果写入 manifest：

| 内容                | 默认位置                             | id 与标题                                                                                                               |
| ------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| 标准页              | `src/views/<id>/ui.tsx\|ts\|jsx\|js` | id = `view.config.ts` > `defineStandardView().id` > 目录名；标题 = `view.config.ts` > `defineStandardView().title` > id |
| 扁平标准页          | `src/views/<id>.tsx\|jsx`            | id = `view.config.ts` > `defineStandardView().id` > 文件名；标题规则同上                                                |
| 自定义页（WebView） | `src/views/<id>/index.html`          | id = `view.config.ts` > 目录名；标题 = `view.config.ts` > HTML `<title>` > id                                           |
| 命令                | `src/commands/<id>.ts`（仅顶层）     | id = 文件名；标题 = 命令 manifest 的 `title`，缺省回退到 id                                                             |
| 颜色主题            | `src/themes/<id>.ts`                 | id = 文件名；`title` 必填                                                                                               |
| 图标主题            | `src/icons/<id>.ts`                  | id = 文件名；`title` 必填                                                                                               |
| 激活事件            | `src/activation.ts`                  | 一个默认导出；写入 `contributes.activationEvents`                                                                       |
| 设置                | `src/configuration.ts`               | 一个默认导出；字段合并进 `contributes.configuration`                                                                    |

视图根目录会递归扫描：目录名以 `.` 或 `_` 开头、以及 `node_modules` 会被跳过。
同一个目录同时有 `ui.*` 和 `index.html` 是构建错误；只有 `view.config.ts`、
没有页面入口的目录会在校验时报错。扁平标准页只在
视图根目录的第一层生效。`src/commands`、`src/themes`、`src/icons` 只读取第一层的
`.ts` 文件，`*.test.ts`、`*.spec.ts`、`*.d.ts` 和 `_` 前缀文件会被忽略，因此
`src/commands/lib/helper.ts` 不会被当成命令。

标准页的 `view.config.ts` 是可选的：它可以覆盖 `id`、`title`、`presentation`、
`skeleton`、`icon`、`registration`、`fallback` 等字段。`components` 支持 `true`（默认，
自动发现）、`false`（不声明）或显式数组；任一侧为数组或 `false` 时不自动发现，两边的
显式数组取并集。自动发现会静态扫描 `ui.*` 和它实际导入的本地组件模块，只登记模板或代码
实际用到的宿主组件，多文件拆分的标准页不需要在每个文件重复声明。

所有根目录都可以用 `bilimusic()` 的选项改写：

```ts
bilimusic({
  entry: './src/main.ts',
  views: './src/views',
  themes: './src/themes',
  icons: './src/icons',
  commands: './src/commands',
  activation: './src/activation.ts',
  configuration: './src/configuration.ts'
})
```

### `bilimusic()` 默认值

| 选项            | 默认值                     | 说明                                                                               |
| --------------- | -------------------------- | ---------------------------------------------------------------------------------- |
| `entry`         | `'src/main.ts'`            | 接受 `.ts`、`.tsx`、`.jsx`、`.js`、`.mjs`；设为 `false` 只构建 manifest            |
| `views`         | `'src/views'`              | 视图根目录                                                                         |
| `themes`        | `'src/themes'`             | 颜色主题根目录                                                                     |
| `icons`         | `'src/icons'`              | 图标主题根目录                                                                     |
| `commands`      | `'src/commands'`           | 命令根目录                                                                         |
| `activation`    | `'src/activation.ts'`      | 激活事件模块                                                                       |
| `configuration` | `'src/configuration.ts'`   | 设置模块                                                                           |
| `sourcemap`     | 开发构建开启、生产构建关闭 | 未设置时沿用 Vite 的 `build.sourcemap`                                             |
| `uiPlugins`     | 无                         | 返回每个标准页构建额外使用的 Vite 插件；每次构建调用一次，便于为每个页面创建新实例 |

路径都相对于 Vite root 解析。后端入口固定输出为 `code/main.js`，标准页输出为
`code/<view>/ui.js`，主题与图标主题输出为 `themes/<id>.json`、`icons/<id>.json`。

## 自动加载 `bmplugin.config.ts`

适配器在项目根目录按固定顺序查找配置文件：

1. `bmplugin.config.ts`
2. `bmplugin.config.mts`
3. `bmplugin.config.mjs`
4. `bmplugin.config.js`

第一个存在的文件生效，后面的不再读取；四个都不存在时构建失败。文件必须有默认导出，
通常由 `defineBmpluginConfig()` 生成。`package.json` 不提供配置入口。

```ts
import {defineBmpluginConfig} from '@bilimusic/vite-bmplugin/config'

export default defineBmpluginConfig({
  manifest: {id: 'author.tool', platforms: ['windows', 'macos', 'linux']},
  marketplace: {name: 'Tool', description: 'Example', category: 'tool'}
})
```

`manifest` 中只写作者拥有的字段。`version` 来自 `package.json`，`entry`、`format`
由构建决定，写了会被拒绝。未指定时：`hostApiVersion` 默认为 `2`，
`minAppVersion` 默认为能力表中的保守值（当前 `0.5.2`），`manifest.id` 仅在
`package.json.name` 本身已经是 `author.tool` 形式时回退使用；`@scope/name` 必须显式写 id。

`platforms` 未显式声明时：有入口、视图、命令、激活事件、设置或 provider 的插件默认
桌面平台；只有颜色主题和/或图标主题的纯主题插件默认全部平台。

## 合并与优先级

自动发现的结果会与 `bmplugin.config.ts` 的 `manifest.contributes` 合并：

| 贡献                                         | 规则                                                                           |
| -------------------------------------------- | ------------------------------------------------------------------------------ |
| `commands`、`views`、`themes`、`iconThemes`  | 按 id 合并；显式条目覆盖同 id 的发现结果，新 id 追加；任一来源内重复 id 都报错 |
| `views` 内部字段                             | `view.config.ts` > `ui.*`/`index.html` 中的元数据 > 由位置推导的默认值         |
| 标准页 `components`                          | `true`/省略自动发现；`false` 不声明；数组手填；两边数组取并集                  |
| `configuration.fields`                       | 按 `key` 合并；显式字段覆盖同 key 的发现字段；`settingsVersion` 以显式配置为准 |
| `activationEvents`                           | 显式列表存在时整体替换 `src/activation.ts`，不是追加                           |
| `icons`、`slots`、`settings`、`deviceLayout` | 没有约定文件，只能显式声明                                                     |

命令的 handler 始终来自 `src/commands/<id>.ts`；显式 manifest 条目只覆盖命令的展示
元数据，不会替代 handler。只声明显式命令、但没有对应模块时，命令会出现在清单里却没有
可调用的处理函数。

## 安装

在 `package.json` 里像普通开发依赖一样写版本：

```json
{
  "devDependencies": {
    "@bilimusic/vite-bmplugin": "^{{version}}"
  }
}
```

尚未发布到 npm 的版本，也可以直接使用对应 GitHub Release 的 tarball 作为依赖地址，
npm 与 pnpm 都支持：

```json
{
  "devDependencies": {
    "@bilimusic/vite-bmplugin": "{{release-url}}"
  }
}
```

然后执行 `pnpm install` 或 `npm install`。peer 依赖 `vite` 仍需按插件项目自己的版本安装。
标准页还需要在项目里精确安装 `preact: "11.3.0"` 和 `@bilimusic/plugin-ui`；只有自定义页的项目不需要。
示例中的版本与下载地址在发布时替换为当次 tag。用 `create-bmplugin` 创建的项目已经包含
可构建的视图、命令、主题、图标主题、激活事件和设置示例，构建后即可在宿主里看到效果，
也可以直接从这些文件开始修改。

## 使用

`vite.config.ts`：

```ts
import {defineConfig} from 'vite'
import {bilimusic} from '@bilimusic/vite-bmplugin'

export default defineConfig({
  plugins: [bilimusic({entry: './src/main.ts', views: './src/views'})]
})
```

`bmplugin.config.ts`：

```ts
import {defineBmpluginConfig} from '@bilimusic/vite-bmplugin/config'

export default defineBmpluginConfig({
  manifest: {id: 'author.tool', platforms: ['windows', 'macos', 'linux']},
  marketplace: {name: 'Tool', description: 'Example', category: 'tool'}
})
```

命令通过虚拟模块注册，在 `src/env.d.ts` 中引入类型：

```ts
/// <reference types="vite/client" />
import '@bilimusic/vite-bmplugin/client'
```

`virtual:bmplugin/commands` 只能在后端入口使用；视图代码运行在 WebView，导入它会导致
构建失败。视图需要调用 SDK 时，在 `src/main.ts` 里用 `sdk.views.handle()` 注册处理函数。

## 标准页与自定义页

标准页由宿主渲染，源码和配置写在同一个文件里，适配器按位置发现：

- 目录视图：`src/views/<id>/ui.tsx|ts|jsx|js`
- 扁平视图：`src/views/<id>.tsx|jsx`

`src/views/<id>/index.html` 则是自定义页（WebView）。同一目录不能同时存在
`index.html` 和 `ui.*`；两种视图可以混在 `src/views` 下，构建时写入同一份清单。

标准页用 `defineStandardView()` 导出，元数据在构建期静态提取，UI 编译成
`code/<id>/ui.js`（目录视图为相对 `src/views` 的 `code/<path>/ui.js`），
不需要在 manifest 里手写 `renderer`、`registration` 或 `uiEntry`：

```tsx
import {Button} from '@bilimusic/plugin-ui/preact'
import {defineStandardView} from '@bilimusic/vite-bmplugin/view'

export default defineStandardView<{title?: string}>({
  title: 'Example view',
  ui: ({state}) => <Button label={state?.title ?? 'Example action'} onPress={() => 'refresh'} />
})
```

`components` 可省略，默认 `true`，表示自动发现：构建会递归扫描 `ui.*` 和它实际导入的
本地组件模块（如 `import {Header} from './Header.tsx'`，支持省略扩展名与目录 `index`），
只把文件中导入且实际引用到的宿主组件登记进清单；未使用的导入、未被引用的本地模块以及
未被引用的解构成员不会被注册。也可以显式写数组手填宿主组件（支持
`@bilimusic/plugin-ui/preact` 导出的组件对象或规范名，如 `'Button'`），此时不自动发现；
写 `false` 则不做自动发现也不声明 `components` 字段（宿主清单格式不接受空数组）。
`view.config.ts` 与 `ui.*` 任一侧为数组或 `false` 时都不自动发现，两侧的显式数组取并集。
运行时动态拼接组件名无法在构建期推断，自动发现找不到任何宿主组件时构建会报错，提示改用
`false` 或显式数组；相对导入无法解析、或自动发现过程中引用了未知宿主组件时也会直接报错。
`view.config.ts` 可选，用来覆盖 id、标题、展示形式等字段，同一个字段以
`view.config.ts` 为准。

自定义页沿用 `src/views/<id>/index.html`。在 `view.config.ts` 中用 `defineWebView()`
声明覆盖项；也可以在 `bmplugin.config.ts` 的 `contributes.views` 里写完整条目
（`id`、`title`、`presentation`、`entry`），这里要求完整字段而不是增量覆盖，也不要写
`kind`。`defineView()` 的默认 `renderer` 是 `'standard'`；已有 WebView 配置迁移时改用
`defineWebView()`，或显式写 `renderer: 'webview'`。

标准页运行在宿主的 QuickJS realm，不能访问 DOM、Node 内置模块或 `@bilimusic/plugin-sdk`，
SDK 调用放在 `src/main.ts` 注册的处理函数里；后端同样没有 `URL` 等 Web 全局。
适配器为每个标准页编译一个 ES 模块：`preact` 核心由宿主提供；`preact/hooks`、
`preact/jsx-runtime` 与 `preact/jsx-dev-runtime` 由适配器从自身固定的 Preact 11.3.0
依赖解析并随页面打包，不读取作者项目安装的 `preact` 子路径；其他 `preact/*` 子路径
（如 `preact/compat`）在构建时报错。作者项目应在 `package.json` 中精确声明
`preact: "11.3.0"`，不要使用 `^`、`~`、`latest` 等范围。其他依赖随页面打包，
不支持动态导入、额外 asset 或第二个输出文件。

图标文档放在 `src/icons`，通过 `contributes.icons` 声明局部名称。视图、命令和插槽的 `icon`
用 `{kind: 'host', id}` 引用宿主图标时要使用宿主公布的槽位名，插件自带图标用
`{kind: 'plugin', id}` 并对应 `contributes.icons` 的局部名称。
投稿前填写仓库和问题反馈地址，用 `vite-bmplugin publish --dry-run --registry-dir <path>` 检查合并结果。

## Sourcemap

开发构建（`vite build --mode development`）默认给后端入口、自定义页和标准页生成
`.map`，堆栈里的行号会映射回 `src/` 下的源码。生产构建默认不生成，避免随包分发源码。

需要发布带源码映射的包时显式开启：

```ts
bilimusic({entry: './src/main.ts', sourcemap: true})
```

开启后 `.map` 会写进包内（如 `code/main.js.map`、`code/settings/ui.js.map`），并计入包体积；
源码内容保存在 map 的 `sourcesContent` 里，`sources` 使用包内相对路径。未设置该选项时，
适配器沿用 Vite 的 `build.sourcemap`；两者都未设置则只在开发构建生成。

## 公共 API

每个入口的导出都带 JSDoc，编辑器悬停即可看到默认值、自动发现位置和合并优先级。

- `.` — `bilimusic()` 插件与 `BmpluginOptions`
- `./config` — `defineBmpluginConfig`、`ContributesConfig`、`MarketplaceMetadata`
- `./client` — `virtual:bmplugin/commands` 的类型声明
- `./view` — `defineView`、`defineWebView`、`defineStandardView`
- `./theme` — `defineTheme`
- `./icon-theme` — `defineIconTheme`
- `./command` — `defineCommand`
- `./event` — `defineActivationEvents`
- `./configuration` — `defineConfiguration`、`SettingsOf`、`SettingsSnapshotOf`

## 构建与发布

```sh
pnpm --filter @bilimusic/vite-bmplugin run build
pnpm --filter <plugin> exec vite-bmplugin publish --dry-run --registry-dir <registry-checkout>
pnpm --filter <plugin> exec vite-bmplugin publish --repo licpp/BiliMusic-Plugins
```

`publish` 只读取已构建好的 `.bmplugin`，不会隐式构建或上传 Release。发布流程与版本策略见
仓库根的 `README.md` 与 `docs/releasing.md`。

## 许可证

MIT，见包内 `LICENSE`。
