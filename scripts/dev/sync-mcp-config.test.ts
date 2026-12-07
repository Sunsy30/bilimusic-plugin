import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {describe, expect, it} from 'vitest'

import {renderMcpConfig, syncMcpConfig} from './sync-mcp-config.js'

function project(): string {
  return mkdtempSync(path.join(tmpdir(), 'bilimusic-mcp-'))
}

function writeTemplate(root: string): void {
  writeFileSync(
    path.join(root, '.mcp.json.template'),
    JSON.stringify({mcpServers: {cclsp: {command: 'cclsp', env: {CCLSP_CONFIG_PATH: '/placeholder/cclsp.json'}}}})
  )
  writeFileSync(path.join(root, 'cclsp.json'), '{}')
}

describe('renderMcpConfig', () => {
  it('replaces only the cclsp config path and keeps other servers', () => {
    const template = {
      mcpServers: {
        cclsp: {command: 'cclsp', env: {CCLSP_CONFIG_PATH: '/placeholder/cclsp.json', KEEP: '1'}},
        other: {command: 'other'}
      },
      extra: true
    }
    expect(renderMcpConfig(template, '/repo/cclsp.json')).toEqual({
      mcpServers: {
        cclsp: {command: 'cclsp', env: {CCLSP_CONFIG_PATH: '/repo/cclsp.json', KEEP: '1'}},
        other: {command: 'other'}
      },
      extra: true
    })
  })

  it('adds the server when the template has no cclsp entry', () => {
    expect(renderMcpConfig({}, '/repo/cclsp.json')).toEqual({
      mcpServers: {cclsp: {command: 'cclsp', env: {CCLSP_CONFIG_PATH: '/repo/cclsp.json'}}}
    })
  })
})

describe('syncMcpConfig', () => {
  it('renders .mcp.json from the template with the absolute cclsp.json path', () => {
    const root = project()
    writeTemplate(root)
    expect(syncMcpConfig(root)).toBe(true)
    expect(JSON.parse(readFileSync(path.join(root, '.mcp.json'), 'utf8'))).toEqual({
      mcpServers: {cclsp: {command: 'cclsp', env: {CCLSP_CONFIG_PATH: path.join(root, 'cclsp.json')}}}
    })
  })

  it('keeps an up-to-date .mcp.json untouched', () => {
    const root = project()
    writeTemplate(root)
    expect(syncMcpConfig(root)).toBe(true)
    expect(syncMcpConfig(root)).toBe(false)
  })

  it('does nothing without a template or a cclsp.json', () => {
    const root = project()
    expect(syncMcpConfig(root)).toBe(false)
    writeTemplate(root)
    writeFileSync(path.join(root, 'cclsp.json'), '{}')
    expect(syncMcpConfig(root)).toBe(true)
  })
})
