import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  cpSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parse } from 'yaml'
import { promptDefines } from './prompt-markdown.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const scratch = mkdtempSync(join(tmpdir(), 'suggest-delivery-'))
const candidate = join(scratch, 'source')
const read = file => readFileSync(file, 'utf8')
const manifest = dir => JSON.parse(read(join(dir, 'package.json')))
const pkg = manifest(root)
// Git hooks and callers may export GIT_DIR, GIT_INDEX_FILE, GIT_WORK_TREE,
// GIT_COMMON_DIR or command-line config. Keep those out of the fixture and
// child package managers. Use an empty template for Git's own clone calls too.
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
const template = join(scratch, 'empty-template')
mkdirSync(template)

function run(cwd, command, args, capture = false) {
  return execFileSync(command, args, {
    cwd,
    env: {
      ...cleanEnv,
      GIT_TEMPLATE_DIR: template, GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: '/dev/null',
      DSH_HOME: join(scratch, 'dsh'),
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
      GIT_ALLOW_PROTOCOL: 'file',
    },
    encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
  })
}

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    assert(!entry.isSymbolicLink(), `unexpected link: ${join(dir, entry.name)}`)
    return entry.isDirectory()
      ? files(join(dir, entry.name)).map(child => join(entry.name, child))
      : [entry.name]
  }).sort()
}

function checkDelivery(dir, expected) {
  const installed = manifest(dir)
  for (const key of ['name', 'version', 'main', 'types', 'exports', 'dsh', 'engines', 'repository']) {
    assert.deepEqual(installed[key], pkg[key], `unexpected ${key} in ${dir}`)
  }
  const paths = files(dir)
  assert.deepEqual(paths.filter(path => path.startsWith('lib/')), expected)
  for (const file of expected) {
    assert(readFileSync(join(dir, file)).equals(readFileSync(join(root, file))), `stale ${file}`)
  }
  function entry(path) {
    if (typeof path === 'string') {
      assert(paths.includes(relative(dir, resolve(dir, path))), `missing entry: ${path}`)
    } else {
      Object.values(path).forEach(entry)
    }
  }
  entry([installed.main, installed.types, installed.exports, installed.dsh.bundle.patch,
    'README.md', 'README.en.md', 'LICENSE'])
  const rows = parse(read(join(dir, installed.dsh.bundle.patch))).flatMap(op => op.insert ?? [])
  assert.equal(rows.find(row => row.id === 'suggest-prompt')?.name, installed.name)
  for (const path of paths.filter(file => file.endsWith('.md'))) {
    for (const [, link] of read(join(dir, path)).matchAll(/\]\(([^)]+)\)/g)) {
      const to = link.split('#')[0]
      if (to && !/^https?:/i.test(to)) entry(join(dirname(path), decodeURIComponent(to)))
    }
  }
  for (const file of expected.filter(file => file.endsWith('.map'))) {
    const map = JSON.parse(read(join(dir, file)))
    for (const source of map.sources) entry(join(dirname(file), map.sourceRoot ?? '', source))
  }
  const js = read(join(dir, installed.main))
  assert(!/__PROMPT_\w+__/.test(js), 'unresolved prompt macro')
  for (const prompt of Object.values(promptDefines())) {
    // Rolldown may emit a multiline template or a quoted string.
    assert(js.includes(JSON.parse(prompt)) || js.includes(prompt.slice(1, -1)), 'missing prompt')
  }
}

function checkInstall(kind, source, expected) {
  const dir = join(scratch, kind)
  mkdirSync(dir)
  const peers = Object.fromEntries(Object.keys(pkg.peerDependencies).map(name => {
    assert.match(pkg.devDependencies[name], /^\d+\.\d+\.\d+/, `missing pinned peer: ${name}`)
    return [name, pkg.devDependencies[name]]
  }))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    private: true, type: 'module', packageManager: pkg.packageManager,
    dependencies: { ...peers, [pkg.name]: source },
  }))
  // A clean profile receives only the plugin and DSH's pinned runtime peers.
  run(dir, 'pnpm', ['install', '--prod', '--prefer-offline', '--strict-peer-dependencies'])
  const installed = join(dir, 'node_modules', pkg.name)
  checkDelivery(installed, expected)
  run(dir, process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict'
    import { registerHooks } from 'node:module'
    import { pathToFileURL } from 'node:url'
    const modules = pathToFileURL(process.cwd() + '/node_modules/').href
    registerHooks({
      resolve(id, context, nextResolve) {
        const result = nextResolve(id, context)
        if (result.url.startsWith('file:')) {
          assert(result.url.startsWith(modules), 'resolved outside clean install: ' + result.url)
        }
        return result
      },
    })
    const plugin = await import('${pkg.name}')
    await import('${pkg.name}/types')
    assert.equal(typeof plugin.apply, 'function')
    assert.equal(plugin.SUGGEST_ROUTE_PATH, '/api/suggest-prompt')
  `])
  run(dir, process.execPath, [join(root, 'scripts/verify-client-bundle.mjs'), installed])
}

try {
  for (const name of ['build', 'prepare', 'prepack', 'prepublish', 'preinstall', 'install', 'postinstall']) {
    assert(!(name in pkg.scripts), `install-time build forbidden: ${name}`)
  }
  // Copy current editing sources including untracked files, never HEAD or lib.
  mkdirSync(candidate)
  for (const path of [
    'package.json', 'pnpm-lock.yaml', 'tsconfig.json', 'tsconfig.host.json', 'tsconfig.client.json',
    'tsdown.config.ts', 'src', 'prompts', 'scripts', 'cordis.patch.yml', 'README.md', 'README.en.md',
    'LICENSE', 'locale', 'icon.svg', '.gitignore', '.gitattributes', '.npmrc',
  ]) {
    cpSync(join(root, path), join(candidate, path), { recursive: true, filter: file => basename(file) !== '.DS_Store' })
  }
  symlinkSync(join(root, 'node_modules'), join(candidate, 'node_modules'), 'dir')
  run(candidate, 'pnpm', ['build:runtime'])
  const expected = files(join(candidate, 'lib')).map(file => 'lib/' + file)
  assert.deepEqual(files(join(root, 'lib')).filter(file => basename(file) !== '.DS_Store').map(file => 'lib/' + file), expected, 'rebuild with pnpm build:runtime')
  for (const path of expected) {
    assert(readFileSync(join(root, path)).equals(readFileSync(join(candidate, path))), `stale ${path}`)
  }
  const [pack] = JSON.parse(run(candidate, 'npm', ['pack', '--json', '--pack-destination', scratch], true))
  const tar = join(scratch, pack.filename)
  const unpacked = join(scratch, 'package')
  run(scratch, 'tar', ['-xzf', tar])
  assert.deepEqual(files(unpacked), [
    ...expected, ...files(join(candidate, 'src')).map(path => 'src/' + path), 'package.json',
    'cordis.patch.yml', 'LICENSE', 'README.md', 'README.en.md', 'locale/en.json', 'locale/zh.json', 'icon.svg',
  ].sort())
  checkDelivery(unpacked, expected)
  checkInstall('archive', 'file:' + tar, expected)

  // A disposable Git fixture with no remotes or hooks. The actual repository
  // and its index remain untouched, even when testing uncommitted sources.
  const git = (...args) => run(candidate, 'git', ['-c', 'core.hooksPath=/dev/null', ...args])
  git('init', '--quiet', '--template=')
  git('add', '--', '.')
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '--quiet', '-m', 'Local installation fixture')
  checkInstall('git', 'git+' + pathToFileURL(candidate).href, expected)
  console.log('Verified a clean rebuild, packed contents, Git and tarball installs, Host and Client.')
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
