// Client bundle artifact checks: loader factory shape, strict 5-external allowlist,
// deterministic sorted class maps, and cross-sheet local class name collision guard.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const bundle = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')

test('client bundle is a loader factory registration for this package', () => {
  assert.match(
    bundle,
    /^window\.__ModuleLoader__\.load\(\{\s*id: "@jia-tools\/dsh-workspace-mods",\s*factory: \(require\) => \{/,
    'bundle must open with the factory registration banner',
  )
  const closing = bundle.trimEnd().replace(/\n*\/\/# sourceMappingURL=client\.js\.map$/, '')
  assert.match(closing, /return module\.exports;\s*\}\s*\}\);$/, 'bundle must close the factory')
})

test('client bundle resolves shared modules through the 5-external module table only', () => {
  const requested = [...bundle.matchAll(/\brequire\(\s*(["'])([^"']+)\1\s*\)/g)].map(match => match[2])
  assert.deepEqual([...new Set(requested)].sort(), [
    'react',
    'react/jsx-runtime',
    'react-dom',
    '@deepseek-ai/dsh-client-store',
    '@deepseek-ai/dsh-client-ui-primitives',
  ].sort())
})

function classMaps() {
  const maps = [...bundle.matchAll(/var (\w+)_module_css_default = \{([\s\S]*?)\n\t+\};/g)]
  assert.ok(maps.length >= 1, 'must find CSS module class maps')
  return maps.map(([, name, body]) => {
    const keys = [...body.matchAll(/^\s*"([^"]+)":/gm)].map(match => match[1])
    assert.ok(keys.length > 0, `${name} must contain class keys`)
    return { name, keys }
  })
}

test('class-map keys are sorted for deterministic builds', () => {
  for (const { name, keys } of classMaps()) {
    assert.deepEqual(keys, [...keys].sort(), `${name} class keys must be emitted sorted`)
  }
})

test('no stylesheet shadows another stylesheet local class name', () => {
  const deliberate = new Map([
    ['renameInput', ['Rows', 'WorkspaceBrowser']],
    ['title', ['Rows', 'WorkspacePicker']],
  ])
  const owners = new Map()
  for (const { name, keys } of classMaps()) {
    for (const key of keys) {
      if (!owners.has(key)) owners.set(key, [])
      owners.get(key).push(name)
    }
  }
  for (const [key, names] of owners) {
    if (names.length > 1) assert.deepEqual(names.sort(), deliberate.get(key), `跨表类名 ${key} 冲突，请加域前缀`)
  }
})
