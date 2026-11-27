import { describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'

const { mockClipboard } = vi.hoisted(() => ({
  mockClipboard: {
    readText: vi.fn().mockReturnValue(''),
    readBuffer: vi.fn().mockReturnValue(Buffer.alloc(0)),
    read: vi.fn().mockReturnValue(''),
    readImage: vi.fn().mockReturnValue({ isEmpty: () => true, toPNG: () => Buffer.alloc(0) })
  }
}))

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn().mockReturnValue(tmpdir())
  },
  clipboard: mockClipboard
}))

import {
  formatPathForPaste,
  readClipboardFilePath,
  readClipboardContent
} from '../src/main/util/clipboardImage'
import { writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

describe('clipboard image and file pasting', () => {
  describe('formatPathForPaste', () => {
    it('returns empty string for empty input', () => {
      expect(formatPathForPaste('')).toBe('')
    })

    it('returns unquoted path when path contains no spaces', () => {
      expect(formatPathForPaste('C:\\Users\\user\\AppData\\Local\\Temp\\image.png')).toBe(
        'C:\\Users\\user\\AppData\\Local\\Temp\\image.png'
      )
    })

    it('wraps path in double quotes when path contains spaces', () => {
      expect(formatPathForPaste('C:\\Users\\John Doe\\AppData\\Local\\Temp\\image.png')).toBe(
        '"C:\\Users\\John Doe\\AppData\\Local\\Temp\\image.png"'
      )
      expect(formatPathForPaste('/home/user/my images/pic.png')).toBe(
        '"/home/user/my images/pic.png"'
      )
    })
  })

  describe('readClipboardFilePath', () => {
    it('extracts existing file from FileNameW buffer', () => {
      const testFile = join(tmpdir(), 'pano-test-paste-1.tmp')
      writeFileSync(testFile, 'test')
      try {
        const buf = Buffer.from(testFile + '\0', 'utf16le')
        mockClipboard.readBuffer.mockImplementation((format: string) => {
          if (format === 'FileNameW') return buf
          return Buffer.alloc(0)
        })

        const result = readClipboardFilePath()
        const expected = testFile.includes(' ') ? `"${testFile}"` : testFile
        expect(result).toBe(expected)
      } finally {
        mockClipboard.readBuffer.mockReset()
        try {
          unlinkSync(testFile)
        } catch {}
      }
    })

    it('extracts multiple existing files from FileNameW buffer', () => {
      const testFile1 = join(tmpdir(), 'pano-test-paste-multi1.tmp')
      const testFile2 = join(tmpdir(), 'pano-test-paste-multi2.tmp')
      writeFileSync(testFile1, 'test1')
      writeFileSync(testFile2, 'test2')
      try {
        const buf = Buffer.from(`${testFile1}\0${testFile2}\0\0`, 'utf16le')
        mockClipboard.readBuffer.mockImplementation((format: string) => {
          if (format === 'FileNameW') return buf
          return Buffer.alloc(0)
        })

        const result = readClipboardFilePath()
        const expected1 = testFile1.includes(' ') ? `"${testFile1}"` : testFile1
        const expected2 = testFile2.includes(' ') ? `"${testFile2}"` : testFile2
        expect(result).toBe(`${expected1} ${expected2}`)
      } finally {
        mockClipboard.readBuffer.mockReset()
        try {
          unlinkSync(testFile1)
          unlinkSync(testFile2)
        } catch {}
      }
    })
  })

  describe('readClipboardContent', () => {
    it('prioritizes plain text over files', () => {
      mockClipboard.readText.mockReturnValue('hello world')
      expect(readClipboardContent()).toBe('hello world')
      mockClipboard.readText.mockReturnValue('')
    })
  })
})
