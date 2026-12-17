import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotChangeNotices } from './bot-change-notices'

describe('BotChangeNotices without local bots', () => {
  afterEach(() => vi.useRealTimers())

  it('suppresses ordinary changes but coalesces connector status changes into settings notices', () => {
    vi.useFakeTimers()
    const emitted: unknown[] = []
    const notices = new BotChangeNotices({
      hasBots: () => false,
      emit: (scope) => emitted.push(scope),
      delayMs: 500
    })

    notices.changed({ kinds: ['items'] })
    notices.changed({ kinds: ['settings'] })
    vi.advanceTimersByTime(0)
    expect(emitted).toEqual([])

    notices.connectorStatusChanged()
    notices.connectorStatusChanged()
    vi.advanceTimersByTime(0)
    expect(emitted).toEqual([{ kinds: ['settings'] }])

    notices.connectorStatusChanged()
    notices.changed({ kinds: ['items'] })
    notices.connectorStatusChanged()
    vi.advanceTimersByTime(499)
    expect(emitted).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(emitted).toEqual([{ kinds: ['settings'] }, { kinds: ['settings'] }])
    vi.advanceTimersByTime(500)
    expect(emitted).toHaveLength(2)
    notices.dispose()
  })
})
