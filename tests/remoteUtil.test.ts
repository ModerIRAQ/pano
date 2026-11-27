import { describe, expect, it } from 'vitest'
import {
  addedToast,
  joinRemotePath,
  parentRemotePath,
  pathBreadcrumbs,
  serverSubtitle,
  touchesConnectionField,
  typeAheadMatch
} from '../src/renderer/util/remote'
import { normalizeRemoteServer } from '../src/shared/remote'

describe('pathBreadcrumbs', () => {
  it('splits an absolute path into cumulative segments', () => {
    expect(pathBreadcrumbs('/home/alice/src')).toEqual([
      { label: '/', path: '/', sepBefore: false },
      { label: 'home', path: '/home', sepBefore: false },
      { label: 'alice', path: '/home/alice', sepBefore: true },
      { label: 'src', path: '/home/alice/src', sepBefore: true }
    ])
  })

  it('collapses root and trailing slashes', () => {
    expect(pathBreadcrumbs('/')).toEqual([{ label: '/', path: '/', sepBefore: false }])
    expect(pathBreadcrumbs('/var/log/')).toEqual([
      { label: '/', path: '/', sepBefore: false },
      { label: 'var', path: '/var', sepBefore: false },
      { label: 'log', path: '/var/log', sepBefore: true }
    ])
  })

  it('renders no separator right after the root crumb', () => {
    const rendered = pathBreadcrumbs('/home/dev').flatMap((c) => (c.sepBefore ? ['/', c.label] : [c.label]))
    expect(rendered).toEqual(['/', 'home', '/', 'dev'])
  })
})

describe('joinRemotePath / parentRemotePath', () => {
  it('joins without doubling separators', () => {
    expect(joinRemotePath('/home/a', 'x')).toBe('/home/a/x')
    expect(joinRemotePath('/', 'x')).toBe('/x')
    expect(joinRemotePath('/home/a/', 'x')).toBe('/home/a/x')
  })

  it('computes the parent', () => {
    expect(parentRemotePath('/home/alice')).toBe('/home')
    expect(parentRemotePath('/home')).toBe('/')
    expect(parentRemotePath('/')).toBe('/')
  })
})

describe('typeAheadMatch', () => {
  it('matches a case-insensitive prefix, never a substring', () => {
    expect(typeAheadMatch('Sources', 'so')).toBe(true)
    expect(typeAheadMatch('Sources', 'SO')).toBe(true)
    expect(typeAheadMatch('Sources', 'urc')).toBe(false)
    expect(typeAheadMatch('Sources', '')).toBe(false)
  })
})

describe('touchesConnectionField', () => {
  it('flags connection fields and ignores cosmetic ones', () => {
    expect(touchesConnectionField({ host: 'x' })).toBe(true)
    expect(touchesConnectionField({ port: 22 })).toBe(true)
    expect(touchesConnectionField({ authMethod: 'key' })).toBe(true)
    expect(touchesConnectionField({ jumpHost: 'b' })).toBe(true)
    expect(touchesConnectionField({ name: 'x' })).toBe(false)
    expect(touchesConnectionField({ startupCommand: 'y' })).toBe(false)
    expect(touchesConnectionField({ defaultPath: '~' })).toBe(false)
    expect(touchesConnectionField({})).toBe(false)
  })
})

describe('serverSubtitle / addedToast', () => {
  it('renders user@host with a non-default port', () => {
    const s = normalizeRemoteServer({ kind: 'Ssh', username: 'a', host: 'h', port: 2200 })
    expect(serverSubtitle(s)).toBe('a@h:2200')
    const s22 = normalizeRemoteServer({ kind: 'Ssh', username: 'a', host: 'h', port: 22 })
    expect(serverSubtitle(s22)).toBe('a@h')
  })

  it('renders WSL and alias forms', () => {
    const wsl = normalizeRemoteServer({ kind: 'Wsl', distro: 'Ubuntu' })
    expect(serverSubtitle(wsl)).toBe('WSL · Ubuntu')
    const alias = normalizeRemoteServer({ kind: 'Ssh', sshConfigAlias: 'mybox', username: 'me' })
    expect(serverSubtitle(alias)).toBe('me@mybox')
  })

  it('toasts the added path per kind', () => {
    const s = normalizeRemoteServer({ kind: 'Ssh', username: 'a', host: 'h' })
    expect(addedToast(s, '/srv/app')).toBe('Added a@h:/srv/app')
    const wsl = normalizeRemoteServer({ kind: 'Wsl', distro: 'Ubuntu' })
    expect(addedToast(wsl, '/home/me')).toBe('Added wsl:Ubuntu:/home/me')
  })
})
