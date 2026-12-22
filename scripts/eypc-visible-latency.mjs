const KINDS = ['new', 'resume', 'tool']
const SURFACES = new Set(['folded', 'expanded'])
const BADGES = ['active', 'input', 'unread']
const LAYOUTS = new Set(['ball', 'card', 'rail'])
const TABS = new Set(['dynamic', 'completed', 'hidden', 'projects'])
const DYNAMIC_GROUPS = ['pinned', 'input', 'active', 'unknown', 'stopped', 'unread', 'completed']
const LIMIT_MS = 1_000
const MAX_MEMBERS = 10_000
const MAX_EXPANSIONS = 128
const MAX_SCREEN_EVIDENCE = 512
const SCREEN_EVIDENCE_REF = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/
const REQUEST_REF = /^[a-f0-9]{32}$/
const REQUEST_EDGES = new Set(['opened', 'resolved', 'cancelled', 'execution-started'])

const positive = value => Number.isSafeInteger(value) && value > 0
const isObject = value => value && typeof value === 'object' && !Array.isArray(value)
const packageIndexes = new WeakMap()

function validRefs(values, ref) {
  return Array.isArray(values) && values.length <= MAX_MEMBERS
    && values.every(value => ref.test(value)) && new Set(values).size === values.length
}

export function readExperience(transition, { REF, GROUPS, PHASES, assertKeys, safeCount }) {
  const experience = transition.experience
  assertKeys(experience, new Set(['kind', 'surface', 'windowGeneration', 'group', 'tab', 'badgeMembers', 'expansions', 'screenEvidence']))
  const validGroup = (group, tab) => GROUPS.has(group)
    || TABS.has(tab) && tab !== 'dynamic' && (group === undefined || group === '')
  if (!KINDS.includes(experience.kind) || !SURFACES.has(experience.surface)
    || !positive(experience.windowGeneration) || !validGroup(experience.group, experience.tab)
    || !REF.test(transition.memberRef) || !REF.test(transition.turnRef) || !positive(transition.expectAt)) {
    throw new Error('manifest')
  }
  if (experience.tab !== undefined && !TABS.has(experience.tab)) throw new Error('manifest')
  if (experience.badgeMembers !== undefined) {
    assertKeys(experience.badgeMembers, new Set(BADGES))
    if (BADGES.some(key => !validRefs(experience.badgeMembers[key], REF))) throw new Error('manifest')
  }
  if (experience.expansions !== undefined) {
    if (!Array.isArray(experience.expansions) || experience.expansions.length > MAX_EXPANSIONS) throw new Error('manifest')
    const seen = new Set()
    for (const expansion of experience.expansions) {
      assertKeys(expansion, new Set(['expansionId', 'memberRef', 'turnRef', 'phase', 'memberPhase', 'turn',
        'unread', 'memberUnread', 'semanticRevision', 'group', 'tab']))
      if (!positive(expansion.expansionId) || seen.has(expansion.expansionId)
        || !REF.test(expansion.memberRef) || !REF.test(expansion.turnRef)
        || !PHASES.has(expansion.phase) || !validGroup(expansion.group, expansion.tab)) throw new Error('manifest')
      if (expansion.memberPhase !== undefined && !PHASES.has(expansion.memberPhase)) throw new Error('manifest')
      if (expansion.turn !== undefined && !['not-started', 'turn-running', 'turn-completed', 'turn-interrupted',
        'turn-failed', 'unknown'].includes(expansion.turn)) throw new Error('manifest')
      for (const field of ['unread', 'memberUnread']) {
        if (expansion[field] !== undefined && typeof expansion[field] !== 'boolean') throw new Error('manifest')
      }
      if (expansion.semanticRevision !== undefined && !safeCount(expansion.semanticRevision)) throw new Error('manifest')
      if (expansion.tab !== undefined && !TABS.has(expansion.tab)) throw new Error('manifest')
      seen.add(expansion.expansionId)
    }
  }
  if (experience.screenEvidence !== undefined) {
    if (!Array.isArray(experience.screenEvidence) || experience.screenEvidence.length > MAX_SCREEN_EVIDENCE) throw new Error('manifest')
    for (const evidence of experience.screenEvidence) {
      assertKeys(evidence, new Set(['evidenceRef', 'source', 'kind', 'surface', 'observedAt', 'precisionMs',
        'windowGeneration', 'expansionId', 'tab', 'group', 'taskRef', 'memberRef', 'turnRef', 'phase',
        'requestRef', 'requestEdge', 'packageRevision', 'outcome', 'completeRoster', 'counts',
        'firstCorrect', 'observationStartedAt']))
      if (!SCREEN_EVIDENCE_REF.test(evidence.evidenceRef) || !['manual', 'recording'].includes(evidence.source)
        || !['visible', 'first-frame'].includes(evidence.kind) || !SURFACES.has(evidence.surface)
        || !positive(evidence.observedAt) || ![1, 1000].includes(evidence.precisionMs)
        || evidence.precisionMs === 1000 && evidence.observedAt % 1000 !== 0
        || evidence.windowGeneration !== experience.windowGeneration || evidence.taskRef !== transition.taskRef
        || !REF.test(evidence.memberRef) || !REF.test(evidence.turnRef) || !PHASES.has(evidence.phase)
        || !positive(evidence.packageRevision) || !['correct', 'mismatch', 'missing', 'unconfirmed'].includes(evidence.outcome)) {
        throw new Error('manifest')
      }
      if (evidence.surface === 'expanded') {
        if (!positive(evidence.expansionId) || !TABS.has(evidence.tab)
          || evidence.tab === 'dynamic' && !GROUPS.has(evidence.group)
          || evidence.tab !== 'dynamic' && evidence.group !== undefined && evidence.group !== '') throw new Error('manifest')
      } else if (evidence.kind === 'first-frame' || evidence.expansionId !== undefined
        || evidence.tab !== undefined || evidence.group !== undefined) throw new Error('manifest')
      if (evidence.completeRoster !== undefined && typeof evidence.completeRoster !== 'boolean') throw new Error('manifest')
      if (evidence.firstCorrect !== undefined && typeof evidence.firstCorrect !== 'boolean') throw new Error('manifest')
      if (evidence.requestRef !== undefined && !REQUEST_REF.test(evidence.requestRef)) throw new Error('manifest')
      if (evidence.requestEdge !== undefined && (!evidence.requestRef || !REQUEST_EDGES.has(evidence.requestEdge))) throw new Error('manifest')
      if (evidence.observationStartedAt !== undefined && (!positive(evidence.observationStartedAt)
        || evidence.observationStartedAt > evidence.observedAt)) throw new Error('manifest')
      if (evidence.firstCorrect === true && !positive(evidence.observationStartedAt)) throw new Error('manifest')
      if (evidence.counts !== undefined) {
        assertKeys(evidence.counts, new Set(BADGES))
        if (BADGES.some(key => !Number.isSafeInteger(evidence.counts[key]) || evidence.counts[key] < 0)) throw new Error('manifest')
      }
    }
  }
}

function emptyCategory() {
  return { expected: 0, observed: 0, decidable: 0, passed: 0, timeout: 0, missing: 0, mismatched: 0, misdisplay: 0, rollback: 0, pending: 0, reasons: {} }
}

function emptyFrames() {
  return { observed: 0, passed: 0, missing: 0, misdisplay: 0, pending: 0 }
}

function sampleIdentity(transition) {
  return JSON.stringify([transition.taskRef, transition.memberRef, transition.turnRef, transition.expectAt,
    transition.phase, transition.memberPhase, transition.turn, transition.unread, transition.memberUnread,
    transition.requestRef, transition.requestRef ? transition.requestEdge || 'opened' : null])
}

function summarize(items) {
  const categories = Object.fromEntries(KINDS.map(kind => [kind, emptyCategory()]))
  const firstFrames = emptyFrames()
  const pageSamples = emptyFrames()
  const frames = new Map()
  const severity = { pass: 0, pending: 1, missing: 2, misdisplay: 2 }
  for (const item of items) {
    if (item.status === 'duplicate') continue
    const category = categories[item.kind]
    category.expected += 1
    if (item.observed) category.observed += 1
    if (['pass', 'timeout', 'missing', 'mismatch', 'misdisplay'].includes(item.status)) category.decidable += 1
    if (item.status === 'pass') category.passed += 1
    if (item.status === 'timeout') category.timeout += 1
    if (item.status === 'missing') category.missing += 1
    if (item.status === 'mismatch') category.mismatched += 1
    if (item.status === 'pending') {
      category.pending += 1
      category.reasons[item.reason] = (category.reasons[item.reason] || 0) + 1
    }
    if (item.misdisplay) category.misdisplay += 1
    if (item.continuity?.status === 'fail') category.rollback += 1
    for (const frame of item.firstFrames || []) {
      const key = `${item.windowGeneration}:${frame.expansionId}`
      const previous = frames.get(key)
      if (!previous) {
        frames.set(key, { ...frame })
        continue
      }
      if (severity[frame.status] > severity[previous.status]) {
        previous.status = frame.status
        previous.reason = frame.reason
      }
      if (!previous.pageSample || severity[frame.pageSample?.status] > severity[previous.pageSample.status]) {
        previous.pageSample = frame.pageSample
      }
      if (frame.observed) previous.observed = true
      if (frame.domObserved) previous.domObserved = true
    }
  }
  for (const frame of frames.values()) {
    if (frame.observed) firstFrames.observed += 1
    if (frame.status === 'pass') firstFrames.passed += 1
    else if (frame.status === 'missing') firstFrames.missing += 1
    else if (frame.status === 'misdisplay') firstFrames.misdisplay += 1
    else firstFrames.pending += 1
    if (frame.domObserved) pageSamples.observed += 1
    if (frame.pageSample?.status === 'pass') pageSamples.passed += 1
    else if (frame.pageSample?.status === 'missing') pageSamples.missing += 1
    else if (frame.pageSample?.status === 'misdisplay') pageSamples.misdisplay += 1
    else pageSamples.pending += 1
  }
  return { categories, firstFrames, pageSamples }
}

export function pendingExperience(manifest, reason) {
  const seen = new Map()
  const items = manifest.transitions.filter(transition => transition.experience).map(transition => {
    const identity = sampleIdentity(transition)
    const item = { id: transition.id, taskRef: transition.taskRef, kind: transition.experience.kind,
      surface: transition.experience.surface, windowGeneration: transition.experience.windowGeneration }
    if (seen.has(identity)) return { ...item, status: 'duplicate', reason: 'same-native-event', duplicateOf: seen.get(identity) }
    seen.set(identity, transition.id)
    return { ...item, status: 'pending', reason, observed: false,
      firstFrames: (transition.experience.expansions || []).map(expansion => ({
        expansionId: expansion.expansionId, status: 'pending', reason, observed: false, domObserved: false,
        domEvidence: 'dom', pageSample: { status: 'pending', reason }, screen: { status: 'pending', reason }
      })) }
  })
  return { status: 'pending', reason, limitMs: LIMIT_MS, ...summarize(items), items }
}

function latency(start, precision, at) {
  if (!positive(start) || ![1, 1000].includes(precision) || !positive(at) || at < start) return null
  const upper = at - start
  return { lowerMs: Math.max(0, upper - precision + 1), upperMs: upper }
}

function timeVerdict(range) {
  if (!range) return { status: 'pending', reason: 'time-unavailable' }
  if (range.lowerMs > LIMIT_MS) return { status: 'timeout', reason: 'timeout' }
  if (range.upperMs > LIMIT_MS) return { status: 'pending', reason: 'time-precision' }
  return { status: 'pass', reason: 'ok' }
}

function differentState(left, right) {
  for (const key of ['memberRef', 'turnRef', 'phase', 'memberPhase', 'turn', 'unread', 'memberUnread',
    'planReady', 'continueTask', 'continueDispatchAllowed']) {
    if (left[key] !== undefined && right[key] !== undefined && left[key] !== right[key]) return true
  }
  if ((left.requestRef || right.requestRef) && (left.requestRef !== right.requestRef
    || (left.requestEdge || 'opened') !== (right.requestEdge || 'opened'))) return true
  return Boolean(left.experience?.group && right.experience?.group
    && left.experience.group !== right.experience.group)
}

function nativeWindow(manifest, expected, context) {
  const verified = Array.isArray(context.nativeTransitions) ? context.nativeTransitions.filter(transition =>
    transition?.verified === true && transition.hostGeneration === manifest.hostGeneration) : []
  const candidates = [...manifest.transitions, ...verified].filter(transition => transition !== expected
    && transition.taskRef === expected.taskRef && positive(transition.expectAt)
    && differentState(expected, transition))
  const next = candidates.filter(transition => transition.expectAt >= expected.expectAt)
    .sort((left, right) => left.expectAt - right.expectAt)[0] || null
  const overlapping = candidates.some(transition => transition.expectAt <= expected.expectAt
    && [1, 1000].includes(transition.expectAtPrecisionMs)
    && transition.expectAt + transition.expectAtPrecisionMs - 1 >= expected.expectAt)
  return { start: expected.expectAt, precision: expected.expectAtPrecisionMs, next, overlapping }
}

function inNativeWindow(window, at) {
  if (!positive(at) || ![1, 1000].includes(window.precision)) return 'ambiguous'
  if (at < window.start) return 'before'
  if (window.overlapping) return 'ambiguous'
  if (at <= window.start + window.precision - 1) return 'ambiguous'
  if (window.next && at >= window.next.expectAt) {
    if (![1, 1000].includes(window.next.expectAtPrecisionMs)
      || at <= window.next.expectAt + window.next.expectAtPrecisionMs - 1) return 'ambiguous'
    return 'after'
  }
  return 'inside'
}

function tabMembership(task, tab, pkg, group) {
  if (!TABS.has(tab)) return { status: 'pending', reason: 'tab-unverified' }
  if (!task) return { status: 'pending', reason: 'tab-task-unverified' }
  if (tab === 'dynamic') {
    const groups = pkg?.views?.groups
    if (!isObject(groups) || !DYNAMIC_GROUPS.every(key => Array.isArray(groups[key]))) {
      return { status: 'pending', reason: 'group-unverified' }
    }
    const actual = DYNAMIC_GROUPS.filter(key => groups[key].includes(task.taskRef))
    return actual.length === 1 && actual[0] === group ? { status: 'match' } : { status: 'mismatch', reason: 'group-mismatch' }
  }
  if (typeof task.hidden !== 'boolean' || typeof task.paused !== 'boolean') {
    return { status: 'pending', reason: 'tab-membership-unverified' }
  }
  const hidden = task.hidden || task.paused
  if (tab === 'hidden') return hidden ? { status: 'match' } : { status: 'mismatch', reason: 'tab-membership-mismatch' }
  if (hidden) return { status: 'mismatch', reason: 'tab-membership-mismatch' }
  if (tab === 'completed') {
    if (typeof task.phase !== 'string') return { status: 'pending', reason: 'tab-membership-unverified' }
    return task.phase === 'completed' ? { status: 'match' } : { status: 'mismatch', reason: 'tab-membership-mismatch' }
  }
  return { status: 'match' }
}

function badgeDifference(pkg, expected) {
  const members = pkg?.views?.badgeMembers
  const counts = pkg?.views?.counts
  if (!isObject(members) || !isObject(counts)) return { status: 'pending', reason: 'badge-members-unverified' }
  const differences = {}
  for (const key of BADGES) {
    const actual = members[key]
    if (!Array.isArray(actual) || actual.some(ref => !/^h:[a-f0-9]{16}$/.test(ref))
      || !Number.isSafeInteger(counts[key]) || counts[key] < 0) {
      return { status: 'pending', reason: 'badge-members-unverified' }
    }
    const observed = new Set(actual)
    const wanted = new Set(expected[key])
    const missing = [...wanted].filter(ref => !observed.has(ref))
    const extra = [...observed].filter(ref => !wanted.has(ref))
    if (missing.length || extra.length || observed.size !== actual.length || counts[key] !== actual.length) {
      differences[key] = { missing, extra, expectedCount: wanted.size, actualCount: counts[key],
        duplicate: observed.size !== actual.length }
    }
  }
  return Object.keys(differences).length
    ? { status: 'mismatch', reason: 'badge-members-mismatch', differences } : { status: 'match' }
}

function packageVerdict(event, expected, context, group = null, badgeMembers = null) {
  const pkg = event?.package
  if (!pkg || !Array.isArray(pkg.tasks) || Array.isArray(event.taskScope) && !event.taskScope.includes(expected.taskRef)) {
    return { status: 'pending', reason: 'package-coverage-unverified' }
  }
  const task = pkg.tasks.find(candidate => candidate?.taskRef === expected.taskRef)
  const compared = context.compareTransition(task, expected)
  if (compared === 'unavailable' || compared === 'coverage') return { status: 'pending', reason: 'member-coverage-unverified' }
  if (compared === 'absent' && task && expected.memberRef
    && (!Array.isArray(task.codexMembers) || !Number.isSafeInteger(task.codexMemberTotal)
      || task.codexMemberTotal > task.codexMembers.length)) return { status: 'pending', reason: 'member-coverage-unverified' }
  if (compared !== 'match') return {
    status: compared === 'mismatch' ? 'mismatch' : pkg.complete === true ? 'absent' : 'pending',
    reason: compared === 'absent' && pkg.complete !== true ? 'package-incomplete' : `task-${compared}`
  }
  if (group) {
    const groups = pkg.views?.groups
    if (!isObject(groups) || !Array.isArray(groups[group])) return { status: 'pending', reason: 'group-unverified' }
    if (!groups[group].includes(expected.taskRef)) return { status: 'mismatch', reason: 'group-mismatch' }
  }
  if (badgeMembers) {
    const result = badgeDifference(pkg, badgeMembers)
    if (result.status !== 'match') return result
  }
  return { status: 'match', task, complete: pkg.complete === true }
}

function receiptVersion(receipt, event, context) {
  const identity = context.loadedVersionIdentity(event?.host)
  if (!identity || !receipt.hostAssetId || !receipt.rendererAssetId || !receipt.builtAt) return 'version-unverified'
  if (receipt.hostAssetId !== identity.hostAssetId || receipt.rendererAssetId !== identity.rendererAssetId
    || receipt.builtAt !== identity.builtAt) return 'version-mismatch'
  return ''
}

function receiptClock(receipt, pkg, start) {
  if (receipt.clockInvalid === true) return 'clock-invalid'
  if (!positive(receipt.sampledAt) || !positive(receipt.observedAt) || !positive(pkg?.publishedAt)) return 'sample-time-unverified'
  if (receipt.sampledAt < pkg.publishedAt || receipt.sampledAt > receipt.observedAt || receipt.sampledAt < start) return 'time-order'
  return ''
}

function uniqueReceipts(events, host, context) {
  const seen = new Set()
  return context.receiptItems(events).filter(item => {
    if (item.hostGeneration !== host || item.receipt.surface !== 'float') return false
    const receipt = item.receipt
    const key = positive(item.receiptSequence) ? `seq:${item.receiptSequence}` : JSON.stringify([
      receipt.kind, receipt.packageRevision, receipt.windowGeneration, receipt.expansionId,
      receipt.firstFrame, receipt.sampledAt, receipt.observedAt, receipt.taskRef, receipt.outcome,
      receipt.tab, receipt.presentation, receipt.phase, receipt.group, receipt.semanticRevision,
      receipt.renderedRevision, receipt.completeRoster, receipt.rows, receipt.counts, receipt.expectedCounts
    ])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).sort(context.receiptOrder)
}

function findPackage(packages, revision) {
  let index = packageIndexes.get(packages)
  if (!index) {
    index = new Map()
    for (const event of packages) {
      if (!index.has(event.package.packageRevision)) index.set(event.package.packageRevision, event)
    }
    packageIndexes.set(packages, index)
  }
  return index.get(revision) || null
}

function captureGap(events, host, fromSequence, throughSequence) {
  if (!Number.isSafeInteger(fromSequence) || !Number.isSafeInteger(throughSequence) || throughSequence < fromSequence) return true
  const sequence = events.filter(event => event.hostGeneration === host
    && event.sequence >= fromSequence && event.sequence <= throughSequence).map(event => event.sequence)
  if (!sequence.length || sequence[0] !== fromSequence || sequence.at(-1) !== throughSequence) return true
  return sequence.some((value, index) => index > 0 && value !== sequence[index - 1] + 1)
}

function windowChanged(events, receipts, host, generation, start, fromSequence, throughSequence) {
  const changedReceipt = receipts.some(item => item.hostGeneration === host
    && positive(item.receipt.windowGeneration) && item.receipt.windowGeneration !== generation
    && (item.receiptSequence ?? item.sequence) > fromSequence && (item.receiptSequence ?? item.sequence) <= throughSequence
    && (!positive(item.receipt.sampledAt) || item.receipt.sampledAt >= start))
  const changedSnapshot = events.some(event => event.hostGeneration === host && event.type === 'snapshot'
    && event.sequence > fromSequence && event.sequence <= throughSequence && event.package?.publishedAt >= start
    && positive(event.consumerWindowGenerations?.float) && event.consumerWindowGenerations.float !== generation)
  return changedReceipt || changedSnapshot
}

function surfacePoints(receipts, packages, context) {
  const points = []
  for (const entry of receipts) {
    const receipt = entry.receipt
    if (!positive(receipt.sampledAt)) continue
    let surface = ''
    if (receipt.kind === 'delivery' && receipt.outcome === 'applied') {
      surface = SURFACES.has(receipt.presentation) ? receipt.presentation : 'unverified'
    } else if (receipt.kind === 'badges') {
      surface = ['visible', 'mismatch'].includes(receipt.outcome) && !positive(receipt.expansionId) ? 'folded' : 'unverified'
    } else if (receipt.kind === 'frame' || receipt.kind === 'row') {
      surface = ['visible', 'mismatch'].includes(receipt.outcome) && positive(receipt.expansionId) ? 'expanded' : 'unverified'
    }
    if (!surface) continue
    const event = findPackage(packages, receipt.packageRevision)
    if (!event || receiptVersion(receipt, event, context) || receiptClock(receipt, event.package, 1)) surface = 'unverified'
    points.push({ at: receipt.sampledAt, surface, expansionId: receipt.expansionId || null, tab: receipt.tab || null })
  }
  return points.sort((left, right) => left.at - right.at)
}

function surfaceIntervals(points, window) {
  const intervals = []
  for (const point of points) {
    if (inNativeWindow(window, point.at) !== 'inside') continue
    const previous = intervals.at(-1)
    if (previous && previous.surface === point.surface && previous.expansionId === point.expansionId) {
      previous.lastObservedAt = point.at
    } else {
      if (previous) previous.nextObservedAt = point.at
      intervals.push({ surface: point.surface, expansionId: point.expansionId,
        firstObservedAt: point.at, lastObservedAt: point.at })
    }
  }
  return intervals
}

function surfaceVerdict(points, surface, start, end, expansionId = null, tab = null) {
  const between = points.filter(point => point.at >= start && point.at <= end)
  if (between.some(point => point.surface !== surface)) return { status: 'pending', reason: 'surface-changed-or-unverified' }
  if (surface === 'expanded') {
    if (!positive(expansionId)) return { status: 'pending', reason: 'expansion-unverified' }
    const earlier = points.filter(point => point.at <= start && point.expansionId === expansionId
      && point.surface === 'expanded')
    const first = earlier[0]?.at
    if (points.some(point => point.at <= start && positive(point.expansionId) && point.expansionId > expansionId)
      || positive(first) && points.some(point => point.at > first && point.at <= start && point.surface === 'folded')) {
      return { status: 'pending', reason: 'expansion-superseded' }
    }
    if (between.some(point => positive(point.expansionId) && point.expansionId !== expansionId)) {
      return { status: 'pending', reason: 'expansion-changed' }
    }
    if (TABS.has(tab) && between.some(point => point.at === start && point.tab && point.tab !== tab)) {
      return { status: 'pending', reason: 'tab-boundary-unverified' }
    }
  }
  return { status: 'match' }
}

function sameCounts(actual, expected) {
  return isObject(actual) && isObject(expected)
    && BADGES.every(key => Number.isSafeInteger(actual[key]) && actual[key] >= 0
      && Number.isSafeInteger(expected[key]) && expected[key] >= 0 && actual[key] === expected[key])
}

function badgeVerdict(receipt, event, expected) {
  if (positive(receipt.expansionId)) return { status: 'pending', reason: 'badge-expanded' }
  if (receipt.outcome === 'hidden' || receipt.outcome === 'unconfirmed') return { status: 'pending', reason: receipt.outcome }
  if (!['visible', 'mismatch'].includes(receipt.outcome)) return { status: 'pending', reason: 'badge-not-visible' }
  if (!LAYOUTS.has(receipt.layout) || !isObject(receipt.counts) || !isObject(receipt.expectedCounts)
    || BADGES.some(key => !Number.isSafeInteger(receipt.counts[key]) || receipt.counts[key] < 0
      || !Number.isSafeInteger(receipt.expectedCounts[key]) || receipt.expectedCounts[key] < 0)) {
    return { status: 'pending', reason: 'badge-fields-unverified' }
  }
  const counts = event.package.views?.counts
  if (!isObject(counts) || BADGES.some(key => !Number.isSafeInteger(counts[key]) || counts[key] < 0)) {
    return { status: 'pending', reason: 'badge-counts-unverified' }
  }
  if (receipt.outcome === 'mismatch' || !sameCounts(receipt.counts, counts) || !sameCounts(receipt.expectedCounts, counts)) {
    return { status: 'mismatch', reason: 'badge-count-mismatch',
      actual: receipt.counts, reportedExpected: receipt.expectedCounts, packageCounts: counts }
  }
  if (!expected.experience.badgeMembers) return { status: 'pending', reason: 'expected-badge-members-unverified' }
  if (event.package.complete !== true) return { status: 'pending', reason: 'badge-coverage-unverified' }
  return badgeDifference(event.package, expected.experience.badgeMembers)
}

function rowVerdict(receipt, event, expected, group) {
  if (!['visible', 'mismatch'].includes(receipt.outcome)) return { status: 'pending', reason: 'row-not-visible' }
  if (!positive(receipt.expansionId) || typeof receipt.firstFrame !== 'boolean') {
    return { status: 'pending', reason: 'expansion-unverified' }
  }
  const task = event.package.tasks.find(candidate => candidate?.taskRef === expected.taskRef)
  if (!task || !positive(task.semanticRevision) || !positive(receipt.semanticRevision)
    || typeof receipt.phase !== 'string') {
    return { status: 'pending', reason: 'row-fields-unverified' }
  }
  if (!TABS.has(receipt.tab)) return { status: 'pending', reason: 'tab-unverified' }
  if (expected.experience.tab && receipt.tab !== expected.experience.tab) return { status: 'pending', reason: 'different-tab' }
  const membership = tabMembership(task, receipt.tab, event.package, group)
  if (membership.status !== 'match') return membership
  if (receipt.tab === 'dynamic' && typeof receipt.group !== 'string') return { status: 'pending', reason: 'row-group-unverified' }
  if (receipt.outcome === 'mismatch') return { status: 'mismatch', reason: 'row-mismatch' }
  return receipt.phase === expected.phase && receipt.phase === task.phase
    && (receipt.tab !== 'dynamic' || receipt.group === group) && receipt.semanticRevision === task.semanticRevision
    ? { status: 'match' } : { status: 'mismatch', reason: 'row-mismatch' }
}

function stageReceipt(items, kind, outcome, packages, context, start, precision, revision = null, window = null) {
  for (const item of items) {
    const receipt = item.receipt
    if (receipt.kind !== kind || receipt.outcome !== outcome || revision !== null && receipt.packageRevision !== revision) continue
    const event = findPackage(packages, receipt.packageRevision)
    if (!event || receiptVersion(receipt, event, context) || receiptClock(receipt, event.package, start)
      || window && inNativeWindow(window, receipt.sampledAt) !== 'inside') continue
    return { packageRevision: receipt.packageRevision, sampledAt: receipt.sampledAt, receiptSequence: item.receiptSequence ?? item.sequence,
      observedAt: receipt.observedAt, latencyMs: latency(start, precision, receipt.sampledAt) }
  }
  return null
}

function responseStages(events, host, expected, packageAt, window) {
  const samples = []
  for (const event of events) {
    if (event.hostGeneration !== host || !isObject(event.inventory)) continue
    if (isObject(event.inventory.latest)) samples.push(event.inventory.latest)
    if (Array.isArray(event.inventory.segments)) samples.push(...event.inventory.segments)
    const hot = event.inventory.hotUpdateEvidence
    if (Array.isArray(hot)) samples.push(...hot)
    else if (isObject(hot)) samples.push(hot)
  }
  const boundMember = sample => {
    const members = Array.isArray(sample?.members) ? sample.members.filter(member => member?.memberRef === expected.memberRef) : []
    return members.length === 1 ? members[0] : null
  }
  const boundTask = sample => sample?.taskRef === expected.taskRef
    || !sample?.taskRef && boundMember(sample)?.taskRef === expected.taskRef
  const exact = sample => boundTask(sample) && boundMember(sample)?.turnRef === expected.turnRef
  const responses = samples.filter(sample => sample?.reason === 'targeted-response'
    && sample.taskRef === expected.taskRef && boundMember(sample)
    && inNativeWindow(window, sample.receivedAt) === 'inside')
  const inventoryMembers = samples.filter(sample => sample?.reason === 'targeted-inventory')
    .flatMap(sample => Array.isArray(sample.members) ? sample.members : [])
    .filter(member => member?.taskRef === expected.taskRef && member.memberRef === expected.memberRef
      && positive(member.statusRequestedAt) && positive(member.statusReceivedAt)
      && member.statusReceivedAt >= member.statusRequestedAt)
  const response = responses.find(sample => {
    const member = boundMember(sample)
    const matching = inventoryMembers.filter(value => value.statusRequestedAt === member.statusRequestedAt
      && value.statusReceivedAt === member.statusReceivedAt)
    const turns = new Set(matching.map(value => value.turnRef).filter(Boolean))
    const sameTurn = member.turnRef ? member.turnRef === expected.turnRef
      : turns.size === 1 && turns.has(expected.turnRef)
    return sameTurn && positive(sample.receivedAt) && sample.receivedAt >= expected.expectAt
      && sample.receivedAt === member.statusReceivedAt
  })
  const result = {}
  if (response) {
    const member = boundMember(response)
    if (!positive(member.statusRequestedAt) || !positive(member.statusReceivedAt)
      || !positive(response.receivedAt) || !positive(response.emittedAt)) {
      result.targetedResponse = { status: 'pending', reason: 'response-time-unverified' }
    } else if (member.statusReceivedAt < member.statusRequestedAt || response.emittedAt < response.receivedAt
      || positive(response.enqueuedAt) && positive(response.requestedAt) && response.requestedAt < response.enqueuedAt) {
      result.targetedResponse = { status: 'pending', reason: 'time-order' }
    } else {
      result.targetedResponse = { status: 'matched',
        relationToFirstPackage: !positive(packageAt) ? 'unverified' : response.receivedAt <= packageAt ? 'before' : 'after',
        statusRequestedAt: member.statusRequestedAt, statusReceivedAt: member.statusReceivedAt }
      for (const key of ['discoveredAt', 'enqueuedAt', 'queuedAt', 'requestedAt', 'receivedAt', 'emittedAt']) {
        if (positive(response[key])) result.targetedResponse[key] = response[key]
      }
      const dispatches = samples.filter(sample => sample?.reason === 'targeted-dispatch' && boundTask(sample)
        && boundMember(sample) && positive(response.enqueuedAt) && sample.enqueuedAt === response.enqueuedAt
        && positive(response.queuedAt) && sample.queuedAt === response.queuedAt && positive(sample.requestedAt))
      const sentTimes = new Set(dispatches.map(sample => sample.requestedAt))
      if (sentTimes.size === 1) result.targetedResponse.dispatchRequestedAt = [...sentTimes][0]
      else result.targetedResponse.dispatch = 'unverified'
      result.targetedResponse.fromNativeStartMs = Object.fromEntries(
        ['discoveredAt', 'enqueuedAt', 'queuedAt', 'requestedAt', 'dispatchRequestedAt', 'statusRequestedAt',
          'receivedAt', 'statusReceivedAt', 'emittedAt'].filter(key => positive(result.targetedResponse[key]))
          .map(key => [key, latency(expected.expectAt, expected.expectAtPrecisionMs, result.targetedResponse[key])]))
    }
  } else if (responses.length) {
    result.targetedResponse = { status: 'pending', reason: 'response-turn-unverified' }
  }
  const memberSample = samples.find(sample => exact(sample) && positive(boundMember(sample)?.statusRequestedAt)
    && positive(boundMember(sample)?.statusReceivedAt)
    && inNativeWindow(window, boundMember(sample).statusReceivedAt) === 'inside'
    && (!positive(packageAt) || boundMember(sample).statusReceivedAt <= packageAt))
  if (memberSample) {
    const member = boundMember(memberSample)
    result.statusRead = member.statusReceivedAt >= member.statusRequestedAt
      ? { status: 'matched', requestedAt: member.statusRequestedAt, receivedAt: member.statusReceivedAt }
      : { status: 'pending', reason: 'time-order' }
  }
  const live = samples.find(sample => ['stream-evidence', 'rollout-evidence', 'rollout-observation'].includes(sample?.reason)
    && exact(sample) && positive(sample.emittedAt) && sample.emittedAt >= expected.expectAt
    && inNativeWindow(window, sample.emittedAt) === 'inside'
    && (!positive(packageAt) || sample.emittedAt <= packageAt))
  if (live) result.nativeEvidence = { reason: live.reason, emittedAt: live.emittedAt }
  return result
}

function compareFrameRows(receipt, event, expected, group) {
  if (!Array.isArray(receipt.rows) || receipt.rows.length > 40 || typeof receipt.completeRoster !== 'boolean') {
    return { status: 'pending', reason: 'frame-fields-unverified' }
  }
  if (!TABS.has(receipt.tab)) return { status: 'pending', reason: 'tab-unverified' }
  if (expected.experience.tab && receipt.tab !== expected.experience.tab) return { status: 'pending', reason: 'different-tab' }
  const rows = receipt.rows
  const refs = new Set()
  let roster = receipt.completeRoster ? { status: 'pass', reason: 'ok' }
    : { status: 'pending', reason: 'frame-roster-incomplete' }
  for (const row of rows) {
    if (!isObject(row) || !/^h:[a-f0-9]{16}$/.test(row.taskRef) || !positive(row.semanticRevision)
      || typeof row.phase !== 'string' || receipt.tab === 'dynamic' && typeof row.group !== 'string') {
      if (row?.taskRef === expected.taskRef) return { status: 'pending', reason: 'frame-fields-unverified' }
      roster = { status: 'pending', reason: 'frame-roster-fields-unverified' }
      continue
    }
    if (refs.has(row.taskRef)) {
      if (row.taskRef === expected.taskRef) return { status: 'misdisplay', reason: 'frame-duplicate-row', taskRef: row.taskRef }
      roster = { status: 'misdisplay', reason: 'frame-duplicate-row', taskRef: row.taskRef }
      continue
    }
    refs.add(row.taskRef)
    const task = event.package.tasks.find(candidate => candidate?.taskRef === row.taskRef)
    const membership = tabMembership(task, receipt.tab, event.package, row.group)
    let issue = null
    if (!task || !positive(task.semanticRevision) || membership.status === 'pending') {
      issue = { status: 'pending', reason: membership.reason || 'frame-package-coverage-unverified' }
    } else if (task.semanticRevision !== row.semanticRevision || task.phase !== row.phase || membership.status === 'mismatch') {
      issue = { status: 'misdisplay', reason: 'frame-row-mismatch', taskRef: row.taskRef }
    }
    if (issue) {
      if (row.taskRef === expected.taskRef) return issue
      if (roster.status !== 'misdisplay') roster = issue
    }
  }
  const target = rows.find(row => row.taskRef === expected.taskRef)
  if (!target) {
    if (!receipt.completeRoster) return { status: 'pending', reason: 'frame-target-out-of-view', roster }
    if (receipt.tab === 'dynamic') return { status: 'missing', reason: 'frame-target-missing', roster }
    if (receipt.tab === 'projects') return { status: 'pending', reason: 'project-membership-unverified', roster }
    const task = event.package.tasks.find(candidate => candidate?.taskRef === expected.taskRef)
    const membership = task ? tabMembership(task, receipt.tab, event.package, group)
      : { status: 'pending', reason: 'tab-membership-unverified' }
    if (membership.status !== 'match') return { status: 'pending', reason: membership.reason || 'target-not-in-tab', roster }
    return { status: 'missing', reason: 'frame-target-missing', roster }
  }
  if (target.phase !== expected.phase || receipt.tab === 'dynamic' && target.group !== group) {
    return { status: 'misdisplay', reason: 'frame-target-mismatch', roster }
  }
  return { status: 'pass', reason: 'ok', roster }
}

function expansionMatches(transition, expansion) {
  for (const key of ['memberRef', 'turnRef', 'phase', 'memberPhase', 'turn', 'unread', 'memberUnread']) {
    if (transition[key] !== undefined && expansion[key] !== undefined && transition[key] !== expansion[key]) return false
  }
  return true
}

function expectedForExpansion(transition, expansion) {
  if (!expansion) return transition
  const expected = { ...transition, experience: { ...transition.experience } }
  for (const key of ['memberPhase', 'turn', 'unread', 'memberUnread', 'semanticRevision']) {
    if (expansion[key] !== undefined) expected[key] = expansion[key]
  }
  if (expansion.group !== undefined) expected.experience.group = expansion.group
  if (expansion.tab !== undefined) expected.experience.tab = expansion.tab
  return expected
}

function firstFrameResults(transition, window, manifest, receipts, allReceipts, packages, events, context, baseline, capture, points) {
  const definitions = manifest.transitions.filter(value => value.taskRef === transition.taskRef
    && value.experience?.windowGeneration === transition.experience.windowGeneration)
    .flatMap(value => value.experience.expansions || [])
  const preexisting = new Set(receipts.filter(item => ['frame', 'row'].includes(item.receipt.kind)
    && positive(item.receipt.expansionId) && positive(item.receipt.sampledAt)
    && item.receipt.sampledAt < transition.expectAt).map(item => item.receipt.expansionId))
  const after = receipts.filter(item => ['frame', 'row'].includes(item.receipt.kind) && positive(item.receipt.expansionId)
    && ['inside', 'ambiguous'].includes(inNativeWindow(window, item.receipt.sampledAt)))
  if (transition.experience.surface === 'expanded' && !preexisting.size) {
    const first = after[0]?.receipt
    const foldedBefore = receipts.some(item => item.receipt.kind === 'delivery' && item.receipt.presentation === 'folded'
      && positive(item.receipt.sampledAt) && item.receipt.sampledAt >= transition.expectAt
      && (!positive(first?.sampledAt) || item.receipt.sampledAt < first.sampledAt))
    if (first && !(first.kind === 'frame' && first.firstFrame === true) && !foldedBefore) preexisting.add(first.expansionId)
  }
  const expansionIds = new Set(after.map(item => item.receipt.expansionId).filter(id => !preexisting.has(id)
    && (!definitions.some(value => value.expansionId === id)
      || definitions.some(value => value.expansionId === id && expansionMatches(transition, value)))))
  for (const expansion of definitions.filter(value => expansionMatches(transition, value))) {
    const frame = receipts.find(item => item.receipt.kind === 'frame' && item.receipt.firstFrame === true
      && item.receipt.expansionId === expansion.expansionId)
    if (!frame || ['inside', 'ambiguous'].includes(inNativeWindow(window, frame.receipt.sampledAt))) expansionIds.add(expansion.expansionId)
  }
  const results = []
  for (const expansionId of [...expansionIds].sort((left, right) => left - right)) {
    const matchingDefinitions = definitions.filter(value => value.expansionId === expansionId)
    const frames = receipts.filter(item => item.receipt.kind === 'frame' && item.receipt.expansionId === expansionId
      && item.receipt.firstFrame === true && ['inside', 'ambiguous'].includes(inNativeWindow(window, item.receipt.sampledAt)))
    const result = { expansionId, status: 'pending', reason: 'screen-first-paint-unverified', observed: false,
      domObserved: frames.length > 0,
      domEvidence: 'dom', screen: { status: 'pending', reason: 'screen-first-paint-unverified' } }
    const record = (pageSample, extra = {}) => results.push({ ...result, ...extra, pageSample })
    if (new Set(matchingDefinitions.map(value => JSON.stringify(value))).size > 1) {
      record({ status: 'pending', reason: 'expansion-expectation-conflict' })
      continue
    }
    if (!frames.length) { record({ status: 'pending', reason: 'first-frame-missing' }); continue }
    if (frames.length > 1) { record({ status: 'pending', reason: 'first-frame-ambiguous' }); continue }
    const receipt = frames[0].receipt
    const event = findPackage(packages, receipt.packageRevision)
    result.packageRevision = receipt.packageRevision
    if (positive(receipt.sampledAt)) result.sampledAt = receipt.sampledAt
    if (inNativeWindow(window, receipt.sampledAt) !== 'inside') {
      record({ status: 'pending', reason: 'native-boundary-unverified' })
      continue
    }
    if (!event) { record({ status: 'pending', reason: 'package-missing' }); continue }
    const version = receiptVersion(receipt, event, context)
    if (version) { record({ status: 'pending', reason: version }); continue }
    const clock = receiptClock(receipt, event.package, transition.expectAt)
    if (clock) { record({ status: 'pending', reason: clock }); continue }
    const through = frames[0].receiptSequence ?? frames[0].sequence
    if (!baseline || !capture) {
      record({ status: 'pending', reason: !baseline ? 'capture-baseline-unverified' : 'capture-start-unverified' })
      continue
    }
    if (captureGap(events, event.hostGeneration, baseline.sequence, through)) {
      record({ status: 'pending', reason: 'capture-gap' })
      continue
    }
    if (windowChanged(events, allReceipts, event.hostGeneration, transition.experience.windowGeneration,
      transition.expectAt, baseline.sequence, through)) {
      record({ status: 'pending', reason: 'window-changed' })
      continue
    }
    if (receipt.outcome === 'hidden' || receipt.outcome === 'unconfirmed') {
      record({ status: 'pending', reason: receipt.outcome })
      continue
    }
    if (!['visible', 'mismatch'].includes(receipt.outcome)) {
      record({ status: 'pending', reason: 'frame-not-visible' })
      continue
    }
    const surface = surfaceVerdict(points, 'expanded', receipt.sampledAt, receipt.sampledAt, expansionId, receipt.tab)
    if (surface.status !== 'match') {
      record(surface)
      continue
    }
    const expansion = matchingDefinitions[0]
    if (expansion?.tab && receipt.tab !== expansion.tab) {
      record({ status: 'pending', reason: 'different-tab' })
      continue
    }
    const group = expansion?.group || transition.experience.group
    const frameExpected = expectedForExpansion(transition, expansion)
    const packaged = packageVerdict(event, frameExpected, context)
    const rows = compareFrameRows(receipt, event, frameExpected, group)
    const roster = !positive(receipt.renderedRevision) ? { status: 'pending', reason: 'rendered-revision-unverified' }
      : receipt.renderedRevision !== receipt.packageRevision
        ? { status: 'misdisplay', reason: 'frame-rendered-revision-mismatch' } : rows.roster
    if (rows.status === 'missing' || rows.status === 'misdisplay') {
      record({ status: rows.status, reason: rows.reason }, { roster })
    } else if (packaged.status === 'pending') {
      record({ status: 'pending', reason: packaged.reason }, { roster })
    } else if (packaged.status !== 'match') {
      record({ status: 'misdisplay', reason: packaged.reason }, { roster })
    } else {
      record({ status: rows.status, reason: rows.reason }, { roster })
    }
  }
  return results
}

function nativeStateCovered(context, manifest, expected, fromAt, throughAt) {
  if (!Array.isArray(context.nativeStateIntervals)) return false
  return context.nativeStateIntervals.some(interval => {
    if (!interval || interval.verified !== true || interval.hostGeneration !== manifest.hostGeneration
      || interval.taskRef !== expected.taskRef || !positive(interval.fromAt) || !positive(interval.throughAt)
      || interval.fromAt > fromAt || interval.throughAt < throughAt) return false
    for (const key of ['memberRef', 'turnRef', 'phase', 'memberPhase', 'turn', 'requestRef',
      'unread', 'memberUnread', 'planReady', 'continueTask', 'continueDispatchAllowed']) {
      if (expected[key] !== undefined && interval[key] !== expected[key]) return false
    }
    return !expected.requestRef || (interval.requestEdge || 'opened') === (expected.requestEdge || 'opened')
  })
}

function continuityResult(manifest, expected, window, events, ordered, receipts, context, firstPackage) {
  if (!firstPackage) return { status: 'pending', reason: 'first-correct-package-unverified' }
  const expectedState = { ...expected }
  delete expectedState.semanticRevision
  const oldTurns = new Set()
  const verified = Array.isArray(context.nativeTransitions) ? context.nativeTransitions.filter(transition =>
    transition?.verified === true && transition.hostGeneration === manifest.hostGeneration) : []
  for (const transition of [...manifest.transitions, ...verified]) {
    if (transition.taskRef === expected.taskRef && transition.memberRef === expected.memberRef
      && transition.expectAt < expected.expectAt && transition.turnRef !== expected.turnRef && transition.turnRef) {
      oldTurns.add(transition.turnRef)
    }
  }
  for (const event of ordered) {
    if (event.package.publishedAt >= expected.expectAt) break
    const task = event.package.tasks.find(candidate => candidate?.taskRef === expected.taskRef)
    for (const member of Array.isArray(task?.codexMembers) ? task.codexMembers : []) {
      if (member.memberRef === expected.memberRef && member.turnRef && member.turnRef !== expected.turnRef) oldTurns.add(member.turnRef)
    }
  }
  let uncertain = ''
  let candidate = null
  let last = firstPackage
  for (const event of ordered) {
    if (event.package.publishedAt < firstPackage.package.publishedAt
      || event.package.publishedAt === firstPackage.package.publishedAt && event.sequence <= firstPackage.sequence) continue
    const bound = inNativeWindow(window, event.package.publishedAt)
    if (bound === 'after') break
    if (bound !== 'inside') { uncertain ||= 'native-boundary-unverified'; continue }
    last = event
    if (Array.isArray(event.taskScope) && !event.taskScope.includes(expected.taskRef)) {
      uncertain ||= 'package-coverage-unverified'
      continue
    }
    const task = event.package.tasks.find(candidate => candidate?.taskRef === expected.taskRef)
    if (!task) {
      if (event.package.complete === true) {
        const issue = { reason: 'target-disappeared', packageRevision: event.package.packageRevision, at: event.package.publishedAt }
        if (nativeStateCovered(context, manifest, expected, firstPackage.package.publishedAt, event.package.publishedAt)) {
          return { status: 'fail', ...issue }
        }
        candidate ||= issue
        uncertain ||= 'native-state-coverage-unverified'
        continue
      }
      uncertain ||= 'target-coverage-unverified'
      continue
    }
    const compared = context.compareTransition(task, expectedState)
    if (compared === 'match') continue
    const members = Array.isArray(task.codexMembers) ? task.codexMembers : null
    const completeMembers = members && Number.isSafeInteger(task.codexMemberTotal)
      && task.codexMemberTotal <= members.length
    const sameMember = members?.filter(member => member.memberRef === expected.memberRef) || []
    if (completeMembers && !sameMember.some(member => member.turnRef === expected.turnRef)
      && sameMember.some(member => oldTurns.has(member.turnRef))) {
      return { status: 'fail', reason: 'old-turn-rollback',
        packageRevision: event.package.packageRevision, at: event.package.publishedAt }
    }
    const prior = [...manifest.transitions, ...verified].some(transition => {
      if (transition.taskRef !== expected.taskRef || transition.memberRef !== expected.memberRef
        || transition.turnRef !== expected.turnRef || transition.expectAt >= expected.expectAt
        || !differentState(expected, transition)) return false
      const priorState = { ...transition }
      delete priorState.semanticRevision
      return context.compareTransition(task, priorState) === 'match'
    })
    if (prior) {
      const issue = { reason: 'old-state-rollback', packageRevision: event.package.packageRevision, at: event.package.publishedAt }
      if (nativeStateCovered(context, manifest, expected, firstPackage.package.publishedAt, event.package.publishedAt)) {
        return { status: 'fail', ...issue }
      }
      candidate ||= issue
      uncertain ||= 'native-state-coverage-unverified'
      continue
    }
    uncertain ||= compared === 'coverage' || compared === 'unavailable'
      ? 'member-coverage-unverified' : 'native-change-unverified'
  }
  const laterReceipts = receipts.filter(entry => positive(entry.receipt.observedAt)
    && entry.receipt.observedAt > firstPackage.package.publishedAt
    && inNativeWindow(window, entry.receipt.observedAt) === 'inside')
  const throughSequence = Math.max(last.sequence, ...laterReceipts.map(entry => entry.receiptSequence ?? entry.sequence))
  const throughAt = Math.max(last.package.publishedAt, ...laterReceipts.map(entry => entry.receipt.observedAt))
  if (context.incompleteReplay) uncertain ||= 'capture-incomplete'
  if (context.disconnectAfter !== null && firstPackage.sequence <= context.disconnectAfter
    && context.disconnectAfter < throughSequence) uncertain ||= 'capture-disconnected'
  if (captureGap(events, manifest.hostGeneration, firstPackage.sequence, throughSequence)) uncertain ||= 'capture-gap'
  if (context.openRevisionGap(events, manifest.hostGeneration, firstPackage.package.publishedAt, throughAt + 1)) {
    uncertain ||= 'package-gap'
  }
  if (throughAt <= firstPackage.package.publishedAt) uncertain ||= 'continuity-observation-unverified'
  if (!nativeStateCovered(context, manifest, expected, firstPackage.package.publishedAt, throughAt)) {
    uncertain ||= 'native-state-coverage-unverified'
  }
  return { status: uncertain ? 'pending' : 'pass', reason: uncertain || 'ok',
    fromAt: firstPackage.package.publishedAt, throughAt,
    ...(candidate ? { candidate } : {}),
    ...(window.next ? { nextNativeAt: window.next.expectAt, nextNativePrecisionMs: window.next.expectAtPrecisionMs ?? null } : {}) }
}

function subscriptionCoverage(manifest, context) {
  const groups = context.transitionResults?.groups
  if (!manifest.hotUpdate || !groups?.normal || !groups?.disconnected) {
    return { status: 'pending', reason: 'subscription-evidence-unverified' }
  }
  const statuses = [groups.normal.status, groups.disconnected.status]
  const status = statuses.includes('fail') ? 'fail' : statuses.every(value => value === 'pass') ? 'pass' : 'pending'
  return { status, reason: status === 'pass' ? 'ok' : status === 'fail' ? 'subscription-slo-failed' : 'subscription-evidence-unverified',
    normal: groups.normal, disconnected: groups.disconnected }
}

function screenEvidenceFor(manifest, expected) {
  const seen = new Map()
  const evidenceItems = manifest.transitions.filter(transition => transition.taskRef === expected.taskRef
    && transition.experience?.windowGeneration === expected.experience.windowGeneration)
    .flatMap(transition => transition.experience.screenEvidence || [])
  for (const evidence of evidenceItems) {
    if (evidence.memberRef !== expected.memberRef || evidence.turnRef !== expected.turnRef || evidence.phase !== expected.phase) continue
    if (evidence.requestRef && evidence.requestRef !== expected.requestRef) continue
    const key = JSON.stringify([evidence.evidenceRef, evidence.kind, evidence.taskRef, evidence.requestRef,
      evidence.requestEdge, evidence.expansionId, evidence.observedAt, evidence.packageRevision])
    const signature = JSON.stringify([evidence.source, evidence.surface, evidence.precisionMs, evidence.windowGeneration,
      evidence.tab, evidence.group, evidence.outcome, evidence.completeRoster,
      ...BADGES.map(key => evidence.counts?.[key]), evidence.firstCorrect, evidence.observationStartedAt])
    const previous = seen.get(key)
    if (!previous) seen.set(key, { signature, evidence })
    else if (previous.signature !== signature) previous.evidence = { ...previous.evidence, conflict: true }
  }
  return [...seen.values()].map(value => value.evidence)
}

function screenEvidenceVerdict(evidence, manifest, expected, window, events, packages, receipts, allReceipts, context, expansions) {
  const result = { status: 'pending', reason: 'screen-evidence-unverified', evidenceRef: evidence.evidenceRef,
    source: evidence.source, kind: evidence.kind, surface: evidence.surface, observedAt: evidence.observedAt,
    precisionMs: evidence.precisionMs, packageRevision: evidence.packageRevision,
    ...(evidence.expansionId ? { expansionId: evidence.expansionId, tab: evidence.tab } : {}) }
  if (evidence.conflict) return { ...result, reason: 'screen-evidence-conflict' }
  if (expected.requestRef && (evidence.requestRef !== expected.requestRef
    || (evidence.requestEdge || 'opened') !== (expected.requestEdge || 'opened'))) {
    return { ...result, reason: 'screen-request-unverified' }
  }
  const latestAt = evidence.observedAt + evidence.precisionMs - 1
  if (inNativeWindow(window, evidence.observedAt) !== 'inside' || inNativeWindow(window, latestAt) !== 'inside') {
    return { ...result, reason: 'native-boundary-unverified' }
  }
  const changedReceipt = allReceipts.some(entry => positive(entry.receipt.windowGeneration)
    && entry.receipt.windowGeneration !== expected.experience.windowGeneration
    && positive(entry.receipt.sampledAt) && entry.receipt.sampledAt >= expected.expectAt
    && entry.receipt.sampledAt <= latestAt)
  const changedSnapshot = packages.some(value => positive(value.consumerWindowGenerations?.float)
    && value.consumerWindowGenerations.float !== expected.experience.windowGeneration
    && positive(value.package.publishedAt) && value.package.publishedAt >= expected.expectAt
    && value.package.publishedAt <= latestAt)
  if (changedReceipt || changedSnapshot) return { ...result, reason: 'window-changed' }
  const event = findPackage(packages, evidence.packageRevision)
  if (!event) return { ...result, reason: 'package-missing' }
  const identity = context.loadedVersionIdentity(event.host)
  if (!identity || !manifest.hostIdentity
    || ['hostAssetId', 'rendererAssetId', 'builtAt'].some(key => identity[key] !== manifest.hostIdentity[key])) {
    return { ...result, reason: 'host-build-unverified' }
  }
  if (!positive(event.package.publishedAt) || event.package.publishedAt > evidence.observedAt) {
    return { ...result, reason: 'screen-package-time-unverified' }
  }
  let screenExpected = expected
  if (evidence.surface === 'expanded') {
    if (expected.experience.tab && evidence.tab !== expected.experience.tab) return { ...result, reason: 'different-tab' }
    const definitions = expansions.filter(expansion => expansion.expansionId === evidence.expansionId)
    if (definitions.length && (!definitions.some(expansion => expansionMatches(expected, expansion))
      || new Set(definitions.map(expansion => JSON.stringify(expansion))).size > 1)) {
      return { ...result, reason: 'expansion-expectation-unverified' }
    }
    const expansion = definitions[0]
    screenExpected = expectedForExpansion(expected, expansion)
    if (expansion?.tab && expansion.tab !== evidence.tab) return { ...result, reason: 'different-tab' }
    if (evidence.tab === 'dynamic' && evidence.group !== (expansion?.group || expected.experience.group)) {
      return { ...result, reason: 'screen-group-unverified' }
    }
  }
  if (evidence.outcome === 'unconfirmed') return { ...result, reason: 'screen-unconfirmed' }
  if (evidence.outcome !== 'correct' && !packages.some(value =>
    inNativeWindow(window, value.package.publishedAt) === 'inside'
    && packageVerdict(value, screenExpected, context).status === 'match')) {
    return { ...result, reason: 'target-member-unverified' }
  }
  if (evidence.surface === 'folded') {
    if (!expected.experience.badgeMembers || !isObject(evidence.counts)) {
      return { ...result, reason: 'screen-badge-members-unverified' }
    }
    if (event.package.complete !== true) return { ...result, reason: 'badge-coverage-unverified' }
    const badges = badgeDifference(event.package, expected.experience.badgeMembers)
    if (badges.status !== 'match') return { ...result, reason: badges.reason }
    const expectedCounts = event.package.views?.counts
    if (evidence.outcome !== 'correct' && sameCounts(evidence.counts, expectedCounts)) {
      return { ...result, reason: 'screen-outcome-conflict' }
    }
  }
  if (evidence.outcome === 'missing') {
    if (evidence.surface !== 'expanded' || evidence.completeRoster !== true) return { ...result, reason: 'screen-roster-unverified' }
    if (evidence.tab === 'projects') return { ...result, reason: 'project-membership-unverified' }
    if (evidence.tab !== 'dynamic') {
      const task = event.package.tasks.find(candidate => candidate?.taskRef === expected.taskRef)
      const membership = tabMembership(task, evidence.tab, event.package, expected.experience.group)
      if (membership.status !== 'match') return { ...result, reason: membership.reason || 'tab-membership-unverified' }
    }
    return { ...result, status: 'missing', reason: 'screen-target-missing' }
  }
  if (evidence.outcome === 'mismatch') return { ...result, status: 'misdisplay', reason: 'screen-mismatch' }
  const packaged = packageVerdict(event, screenExpected, context)
  if (packaged.status !== 'match') return { ...result, reason: packaged.reason }
  if (evidence.surface === 'expanded') {
    const membership = tabMembership(packaged.task, evidence.tab, event.package, evidence.group || expected.experience.group)
    if (membership.status !== 'match') return { ...result, reason: membership.reason }
  } else {
    if (!sameCounts(evidence.counts, event.package.views?.counts)) return { ...result, reason: 'screen-badge-count-mismatch' }
    const applied = receipts.filter(entry => entry.receipt.kind === 'delivery' && entry.receipt.outcome === 'applied'
      && entry.receipt.packageRevision === evidence.packageRevision && positive(entry.receipt.sampledAt)
      && inNativeWindow(window, entry.receipt.sampledAt) === 'inside'
      && !receiptVersion(entry.receipt, event, context) && !receiptClock(entry.receipt, event.package, expected.expectAt))
      .sort((left, right) => left.receipt.sampledAt - right.receipt.sampledAt)[0]
    if (!applied) return { ...result, reason: 'folded-application-unverified' }
    const from = Math.min(applied.receipt.sampledAt, evidence.observedAt)
    const through = Math.max(applied.receipt.sampledAt, latestAt)
    if (applied.receipt.sampledAt > evidence.observedAt
      && (applied.receipt.presentation !== 'folded'
        || surfaceVerdict(surfacePoints(receipts, packages, context), 'folded', from, through).status !== 'match')) {
      return { ...result, reason: 'surface-changed-or-unverified' }
    }
    if (context.incompleteReplay || context.openRevisionGap(events, manifest.hostGeneration,
      from, through + 1)) return { ...result, reason: 'folded-application-window-unverified' }
    if (receipts.some(entry => entry.receipt.kind === 'delivery' && entry.receipt.outcome === 'applied'
      && entry.receipt.packageRevision !== evidence.packageRevision && positive(entry.receipt.sampledAt)
      && entry.receipt.sampledAt >= from && entry.receipt.sampledAt <= through)) {
      return { ...result, reason: 'screen-package-superseded' }
    }
    result.appliedAt = applied.receipt.sampledAt
  }
  const lowerMs = Math.max(0, Math.max(result.appliedAt || 0, evidence.observedAt) - expected.expectAt - expected.expectAtPrecisionMs + 1)
  const upperMs = Math.max(result.appliedAt || 0, latestAt) - expected.expectAt
  return { ...result, status: 'pass', reason: 'screen-observation-declared',
    latencyMs: { lowerMs, upperMs }, firstCorrect: evidence.firstCorrect === true
      && positive(evidence.observationStartedAt) && evidence.observationStartedAt < expected.expectAt }
}

function attachScreenFrames(frames, evidence, manifest, expected, window, events, packages, receipts, allReceipts, context, expansions, blocked) {
  const candidates = evidence.filter(value => value.kind === 'first-frame'
    && ['inside', 'ambiguous'].includes(inNativeWindow(window, value.observedAt)))
  const ids = new Set([...frames.map(frame => frame.expansionId), ...candidates.map(value => value.expansionId)])
  return [...ids].sort((left, right) => left - right).map(expansionId => {
    const frame = frames.find(value => value.expansionId === expansionId) || {
      expansionId, status: 'pending', reason: 'screen-first-paint-unverified', observed: false, domObserved: false,
      domEvidence: 'dom', pageSample: { status: 'pending', reason: 'dom-first-frame-unavailable' },
      screen: { status: 'pending', reason: 'screen-first-paint-unverified' }
    }
    const matches = candidates.filter(value => value.expansionId === expansionId)
    if (!matches.length) return frame
    const screen = blocked ? { status: 'pending', reason: blocked }
      : matches.length > 1 ? { status: 'pending', reason: 'screen-first-frame-ambiguous' }
        : screenEvidenceVerdict(matches[0], manifest, expected, window, events, packages, receipts, allReceipts, context, expansions)
    return { ...frame, status: screen.status, reason: screen.reason, observed: true, screen }
  })
}

function checkOne(manifest, expected, events, packages, allReceipts, context) {
  const experience = expected.experience
  const window = nativeWindow(manifest, expected, context)
  const item = {
    id: expected.id, taskRef: expected.taskRef, memberRef: expected.memberRef, turnRef: expected.turnRef,
    kind: experience.kind, surface: experience.surface, windowGeneration: experience.windowGeneration, group: experience.group,
    nativeStart: { at: expected.expectAt, precisionMs: expected.expectAtPrecisionMs ?? null },
    status: 'pending', reason: 'evidence-unverified', observed: false, firstFrames: []
  }
  let blocked = !manifest.hostIdentity ? 'host-build-unverified'
    : ![1, 1000].includes(expected.expectAtPrecisionMs) ? 'native-start-precision-unverified'
    : !context.isReplay ? 'replay-required' : ''
  const ordered = packages.filter(event => positive(event.package.publishedAt))
    .sort((left, right) => left.package.publishedAt - right.package.publishedAt || left.sequence - right.sequence)
  const baseline = [...ordered].reverse().find(event => event.package.publishedAt < expected.expectAt)
  if (!baseline) blocked ||= 'capture-baseline-unverified'
  const capture = events.find(event => event.hostGeneration === manifest.hostGeneration && event.type === 'snapshot'
    && positive(event.experienceCaptureStartedAt) && event.experienceCaptureStartedAt <= expected.expectAt
    && (!baseline || event.sequence <= baseline.sequence))
  if (!capture) blocked ||= 'capture-start-unverified'
  const relevant = ordered.filter(event => inNativeWindow(window, event.package.publishedAt) === 'inside')
  const ambiguousPackages = ordered.filter(event => event.package.publishedAt >= expected.expectAt
    && inNativeWindow(window, event.package.publishedAt) === 'ambiguous')
  const receipts = allReceipts.filter(item => item.receipt.windowGeneration === experience.windowGeneration)
  const points = surfacePoints(receipts, packages, context)
  const expansions = manifest.transitions.filter(transition => transition.taskRef === expected.taskRef
    && transition.experience?.windowGeneration === experience.windowGeneration)
    .flatMap(transition => transition.experience.expansions || [])
  item.surfaceIntervals = surfaceIntervals(points, window)
  item.observed = relevant.length > 0 || receipts.some(entry => inNativeWindow(window, entry.receipt.sampledAt) === 'inside')
  item.stages = {}
  item.stages.received = stageReceipt(receipts, 'delivery', 'received', packages, context,
    expected.expectAt, expected.expectAtPrecisionMs, null, window)
  item.stages.applied = stageReceipt(receipts, 'delivery', 'applied', packages, context,
    expected.expectAt, expected.expectAtPrecisionMs, null, window)
  let firstMatching = null
  let firstPackage = null
  let unknownBefore = ambiguousPackages.some(event => !window.next || event.package.publishedAt < window.next.expectAt)
  let firstError = null
  const classified = new Map()
  for (const event of relevant) {
    const verdict = packageVerdict(event, expected, context)
    if (!firstMatching && verdict.status === 'match') firstMatching = event
    classified.set(event.package.packageRevision, verdict)
    if (verdict.status === 'pending' && !firstPackage) unknownBefore = true
    if (verdict.status === 'mismatch' && !firstError && !firstPackage) firstError = {
      stage: 'package', reason: verdict.reason, packageRevision: event.package.packageRevision,
      at: event.package.publishedAt, ...(verdict.differences ? { differences: verdict.differences } : {})
    }
    if (verdict.status === 'match' && !firstPackage) firstPackage = event
  }
  item.stages.firstMatchingPackage = firstMatching ? {
    scope: 'target', packageRevision: firstMatching.package.packageRevision, publishedAt: firstMatching.package.publishedAt,
    complete: firstMatching.package.complete === true,
    latencyMs: latency(expected.expectAt, expected.expectAtPrecisionMs, firstMatching.package.publishedAt)
  } : null
  if (firstPackage) {
    const pkg = firstPackage.package
    item.stages.firstCorrectPackage = { scope: 'target', packageRevision: pkg.packageRevision, publishedAt: pkg.publishedAt, complete: pkg.complete === true,
      latencyMs: latency(expected.expectAt, expected.expectAtPrecisionMs, pkg.publishedAt) }
  } else item.stages.firstCorrectPackage = null
  if (manifest.hotUpdate) {
    const evidence = firstPackage && typeof context.nativeEventEvidence === 'function'
      ? context.nativeEventEvidence(events, manifest.hostGeneration, expected, firstPackage) : null
    item.nativeEvent = evidence?.keys?.length ? { status: 'pass', reason: 'ok' }
      : { status: 'pending', reason: evidence?.reason || 'native-event-unverified' }
    if (item.nativeEvent.status === 'pending') blocked ||= item.nativeEvent.reason
  }
  Object.assign(item.stages, responseStages(events, manifest.hostGeneration, expected,
    firstPackage?.package.publishedAt || firstMatching?.package.publishedAt, window))
  if (firstPackage) {
    item.stages.correctPackageReceived = stageReceipt(receipts, 'delivery', 'received', packages, context,
      expected.expectAt, expected.expectAtPrecisionMs, firstPackage.package.packageRevision, window)
    item.stages.correctPackageApplied = stageReceipt(receipts, 'delivery', 'applied', packages, context,
      expected.expectAt, expected.expectAtPrecisionMs, firstPackage.package.packageRevision, window)
  }
  let firstVisible = null
  let firstCorrect = null
  let firstOtherVisible = null
  let firstOtherCorrect = null
  let receiptPending = ''
  let visibleError = null
  let badgeMemberMismatch = null
  const pendingVisibilityTimes = []
  const notePending = (reason, receipt) => {
    receiptPending ||= reason
    if (receipt.outcome !== 'hidden' && positive(receipt.sampledAt)) pendingVisibilityTimes.push(receipt.sampledAt)
  }
  for (const entry of receipts) {
    const receipt = entry.receipt
    const targetInFrame = receipt.kind === 'frame' && Array.isArray(receipt.rows)
      && receipt.rows.some(row => row?.taskRef === expected.taskRef)
    const relevantKind = receipt.kind === 'badges' || receipt.kind === 'row' && receipt.taskRef === expected.taskRef || targetInFrame
    if (!relevantKind) continue
    const surface = receipt.kind === 'badges' ? 'folded' : 'expanded'
    const bound = inNativeWindow(window, receipt.sampledAt)
    if (bound === 'before' || bound === 'after') continue
    if (bound !== 'inside') { notePending('native-boundary-unverified', receipt); continue }
    const event = findPackage(packages, receipt.packageRevision)
    if (!event) { notePending('package-missing', receipt); continue }
    const version = receiptVersion(receipt, event, context)
    if (version) { notePending(version, receipt); continue }
    const clock = receiptClock(receipt, event.package, expected.expectAt)
    if (clock) { notePending(clock, receipt); continue }
    if (receipt.kind === 'badges' && positive(receipt.expansionId)) {
      notePending('badge-expanded', receipt)
      continue
    }
    const definitions = surface === 'expanded'
      ? expansions.filter(expansion => expansion.expansionId === receipt.expansionId) : []
    if (definitions.length && (!definitions.some(expansion => expansionMatches(expected, expansion))
      || new Set(definitions.map(expansion => JSON.stringify(expansion))).size > 1)) {
      notePending('expansion-expectation-unverified', receipt)
      continue
    }
    const expansion = definitions[0]
    if (expansion?.tab && receipt.tab !== expansion.tab) {
      notePending('different-tab', receipt)
      continue
    }
    const group = expansion?.group || experience.group
    const receiptExpected = expectedForExpansion(expected, expansion)
    const surfaceCheck = surfaceVerdict(points, surface, receipt.sampledAt, receipt.sampledAt, receipt.expansionId, receipt.tab)
    if (surfaceCheck.status !== 'match') { notePending(surfaceCheck.reason, receipt); continue }
    if (['visible', 'mismatch'].includes(receipt.outcome)) {
      const visible = { surface, evidence: 'dom',
        packageRevision: receipt.packageRevision, sampledAt: receipt.sampledAt,
        latencyMs: latency(expected.expectAt, expected.expectAtPrecisionMs, receipt.sampledAt) }
      if (!firstVisible || receipt.sampledAt < firstVisible.sampledAt) firstVisible = visible
      if (surface !== experience.surface && (!firstOtherVisible || receipt.sampledAt < firstOtherVisible.sampledAt)) firstOtherVisible = visible
    }
    let presented
    if (receipt.kind === 'badges') presented = badgeVerdict(receipt, event, expected)
    else if (receipt.kind === 'row') presented = rowVerdict(receipt, event, receiptExpected, group)
    else {
      const frame = compareFrameRows(receipt, event, receiptExpected, group)
      presented = frame.status === 'pass' ? { status: 'match' }
        : frame.status === 'misdisplay' ? { status: 'mismatch', reason: frame.reason }
          : { status: 'pending', reason: frame.reason }
    }
    if (presented.status === 'mismatch' && !visibleError && !firstCorrect) visibleError = {
      stage: receipt.kind === 'badges' ? 'badges' : 'row', reason: presented.reason,
      packageRevision: receipt.packageRevision, at: receipt.sampledAt,
      ...(presented.differences ? { differences: presented.differences } : {})
    }
    if (presented.reason === 'badge-members-mismatch' && !badgeMemberMismatch) {
      badgeMemberMismatch = { packageRevision: receipt.packageRevision, at: receipt.sampledAt, differences: presented.differences }
    }
    if (presented.status === 'pending') { notePending(presented.reason, receipt); continue }
    const packaged = expansion ? packageVerdict(event, receiptExpected, context)
      : classified.get(receipt.packageRevision) || packageVerdict(event, expected, context)
    if (inNativeWindow(window, event.package.publishedAt) !== 'inside') {
      if (event.package.publishedAt < expected.expectAt && ['mismatch', 'absent'].includes(packaged.status)
        && presented.status === 'match' && !visibleError && !firstCorrect) {
        visibleError = { stage: receipt.kind === 'badges' ? 'badges' : 'row', reason: packaged.reason,
          packageRevision: receipt.packageRevision, at: receipt.sampledAt }
      } else if (packaged.status === 'pending' || packaged.status === 'match') {
        notePending('package-native-boundary-unverified', receipt)
      }
      continue
    }
    if (packaged.status !== 'match' || presented.status !== 'match') continue
    let applied = null
    if (surface === 'folded') {
      const candidates = receipts.filter(value => value.receipt.kind === 'delivery' && value.receipt.outcome === 'applied'
        && value.receipt.packageRevision === receipt.packageRevision
        && inNativeWindow(window, value.receipt.sampledAt) === 'inside'
        && !receiptVersion(value.receipt, event, context) && !receiptClock(value.receipt, event.package, expected.expectAt))
        .sort((left, right) => left.receipt.sampledAt - right.receipt.sampledAt)
      for (const candidate of candidates) {
        const appliedAt = candidate.receipt.sampledAt
        const correctAt = Math.max(appliedAt, receipt.sampledAt)
        if (inNativeWindow(window, correctAt) !== 'inside') continue
        if (appliedAt > receipt.sampledAt
          && surfaceVerdict(points, 'folded', receipt.sampledAt, appliedAt).status !== 'match') continue
        const superseded = receipts.some(other => other.receipt.kind === 'delivery' && other.receipt.outcome === 'applied'
          && other.receipt.packageRevision !== receipt.packageRevision && positive(other.receipt.sampledAt)
          && other.receipt.sampledAt >= Math.min(receipt.sampledAt, appliedAt) && other.receipt.sampledAt <= correctAt)
        if (superseded) continue
        applied = { sampledAt: appliedAt, receiptSequence: candidate.receiptSequence ?? candidate.sequence }
        break
      }
      if (!applied) { notePending('folded-application-unverified', receipt); continue }
    }
    const correctAt = Math.max(receipt.sampledAt, applied?.sampledAt || 0)
    const candidate = { surface, evidence: 'dom',
      packageRevision: receipt.packageRevision, publishedAt: event.package.publishedAt,
      sampledAt: receipt.sampledAt, observedAt: receipt.observedAt, complete: event.package.complete === true,
      correctAt, ...(applied ? { appliedAt: applied.sampledAt } : {}),
      latencyMs: latency(expected.expectAt, expected.expectAtPrecisionMs, correctAt) }
    if (!firstCorrect || correctAt < firstCorrect.correctAt) firstCorrect = { ...candidate, entry, event, applied }
    if (surface !== experience.surface && (!firstOtherCorrect || correctAt < firstOtherCorrect.correctAt)) firstOtherCorrect = candidate
  }
  item.stages.firstDomVisible = firstVisible
  item.stages.firstCorrectDom = firstCorrect ? {
    surface: firstCorrect.surface, evidence: firstCorrect.evidence,
    packageRevision: firstCorrect.packageRevision, publishedAt: firstCorrect.publishedAt,
    sampledAt: firstCorrect.sampledAt, observedAt: firstCorrect.observedAt, complete: firstCorrect.complete,
    correctAt: firstCorrect.correctAt, ...(firstCorrect.applied ? { appliedAt: firstCorrect.applied.sampledAt } : {}),
    latencyMs: firstCorrect.latencyMs
  } : null
  item.stages.otherSurfaceDomVisible = firstOtherVisible
  item.stages.otherSurfaceCorrectDom = firstOtherCorrect
  if (firstError || visibleError) item.firstDomError = [firstError, visibleError].filter(Boolean).sort((left, right) => left.at - right.at)[0]
  if (badgeMemberMismatch) item.badgeMemberMismatch = badgeMemberMismatch
  let domFrames = firstFrameResults(expected, window, manifest, receipts, allReceipts, packages, events, context, baseline, capture, points)
  if (blocked) {
    domFrames = domFrames.map(frame => ({ ...frame, pageSample: { status: 'pending', reason: blocked } }))
  }
  const screenInput = screenEvidenceFor(manifest, expected)
  const screenObservations = screenInput.filter(evidence => ['inside', 'ambiguous'].includes(inNativeWindow(window, evidence.observedAt)))
    .map(evidence => blocked ? { status: 'pending', reason: blocked, evidenceRef: evidence.evidenceRef,
      source: evidence.source, kind: evidence.kind, surface: evidence.surface, observedAt: evidence.observedAt }
      : screenEvidenceVerdict(evidence, manifest, expected, window, events, packages, receipts, allReceipts, context, expansions))
  item.screenObservations = screenObservations
  item.firstFrames = attachScreenFrames(domFrames, screenInput, manifest, expected, window,
    events, packages, receipts, allReceipts, context, expansions, blocked)
  const screenErrors = screenObservations.filter(observation => ['misdisplay', 'missing'].includes(observation.status))
  const correctScreen = screenObservations.filter(observation => observation.status === 'pass')
    .sort((left, right) => left.latencyMs.upperMs - right.latencyMs.upperMs)[0] || null
  const timing = correctScreen ? timeVerdict(correctScreen.latencyMs)
    : { status: 'pending', reason: screenObservations[0]?.reason || 'screen-visibility-unverified' }
  if (timing.status === 'timeout' && !correctScreen?.firstCorrect) {
    timing.status = 'pending'
    timing.reason = 'first-correct-screen-time-unverified'
  }
  item.stages.correctScreenObservation = correctScreen
  item.stages.firstCorrectVisible = correctScreen?.firstCorrect ? correctScreen : null
  if (screenErrors.length) item.screenError = screenErrors[0]
  item.misdisplay = screenErrors.length > 0
  item.continuity = blocked ? { status: 'pending', reason: blocked }
    : continuityResult(manifest, expected, window, events, ordered, receipts, context, firstPackage)
  let dom = { status: 'pending', reason: blocked || 'correct-dom-unverified' }
  if (!blocked && firstPackage && firstCorrect) {
    const through = Math.max(firstCorrect.entry.receiptSequence ?? firstCorrect.entry.sequence,
      firstCorrect.applied?.receiptSequence || 0)
    const gap = context.openRevisionGap(events, manifest.hostGeneration, expected.expectAt, firstPackage.package.publishedAt + 1)
    if (unknownBefore || gap) dom = { status: 'pending', reason: unknownBefore ? 'earlier-package-unverified' : 'package-gap' }
    else if (pendingVisibilityTimes.some(at => at < firstCorrect.correctAt)) dom = { status: 'pending', reason: 'earlier-dom-unverified' }
    else if (context.disconnectAfter !== null && baseline.sequence <= context.disconnectAfter && context.disconnectAfter < through) {
      dom = { status: 'pending', reason: 'capture-disconnected' }
    } else if (captureGap(events, manifest.hostGeneration, baseline.sequence, through)) dom = { status: 'pending', reason: 'capture-gap' }
    else if (windowChanged(events, allReceipts, manifest.hostGeneration, experience.windowGeneration,
      expected.expectAt, baseline.sequence, through)) dom = { status: 'pending', reason: 'window-changed' }
    else dom = timeVerdict(firstCorrect.latencyMs)
  } else if (!blocked && !firstPackage) {
    const deadline = expected.expectAt + expected.expectAtPrecisionMs - 1 + LIMIT_MS
    const last = [...relevant].reverse().find(event => event.package.publishedAt > deadline && event.package.complete === true)
    const continuous = last && !unknownBefore && !context.incompleteReplay
      && !captureGap(events, manifest.hostGeneration, baseline.sequence, last.sequence)
      && !context.openRevisionGap(events, manifest.hostGeneration, expected.expectAt, last.package.publishedAt + 1)
    if (continuous && !last.package.tasks.some(task => task?.taskRef === expected.taskRef)) dom = { status: 'missing', reason: 'target-missing' }
    else if (continuous && firstError) dom = { status: 'mismatch', reason: firstError.reason }
    else dom = { status: 'pending', reason: firstError?.reason || 'correct-package-unverified' }
  } else if (!blocked && !firstCorrect) {
    dom = { status: 'pending', reason: receiptPending || 'correct-dom-unverified' }
  }
  item.dom = { ...dom, evidence: 'dom' }
  item.coverage = {
    target: firstPackage && !blocked ? { status: 'pass', reason: 'ok' } : { status: 'pending', reason: blocked || 'target-unverified' },
    dom: firstCorrect && !blocked ? { status: 'pass', reason: 'dom-sample', surface: firstCorrect.surface }
      : { status: 'pending', reason: blocked || receiptPending || 'correct-dom-unverified' },
    visibility: correctScreen && !blocked ? { status: 'pass', reason: 'screen-observation-declared', surface: correctScreen.surface }
      : { status: 'pending', reason: blocked || 'screen-visibility-unverified' },
    global: !blocked && relevant.length && relevant.every(event => event.package.complete === true) && !context.incompleteReplay
      ? { status: 'pass', reason: 'ok' } : { status: 'pending', reason: 'global-coverage-unverified' },
    subscription: subscriptionCoverage(manifest, context)
  }
  return { ...item, ...(blocked ? { status: 'pending', reason: blocked } : timing) }
}

export function checkExperience(manifest, events, context) {
  const packages = context.snapshotsOf(events, manifest.hostGeneration)
  const receipts = uniqueReceipts(events, manifest.hostGeneration, context)
  const seen = new Map()
  const items = []
  for (const expected of manifest.transitions) {
    if (!expected.experience) continue
    const identity = sampleIdentity(expected)
    const transitionResult = context.transitionResults?.items?.find(item => item.id === expected.id)
    if (transitionResult?.status === 'duplicate' || seen.has(identity)) {
      items.push({ id: expected.id, taskRef: expected.taskRef, kind: expected.experience.kind,
        surface: expected.experience.surface, windowGeneration: expected.experience.windowGeneration,
        status: 'duplicate', reason: 'same-native-event', ...(seen.has(identity) ? { duplicateOf: seen.get(identity) } : {}) })
      continue
    }
    seen.set(identity, expected.id)
    items.push(checkOne(manifest, expected, events, packages, receipts, context))
  }
  const frames = items.flatMap(item => item.firstFrames || [])
  const failure = items.find(item => ['timeout', 'missing', 'mismatch', 'misdisplay'].includes(item.status))
    || items.find(item => item.continuity?.status === 'fail')?.continuity
    || frames.find(frame => ['missing', 'misdisplay'].includes(frame.status))
    || items.find(item => item.screenError)?.screenError
    || items.find(item => item.coverage?.subscription.status === 'fail')?.coverage.subscription
  const pending = items.find(item => item.status === 'pending')
    || items.find(item => item.continuity?.status === 'pending')?.continuity
    || items.find(item => item.coverage?.global.status === 'pending')?.coverage.global
    || frames.find(frame => frame.status === 'pending')
    || items.find(item => item.coverage?.subscription.status === 'pending')?.coverage.subscription
  return { status: failure ? 'fail' : pending ? 'pending' : 'pass', reason: failure?.reason || pending?.reason || 'ok',
    limitMs: LIMIT_MS, ...summarize(items), items }
}
