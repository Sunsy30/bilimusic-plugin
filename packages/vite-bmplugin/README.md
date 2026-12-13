# @bilimusic/vite-bmplugin

BiliMusic 的 Vite 适配器：把插件的入口、视图、命令与资源构建成一个可执行的
`.bmplugin` 包，并在构建期校验 manifest、贡献与 slot。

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
  title: 'Home',
  components: [Button],
  ui: ({state}) => <Button label={state?.title ?? 'Refresh'} onPress={() => 'refresh'} />
})
```

`components` 必填，列出页面用到的全部宿主组件；可以写 `@bilimusic/plugin-ui/preact`
导出的组件对象，也可以写规范名（如 `'Button'`）。运行时动态取用的组件构建期无法推断，
漏列会在宿主端失败。`view.config.ts` 可选，用来覆盖 id、标题、展示形式等字段；
同一个字段以 `view.config.ts` 为准，`components` 取两边的并集。

自定义页沿用 `src/views/<id>/index.html`。在 `view.config.ts` 中用 `defineWebView()`
声明覆盖项；也可以在 `bmplugin.config.ts` 的 `contributes.views` 里写完整条目
（`id`、`title`、`presentation`、`entry`），这里要求完整字段而不是增量覆盖，也不要写
`kind`。`defineView()` 的默认 `renderer` 是 `'standard'`；已有 WebView 配置迁移时改用
`defineWebView()`，或显式写 `renderer: 'webview'`。

标准页运行在宿主的 QuickJS realm，不能访问 DOM、Node 内置模块或 `@bilimusic/plugin-sdk`，
SDK 调用放在 `src/main.ts` 注册的处理函数里；后端同样没有 `URL` 等 Web 全局。
适配器为每个标准页编译一个 ES 模块，`preact` 由宿主提供，其他依赖随页面打包，
不支持动态导入、额外 asset 或第二个输出文件。

图标文档放在 `src/icons`，通过 `contributes.icons` 声明局部名称。
投稿前填写仓库和问题反馈地址，用 `vite-bmplugin publish --dry-run --registry-dir <path>` 检查合并结果。

## 安装

在 `package.json` 里像普通开发依赖一样写版本：

```json
{
  "devDependencies": {
    "@bilimusic/vite-bmplugin": "^{{version}}"
  }
}
```

本次 GitHub Release 的 tarball 也可以直接作为依赖地址，npm 与 pnpm 都支持：

```json
{
  "devDependencies": {
    "@bilimusic/vite-bmplugin": "{{release-url}}"
  }
}
```

然后执行 `pnpm install` 或 `npm install`。peer 依赖 `vite` 仍需按插件项目自己的版本安装。
标准页还需要在项目里安装 `preact` 和 `@bilimusic/plugin-ui`；只有自定义页的项目不需要。
示例中的版本与下载地址在发布时替换为当次 tag。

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

## 子路径

- `.` — `bilimusic()` 插件与构建选项
- `./config` — `defineBmpluginConfig`
- `./client` — `virtual:bmplugin/commands` 的类型声明
- `./view` — `defineView`、`defineWebView`、`defineStandardView`
- `./theme` — `defineTheme`
- `./icon-theme` — `defineIconTheme`
- `./command` — `defineCommand`
- `./event` — `defineActivationEvents`
- `./configuration` — `defineConfiguration`、`SettingsOf`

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
