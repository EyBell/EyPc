'use strict'

const SYNC_STAGES = new Set([
  'stream-received', 'stream-rejected', 'stream-held', 'inventory-targeted-read', 'inventory-admitted', 'stream-replayed',
  'owner-queued', 'owner-requested', 'owner-resolved', 'turn-notification',
  'native-unread', 'side-terminal-read', 'cold-rollout', 'context-compaction', 'package-published'
])
const SYNC_OUTCOMES = new Set([
  'snapshot', 'patches', 'held', 'admitted', 'replayed', 'queued', 'requested',
  'targeted', 'discarded', 'expired', 'duplicate', 'unavailable', 'started', 'completed',
  'unread', 'read', 'published'
])
const SYNC_PHASES = new Set([
  'unknown', 'running', 'inProgress', 'waiting-input', 'waiting-approval',
  'completed', 'interrupted', 'failed', 'stopped'
])
const SYNC_TARGET_LIMIT = 256
const SYNC_WINDOW_MS = 120_000
const SIDE_TERMINAL_REASONS = new Set([
  'rpc-unavailable', 'metadata-mismatch', 'rollout-unavailable', 'context-changed', 'turn-unverified', 'pending-decision', 'empty-turn-history'
])
const OWNER_RESOLUTION_REASONS = new Set([
  'queue-deadline', 'response-deadline', 'background-backoff', 'connection-changed', 'target-changed',
  'stream-current', 'superseded', 'send-unavailable', 'owner-unavailable', 'invalid-response'
])
const TARGETED_READ_REASONS = new Set([
  'queue-deadline', 'registry-unavailable', 'registry-drift',
  'rollout-unavailable', 'member-changed', 'turn-superseded', 'send-unavailable',
  'read-unavailable', 'project-unverified'
])

function codexTargetedReadReason(reason) {
  return TARGETED_READ_REASONS.has(reason) ? reason : ''
}
const STREAM_PARTIAL_REASONS = new Set([
  'request-unsupported', 'runtime-flag-unsupported', 'request-and-runtime-unsupported'
])
const STREAM_RECOVERY_REASONS = new Set([
  'version-invalid', 'change-invalid', 'revision-invalid', 'snapshot-invalid', 'runtime-invalid',
  'requests-missing', 'request-invalid', 'turns-invalid', 'history-invalid', 'unread-invalid',
  'side-invalid', 'ephemeral-invalid', 'goal-invalid', 'owner-mismatch', 'shadow-missing', 'revision-gap',
  'patches-invalid', 'patch-invalid', 'patch-value-invalid', 'waiting-isolation-unavailable',
  'snapshot-unparsed', 'candidate-unavailable', 'patch-unparsed'
])

function codexDesktopAdmissionReason(stage, reason) {
  if (stage === 'stream-received' && STREAM_PARTIAL_REASONS.has(reason)
    || stage === 'stream-rejected' && STREAM_RECOVERY_REASONS.has(reason)) return reason
  return ''
}

function createCodexRuntimeDiagnostics(dependencies) {
  const { runtimeDiagnostics, startCodexServer, sendCodexRpc, process } = dependencies
  const errorNames = ['Error', 'TypeError', 'ReferenceError', 'SyntaxError', 'RangeError']
  const nativeCodes = ['ENOENT', 'EACCES', 'EPERM', 'EINVAL', 'ENOTDIR', 'ELOOP', 'ENOEXEC', 'OTHER']
  const sources = ['manual', 'configured', 'volta', 'npm-global', 'local', 'homebrew', 'nvm', 'path', 'unknown']
  const launchFailures = new WeakMap()
  const snapshotFailures = new WeakMap()
  const stateEvidenceSignatures = new Map()
  const syncTargets = new Map()
  const now = dependencies.now || Date.now

  function syncStage(taskRef, stage, details = {}) {
    if (!/^h:[0-9a-f]{16}$/.test(taskRef) || !SYNC_STAGES.has(stage)
      || !SYNC_OUTCOMES.has(details.outcome)) return
    const observedAt = now()
    const number = (value) => Number.isSafeInteger(value) && value > 0 ? value : 0
    const turnStartedAt = number(details.turnStartedAt)
    const receivedAt = number(details.receivedAt)
    const targetedRead = stage === 'inventory-targeted-read'
    const queuedAt = targetedRead ? number(details.queuedAt) : 0
    const requestedAt = targetedRead ? number(details.requestedAt) : 0
    const phase = SYNC_PHASES.has(details.phase) ? details.phase : 'unknown'
    const memberRef = /^h:[0-9a-f]{16}$/.test(details.memberRef) ? details.memberRef : ''
    const admissionReason = codexDesktopAdmissionReason(stage, details.reason)
    const allowedReasons = stage === 'owner-resolved' ? OWNER_RESOLUTION_REASONS
      : stage === 'side-terminal-read' ? SIDE_TERMINAL_REASONS : null
    const reason = targetedRead ? codexTargetedReadReason(details.reason)
      : admissionReason || (allowedReasons?.has(details.reason) ? details.reason : '')
    const ownerStage = stage.startsWith('owner-')
    const priority = ownerStage && ['targeted', 'background'].includes(details.priority) ? details.priority : ''
    let target = syncTargets.get(taskRef)
    if (!target || observedAt - target.startedAt >= SYNC_WINDOW_MS) {
      target = { startedAt: observedAt, stages: new Map() }
    }
    const key = `${ownerStage ? 'owner' : stage}:${memberRef}`
    const state = stage === 'stream-received' ? phase : `${details.outcome}:${phase}`
    const signature = `${stage}:${state}:${turnStartedAt}:${reason}:${priority}:${queuedAt}:${requestedAt}`
    if (target.stages.get(key) === signature) return
    target.stages.set(key, signature)
    while (target.stages.size > 32) target.stages.delete(target.stages.keys().next().value)
    syncTargets.delete(taskRef)
    syncTargets.set(taskRef, target)
    while (syncTargets.size > SYNC_TARGET_LIMIT) syncTargets.delete(syncTargets.keys().next().value)
    const event = {
      level: 'info', scope: 'task-evidence', event: 'codex-task-sync',
      provider: 'codex', taskRef, outcome: details.outcome,
      ...(targetedRead && Number.isFinite(details.durationMs) && details.durationMs >= 0
        ? { durationMs: details.durationMs } : {}),
      details: {
        stage, phase, turnStartedAt, ...(memberRef ? { memberRef } : {}), ...(reason ? { reason } : {}),
        ...(priority ? { priority } : {}),
        ...(receivedAt && receivedAt <= observedAt ? { receivedAt } : {}),
        ...(queuedAt ? { queuedAt } : {}), ...(requestedAt ? { requestedAt } : {}),
        streamRevision: number(details.streamRevision), packageRevision: number(details.packageRevision)
      }
    }
    runtimeDiagnostics.record(event)
    if (admissionReason) dependencies.recordStreamAdmission?.(event)
  }

  function stateEvidence(event, taskRef, details) {
    if (!['branch-activity-evidence', 'member-unread-eligibility'].includes(event)) return
    const key = `${event}:${taskRef}`
    const signature = JSON.stringify(details)
    if (stateEvidenceSignatures.get(key) === signature) return
    stateEvidenceSignatures.delete(key)
    stateEvidenceSignatures.set(key, signature)
    while (stateEvidenceSignatures.size > 8000) stateEvidenceSignatures.delete(stateEvidenceSignatures.keys().next().value)
    runtimeDiagnostics.record({
      level: 'info', scope: 'task-evidence', event,
      outcome: event === 'branch-activity-evidence' ? 'observed'
        : details.unreadKnown ? details.unread ? 'unread' : 'read' : 'unknown',
      provider: 'codex', taskRef, details
    })
  }

  function safeDiagnostic(value) {
    if (!value || typeof value !== 'object' || !['local-state', 'app-server', 'task-projection'].includes(value.stage)) return null
    const fields = ['local-projects', 'thread-project-assignments', 'project-order', 'pinned-project-ids',
      'selected-project', 'pinned-thread-ids', 'projectless-thread-ids']
    return {
      stage: value.stage,
      category: ['invalid-data', 'read-failed', 'request-failed', 'projection-failed'].includes(value.category)
        ? value.category : value.stage === 'local-state' ? 'read-failed' : value.stage === 'app-server' ? 'request-failed' : 'projection-failed',
      ...(fields.includes(value.field) ? { field: value.field } : {}),
      ...(['primary', 'backup'].includes(value.source) ? { source: value.source } : {})
    }
  }

  function diagnosticFor(error) {
    return error && typeof error === 'object'
      ? snapshotFailures.get(error) || safeDiagnostic(error.codexDiagnostic) || safeDiagnostic(error.diagnostic)
      : null
  }

  function captureFailure(error, context) {
    const failure = error && typeof error === 'object' ? error : new Error('Codex read failed')
    const diagnostic = safeDiagnostic({ ...context, ...diagnosticFor(failure) })
    if (diagnostic) snapshotFailures.set(failure, diagnostic)
    return failure
  }

  function captureLaunch(error, plan) {
    if (!error || typeof error !== 'object' || launchFailures.has(error)) return
    const diagnostic = plan?.launchDiagnostic || {}
    const counts = ['checked', 'missing', 'inaccessible', 'nonFile', 'nonExecutable', 'available', 'unusable',
      'relative', 'unverified', 'failed', 'native', 'javascript', 'shim', 'nodeMissing', 'entryMissing', 'inspectionFailed']
    launchFailures.set(error, {
      launch: {
        mode: ['manual', 'automatic'].includes(plan?.launchMode) ? plan.launchMode : 'unknown',
        source: sources.includes(plan?.source) ? plan.source : 'unknown',
        detected: plan?.detected === true, invalid: plan?.invalid === true,
        manualState: ['valid', 'invalid', 'not-configured'].includes(plan?.manualLaunchPathState) ? plan.manualLaunchPathState : 'unknown',
        kind: ['native', 'javascript', 'shim', 'path-lookup'].includes(diagnostic.kind) ? diagnostic.kind : 'unknown',
        resolution: ['direct', 'unresolved', 'bundled-native', 'javascript-node', 'node-missing', 'entry-missing', 'inspection-failed'].includes(diagnostic.resolution) ? diagnostic.resolution : 'unknown',
        nativeCode: nativeCodes.includes(diagnostic.nativeCode) ? diagnostic.nativeCode : '',
        searchState: Array.isArray(plan?.launchSearch) ? 'observed' : 'unavailable',
        desktop: {
          state: ['not-queried', 'unsupported', 'queried', 'failed', 'timeout', 'invalid-output'].includes(plan?.desktopSearch?.state) ? plan.desktopSearch.state : 'unknown',
          packages: Number.isSafeInteger(plan?.desktopSearch?.packages) && plan.desktopSearch.packages >= 0 ? Math.min(plan.desktopSearch.packages, 4) : 0,
          nativeCode: ['ENOENT', 'EACCES', 'EPERM', 'ETIMEDOUT', 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', 'OTHER'].includes(plan?.desktopSearch?.nativeCode) ? plan.desktopSearch.nativeCode : '',
          errorCategory: ['PermissionDenied', 'SecurityError', 'ResourceUnavailable', 'NotImplemented', 'ObjectNotFound', 'OperationStopped', 'NotSpecified', 'Other'].includes(plan?.desktopSearch?.errorCategory) ? plan.desktopSearch.errorCategory : '',
          hresult: Number.isInteger(plan?.desktopSearch?.hresult) && Math.abs(plan.desktopSearch.hresult) <= 0xffffffff ? plan.desktopSearch.hresult : null
        },
        candidates: (Array.isArray(plan?.launchCandidates) ? plan.launchCandidates : []).slice(0, 8).map((candidate) => ({
          source: sources.includes(candidate?.source) ? candidate.source : 'unknown',
          state: ['available', 'unusable'].includes(candidate?.state) ? candidate.state : 'unknown'
        }))
      },
      search: (Array.isArray(plan?.launchSearch) ? plan.launchSearch : []).slice(0, 9).map((entry) => ({
        source: sources.includes(entry?.source) ? entry.source : 'unknown',
        ...Object.fromEntries(counts.map((key) => [key, Number.isSafeInteger(entry?.[key]) && entry[key] >= 0 ? entry[key] : 0])),
        nativeCode: nativeCodes.includes(entry?.nativeCode) ? entry.nativeCode : ''
      }))
    })
  }

  function errorResult(error) {
    const diagnostic = diagnosticFor(error)
    const sourceCode = error && typeof error === 'object' ? String(error.code || '') : ''
    if (sourceCode === 'inventory-superseded') {
      return { ok: false, error: { code: 'unavailable', message: 'Codex 任务来源已变化，本次读取已作废' }, receivedAt: Date.now() }
    }
    const code = sourceCode === 'ETIMEDOUT' || sourceCode === 'timeout'
      ? 'timeout'
      : ['not-authenticated', 'runtime-unavailable', 'process-exited', 'protocol-error'].includes(sourceCode)
        ? sourceCode : 'unavailable'
    const messages = {
      timeout: 'Codex App Server 响应超时',
      'not-authenticated': 'Codex 尚未登录或登录已失效',
      'runtime-unavailable': 'Codex CLI 不可用，请检查可执行文件位置或运行日志',
      'process-exited': 'Codex App Server 已退出',
      'protocol-error': 'Codex App Server 返回了不兼容的数据',
      unavailable: '未找到可用的 Codex CLI'
    }
    const message = diagnostic?.stage === 'local-state' ? 'Codex 本地状态读取或解析失败'
      : diagnostic?.stage === 'task-projection' ? 'Codex 任务投影失败'
        : diagnostic?.stage === 'app-server' && code === 'unavailable' ? 'Codex App Server 请求失败' : messages[code]
    return { ok: false, error: { code, message, ...(diagnostic ? { diagnostic } : {}) }, receivedAt: Date.now() }
  }

  function errorDetails(error) {
    return {
      failure: errorResult(error).error.code,
      errorName: errorNames.includes(error?.name) ? error.name : 'Error',
      nativeCode: nativeCodes.includes(error?.code) ? error.code : '',
      phase: ['startup', 'thread-list'].includes(error?.diagnosticPhase) ? error.diagnosticPhase : 'inventory',
      rpcCode: Number.isInteger(error?.rpcCode) ? error.rpcCode : null,
      rpcReason: ['thread-already-active', 'model-provider-mismatch', 'method-unavailable', 'invalid-params', 'request-rejected'].includes(error?.rpcReason)
        ? error.rpcReason : '',
      ...(diagnosticFor(error) ? { diagnostic: diagnosticFor(error) } : {})
    }
  }

  function rpcFailure(value) {
    const rpcCode = Number.isInteger(value?.code) ? value.code : null
    const text = typeof value?.message === 'string' ? value.message.slice(0, 4096) : ''
    const rpcReason = rpcCode === -32600 && /thread\b[^\n]*\balready active\b/i.test(text)
      ? 'thread-already-active'
      : value?.data?.type === 'modelProviderMismatch' ? 'model-provider-mismatch'
        : rpcCode === -32601 ? 'method-unavailable'
          : rpcCode === -32602 ? 'invalid-params' : 'request-rejected'
    return { rpcCode, rpcReason }
  }

  function snapshotFailure(error) {
    if (error?.code === 'inventory-superseded') {
      runtimeDiagnostics.record({
        level: 'info', scope: 'task-recovery', event: 'codex-snapshot-read', outcome: 'superseded', provider: 'codex'
      })
      return errorResult(error)
    }
    const failure = captureFailure(error, { stage: 'task-projection', category: 'projection-failed' })
    runtimeDiagnostics.record({
      level: 'error', scope: 'task-recovery', event: 'codex-snapshot-read', outcome: 'failed',
      details: errorDetails(failure)
    })
    return errorResult(failure)
  }

  function preflightRead(result) {
    if (result?.ok && Array.isArray(result.value?.threads) && result.value.completeness === 'verified') {
      return { provider: 'codex', status: result.value.inventoryDegraded === true ? 'degraded' : 'ready', value: result.value }
    }
    if (result?.ok && Array.isArray(result.value?.threads) && result.value.completeness === 'partial') {
      return { provider: 'codex', status: 'degraded', value: result.value }
    }
    const diagnostic = diagnosticFor(result?.error)
      || safeDiagnostic({ stage: 'task-projection', category: 'invalid-data' })
    return { provider: 'codex', status: 'unavailable', errorCode: 'codex-task-preflight-failed', diagnostic }
  }

  function coldPreflight(input, error) {
    const providers = ['codex', 'claude', 'cursor', 'orca']
    const enabled = providers.filter((provider) => input.providers?.[provider] === true)
    const health = (provider) => ['ready', 'degraded', 'unavailable', 'disabled'].includes(input.providerHealth?.[provider]?.status)
      ? input.providerHealth[provider].status : 'unavailable'
    const diagnostic = error ? diagnosticFor(captureFailure(error, { stage: 'task-projection', category: 'projection-failed' })) : null
    const usable = enabled.some((provider) => ['ready', 'degraded'].includes(health(provider))
      && input.rows.some((row) => row.provider === provider && row.projection !== 'failed'))
    const outcome = !usable ? 'failed'
      : enabled.every((provider) => health(provider) === 'ready'
        && input.rows.some((row) => row.provider === provider && row.projection === 'completed')) ? 'accepted' : 'degraded'
    runtimeDiagnostics.record({
      level: outcome === 'failed' ? 'error' : 'info', scope: 'task-recovery', event: 'cold-preflight-v7', outcome,
      durationMs: Math.max(0, Date.now() - input.startedAt), slowMs: 500, count: input.taskCount,
      details: {
        providers: Object.fromEntries(providers.map((provider) => [provider, enabled.includes(provider)])),
        sourceGenerations: input.sourceGenerations, sourceLaneGenerations: input.sourceLaneGenerations, taskCount: input.taskCount,
        ...(diagnostic ? { diagnostic } : {}),
        providerResults: Object.fromEntries(enabled.map((provider) => {
          const result = input.rows.find((row) => row.provider === provider)
          const projection = ['completed', 'failed'].includes(result?.projection) ? result.projection : 'not-run'
          const failure = safeDiagnostic(result?.diagnostic)
          return [provider, {
            health: health(provider), projection,
            empty: projection === 'completed' && health(provider) === 'ready'
              ? result.taskCount === 0 ? 'healthy-empty' : 'nonempty' : 'not-evaluated',
            ...(failure ? { diagnostic: failure } : {})
          }]
        }))
      }
    })
  }

  function inventoryFailure(error, reason, forceTasksOnly) {
    const details = errorDetails(error)
    const captured = error && typeof error === 'object' ? launchFailures.get(error) : null
    runtimeDiagnostics.record({
      level: 'error', scope: 'task-recovery', event: 'codex-inventory-membership',
      outcome: 'failed', code: 'provider-read-failed', cache: 'provider-direct',
      details: { reason, forceTasksOnly, ...details, launch: captured?.launch || null, search: captured?.search || [],
        modules: typeof dependencies.modules === 'function' ? dependencies.modules() : [] }
    })
  }

  function processEnd(reason, error, startupHint) {
    if (process.platform !== 'win32') return
    runtimeDiagnostics.record({
      level: 'info', scope: 'task-recovery', event: 'codex-process-end', outcome: 'exited',
      details: {
        ...errorDetails(error),
        nativeCode: nativeCodes.includes(reason?.code) ? reason.code : '',
        exitCode: Number.isInteger(reason?.exitCode) ? reason.exitCode : null,
        startupHint: startupHint === 'node-not-found' ? 'node-not-found' : ''
      }
    })
  }

  function startup(plan, outcome, error) {
    const attempt = {}
    captureLaunch(attempt, plan)
    const version = (value) => typeof value === 'string' && /^[\w.+-]{1,64}$/.test(value) ? value : ''
    runtimeDiagnostics.record({
      level: outcome === 'failed' ? 'error' : 'info', scope: 'task-recovery', event: 'codex-startup',
      outcome: ['spawn-requested', 'initialized', 'failed'].includes(outcome) ? outcome : 'unknown',
      details: { ...launchFailures.get(attempt), ...(error ? errorDetails(error) : {}), phase: 'startup',
        modules: typeof dependencies.modules === 'function' ? dependencies.modules() : [],
        host: { platform: ['win32', 'darwin', 'linux'].includes(process.platform) ? process.platform : 'unknown',
          node: version(process.versions?.node), electron: version(process.versions?.electron) } }
    })
  }

  // During an inventory wave several independent workers call start with
  // the exact same live server. Share only a successful launch check for one
  // projection slice. The weak key is the scan, never a thread or response.
  const checkedLaunch = new WeakMap()
  async function request(method, params, timeoutMs, isCurrent, observation) {
    let phase = 'startup'
    try {
      const scope = observation?.coldScope
      const ready = scope && typeof scope === 'object' && typeof isCurrent === 'function'
        && typeof observation.coldCurrent === 'function'
        && (method === 'thread/turns/list' || method === 'thread/goal/get')
        && dependencies.inventoryReady?.()
      const cached = ready && checkedLaunch.get(scope)
      const at = ready && now()
      const reuse = cached && cached.ready === ready && at >= cached.at && at - cached.at < 16
      if (reuse) await ready
      else {
        if (cached) checkedLaunch.delete(scope)
        await startCodexServer()
      }
      if (isCurrent?.() === false || (ready && dependencies.inventoryReady() !== ready)) return null
      if (ready && !reuse) checkedLaunch.set(scope, { ready, at })
      phase = 'thread-list'
      return await sendCodexRpc(method, params, timeoutMs, observation, isCurrent)
    } catch (error) {
      const failure = captureFailure(error, { stage: 'app-server', category: 'request-failed' })
      if (['thread/resume', 'turn/start', 'thread/goal/set'].includes(method)) {
        runtimeDiagnostics.record({
          level: 'info', scope: 'task-action', event: 'codex-action-rpc', outcome: 'failed',
          details: { method, ...errorDetails(failure) }
        })
      }
      if (method === 'thread/list') {
        try { failure.diagnosticPhase = phase } catch {}
      }
      throw failure
    }
  }

  return { errorResult, captureFailure, snapshotFailure, preflightRead, coldPreflight, captureLaunch, inventoryFailure, processEnd, startup, request, rpcFailure,
    stateEvidence, syncStage, resetStateEvidence: () => {
      stateEvidenceSignatures.clear()
      syncTargets.clear()
    } }
}

module.exports = { createCodexRuntimeDiagnostics, codexDesktopAdmissionReason, codexTargetedReadReason }
