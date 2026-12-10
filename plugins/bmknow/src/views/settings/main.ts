import './style.css'
import {SourceConfigError, validateSourceConfig} from '../../sources/model.ts'

const container = document.querySelector<HTMLElement>('#app')
if (container === null) throw new Error('settings view requires #app')

container.innerHTML = `
  <h1>知识库来源</h1>
  <p class="lead">配置知识来源与分块参数。骨架只做本地校验，保存与索引将在后续版本接入。</p>
  <form class="panel" novalidate>
    <div class="grid">
      <div class="field">
        <label for="source-id">来源 ID</label>
        <input id="source-id" name="id" value="manual-notes" autocomplete="off" />
      </div>
      <div class="field">
        <label for="source-title">名称</label>
        <input id="source-title" name="title" value="本地笔记" autocomplete="off" />
      </div>
      <div class="field">
        <label for="source-kind">类型</label>
        <select id="source-kind" name="kind">
          <option value="manual">本地文本</option>
          <option value="http">HTTPS 地址</option>
        </select>
      </div>
      <div class="field">
        <label for="source-location">位置</label>
        <input id="source-location" name="location" value="notes.md" autocomplete="off" />
      </div>
      <div class="field">
        <label for="chunk-max">分块上限（字符）</label>
        <input id="chunk-max" name="maxChars" type="number" min="200" max="8000" value="1200" />
      </div>
      <div class="field">
        <label for="chunk-overlap">分块重叠（字符）</label>
        <input id="chunk-overlap" name="overlap" type="number" min="0" value="120" />
      </div>
      <div class="field field--wide">
        <p class="hint">ID 使用小写字母开头，可含数字、下划线和连字符；HTTPS 来源不接受内嵌账号或口令。</p>
        <p class="error" role="alert" data-error></p>
      </div>
    </div>
    <div class="actions">
      <button type="submit">校验配置</button>
      <button type="reset" class="secondary">恢复默认</button>
    </div>
  </form>
  <pre data-output hidden></pre>
`

const form = container.querySelector('form')
const error = container.querySelector<HTMLElement>('[data-error]')
const output = container.querySelector<HTMLElement>('[data-output]')
if (form === null || error === null || output === null) throw new Error('settings view is missing controls')

form.addEventListener('submit', event => {
  event.preventDefault()
  const data = new FormData(form)
  error.textContent = ''
  output.hidden = true
  try {
    const source = validateSourceConfig({
      id: data.get('id'),
      title: data.get('title'),
      kind: data.get('kind'),
      location: data.get('location'),
      chunk: {maxChars: Number(data.get('maxChars')), overlap: Number(data.get('overlap'))},
      enabled: true
    })
    output.textContent = JSON.stringify(source, null, 2)
    output.hidden = false
  } catch (caught) {
    error.textContent = caught instanceof SourceConfigError ? caught.message : '配置无法校验'
  }
})
