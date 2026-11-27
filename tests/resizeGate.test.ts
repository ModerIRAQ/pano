import { describe, expect, it, vi } from 'vitest'
import { createResizeGate } from '../src/renderer/resizeGate'

const drain = () => new Promise<void>((resolve) => queueMicrotask(resolve))

describe('createResizeGate', () => {
  it('coalesces a same-tick burst of grid changes into one send, last wins', async () => {
    const send = vi.fn()
    const gate = createResizeGate(send)
    gate.note(400, 31)
    gate.note(380, 29)
    gate.note(374, 27)
    expect(send).not.toHaveBeenCalled()
    await drain()
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(374, 27)
  })

  it('sends each tick separately, so a later resize still reaches the PTY', async () => {
    const send = vi.fn()
    const gate = createResizeGate(send)
    gate.note(100, 20)
    await drain()
    expect(send).toHaveBeenCalledTimes(1)
    gate.note(120, 24)
    expect(send).toHaveBeenCalledTimes(1)
    await drain()
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith(120, 24)
  })

  it('a note made during the flush is delivered next, not lost', async () => {
    const send = vi.fn()
    let gate: ReturnType<typeof createResizeGate>
    gate = createResizeGate((cols, rows) => {
      send(cols, rows)
      if (cols === 100) gate.note(110, 21)
    })
    gate.note(100, 20)
    await drain()
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenNthCalledWith(1, 100, 20)
    expect(send).toHaveBeenNthCalledWith(2, 110, 21)
  })

  it('dispose cancels the pending send and silences later notes', async () => {
    const send = vi.fn()
    const gate = createResizeGate(send)
    gate.note(70, 9)
    gate.dispose()
    await drain()
    expect(send).not.toHaveBeenCalled()
    gate.note(71, 10)
    await drain()
    expect(send).not.toHaveBeenCalled()
  })

  it('notes without a pending schedule send nothing on their own', async () => {
    const send = vi.fn()
    const gate = createResizeGate(send)
    await drain()
    expect(send).not.toHaveBeenCalled()
    gate.dispose()
  })
})
