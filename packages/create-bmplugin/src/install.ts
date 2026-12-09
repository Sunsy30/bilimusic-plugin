import {spawn} from 'node:child_process'
import {fail} from './errors.js'
import type {ResolvedOptions} from './options.js'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function run(command: string, args: readonly string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {cwd, stdio: 'inherit', shell: process.platform === 'win32'})
    child.on('error', reject)
    child.on('exit', code => {
      if (code === 0) resolve()
      else reject(new Error(`${command} exited with code ${String(code)}`))
    })
  })
}

export async function installDependencies(options: ResolvedOptions): Promise<void> {
  try {
    await run(options.packageManager, ['install'], options.targetDir)
  } catch (error) {
    fail(
      `Dependency installation failed (${errorMessage(error)}). Run "${options.packageManager} install" in ${options.targetDir} to retry.`
    )
  }
}

export async function initGit(directory: string): Promise<void> {
  try {
    await run('git', ['init'], directory)
  } catch (error) {
    fail(`git init failed (${errorMessage(error)}). The project was generated; run git init yourself.`)
  }
}
