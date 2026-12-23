import { describe, expect, it } from 'vitest'
import {
  buildClaudeQuotaSection,
  buildCompanionQuotaStrip,
  claudeRealtimeGapNote,
  claudeRegistrationRows,
  claudeSetupHint,
  claudeSourceStatusText,
  cursorSourceStatusText,
  orcaSourceStatusText,
  companionQuotaChipAriaLabel,
  companionQuotaChipHint,
  companionQuotaFreshnessText,
  companionResetDetailText,
  companionSearchAlertText,
  companionSearchHintOverlaps,
  companionSearchIconHint,
  companionSearchMetaText,
  companionSearchPlaceholder,
  placeFloatActionHint,
  COMPANION_SEARCH_PLACEHOLDER,
  COMPANION_SEARCH_STALE_ALERT,
  resolveCompanionProjectMarker,
  resolveCompanionRowMarker,
  resolveCompanionQuotaSurface,
  resolveCompanionWaterBallPresentation,
  companionTaskElapsedCompact,
  companionTaskMetaProjectName,
  companionTaskTopologyCompact,
  companionTaskTopologyDetail,
  buildCompanionTaskMetaLine,
  type CompanionCodexQuotaWindow,
  type CompanionSnapshotSlice,
  type CompanionWaterBallCodexReadings,
  companionQuotaRefreshReceiptText
} from '../../src/domain/companionPresentation'
import { emptyClaudeEnvironment, emptyClaudeQuota, normalizeClaudeQuota } from '../../src/domain/claude'
import type { CodexQuotaReading } from '../../src/domain/codexPresentation'
import type { MagpieQuotaProvider } from '../../src/domain/magpieQuota'

const READY_ENVIRONMENT = {
  ...emptyClaudeEnvironment(),
  installed: true,
  homeReady: true,
  authenticated: true,
  cliVersion: '2.1.220',
  hooks: 'installed' as const,
  statusline: 'installed' as const
}

function slice(patch: Partial<CompanionSnapshotSlice> = {}): CompanionSnapshotSlice {
  return {
    providers: { codex: true, claude: true, cursor: false },
    claudeQuota: normalizeClaudeQuota({ five_hour: { used_percentage: 30 }, seven_day: { used_percentage: 55 } }),
    claudeEnvironment: READY_ENVIRONMENT,
    ...patch
  }
}

function codexReading(kind: 'short' | 'weekly', remainingPercent: number): CodexQuotaReading {
  return {
    kind,
    family: 'normal',
    label: kind === 'short' ? '5h' : 'Weekly',
    longLabel: kind === 'short' ? '5 小时限额' : '周限额',
    bucket: { remainingPercent, resetAt: null, windowMinutes: null },
    limitName: ''
  }
}

describe('water ball presentation', () => {
  it('does not override anything in codex-only compatibility mode', () => {
    const result = resolveCompanionWaterBallPresentation(slice({ providers: { codex: true, claude: false, cursor: false } }))
    expect(result.percentOverride).toBeNull()
    expect(result.ariaSuffix).toBe('')
    expect(result.mapping.compatibility).toBe(true)
  })

  it('returns the compatibility result for a missing slice', () => {
    expect(resolveCompanionWaterBallPresentation(null).percentOverride).toBeNull()
    expect(resolveCompanionWaterBallPresentation(undefined).mapping.percent).toBe('codex')
  })

  it('puts the claude percentage in the centre while both providers are live', () => {
    const result = resolveCompanionWaterBallPresentation(slice())
    expect(result.mapping).toMatchObject({ liquid: 'codex', ring: 'codex', percent: 'claude' })
    // The centre reads the plain weekly window (55% used), not the 5-hour one.
    expect(result.percentOverride).toBe(45)
    expect(result.percentProviderLabel).toBe('Claude')
    expect(result.ariaSuffix).toBe('，Claude 剩余 45%')
  })

  it('falls back to the legacy rendering while claude is not installed', () => {
    const result = resolveCompanionWaterBallPresentation(slice({ claudeEnvironment: emptyClaudeEnvironment() }))
    expect(result.percentOverride).toBeNull()
    expect(result.mapping.compatibility).toBe(true)
  })

  it('still shows a real reading from a degraded provider', () => {
    // Hook registration governs task state, not quota: once a genuine reading
    // exists, hiding it would be less useful than showing it.
    const result = resolveCompanionWaterBallPresentation(slice({
      claudeEnvironment: { ...READY_ENVIRONMENT, hooks: 'missing' }
    }))
    expect(result.percentOverride).toBe(45)
  })

  it('falls back to the legacy rendering while claude has no quota reading yet', () => {
    const result = resolveCompanionWaterBallPresentation(slice({ claudeQuota: emptyClaudeQuota() }))
    expect(result.percentOverride).toBeNull()
    expect(result.percentProviderLabel).toBe('')
  })

  it('lets claude own the whole ball when it is the only enabled provider', () => {
    const result = resolveCompanionWaterBallPresentation(slice({ providers: { codex: false, claude: true, cursor: false } }))
    expect(result.mapping).toMatchObject({ liquid: 'claude', ring: 'claude', percent: 'claude' })
    expect(result.percentOverride).toBe(45)
  })

  it('rounds and clamps the displayed percentage', () => {
    const result = resolveCompanionWaterBallPresentation(slice({
      claudeQuota: normalizeClaudeQuota({ seven_day: { used_percentage: 33.33 } })
    }))
    expect(result.percentOverride).toBe(67)
  })

  it('reads the plain weekly window rather than a scoped one', () => {
    const result = resolveCompanionWaterBallPresentation(slice({
      claudeQuota: normalizeClaudeQuota({
        five_hour: { used_percentage: 30 },
        seven_day: { used_percentage: 10 },
        seven_day_opus: { used_percentage: 80 }
      })
    }))
    expect(result.percentOverride).toBe(90)
  })

  it('falls back to the 5-hour window when the weekly window is absent', () => {
    const result = resolveCompanionWaterBallPresentation(slice({
      claudeQuota: normalizeClaudeQuota({ five_hour: { used_percentage: 30 } })
    }))
    expect(result.percentOverride).toBe(70)
  })

  it('pairs the Fable weekly with the plain one when the account reports both', () => {
    const result = resolveCompanionWaterBallPresentation(slice({
      claudeQuota: normalizeClaudeQuota({
        five_hour: { used_percentage: 30 },
        seven_day: { used_percentage: 55 },
        seven_day_fable: { used_percentage: 21 }
      })
    }))
    // Centre reads `79/45`: Fable first, plain weekly second, no unit.
    expect(result.scopedPercent).toBe(79)
    expect(result.percentOverride).toBe(45)
    expect(result.scopedLabel).toBe('Fable')
    expect(result.ariaSuffix).toBe('，Claude Fable周限额剩余 79%，普通周限额剩余 45%')
  })

  it('prefers the Fable weekly over another scoped weekly in the leading position', () => {
    const result = resolveCompanionWaterBallPresentation(slice({
      claudeQuota: normalizeClaudeQuota({
        seven_day: { used_percentage: 55 },
        seven_day_opus: { used_percentage: 90 },
        seven_day_fable_5: { used_percentage: 21, display_name: 'Fable 5' }
      })
    }))
    expect(result.scopedPercent).toBe(79)
    expect(result.scopedLabel).toBe('Fable 5')
  })

  it('stays a single percentage while the account reports no scoped weekly', () => {
    const result = resolveCompanionWaterBallPresentation(slice())
    expect(result.scopedPercent).toBeNull()
    expect(result.scopedLabel).toBe('')
    expect(result.ariaSuffix).toBe('，Claude 剩余 45%')
  })

  it('never pairs a scoped weekly with the 5-hour fallback', () => {
    // Two different window lengths behind one slash would read as one comparison.
    const result = resolveCompanionWaterBallPresentation(slice({
      claudeQuota: normalizeClaudeQuota({
        five_hour: { used_percentage: 30 },
        seven_day_fable: { used_percentage: 21 }
      })
    }))
    expect(result.percentOverride).toBe(70)
    expect(result.scopedPercent).toBeNull()
  })

  it('keeps the codex channels while codex has a positive reading', () => {
    const result = resolveCompanionWaterBallPresentation(slice(), {
      primary: codexReading('short', 62),
      secondary: codexReading('weekly', 40)
    })
    expect(result.liquidPercent).toBeNull()
    expect(result.ringPercent).toBeNull()
    expect(result.percentOverride).toBe(45)
  })

  it('borrows Claude liquid but keeps the mixed-mode ring assigned to Codex', () => {
    const result = resolveCompanionWaterBallPresentation(slice(), {})
    expect(result.liquidPercent).toBe(70)
    expect(result.mapping.ring).toBe('codex')
    expect(result).toMatchObject({ ringPercent: null, ringVisible: false, ringSource: null, ringReason: 'no-weekly-reading' })
    expect(result.percentOverride).toBe(45)
  })

  it('keeps the codex channels on a real zero (exhausted) reading', () => {
    // 0% is real data — quota exhausted — not an absent reading. The channels
    // stay with codex at 0 rather than borrowing claude's values.
    const result = resolveCompanionWaterBallPresentation(slice(), {
      primary: codexReading('short', 0),
      secondary: codexReading('weekly', 0)
    })
    expect(result.liquidPercent).toBeNull()
    expect(result.ringPercent).toBeNull()
  })

  it('lets claude fill liquid and ring in claude-only mode', () => {
    const result = resolveCompanionWaterBallPresentation(slice({ providers: { codex: false, claude: true, cursor: false } }), {})
    expect(result.liquidPercent).toBe(70)
    expect(result.ringPercent).toBe(45)
  })

  it('never leaks claude into the codex-only compatibility path', () => {
    const result = resolveCompanionWaterBallPresentation(slice({ providers: { codex: true, claude: false, cursor: false } }), {})
    expect(result.liquidPercent).toBeNull()
    expect(result.ringPercent).toBeNull()
  })

  it('keeps the pair out of every compatibility path', () => {
    expect(resolveCompanionWaterBallPresentation(null).scopedPercent).toBeNull()
    expect(resolveCompanionWaterBallPresentation(slice({
      providers: { codex: true, claude: false, cursor: false },
      claudeQuota: normalizeClaudeQuota({
        seven_day: { used_percentage: 55 },
        seven_day_fable: { used_percentage: 21 }
      })
    })).scopedPercent).toBeNull()
    expect(resolveCompanionWaterBallPresentation(slice({
      claudeEnvironment: emptyClaudeEnvironment(),
      claudeQuota: normalizeClaudeQuota({
        seven_day: { used_percentage: 55 },
        seven_day_fable: { used_percentage: 21 }
      })
    })).scopedPercent).toBeNull()
  })
})

describe('water ball Magpie remote limit fallback', () => {
  const keyCard: MagpieQuotaProvider = {
    provider: 'remote-magpie/~keys',
    kind: 'plan',
    windows: [{
      name: 'Daily tokens',
      remaining: 67.49,
      amount: 123.4,
      limit: 1000,
      unit: 'tokens',
      resetsAt: '2026-11-11T00:00:00Z'
    }]
  }
  const now = Date.parse('2026-11-10T00:00:00Z')
  const freeCodex: CompanionWaterBallCodexReadings = { quota: { status: 'ok', plan: 'free' }, now }

  function remoteSlice(patch: Partial<CompanionSnapshotSlice> = {}): CompanionSnapshotSlice {
    return slice({
      providers: { codex: true, claude: false, cursor: false, orca: false },
      magpieQuota: { providers: [keyCard], status: 'ok', updatedAt: now },
      ...patch
    })
  }

  function expectLegacyPresentation(
    snapshot: CompanionSnapshotSlice | null | undefined,
    codex: CompanionWaterBallCodexReadings = freeCodex
  ) {
    const result = resolveCompanionWaterBallPresentation(snapshot, codex)
    const legacy = resolveCompanionWaterBallPresentation(
      snapshot ? { ...snapshot, magpieQuota: undefined } : snapshot,
      codex
    )
    expect(result).toEqual({ ...legacy, quotaGrid: result.quotaGrid })
    expect(result.remoteLimit).toBeNull()
    return result
  }

  it('uses a unique remote key limit for a confirmed free Codex account with no agent readings', () => {
    const result = resolveCompanionWaterBallPresentation(remoteSlice(), freeCodex)
    expect(result).toMatchObject({
      mapping: { liquid: 'codex', ring: 'codex', percent: 'codex', compatibility: true },
      percentOverride: 67.49,
      ringPercent: 67.49,
      ringVisible: true,
      ringSource: 'remote-key',
      ringReason: 'free-codex-key-limit',
      liquidPercent: null,
      percentProviderLabel: '',
      scopedPercent: null,
      scopedLabel: '',
      remoteLimit: {
        remainingPercent: 67.49,
        used: 123.4,
        limit: 1000,
        unit: 'tokens',
        name: 'Daily tokens',
        resetAt: Date.parse('2026-11-11T00:00:00Z'),
        stale: false
      }
    })
    expect(result.quotaGrid.cells).toEqual([])
    expect(result.ariaSuffix).not.toMatch(/Magpie|Daily tokens/)
    for (const text of ['限额剩余 67.5%', '已用 123.4 tokens', '上限 1,000 tokens', '重置 2026']) {
      expect(result.ariaSuffix).toContain(text)
      expect(result.quotaHint).toContain(text)
    }
    expect(result.ariaSuffix).toBe(`，${result.quotaHint}`)
    expect(result.ariaSuffix).not.toMatch(/过期|上次数据/)
  })

  it.each(['free', ' Free ', 'FREE', '\tFrEe\n'])('normalizes the confirmed account plan %j', (plan) => {
    expect(resolveCompanionWaterBallPresentation(remoteSlice(), {
      now, quota: { status: 'ok', plan }
    }).percentOverride).toBe(67.49)
  })

  it.each([
    [0, '0%'],
    [0.45, '<1%'],
    [100, '100%'],
    [49.49, '49.5%'],
    [49.5, '49.5%'],
    [99.5, '99.5%']
  ] as const)('preserves %s percent for the centre and ring and rounds only the text', (remaining, text) => {
    const result = resolveCompanionWaterBallPresentation(remoteSlice({
      magpieQuota: {
        providers: [{ ...keyCard, windows: [{ name: 'Daily', remaining, unit: 'tokens' }] }],
        status: 'ok',
        updatedAt: 1
      }
    }), freeCodex)
    expect(result.percentOverride).toBe(remaining)
    expect(result.ringPercent).toBe(remaining)
    expect(result.ringVisible).toBe(true)
    expect(result.ariaSuffix).toContain(`限额剩余 ${text}；`)
    expect(result.liquidPercent).toBeNull()
    expect(result.percentProviderLabel).toBe('')
    expect(result.remoteLimit?.remainingPercent).toBe(remaining)
  })

  it('projects a computed USD limit with its original source amounts', () => {
    const result = resolveCompanionWaterBallPresentation(remoteSlice({
      magpieQuota: {
        providers: [{ ...keyCard, windows: [{ name: 'Monthly spend', amount: 12.5, limit: 20, unit: 'USD' }] }],
        status: 'ok',
        updatedAt: 1
      }
    }), freeCodex)
    expect(result).toMatchObject({
      percentOverride: 37.5,
      ringPercent: 37.5,
      liquidPercent: null,
      remoteLimit: { remainingPercent: 37.5, used: 12.5, limit: 20, unit: 'USD', name: 'Monthly spend' }
    })
    expect(result.ariaSuffix).not.toMatch(/Magpie|Monthly spend/)
    for (const text of ['限额剩余 37.5%', '已用 12.5 USD', '上限 20 USD', '重置时间未提供']) {
      expect(result.ariaSuffix).toContain(text)
      expect(result.quotaHint).toContain(text)
    }
  })

  it.each(['ok', 'stale'] as const)('accepts Magpie status %s and exposes its freshness accessibly', (status) => {
    const result = resolveCompanionWaterBallPresentation(remoteSlice({
      magpieQuota: { providers: [keyCard], status, updatedAt: 1 }
    }), freeCodex)
    expect(result).toMatchObject({
      percentOverride: 67.49,
      ringPercent: 67.49,
      liquidPercent: null,
      quotaStale: status === 'stale',
      remoteLimit: { stale: status === 'stale' }
    })
    if (status === 'stale') {
      expect(result.ariaSuffix).toMatch(/过期/)
      expect(result.quotaHint).toMatch(/过期/)
    } else {
      expect(result.ariaSuffix).not.toMatch(/过期/)
      expect(result.quotaHint).not.toMatch(/过期/)
    }
  })

  it('marks a retained key stale at reset without increasing either reading', () => {
    const reset = Date.parse('2026-11-11T00:00:00Z')
    const result = resolveCompanionWaterBallPresentation(remoteSlice(), { ...freeCodex, now: reset })
    expect(result).toMatchObject({
      percentOverride: 67.49, ringPercent: 67.49, quotaStale: true, remoteLimit: { stale: true, resetAt: reset }
    })
    expect(result.ariaSuffix).toContain('上次数据')
  })

  it.each([undefined, 'temporarily unavailable'])('marks retained asOf data stale in an ok snapshot with error %s', (error) => {
    const result = resolveCompanionWaterBallPresentation(remoteSlice({
      magpieQuota: {
        providers: [{ ...keyCard, error, asOf: '2026-11-10T00:00:00Z' }],
        status: 'ok',
        updatedAt: 1
      }
    }), freeCodex)
    expect(result).toMatchObject({ percentOverride: 67.49, ringPercent: 67.49, remoteLimit: { stale: true } })
    expect(result.ariaSuffix).toContain('限额剩余 67.5%')
    expect(result.ariaSuffix).toMatch(/过期/)
    expect(result.quotaHint).toMatch(/过期/)
  })

  it.each(['idle', 'loading', 'error'] as const)('keeps legacy presentation for Magpie status %s', (status) => {
    expectLegacyPresentation(remoteSlice({
      magpieQuota: { providers: [keyCard], status, updatedAt: 1 }
    }))
  })

  it.each(['idle', 'loading', 'stale', 'error'] as const)('does not replace a free Codex snapshot with status %s', (status) => {
    expectLegacyPresentation(remoteSlice(), { quota: { status, plan: 'free' } })
  })

  it.each(['plus', 'promax', 'team', 'unknown', '', 'free trial'])('keeps legacy presentation for plan %j', (plan) => {
    expectLegacyPresentation(remoteSlice(), { quota: { status: 'ok', plan } })
  })

  it('requires an explicit successful free-account snapshot', () => {
    expectLegacyPresentation(remoteSlice(), {})
    expectLegacyPresentation(remoteSlice(), { primary: null, secondary: null })
  })

  it.each([
    { codex: false, claude: false, cursor: false, orca: false },
    { codex: false, claude: true, cursor: false, orca: false },
    { codex: true, claude: true, cursor: false, orca: false },
    { codex: true, claude: false, cursor: true, orca: false },
    { codex: true, claude: false, cursor: false, orca: true }
  ])('requires Codex alone to be enabled: %j', (providers) => {
    expectLegacyPresentation(remoteSlice({ providers }))
  })

  it('does not activate merely because an enabled Claude provider currently has no readable quota', () => {
    expectLegacyPresentation(remoteSlice({
      providers: { codex: true, claude: true, cursor: false, orca: false },
      claudeEnvironment: emptyClaudeEnvironment(),
      claudeQuota: emptyClaudeQuota()
    }))
  })

  it('preserves the existing Claude channels and accessible text in mixed mode', () => {
    const result = expectLegacyPresentation(remoteSlice({
      providers: { codex: true, claude: true, cursor: false, orca: false }
    }))
    expect(result).toMatchObject({
      percentOverride: 45,
      ringPercent: null,
      ringVisible: false,
      ringSource: null,
      liquidPercent: 70,
      percentProviderLabel: 'Claude',
      ariaSuffix: '，Claude 剩余 45%'
    })
  })

  it.each([
    ['primary', 'short', 0, null],
    ['primary', 'short', 65, null],
    ['primary', 'weekly', 0, 0],
    ['secondary', 'weekly', 0, 0],
    ['secondary', 'weekly', 42, 42],
    ['secondary', 'short', 0, null]
  ] as const)('preserves native %s %s quota at %s percent', (slot, kind, remaining, ringPercent) => {
    const reading = codexReading(kind, remaining)
    const compact = { ...freeCodex, [slot]: reading }
    const full = {
      ...compact,
      quota: { version: 1 as const, status: 'ok' as const, plan: 'free', updatedAt: now, short: null, weekly: null, [kind]: reading.bucket }
    }
    for (const input of [compact, full]) {
      const result = expectLegacyPresentation(remoteSlice(), input)
      expect(result).toMatchObject({
        percentOverride: null, liquidPercent: null,
        ringPercent, ringVisible: ringPercent !== null, ringSource: ringPercent === null ? null : 'codex'
      })
      const surface = resolveCompanionQuotaSurface(remoteSlice(), input)
      expect(surface.result.remoteKey).toBeNull()
      expect(surface.presentation).toEqual(result)
    }
  })

  it('blocks key fallback for Spark without treating a Spark week as an ordinary week', () => {
    const spark: CodexQuotaReading = {
      ...codexReading('weekly', 82), family: 'spark', label: 'Spark Weekly', longLabel: 'Spark 周额度'
    }
    const surface = resolveCompanionQuotaSurface(remoteSlice(), { ...freeCodex, primary: spark })
    expect(surface.result).toMatchObject({ remoteKey: null, currentWeekly: null, nativeQuota: null })
    expect(surface.presentation).toMatchObject({ ringVisible: false, ringPercent: null, percentOverride: null })
  })

  it('prefers a complete native snapshot over a conflicting compact week and retains reset freshness', () => {
    const supplied = { ...freeCodex, secondary: codexReading('weekly', 95) }
    const weekly = { ...codexReading('weekly', 33).bucket, resetAt: now }
    const surface = resolveCompanionQuotaSurface(remoteSlice(), {
      ...supplied, quota: { version: 1, status: 'ok', plan: 'free', short: null, weekly, updatedAt: now }
    })
    expect(surface.result.currentWeekly).toEqual({ percent: 33, resetAt: now, stale: true })
    expect(surface.presentation).toMatchObject({ ringSource: 'codex', ringPercent: 33, quotaStale: true, remoteLimit: null })
  })

  it.each([
    ['grok', '7 days', 'grok', 'Grok 50%'],
    ['remote-magpie/grok', '7 days', 'grok', 'Grok 50%'],
    ['cursor', 'Cursor Models', 'cursor-models', 'Cursor 50%，部分数据'],
    ['cursor', 'Other Models', 'cursor-other', 'Cursor 50%，部分数据'],
    ['remote-magpie/cursor', 'Cursor Models', 'cursor-models', 'Cursor 50%，部分数据'],
    ['remote-magpie/cursor', 'Other Models', 'cursor-other', 'Cursor 50%，部分数据']
  ])('blocks replacement for raw %s / %s agent quota including real zero', (provider, name, key, hint) => {
    for (const remaining of [0, 50]) {
      const agent = { provider, windows: [{ name, remaining }] }
      const withAgent = (providers: MagpieQuotaProvider[]) => remoteSlice({
        magpieQuota: { providers, status: 'ok', updatedAt: now }
      })
      const result = resolveCompanionWaterBallPresentation(withAgent([keyCard, agent]), freeCodex)
      expect(result).toEqual(resolveCompanionWaterBallPresentation(withAgent([agent]), freeCodex))
      expect(result).toMatchObject({ remoteLimit: null, percentOverride: null, ringPercent: null, liquidPercent: null })
      expect(result.quotaHint).toBe(remaining ? hint : '')
      expect(result.quotaGrid.cells).toEqual(remaining
        ? [expect.objectContaining({ key, kind: 'percent', percent: 50, text: '50%' })] : [])
    }
  })

  it.each(['codex', 'remote-magpie/codex'])('keeps a zero %s weekly from replacing the ball', (provider) => {
    expectLegacyPresentation(remoteSlice({
      magpieQuota: {
        providers: [keyCard, { provider, windows: [{ name: '7 days', remaining: 0 }] }],
        status: 'ok',
        updatedAt: 1
      }
    }))
  })

  it.each(['codex', 'remote-magpie/codex'])('fills only a missing or exhausted Codex ring from a visible %s weekly percent', (provider) => {
    const snapshot = remoteSlice({
      magpieQuota: {
        providers: [keyCard, { provider, windows: [{ name: '7 days', remaining: 50 }] }],
        status: 'ok',
        updatedAt: 1
      }
    })
    for (const codex of [
      freeCodex,
      { ...freeCodex, primary: codexReading('weekly', 0) },
      { ...freeCodex, secondary: codexReading('weekly', 0) }
    ]) {
      const result = resolveCompanionWaterBallPresentation(snapshot, codex)
      expect(result.percentOverride).toBeNull()
      expect(result.liquidPercent).toBeNull()
      expect(result.remoteLimit).toBeNull()
      expect(result.ariaSuffix).toBe('，周环 50%')
      expect(result.ringSource).toBe('magpie')
      expect(result.ringReason).toBe(codex === freeCodex ? 'native-weekly-missing' : 'native-weekly-exhausted')
      expect(result.quotaHint).toBe('')
      expect(result.ringPercent).toBe(50)
      expect(result.quotaGrid.cells.find((cell) => cell.key === 'token')).toBeUndefined()
      expect(result.quotaGrid.ariaSuffix).not.toContain('Codex')
    }
  })

  it('keeps only the surviving grid details after the Codex week moves to the ring', () => {
    const providers = [
      { provider: 'codex', windows: [{ name: '7 days', remaining: 50 }] },
      { provider: 'grok', windows: [{ name: '7 days', remaining: 25 }] }
    ]
    const { presentation } = resolveCompanionQuotaSurface(remoteSlice({
      magpieQuota: { providers, status: 'ok', updatedAt: now }
    }), freeCodex)
    expect(presentation).toMatchObject({
      ringSource: 'magpie', ringPercent: 50, ariaSuffix: '，周环 50%', quotaHint: 'Grok 25%',
      quotaGrid: { layout: 'one', ariaSuffix: '，Grok 25%', cells: [{ key: 'grok', percent: 25 }] }
    })
  })

  it('keeps a native weekly reading ahead of the centre Magpie Codex percent', () => {
    const snapshot = remoteSlice({
      magpieQuota: {
        providers: [keyCard, { provider: 'codex', windows: [{ name: '7 days', remaining: 100 }] }],
        status: 'ok',
        updatedAt: 1
      }
    })
    const weekly = codexReading('weekly', 40)
    const compact = { ...freeCodex, secondary: weekly }
    const full = {
      ...compact,
      quota: { version: 1 as const, status: 'ok' as const, plan: 'free', updatedAt: now, short: null, weekly: weekly.bucket }
    }
    for (const input of [compact, full]) {
      const result = resolveCompanionWaterBallPresentation(snapshot, input)
      expect(result).toMatchObject({
        percentOverride: null, liquidPercent: null, remoteLimit: null,
        ringSource: 'codex', ringVisible: true, ringPercent: 40, ringReason: 'native-weekly'
      })
      expect(result.quotaGrid.cells).toEqual([expect.objectContaining({ key: 'token', kind: 'percent', percent: 100 })])
    }
  })

  it('does not replace a Claude ring with the centre Magpie Codex percent', () => {
    const result = resolveCompanionWaterBallPresentation(slice({
      providers: { codex: false, claude: true, cursor: false },
      magpieQuota: {
        providers: [{ provider: 'codex', windows: [{ name: '7 days', remaining: 100 }] }],
        status: 'ok',
        updatedAt: 1
      }
    }))
    expect(result.ringPercent).toBe(45)
    expect(result.ringSource).toBe('claude')
    expect(result.liquidPercent).toBe(70)
    expect(result.percentOverride).toBe(45)
    expect(result.quotaGrid.cells.find((cell) => cell.key === 'token')).toMatchObject({ kind: 'percent', percent: 100 })
  })

  it('uses Magpie on a missing mixed Codex ring without moving it onto a Claude-only ring', () => {
    const magpieQuota = { providers: [{ provider: 'codex', windows: [{ name: '7 days', remaining: 100 }] }], status: 'ok' as const, updatedAt: now }
    const mixed = resolveCompanionWaterBallPresentation(slice({ magpieQuota }), freeCodex)
    expect(mixed).toMatchObject({ ringSource: 'magpie', ringPercent: 100, liquidPercent: 70, percentOverride: 45, remoteLimit: null })
    expect(mixed.quotaGrid.cells).toEqual([])
    const providers = { codex: false, claude: true, cursor: false }
    const zero = resolveCompanionWaterBallPresentation(slice({
      providers, magpieQuota, claudeQuota: normalizeClaudeQuota({ seven_day: { used_percentage: 100 } })
    }))
    expect(zero).toMatchObject({ ringSource: 'claude', ringVisible: true, ringPercent: 0 })
    const missing = resolveCompanionWaterBallPresentation(slice({
      providers, magpieQuota, claudeQuota: normalizeClaudeQuota({ five_hour: { used_percentage: 30 } })
    }))
    expect(missing).toMatchObject({ ringVisible: false, ringPercent: null, ringSource: null })
  })

  it.each(['codex', 'remote-magpie/codex'])('blocks replacement for a %s token balance including real zero', (provider) => {
    for (const balance of ['0 credits', '12000 credits']) {
      expectLegacyPresentation(remoteSlice({
        magpieQuota: {
          providers: [keyCard, { provider, plan: 'free', balance, windows: [] }],
          status: 'ok',
          updatedAt: 1
        }
      }))
    }
  })

  it('blocks replacement for free Codex raw quota omitted from the Magpie grid', () => {
    const result = expectLegacyPresentation(remoteSlice({
      magpieQuota: {
        providers: [keyCard, { provider: 'remote-magpie/codex', plan: 'free', windows: [{ name: '7 days', remaining: 0 }] }],
        status: 'ok',
        updatedAt: 1
      }
    }))
    expect(result.quotaGrid.cells).toEqual([])
  })

  it('keeps fallback available beside unsupported agent windows and unrelated provider balances', () => {
    const result = resolveCompanionWaterBallPresentation(remoteSlice({
      magpieQuota: {
        providers: [
          keyCard,
          { provider: 'remote-magpie/codex', plan: 'free', windows: [{ name: '30 days', remaining: 100 }] },
          { provider: 'cursor', windows: [{ name: 'Total', unlimited: true, remaining: 100 }] },
          { provider: 'remote-magpie/deepseek', balance: '12000 credits' }
        ],
        status: 'ok',
        updatedAt: 1
      }
    }), freeCodex)
    expect(result).toMatchObject({ percentOverride: 67.49, ringPercent: 67.49, remoteLimit: { remainingPercent: 67.49 } })
  })

  it.each(['Total', 'Free usage', 'Grok Bot'])('blocks the key on a hidden Cursor %s reading', (name) => {
    for (const remaining of [0, 100]) {
      const providers = [keyCard, { provider: 'cursor', windows: [{ name, remaining }] }]
      const result = expectLegacyPresentation(remoteSlice({ magpieQuota: { providers, status: 'ok', updatedAt: now } }))
      expect(result.quotaGrid.cells).toEqual([])
    }
  })

  it.each([
    { name: 'missing key card', providers: [] },
    { name: 'ambiguous key cards', providers: [keyCard, { ...keyCard, provider: 'another-gateway/~keys' }] },
    { name: 'non-plan card', providers: [{ ...keyCard, kind: 'balance' }] },
    { name: 'balance without a cap', providers: [{ ...keyCard, windows: [], balance: '12000 credits' }] },
    { name: 'amount without a cap', providers: [{ ...keyCard, windows: [{ name: 'Daily', amount: 10, unit: 'tokens' }] }] },
    { name: 'invalid explicit percentage', providers: [{ ...keyCard, windows: [{ name: 'Daily', remaining: Number.NaN, amount: 100, limit: 200, unit: 'tokens' }] }] },
    { name: 'unsupported unit', providers: [{ ...keyCard, windows: [{ name: 'Daily', remaining: 50, unit: 'credits' }] }] },
    { name: 'error without retained data', providers: [{ ...keyCard, error: 'temporarily unavailable' }] }
  ])('preserves legacy presentation with $name', ({ providers }) => {
    expectLegacyPresentation(remoteSlice({
      magpieQuota: { providers, status: 'ok', updatedAt: 1 }
    }))
  })

  it('preserves legacy presentation when the slice or Magpie snapshot is absent', () => {
    expectLegacyPresentation(null)
    expectLegacyPresentation(undefined)
    expectLegacyPresentation(remoteSlice({ magpieQuota: undefined }))
  })

  it('removes the fallback when a native zero reading recovers and restores it when native readings disappear', () => {
    const snapshot = remoteSlice()
    expect(resolveCompanionWaterBallPresentation(snapshot, freeCodex).percentOverride).toBe(67.49)
    expectLegacyPresentation(snapshot, { ...freeCodex, primary: codexReading('short', 0) })
    expectLegacyPresentation(snapshot, { ...freeCodex, secondary: codexReading('weekly', 0) })
    expect(resolveCompanionWaterBallPresentation(snapshot, { ...freeCodex, primary: null, secondary: null }))
      .toMatchObject({ percentOverride: 67.49, ringPercent: 67.49, liquidPercent: null, remoteLimit: { stale: false } })
  })

  it('removes the fallback when hidden agent zero data appears and restores it after that data disappears', () => {
    expect(resolveCompanionWaterBallPresentation(remoteSlice(), freeCodex).percentOverride).toBe(67.49)
    const blocked = expectLegacyPresentation(remoteSlice({
      magpieQuota: {
        providers: [keyCard, { provider: 'cursor', windows: [{ name: 'Other Models', remaining: 0 }] }],
        status: 'ok',
        updatedAt: 2
      }
    }))
    expect(blocked.quotaGrid.cells).toEqual([])
    expect(resolveCompanionWaterBallPresentation(remoteSlice(), freeCodex).remoteLimit?.remainingPercent).toBe(67.49)
  })

  it('clears stale fallback on a failed snapshot and uses only the recovered limit', () => {
    const stale = resolveCompanionWaterBallPresentation(remoteSlice({
      magpieQuota: { providers: [keyCard], status: 'stale', updatedAt: 1 }
    }), freeCodex)
    expect(stale.remoteLimit?.stale).toBe(true)
    expect(stale.ariaSuffix).toMatch(/过期/)
    expectLegacyPresentation(remoteSlice({
      magpieQuota: { providers: [keyCard], status: 'error', updatedAt: 1 }
    }))
    const recovered = resolveCompanionWaterBallPresentation(remoteSlice({
      magpieQuota: {
        providers: [{ ...keyCard, windows: [{ name: 'Recovered', remaining: 0, unit: 'USD' }] }],
        status: 'ok',
        updatedAt: 3
      }
    }), freeCodex)
    expect(recovered).toMatchObject({
      percentOverride: 0,
      ringPercent: 0,
      liquidPercent: null,
      remoteLimit: { name: 'Recovered', remainingPercent: 0, unit: 'USD', stale: false }
    })
    expect(recovered.ariaSuffix).not.toMatch(/过期|Daily tokens/)
  })

  it('drops the fallback after account changes and restores it only after free status is confirmed again', () => {
    const snapshot = remoteSlice()
    expect(resolveCompanionWaterBallPresentation(snapshot, freeCodex).percentOverride).toBe(67.49)
    expectLegacyPresentation(snapshot, { quota: { plan: 'plus', status: 'ok' } })
    expectLegacyPresentation(snapshot, { quota: { plan: 'free', status: 'loading' } })
    expectLegacyPresentation(snapshot, { quota: { plan: 'free', status: 'error' } })
    expect(resolveCompanionWaterBallPresentation(snapshot, freeCodex).percentOverride).toBe(67.49)
  })
})

describe('row markers', () => {
  it.each([
    ['Codex', { provider: 'codex' as const }, { provider: 'codex', label: 'CX', tooltip: '归属 Codex' }],
    ['Codex Host', { provider: 'codex' as const, codexhostHarnessId: 'grok' }, { provider: 'codex', label: 'XH', tooltip: '归属 Codex Host' }],
    ['Claude', { provider: 'claude' as const }, { provider: 'claude', label: 'CC', tooltip: '归属 Claude' }],
    ['Cursor', { provider: 'cursor' as const }, { provider: 'cursor', label: 'CS', tooltip: '归属 Cursor' }],
    ['legacy Codex', {}, { provider: 'codex', label: 'CX', tooltip: '归属 Codex' }]
  ])('always exposes one textual owner cue for %s cards', (_name, task, expected) => {
    expect(resolveCompanionRowMarker(task)).toEqual(expected)
  })

  it('returns null for a missing task', () => {
    expect(resolveCompanionRowMarker(null)).toBeNull()
  })

  it.each([
    ['Codex', { providers: ['codex' as const] }, { label: '归属 Codex', className: 'provider-codex', claudeOnly: false }],
    ['Claude', { providers: ['claude' as const] }, { label: '归属 Claude', className: 'provider-claude', claudeOnly: true }],
    ['shared', { providers: ['claude' as const, 'codex' as const] }, { label: '归属 Codex + Claude', className: 'provider-shared', claudeOnly: false }],
    ['Cursor', { providers: ['cursor' as const] }, { label: '归属 Cursor', className: 'provider-cursor', claudeOnly: false }],
    ['legacy empty', {}, { label: '归属 Codex', className: 'provider-codex', claudeOnly: false }]
  ])('resolves one reusable %s project marker', (_name, project, expected) => {
    expect(resolveCompanionProjectMarker(project)).toMatchObject(expected)
  })

  it('derives a legacy project provider from its tasks', () => {
    expect(resolveCompanionProjectMarker({ tasks: [{ provider: 'claude' }] }))
      .toMatchObject({ providers: ['claude'], label: '归属 Claude', claudeOnly: true })
  })

  it('omits default chats container names from the compact project slot', () => {
    expect(companionTaskMetaProjectName({ projectName: 'CodeNote', projectKind: 'project' })).toBe('CodeNote')
    expect(companionTaskMetaProjectName({ projectName: 'Claude Chats', projectKind: 'chats' })).toBe('')
    expect(companionTaskMetaProjectName({ projectName: 'Cursor Chats' })).toBe('')
    expect(companionTaskMetaProjectName({ projectName: 'Chats' })).toBe('')
    expect(companionTaskMetaProjectName({ projectName: 'Codex Chats' })).toBe('')
    expect(companionTaskMetaProjectName({ projectName: 'Cursor Agent', projectKind: 'project' })).toBe('')
    expect(companionTaskMetaProjectName({ projectName: '79413102b893919eccbe60ee4c8fbcca', projectKind: 'project' })).toBe('')
  })

  it('compresses subtask counts and keeps live/attention for the hover line', () => {
    expect(companionTaskTopologyCompact({ memberCount: 1 })).toBe('')
    expect(companionTaskTopologyCompact({ memberCount: 4 })).toBe('sub+3')
    expect(companionTaskTopologyDetail({ memberCount: 4, liveCount: 1, attentionCount: 0, errorCount: 0 }))
      .toBe('3 子任务 · 1 活动')
  })

  it('compresses elapsed time into RECENT / m / h / d buckets', () => {
    const now = 100 * 86_400_000
    expect(companionTaskElapsedCompact(now - 20_000, now)).toBe('RECENT')
    expect(companionTaskElapsedCompact(now - 35 * 60_000, now)).toBe('35m')
    expect(companionTaskElapsedCompact(now - 12 * 3_600_000, now)).toBe('12h')
    expect(companionTaskElapsedCompact(now - 150 * 60_000, now)).toBe('2.5h')
    expect(companionTaskElapsedCompact(now - 33 * 86_400_000, now)).toBe('33d')
    expect(companionTaskElapsedCompact(undefined, now)).toBe('时间缺失')
  })

  it('assembles the compact second line and a fuller hover detail', () => {
    const now = 100 * 86_400_000
    expect(buildCompanionTaskMetaLine({
      task: {
        provider: 'claude',
        projectName: 'CodeNote',
        projectKind: 'project',
        companionTopology: { memberCount: 4, liveCount: 1, attentionCount: 0, errorCount: 0 },
        lastQuestionAt: now - 150 * 60_000
      },
      statusLabel: '已完成',
      now,
      elapsedDetail: '2.5 小时前',
      timestampDetail: '2026/09/07 09:01:00'
    })).toEqual({
      membershipLabel: 'CC',
      membershipTooltip: '归属 Claude',
      rest: 'CodeNote sub+3 已完成 2.5h',
      detail: '归属 Claude · 项目 CodeNote · 3 子任务 · 1 活动 · 已完成 · 2.5 小时前 · 2026/09/07 09:01:00'
    })
    expect(buildCompanionTaskMetaLine({
      task: { provider: 'claude', projectName: 'Claude Chats', projectKind: 'chats', lastQuestionAt: now - 20_000 },
      statusLabel: '已完成',
      now
    }).rest).toBe('已完成 RECENT')
    expect(buildCompanionTaskMetaLine({
      task: {
        provider: 'codex',
        codexhostHarnessId: 'grok',
        projectName: 'CodeNote',
        projectKind: 'project',
        lastQuestionAt: now - 12 * 3_600_000
      },
      statusLabel: '进行中',
      now
    })).toMatchObject({
      membershipLabel: 'XH',
      membershipTooltip: '归属 Codex Host',
      rest: 'CodeNote 进行中 12h'
    })
  })

  it.each([
    ['not-running', 'Orca 未运行，启动后自动恢复同步'],
    ['starting', 'Orca 正在启动，等待任务列表'],
    ['schema-mismatch', 'Orca 返回的任务格式不兼容'],
    ['truncated', 'Orca 任务列表不完整'],
    ['timeout', '读取 Orca 任务超时']
  ])('distinguishes Orca health %s without reporting an empty inventory', (reason, expected) => {
    expect(orcaSourceStatusText({ enabled: true, available: false, sessionCount: 0, reason })).toBe(expected)
  })

  it('describes Cursor cold-inventory source status without quota language', () => {
    expect(cursorSourceStatusText({ enabled: false, available: true, sessionCount: 3 })).toBe('关闭时不读取任何 Cursor 数据')
    expect(cursorSourceStatusText({ enabled: true, available: false, sessionCount: 0 })).toBe('本机 Cursor 状态库不可读')
    expect(cursorSourceStatusText({ enabled: true, available: false, reason: 'not-installed', sessionCount: 0 })).toBe('本机未找到 Cursor 状态库')
    expect(cursorSourceStatusText({ enabled: true, available: false, reason: 'sqlite-unavailable', sessionCount: 0 })).toBe('当前 uTools 不能用内置 Node 读 Cursor 库')
    expect(cursorSourceStatusText({ enabled: true, available: true, sessionCount: 2 })).toBe('已接入 2 条本机 Agent')
    expect(cursorSourceStatusText({ enabled: true, available: true, sessionCount: 2, hooks: 'missing' })).toBe('已接入 2 条本机 Agent · 钩子未注册')
    expect(orcaSourceStatusText({ enabled: false, available: true, sessionCount: 3 })).toBe('关闭时不读取任何 Orca 数据')
    expect(orcaSourceStatusText({ enabled: true, available: false, reason: 'missing-cli', sessionCount: 0 })).toBe('未找到 Orca CLI')
    expect(orcaSourceStatusText({ enabled: true, available: false, reason: 'app-unavailable', sessionCount: 0 })).toBe('Orca 未运行或无法读取任务')
    expect(orcaSourceStatusText({ enabled: true, available: true, sessionCount: 2 })).toBe('已接入 2 条 Orca 任务')
  })
})

describe('claude quota section', () => {
  it('is absent entirely while the provider is disabled', () => {
    expect(buildClaudeQuotaSection(slice({ providers: { codex: true, claude: false, cursor: false } }))).toBeNull()
    expect(buildClaudeQuotaSection(null)).toBeNull()
  })

  it('lists both windows with their reset times', () => {
    const section = buildClaudeQuotaSection(slice())
    expect(section?.rows.map((row) => row.key)).toEqual(['claude-five_hour', 'claude-seven_day'])
    expect(section?.rows[0]).toMatchObject({ label: '5 小时限额', remainingPercent: 70 })
    expect(section?.emptyReason).toBe('')
  })

  it('lists a per-model weekly as its own row, in payload-independent order', () => {
    const section = buildClaudeQuotaSection(slice({
      claudeQuota: normalizeClaudeQuota({
        seven_day_fable: { used_percentage: 56 },
        five_hour: { used_percentage: 65 },
        seven_day: { used_percentage: 71 }
      }, { updatedAt: 1 })
    }))
    expect(section?.rows.map((row) => row.label)).toEqual(['5 小时限额', '周限额', '周限额 · Fable'])
    expect(section?.rows.map((row) => row.shortLabel)).toEqual(['5h', '周', '周·Fable'])
  })

  it('explains an unusable provider instead of showing empty rows', () => {
    const section = buildClaudeQuotaSection(slice({ claudeEnvironment: emptyClaudeEnvironment() }))
    expect(section?.rows).toEqual([])
    expect(section?.emptyReason).toBe('未检测到 Claude Code')
  })

  it('still presents App-authorized quota when Claude Code readiness is unavailable', () => {
    const input = slice({
      claudeEnvironment: emptyClaudeEnvironment(),
      claudeAppQuotaAccess: true,
      claudeQuota: normalizeClaudeQuota({ five_hour: { used_percentage: 30 }, seven_day: { used_percentage: 55 } }, { source: 'usage-api' })
    })
    expect(buildClaudeQuotaSection(input)?.rows).toHaveLength(2)
    expect(resolveCompanionWaterBallPresentation(input).percentOverride).toBe(45)
  })

  it('explains a connected provider that has no reading yet', () => {
    const section = buildClaudeQuotaSection(slice({ claudeQuota: emptyClaudeQuota() }))
    expect(section?.rows).toEqual([])
    expect(section?.emptyReason).toContain('尚未读到额度')
  })

  it('keeps cache rows and adds an access note while the App lane is blocked', () => {
    const blocked = buildClaudeQuotaSection(slice({
      claudeAppQuotaAccess: true,
      claudeQuotaAccess: { status: 'credential-unavailable', lastAttemptAt: 1, retryAt: 0 }
    }))
    expect(blocked?.rows).toHaveLength(2)
    expect(blocked?.emptyReason).toBe('')
    expect(blocked?.note).toBe('Claude App 额度凭据不可用，等待账号凭据更新')
    const strip = buildCompanionQuotaStrip([], slice({
      claudeAppQuotaAccess: true,
      claudeQuotaAccess: { status: 'rate-limited', lastAttemptAt: 1, retryAt: 0 }
    }))
    expect(strip.groups.find((group) => group.provider === 'claude')?.note).toContain('Retry-After')
    expect(strip.groups.find((group) => group.provider === 'codex')?.note).toBe('')
    // Healthy or unauthorized lanes carry no note beside their rows.
    expect(buildClaudeQuotaSection(slice({ claudeAppQuotaAccess: true, claudeQuotaAccess: { status: 'ok', lastAttemptAt: 1, retryAt: 0 } }))?.note).toBe('')
    expect(buildClaudeQuotaSection(slice({ claudeAppQuotaAccess: false, claudeQuotaAccess: { status: 'credential-unavailable', lastAttemptAt: 1, retryAt: 0 } }))?.note).toBe('')
  })

  it('states what a manual refresh did without leaking a reading', () => {
    expect(companionQuotaRefreshReceiptText(null)).toBe('')
    expect(companionQuotaRefreshReceiptText({
      at: 1,
      claude: { changed: true, usageApi: 'accepted', accessStatus: 'ok', blockedBy: '', retryInMs: 0, windowCount: 3, scopedCount: 1 },
      codex: { requested: true }
    })).toBe('已刷新：Claude 周额度已更新（含 1 个模型周窗口）；Codex 额度已重新请求')
    expect(companionQuotaRefreshReceiptText({
      at: 1,
      claude: { changed: false, usageApi: 'failed', accessStatus: 'credential-unavailable', blockedBy: 'backoff', retryInMs: 900_000, windowCount: 2, scopedCount: 0 }
    })).toBe('已刷新：Claude App 读取失败：Claude App 额度凭据不可用，等待账号凭据更新，15 分钟后可再试')
    expect(companionQuotaRefreshReceiptText({
      at: 1,
      claude: { changed: false, usageApi: 'skipped', accessStatus: 'rate-limited', blockedBy: 'retry-after', retryInMs: 30_000, windowCount: 2, scopedCount: 0 },
      codex: { requested: true }
    })).toBe('已刷新：Claude App 未读取（Retry-After 限制），30 秒后可再试；Codex 额度已重新请求')
    expect(companionQuotaRefreshReceiptText({ at: 1, claude: { changed: false, usageApi: 'disabled', accessStatus: 'idle', blockedBy: '', retryInMs: 0, windowCount: 2, scopedCount: 0 } }))
      .toBe('已刷新：Claude 只读了本地缓存（未授权读取 Claude App 额度）')
    expect(companionQuotaRefreshReceiptText({ at: 1, codex: { requested: true } })).toBe('已刷新：Codex 额度已重新请求')
  })

  it('distinguishes credential and Retry-After failures without exposing identities', () => {
    const credential = buildClaudeQuotaSection(slice({
      claudeAppQuotaAccess: true,
      claudeQuota: emptyClaudeQuota(),
      claudeQuotaAccess: { status: 'credential-unavailable', lastAttemptAt: 10, retryAt: 0 }
    }))
    expect(credential?.emptyReason).toBe('Claude App 额度凭据不可用，等待账号凭据更新')
    const rateLimited = buildClaudeQuotaSection(slice({
      claudeAppQuotaAccess: true,
      claudeQuota: emptyClaudeQuota(),
      claudeQuotaAccess: { status: 'rate-limited', lastAttemptAt: 10, retryAt: 20 }
    }))
    expect(rateLimited?.emptyReason).toContain('Retry-After')
  })
})

describe('single-row quota strip', () => {
  const CODEX_WINDOWS: CompanionCodexQuotaWindow[] = [
    { key: 'normal-short', label: '5 小时限额', family: 'normal', window: 'short', remainingPercent: 78, resetAt: 10 },
    { key: 'normal-weekly', label: '周限额', family: 'normal', window: 'weekly', remainingPercent: 23, resetAt: 20 },
    { key: 'codex_bengalfox-weekly', label: 'Spark 周额度', family: 'spark', window: 'weekly', remainingPercent: 52, resetAt: 30 }
  ]

  it('keeps codex-only output free of any provider caption', () => {
    const strip = buildCompanionQuotaStrip(CODEX_WINDOWS, slice({ providers: { codex: true, claude: false, cursor: false } }))
    expect(strip.multiProvider).toBe(false)
    expect(strip.groups).toHaveLength(1)
    expect(strip.groups[0].caption).toBe('')
    expect(strip.groups[0].chips.map((chip) => chip.shortLabel)).toEqual(['5h', '周', 'S周'])
    expect(strip.groups[0].chips.map((chip) => chip.spark)).toEqual([false, false, true])
  })

  it('omits the left Magpie weekly chip when the Codex reset line already carries that window', () => {
    const strip = buildCompanionQuotaStrip(
      [{ key: 'normal-weekly', label: '周限额', family: 'normal', window: 'weekly', remainingPercent: 0, resetAt: 20 }],
      slice({
        providers: { codex: true, claude: false, cursor: false },
        magpieQuota: {
          providers: [{ provider: 'codex', windows: [{ name: '7 days', remaining: 97, resetsAt: '2026-11-18T00:00:00Z' }] }],
          status: 'ok',
          updatedAt: 1
        }
      })
    )
    expect(strip.groups[0].chips.map((chip) => chip.shortLabel)).toEqual(['周'])
  })

  it('keeps Token in the grid without a duplicate chip or a borrowed weekly reset', () => {
    const snapshot = slice({
      providers: { codex: true, claude: false, cursor: false },
      magpieQuota: {
        providers: [{ provider: 'codex', balance: '12000 credits', windows: [{ name: '7 days', remaining: 0, resetsAt: '2026-11-18T00:00:00Z' }] }],
        status: 'ok',
        updatedAt: 1
      }
    })
    const strip = buildCompanionQuotaStrip([], snapshot)
    expect(strip.groups[0].chips).toEqual([])
    const { result, presentation } = resolveCompanionQuotaSurface(snapshot, { now: Date.parse('2026-11-10T00:00:00Z') })
    expect(presentation.quotaGrid.cells).toEqual([expect.objectContaining({ key: 'token', kind: 'token', text: '1.2W' })])
    expect(presentation).toMatchObject({ ringVisible: false, ringPercent: null })
    expect(result.resets).toEqual([])
  })

  it('joins both providers into one ordered strip once claude is enabled', () => {
    const strip = buildCompanionQuotaStrip(CODEX_WINDOWS, slice())
    expect(strip.multiProvider).toBe(true)
    expect(strip.groups.map((group) => group.provider)).toEqual(['codex', 'claude'])
    expect(strip.groups[0].caption).toBe('')
    expect(strip.groups[1].caption).toBe('Claude')
    expect(strip.groups[1].chips.map((chip) => chip.shortLabel)).toEqual(['5h', '周'])
    expect(strip.groups[1].chips.every((chip) => chip.spark === false)).toBe(true)
  })

  /**
   * User decision 2026-08-06: everything visible in the Claude app must be
   * visible here, so a third window becomes a third chip on the same single
   * row rather than being hidden behind the expanded card.
   */
  it('emits one chip per declared window, per-model weekly included', () => {
    const strip = buildCompanionQuotaStrip(CODEX_WINDOWS, slice({
      claudeQuota: normalizeClaudeQuota({
        five_hour: { used_percentage: 65 },
        seven_day: { used_percentage: 71 },
        seven_day_fable: { used_percentage: 56 }
      }, { updatedAt: 1 })
    }))
    expect(strip.groups[1].chips.map((chip) => chip.shortLabel)).toEqual(['5h', '周', '周·Fable'])
    expect(strip.groups[1].chips.map((chip) => chip.remainingPercent)).toEqual([35, 29, 44])
    // Still one Codex group untouched beside it — the row stays one row.
    expect(strip.groups[0].chips.map((chip) => chip.shortLabel)).toEqual(['5h', '周', 'S周'])
  })

  it('drops the codex group entirely when only claude is enabled', () => {
    const strip = buildCompanionQuotaStrip([], slice({ providers: { codex: false, claude: true, cursor: false } }))
    expect(strip.groups.map((group) => group.provider)).toEqual(['claude'])
    expect(strip.multiProvider).toBe(false)
    expect(strip.groups[0].caption).toBe('')
  })

  it('carries a per-group reason instead of an empty row', () => {
    const codexOnly = buildCompanionQuotaStrip([], slice({ providers: { codex: true, claude: false, cursor: false } }))
    expect(codexOnly.groups[0].emptyReason).toBe('服务端未返回额度窗口')
    expect(buildCompanionQuotaStrip([], slice({ providers: { codex: true, claude: false, cursor: false } }), '连接异常').groups[0].emptyReason)
      .toBe('连接异常')

    const unusableClaude = buildCompanionQuotaStrip(CODEX_WINDOWS, slice({ claudeEnvironment: emptyClaudeEnvironment() }))
    expect(unusableClaude.groups[1].chips).toEqual([])
    expect(unusableClaude.groups[1].emptyReason).toBe('未检测到 Claude Code')
  })

  it('names the platform in help only once the row actually mixes providers', () => {
    const chip = buildCompanionQuotaStrip(CODEX_WINDOWS, slice()).groups[1].chips[0]
    expect(companionQuotaChipHint(chip, '3 小时后重置', true)).toBe('Claude · 5 小时限额 · 3 小时后重置')
    expect(companionQuotaChipHint(chip, '3 小时后重置', false)).toBe('5 小时限额 · 3 小时后重置')
    expect(companionQuotaChipHint(chip, '', false)).toBe('5 小时限额')
    expect(companionQuotaChipAriaLabel(chip, '3 小时后重置', true)).toBe('Claude 5 小时限额，剩余 70%，3 小时后重置')
    expect(companionQuotaChipAriaLabel(chip, '', false)).toBe('5 小时限额，剩余 70%')
  })
})

describe('setup hints', () => {
  it('names the first blocking condition and never a path', () => {
    expect(claudeSetupHint(emptyClaudeEnvironment())).toBe('未检测到 Claude Code')
    expect(claudeSetupHint({ ...emptyClaudeEnvironment(), installed: true })).toBe('Claude Code 尚未登录')
    expect(claudeSetupHint({ ...emptyClaudeEnvironment(), installed: true, authenticated: true })).toBe('Claude Code 数据目录不可读')
    expect(claudeSetupHint({ ...READY_ENVIRONMENT, hooks: 'missing' })).toContain('尚未注册事件钩子')
    expect(claudeSetupHint({ ...READY_ENVIRONMENT, hooks: 'outdated' })).toBe('钩子配置已过期，请重新注册')
    expect(claudeSetupHint(READY_ENVIRONMENT)).toBe('')
    expect(claudeSetupHint(null)).toBe('Claude 状态未知')
  })

  it('ranks a missing executable last and says the readings still work', () => {
    // Losing only the jump-back path must not be reported as "Claude Code not
    // detected" while cards and quota are rendering correctly.
    const hint = claudeSetupHint({ ...READY_ENVIRONMENT, installed: false })
    expect(hint).toContain('未找到 claude 可执行文件')
    expect(hint).toContain('状态与额度正常')
    expect(hint).not.toContain('未检测到 Claude Code')
  })

  it('never leaks a filesystem path', () => {
    for (const environment of [
      emptyClaudeEnvironment(),
      { ...READY_ENVIRONMENT, hooks: 'missing' as const },
      { ...READY_ENVIRONMENT, hooks: 'outdated' as const },
      { ...READY_ENVIRONMENT, installed: false }
    ]) {
      expect(claudeSetupHint(environment)).not.toContain('/')
    }
  })
})

describe('reset detail text', () => {
  // GMT+8 wall-time fixtures (user decision 2026-08-06): the display timezone
  // is fixed, so the instants are built via Date.UTC minus the +8 offset and
  // the assertions hold on a runner in any TZ.
  const gmt8 = (month: number, day: number, hour: number, minute: number) =>
    Date.UTC(2026, month - 1, day, hour - 8, minute)
  const base = gmt8(8, 6, 10, 0) // 周四 10:00 GMT+8

  it('is empty without a usable reset timestamp', () => {
    expect(companionResetDetailText(null, base)).toBe('')
    expect(companionResetDetailText(0, base)).toBe('')
    expect(companionResetDetailText(undefined, base)).toBe('')
  })

  it('gives the absolute GMT+8 clock plus a relative distance for the same day', () => {
    expect(companionResetDetailText(gmt8(8, 6, 13, 30), base)).toBe('今天 13:30 重置（约 3 小时后）')
  })

  it('uses minutes below one hour', () => {
    expect(companionResetDetailText(gmt8(8, 6, 10, 25), base)).toBe('今天 10:25 重置（25 分钟后）')
  })

  it('says 明天 across one GMT+8 midnight even within 24 hours', () => {
    expect(companionResetDetailText(gmt8(8, 7, 8, 0), base)).toBe('明天 08:00 重置（约 22 小时后）')
  })

  it('names the weekday for the weekly window', () => {
    expect(companionResetDetailText(gmt8(8, 10, 3, 0), base)).toBe('周一 03:00 重置（3 天后）')
  })

  it('falls back to a calendar date beyond one week', () => {
    expect(companionResetDetailText(gmt8(8, 20, 3, 0), base)).toBe('8月20日 03:00 重置（13 天后）')
  })

  it('reports an already-rolled-over window instead of a past clock time', () => {
    // The ordinary case once Claude Code has not run for a while: the reading
    // is old enough that its reset moment has passed. Stating "今天 09:00 重置
    // （0 分钟后）" would be wrong twice over.
    expect(companionResetDetailText(gmt8(8, 6, 9, 0), base)).toBe('额度窗口已重置 · 等待新读数')
    expect(companionResetDetailText(base, base)).toBe('额度窗口已重置 · 等待新读数')
  })

  it('renders GMT+8 independent of the runner timezone', () => {
    // 2026-08-06 16:00:00Z is 2026-08-07 00:00 GMT+8: the clock must read
    // 00:00 and the day boundary must be GMT+8's, not the runner's.
    const at = Date.UTC(2026, 7, 6, 16, 0)
    expect(companionResetDetailText(at, base)).toBe('明天 00:00 重置（约 14 小时后）')
  })
})

describe('quota freshness text', () => {
  const now = new Date(2026, 7, 6, 10, 0).getTime()

  it('is empty without a snapshot or a fresh unread state', () => {
    expect(companionQuotaFreshnessText(null, now)).toBe('')
    expect(companionQuotaFreshnessText({ status: 'idle', updatedAt: 0 }, now)).toBe('')
  })

  it('reports the reading age', () => {
    expect(companionQuotaFreshnessText({ status: 'ok', updatedAt: now - 12 * 60_000 }, now)).toBe('读数更新于 12 分钟前')
    expect(companionQuotaFreshnessText({ status: 'ok', updatedAt: now - 20_000 }, now)).toBe('读数刚刚更新')
    expect(companionQuotaFreshnessText({ status: 'ok', updatedAt: now - 3 * 3_600_000 }, now)).toBe('读数更新于 3 小时前')
  })

  it('says a stale reading may be outdated, as the non-color cue for dimming', () => {
    expect(companionQuotaFreshnessText({ status: 'stale', updatedAt: now - 60 * 60_000 }, now))
      .toBe('读数更新于 1 小时前，可能已过期')
    expect(companionQuotaFreshnessText({ status: 'stale', updatedAt: 0 }, now)).toBe('读数可能已过期')
    expect(companionQuotaFreshnessText({ freshness: 'unknown', updatedAt: now - 60_000 }, now))
      .toBe('读数更新于 1 分钟前，可能已过期')
  })

  it('uses per-window freshness when it is available', () => {
    expect(companionQuotaFreshnessText({ freshness: 'fresh', status: 'stale', updatedAt: now - 60_000 }, now))
      .toBe('读数更新于 1 分钟前')
  })
})

describe('quota chip staleness projection', () => {
  const CODEX_WINDOWS: CompanionCodexQuotaWindow[] = [
    { key: 'normal-short', label: '5 小时限额', family: 'normal', window: 'short', remainingPercent: 78, resetAt: 10 }
  ]

  it('marks each Claude chip from its own freshness instead of the total snapshot', () => {
    const staleSlice = slice()
    staleSlice.claudeQuota = {
      ...staleSlice.claudeQuota,
      status: 'stale',
      windows: staleSlice.claudeQuota.windows.map((window, index) => ({
        ...window,
        freshness: index === 0 ? 'stale' : 'fresh'
      }))
    }
    const strip = buildCompanionQuotaStrip(CODEX_WINDOWS, staleSlice)
    expect(strip.groups[0].chips[0].stale).toBeUndefined()
    expect(strip.groups[1].chips.map((chip) => chip.stale)).toEqual([true, false])
  })

  it('leaves the codex chip shape untouched with fresh Claude windows', () => {
    const freshSlice = slice()
    freshSlice.claudeQuota = {
      ...freshSlice.claudeQuota,
      status: 'stale',
      windows: freshSlice.claudeQuota.windows.map((window) => ({ ...window, freshness: 'fresh' }))
    }
    const strip = buildCompanionQuotaStrip(CODEX_WINDOWS, freshSlice)
    expect('stale' in strip.groups[0].chips[0]).toBe(false)
    expect(strip.groups[1].chips.every((chip) => chip.stale === false)).toBe(true)
  })

  it('keeps the three-argument hint and aria output byte-identical', () => {
    const chip = buildCompanionQuotaStrip(CODEX_WINDOWS, slice()).groups[1].chips[0]
    expect(companionQuotaChipHint(chip, '3 小时后重置', true)).toBe('Claude · 5 小时限额 · 3 小时后重置')
    expect(companionQuotaChipAriaLabel(chip, '', false)).toBe('5 小时限额，剩余 70%')
  })

  it('appends freshness after the reset text in hint and aria', () => {
    const chip = buildCompanionQuotaStrip(CODEX_WINDOWS, slice()).groups[1].chips[0]
    expect(companionQuotaChipHint(chip, '今天 13:30 重置（约 3 小时后）', true, '读数更新于 12 分钟前'))
      .toBe('Claude · 5 小时限额 · 今天 13:30 重置（约 3 小时后） · 读数更新于 12 分钟前')
    expect(companionQuotaChipAriaLabel(chip, '今天 13:30 重置（约 3 小时后）', false, '读数更新于 12 分钟前'))
      .toBe('5 小时限额，剩余 70%，今天 13:30 重置（约 3 小时后），读数更新于 12 分钟前')
    expect(companionQuotaChipHint(chip, '', false, '读数可能已过期')).toBe('5 小时限额 · 读数可能已过期')
  })
})

describe('realtime gap note', () => {
  it('is empty whenever claude is disabled, so the codex-only status line never changes', () => {
    expect(claudeRealtimeGapNote(null)).toBe('')
    expect(claudeRealtimeGapNote(slice({ providers: { codex: true, claude: false, cursor: false } }))).toBe('')
  })

  it('stays silent for the fully-registered lane and the fully-unusable lane', () => {
    expect(claudeRealtimeGapNote(slice())).toBe('')
    // The unusable lane belongs to claudeSetupHint, not the status line.
    expect(claudeRealtimeGapNote(slice({ claudeEnvironment: emptyClaudeEnvironment() }))).toBe('')
  })

  it('names outdated hooks first, then missing hooks, then the status line', () => {
    expect(claudeRealtimeGapNote(slice({ claudeEnvironment: { ...READY_ENVIRONMENT, hooks: 'outdated' } })))
      .toBe('Claude 钩子已过期，重新注册后恢复实时状态')
    expect(claudeRealtimeGapNote(slice({ claudeEnvironment: { ...READY_ENVIRONMENT, hooks: 'missing' } })))
      .toBe('Claude 钩子未注册，任务状态非实时')
    expect(claudeRealtimeGapNote(slice({ claudeEnvironment: { ...READY_ENVIRONMENT, statusline: 'missing' } })))
      .toBe('Claude 状态栏未注册，额度不会自动更新')
  })

  it('never leaks a filesystem path', () => {
    for (const environment of [
      { ...READY_ENVIRONMENT, hooks: 'outdated' as const },
      { ...READY_ENVIRONMENT, hooks: 'missing' as const },
      { ...READY_ENVIRONMENT, statusline: 'missing' as const }
    ]) {
      expect(claudeRealtimeGapNote(slice({ claudeEnvironment: environment }))).not.toContain('/')
    }
  })
})

describe('claude source status line', () => {
  it('says nothing is read while the provider is off, Code sessions included', () => {
    expect(claudeSourceStatusText({ enabled: false, environment: READY_ENVIRONMENT, codeSessionCount: 4 }))
      .toBe('关闭时不读取任何 Claude 数据')
  })

  it('appends the App Code fact to the connected state instead of adding a control', () => {
    expect(claudeSourceStatusText({ enabled: true, environment: READY_ENVIRONMENT, codeSessionCount: 3 }))
      .toBe('已连接 Claude Code 2.1.220 · App Code 3 个会话')
    expect(claudeSourceStatusText({ enabled: true, environment: READY_ENVIRONMENT, codeSessionCount: 0 }))
      .toBe('已连接 Claude Code 2.1.220')
  })

  /**
   * No CLI plus live App Code sessions is a real state, so the two facts are
   * joined rather than ranked.
   */
  it('keeps a cli hint and a desktop count together', () => {
    expect(claudeSourceStatusText({ enabled: true, environment: emptyClaudeEnvironment(), codeSessionCount: 2 }))
      .toBe('未检测到 Claude Code · App Code 2 个会话')
  })

  it('tolerates a missing environment and a nonsense count', () => {
    expect(claudeSourceStatusText({ enabled: true, environment: null, codeSessionCount: Number.NaN }))
      .toBe('Claude 状态未知')
    expect(claudeSourceStatusText({ enabled: true, environment: READY_ENVIRONMENT, codeSessionCount: -3 }))
      .toBe('已连接 Claude Code 2.1.220')
  })
})

describe('claude registration rows', () => {
  const now = Date.UTC(2026, 7, 6, 2, 0)
  const rows = (environment: Parameters<typeof claudeRegistrationRows>[0], at = now) =>
    Object.fromEntries(claudeRegistrationRows(environment, at).map((row) => [row.id, row]))

  it('keeps the same row set whatever the state, so a healthy panel is still checkable', () => {
    const healthy = claudeRegistrationRows(READY_ENVIRONMENT, now).map((row) => row.id)
    const empty = claudeRegistrationRows(emptyClaudeEnvironment(), now).map((row) => row.id)
    const missing = claudeRegistrationRows(null, now).map((row) => row.id)
    expect(healthy).toEqual(['hooks', 'statusline', 'auth', 'cli', 'home', 'checked'])
    expect(empty).toEqual(healthy)
    expect(missing).toEqual(healthy)
  })

  it('reads every registered part as ready', () => {
    const row = rows({ ...READY_ENVIRONMENT, checkedAt: now - 30_000 })
    expect(row.hooks.value).toBe('已注册')
    expect(row.hooks.tone).toBe('ready')
    expect(row.statusline.value).toBe('已注册')
    expect(row.auth.value).toBe('已登录')
    expect(row.cli.value).toBe('已找到 2.1.220')
    expect(row.home.value).toBe('可读')
    expect(row.checked.value).toBe('刚刚')
  })

  it('separates outdated hooks from unregistered ones, both as warnings', () => {
    expect(rows({ ...READY_ENVIRONMENT, hooks: 'outdated' }).hooks).toMatchObject({ value: '已过期', tone: 'warning' })
    expect(rows({ ...READY_ENVIRONMENT, hooks: 'missing' }).hooks).toMatchObject({ value: '未注册', tone: 'warning' })
    // Distinct remediation copy: an outdated hook needs re-registration, a
    // missing one explains what is lost.
    expect(rows({ ...READY_ENVIRONMENT, hooks: 'outdated' }).hooks.detail)
      .not.toBe(rows({ ...READY_ENVIRONMENT, hooks: 'missing' }).hooks.detail)
  })

  it('leaves an unknown probe muted rather than alarming', () => {
    const row = rows(emptyClaudeEnvironment())
    expect(row.hooks).toMatchObject({ value: '未知', tone: 'muted' })
    expect(row.statusline).toMatchObject({ value: '未知', tone: 'muted' })
  })

  /** The binary only serves the jump action; a healthy panel must not go warning over it. */
  it('keeps a missing cli muted while the blocking parts stay warnings', () => {
    const row = rows({ ...READY_ENVIRONMENT, installed: false, cliVersion: '' })
    expect(row.cli).toMatchObject({ value: '未找到', tone: 'muted' })
    expect(row.hooks.tone).toBe('ready')
    expect(rows({ ...READY_ENVIRONMENT, authenticated: false }).auth.tone).toBe('warning')
    expect(rows({ ...READY_ENVIRONMENT, homeReady: false }).home.tone).toBe('warning')
  })

  it('reports the check age in the same vocabulary as the quota reading', () => {
    expect(rows({ ...READY_ENVIRONMENT, checkedAt: 0 }).checked.value).toBe('尚未检查')
    expect(rows({ ...READY_ENVIRONMENT, checkedAt: now - 12 * 60_000 }).checked.value).toBe('12 分钟前')
    expect(rows({ ...READY_ENVIRONMENT, checkedAt: now - 3 * 3_600_000 }).checked.value).toBe('3 小时前')
    expect(rows({ ...READY_ENVIRONMENT, checkedAt: now - 2 * 86_400_000 }).checked.value).toBe('2 天前')
  })

  it('never leaks a filesystem path, matching the setup hint boundary', () => {
    const serialized = JSON.stringify([
      claudeRegistrationRows(READY_ENVIRONMENT, now),
      claudeRegistrationRows(emptyClaudeEnvironment(), now),
      claudeRegistrationRows({ ...READY_ENVIRONMENT, hooks: 'outdated', statusline: 'missing' }, now)
    ])
    expect(serialized).not.toMatch(/[/\\]/)
    expect(serialized).not.toContain('~')
  })
})

describe('companion search chrome', () => {
  it('keeps the compact placeholder and inventory count separate from alerts', () => {
    expect(companionSearchPlaceholder(false)).toBe(COMPANION_SEARCH_PLACEHOLDER)
    expect(companionSearchPlaceholder(true)).toBe('筛选任务，c-1…0 直接打开')
    expect(companionSearchMetaText({ hasInventory: true, timeWindowDays: 30, count: 42 })).toBe('最近 30 天的 42 条')
    expect(companionSearchMetaText({ hasInventory: false, count: 42 })).toBe('')
    expect(companionSearchAlertText({ conversationStatus: 'stale' })).toBe(COMPANION_SEARCH_STALE_ALERT)
    expect(companionSearchAlertText({ conversationStatus: 'ok', claudeGapNote: 'Claude 钩子未注册，任务状态非实时' }))
      .toBe('Claude 钩子未注册，任务状态非实时')
    expect(companionSearchAlertText({ conversationStatus: 'ok' })).toBe('')
  })

  it('formats the current tab range and count without borrowing inventory totals', () => {
    expect(companionSearchMetaText({ hasInventory: true, tab: 'dynamic', dynamicTaskWindowHours: 72, timeWindowDays: 30, count: 17 })).toBe('近期 3 天 · 17 条')
    expect(companionSearchMetaText({ hasInventory: true, tab: 'dynamic', dynamicTaskWindowHours: 25, count: 2, filtered: true })).toBe('近期 25 小时 · 匹配 2 条')
    expect(companionSearchMetaText({ hasInventory: true, tab: 'completed', timeWindowDays: 30, count: 68 })).toBe('已完成 · 68 条')
    expect(companionSearchMetaText({ hasInventory: true, tab: 'hidden', count: 0 })).toBe('已隐藏 · 0 条')
    expect(companionSearchMetaText({ hasInventory: true, tab: 'projects', count: 65 })).toBe('项目 · 65 个')
  })

  it('hides the left hint only when it would overlap the right-aligned count', () => {
    expect(companionSearchHintOverlaps(180, 72, 96)).toBe(false)
    expect(companionSearchHintOverlaps(160, 72, 96)).toBe(true)
    expect(companionSearchHintOverlaps(0, 72, 96)).toBe(false)
    expect(companionSearchIconHint(COMPANION_SEARCH_STALE_ALERT, false, COMPANION_SEARCH_PLACEHOLDER))
      .toBe(COMPANION_SEARCH_STALE_ALERT)
    expect(companionSearchIconHint('', true, COMPANION_SEARCH_PLACEHOLDER)).toBe(COMPANION_SEARCH_PLACEHOLDER)
    expect(companionSearchIconHint(COMPANION_SEARCH_STALE_ALERT, true, COMPANION_SEARCH_PLACEHOLDER))
      .toBe(`${COMPANION_SEARCH_STALE_ALERT} · ${COMPANION_SEARCH_PLACEHOLDER}`)
  })
})

describe('float action hint placement', () => {
  const card = { cardLeft: 0, cardTop: 0, cardWidth: 320, cardHeight: 400 }

  it('prefers the top side when the card has room above the anchor', () => {
    const placed = placeFloatActionHint({
      ...card,
      anchorLeft: 100,
      anchorTop: 80,
      anchorWidth: 24,
      anchorHeight: 24,
      hintWidth: 120,
      hintHeight: 28
    })
    expect(placed.placement).toBe('top')
    expect(placed.left).toBe(52)
    expect(placed.top).toBe(45)
    expect(placed.arrowLeft).toBe(60)
    expect(placed.maxWidth).toBe(304)
  })

  it('flips below when the top of the card is too tight', () => {
    const placed = placeFloatActionHint({
      ...card,
      anchorLeft: 100,
      anchorTop: 20,
      anchorWidth: 24,
      anchorHeight: 24,
      hintWidth: 120,
      hintHeight: 28
    })
    expect(placed.placement).toBe('bottom')
    expect(placed.top).toBe(51)
  })

  it('clamps to the card and keeps the arrow on the anchor', () => {
    const placed = placeFloatActionHint({
      ...card,
      anchorLeft: 8,
      anchorTop: 80,
      anchorWidth: 24,
      anchorHeight: 24,
      hintWidth: 160,
      hintHeight: 28
    })
    expect(placed.left).toBe(8)
    expect(placed.arrowLeft).toBeGreaterThanOrEqual(10)
    expect(placed.left + placed.arrowLeft).toBeCloseTo(20, 5)
    expect(placed.left + 160).toBeLessThanOrEqual(320)
  })

  it('falls back without a measured card box', () => {
    const placed = placeFloatActionHint({
      cardLeft: 0,
      cardTop: 0,
      cardWidth: 0,
      cardHeight: 0,
      anchorLeft: 100,
      anchorTop: 60,
      anchorWidth: 24,
      anchorHeight: 24,
      hintWidth: 120,
      hintHeight: 28
    })
    expect(placed.placement).toBe('top')
    expect(placed.left).toBe(52)
    expect(placed.maxWidth).toBe(240)
  })
})

describe('compact ordinary Codex weeks and Magpie account ownership', () => {
  const now = Date.parse('2026-11-10T00:00:00Z')
  const hour = 3_600_000
  const aa = { emailDigest: 'a'.repeat(64), label: 'aa', workspaceName: 'lab' }
  const bb = { emailDigest: 'b'.repeat(64), label: 'bb', workspaceName: 'lab' }
  const plan = { status: 'ok' as const, plan: 'plus' }
  const week = (remainingPercent: number, resetAt: number | null = now + 2 * hour) => ({
    ...codexReading('weekly', remainingPercent), bucket: { remainingPercent, resetAt, windowMinutes: 10080 }
  })
  const short = { ...codexReading('short', 60), bucket: { remainingPercent: 60, resetAt: now + hour / 2, windowMinutes: 300 } }
  const compact = { quota: plan, quotaAccount: aa, secondary: week(40), now }
  const remote: MagpieQuotaProvider = {
    provider: 'remote-magpie/codex', balance: '12000',
    windows: [{ name: '7 days', remaining: 80, resetsAt: '2026-11-10T01:00:00Z' }]
  }
  function snapshot(...rows: [MagpieQuotaProvider, typeof aa | null][]) {
    return slice({
      providers: { codex: true, claude: false, cursor: false },
      magpieQuota: {
        providers: rows.map(([provider]) => provider), identities: rows.map(([, identity]) => identity),
        status: 'ok', updatedAt: now
      }
    })
  }

  it('excludes the current week and balance in both sources and keeps only the other account in the centre', () => {
    const data = snapshot(
      [{ ...remote, provider: 'codex', windows: [{ name: '7 days', remaining: 90 }] }, aa],
      [remote, aa],
      [{ provider: 'remote-magpie/codex', windows: [{ name: '7 days', remaining: 20, resetsAt: '2026-11-10T05:00:00Z' }] }, bb]
    )
    const { result, presentation } = resolveCompanionQuotaSurface(data, compact)
    expect(result.selection.codex).toMatchObject({
      source: 'remote', percent: 20, accountCount: 1, candidateCount: 1, partial: false, resetAt: now + 5 * hour
    })
    expect(result.windows.filter((row) => row.excluded).map((row) => [row.source, row.window, row.emailDigest])).toEqual([
      ['local', 'weekly', aa.emailDigest], ['local', 'balance', aa.emailDigest],
      ['remote', 'weekly', aa.emailDigest], ['remote', 'balance', aa.emailDigest]
    ])
    expect(result.nativeQuota).toBeNull()
    expect(result.resets).toMatchObject([{
      category: 'codex', summary: '2H', detailText: 'aa-1110-1000-2H\nbb-1110-1300-5H', partial: false, stale: false
    }])
    expect(presentation).toMatchObject({ ringSource: 'codex', ringPercent: 40, quotaGrid: { cells: [{ kind: 'percent', percent: 20 }] } })
    expect(resolveCompanionWaterBallPresentation(data, compact)).toEqual(presentation)
  })

  it('does not show the current balance or a partial placeholder when Magpie lacks a week', () => {
    const { result, presentation } = resolveCompanionQuotaSurface(snapshot([{ ...remote, windows: [] }, aa]), compact)
    expect(result.selection.codex).toBeNull()
    expect(presentation.quotaGrid.cells).toEqual([])
    expect(result.resets).toMatchObject([{ detailText: 'aa-1110-1000-2H', partial: false }])
  })

  it('retains the other balance without adding a reset or counting a missing week for the excluded account', () => {
    const data = snapshot([{ ...remote, windows: [] }, aa], [{ ...remote, balance: '450', windows: [{ name: '7 days', remaining: 0 }] }, bb])
    const { result } = resolveCompanionQuotaSurface(data, compact)
    expect(result.selection.codex).toMatchObject({ kind: 'token', valueText: '450', candidateCount: 1, resetAt: null, partial: false })
    expect(result.resets).toMatchObject([{ detailText: 'aa-1110-1000-2H', partial: false }])
  })

  it('does not refill a fresh native zero with a positive week from the same account', () => {
    const { result } = resolveCompanionQuotaSurface(snapshot([remote, aa]), { ...compact, secondary: week(0) })
    expect(result.ring).toMatchObject({ owner: 'codex', visible: true, percent: 0, resetAt: now + 2 * hour })
    expect(result.selection.codex).toBeNull()
    expect(result.resets).toMatchObject([{ summary: '2H', detailText: 'aa-1110-1000-2H' }])
  })

  it('replaces an expired compact week and its reset together even for a fresh zero with a balance', () => {
    const fresh = { ...remote, windows: [{ name: '7 days', remaining: 0, resetsAt: '2026-11-10T03:00:00Z' }] }
    const { result } = resolveCompanionQuotaSurface(snapshot([fresh, aa]), { ...compact, secondary: week(40, now) })
    expect(result.currentWeekly).toEqual({ percent: 0, stale: false, resetAt: now + 3 * hour })
    expect(result.ring).toMatchObject({ owner: 'codex', visible: true, percent: 0, stale: false, resetAt: now + 3 * hour })
    expect(result.selection.codex).toBeNull()
    expect(result.resets).toMatchObject([{ summary: '3H', detailText: 'aa-1110-1100-3H', stale: false }])
  })

  it.each([
    [now + 2 * hour, '2H', 'aa-1110-1000-2H', false],
    [now, '待刷新', 'aa-1110-0800-待刷新', true],
    [null, '—', 'aa-—-—', false]
  ] as const)('keeps the native reset hint without Magpie at %s', (resetAt, summary, detailText, stale) => {
    const { result } = resolveCompanionQuotaSurface(snapshot(), { ...compact, secondary: null, primary: week(40, resetAt) })
    expect(result.currentWeekly).toEqual({ percent: 40, resetAt, stale })
    expect(result.resets).toMatchObject([{ category: 'codex', summary, detailText, stale }])
  })

  it('shows the nearest ordinary reset once while keeping the weekly ring deadline', () => {
    const { result } = resolveCompanionQuotaSurface(snapshot([remote, aa]), { ...compact, primary: short })
    expect(result.ring.resetAt).toBe(now + 2 * hour)
    expect(result.resets).toMatchObject([{ summary: '30M', detailText: 'aa-1110-0830-30M' }])
  })

  it('respects a full V1 empty week and a V2 ordinary zero over conflicting compact data', () => {
    const data = snapshot([remote, aa])
    const empty = { ...plan, version: 1 as const, updatedAt: now, weekly: null, short: null }
    const v1 = resolveCompanionQuotaSurface(data, { ...compact, quota: empty }).result
    expect(v1.nativeQuota).toBe(empty)
    expect(v1.currentWeekly).toBeNull()
    expect(v1.ring).toMatchObject({ owner: 'magpie', percent: 80 })
    expect(v1.resets).toMatchObject([{ detailText: 'aa-1110-0900-1H' }])
    const normal = { limitId: 'codex', limitName: 'Codex', family: 'normal' as const, weekly: week(0, now + 4 * hour).bucket, short: null }
    const full = { ...empty, version: 2 as const, weekly: normal.weekly, normal, spark: [] }
    const v2 = resolveCompanionQuotaSurface(data, { ...compact, quota: full }).result
    expect(v2.nativeQuota).toBe(full)
    expect(v2.ring).toMatchObject({ owner: 'codex', percent: 0, visible: true })
    expect(v2.selection.codex).toBeNull()
    expect(v2.resets).toMatchObject([{ detailText: 'aa-1110-1200-4H' }])
  })

  it('does not infer identity from a missing digest, another workspace or ambiguous candidates', () => {
    const conflict = { ...aa, workspaceName: 'other' }
    for (const data of [snapshot([remote, null]), snapshot([remote, conflict]), snapshot([remote, aa], [remote, conflict])]) {
      const { result } = resolveCompanionQuotaSurface(data, { ...compact, secondary: week(40, now) })
      expect(result.currentWeekly).toEqual({ percent: 40, resetAt: now, stale: true })
      expect(result.selection.codex).toMatchObject({ source: 'remote', percent: 80 })
      expect(result.windows.filter((row) => row.excluded)).toEqual([])
    }
  })

  it('never uses a short window, Spark or a nonfinite compact week to exclude the account', () => {
    const spark: CodexQuotaReading = { ...week(70), family: 'spark', label: 'Spark Weekly', longLabel: 'Spark 周额度' }
    for (const secondary of [codexReading('short', 50), spark, week(NaN)]) {
      const { result } = resolveCompanionQuotaSurface(snapshot([remote, aa]), { ...compact, secondary })
      expect(result.currentWeekly).toBeNull()
      expect(result.selection.codex).toMatchObject({ kind: 'percent', percent: 80, accountCount: 1 })
      expect(result.ring).toMatchObject({ owner: 'magpie', percent: 80 })
    }
  })

  it.each(['compact', 'full'])('keeps one nearest reset for a %s short window and a confirmed Magpie week', (shape) => {
    const full = { ...plan, version: 1 as const, short: short.bucket, weekly: null, updatedAt: now }
    const quota = shape === 'compact' ? plan : full
    const input = { quota, primary: short, now, quotaAccount: aa }
    const same = resolveCompanionQuotaSurface(snapshot([remote, aa]), input).result
    expect(same.ring).toMatchObject({ owner: 'magpie', percent: 80, resetAt: now + hour })
    expect(same.resets[0].detailText).toBe('aa-1110-0830-30M')
    expect(same.resets).toMatchObject([{ summary: '30M', details: [{ windowLabel: '短' }] }])
    const later = { ...short, bucket: { ...short.bucket, resetAt: now + 4 * hour } }
    const laterQuota = shape === 'compact' ? plan : { ...full, short: later.bucket }
    const earlierWeek = resolveCompanionQuotaSurface(snapshot([remote, { ...aa, workspaceName: '' }]), {
      ...input, primary: later, quota: laterQuota
    }).result
    expect(earlierWeek.resets).toMatchObject([{
      summary: '1H', detailText: 'aa-1110-0900-1H', details: [{ windowLabel: '周' }]
    }])
    const other = resolveCompanionQuotaSurface(snapshot([remote, bb]), input).result
    expect(other.resets).toMatchObject([{ detailText: 'aa-1110-0830-30M\nbb-1110-0900-1H' }])
    const conflict = resolveCompanionQuotaSurface(snapshot([remote, { ...aa, workspaceName: 'other' }]), input).result
    expect(conflict.resets).toMatchObject([{ detailText: 'aa-1110-0830-30M\naa-1110-0900-1H' }])
  })
})
