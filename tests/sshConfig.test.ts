import { describe, expect, it } from 'vitest'
import { parseSshConfig } from '../src/main/remote/sshConfig'

describe('parseSshConfig', () => {
  it('parses a plain Host block', () => {
    const hosts = parseSshConfig(`
Host mybox
  HostName 192.168.1.10
  User alice
  Port 2222
  IdentityFile ~/.ssh/mybox_key
  ProxyJump bastion
`)
    expect(hosts).toHaveLength(1)
    expect(hosts[0]).toEqual({
      alias: 'mybox',
      hostName: '192.168.1.10',
      user: 'alice',
      port: 2222,
      identityFile: '~/.ssh/mybox_key',
      proxyJump: 'bastion'
    })
  })

  it('gives every alias on one Host line its own entry', () => {
    const hosts = parseSshConfig(`
Host alpha beta gamma
  HostName shared.example.com
  User deploy
`)
    expect(hosts.map((h) => h.alias)).toEqual(['alpha', 'beta', 'gamma'])
    for (const host of hosts) {
      expect(host.hostName).toBe('shared.example.com')
      expect(host.user).toBe('deploy')
    }
  })

  it('skips wildcard, negated, and question-mark patterns', () => {
    const hosts = parseSshConfig(`
Host *.internal
  User skip1
Host !banned
  User skip2
Host prod-?
  User skip3
Host real
  HostName real.example.com
`)
    expect(hosts.map((h) => h.alias)).toEqual(['real'])
  })

  it('accepts = between keyword and value', () => {
    const hosts = parseSshConfig(`
Host eqbox
  HostName=eq.example.com
  Port=2200
  User=equser
`)
    expect(hosts[0].hostName).toBe('eq.example.com')
    expect(hosts[0].port).toBe(2200)
    expect(hosts[0].user).toBe('equser')
  })

  it('matches keywords case-insensitively', () => {
    const hosts = parseSshConfig(`
host casebox
  hostname case.example.com
  USER CaseUser
  pOrT 2201
`)
    expect(hosts[0].alias).toBe('casebox')
    expect(hosts[0].hostName).toBe('case.example.com')
    expect(hosts[0].user).toBe('CaseUser')
    expect(hosts[0].port).toBe(2201)
  })

  it('applies first-value-wins inside a block', () => {
    const hosts = parseSshConfig(`
Host first
  User firstuser
  User seconduser
  HostName a.example.com
  HostName b.example.com
`)
    expect(hosts[0].user).toBe('firstuser')
    expect(hosts[0].hostName).toBe('a.example.com')
  })

  it('applies the earlier block when two blocks share an alias', () => {
    const hosts = parseSshConfig(`
Host dup
  User early
Host other dup
  User late
`)
    const dup = hosts.find((h) => h.alias === 'dup')
    const other = hosts.find((h) => h.alias === 'other')
    expect(dup?.user).toBe('early')
    expect(other?.user).toBe('late')
  })

  it('unquotes quoted values and honours comments and blank lines', () => {
    const hosts = parseSshConfig(`
# a leading comment
Host quoted # trailing comment

  HostName "quoted.example.com"
  User "quoted user"
  IdentityFile ~/.ssh/id_ed25519 # key comment
`)
    expect(hosts[0].hostName).toBe('quoted.example.com')
    expect(hosts[0].user).toBe('quoted user')
    expect(hosts[0].identityFile).toBe('~/.ssh/id_ed25519')
  })

  it('ignores Include directives and unknown keywords', () => {
    const hosts = parseSshConfig(`
Include ~/.ssh/other_config
Host inc
  HostName inc.example.com
  Compression yes
`)
    expect(hosts).toHaveLength(1)
    expect(hosts[0].alias).toBe('inc')
    expect(hosts[0].hostName).toBe('inc.example.com')
  })

  it('fills defaults for fields a block never sets', () => {
    const hosts = parseSshConfig('Host bare\n')
    expect(hosts[0]).toEqual({
      alias: 'bare',
      hostName: '',
      user: '',
      port: 22,
      identityFile: '',
      proxyJump: ''
    })
  })

  it('parses a config with global defaults before Host blocks', () => {
    const hosts = parseSshConfig(`
Host *
  ServerAliveInterval 30

Host after
  HostName after.example.com
`)
    expect(hosts.map((h) => h.alias)).toEqual(['after'])
    expect(hosts[0].hostName).toBe('after.example.com')
  })
})
