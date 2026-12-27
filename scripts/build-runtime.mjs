import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const run = (command, ...args) => execFileSync(command, args, { cwd: root, stdio: 'inherit' })

// Only the runtime directory belongs to this build. Keep the public type
// outlets for existing consumers, without shipping a second set of JS files.
rmSync(new URL('../lib/', import.meta.url), { recursive: true, force: true })
run('tsdown')
for (const side of ['host', 'client']) run('tsc', '-p', `tsconfig.${side}.json`)
