import {execFileSync} from 'node:child_process'
import process from 'node:process'

if (process.env.CI) process.exit(0)
try {
  execFileSync('git', ['rev-parse', '--git-dir'], {stdio: 'ignore'})
  execFileSync('git', ['config', 'core.hooksPath', '.githooks'], {stdio: 'ignore'})
} catch {
  // Installed outside a git checkout (tarball, vendored copy); nothing to install.
}
