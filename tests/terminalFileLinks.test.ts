import { describe, expect, it } from 'vitest'
import { extractFileLinks, resolveFileLinkPath } from '../src/renderer/terminalFileLinks'

describe('extractFileLinks', () => {
  it('matches Windows drive paths with optional line and column', () => {
    const line = 'Error in C:\\Users\\dev\\repo\\src\\main\\pty.ts:142:5 while spawning'
    expect(extractFileLinks(line)).toEqual([
      {
        text: 'C:\\Users\\dev\\repo\\src\\main\\pty.ts:142:5',
        path: 'C:\\Users\\dev\\repo\\src\\main\\pty.ts',
        line: 142,
        col: 5,
        startIndex: 9,
        endIndex: 48
      }
    ])
  })

  it('matches relative workspace file references with colons or parentheses', () => {
    const line = 'src/renderer/App.tsx(18,4): error TS2322 and ./tests/store.test.ts:22,'
    const links = extractFileLinks(line)
    expect(links).toHaveLength(2)
    expect(links[0]).toMatchObject({ path: 'src/renderer/App.tsx', line: 18, col: 4 })
    expect(links[1]).toMatchObject({ path: './tests/store.test.ts', line: 22, col: undefined })
  })

  it('ignores HTTP URLs and bare timestamps', () => {
    const line = '12:34:56 Server ready at https://localhost:3000/src/index.ts:10'
    expect(extractFileLinks(line)).toEqual([])
  })
})

describe('resolveFileLinkPath', () => {
  it('resolves relative paths against a Windows working directory', () => {
    expect(resolveFileLinkPath('./src/main/pty.ts', 'F:\\Projects\\pano')).toBe(
      'F:\\Projects\\pano\\src\\main\\pty.ts'
    )
    expect(resolveFileLinkPath('../shared/types.ts', 'F:\\Projects\\pano\\src')).toBe(
      'F:\\Projects\\pano\\shared\\types.ts'
    )
  })

  it('preserves already-absolute paths cleanly', () => {
    expect(resolveFileLinkPath('C:/repo/src/index.ts', 'D:\\other')).toBe('C:\\repo\\src\\index.ts')
    expect(resolveFileLinkPath('/var/log/syslog', '/home/dev')).toBe('/var/log/syslog')
  })
})
