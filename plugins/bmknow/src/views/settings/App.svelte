<script lang="ts">
  import {SourceConfigError, validateSourceConfig} from '../../sources/model.ts'

  let id = $state('manual-notes')
  let title = $state('本地笔记')
  let kind = $state('manual')
  let location = $state('notes.md')
  let maxChars = $state(1200)
  let overlap = $state(120)
  let error = $state('')
  let output = $state('')

  function reset(): void {
    id = 'manual-notes'
    title = '本地笔记'
    kind = 'manual'
    location = 'notes.md'
    maxChars = 1200
    overlap = 120
    error = ''
    output = ''
  }

  function submit(event: SubmitEvent): void {
    event.preventDefault()
    try {
      output = JSON.stringify(
        validateSourceConfig({
          id,
          title,
          kind,
          location,
          chunk: {maxChars, overlap},
          enabled: true
        }),
        null,
        2
      )
      error = ''
    } catch (caught) {
      output = ''
      error = caught instanceof SourceConfigError ? caught.message : '配置无法校验'
    }
  }
</script>

<h1>知识库来源</h1>
<p class="lead">配置知识来源与分块参数。骨架只做本地校验，保存与索引将在后续版本接入。</p>
<form class="panel" novalidate onsubmit={submit}>
  <div class="grid">
    <div class="field">
      <label for="source-id">来源 ID</label>
      <input id="source-id" bind:value={id} autocomplete="off" />
    </div>
    <div class="field">
      <label for="source-title">名称</label>
      <input id="source-title" bind:value={title} autocomplete="off" />
    </div>
    <div class="field">
      <label for="source-kind">类型</label>
      <select id="source-kind" bind:value={kind}>
        <option value="manual">本地文本</option>
        <option value="http">HTTPS 地址</option>
      </select>
    </div>
    <div class="field">
      <label for="source-location">位置</label>
      <input id="source-location" bind:value={location} autocomplete="off" />
    </div>
    <div class="field">
      <label for="chunk-max">分块上限（字符）</label>
      <input id="chunk-max" type="number" min="200" max="8000" bind:value={maxChars} />
    </div>
    <div class="field">
      <label for="chunk-overlap">分块重叠（字符）</label>
      <input id="chunk-overlap" type="number" min="0" bind:value={overlap} />
    </div>
    <div class="field field--wide">
      <p class="hint">ID 使用小写字母开头，可含数字、下划线和连字符；HTTPS 来源不接受内嵌账号或口令。</p>
      <p class="error" role="alert">{error}</p>
    </div>
  </div>
  <div class="actions">
    <button type="submit">校验配置</button>
    <button type="button" class="secondary" onclick={reset}>恢复默认</button>
  </div>
</form>
{#if output.length > 0}
  <pre>{output}</pre>
{/if}
