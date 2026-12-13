const { Buffer } = require('node:buffer')
const { execFile, execFileSync, spawn } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
let https = null
try { https = require('node:https') } catch { /* older constrained preload harness: quota fallback stays unavailable */ }

const RUNTIME_IDENTITY_REVISION = 'runtime-identity-v2'
let runtimeIdentityArtifact = null
let runtimeIdentityLoadError = ''
let runtimeIdentityCompatible = false
let runtimeIdentityDiagnosticFingerprint = ''
let mainRuntimeWindowGeneration = 0
let companionTaskStateBridge = null
try {
  runtimeIdentityArtifact = require('./runtime-identity.cjs')
} catch (error) {
  runtimeIdentityLoadError = String(error && error.message || error || 'runtime identity unavailable')
}
const freezeTrace = (() => {
  try {
    const trace = require('./freeze-trace.cjs').trace
    if (process.type === 'renderer' && globalThis.utools) trace.start({ enabled: process.env.EYPC_FREEZE_TRACE !== '0', identity: runtimeIdentityArtifact?.hostAssetId })
    return trace
  } catch { return { begin: () => null, end: () => {} } }
})()
const preloadFreezeSpan = freezeTrace.begin('main.preload-initialize')

let childEnvelopeContractsV7 = null
try { childEnvelopeContractsV7 = require('./companion/contracts-v7.cjs') } catch {}
// Companion dbStorage side-state lives in its own module. The require is
// tolerant because this entry is also loaded inside VM sandboxes that provide
// only a minimal `require`; when the module is absent the fallback reports
// storage as not ready, which the existing Kernel activation gate already
// refuses to run on, rather than pretending the writes landed.
let createCompanionPersistedSideState = null
try { ({ createCompanionPersistedSideState } = require('./companion/persisted-side-state.cjs')) } catch {}
const companionPersistedSideState = typeof createCompanionPersistedSideState === 'function'
  ? createCompanionPersistedSideState({
      record: (value) => codexRecord(value),
      revisions: () => companionV7Revisions,
      storage: () => globalThis.utools?.dbStorage
    })
  : {
      planPauseStorageReady: () => false,
      readCompanionPlanPauseReceipts: () => [],
      persistCompanionPlanPause: () => false,
      readCompanionInteractionIdentitySalt: () => null,
      readCompanionInteractionTombstones: () => [],
      persistCompanionInteractionTombstones: () => false
    }
const {
  readCompanionPlanPauseReceipts,
  persistCompanionPlanPause,
  readCompanionInteractionIdentitySalt,
  readCompanionInteractionTombstones,
  persistCompanionInteractionTombstones
} = companionPersistedSideState

function createHostChildEnvelopeV7(surfaceId, channel, payload, metadata = {}) {
  return childEnvelopeContractsV7?.createChildEnvelopeV7?.({
    runtimeIdentity: String(runtimeIdentityArtifact?.hostAssetId || ''),
    surfaceId,
    channel,
    payloadRevision: Number.isSafeInteger(metadata.payloadRevision) ? metadata.payloadRevision : 0,
    requestId: metadata.requestId,
    interactionId: metadata.interactionId,
    ack: metadata.ack,
    heartbeat: metadata.heartbeat,
    logCursor: metadata.logCursor,
    payload
  }) || null
}

function normalizeHostChildEnvelopeV7(value, surfaceId, channel) {
  const envelope = childEnvelopeContractsV7?.normalizeChildEnvelopeV7?.(value, { surfaceId, channel }) || null
  if (!envelope || envelope.runtimeIdentity !== String(runtimeIdentityArtifact?.hostAssetId || '')) return null
  return envelope
}

const STORAGE_KEY = 'eypc/state/v1'
const CODEX_LAUNCH_PATH_STORAGE_KEY = 'eypc/codex/launch-path/v1'
const CODEXHOST_PATH_STORAGE_KEY = 'eypc/codex/codexhost-path/v1'
const CODEX_DESKTOP_SIDE_RELATION_STORAGE_KEY = 'eypc/codex/desktop-side-relations/v1'
const MQTT_ARCHIVE_STORAGE_KEY = 'eypc/mqtt/archive/v1'
const MQTT_SECRETS_LOCAL_STORAGE_KEY = 'eypc/mqtt/secrets-local/v1'
const MQTT_SECRETS_FILE_NAME = 'mqtt-secrets-local.json'
const MQTT_SECRETS_KEY_FILE_NAME = 'mqtt-secrets-local.key'
const MQTT_SECRETS_ENCRYPTION_VERSION = 2
const MQTT_SECRETS_AES_ALGORITHM = 'aes-256-gcm'
const CODEX_RPC_TIMEOUT_MS = 12_000
const CODEX_PROCESS_OUTPUT_LIMIT = 256 * 1024
const CODEX_THREAD_ALIAS_TTL_MS = 10 * 60_000
const CODEX_THREAD_PAGE_SIZE = 100
const CODEX_NATIVE_STATE_MAX_BYTES = 4 * 1024 * 1024
const CODEX_THREAD_TURN_STATUS_CONCURRENCY = 10
const CODEX_THREAD_TURN_STATUS_TIMEOUT_MS = 5_000
const CODEX_THREAD_GOAL_TIMEOUT_MS = 5_000
const CODEX_PLAN_CAPABILITY_TIMEOUT_MS = 1_250
const CODEX_THREAD_TURN_STATUS_RETRY_MS = 30_000
const CODEX_THREAD_GOAL_RETRY_MS = 30_000
const CODEX_DESKTOP_TURN_REFRESH_DEADLINE_MS = 3_000
const CODEX_DESKTOP_TURN_REFRESH_DELAYS_MS = [0, 300, 1_000]
const CODEX_COMPLETION_EVENT_REFRESH_DELAYS_MS = [0, 25, 75, 150, 300, 600, 1_000]
const CODEX_WAITING_EDGE_REFRESH_DEADLINE_MS = 1_250
const CODEX_WAITING_EDGE_REFRESH_DELAYS_MS = [0, 50, 150, 300, 600, 1_000]
const CODEX_THREAD_FIRST_PROMPT_PAGE_LIMIT = 50
const CODEX_THREAD_FIRST_PROMPT_PAGE_BUDGET = 4
const CODEX_DESKTOP_IPC_FRAME_MAX_BYTES = 256 * 1024 * 1024
const CODEX_DESKTOP_IPC_RECONNECT_MAX_MS = 5_000
const COMPANION_DIAGNOSTIC_TASK_SALT = crypto.randomBytes(16)
const CODEX_DESKTOP_WAITING_STATE_LIMIT = 1_000
const CODEX_DESKTOP_RESOLVED_REQUEST_LIMIT = 400
// Both mirror WATCHER_RECOVERY_INTERVAL_MS in preload/timing-policy.cjs, which
// owns the semantics. This entry deliberately performs no unguarded local
// require — every module it loads goes through a guarded loader with a
// base-path fallback, because a throw here takes down the whole preload. The
// literals are therefore held in step by a test assertion rather than by an
// import; change the policy, not these.
const CODEX_NATIVE_STATE_RECOVERY_INTERVAL_MS = 1_000
const CODEX_INVENTORY_MEMBERSHIP_RECOVERY_INTERVAL_MS = 1_000
// Keep synchronized with src/domain/codex.ts. This value crosses the context
// boundary so a newer renderer can mark long-lived preload evidence degraded.
const CODEX_TASK_STATE_REVISION = 'task-state-v12'
const EXECUTE_PLAN_PROMPT_V1 = '请按已完成的 Plan 开始执行。'
let codexDesktopProtocol = null
try {
  let desktopProtocolModule = null
  try { desktopProtocolModule = require('./codex/desktop-protocol.cjs') } catch {}
  if (!desktopProtocolModule) {
    const bases = [typeof __dirname === 'string' ? __dirname : '', process.cwd(), path.join(process.cwd(), 'preload'), path.join(process.cwd(), 'public')].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try { desktopProtocolModule = require(path.join(base, 'codex', 'desktop-protocol.cjs')); break } catch {}
    }
  }
  if (typeof desktopProtocolModule?.codexDesktopStreamMessageDecision === 'function'
    && typeof desktopProtocolModule?.codexDesktopIpcVersionAccepted === 'function') codexDesktopProtocol = desktopProtocolModule
} catch { codexDesktopProtocol = null }

const CODEX_DESKTOP_IPC_VERSIONS = codexDesktopProtocol?.CODEX_DESKTOP_IPC_VERSIONS || {}
function codexDesktopIpcVersionAccepted(method, version) {
  return codexDesktopProtocol?.codexDesktopIpcVersionAccepted(method, version) === true
}
const WINDOW_BRIDGE_TIMEOUT_MS = 5_000
const WINDOW_BRIDGE_OUTPUT_LIMIT = 1024 * 1024
const WINDOW_BRIDGE_REVISION = 'wj22-native-instance-space-cache'
let windowSubsystem = null
let windowSubsystemLoadError = ''
try {
  let windowModule = null
  let relativeLoadError = null
  try {
    windowModule = require('./windows/index.cjs')
  } catch (error) {
    relativeLoadError = error
  }
  if (!windowModule) {
    const baseCandidates = [
      typeof __dirname === 'string' ? __dirname : '',
      process.cwd(),
      path.join(process.cwd(), 'preload'),
      path.join(process.cwd(), 'public')
    ].filter(Boolean)
    for (const base of Array.from(new Set(baseCandidates))) {
      try {
        windowModule = require(path.join(base, 'windows', 'index.cjs'))
        break
      } catch {}
    }
  }
  const createWindowSubsystem = windowModule && windowModule.createWindowSubsystem
  if (typeof createWindowSubsystem !== 'function') throw relativeLoadError || new Error('window module factory unavailable')
  windowSubsystem = createWindowSubsystem({
    execFile,
    platform: process.platform,
    process,
    globalThis,
    timeoutMs: WINDOW_BRIDGE_TIMEOUT_MS,
    outputLimit: WINDOW_BRIDGE_OUTPUT_LIMIT
  })
} catch (error) {
  windowSubsystemLoadError = String(error && error.message || error || 'window module unavailable')
}

// Claude companion bridge. Loaded exactly like the window subsystem: a guarded
// require with public/dist fallbacks, so a missing or broken module degrades the
// Claude provider alone and never touches Codex, MQTT, ports or favorites.
let claudeBridge = null
let claudeBridgeLoadError = ''
try {
  let claudeModule = null
  let claudeRelativeLoadError = null
  try {
    claudeModule = require('./claude/index.cjs')
  } catch (error) {
    claudeRelativeLoadError = error
  }
  if (!claudeModule) {
    const claudeBaseCandidates = [
      typeof __dirname === 'string' ? __dirname : '',
      process.cwd(),
      path.join(process.cwd(), 'preload'),
      path.join(process.cwd(), 'public')
    ].filter(Boolean)
    for (const base of Array.from(new Set(claudeBaseCandidates))) {
      try {
        claudeModule = require(path.join(base, 'claude', 'index.cjs'))
        break
      } catch {}
    }
  }
  const createClaudeBridge = claudeModule && claudeModule.createClaudeBridge
  if (typeof createClaudeBridge !== 'function') throw claudeRelativeLoadError || new Error('claude module factory unavailable')
  claudeBridge = createClaudeBridge({
    fs,
    path,
    os,
    crypto,
    execFile,
    execFileSync,
    https,
    process,
    platform: process.platform,
    resourcesPath: typeof process.resourcesPath === 'string' ? process.resourcesPath : '',
    safeStorage: getElectronSafeStorage(),
    dataDirectory: resolveClaudeDataDirectory(),
    // Exact-process presence for the jump: `pgrep -x Claude` answers when the
    // window inventory cannot (accessibility denied, or Claude just launched).
    processRunning: () => process.platform === 'win32'
      ? Promise.resolve(false)
      : codexProbeExactProcess('/usr/bin/pgrep', ['-x', 'Claude']),
    windows: {
      list: (...args) => windowSubsystem ? windowSubsystem.list(...args) : Promise.resolve({ windows: [] }),
      activate: (...args) => windowSubsystem ? windowSubsystem.activate(...args) : Promise.resolve({ outcome: 'unsupported' })
    }
  })
} catch (error) {
  claudeBridgeLoadError = String(error && error.message || error || 'claude module unavailable')
}

// Cursor Agent companion. Same guarded-require shape as Claude: a missing
// module degrades this provider alone. Cold inventory plus a deep-link jump
// (agent?id=<composerId>) that focuses the exact local conversation.
let cursorBridge = null
let cursorBridgeLoadError = ''
try {
  let cursorModule = null
  let cursorRelativeLoadError = null
  try {
    cursorModule = require('./cursor/index.cjs')
  } catch (error) {
    cursorRelativeLoadError = error
  }
  if (!cursorModule) {
    const cursorBaseCandidates = [
      typeof __dirname === 'string' ? __dirname : '',
      process.cwd(),
      path.join(process.cwd(), 'preload'),
      path.join(process.cwd(), 'public')
    ].filter(Boolean)
    for (const base of Array.from(new Set(cursorBaseCandidates))) {
      try {
        cursorModule = require(path.join(base, 'cursor', 'index.cjs'))
        break
      } catch {}
    }
  }
  const createCursorBridge = cursorModule && cursorModule.createCursorBridge
  if (typeof createCursorBridge !== 'function') throw cursorRelativeLoadError || new Error('cursor module factory unavailable')
  cursorBridge = createCursorBridge({
    fs,
    path,
    os,
    process,
    platform: process.platform,
    env: process.env,
    execFile,
    execFileSync,
    dataDirectory: resolveCursorDataDirectory()
  })
} catch (error) {
  cursorBridgeLoadError = String(error && error.message || error || 'cursor module unavailable')
}

// Orca Agents companion. Same guarded-require shape: a missing module
// degrades this provider alone. Inventory is CLI `worktree ps` + `terminal
// list`; jump is `terminal switch`; archive closes that pane.
let orcaBridge = null
let orcaBridgeLoadError = ''
try {
  let orcaModule = null
  let orcaRelativeLoadError = null
  try {
    orcaModule = require('./orca/index.cjs')
  } catch (error) {
    orcaRelativeLoadError = error
  }
  if (!orcaModule) {
    const orcaBaseCandidates = [
      typeof __dirname === 'string' ? __dirname : '',
      process.cwd(),
      path.join(process.cwd(), 'preload'),
      path.join(process.cwd(), 'public')
    ].filter(Boolean)
    for (const base of Array.from(new Set(orcaBaseCandidates))) {
      try {
        orcaModule = require(path.join(base, 'orca', 'index.cjs'))
        break
      } catch {}
    }
  }
  const createOrcaBridge = orcaModule && orcaModule.createOrcaBridge
  if (typeof createOrcaBridge !== 'function') throw orcaRelativeLoadError || new Error('orca module factory unavailable')
  orcaBridge = createOrcaBridge({
    utools: globalThis.utools,
    fs,
    path,
    env: process.env,
    platform: process.platform,
    execFile,
    windowsList: () => windowSubsystem
      ? windowSubsystem.list()
      : Promise.resolve({ windows: [] }),
    windowsActivate: (request) => windowSubsystem
      ? windowSubsystem.activate(request)
      : Promise.resolve({ outcome: 'unsupported' })
  })
} catch (error) {
  orcaBridgeLoadError = String(error && error.message || error || 'orca module unavailable')
}

// Process-lifetime companion task authority. Provider adapters only contribute
// raw evidence and capabilities; this Kernel owns the canonical package,
// cursor and dispatch arbitration across mainHide/Renderer remounts.
let createCompanionTaskKernel = null
let createCompanionHostRegistry = null
let companionV7Revisions = null
let companionEvidenceChannelsV7 = null
let codexBranchObservationV7 = null
let selectCodexGoalEvidenceV7 = null
let claudeSessionObservationV7 = null
let cursorSessionObservationV7 = null
let orcaSessionObservationV7 = null
let companionProviderOrder = ['codex', 'claude', 'cursor']
let createCompanionEvidenceNodeV7 = null
let createCompanionInteractionEvidenceV7 = null
let createCompanionInteractionSetV7 = null
let createCompanionEvidenceBatchV7 = null
// The phase vocabulary, reached through the Kernel that already owns the
// companion path. A load failure here is the same failure as a missing
// reducer: every consumer below is already dead, so no separate fallback.
let isKnownTaskPhase = null
let isSettledTaskPhase = null
let companionNavigationLoadError = ''
try {
  let kernelModule = null
  let kernelRelativeLoadError = null
  try {
    kernelModule = require('./companion/task-kernel.cjs')
  } catch (error) {
    kernelRelativeLoadError = error
  }
  if (!kernelModule) {
    const kernelBaseCandidates = [
      typeof __dirname === 'string' ? __dirname : '',
      process.cwd(),
      path.join(process.cwd(), 'preload'),
      path.join(process.cwd(), 'public')
    ].filter(Boolean)
    for (const base of Array.from(new Set(kernelBaseCandidates))) {
      try {
        kernelModule = require(path.join(base, 'companion', 'task-kernel.cjs'))
        break
      } catch {}
    }
  }
  if (typeof kernelModule?.createCompanionTaskKernel !== 'function') {
    throw kernelRelativeLoadError || new Error('companion task kernel factory unavailable')
  }
  createCompanionTaskKernel = kernelModule.createCompanionTaskKernel
  createCompanionHostRegistry = typeof kernelModule.createCompanionHostRegistry === 'function'
    ? kernelModule.createCompanionHostRegistry
    : null
  if (Array.isArray(kernelModule.PROVIDERS) && kernelModule.PROVIDERS.length) {
    companionProviderOrder = kernelModule.PROVIDERS.filter((id) => typeof id === 'string')
  }
  companionV7Revisions = kernelModule.COMPANION_V7_REVISIONS || null
  companionEvidenceChannelsV7 = Array.isArray(kernelModule.COMPANION_EVIDENCE_CHANNELS_V7)
    ? kernelModule.COMPANION_EVIDENCE_CHANNELS_V7
    : null
  let evidenceAdapter = null
  try { evidenceAdapter = require('./companion/evidence-adapter-v7.cjs') } catch {}
  if (!evidenceAdapter) {
    for (const base of [typeof __dirname === 'string' ? __dirname : '', process.cwd(), path.join(process.cwd(), 'preload'), path.join(process.cwd(), 'public')].filter(Boolean)) {
      try {
        evidenceAdapter = require(path.join(base, 'companion', 'evidence-adapter-v7.cjs'))
        break
      } catch {}
    }
  }
  codexBranchObservationV7 = evidenceAdapter?.codexBranchObservationV7
  selectCodexGoalEvidenceV7 = evidenceAdapter?.selectCodexGoalEvidenceV7
  claudeSessionObservationV7 = evidenceAdapter?.claudeSessionObservationV7
  cursorSessionObservationV7 = evidenceAdapter?.cursorSessionObservationV7
  orcaSessionObservationV7 = evidenceAdapter?.orcaSessionObservationV7
  createCompanionEvidenceNodeV7 = evidenceAdapter?.createEvidenceNodeV7
  createCompanionInteractionEvidenceV7 = evidenceAdapter?.createInteractionEvidenceV7
  createCompanionInteractionSetV7 = evidenceAdapter?.createInteractionSetV7
  createCompanionEvidenceBatchV7 = evidenceAdapter?.createEvidenceBatchV7
  if (!createCompanionHostRegistry || !companionV7Revisions || !companionEvidenceChannelsV7
    || !codexBranchObservationV7 || !claudeSessionObservationV7 || !cursorSessionObservationV7
    || !orcaSessionObservationV7
    || !createCompanionEvidenceNodeV7 || !createCompanionInteractionEvidenceV7
    || !createCompanionInteractionSetV7 || !createCompanionEvidenceBatchV7) {
    throw new Error('companion V7 evidence adapter unavailable')
  }
  isKnownTaskPhase = kernelModule.isKnownTaskPhase
  isSettledTaskPhase = kernelModule.isSettledTaskPhase
  if (typeof isKnownTaskPhase !== 'function' || typeof isSettledTaskPhase !== 'function') {
    throw new Error('companion task phase vocabulary unavailable')
  }
} catch (error) {
  companionNavigationLoadError = String(error && error.message || error || 'companion task kernel unavailable')
}

// Codex Environment Action node-runtime discovery. Loaded through the same
// guarded require as every other module here: this entry never performs an
// unguarded local require, because a throw at module scope takes the whole
// bridge down. A failed load degrades runtime discovery to its empty result
// rather than breaking the preload.
let codexNodeRuntimeHelpers = null
try {
  let nodeRuntimeModule = null
  try {
    nodeRuntimeModule = require('./codex/node-runtime.cjs')
  } catch {}
  if (!nodeRuntimeModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      process.cwd(),
      path.join(process.cwd(), 'preload'),
      path.join(process.cwd(), 'public')
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        nodeRuntimeModule = require(path.join(base, 'codex', 'node-runtime.cjs'))
        break
      } catch {}
    }
  }
  if (typeof nodeRuntimeModule?.createCodexNodeRuntime === 'function') {
    codexNodeRuntimeHelpers = nodeRuntimeModule.createCodexNodeRuntime({ fs, path, os, crypto, process })
  }
} catch {}

// Environment Action command allowlist. Depends on nothing, so it is required
// directly rather than constructed, through the same guarded path as everything
// else here. A failed load leaves every command unvalidated, which the callers
// read as "do not launch".
let codexCommandValidation = null
try {
  try {
    codexCommandValidation = require('./codex/command-validation.cjs')
  } catch {}
  if (!codexCommandValidation) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      process.cwd(),
      path.join(process.cwd(), 'preload'),
      path.join(process.cwd(), 'public')
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        codexCommandValidation = require(path.join(base, 'codex', 'command-validation.cjs'))
        break
      } catch {}
    }
  }
  if (typeof codexCommandValidation?.validateCodexEnvironmentActionCommandHost !== 'function') {
    codexCommandValidation = null
  }
} catch { codexCommandValidation = null }

// Action Runner window geometry, including the minimums it clamps to.
let codexRunnerBounds = null
try {
  try {
    codexRunnerBounds = require('./codex/runner-bounds.cjs')
  } catch {}
  if (!codexRunnerBounds) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      process.cwd(),
      path.join(process.cwd(), 'preload'),
      path.join(process.cwd(), 'public')
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        codexRunnerBounds = require(path.join(base, 'codex', 'runner-bounds.cjs'))
        break
      } catch {}
    }
  }
  if (typeof codexRunnerBounds?.clampCodexActionRunnerBounds !== 'function') codexRunnerBounds = null
} catch { codexRunnerBounds = null }

// Action log redaction. A failed load redacts everything to the empty string
// rather than letting unredacted output through — the safe direction.
let codexLogRedaction = null
try {
  let redactionModule = null
  try {
    redactionModule = require('./codex/log-redaction.cjs')
  } catch {}
  if (!redactionModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      process.cwd(),
      path.join(process.cwd(), 'preload'),
      path.join(process.cwd(), 'public')
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        redactionModule = require(path.join(base, 'codex', 'log-redaction.cjs'))
        break
      } catch {}
    }
  }
  if (typeof redactionModule?.createCodexLogRedaction === 'function') {
    codexLogRedaction = redactionModule.createCodexLogRedaction({ os })
  }
} catch { codexLogRedaction = null }

// Action log buffering and decoding. Host effects are injected rather than
// reached for, so the module never sees the runner window, the IPC channel
// names or the database. `deliverLogDeltas` receives the whole batch so the
// liveness check stays outside the loop, exactly where it was.
let codexLogStream = null
try {
  let logStreamModule = null
  try {
    logStreamModule = require('./codex/log-stream.cjs')
  } catch {}
  if (!logStreamModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      process.cwd(),
      path.join(process.cwd(), 'preload'),
      path.join(process.cwd(), 'public')
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        logStreamModule = require(path.join(base, 'codex', 'log-stream.cjs'))
        break
      } catch {}
    }
  }

  if (typeof logStreamModule?.createCodexActionLogStream === 'function') {
    codexLogStream = logStreamModule.createCodexActionLogStream({
      redact: (text, privatePaths) => sanitizeCodexActionLogText(text, privatePaths),
      persistRun: (run) => persistCodexActionRun(run),
      deliverLogDeltas: (deltas) => {
        if (!codexActionRunnerAlive()) return
        for (const delta of deltas) {
          const envelope = createHostChildEnvelopeV7('action', CODEX_ACTION_RUNNER_CHANNELS.log, delta, {
            payloadRevision: Number(delta.cursor || 0),
            logCursor: Number(delta.cursor || 0)
          })
          if (!envelope) continue
          try { codexActionRunnerWindow.webContents.send(CODEX_ACTION_RUNNER_CHANNELS.log, envelope) } catch {}
        }
      }
    })
  }
} catch { codexLogStream = null }

// Action run history. Owns the database handle, its ready flag and the run
// memory that used to be three module-level bindings written from seven places.
let codexRunDatabase = null
try {
  let runDatabaseModule = null
  try {
    runDatabaseModule = require('./codex/run-database.cjs')
  } catch {}
  if (!runDatabaseModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      process.cwd(),
      path.join(process.cwd(), 'preload'),
      path.join(process.cwd(), 'public')
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        runDatabaseModule = require(path.join(base, 'codex', 'run-database.cjs'))
        break
      } catch {}
    }
  }
  if (typeof runDatabaseModule?.createCodexRunDatabase === 'function') {
    codexRunDatabase = runDatabaseModule.createCodexRunDatabase({
      fs,
      path,
      os,
      utools: typeof globalThis !== 'undefined' ? globalThis.utools : null
    })
  }
} catch { codexRunDatabase = null }

// Environment Action authorization. Owns the command vault and the confirm
// tokens: the renderer supplies an id, never a command, and one confirmation
// binds one execution to one fingerprint tuple.
let codexActionAuthorization = null
try {
  let authorizationModule = null
  try {
    authorizationModule = require('./codex/action-authorization.cjs')
  } catch {}
  if (!authorizationModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        authorizationModule = require(path.join(base, 'codex', 'action-authorization.cjs'))
        break
      } catch {}
    }
  }
  if (typeof authorizationModule?.createCodexActionAuthorization === 'function') {
    codexActionAuthorization = authorizationModule.createCodexActionAuthorization({ crypto })
  }
} catch { codexActionAuthorization = null }

// Rollout pending-evidence readers. Pure text analysis; the hot value coercers
// stay in this entry because a load failure must not reach their 300-plus call
// sites, so they are injected into the module instead.
let codexRolloutEvidence = null
try {
  let rolloutModule = null
  try {
    rolloutModule = require('./codex/rollout-evidence.cjs')
  } catch {}
  if (!rolloutModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        rolloutModule = require(path.join(base, 'codex', 'rollout-evidence.cjs'))
        break
      } catch {}
    }
  }
  if (typeof rolloutModule?.createCodexRolloutEvidence === 'function') {
    codexRolloutEvidence = rolloutModule.createCodexRolloutEvidence({ record: codexRecord, timestampMs: codexTimestampMs })
  }
} catch { codexRolloutEvidence = null }

// Codex native project registry and its read-only Desktop settings projection.
const codexNativeRegistry = (() => {
  try {
    let registryModule = null
    try {
      registryModule = require('./codex/native-registry.cjs')
    } catch {}
    if (!registryModule) {
      const bases = [
        typeof __dirname === 'string' ? __dirname : '',
        typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
      ].filter(Boolean)
      for (const base of Array.from(new Set(bases))) {
        try {
          registryModule = require(path.join(base, 'codex', 'native-registry.cjs'))
          break
        } catch {}
      }
    }
    if (typeof registryModule?.createCodexNativeRegistry === 'function') {
      return registryModule.createCodexNativeRegistry({
        crypto,
        fs,
        execFile,
        getPrimaryPath: () => codexNativeStatePaths().primary,
        captureFailure: (error, detail) => codexRuntimeDiagnostics?.captureFailure(error, detail),
        codexError,
        codexRecord,
        codexNativeString,
        validCodexThreadId,
        codexNormalizeNativeRoot
      })
    }
  } catch {}
  return null
})()

// A failed load must not read as an empty registry — that would be written back
// as a complete one. It refuses exactly as a malformed document does.
function parseCodexNativeRegistryText(text, options) {
  if (!codexNativeRegistry) throw codexError('protocol-error', 'Codex native project state is unavailable')
  return codexNativeRegistry.parseCodexNativeRegistryText(text, options)
}

// How to invoke a Codex CLI candidate, and what proxy the spawned process
// should inherit. Two modules because they are two subjects: one resolves an
// executable, the other is a refusal boundary over untrusted PAC output.
const codexCliModules = (() => {
  const states = []
  const codes = ['MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND', 'ERR_REQUIRE_ESM', 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'ERR_DLOPEN_FAILED', 'ENOENT', 'EACCES', 'EPERM', 'EINVAL', 'ENOTDIR']
  const safeError = (error) => ({
    errorName: ['Error', 'TypeError', 'ReferenceError', 'SyntaxError', 'RangeError'].includes(error?.name) ? error.name : 'Error',
    nativeCode: codes.includes(error?.code) ? error.code : 'OTHER'
  })
  return {
    summary: () => states.map((state) => ({ ...state })),
    load(file, factory, dependencies, extended = false) {
      const state = { module: file, state: 'load-failed', attempts: 0, loadFailures: 0, nativeCode: '', errorName: '', priorCode: '', priorErrorName: '' }
      states.push(state)
      const moduleDirectory = typeof process.cwd === 'function' ? process.cwd() : ''
      const bases = [typeof __dirname === 'string' ? __dirname : '', moduleDirectory, ...(extended && moduleDirectory ? [path.join(moduleDirectory, 'preload'), path.join(moduleDirectory, 'public')] : [])].filter(Boolean)
      let loaded = null
      for (const candidate of [`./codex/${file}`, ...Array.from(new Set(bases)).map((base) => path.join(base, 'codex', file))]) {
        state.attempts += 1
        try { loaded = require(candidate); state.state = 'export-missing' } catch (error) {
          state.loadFailures += 1
          Object.assign(state, safeError(error))
          state.priorCode = state.nativeCode
          state.priorErrorName = state.errorName
          continue
        }
        break
      }
      if (!loaded) return null
      state.nativeCode = ''
      state.errorName = ''
      if (typeof loaded[factory] !== 'function') { state.state = 'export-missing'; return null }
      try {
        const helpers = loaded[factory](dependencies)
        const valid = helpers && (typeof helpers === 'object' || typeof helpers === 'function')
        state.state = valid ? 'loaded' : 'factory-invalid'
        return valid ? helpers : null
      } catch (error) {
        state.state = 'factory-error'
        Object.assign(state, safeError(error))
        return null
      }
    }
  }
})()
const codexLaunchContext = codexCliModules.load('launch-plan.cjs', 'createCodexLaunchPlan', { fs, path, process })
const codexProxyDiscovery = codexCliModules.load('proxy-discovery.cjs', 'createCodexProxyDiscovery', { execFile, process })
const codexDesktopOpenObservation = codexCliModules.load('desktop-open-observation.cjs', 'createCodexDesktopOpenObservation', {
  fs, execFile, platform: process.platform, maximumStateBytes: CODEX_NATIVE_STATE_MAX_BYTES,
  pairedBenchmark: () => {
    const settings = runtimeDiagnostics.getSettings?.()
    return runtimeIdentityCompatible && settings?.enabled === true && settings.level === 'debug'
  },
  record: recordCompanionDiagnosticEvent
})

// Environment TOML parsing. Depends on nothing, so it is required directly
// rather than constructed, on the same precedent as command-validation.cjs. A
// failed load leaves every environment file unparseable rather than partially
// trusted.
let codexEnvironmentToml = null
try {
  try {
    codexEnvironmentToml = require('./codex/environment-toml.cjs')
  } catch {}
  if (!codexEnvironmentToml) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      process.cwd(),
      path.join(process.cwd(), 'preload'),
      path.join(process.cwd(), 'public')
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        codexEnvironmentToml = require(path.join(base, 'codex', 'environment-toml.cjs'))
        break
      } catch {}
    }
  }
  if (typeof codexEnvironmentToml?.parseCodexEnvironmentTomlText !== 'function') {
    codexEnvironmentToml = null
  }
} catch { codexEnvironmentToml = null }

// How the desktop plan bridge classifies a live request: its correlation
// identity, its timestamp, and whether it is currently waiting on the user.
let codexDesktopRequestProjection = null
try {
  let projectionModule = null
  try {
    projectionModule = require('./codex/desktop-request-projection.cjs')
  } catch {}
  if (!projectionModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        projectionModule = require(path.join(base, 'codex', 'desktop-request-projection.cjs'))
        break
      } catch {}
    }
  }
  if (typeof projectionModule?.createCodexDesktopRequestProjection === 'function') {
    codexDesktopRequestProjection = projectionModule.createCodexDesktopRequestProjection({
      record: codexRecord,
      timestampMs: codexTimestampMs,
      crypto,
      correlationSalt: readCompanionInteractionIdentitySalt(),
      recordDiagnostic: recordCompanionDiagnosticEvent,
      recordSyncStage: recordCodexTaskSync,
      waitingEvidenceVisible: codexWaitingEvidenceVisible,
      nextLiveEvidenceSequence: codexNextLiveEvidenceSequence
    })
  }
} catch { codexDesktopRequestProjection = null }

// Rate-limit and account payloads into the shape the status UI reads. Pure
// computation; a failed load leaves quota unreadable rather than misread.
let codexQuotaSanitizer = null
try {
  let quotaModule = null
  try {
    quotaModule = require('./codex/quota-sanitizer.cjs')
  } catch {}
  if (!quotaModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        quotaModule = require(path.join(base, 'codex', 'quota-sanitizer.cjs'))
        break
      } catch {}
    }
  }
  if (typeof quotaModule?.createCodexQuotaSanitizer === 'function') {
    codexQuotaSanitizer = quotaModule.createCodexQuotaSanitizer({
      record: codexRecord,
      percent: codexPercent,
      number: codexNumber,
      timestampMs: codexTimestampMs,
      digest: (value) => crypto.createHash('sha256').update(value).digest('hex')
    })
  }
} catch { codexQuotaSanitizer = null }

// Reconstructs thread fork/parent topology from a flat inventory row list.
// Pure graph reconstruction; a failed load leaves every thread isolated
// rather than guessing at a fork relationship.
let codexInventoryThreadTopologyModule = null
try {
  let topologyModule = null
  try {
    topologyModule = require('./codex/inventory-thread-topology.cjs')
  } catch {}
  if (!topologyModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        topologyModule = require(path.join(base, 'codex', 'inventory-thread-topology.cjs'))
        break
      } catch {}
    }
  }
  if (typeof topologyModule?.createCodexInventoryThreadTopology === 'function') {
    codexInventoryThreadTopologyModule = topologyModule.createCodexInventoryThreadTopology({
      record: codexRecord,
      validThreadId: validCodexThreadId,
      nativeString: codexNativeString,
      threadKey: codexThreadKey,
      recordDiagnostic: recordCompanionDiagnosticEvent
    })
  }
} catch { codexInventoryThreadTopologyModule = null }

// Merges a fresh inventory turn projection with previously known activity so
// a lower-fidelity snapshot never regresses evidence a live source already
// established. Pure computation; a failed load leaves the projection
// unmerged rather than guessing at which side is fresher.
let codexInventoryTurnFieldsModule = null
try {
  let turnFieldsModule = null
  try {
    turnFieldsModule = require('./codex/inventory-turn-fields.cjs')
  } catch {}
  if (!turnFieldsModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        turnFieldsModule = require(path.join(base, 'codex', 'inventory-turn-fields.cjs'))
        break
      } catch {}
    }
  }
  if (typeof turnFieldsModule?.createCodexInventoryTurnFields === 'function') {
    codexInventoryTurnFieldsModule = turnFieldsModule.createCodexInventoryTurnFields({
      timestampMs: codexTimestampMs, record: codexRecord
    })
  }
} catch { codexInventoryTurnFieldsModule = null }

// Whether a Desktop waiting flag is still live evidence or already cleared by
// a later observation. `Map` is injected on the node-runtime precedent so an
// `instanceof` check matches a `resolvedRequestSequences` Map constructed in
// this same realm rather than the module's own.
let codexWaitingEvidence = null
try {
  let waitingEvidenceModule = null
  try {
    waitingEvidenceModule = require('./codex/waiting-evidence.cjs')
  } catch {}
  if (!waitingEvidenceModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      process.cwd(),
      path.join(process.cwd(), 'preload'),
      path.join(process.cwd(), 'public')
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        waitingEvidenceModule = require(path.join(base, 'codex', 'waiting-evidence.cjs'))
        break
      } catch {}
    }
  }
  if (typeof waitingEvidenceModule?.createCodexWaitingEvidence === 'function') {
    codexWaitingEvidence = waitingEvidenceModule.createCodexWaitingEvidence({ Map })
  }
} catch { codexWaitingEvidence = null }

// Builds and patches the Desktop conversation shadow from stream snapshots
// and JSON-Patch deltas. `codexDesktopProjectedRequest(s)` are this entry's
// own delegating stubs for the already-extracted desktop-request-projection
// module, injected here like any other collaborator.
let codexDesktopShadow = null
try {
  let desktopShadowModule = null
  try {
    desktopShadowModule = require('./codex/desktop-shadow.cjs')
  } catch {}
  if (!desktopShadowModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        desktopShadowModule = require(path.join(base, 'codex', 'desktop-shadow.cjs'))
        break
      } catch {}
    }
  }
  if (typeof desktopShadowModule?.createCodexDesktopShadow === 'function') {
    codexDesktopShadow = desktopShadowModule.createCodexDesktopShadow({
      record: codexRecord,
      timestampMs: codexTimestampMs,
      validThreadId: validCodexThreadId,
      nextLiveEvidenceSequence: codexNextLiveEvidenceSequence,
      reduceWaitingEdge: codexReduceWaitingEdge,
      activityStatus: sanitizeCodexActivityStatus,
      projectedRequest: codexDesktopProjectedRequest,
      projectedRequests: codexDesktopProjectedRequests,
      isExternalThreadId: (threadId) => codexhostDiscovery?.isExternalThreadId?.(threadId) === true
    })
  }
} catch { codexDesktopShadow = null }

const codexLaunchPathPreference = codexCliModules.load('launch-path-preference.cjs', 'createCodexLaunchPathPreference', {
  platformPath: codexPlatformPath, launchPlan: codexLaunchPlan, storageKey: CODEX_LAUNCH_PATH_STORAGE_KEY,
  fs, os, process, execFile, utools: typeof globalThis !== 'undefined' ? globalThis.utools : null
})

// Reads a rollout tail for live-runtime phase (active/completed/interrupted)
// as opposed to persisted Turn status. Pure text analysis; `record` and
// `rolloutTimestampMs` are injected on the rollout-evidence precedent.
let codexRolloutRuntimeState = null
try {
  let rolloutRuntimeModule = null
  try {
    rolloutRuntimeModule = require('./codex/rollout-runtime-state.cjs')
  } catch {}
  if (!rolloutRuntimeModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        rolloutRuntimeModule = require(path.join(base, 'codex', 'rollout-runtime-state.cjs'))
        break
      } catch {}
    }
  }
  if (typeof rolloutRuntimeModule?.createCodexRolloutRuntimeState === 'function') {
    codexRolloutRuntimeState = rolloutRuntimeModule.createCodexRolloutRuntimeState({
      record: codexRecord,
      rolloutTimestampMs: codexRolloutTimestampMs
    })
  }
} catch { codexRolloutRuntimeState = null }

// Locates the Desktop IPC socket and decides whether it is safe to trust.
// `codexNativeStatePaths` is this entry's own delegating stub for an
// already-extracted module, injected like any other collaborator.
let codexDesktopIpcEndpointModule = null
try {
  let ipcEndpointModule = null
  try {
    ipcEndpointModule = require('./codex/desktop-ipc-endpoint.cjs')
  } catch {}
  if (!ipcEndpointModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        ipcEndpointModule = require(path.join(base, 'codex', 'desktop-ipc-endpoint.cjs'))
        break
      } catch {}
    }
  }
  if (typeof ipcEndpointModule?.createCodexDesktopIpcEndpoint === 'function') {
    codexDesktopIpcEndpointModule = ipcEndpointModule.createCodexDesktopIpcEndpoint({
      nativeStatePaths: codexNativeStatePaths,
      fs,
      path,
      process,
      execFile,
      net,
      record: recordCompanionDiagnosticEvent
    })
  }
} catch { codexDesktopIpcEndpointModule = null }

// Three independent parent/child aggregations (App Server dominance, merged
// activity, merged unread). `codexDesktopUnreadObservation` stays in the
// entry and is injected: it touches `codexDesktopOpenedReadAcknowledgements`,
// a high-share binding this module must never take on.
let codexDesktopActivityAggregation = null
try {
  let activityAggregationModule = null
  try {
    activityAggregationModule = require('./codex/desktop-activity-aggregation.cjs')
  } catch {}
  if (!activityAggregationModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        activityAggregationModule = require(path.join(base, 'codex', 'desktop-activity-aggregation.cjs'))
        break
      } catch {}
    }
  }
  if (typeof activityAggregationModule?.createCodexDesktopActivityAggregation === 'function') {
    codexDesktopActivityAggregation = activityAggregationModule.createCodexDesktopActivityAggregation({
      timestampMs: codexTimestampMs,
      unreadObservation: codexDesktopUnreadObservation, waitingEvidenceVisible: codexWaitingEvidenceVisible
    })
  }
} catch { codexDesktopActivityAggregation = null }

// Failed runtime projection uses the existing unavailable launch result.
let codexActionRuntimeProjectionModule = null
try {
  let runtimeProjectionModule = null
  try {
    runtimeProjectionModule = require('./codex/action-runtime-projection.cjs')
  } catch {}
  if (!runtimeProjectionModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        runtimeProjectionModule = require(path.join(base, 'codex', 'action-runtime-projection.cjs'))
        break
      } catch {}
    }
  }
  if (typeof runtimeProjectionModule?.createCodexActionRuntimeProjection === 'function') {
    codexActionRuntimeProjectionModule = runtimeProjectionModule.createCodexActionRuntimeProjection({
      nodeRuntimeCandidates: codexActionNodeRuntimeCandidates,
      nvmRoots: codexActionNvmRoots,
      runtimePreference: codexActionRuntimePreference,
      projectNodeHint: codexActionProjectNodeHint,
      resolveNodeToken: codexActionResolveNodeToken,
      readNvmAlias: codexActionReadNvmAlias
    })
  }
} catch { codexActionRuntimeProjectionModule = null }

// A failed load degrades both probes to "not running": the connection
// attempts they gate simply do not fire, the same outcome a genuine "not
// running" verdict produces.
let codexDesktopProcessProbe = null
try {
  let processProbeModule = null
  try {
    processProbeModule = require('./codex/desktop-process-probe.cjs')
  } catch {}
  if (!processProbeModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        processProbeModule = require(path.join(base, 'codex', 'desktop-process-probe.cjs'))
        break
      } catch {}
    }
  }
  if (typeof processProbeModule?.createCodexDesktopProcessProbe === 'function') {
    codexDesktopProcessProbe = processProbeModule.createCodexDesktopProcessProbe({
      execFile,
      process,
      run,
      record: codexRecord
    })
  }
} catch { codexDesktopProcessProbe = null }

// Settings read for the open-readiness step, at action time and defensively:
// launch-first defaults on, the CodexHost mode defaults to auto-detect.
const companionOpenReadinessSettings = () => {
  const settings = codexRecord(codexRecord(codexRecord(readState()).codex).settings)
  return {
    openLaunchesTarget: settings.openLaunchesTarget !== false,
    codexhostLaunch: settings.codexhostLaunch === 'on' || settings.codexhostLaunch === 'off' ? settings.codexhostLaunch : 'auto'
  }
}

// A failed load leaves task jumps exactly as they were: the deep link goes
// out without a probe or a launch. Launching is additive to that path.
let codexDesktopLaunch = null
try {
  let desktopLaunchModule = null
  try {
    desktopLaunchModule = require('./codex/desktop-launch.cjs')
  } catch {}
  if (!desktopLaunchModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        desktopLaunchModule = require(path.join(base, 'codex', 'desktop-launch.cjs'))
        break
      } catch {}
    }
  }
  if (typeof desktopLaunchModule?.createCodexDesktopLaunch === 'function') {
    codexDesktopLaunch = desktopLaunchModule.createCodexDesktopLaunch({
      fs,
      os,
      path,
      process,
      execFile,
      spawn,
      run,
      utools: typeof globalThis !== 'undefined' ? globalThis.utools : null,
      storageKey: CODEXHOST_PATH_STORAGE_KEY,
      record: (entry) => recordCompanionDiagnosticEvent(entry),
      probeExactProcess: (...args) => codexProbeExactProcess(...args),
      desktopIpcEndpoint: () => codexDesktopIpcEndpoint()
    })
  }
} catch { codexDesktopLaunch = null }

// A failed load can no longer resolve anything under $CODEX_HOME: paths
// degrade to empty strings (callers already treat an empty path as "nothing
// found" rather than a claimed location), the roots list degrades to empty,
// containment checks degrade to `false` (reject rather than guess trust),
// and rollout candidate resolution degrades to `null` (the same verdict a
// genuinely missing or untrusted rollout file produces).
let codexNativeStatePathsModule = null
try {
  let nativeStatePathsModule = null
  try {
    nativeStatePathsModule = require('./codex/native-state-paths.cjs')
  } catch {}
  if (!nativeStatePathsModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        nativeStatePathsModule = require(path.join(base, 'codex', 'native-state-paths.cjs'))
        break
      } catch {}
    }
  }
  if (typeof nativeStatePathsModule?.createCodexNativeStatePaths === 'function') {
    codexNativeStatePathsModule = nativeStatePathsModule.createCodexNativeStatePaths({
      process,
      path,
      os,
      fs
    })
  }
} catch { codexNativeStatePathsModule = null }


// A failed load degrades each of the six functions to its own existing
// "no evidence" answer: shadow activity resolves to `null` (the same value
// a shadow with no runtime already produces), the sticky/terminal/defer
// booleans resolve to `false`, and the live sequence resolves to `0` (the
// same value every early-return branch inside the original function already
// produces) -- no caller learns a new case.
let codexDesktopActivityResolution = null
try {
  let activityResolutionModule = null
  try {
    activityResolutionModule = require('./codex/desktop-activity-resolution.cjs')
  } catch {}
  if (!activityResolutionModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        activityResolutionModule = require(path.join(base, 'codex', 'desktop-activity-resolution.cjs'))
        break
      } catch {}
    }
  }
  if (typeof activityResolutionModule?.createCodexDesktopActivityResolution === 'function') {
    codexDesktopActivityResolution = activityResolutionModule.createCodexDesktopActivityResolution({
      timestampMs: codexTimestampMs,
      validThreadId: validCodexThreadId,
      isConfirmedTurnEvidence: codexIsConfirmedTurnEvidence,
      waitingEvidenceVisible: codexWaitingEvidenceVisible,
      desktopRequestFlag: codexDesktopRequestFlag,
      desktopIsPlanImplementationRequest: codexDesktopIsPlanImplementationRequest,
      desktopOpenPlanItemRequests: codexDesktopOpenPlanItemRequests
    })
  }
} catch { codexDesktopActivityResolution = null }

// A failed load silently disables side-relation hint persistence and restore:
// the process falls back to today's session-only recovery, never to a
// partially shaped or unvalidated persisted payload.
let codexSideRelationHints = null
try {
  let sideRelationHintsModule = null
  try {
    sideRelationHintsModule = require('./codex/side-relation-hints.cjs')
  } catch {}
  if (!sideRelationHintsModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        sideRelationHintsModule = require(path.join(base, 'codex', 'side-relation-hints.cjs'))
        break
      } catch {}
    }
  }
  if (typeof sideRelationHintsModule?.createCodexSideRelationHints === 'function') {
    codexSideRelationHints = sideRelationHintsModule.createCodexSideRelationHints({
      timestampMs: codexTimestampMs,
      validThreadId: validCodexThreadId
    })
  }
} catch { codexSideRelationHints = null }

// A failed load silently disables rollout-file subagent discovery: the scan
// then sees exactly the `thread/list` inventory, which is the pre-discovery
// baseline, never a partially validated candidate set.
let codexSubagentDiscovery = null
try {
  let subagentDiscoveryModule = null
  try {
    subagentDiscoveryModule = require('./codex/subagent-discovery.cjs')
  } catch {}
  if (!subagentDiscoveryModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        subagentDiscoveryModule = require(path.join(base, 'codex', 'subagent-discovery.cjs'))
        break
      } catch {}
    }
  }
  if (typeof subagentDiscoveryModule?.createCodexSubagentDiscovery === 'function') {
    codexSubagentDiscovery = subagentDiscoveryModule.createCodexSubagentDiscovery({
      fs,
      execFile,
      path,
      validThreadId: validCodexThreadId,
      readThread: (threadId, isCurrent) => requestCodexRpc(
        'thread/read',
        { threadId, includeTurns: false },
        CODEX_THREAD_TURN_STATUS_TIMEOUT_MS,
        isCurrent
      ),
      record: (entry) => recordCompanionDiagnosticEvent(entry)
    })
  }
} catch { codexSubagentDiscovery = null }

// ChatGPT Projects are not local-project assignments. A failed load leaves
// that lane out; Workspace ownership is unchanged.
let codexChatgptProjectIndex = null
try {
  let chatgptProjectIndexModule = null
  try {
    chatgptProjectIndexModule = require('./codex/chatgpt-project-index.cjs')
  } catch {}
  if (!chatgptProjectIndexModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        chatgptProjectIndexModule = require(path.join(base, 'codex', 'chatgpt-project-index.cjs'))
        break
      } catch {}
    }
  }
  if (typeof chatgptProjectIndexModule?.createChatgptProjectIndex === 'function') {
    codexChatgptProjectIndex = chatgptProjectIndexModule.createChatgptProjectIndex({
      crypto,
      fs,
      path,
      os,
      process,
      validThreadId: validCodexThreadId,
      readTurns: (threadId) => requestCodexRpc('thread/turns/list', {
        threadId,
        limit: 1,
        sortDirection: 'desc',
        itemsView: 'notLoaded'
      }, CODEX_THREAD_TURN_STATUS_TIMEOUT_MS),
      record: (entry) => recordCompanionDiagnosticEvent(entry)
    })
  }
} catch { codexChatgptProjectIndex = null }

// A failed load silently disables the CodexHost lane: the scan then sees
// exactly the official inventory, which is the pre-lane baseline.
let codexhostDiscovery = null
try {
  let codexhostDiscoveryModule = null
  try {
    codexhostDiscoveryModule = require('./codex/codexhost-discovery.cjs')
  } catch {}
  if (!codexhostDiscoveryModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        codexhostDiscoveryModule = require(path.join(base, 'codex', 'codexhost-discovery.cjs'))
        break
      } catch {}
    }
  }
  if (typeof codexhostDiscoveryModule?.createCodexhostDiscovery === 'function') {
    codexhostDiscovery = codexhostDiscoveryModule.createCodexhostDiscovery({
      execFile,
      record: (entry) => recordCompanionDiagnosticEvent(entry),
      // Thread memory (status continuity + jump-read) lives in plugin storage
      // so a roster loss or reload cannot resurrect a read row as unread.
      storage: () => globalThis.utools?.dbStorage,
      // The launch lane learns the CLI location while a Host is around to tell it.
      onCliPathObserved: (cliPath) => { codexDesktopLaunch?.rememberObservedCliPath(cliPath) },
      // Inbound Host record watcher (status / pin). Late-bound: the Kernel
      // reconciliation queue is defined further below.
      fs,
      path,
      homeDirectory: os.homedir(),
      onRosterChanged: () => { if (companionTaskKernel) queueCompanionHostReconciliation('codex') }
    })
  }
} catch { codexhostDiscovery = null }

// Pin lane (Codex Pinned section + CodexHost `pinned`). A failed load keeps
// the legacy global-state mirror as the only native pin source and disables
// the outbound pin write, which is the pre-lane baseline.
let codexPinBridgeModule = null
try {
  try {
    codexPinBridgeModule = require('./codex/pin-bridge.cjs')
  } catch {}
  if (!codexPinBridgeModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        codexPinBridgeModule = require(path.join(base, 'codex', 'pin-bridge.cjs'))
        break
      } catch {}
    }
  }
  if (typeof codexPinBridgeModule?.createCodexNativePinObserver !== 'function') codexPinBridgeModule = null
} catch { codexPinBridgeModule = null }

/** Provider pin evidence triple for every producer; a failed module load reports "no lane". */
function companionProviderPinFields(input) {
  return typeof codexPinBridgeModule?.providerPinFields === 'function'
    ? codexPinBridgeModule.providerPinFields(input)
    : { providerPin: null, providerPinOrder: input?.fallbackOrder, providerPinAuthority: '' }
}


// A failed load degrades to the bare minimum safe fields (`key` plus an
// `unavailable` unread authority) rather than a partial passthrough: this is
// an allowlist gate between an internal record and the renderer, so an
// unvalidated field must never leak through just because the validator
// could not be loaded.
let codexActivityPublicProjection = null
try {
  let activityProjectionModule = null
  try {
    activityProjectionModule = require('./codex/activity-public-projection.cjs')
  } catch {}
  if (!activityProjectionModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        activityProjectionModule = require(path.join(base, 'codex', 'activity-public-projection.cjs'))
        break
      } catch {}
    }
  }
  if (typeof activityProjectionModule?.createCodexActivityPublicProjection === 'function') {
    codexActivityPublicProjection = activityProjectionModule.createCodexActivityPublicProjection({
      record: codexRecord,
      timestampMs: codexTimestampMs
    })
  }
} catch { codexActivityPublicProjection = null }
function codexPlatformPath() {
  return codexLaunchContext ? codexLaunchContext.codexPlatformPath() : (process.platform === 'win32' ? path.win32 : path)
}

function codexLaunchPlan(candidate, source = 'unknown', detected = false) {
  if (codexLaunchContext) return codexLaunchContext.codexLaunchPlan(candidate, source, detected)
  const command = candidate || 'codex'
  return { command, argsPrefix: [], key: command, source, detected }
}

async function resolveCodexProxyEnvironment() {
  return codexProxyDiscovery ? codexProxyDiscovery.resolveCodexProxyEnvironment() : {}
}

// A failed load leaves every rollout tail unreadable rather than misread: an
// `unknown` answer makes callers widen the tail and then abstain, which is the
// same path a genuinely inconclusive tail takes.
function codexRolloutPendingUserInputStateText(text, initialCorrelations, knownTurnId, previousQuestions, previousTerminal, previousOverflow, previousFinalAnswer) {
  return codexRolloutEvidence
    ? codexRolloutEvidence.codexRolloutPendingUserInputStateText(text, initialCorrelations, knownTurnId, previousQuestions, previousTerminal, previousOverflow, previousFinalAnswer)
    : { known: false, pending: false, correlations: new Set(), edge: 'none', waitingSince: 0 }
}

function codexRolloutHasPendingUserInputText(text) {
  return codexRolloutEvidence ? codexRolloutEvidence.codexRolloutHasPendingUserInputText(text) : false
}

function codexRolloutTimestampMs(...values) {
  return codexRolloutEvidence ? codexRolloutEvidence.codexRolloutTimestampMs(...values) : 0
}

function codexRolloutPendingPlanStateText(text) {
  return codexRolloutEvidence
    ? codexRolloutEvidence.codexRolloutPendingPlanStateText(text)
    : { known: false, pending: false, planReady: false, planLifecycleState: 'unknown', planLifecycleRevision: 0, planClearReason: '', turnMode: 'unknown' }
}
const CODEX_ACTION_RUNNER_MIN_WIDTH = codexRunnerBounds?.CODEX_ACTION_RUNNER_MIN_WIDTH ?? 720
const CODEX_ACTION_RUNNER_MIN_HEIGHT = codexRunnerBounds?.CODEX_ACTION_RUNNER_MIN_HEIGHT ?? 420

function orcaUnavailable(shape) {
  const message = `Orca 模块未加载：${orcaBridgeLoadError || 'unknown error'}`
  if (shape === 'inventory') {
    return { revision: '', available: false, reason: 'unknown', sessions: [], truncated: false, readAt: Date.now() }
  }
  if (shape === 'environment') {
    return { available: false, reason: 'unknown', sessionCount: 0, cliPath: '', readAt: Date.now() }
  }
  if (shape === 'archive') return { outcome: 'failed', errorCode: 'archive-unavailable', message }
  if (shape === 'pin') return { outcome: 'failed', errorCode: 'pin-unavailable', message }
  return { outcome: 'unavailable', confirmsRead: false, message }
}

function cursorUnavailable(shape) {
  const message = `Cursor 模块未加载：${cursorBridgeLoadError || 'unknown error'}`
  if (shape === 'inventory') {
    return { revision: '', available: false, reason: 'unknown', sessions: [], truncated: false, readAt: Date.now() }
  }
  if (shape === 'environment') {
    return { available: false, reason: 'unknown', sessionCount: 0, readAt: Date.now(), hooks: 'unknown' }
  }
  if (shape === 'register') {
    return { ok: false, message }
  }
  if (shape === 'archive') return { outcome: 'failed', errorCode: 'archive-unavailable', message }
  return { outcome: 'unavailable', confirmsRead: false, message }
}

function claudeUnavailable(shape) {
  const message = `Claude 模块未加载：${claudeBridgeLoadError || 'unknown error'}`
  if (shape === 'snapshot') return { version: 1, revision: '', sessions: [], truncated: false, quota: null, readAt: Date.now() }
  if (shape === 'environment') {
    return { version: 1, installed: false, homeReady: false, authenticated: false, cliVersion: '', hooks: 'unknown', statusline: 'unknown', checkedAt: Date.now() }
  }
  if (shape === 'open') return { outcome: 'unavailable', confirmsRead: false, message }
  if (shape === 'archive') return { outcome: 'failed', message }
  return { ok: false, message }
}

function unavailableWindowCapability(reason = '') {
  return {
    platform: 'unsupported',
    bridgeRevision: WINDOW_BRIDGE_REVISION,
    supported: false,
    permission: 'unsupported',
    canList: false,
    canActivate: false,
    canClose: false,
    canAlwaysOnTop: false,
    reason: reason || '窗口子系统未加载'
  }
}
const CODEX_ACTION_RUNNER_CHANNELS = {
  snapshot: 'eypc-action-runner:snapshot',
  log: 'eypc-action-runner:log',
  logRequest: 'eypc-action-runner:log-request',
  action: 'eypc-action-runner:action',
  snapshotRequest: 'eypc-action-runner:snapshot-request',
  hide: 'eypc-action-runner:hide',
  dragStart: 'eypc-action-runner:drag-start',
  dragMove: 'eypc-action-runner:drag-move',
  dragEnd: 'eypc-action-runner:drag-end',
  resizeStart: 'eypc-action-runner:resize-start',
  resizeMove: 'eypc-action-runner:resize-move',
  resizeEnd: 'eypc-action-runner:resize-end',
  resizeCancel: 'eypc-action-runner:resize-cancel'
}
const CODEX_ACTION_RUNNER_STORAGE_KEY = 'eypc/codex/action-runner/v1'
let lastEnterPayload = null
const enterPayloadListeners = new Set()
let mqttSqliteAdapter = null
let mqttStorageLastError = ''
let mqttMigratedLegacyArchive = false
let codexProcess = null
const codexStartupState = { generation: 0 }
let codexLaunchKey = ''
let codexStartupHint = ''
let codexReadyPromise = null
let codexRpcId = 0
let codexRpcBuffer = ''
let codexNativePlanExecutionCapabilityPromise = null
let codexNativePlanExecutionCapability = null
const codexRpcPending = new Map()
const codexThreadActions = new Map()
const companionCodexOpenEntries = new Map()
const codexProjectActions = new Map()
const codexActivityListeners = new Set()
let codexActivityInventory = new Map()
let codexActivityThreadIds = new Map()
let codexActivitySourceFingerprint = ''
let codexActivityGeneration = 0
let codexDedupInventoryGeneration = -1
const codexActivitySemanticFingerprints = new Map()
const codexInteractionSemanticFingerprints = new Map()
const codexCompleteRequestSetRevisions = new Map()
let codexRequestSetProviderEpoch
let codexActivityBridgeFingerprint = ''
let codexInventoryRefreshPending = false
let codexInventoryMembershipGeneration = 0
let codexPinObserver = null
let codexPinStateWatcher = null
let codexPinSqliteHome = ''
let codexInventoryMembershipReconcileInFlight = null
let codexInventoryMembershipReconcilePending = false
let codexInventoryMembershipForcePending = false
const codexInventoryMembershipWatchers = new Map()
const codexInventoryMembershipStatPaths = new Set()
const CODEX_WATCHED_ROLLOUT_LIMIT = 100
const CODEX_WATCHED_ROLLOUT_WAKE_DELAYS_MS = [300, 1_000, 3_000]
const CODEX_TARGETED_INVENTORY_BATCH_SIZE = 4
const CODEX_TARGETED_INVENTORY_BATCH_LIMIT = 4
const CODEX_INVENTORY_RECHECK_DEADLINE_MS = 1_000
const CODEX_NATIVE_INDEX_WAKE_DELAY_MS = 80
const CODEX_INVENTORY_PROJECTION_SLICE_MS = 16
let codexNativeIndexTimers = { setTimeout, clearTimeout }
try { codexNativeIndexTimers = require('node:timers') } catch {}
const codexWatchedRolloutCandidates = new Map()
let codexWatchedRolloutWakeTimer = null
const codexTargetedInventoryPending = new Map()
const codexTargetedInventoryFences = new Map()
const codexTargetedInventoryReads = new Map()
let codexInventoryRelationRevision = 0
let codexInventoryArchiveRevision = 0
let codexNativeInventoryWake = null
let codexNativeInventoryWakePending = false
let codexNativeInventorySample = null
let codexNativeInventoryPrimed = null
let codexNativeInventoryCoverageWake = null
let codexNativeRosterRefreshVersion = null
let codexLastNativeInventoryCoverageAt = 0
const codexLocalArchiveRecoverySuppressions = new Set()
let codexLiveEvidenceSequence = 0
let codexCausalDomain = crypto.randomBytes(16).toString('hex')
const codexSourceIdentityPublishes = new Map()
let codexActivityDecisionCounters = {
  liveEpochOpened: 0,
  hydrationActiveDeferred: 0,
  staleTurnDiscarded: 0,
  branchTerminalDeferred: 0,
  snapshotConflictSuppressed: 0,
  missingMappingRetained: 0,
  waitingEdgeResubscribe: 0,
  waitingEdgeRecoveryExpired: 0
}
const CODEX_MISSING_ACTIVITY_MAPPING_RETENTION_MS = 120_000
const CODEX_DESKTOP_SIDE_RELATION_LIMIT = 1_000
const CODEX_PRIVATE_BRANCH_TERMINAL_LIMIT = 2_000
const CODEX_DESKTOP_OPENED_READ_LIMIT = 1_000
const CODEX_DESKTOP_PROVISIONAL_FOLLOW_LIMIT = 1_000
const CODEX_ROLLOUT_PENDING_INPUT_TAIL_BYTES = 4 * 1024 * 1024
const CODEX_ROLLOUT_PENDING_PLAN_TAIL_BYTES = [256 * 1024, 1024 * 1024, 4 * 1024 * 1024]
const CODEX_ROLLOUT_FILE_WATCH_LIMIT = 64
const CODEX_ROLLOUT_PROCESS_PROBE_MS = 1_000
const CODEX_ROLLOUT_SIDE_ACTIVITY_MAX_AGE_MS = 120_000
const CODEX_COLD_ROLLOUT_PROBE_TIMEOUT_MS = 750
let codexDesktopBridge = null
// Process-private Kernel owner. Declared before Provider callbacks so an early
// Desktop/App Server event can safely no-op until Kernel construction finishes.
let companionTaskKernel = null
// Recovery hints intentionally survive Desktop/App Server bridge teardown
// inside this preload process. They carry topology only: never live state,
// unread state, prompts, or Renderer-visible identifiers. RAW-181 additionally
// mirrors them as bounded persisted hints (threadId/parentThreadId/observedAt
// only) so a fresh preload process can re-follow a Desktop-only Side child;
// the restored hint asserts no state until the existing follow plus targeted
// latest-Turn verification confirms it.
const codexDesktopSideRelations = new Map()
const codexDesktopSideRelationObservedAt = new Map()
let codexDesktopSideRelationHintsRestored = false
let codexDesktopSideRelationPersistTimer = null
// Verified App Server inventory topology is kept separately from Desktop
// recovery hints. It is process-private and only contributes anonymized branch
// evidence to the parent task; Side Chat IDs never become public rows.
const codexInventorySideRelations = new Map()
const codexInventorySideBranchEvidence = new Map()
let codexSideRootsIndex = null
let codexSpawnEdgeRead = null
let codexAttachedSideWake = null
let codexAttachedSideRead = null
// Null means no complete App Server inventory has been accepted in this
// process generation yet. A Set (including an empty Set) is a positive,
// complete membership observation used only for stale Desktop Side recovery.
let codexCompleteInventoryThreadIds = null
let codexVerifiedOfficialThreadIds = null
let codexVerifiedOfficialRosterScope = null
let codexAppServerRosterIdentity = ''
let codexVerifiedTurnInventoryFingerprint = ''
let codexVerifiedInventoryInFlight = null
let codexRosterForPreflight = null
const codexThreadListSamples = new Map()
const codexRosterReadCounts = { activity: 0, archive: 0, index: 0 }
let codexThreadListVersion = 0
let codexInventoryListVersion = -1
const codexRetiredThreadIds = new Map()
// Raw branch IDs and exact terminal evidence remain Host-only. The V7 evidence
// adapter hashes branch refs before the single Provider batch reaches Kernel.
const codexPrivateBranchTerminals = new Map()
const codexAppServerSideActivities = new Map()
// Reserved for a future native-visible read receipt. Deep-link dispatch must
// never populate this map: only a concrete native receipt may acknowledge the
// currently observed completion. The receipt remains process-local.
const codexDesktopOpenedReadAcknowledgements = new Map()
const codexThreadTurnStatusCache = new Map()
const codexThreadTurnStatusDirty = new Map()
let codexThreadTurnStatusDirtyGeneration = 0
// Goal evidence is process-private. Entries contain only a finite status,
// updatedAt/freshness and causal sequence; objective, budgets, usage and raw
// response objects never enter this cache or cross the Bridge.
const codexThreadGoalCache = new Map()
const codexThreadGoalRefreshes = new Map()
let codexThreadGoalRpcAvailable = null
let codexThreadGoalGeneration = 0
const codexThreadFirstPromptCache = new Map()
const codexThreadPendingInputCache = new Map()
const codexThreadPendingPlanCache = new Map()
const codexRolloutDecisionTrackers = new Map()
const codexDeferredRolloutObservations = new Map()
const codexRolloutFileWatchers = new Map()
let codexRolloutProcessProbeTimer = null
let codexRolloutProcessProbeInFlight = false
let codexRolloutProcessProbePending = false
let codexRolloutProcessProbeGeneration = 0
let codexThreadTurnStatusRpcAvailable = null
let codexThreadFirstPromptScanRunning = false
let codexThreadFirstPromptScanGeneration = 0
const codexActionRunnerActionListeners = new Set()
let codexActionRunnerWindow = null
let codexActionRunnerCatalog = { version: 1, projects: [], generatedAt: 0 }
let codexActionRunnerQuickJumpBindings
let codexActionRunnerPreference = { pinned: false, view: 'records', runtimeByProject: {} }
let codexActionRunnerPreferenceLoaded = false
let codexActionRunnerForceClose = false
let codexActionRunnerVisible = false
let codexActionRunnerDrag = null
let codexActionRunnerResize = null
let codexNodeRuntimeDiscoveryCache = { expiresAt: 0, candidates: [] }

function run(command, args) {
  return new Promise((resolve) => {
    execFile(command, args, { windowsHide: true, timeout: 10_000 }, (error, stdout, stderr) => {
      resolve({ ok: !error, command, stdout: String(stdout || ''), stderr: String(stderr || ''), error: error ? String(error.message || error) : '' })
    })
  })
}

async function runFirst(plans) {
  let last = null
  for (const plan of plans) {
    const result = await run(plan.command, plan.args)
    last = result
    if (result.ok) return result
  }
  return last || { ok: false, stdout: '', stderr: '', error: 'no command candidates' }
}

function scanPlans() {
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows'
    return [
      { command: `${systemRoot}\\System32\\netstat.exe`, args: ['-ano', '-p', 'tcp'] },
      { command: 'netstat', args: ['-ano', '-p', 'tcp'] }
    ]
  }
  return [
    { command: '/usr/sbin/lsof', args: ['-nP', '-iTCP', '-sTCP:LISTEN'] },
    { command: '/usr/bin/lsof', args: ['-nP', '-iTCP', '-sTCP:LISTEN'] },
    { command: 'lsof', args: ['-nP', '-iTCP', '-sTCP:LISTEN'] }
  ]
}

function killPlans(pid, force) {
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows'
    const args = ['/PID', String(pid), '/T', ...(force ? ['/F'] : [])]
    return [
      { command: `${systemRoot}\\System32\\taskkill.exe`, args },
      { command: 'taskkill', args }
    ]
  }
  const args = [force ? '-KILL' : '-TERM', String(pid)]
  return [
    { command: '/bin/kill', args },
    { command: 'kill', args }
  ]
}

function portFromAddress(value) {
  const match = String(value || '').match(/:(\d+)(?:\s|\)|$)/)
  return match ? Number(match[1]) : null
}

function dedupePorts(items) {
  const byKey = new Map()
  for (const item of items) {
    const key = `${item.pid}:${item.port}:${item.protocol}`
    const existing = byKey.get(key)
    if (!existing) {
      byKey.set(key, { ...item, id: key })
      continue
    }
    const addresses = Array.from(new Set([...String(existing.address || '').split(' · '), item.address].map((value) => String(value || '').trim()).filter(Boolean)))
    byKey.set(key, {
      ...existing,
      command: existing.command || item.command,
      user: existing.user || item.user,
      state: existing.state || item.state,
      address: addresses.join(' · ')
    })
  }
  return Array.from(byKey.values())
}

function parseLsof(output) {
  const rows = String(output || '')
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      const parts = line.split(/\s+/)
      if (parts.length < 9 || !line.includes('(LISTEN)')) return []
      const pid = Number(parts[1])
      const port = portFromAddress(parts.slice(8).join(' '))
      if (!Number.isInteger(pid) || !port) return []
      return [{ id: `${pid}:${port}:tcp`, pid, port, command: parts[0], user: parts[2], address: parts.slice(8).join(' ').replace(/\s*\(LISTEN\)\s*$/, ''), protocol: 'tcp', state: 'LISTEN' }]
    })
  return dedupePorts(rows)
}

function parseNetstat(output) {
  const rows = String(output || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^TCP\s+/i.test(line) && /\bLISTENING\b/i.test(line))
    .flatMap((line) => {
      const parts = line.split(/\s+/)
      const pid = Number(parts[parts.length - 1])
      const port = portFromAddress(parts[1])
      if (!Number.isInteger(pid) || !port) return []
      return [{ id: `${pid}:${port}:tcp`, pid, port, command: `pid-${pid}`, address: parts[1], protocol: 'tcp', state: 'LISTEN' }]
    })
  return dedupePorts(rows)
}

async function scanPorts() {
  const result = await runFirst(scanPlans())
  if (!result.ok) {
    console.warn('[EyPc] port scan failed:', result.error || result.stderr)
    return []
  }
  return process.platform === 'win32' ? parseNetstat(result.stdout) : parseLsof(result.stdout)
}

async function killProcess(request) {
  const pid = Math.max(0, Math.trunc(Number(request && request.pid) || 0))
  const port = Math.max(0, Math.trunc(Number(request && request.port) || 0))
  const force = Boolean(request && request.force)
  const current = await scanPorts()
  if (!current.some((item) => item.pid === pid && item.port === port)) {
    return { ok: false, pid, port, force, error: 'PID no longer owns target port' }
  }
  const result = await runFirst(killPlans(pid, force))
  return { ok: result.ok, pid, port, force, error: result.ok ? undefined : result.error || result.stderr || 'kill failed' }
}

function readState() {
    const freezeSpan = freezeTrace.begin('main.read-state')
    try {
  try {
    if (!globalThis.utools || !globalThis.utools.dbStorage) return null
    return globalThis.utools.dbStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }

    } finally { freezeTrace.end(freezeSpan) }
  }

function writeState(state) {
    const freezeSpan = freezeTrace.begin('main.write-state')
    try {
  const startedAt = Date.now()
  try {
    if (!globalThis.utools || !globalThis.utools.dbStorage) {
      try {
        runtimeDiagnostics.record?.({
          level: 'error',
          scope: 'state-storage',
          event: 'application-state-write',
          outcome: 'failed',
          code: 'storage-unavailable',
          durationMs: Date.now() - startedAt
        })
      } catch {}
      return false
    }
    globalThis.utools.dbStorage.setItem(STORAGE_KEY, state)
  } catch (error) {
    try {
      runtimeDiagnostics.record?.({
        level: 'error',
        scope: 'state-storage',
        event: 'application-state-write',
        outcome: 'failed',
        code: fileErrorCode(error),
        durationMs: Date.now() - startedAt
      })
    } catch {}
    return false
  }
  try {
    runtimeDiagnostics.configure?.(state?.settings?.runtimeDiagnostics)
    runtimeDiagnostics.record?.({
      level: 'debug',
      scope: 'state-storage',
      event: 'application-state-write',
      outcome: 'persisted',
      durationMs: Date.now() - startedAt,
      details: { updatedAt: state?.updatedAt, activeTab: state?.activeTab }
    })
  } catch {}
  return true

    } finally { freezeTrace.end(freezeSpan) }
  }

// A failed load treats every candidate as an unusable preference (''):
// callers already read an empty preference as "fall through to automatic
// detection," the same outcome an unset preference produces.
function normalizeCodexLaunchPathPreference(value) {
  return codexLaunchPathPreference ? codexLaunchPathPreference.normalizeCodexLaunchPathPreference(value) : ''
}

function readCodexLaunchPathPreference() {
  return codexLaunchPathPreference ? codexLaunchPathPreference.readCodexLaunchPathPreference() : ''
}

function writeCodexLaunchPathPreference(pathValue) {
  try {
    if (!globalThis.utools || !globalThis.utools.dbStorage) return false
    const path = normalizeCodexLaunchPathPreference(pathValue)
    globalThis.utools.dbStorage.setItem(CODEX_LAUNCH_PATH_STORAGE_KEY, path ? { version: 1, path } : { version: 1 })
    return true
  } catch {
    return false
  }
}

function codexLaunchPathIsFile(pathValue) {
  return codexLaunchPathPreference ? codexLaunchPathPreference.codexLaunchPathIsFile(pathValue) : false
}

function readLegacyMqttArchive() {
  try {
    if (!globalThis.utools || !globalThis.utools.dbStorage) return null
    return globalThis.utools.dbStorage.getItem(MQTT_ARCHIVE_STORAGE_KEY)
  } catch {
    return null
  }
}

function writeLegacyMqttArchive(archive) {
  try {
    if (!globalThis.utools || !globalThis.utools.dbStorage) return false
    globalThis.utools.dbStorage.setItem(MQTT_ARCHIVE_STORAGE_KEY, archive)
    return true
  } catch {
    return false
  }
}

function archiveHasData(archive) {
  return Boolean(
    archive &&
    typeof archive === 'object' &&
    (
      (Array.isArray(archive.connectionSnapshots) && archive.connectionSnapshots.length > 0) ||
      (Array.isArray(archive.sessions) && archive.sessions.length > 0) ||
      (Array.isArray(archive.publishTemplates) && archive.publishTemplates.length > 0) ||
      (Array.isArray(archive.publishDraftHistory) && archive.publishDraftHistory.length > 0)
    )
  )
}

function defaultMqttArchive() {
  return { version: 1, connectionSnapshots: [], sessions: [], publishTemplates: [], publishDraftHistory: [] }
}

function resolveMqttSqlitePath() {
  const explicitPath = process.env && typeof process.env.EYPC_MQTT_DB_PATH === 'string'
    ? process.env.EYPC_MQTT_DB_PATH.trim()
    : ''
  if (explicitPath) return explicitPath
  let baseDir = ''
  try {
    if (globalThis.utools && typeof globalThis.utools.getPath === 'function') {
      baseDir = String(globalThis.utools.getPath('userData') || '').trim()
    }
  } catch {}
  if (!baseDir) {
    try {
      baseDir = path.join(os.homedir(), '.eypc')
    } catch {
      baseDir = path.join(process.cwd(), '.eypc')
    }
  }
  return path.join(baseDir, 'mqtt-archive.sqlite')
}

function resolveCursorDataDirectory() {
  let baseDir = ''
  try {
    if (globalThis.utools && typeof globalThis.utools.getPath === 'function') {
      baseDir = String(globalThis.utools.getPath('userData') || '').trim()
    }
  } catch {}
  if (!baseDir) {
    try {
      baseDir = path.join(os.homedir(), '.eypc')
    } catch {
      baseDir = path.join(process.cwd(), '.eypc')
    }
  }
  return path.join(baseDir, 'cursor-companion')
}

function resolveClaudeDataDirectory() {
  let baseDir = ''
  try {
    if (globalThis.utools && typeof globalThis.utools.getPath === 'function') {
      baseDir = String(globalThis.utools.getPath('userData') || '').trim()
    }
  } catch {}
  if (!baseDir) {
    try {
      baseDir = path.join(os.homedir(), '.eypc')
    } catch {
      baseDir = path.join(process.cwd(), '.eypc')
    }
  }
  return path.join(baseDir, 'claude-companion')
}

function resolveMqttUserDataDir() {
    const freezeSpan = freezeTrace.begin('main.resolve-mqtt-user-data-dir')
    try {
  try {
    if (globalThis.utools && typeof globalThis.utools.getPath === 'function') {
      const userData = String(globalThis.utools.getPath('userData') || '').trim()
      if (userData) return userData
    }
  } catch {}
  try {
    return path.dirname(resolveMqttSqlitePath())
  } catch {}
  try {
    return path.join(os.homedir(), '.eypc')
  } catch {
    return path.join(process.cwd(), '.eypc')
  }

    } finally { freezeTrace.end(freezeSpan) }
  }

function resolveRuntimeDiagnosticsDirectory() {
  return path.join(resolveMqttUserDataDir(), 'eypc-diagnostics')
}

const runtimeDiagnosticsDirectory = resolveRuntimeDiagnosticsDirectory()
let runtimeDiagnostics = {
  revision: 'eypc-runtime-diagnostics-v3',
  record: () => null,
  configure: () => null,
  cleanup: () => false,
  flush: () => Promise.resolve(false),
  ensureDirectory: () => false,
  snapshot: () => ({
    revision: 'eypc-runtime-diagnostics-v3',
    status: 'unavailable',
    updatedAt: 0,
    sessionId: '',
    processId: process.pid,
    settings: { enabled: true, level: 'debug', userConfigured: false, defaultsRevision: 3 },
    directory: runtimeDiagnosticsDirectory,
    activeFile: '',
    totals: { events: 0, filtered: 0, debug: 0, info: 0, error: 0, slow: 0, writeFailures: 0 },
    storage: { fileCount: 0, totalBytes: 0, maxFileBytes: 8 * 1024 * 1024, maxTotalBytes: 64 * 1024 * 1024, retentionDays: 14 },
    recent: []
  })
}
try {
  let diagnosticsModule = null
  for (const base of [
    typeof __dirname === 'string' ? __dirname : '',
    process.cwd(),
    path.join(process.cwd(), 'preload'),
    path.join(process.cwd(), 'public')
  ].filter(Boolean)) {
    try {
      diagnosticsModule = require(path.join(base, 'diagnostics.cjs'))
      if (typeof diagnosticsModule?.createRuntimeDiagnostics === 'function') break
    } catch {}
  }
  if (typeof diagnosticsModule?.createRuntimeDiagnostics === 'function') {
    runtimeDiagnostics = diagnosticsModule.createRuntimeDiagnostics({
      fs,
      path,
      directory: runtimeDiagnosticsDirectory,
      settings: readState()?.settings?.runtimeDiagnostics
    })
  }
} catch {}

const codexRuntimeDiagnostics = codexCliModules.load('runtime-diagnostics.cjs', 'createCodexRuntimeDiagnostics', {
  runtimeDiagnostics, startCodexServer, sendCodexRpc, process, modules: codexCliModules.summary,
  recordStreamAdmission: event => companionTaskStateBridge?.recordReceipt(event)
}, true)
const codexDesktopTaskTurn = codexCliModules.load('desktop-task-turn.cjs', 'createCodexDesktopTaskTurn', {
  getBridge: () => codexEnsureDesktopBridge(), crypto, setTimeout, clearTimeout
}, true)
runtimeDiagnostics.record({
  level: codexCliModules.summary().some((entry) => entry.state !== 'loaded') ? 'error' : 'info',
  scope: 'task-recovery', event: 'codex-cli-modules', outcome: 'observed',
  details: { modules: codexCliModules.summary() }
})

async function openRuntimeDiagnosticsDirectory() {
  const startedAt = Date.now()
  const ensured = runtimeDiagnostics.ensureDirectory?.() === true
  try {
    const result = await openFavoritePath(runtimeDiagnosticsDirectory)
    runtimeDiagnostics.record?.({
      level: result.outcome === 'failed' ? 'error' : 'info',
      scope: 'runtime-diagnostics',
      event: 'open-directory',
      outcome: result.outcome,
      ...(result.errorCode ? { code: result.errorCode } : {}),
      durationMs: Date.now() - startedAt,
      details: { directory: runtimeDiagnosticsDirectory, ensured }
    })
    return result
  } catch (error) {
    runtimeDiagnostics.record?.({
      level: 'error',
      scope: 'runtime-diagnostics',
      event: 'open-directory',
      outcome: 'failed',
      code: fileErrorCode(error),
      durationMs: Date.now() - startedAt,
      details: { directory: runtimeDiagnosticsDirectory, ensured }
    })
    throw error
  }
}

function currentRuntimeDiagnosticsFile() {
  const activeFile = String(runtimeDiagnostics.snapshot?.()?.activeFile || '').trim()
  if (!activeFile) return ''
  if (path.dirname(activeFile) !== runtimeDiagnosticsDirectory) return ''
  return /^runtime-[0-9]+-[0-9]+\.jsonl$/.test(path.basename(activeFile)) ? activeFile : ''
}

async function openRuntimeDiagnosticsFile() {
  const startedAt = Date.now()
  await runtimeDiagnostics.flush?.()
  const activeFile = currentRuntimeDiagnosticsFile()
  if (!activeFile) {
    return fileActionResult('failed', { errorCode: 'not-found', message: 'runtime diagnostics file has not been created' })
  }
  try {
    const result = await openFavoritePath(activeFile)
    runtimeDiagnostics.record?.({
      level: result.outcome === 'failed' ? 'error' : 'info',
      scope: 'runtime-diagnostics',
      event: 'open-file',
      outcome: result.outcome,
      ...(result.errorCode ? { code: result.errorCode } : {}),
      durationMs: Date.now() - startedAt,
      details: { activeFile }
    })
    return result
  } catch (error) {
    runtimeDiagnostics.record?.({
      level: 'error',
      scope: 'runtime-diagnostics',
      event: 'open-file',
      outcome: 'failed',
      code: fileErrorCode(error),
      durationMs: Date.now() - startedAt,
      details: { activeFile }
    })
    throw error
  }
}

function clearRuntimeDiagnosticsFiles() {
  return typeof runtimeDiagnostics.clear === 'function'
    ? runtimeDiagnostics.clear()
    : { outcome: 'unavailable', removedFiles: 0, failedFiles: 0, remainingFiles: 0, remainingBytes: 0 }
}

function resolveMqttSecretsPath() {
  const explicitPath = process.env && typeof process.env.EYPC_MQTT_SECRETS_PATH === 'string'
    ? process.env.EYPC_MQTT_SECRETS_PATH.trim()
    : ''
  return explicitPath || path.join(resolveMqttUserDataDir(), MQTT_SECRETS_FILE_NAME)
}

function resolveMqttSecretsKeyPath() {
  return path.join(path.dirname(resolveMqttSecretsPath()), MQTT_SECRETS_KEY_FILE_NAME)
}

function normalizeSqliteArchiveInput(archive) {
  const source = archive && typeof archive === 'object' ? archive : {}
  return {
    version: 1,
    connectionSnapshots: Array.isArray(source.connectionSnapshots) ? source.connectionSnapshots : [],
    sessions: Array.isArray(source.sessions) ? source.sessions : [],
    publishTemplates: Array.isArray(source.publishTemplates) ? source.publishTemplates : [],
    publishDraftHistory: Array.isArray(source.publishDraftHistory) ? source.publishDraftHistory : []
  }
}

function ensureMqttSqliteSchema(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS connection_snapshots (
      id TEXT PRIMARY KEY,
      updated_at INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL,
      started_at INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      direction TEXT NOT NULL,
      timestamp INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS publish_templates (
      id TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS publish_draft_history (
      id TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL
    );
  `)
}

function createMqttSqliteAdapter() {
  try {
    const sqlite = require('node:sqlite')
    const DatabaseSync = sqlite && sqlite.DatabaseSync
    if (typeof DatabaseSync !== 'function') throw new Error('node:sqlite DatabaseSync unavailable')
    const dbPath = resolveMqttSqlitePath()
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
    const db = new DatabaseSync(dbPath)
    ensureMqttSqliteSchema(db)

    const writeMeta = db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
    const deleteMeta = db.prepare('DELETE FROM meta WHERE key = ?')
    const readConnections = db.prepare('SELECT id, data_json FROM connection_snapshots ORDER BY updated_at DESC, id ASC')
    const readSessions = db.prepare('SELECT id, data_json FROM sessions ORDER BY started_at DESC, id ASC')
    const readMessages = db.prepare('SELECT id, session_id, data_json FROM messages ORDER BY timestamp ASC, id ASC')
    const readTemplates = db.prepare('SELECT id, data_json FROM publish_templates ORDER BY updated_at DESC, id ASC')
    const readDraftHistory = db.prepare('SELECT id, data_json FROM publish_draft_history ORDER BY updated_at DESC, id ASC')
    const deleteConnection = db.prepare('DELETE FROM connection_snapshots WHERE id = ?')
    const deleteSession = db.prepare('DELETE FROM sessions WHERE id = ?')
    const deleteMessage = db.prepare('DELETE FROM messages WHERE id = ?')
    const deleteTemplate = db.prepare('DELETE FROM publish_templates WHERE id = ?')
    const deleteDraftHistory = db.prepare('DELETE FROM publish_draft_history WHERE id = ?')
    const insertConnection = db.prepare('INSERT OR REPLACE INTO connection_snapshots (id, updated_at, data_json) VALUES (?, ?, ?)')
    const insertSession = db.prepare('INSERT OR REPLACE INTO sessions (id, connection_id, started_at, data_json) VALUES (?, ?, ?, ?)')
    const insertMessage = db.prepare('INSERT OR REPLACE INTO messages (id, session_id, connection_id, direction, timestamp, data_json) VALUES (?, ?, ?, ?, ?, ?)')
    const insertTemplate = db.prepare('INSERT OR REPLACE INTO publish_templates (id, connection_id, updated_at, data_json) VALUES (?, ?, ?, ?)')
    const insertDraftHistory = db.prepare('INSERT OR REPLACE INTO publish_draft_history (id, connection_id, updated_at, data_json) VALUES (?, ?, ?, ?)')

    function parseRow(row) {
      try { return JSON.parse(String(row && row.data_json || '{}')) } catch { return null }
    }

    function sessionData(session) {
      const data = { ...session }
      delete data.messages
      return data
    }

    function syncRows(existingRows, items, serialize, upsert, remove) {
      const existing = new Map(existingRows.map((row) => [String(row.id), String(row.data_json || '')]))
      const nextIds = new Set()
      for (const item of items) {
        if (!item || !item.id) continue
        const id = String(item.id)
        const serialized = JSON.stringify(serialize(item))
        nextIds.add(id)
        if (existing.get(id) !== serialized) upsert(item, serialized)
      }
      for (const id of existing.keys()) {
        if (!nextIds.has(id)) remove.run(id)
      }
    }

    function beginTransaction(run) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const result = run()
        writeMeta.run('updated_at', String(Date.now()))
        deleteMeta.run('archive_json')
        db.exec('COMMIT')
        return result
      } catch (error) {
        try { db.exec('ROLLBACK') } catch {}
        throw error
      }
    }

    function writeArchiveToSqlite(archive) {
      const normalized = normalizeSqliteArchiveInput(archive)
      return beginTransaction(() => {
        syncRows(readConnections.all(), normalized.connectionSnapshots, (item) => item, (item, serialized) => {
          insertConnection.run(String(item.id), Math.trunc(Number(item.updatedAt) || 0), serialized)
        }, deleteConnection)
        syncRows(readSessions.all(), normalized.sessions, sessionData, (item, serialized) => {
          insertSession.run(String(item.id), String(item.connectionId || ''), Math.trunc(Number(item.startedAt) || 0), serialized)
        }, deleteSession)
        const messages = normalized.sessions.flatMap((session) => (Array.isArray(session && session.messages)
          ? session.messages.map((message) => ({
            ...message,
            sessionId: message && message.sessionId || session.id,
            connectionId: message && message.connectionId || session.connectionId
          }))
          : []))
        syncRows(readMessages.all(), messages, (item) => item, (item, serialized) => {
          insertMessage.run(String(item.id), String(item.sessionId || ''), String(item.connectionId || ''), String(item.direction || 'event'), Math.trunc(Number(item.timestamp) || 0), serialized)
        }, deleteMessage)
        syncRows(readTemplates.all(), normalized.publishTemplates, (item) => item, (item, serialized) => {
          insertTemplate.run(String(item.id), String(item.connectionId || ''), Math.trunc(Number(item.operatedAt || item.updatedAt) || 0), serialized)
        }, deleteTemplate)
        syncRows(readDraftHistory.all(), normalized.publishDraftHistory, (item) => item, (item, serialized) => {
          insertDraftHistory.run(String(item.id), String(item.connectionId || ''), Math.trunc(Number(item.updatedAt) || 0), serialized)
        }, deleteDraftHistory)
        return true
      })
    }

    function readArchiveTables() {
      const messagesBySession = new Map()
      for (const row of readMessages.all()) {
        const message = parseRow(row)
        if (!message) continue
        const sessionId = String(row.session_id || message.sessionId || '')
        const messages = messagesBySession.get(sessionId) || []
        messages.push(message)
        messagesBySession.set(sessionId, messages)
      }
      return normalizeSqliteArchiveInput({
        connectionSnapshots: readConnections.all().map(parseRow).filter(Boolean),
        sessions: readSessions.all().map((row) => {
          const session = parseRow(row)
          return session ? { ...session, messages: messagesBySession.get(String(row.id)) || [] } : null
        }).filter(Boolean),
        publishTemplates: readTemplates.all().map(parseRow).filter(Boolean),
        publishDraftHistory: readDraftHistory.all().map(parseRow).filter(Boolean)
      })
    }

    function readArchiveFromSqlite() {
      const current = readArchiveTables()
      if (archiveHasData(current)) return current
      const legacy = readLegacyMqttArchive()
      if (archiveHasData(legacy)) {
        writeArchiveToSqlite(legacy)
        mqttMigratedLegacyArchive = true
        writeMeta.run('migrated_legacy_archive_at', String(Date.now()))
        return normalizeSqliteArchiveInput(legacy)
      }
      return defaultMqttArchive()
    }

    function mutateArchive(input) {
      if (!input || input.revision !== 'mqtt-archive-mutation-v1' || input.kind !== 'append-message') return false
      const session = input.session
      const message = input.message
      if (!session || !session.id || !message || !message.id) return false
      return beginTransaction(() => {
        const snapshot = input.connectionSnapshot
        if (snapshot && snapshot.id) {
          insertConnection.run(String(snapshot.id), Math.trunc(Number(snapshot.updatedAt) || 0), JSON.stringify(snapshot))
        }
        insertSession.run(String(session.id), String(session.connectionId || ''), Math.trunc(Number(session.startedAt) || 0), JSON.stringify(sessionData(session)))
        insertMessage.run(String(message.id), String(message.sessionId || session.id), String(message.connectionId || session.connectionId || ''), String(message.direction || 'event'), Math.trunc(Number(message.timestamp) || 0), JSON.stringify(message))
        return true
      })
    }

    return {
      dbPath,
      readArchive: readArchiveFromSqlite,
      writeArchive: writeArchiveToSqlite,
      mutateArchive
    }
  } catch (error) {
    mqttStorageLastError = error instanceof Error ? error.message : String(error)
    return null
  }
}

function mqttSqlite() {
  if (mqttSqliteAdapter) return mqttSqliteAdapter
  mqttSqliteAdapter = createMqttSqliteAdapter()
  return mqttSqliteAdapter
}

function getMqttStorageStatus() {
  const adapter = mqttSqlite()
  if (adapter) {
    return {
      mode: 'sqlite',
      sqliteAvailable: true,
      dbPath: adapter.dbPath,
      migratedLegacyArchive: mqttMigratedLegacyArchive,
      ...(mqttStorageLastError ? { lastError: mqttStorageLastError } : {})
    }
  }
  return {
    mode: globalThis.utools && globalThis.utools.dbStorage ? 'legacy-dbStorage' : 'browser-localStorage',
    sqliteAvailable: false,
    migratedLegacyArchive: mqttMigratedLegacyArchive,
    ...(mqttStorageLastError ? { lastError: mqttStorageLastError } : {})
  }
}

function readMqttArchive() {
  const adapter = mqttSqlite()
  if (adapter) {
    try {
      return adapter.readArchive()
    } catch (error) {
      mqttStorageLastError = error instanceof Error ? error.message : String(error)
    }
  }
  return readLegacyMqttArchive()
}

function writeMqttArchive(archive) {
  const adapter = mqttSqlite()
  if (adapter) {
    try {
      return adapter.writeArchive(archive)
    } catch (error) {
      mqttStorageLastError = error instanceof Error ? error.message : String(error)
    }
  }
  return writeLegacyMqttArchive(archive)
}

function mutateMqttArchive(input) {
  const adapter = mqttSqlite()
  if (!adapter || typeof adapter.mutateArchive !== 'function') return false
  try {
    return adapter.mutateArchive(input) === true
  } catch (error) {
    mqttStorageLastError = error instanceof Error ? error.message : String(error)
    return false
  }
}

function normalizeMqttSecrets(value) {
  const source = value && typeof value === 'object' ? value : {}
  const candidate = source.version === 1 && source.secrets && typeof source.secrets === 'object'
    ? source.secrets
    : source
  return Object.fromEntries(Object.entries(candidate)
    .map(([key, secret]) => [String(key || '').trim(), secret])
    .filter(([key, secret]) => key && typeof secret === 'string' && secret.length > 0))
}

function isEncryptedMqttSecretsPayload(value) {
  return Boolean(value && typeof value === 'object' && value.version === MQTT_SECRETS_ENCRYPTION_VERSION && typeof value.data === 'string')
}

function mqttSecretsPlaintext(secrets) {
  return JSON.stringify({
    version: 1,
    secrets: normalizeMqttSecrets(secrets)
  })
}

function getElectronSafeStorage() {
  try {
    const electron = require('electron')
    const safeStorage = electron && electron.safeStorage
    if (!safeStorage || typeof safeStorage.encryptString !== 'function' || typeof safeStorage.decryptString !== 'function') return null
    if (typeof safeStorage.isEncryptionAvailable === 'function' && !safeStorage.isEncryptionAvailable()) return null
    return safeStorage
  } catch {
    return null
  }
}

function parseStoredMqttSecretsKey(raw) {
  const text = String(raw || '').trim()
  if (!text) return null
  try {
    const key = Buffer.from(text, 'base64')
    return key.length === 32 ? key : null
  } catch {
    return null
  }
}

function readOrCreateMqttSecretsKey() {
  const keyPath = resolveMqttSecretsKeyPath()
  try {
    const existing = parseStoredMqttSecretsKey(fs.readFileSync(keyPath, 'utf8'))
    if (existing) return existing
  } catch {}
  const key = crypto.randomBytes(32)
  fs.mkdirSync(path.dirname(keyPath), { recursive: true })
  fs.writeFileSync(keyPath, key.toString('base64'), { mode: 0o600 })
  try {
    fs.chmodSync(keyPath, 0o600)
  } catch {}
  return key
}

function encryptMqttSecretsPayload(secrets) {
  const plaintext = mqttSecretsPlaintext(secrets)
  const safeStorage = getElectronSafeStorage()
  if (safeStorage) {
    const encrypted = safeStorage.encryptString(plaintext)
    return {
      version: MQTT_SECRETS_ENCRYPTION_VERSION,
      crypto: 'electron-safe-storage',
      encoding: 'base64',
      data: Buffer.from(encrypted).toString('base64')
    }
  }

  const key = readOrCreateMqttSecretsKey()
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv(MQTT_SECRETS_AES_ALGORITHM, key, iv)
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return {
    version: MQTT_SECRETS_ENCRYPTION_VERSION,
    crypto: MQTT_SECRETS_AES_ALGORITHM,
    encoding: 'base64',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: ciphertext.toString('base64')
  }
}

function decryptMqttSecretsPayload(payload) {
  if (!isEncryptedMqttSecretsPayload(payload)) return normalizeMqttSecrets(payload)
  try {
    if (payload.crypto === 'electron-safe-storage') {
      const safeStorage = getElectronSafeStorage()
      if (!safeStorage) return {}
      return normalizeMqttSecrets(JSON.parse(safeStorage.decryptString(Buffer.from(payload.data, 'base64'))))
    }
    if (payload.crypto !== MQTT_SECRETS_AES_ALGORITHM || typeof payload.iv !== 'string' || typeof payload.tag !== 'string') return {}
    const decipher = crypto.createDecipheriv(MQTT_SECRETS_AES_ALGORITHM, readOrCreateMqttSecretsKey(), Buffer.from(payload.iv, 'base64'))
    decipher.setAuthTag(Buffer.from(payload.tag, 'base64'))
    const plaintext = Buffer.concat([decipher.update(Buffer.from(payload.data, 'base64')), decipher.final()]).toString('utf8')
    return normalizeMqttSecrets(JSON.parse(plaintext))
  } catch {
    return {}
  }
}

function readMqttSecrets() {
  try {
    const raw = fs.readFileSync(resolveMqttSecretsPath(), 'utf8')
    const payload = JSON.parse(raw)
    const secrets = decryptMqttSecretsPayload(payload)
    if (!isEncryptedMqttSecretsPayload(payload) && Object.keys(secrets).length) writeMqttSecrets(secrets)
    return secrets
  } catch (error) {
    if (!error || error.code !== 'ENOENT') return {}
  }
  try {
    if (!globalThis.localStorage) return {}
    const raw = globalThis.localStorage.getItem(MQTT_SECRETS_LOCAL_STORAGE_KEY)
    const payload = raw ? JSON.parse(raw) : {}
    const secrets = decryptMqttSecretsPayload(payload)
    if (Object.keys(secrets).length) writeMqttSecrets(secrets)
    return secrets
  } catch {
    return {}
  }
}

function writeMqttSecrets(secrets) {
  const normalized = normalizeMqttSecrets(secrets)
  let encryptedPayload = null
  try {
    encryptedPayload = encryptMqttSecretsPayload(normalized)
  } catch {
    return false
  }
  let wroteFile = false
  try {
    const secretsPath = resolveMqttSecretsPath()
    fs.mkdirSync(path.dirname(secretsPath), { recursive: true })
    fs.writeFileSync(secretsPath, JSON.stringify(encryptedPayload, null, 2), { mode: 0o600 })
    try {
      fs.chmodSync(secretsPath, 0o600)
    } catch {}
    wroteFile = true
  } catch {}
  let wroteLocalStorage = false
  try {
    if (!globalThis.localStorage) return wroteFile
    globalThis.localStorage.setItem(MQTT_SECRETS_LOCAL_STORAGE_KEY, JSON.stringify(encryptedPayload))
    wroteLocalStorage = true
  } catch {
    wroteLocalStorage = false
  }
  return wroteFile || wroteLocalStorage
}

function fileActionResult(outcome, options = {}) {
  return { outcome, ...options }
}

function fileErrorCode(error, fallback = 'io-error') {
  const code = error && typeof error === 'object' ? String(error.code || '') : ''
  if (code === 'ENOENT') return 'not-found'
  if (code === 'EACCES' || code === 'EPERM') return 'permission-denied'
  if (code === 'ETIMEDOUT') return 'timeout'
  if (code === 'ENOTSUP' || code === 'ENOSYS') return 'unsupported'
  const message = String(error && (error.message || error) || '').toLowerCase()
  if (message.includes('no application') || message.includes('no handler') || message.includes('default app')) return 'no-handler'
  if (message.includes('timed out') || message.includes('timeout')) return 'timeout'
  if (message.includes('permission') || message.includes('access denied')) return 'permission-denied'
  if (message.includes('not found') || message.includes('no such file')) return 'not-found'
  return fallback
}

function fileErrorMessage(error, fallback) {
  return String(error && (error.message || error) || fallback)
}

function isAbsoluteFavoritePath(target) {
  if (!target) return false
  return process.platform === 'win32' ? path.win32.isAbsolute(target) : path.posix.isAbsolute(target)
}

function favoriteStatKind(stat) {
  if (stat && typeof stat.isFile === 'function' && stat.isFile()) return 'file'
  if (stat && typeof stat.isDirectory === 'function' && stat.isDirectory()) return 'folder'
  return 'other'
}

async function inspectFavoritePath(target) {
  const normalizedTarget = String(target || '').trim()
  if (!isAbsoluteFavoritePath(normalizedTarget)) {
    return {
      path: normalizedTarget,
      status: 'invalid',
      kind: 'unknown',
      exists: false,
      isSymbolicLink: false,
      errorCode: 'invalid-path',
      error: 'path must be absolute'
    }
  }

  try {
    const lstat = await withFileActionTimeout(fs.promises.lstat ? fs.promises.lstat(normalizedTarget) : fs.promises.stat(normalizedTarget))
    const isSymbolicLink = Boolean(lstat && typeof lstat.isSymbolicLink === 'function' && lstat.isSymbolicLink())
    let resolvedStat = lstat
    let linkTargetKind
    if (isSymbolicLink) {
      try {
        resolvedStat = await withFileActionTimeout(fs.promises.stat(normalizedTarget))
        linkTargetKind = favoriteStatKind(resolvedStat)
      } catch (error) {
        const errorCode = fileErrorCode(error)
        return {
          path: normalizedTarget,
          status: errorCode === 'not-found' ? 'missing' : errorCode === 'permission-denied' ? 'permission-denied' : 'offline',
          kind: 'other',
          exists: errorCode !== 'not-found',
          isSymbolicLink: true,
          linkTargetKind: errorCode === 'not-found' ? 'missing' : 'unknown',
          ...(Number.isFinite(lstat && lstat.size) ? { size: lstat.size } : {}),
          ...(Number.isFinite(lstat && lstat.mtimeMs) ? { modifiedAt: lstat.mtimeMs } : {}),
          errorCode,
          error: fileErrorMessage(error, 'symbolic link target unavailable')
        }
      }
    }
    const inspection = {
      path: normalizedTarget,
      status: 'available',
      kind: favoriteStatKind(resolvedStat),
      exists: true,
      isSymbolicLink,
      ...(linkTargetKind ? { linkTargetKind } : {}),
      ...(Number.isFinite(resolvedStat && resolvedStat.size) ? { size: resolvedStat.size } : {}),
      ...(Number.isFinite(resolvedStat && resolvedStat.mtimeMs) ? { modifiedAt: resolvedStat.mtimeMs } : {})
    }
    if (fs.promises.access) {
      try {
        await withFileActionTimeout(fs.promises.access(normalizedTarget, fs.constants && fs.constants.R_OK))
      } catch (error) {
        const errorCode = fileErrorCode(error)
        return {
          ...inspection,
          status: errorCode === 'not-found' ? 'missing' : errorCode === 'permission-denied' ? 'permission-denied' : 'offline',
          exists: errorCode !== 'not-found',
          errorCode,
          error: fileErrorMessage(error, 'path access check failed')
        }
      }
    }
    return inspection
  } catch (error) {
    const errorCode = fileErrorCode(error)
    return {
      path: normalizedTarget,
      status: errorCode === 'not-found' ? 'missing' : errorCode === 'permission-denied' ? 'permission-denied' : 'offline',
      kind: 'unknown',
      exists: false,
      isSymbolicLink: false,
      errorCode,
      error: fileErrorMessage(error, 'path inspection failed')
    }
  }
}

async function inspectFavoritePaths(targets) {
  const paths = Array.isArray(targets) ? targets : []
  return Promise.all(paths.map((target) => inspectFavoritePath(target)))
}

async function preflightFavoritePath(target) {
  const inspection = await inspectFavoritePath(target)
  if (inspection.status === 'available') return { target: inspection.path, inspection }
  return {
    result: fileActionResult('failed', {
      errorCode: inspection.errorCode || 'io-error',
      message: inspection.error || 'path unavailable',
      paths: [inspection.path]
    })
  }
}

function electronShell() {
  try {
    const electron = require('electron')
    return electron.shell || (electron.remote && electron.remote.shell) || null
  } catch {
    return null
  }
}

const FILE_ACTION_TIMEOUT_MS = 10_000

async function withFileActionTimeout(value) {
  let timeoutId
  try {
    return await Promise.race([
      Promise.resolve(value),
      new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(Object.assign(new Error('file action timed out'), { code: 'ETIMEDOUT' })), FILE_ACTION_TIMEOUT_MS)
      })
    ])
  } finally {
    if (timeoutId) clearTimeout(timeoutId)
  }
}

function utoolsShellDispatch(method, target) {
  try {
    if (!globalThis.utools) return fileActionResult('failed', { errorCode: 'unsupported', message: `${method} unavailable`, paths: [target] })
    if (method === 'reveal') {
      if (typeof globalThis.utools.shellShowItemInFolder !== 'function') return fileActionResult('failed', { errorCode: 'unsupported', message: 'reveal unavailable', paths: [target] })
      globalThis.utools.shellShowItemInFolder(target)
      return fileActionResult('dispatched', { paths: [target] })
    }
    if (typeof globalThis.utools.shellOpenPath !== 'function') return fileActionResult('failed', { errorCode: 'unsupported', message: 'open unavailable', paths: [target] })
    globalThis.utools.shellOpenPath(target)
    return fileActionResult('dispatched', { paths: [target] })
  } catch (error) {
    return fileActionResult('failed', { errorCode: fileErrorCode(error), message: fileErrorMessage(error, `${method} failed`), paths: [target] })
  }
}

async function copyTextAction(target) {
  const normalizedTarget = String(target || '')
  try {
    if (globalThis.utools && typeof globalThis.utools.copyText === 'function') {
      const copied = await globalThis.utools.copyText(normalizedTarget)
      if (copied === false) return fileActionResult('failed', { errorCode: 'io-error', message: 'copy text failed', paths: [normalizedTarget] })
      return fileActionResult(copied === true ? 'success' : 'dispatched', { paths: [normalizedTarget] })
    }
  } catch (error) {
    return fileActionResult('failed', { errorCode: fileErrorCode(error), message: fileErrorMessage(error, 'copy text failed'), paths: [normalizedTarget] })
  }
  return fileActionResult('failed', { errorCode: 'unsupported', message: 'copy text unavailable', paths: [normalizedTarget] })
}

async function copyText(target) {
  const result = await copyTextAction(target)
  return result.outcome === 'success' || result.outcome === 'dispatched'
}

function saveTextFilePath(result) {
  if (typeof result === 'string') return result.trim()
  if (result && typeof result === 'object' && typeof result.filePath === 'string' && !result.canceled) return result.filePath.trim()
  return ''
}

function saveTextFileName(value) {
  const base = path.basename(String(value || '').trim()) || 'mqtt-export.json'
  return base.toLowerCase().endsWith('.json') ? base : `${base}.json`
}

async function saveTextFile(input) {
  const source = input && typeof input === 'object' ? input : {}
  const suggestedName = saveTextFileName(source.suggestedName)
  const text = String(source.text ?? '')
  const options = {
    title: '保存 MQTT 融合 JSON',
    defaultPath: suggestedName,
    filters: [{ name: 'JSON', extensions: ['json'] }]
  }
  let target = ''
  try {
    if (globalThis.utools && typeof globalThis.utools.showSaveDialog === 'function') {
      target = saveTextFilePath(await globalThis.utools.showSaveDialog(options))
    } else {
      const electron = require('electron')
      const dialog = electron.dialog || (electron.remote && electron.remote.dialog)
      if (dialog && typeof dialog.showSaveDialogSync === 'function') {
        target = saveTextFilePath(dialog.showSaveDialogSync(options))
      } else if (dialog && typeof dialog.showSaveDialog === 'function') {
        target = saveTextFilePath(await dialog.showSaveDialog(options))
      } else {
        return { outcome: 'failed', errorCode: 'unsupported', message: 'save dialog unavailable' }
      }
    }
    if (!target) return { outcome: 'cancelled' }
    await withFileActionTimeout(fs.promises.writeFile(target, text, { encoding: 'utf8' }))
    return { outcome: 'saved' }
  } catch (error) {
    return {
      outcome: 'failed',
      errorCode: fileErrorCode(error),
      message: fileErrorMessage(error, 'save text file failed')
    }
  }
}

async function copyFavoritePath(target) {
  const normalizedTarget = String(target || '').trim()
  if (!normalizedTarget) return fileActionResult('failed', { errorCode: 'invalid-path', message: 'empty path' })
  return copyTextAction(normalizedTarget)
}

async function copyFavoriteItems(targets) {
  const paths = Array.isArray(targets) ? [...new Set(targets.map((target) => String(target || '').trim()).filter(Boolean))] : []
  if (!paths.length) return fileActionResult('failed', { errorCode: 'invalid-path', message: 'no files to copy' })
  const inspections = await inspectFavoritePaths(paths)
  const unavailable = inspections.find((inspection) => inspection.status !== 'available')
  if (unavailable) {
    return fileActionResult('failed', {
      errorCode: unavailable.errorCode || 'io-error',
      message: unavailable.error || 'file unavailable',
      paths
    })
  }
  try {
    if (!globalThis.utools || typeof globalThis.utools.copyFile !== 'function') {
      return fileActionResult('failed', { errorCode: 'unsupported', message: 'copy items unavailable', paths })
    }
    const copied = await globalThis.utools.copyFile(paths)
    return copied
      ? fileActionResult('success', { paths })
      : fileActionResult('failed', { errorCode: 'io-error', message: 'copy items failed', paths })
  } catch (error) {
    return fileActionResult('failed', { errorCode: fileErrorCode(error), message: fileErrorMessage(error, 'copy items failed'), paths })
  }
}

async function macOpen(target, reveal = false) {
  const result = await runFirst([{
    command: '/usr/bin/open',
    args: reveal ? ['-R', target] : [target]
  }])
  if (result && result.ok) return fileActionResult('success', { paths: [target] })
  const error = result && (result.error || result.stderr)
  return fileActionResult('failed', {
    errorCode: fileErrorCode(error, 'no-handler'),
    message: fileErrorMessage(error, reveal ? 'reveal failed' : 'default open failed'),
    paths: [target]
  })
}

async function openFavoritePath(target) {
  const preflight = await preflightFavoritePath(target)
  if (preflight.result) return preflight.result
  const normalizedTarget = preflight.target
  let failure = fileActionResult('failed', { errorCode: 'unsupported', message: 'open unavailable', paths: [normalizedTarget] })
  const shell = electronShell()
  if (shell && typeof shell.openPath === 'function') {
    try {
      const errorText = String(await withFileActionTimeout(shell.openPath(normalizedTarget)) || '').trim()
      if (!errorText) return fileActionResult('success', { paths: [normalizedTarget] })
      failure = fileActionResult('failed', { errorCode: fileErrorCode(errorText, 'no-handler'), message: errorText, paths: [normalizedTarget] })
    } catch (error) {
      failure = fileActionResult('failed', { errorCode: fileErrorCode(error), message: fileErrorMessage(error, 'open failed'), paths: [normalizedTarget] })
    }
  } else if (process.platform === 'darwin') {
    const macResult = await macOpen(normalizedTarget, false)
    if (macResult.outcome === 'success') return macResult
    failure = macResult
  }

  if (process.platform === 'darwin') {
    const revealResult = await macOpen(normalizedTarget, true)
    if (revealResult.outcome === 'success') {
      return fileActionResult('revealed-instead', { message: 'open failed; item revealed instead', paths: [normalizedTarget] })
    }
  }
  const dispatched = utoolsShellDispatch('open', normalizedTarget)
  return dispatched.outcome === 'dispatched' ? dispatched : failure
}

async function revealFavoritePath(target) {
  const preflight = await preflightFavoritePath(target)
  if (preflight.result) return preflight.result
  const normalizedTarget = preflight.target
  if (process.platform === 'darwin') {
    const macResult = await macOpen(normalizedTarget, true)
    if (macResult.outcome === 'success') return macResult
  }
  const shell = electronShell()
  if (shell && typeof shell.showItemInFolder === 'function') {
    try {
      shell.showItemInFolder(normalizedTarget)
      return fileActionResult('dispatched', { paths: [normalizedTarget] })
    } catch (error) {
      const failure = fileActionResult('failed', { errorCode: fileErrorCode(error), message: fileErrorMessage(error, 'reveal failed'), paths: [normalizedTarget] })
      const dispatched = utoolsShellDispatch('reveal', normalizedTarget)
      return dispatched.outcome === 'dispatched' ? dispatched : failure
    }
  }
  return utoolsShellDispatch('reveal', normalizedTarget)
}

function favoriteFileCapabilities() {
  const shell = electronShell()
  const utools = globalThis.utools || {}
  let dialog = null
  try {
    const electron = require('electron')
    dialog = electron.dialog || (electron.remote && electron.remote.dialog)
  } catch {}
  const canPick = typeof utools.showOpenDialog === 'function' || Boolean(dialog && (dialog.showOpenDialog || dialog.showOpenDialogSync))
  return {
    platform: process.platform === 'darwin' || process.platform === 'win32' || process.platform === 'linux' ? process.platform : 'unsupported',
    open: Boolean((shell && typeof shell.openPath === 'function') || process.platform === 'darwin' || typeof utools.shellOpenPath === 'function'),
    reveal: Boolean(process.platform === 'darwin' || (shell && typeof shell.showItemInFolder === 'function') || typeof utools.shellShowItemInFolder === 'function'),
    copyPath: typeof utools.copyText === 'function',
    copyItems: typeof utools.copyFile === 'function',
    pickFiles: canPick,
    pickFolders: canPick,
    listDirectory: true,
    inspectPaths: true,
    run: process.platform === 'darwin' || process.platform === 'win32' || process.platform === 'linux',
    terminalRun: process.platform === 'darwin' || process.platform === 'win32' || process.platform === 'linux'
  }
}

function favoriteRunResult(outcome, options = {}) {
  return { outcome, ...options }
}

function normalizeFavoriteRunRequest(value) {
  if (!value || typeof value !== 'object') return null
  const targetPath = String(value.targetPath || '').trim()
  const executable = String(value.executable || '').trim()
  const cwd = String(value.cwd || '').trim()
  const mode = value.mode === 'terminal' ? 'terminal' : value.mode === 'background' ? 'background' : null
  const args = Array.isArray(value.args) ? value.args : null
  if (!mode || !targetPath || !executable || !cwd || !args || args.length > 64) return null
  if (executable.length > 4096 || cwd.length > 4096 || executable.includes('\0') || cwd.includes('\0')) return null
  if (!args.every((item) => typeof item === 'string' && item.length <= 4096 && !item.includes('\0'))) return null
  if (!isAbsoluteFavoritePath(targetPath) || !isAbsoluteFavoritePath(cwd)) return null
  if (!path.isAbsolute(executable) && (executable.includes('/') || executable.includes('\\'))) return null
  const favoriteId = String(value.favoriteId || '').slice(0, 200)
  const favoriteName = String(value.favoriteName || '').slice(0, 200)
  // L2: a runner-declared log path is informational only. It is never executed, never
  // created, and a relative or malformed value is dropped instead of guessed at.
  const declaredLogPath = typeof value.declaredLogPath === 'string' ? value.declaredLogPath.trim() : ''
  const declaredLog = declaredLogPath
    && declaredLogPath.length <= 4096
    && !declaredLogPath.includes('\0')
    && isAbsoluteFavoritePath(declaredLogPath)
    ? declaredLogPath
    : ''
  return { targetPath, executable, args: [...args], cwd, mode, favoriteId, favoriteName, declaredLogPath: declaredLog }
}

const FAVORITE_RUN_LOG_MAX_BYTES = 2 * 1024 * 1024
const FAVORITE_RUN_LOG_KEEP_FILES = 40
const FAVORITE_RUN_HISTORY_LIMIT = 60

let favoriteRunMemory = []
const favoriteRunListeners = new Set()

function resolveFavoriteRunLogDirectory() {
  let baseDir = ''
  try {
    if (globalThis.utools && typeof globalThis.utools.getPath === 'function') {
      baseDir = String(globalThis.utools.getPath('userData') || '').trim()
    }
  } catch {}
  if (!baseDir) {
    try {
      baseDir = path.join(os.homedir(), '.eypc')
    } catch {
      baseDir = path.join(process.cwd(), '.eypc')
    }
  }
  return path.join(baseDir, 'favorite-runs')
}

function notifyFavoriteRunListeners() {
  for (const listener of [...favoriteRunListeners]) {
    try {
      listener()
    } catch {}
  }
}

function favoriteRunView(run) {
  return {
    runId: run.runId,
    favoriteId: run.favoriteId,
    favoriteName: run.favoriteName,
    mode: run.mode,
    status: run.status,
    startedAt: run.startedAt,
    ...(typeof run.endedAt === 'number' ? { endedAt: run.endedAt } : {}),
    ...(typeof run.exitCode === 'number' ? { exitCode: run.exitCode } : {}),
    ...(run.signal ? { signal: run.signal } : {}),
    executable: run.executable,
    args: [...run.args],
    cwd: run.cwd,
    ...(run.logPath ? { logPath: run.logPath } : {}),
    ...(typeof run.logBytes === 'number' ? { logBytes: run.logBytes } : {}),
    ...(run.logTruncated ? { logTruncated: true } : {}),
    ...(run.declaredLogPath ? { declaredLogPath: run.declaredLogPath } : {}),
    ...(typeof run.declaredLogExists === 'boolean' ? { declaredLogExists: run.declaredLogExists } : {}),
    ...(run.message ? { message: run.message } : {})
  }
}

function pruneFavoriteRunLogFiles(directory) {
  try {
    const entries = fs.readdirSync(directory)
      .filter((name) => /^run-.*\.log$/.test(name))
      .map((name) => {
        const full = path.join(directory, name)
        try {
          return { full, mtime: fs.statSync(full).mtimeMs }
        } catch {
          return null
        }
      })
      .filter(Boolean)
      .sort((left, right) => right.mtime - left.mtime)
    for (const entry of entries.slice(FAVORITE_RUN_LOG_KEEP_FILES)) {
      try { fs.unlinkSync(entry.full) } catch {}
    }
  } catch {}
}

/**
 * Enforces the per-run ceiling at rest. The child writes straight to the file descriptor so it
 * survives a plugin restart, which means the cap can only be applied once the run has ended.
 * The tail is kept because that is where failures land.
 */
function capFavoriteRunLog(run) {
  if (!run.logPath) return
  let size = 0
  try {
    size = fs.statSync(run.logPath).size
  } catch {
    return
  }
  if (size <= FAVORITE_RUN_LOG_MAX_BYTES) {
    run.logBytes = size
    return
  }
  const notice = Buffer.from(`[EyPc] 日志超过 ${FAVORITE_RUN_LOG_MAX_BYTES} 字节上限，已保留末尾部分\n`, 'utf8')
  const keep = Math.max(0, FAVORITE_RUN_LOG_MAX_BYTES - notice.length)
  let descriptor = null
  try {
    descriptor = fs.openSync(run.logPath, 'r')
    const buffer = Buffer.alloc(keep)
    fs.readSync(descriptor, buffer, 0, keep, size - keep)
    fs.closeSync(descriptor)
    descriptor = null
    fs.writeFileSync(run.logPath, Buffer.concat([notice, buffer]))
    run.logBytes = notice.length + keep
    run.logTruncated = true
  } catch {
    run.logBytes = size
  } finally {
    if (descriptor !== null) {
      try { fs.closeSync(descriptor) } catch {}
    }
  }
}

function finishFavoriteRun(run, patch) {
  if (run.status !== 'running') return
  Object.assign(run, patch, { endedAt: Date.now() })
  capFavoriteRunLog(run)
  if (run.declaredLogPath) {
    try {
      run.declaredLogExists = fs.statSync(run.declaredLogPath).isFile()
    } catch {
      run.declaredLogExists = false
    }
  }
  notifyFavoriteRunListeners()
}

/**
 * Background launch with L1 log capture. Output goes to a file descriptor rather than a pipe so a
 * plugin restart cannot break the child's stdout; the trade-off is that the exit code is only
 * observed while this process is alive.
 */
function spawnFavoriteBackgroundRun(normalized, executable) {
  return new Promise((resolve) => {
    const startedAt = Date.now()
    const runId = `fav_${startedAt.toString(36)}_${crypto.randomBytes(6).toString('base64url')}`
    const directory = resolveFavoriteRunLogDirectory()
    let logPath = ''
    let descriptor = null
    try {
      fs.mkdirSync(directory, { recursive: true })
      logPath = path.join(directory, `${runId}.log`.replace(/^fav_/, 'run-'))
      descriptor = fs.openSync(logPath, 'a')
      fs.writeSync(descriptor, `[EyPc] ${new Date(startedAt).toISOString()} ${executable} ${normalized.args.join(' ')}\n[EyPc] cwd: ${normalized.cwd}\n`)
    } catch {
      // Capture is best effort. A run without a log is still a run with an exit code.
      if (descriptor !== null) {
        try { fs.closeSync(descriptor) } catch {}
      }
      descriptor = null
      logPath = ''
    }

    let child = null
    try {
      child = spawn(executable, normalized.args, {
        cwd: normalized.cwd,
        shell: false,
        detached: true,
        stdio: descriptor === null ? 'ignore' : ['ignore', descriptor, descriptor],
        windowsHide: true
      })
    } catch (error) {
      if (descriptor !== null) {
        try { fs.closeSync(descriptor) } catch {}
      }
      resolve(favoriteRunResult('failed', { errorCode: fileErrorCode(error), message: fileErrorMessage(error, 'runner start failed') }))
      return
    }
    if (descriptor !== null) {
      try { fs.closeSync(descriptor) } catch {}
    }

    const run = {
      runId,
      favoriteId: normalized.favoriteId,
      favoriteName: normalized.favoriteName,
      mode: 'background',
      status: 'running',
      startedAt,
      executable,
      args: [...normalized.args],
      cwd: normalized.cwd,
      logPath,
      declaredLogPath: normalized.declaredLogPath
    }

    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      finishFavoriteRun(run, { status: 'failed', message: 'runner start timed out' })
      finish(favoriteRunResult('failed', { errorCode: 'timeout', message: 'runner start timed out' }))
    }, 5_000)

    child.once('error', (error) => {
      finishFavoriteRun(run, { status: 'failed', message: fileErrorMessage(error, 'runner start failed') })
      finish(favoriteRunResult('failed', { errorCode: fileErrorCode(error), message: fileErrorMessage(error, 'runner start failed') }))
    })
    child.once('exit', (code, signal) => {
      finishFavoriteRun(run, {
        status: signal ? 'stopped' : code === 0 ? 'exited' : 'failed',
        ...(typeof code === 'number' ? { exitCode: code } : {}),
        ...(signal ? { signal: String(signal) } : {})
      })
    })
    child.once('spawn', () => {
      try { child.unref() } catch {}
      favoriteRunMemory = [run, ...favoriteRunMemory].slice(0, FAVORITE_RUN_HISTORY_LIMIT)
      pruneFavoriteRunLogFiles(directory)
      notifyFavoriteRunListeners()
      finish(favoriteRunResult('started', {
        runId,
        startedAt,
        ...(logPath ? { logPath } : {}),
        ...(normalized.declaredLogPath ? { declaredLogPath: normalized.declaredLogPath } : {})
      }))
    })
  })
}

function listFavoriteRuns(limit = FAVORITE_RUN_HISTORY_LIMIT) {
  const size = Number.isFinite(limit) ? Math.max(0, Math.min(FAVORITE_RUN_HISTORY_LIMIT, Math.floor(limit))) : FAVORITE_RUN_HISTORY_LIMIT
  return favoriteRunMemory.slice(0, size).map((run) => favoriteRunView(run))
}

function watchFavoriteRuns(listener) {
  if (typeof listener !== 'function') return () => {}
  favoriteRunListeners.add(listener)
  return () => { favoriteRunListeners.delete(listener) }
}

function windowsSystemExecutable(name) {
  if (process.platform !== 'win32') return ''
  const windowsRoot = String(process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows')
  const aliases = {
    'cmd.exe': path.win32.join(windowsRoot, 'System32', 'cmd.exe'),
    cmd: path.win32.join(windowsRoot, 'System32', 'cmd.exe'),
    'powershell.exe': path.win32.join(windowsRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    powershell: path.win32.join(windowsRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  }
  return aliases[String(name || '').toLowerCase()] || ''
}

function favoriteExecutableCandidates(executable) {
  if (path.isAbsolute(executable)) return [executable]
  const candidates = []
  const systemExecutable = windowsSystemExecutable(executable)
  if (systemExecutable) candidates.push(systemExecutable)
  const pathEntries = String(process.env.PATH || '').split(path.delimiter).map((entry) => entry.trim()).filter(Boolean)
  const extensions = process.platform === 'win32'
    ? String(process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    : ['']
  const hasExtension = process.platform !== 'win32' || Boolean(path.win32.extname(executable))
  for (const directory of pathEntries) {
    if (hasExtension) candidates.push(path.join(directory, executable))
    else for (const extension of extensions) candidates.push(path.join(directory, `${executable}${extension}`))
  }
  return [...new Set(candidates)]
}

function inspectFavoriteExecutable(executable) {
  let permissionDenied = false
  for (const candidate of favoriteExecutableCandidates(executable)) {
    let stat = null
    try {
      stat = fs.statSync(candidate)
    } catch (error) {
      if (fileErrorCode(error) === 'permission-denied') permissionDenied = true
      continue
    }
    if (!stat.isFile()) continue
    try {
      fs.accessSync(candidate, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK)
      return { path: candidate, errorCode: null }
    } catch (error) {
      if (fileErrorCode(error) === 'permission-denied') permissionDenied = true
    }
  }
  return { path: '', errorCode: permissionDenied ? 'permission-denied' : 'not-found' }
}

function resolveFavoriteExecutable(executable) {
  return inspectFavoriteExecutable(executable).path
}

function spawnFavoriteDetached(command, args, cwd, outcome) {
  return new Promise((resolve) => {
    let settled = false
    let timer = null
    const finish = (result) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(result)
    }
    let child = null
    try {
      child = spawn(command, args, {
        cwd,
        shell: false,
        detached: true,
        stdio: 'ignore',
        windowsHide: outcome !== 'dispatched'
      })
    } catch (error) {
      finish(favoriteRunResult('failed', { errorCode: fileErrorCode(error), message: fileErrorMessage(error, 'runner start failed') }))
      return
    }
    child.once('error', (error) => finish(favoriteRunResult('failed', { errorCode: fileErrorCode(error), message: fileErrorMessage(error, 'runner start failed') })))
    child.once('spawn', () => {
      try { child.unref() } catch {}
      finish(favoriteRunResult(outcome))
    })
    timer = setTimeout(() => finish(favoriteRunResult('failed', { errorCode: 'timeout', message: 'runner start timed out' })), 5_000)
  })
}

function favoriteTerminalAdapter(executable, args, cwd) {
  if (process.platform === 'darwin') {
    const osascript = '/usr/bin/osascript'
    const script = [
      'on run argv',
      'set workDir to item 1 of argv',
      'set executablePath to item 2 of argv',
      'set commandText to "cd " & quoted form of workDir & " && exec " & quoted form of executablePath',
      'repeat with itemIndex from 3 to count argv',
      'set commandText to commandText & " " & quoted form of (item itemIndex of argv)',
      'end repeat',
      'tell application "Terminal"',
      'activate',
      'do script commandText',
      'end tell',
      'end run'
    ].join('\n')
    return { command: osascript, args: ['-e', script, cwd, executable, ...args] }
  }
  if (process.platform === 'win32') {
    const powershell = resolveFavoriteExecutable('powershell.exe')
    if (!powershell) return null
    const payload = Buffer.from(JSON.stringify({ cwd, executable, args }), 'utf8').toString('base64')
    const script = '$payload = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($args[0])) | ConvertFrom-Json; Set-Location -LiteralPath ([string]$payload.cwd); $runnerArgs = @($payload.args | ForEach-Object { [string]$_ }); & ([string]$payload.executable) @runnerArgs'
    return { command: powershell, args: ['-NoLogo', '-NoProfile', '-NoExit', '-Command', script, payload] }
  }
  if (process.platform === 'linux') {
    const terminals = [
      { executable: 'x-terminal-emulator', prefix: ['-e'] },
      { executable: 'gnome-terminal', prefix: ['--'] },
      { executable: 'konsole', prefix: ['-e'] },
      { executable: 'xfce4-terminal', prefix: ['-x'] }
    ]
    for (const terminal of terminals) {
      const command = resolveFavoriteExecutable(terminal.executable)
      if (command) return { command, args: [...terminal.prefix, executable, ...args] }
    }
  }
  return null
}

async function runFavorite(request) {
  const normalized = normalizeFavoriteRunRequest(request)
  if (!normalized) return favoriteRunResult('failed', { errorCode: 'invalid-path', message: 'invalid structured runner request' })
  const target = await preflightFavoritePath(normalized.targetPath)
  if (target.result) return favoriteRunResult('failed', { errorCode: target.result.errorCode, message: target.result.message, paths: [normalized.targetPath] })
  try {
    const cwdStat = await withFileActionTimeout(fs.promises.stat(normalized.cwd))
    if (!cwdStat.isDirectory()) return favoriteRunResult('failed', { errorCode: 'invalid-path', message: 'working directory is not a directory', paths: [normalized.targetPath] })
  } catch (error) {
    return favoriteRunResult('failed', { errorCode: fileErrorCode(error), message: fileErrorMessage(error, 'working directory unavailable'), paths: [normalized.targetPath] })
  }
  const executableInspection = inspectFavoriteExecutable(normalized.executable)
  const executable = executableInspection.path
  if (!executable) {
    const permissionDenied = executableInspection.errorCode === 'permission-denied'
    return favoriteRunResult('failed', {
      errorCode: permissionDenied ? 'permission-denied' : 'not-found',
      message: permissionDenied ? 'executable is not permitted' : 'executable not found',
      paths: [normalized.targetPath]
    })
  }
  if (process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(executable)) {
    return favoriteRunResult('failed', {
      errorCode: 'invalid-path',
      message: 'cmd and bat files must use explicit cmd.exe arguments',
      paths: [normalized.targetPath]
    })
  }
  if (normalized.mode === 'background') {
    return spawnFavoriteBackgroundRun(normalized, executable)
  }
  const adapter = favoriteTerminalAdapter(executable, normalized.args, normalized.cwd)
  if (!adapter) return favoriteRunResult('unsupported', { errorCode: 'unsupported', message: 'supported terminal application not found', paths: [normalized.targetPath] })
  const adapterExecutable = resolveFavoriteExecutable(adapter.command)
  if (!adapterExecutable) return favoriteRunResult('unsupported', { errorCode: 'not-found', message: 'terminal adapter not found', paths: [normalized.targetPath] })
  return spawnFavoriteDetached(adapterExecutable, adapter.args, normalized.cwd, 'dispatched')
}

function normalizePickedFavorite(result, kind) {
  const filePaths = Array.isArray(result)
    ? result
    : Array.isArray(result && result.filePaths)
      ? result.filePaths
      : typeof result === 'string'
        ? [result]
        : []
  const target = String(filePaths[0] || '').trim()
  if (!target) return null
  const explicitKind = result && typeof result === 'object' && result.kind
  let inferredKind = 'folder'
  try {
    inferredKind = fs.statSync(target).isFile() ? 'file' : 'folder'
  } catch {}
  const pickedKind = kind === 'file' || kind === 'folder'
    ? kind
    : explicitKind === 'file' || explicitKind === 'folder'
      ? explicitKind
      : inferredKind
  return {
    kind: pickedKind,
    path: target,
    name: path.basename(target) || target,
    parentId: null,
    tags: [],
    color: pickedKind === 'folder' ? '#2F80ED' : '#F2994A'
  }
}

function normalizePickedFavorites(result, kind) {
  const filePaths = Array.isArray(result)
    ? result
    : Array.isArray(result && result.filePaths)
      ? result.filePaths
      : typeof result === 'string'
        ? [result]
        : []
  return filePaths
    .map((target) => normalizePickedFavorite([target], kind))
    .filter(Boolean)
}

function favoritePickDialogOptions(kind) {
  kind = kind === 'folder' ? 'folder' : 'file'
  const properties = kind === 'folder' ? ['openDirectory', 'multiSelections'] : ['openFile', 'multiSelections']
  return {
    title: kind === 'folder' ? '选择要收藏的文件夹' : '选择要收藏的文件',
    properties
  }
}

async function pickFavoritePaths(kind) {
  const options = favoritePickDialogOptions(kind)
  try {
    if (globalThis.utools && typeof globalThis.utools.showOpenDialog === 'function') {
      const result = await globalThis.utools.showOpenDialog(options)
      return normalizePickedFavorites(result, kind)
    }
  } catch {}

  try {
    const electron = require('electron')
    const dialog = electron.dialog || (electron.remote && electron.remote.dialog)
    if (dialog && typeof dialog.showOpenDialogSync === 'function') {
      return normalizePickedFavorites(dialog.showOpenDialogSync(options), kind)
    }
    if (dialog && typeof dialog.showOpenDialog === 'function') {
      const result = await dialog.showOpenDialog(options)
      return normalizePickedFavorites(result, kind)
    }
  } catch {}

  return []
}

async function pickFavoritePath() {
  const picked = await pickFavoritePaths('file')
  return picked[0] || null
}

async function listFavoriteDirectory(target) {
  const base = String(target || '').trim()
  if (!isAbsoluteFavoritePath(base)) return { ok: false, entries: [], error: 'directory path must be absolute', errorCode: 'invalid-path' }
  try {
    const entries = await withFileActionTimeout(fs.promises.readdir(base, { withFileTypes: true }))
    const normalized = await Promise.all(entries.map(async (entry) => {
      const entryPath = path.join(base, entry.name)
      let lstat = null
      try {
        lstat = await withFileActionTimeout(fs.promises.lstat ? fs.promises.lstat(entryPath) : fs.promises.stat(entryPath))
      } catch {}
      const isSymbolicLink = Boolean((typeof entry.isSymbolicLink === 'function' && entry.isSymbolicLink()) || (lstat && typeof lstat.isSymbolicLink === 'function' && lstat.isSymbolicLink()))
      let resolvedStat = lstat
      let linkTargetKind
      if (isSymbolicLink) {
        try {
          resolvedStat = await withFileActionTimeout(fs.promises.stat(entryPath))
          linkTargetKind = favoriteStatKind(resolvedStat)
        } catch (error) {
          linkTargetKind = fileErrorCode(error) === 'not-found' ? 'missing' : 'unknown'
        }
      }
      const direntKind = typeof entry.isDirectory === 'function' && entry.isDirectory() ? 'folder' : typeof entry.isFile === 'function' && entry.isFile() ? 'file' : null
      const resolvedKind = favoriteStatKind(resolvedStat)
      const kind = direntKind || (resolvedKind === 'folder' || resolvedKind === 'file' ? resolvedKind : null)
      if (!kind) return null
      return {
        kind,
        name: entry.name,
        path: entryPath,
        ...(Number.isFinite(resolvedStat && resolvedStat.size) && kind === 'file' ? { size: resolvedStat.size } : {}),
        ...(Number.isFinite(resolvedStat && resolvedStat.mtimeMs) ? { modifiedAt: resolvedStat.mtimeMs } : {}),
        ...(isSymbolicLink ? { isSymbolicLink: true, linkTargetKind: linkTargetKind || resolvedKind } : {})
      }
    }))
    const supportedEntries = normalized.filter(Boolean)
    return {
      ok: true,
      entries: supportedEntries.sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
        return a.name.localeCompare(b.name)
      })
    }
  } catch (error) {
    return { ok: false, entries: [], error: error instanceof Error ? error.message : 'directory listing failed', errorCode: fileErrorCode(error) }
  }
}

function codexError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function codexErrorResult(error) {
  return codexRuntimeDiagnostics?.errorResult(error)
    || { ok: false, error: { code: 'unavailable', message: '未找到可用的 Codex CLI' }, receivedAt: Date.now() }
}

function codexRecord(value) {
  return value && typeof value === 'object' ? value : {}
}

function codexNextLiveEvidenceSequence() {
  codexLiveEvidenceSequence += 1
  return codexLiveEvidenceSequence
}

function codexNoteActivityDecision(name) {
  if (!Object.prototype.hasOwnProperty.call(codexActivityDecisionCounters, name)) return
  codexActivityDecisionCounters[name] = Math.min(
    Number.MAX_SAFE_INTEGER,
    codexActivityDecisionCounters[name] + 1
  )
}

function codexActivityDecisionDiagnostics() {
  return { ...codexActivityDecisionCounters }
}

function codexMarkAppServerLiveActive(known, forceNewEpoch = false) {
  if (!known) return 0
  const sameLiveEpoch = known.appServerLiveActive === true
    && Number.isInteger(known.appServerLiveSequence)
  const acceptedSequence = sameLiveEpoch && forceNewEpoch !== true ? known.appServerLiveSequence : codexNextLiveEvidenceSequence()
  known.appServerLiveActive = true
  known.appServerLiveSequence = acceptedSequence
  if (!sameLiveEpoch || forceNewEpoch) known.statusReceivedAt = Date.now()
  known.activeEvidenceSequence = Math.max(Number(known.activeEvidenceSequence) || 0, acceptedSequence)
  known.idleConfirmed = false
  return acceptedSequence
}

function codexMarkConfirmedTerminalEvidence(known, evidence, sequence = codexNextLiveEvidenceSequence()) {
  if (!known || !codexIsConfirmedTurnEvidence(evidence)) return 0
  known.lastTurnEvidence = evidence
  known.terminalEvidenceSequence = Math.max(Number(known.terminalEvidenceSequence) || 0, sequence)
  return known.terminalEvidenceSequence
}

function codexHasConfirmedTerminalEvidence(known) {
  return codexDesktopActivityResolution ? codexDesktopActivityResolution.codexHasConfirmedTerminalEvidence(known) : false
}

function codexShouldDeferHydrationActive(bridge, known, parentThreadId, branchThreadId, activity) {
  return codexDesktopActivityResolution
    ? codexDesktopActivityResolution.codexShouldDeferHydrationActive(bridge, known, parentThreadId, branchThreadId, activity)
    : false
}

function codexDeferHydrationActive(bridge, known, parentThreadId, branchThreadId) {
  codexNoteActivityDecision('hydrationActiveDeferred')
  bridge.scheduleLatestTurnRefresh(parentThreadId, {
    queryThreadId: branchThreadId,
    forceQuery: true,
    restart: true
  })
  runtimeDiagnostics.record({
    level: 'debug',
    scope: 'task-evidence',
    event: 'active-hydration-deferred',
    outcome: 'abstained',
    provider: 'codex',
    taskRef: typeof known?.key === 'string' ? known.key : '',
    details: { branch: branchThreadId === parentThreadId ? 'main' : 'side', latestTurn: known?.lastTurnStatus || '' }
  })
}

function codexClearAppServerLiveActive(known) {
  if (!known) return
  known.appServerLiveActive = false
  delete known.appServerLiveSequence
  delete known.orderedTurnStart
}

function codexAppServerSideActivity(parentThreadId, threadId) {
  const entry = codexAppServerSideActivities.get(threadId)
  return entry?.parentThreadId === parentThreadId && codexSideParentThreadId(threadId) === parentThreadId
    ? entry : null
}

function codexObserveAppServerSideActivity(parentThreadId, threadId, activity, turn, fromRollout = false) {
  if (codexSideParentThreadId(threadId) !== parentThreadId || parentThreadId === threadId) return null
  const previous = codexAppServerSideActivity(parentThreadId, threadId)
  const active = activity.status === 'active'
  if (active && !turn?.id && codexSubagentDiscovery?.codexIsMachineRunThread?.(threadId) === true
    && (previous?.fromRollout || previous?.status !== 'active' || previous.turn?.status !== 'inProgress')) return null
  const { flags, waitingSince } = codexReduceWaitingEdge({
    active,
    flags: activity.activeFlags,
    previousFlags: previous?.activeFlags,
    previousWaitingSince: previous?.waitingSince
  })
  const observeNew = !previous || previous.status !== activity.status || Boolean(previous.fromRollout) !== fromRollout
    || turn && (previous.turn?.id !== turn.id || previous.turn?.startedAt !== turn.startedAt)
    || JSON.stringify(previous.activeFlags) !== JSON.stringify(flags)
  if (!observeNew) return previous
  const entry = {
    parentThreadId, status: activity.status, activeFlags: flags, waitingSince,
    appServerLiveActive: active, appServerLiveSequence: codexNextLiveEvidenceSequence(),
    ...(fromRollout ? { fromRollout: true } : {}),
    statusReceivedAt: turn?.statusReceivedAt || Date.now(),
    turn: turn || previous?.turn || null,
    lastTurnStartedAt: turn?.startedAt || previous?.lastTurnStartedAt || 0
  }
  codexAppServerSideActivities.set(threadId, entry)
  return entry
}

function codexPrivateBranchTerminalKey(parentThreadId, branchThreadId) {
  return `${parentThreadId}\0${branchThreadId}`
}

function codexRememberPrivateBranchTerminal(parentThreadId, branchThreadId, turn, evidence, options = {}) {
  if (!validCodexThreadId(parentThreadId) || !validCodexThreadId(branchThreadId)) return null
  const source = codexRecord(turn)
  if (!['completed', 'interrupted', 'failed'].includes(source.status)
    || !codexIsConfirmedTurnEvidence(evidence)) return null
  const key = codexPrivateBranchTerminalKey(parentThreadId, branchThreadId)
  const previous = codexPrivateBranchTerminals.get(key)
  const turnRef = typeof source.turnRef === 'string' && source.turnRef
    ? source.turnRef : codexDesktopRequestCorrelation({ id: source.id }) || ''
  const sameInstance = previous
    && previous.lastTurnStatus === source.status
    && (turnRef && previous.turnRef ? previous.turnRef === turnRef
      : codexTimestampMs(previous.turnStartedAt) === codexTimestampMs(source.startedAt))
  const sameTerminal = sameInstance && previous.lastTurnEvidence === evidence
  const suppliedSequence = Number(options.terminalEvidenceSequence)
  const terminalEvidenceSequence = Number.isInteger(suppliedSequence) && suppliedSequence > 0
    ? suppliedSequence
    : sameTerminal && Number.isInteger(previous.terminalEvidenceSequence)
      ? previous.terminalEvidenceSequence
      : 0
  // Reading an inventory row is not a terminal event. Callers may refresh an
  // already admitted terminal, but only a real completion/targeted decision is
  // allowed to supply a new causal sequence.
  if (!terminalEvidenceSequence) return null
  const observedStart = codexTimestampMs(source.startedAt)
  const retainStart = sameInstance && previous.turnStartedAt > 0 && (!observedStart
    || previous.turnStartedAtPrecisionMs === 1 && source.turnStartedAtPrecisionMs === 1000
      && Math.floor(previous.turnStartedAt / 1000) === Math.floor(observedStart / 1000))
  const turnStartedAt = retainStart ? previous.turnStartedAt : observedStart
  const interruptedAt = codexTimestampMs(source.interruptedAt)
  const observedTerminalAt = codexTimestampMs(source.completedAt || source.interruptedAt)
  const retainTerminalAt = sameInstance && previous.terminalAt
    && (!observedTerminalAt || Number(previous.terminalAtPrecisionMs) === 1 && Number(source.terminalAtPrecisionMs) === 1000)
  const terminalAt = retainTerminalAt ? previous.terminalAt : observedTerminalAt
  const sideInterruptedAt = branchThreadId !== parentThreadId && source.status === 'interrupted' && turnRef
    && interruptedAt > 0 && interruptedAt + (source.terminalAtPrecisionMs === 1000 ? 999 : 0) >= turnStartedAt
    ? interruptedAt
    : sameTerminal && previous.turnStartedAt === turnStartedAt ? previous.sideInterruptedAt : 0
  const sideShadow = codexDesktopBridge?.sideShadows?.get(branchThreadId)
  const ordinarySide = options.ordinarySide === true || (sideShadow?.ephemeral === false && sideShadow.parentThreadId === parentThreadId
    && codexSubagentDiscovery?.codexGetThreadSourceIdentity?.(branchThreadId) === 'human')
  const value = {
    parentThreadId,
    branchThreadId,
    turnRef: turnRef || (sameTerminal ? previous.turnRef : '') || '',
    turnPredecessorRef: codexDesktopRequestCorrelation({ id: source.predecessorId }) || (sameTerminal ? previous.turnPredecessorRef : '') || '',
    causalDomain: codexCausalDomain,
    lastTurnStatus: source.status,
    lastTurnEvidence: evidence,
    activeEvidenceSequence: Number(options.activeEvidenceSequence) || Number(previous?.activeEvidenceSequence) || 0,
    terminalEvidenceSequence,
    idleConfirmed: options.idleConfirmed === true,
    turnStartedAt,
    terminalAt,
    turnStartedAtPrecisionMs: retainStart ? previous.turnStartedAtPrecisionMs : source.turnStartedAtPrecisionMs,
    terminalAtPrecisionMs: retainTerminalAt ? previous.terminalAtPrecisionMs
      : terminalAt ? source.terminalAtPrecisionMs : undefined,
    statusRequestedAt: source.statusRequestedAt,
    statusReceivedAt: source.statusReceivedAt,
    ...(sideInterruptedAt ? { sideInterruptedAt, interruptedAtPrecisionMs: source.terminalAtPrecisionMs } : {}),
    ...(ordinarySide && sideInterruptedAt ? { ordinarySideInterruptedAt: sideInterruptedAt } : {}),
    observedAt: terminalEvidenceSequence
  }
  codexPrivateBranchTerminals.delete(key)
  codexPrivateBranchTerminals.set(key, value)
  if (branchThreadId !== parentThreadId && !sameTerminal
    && codexSubagentDiscovery?.codexIsMachineRunThread?.(branchThreadId) !== true
    && codexDesktopBridge?.sideShadows?.get(branchThreadId)?.ephemeral !== true
    && codexThreadGoalNeedsTerminalRefresh(branchThreadId, {
      lastTurnStartedAt: source.startedAt, activeEvidenceSequence: value.activeEvidenceSequence
    })) {
    codexMarkThreadGoalVerifying(branchThreadId, true)
    void refreshCodexThreadGoal(branchThreadId, { force: true, publish: true })
  }
  while (codexPrivateBranchTerminals.size > CODEX_PRIVATE_BRANCH_TERMINAL_LIMIT) {
    const oldest = codexPrivateBranchTerminals.keys().next().value
    if (!oldest) break
    codexPrivateBranchTerminals.delete(oldest)
  }
  return value
}

function codexForgetPrivateBranchTerminal(parentThreadId, branchThreadId = '') {
  if (!validCodexThreadId(parentThreadId)) return
  if (validCodexThreadId(branchThreadId)) {
    codexPrivateBranchTerminals.delete(codexPrivateBranchTerminalKey(parentThreadId, branchThreadId))
    return
  }
  for (const [key, value] of codexPrivateBranchTerminals) {
    if (value.parentThreadId === parentThreadId) codexPrivateBranchTerminals.delete(key)
  }
}

function codexReadPrivateBranchTerminal(parentThreadId, branchThreadId) {
  return codexPrivateBranchTerminals.get(codexPrivateBranchTerminalKey(parentThreadId, branchThreadId)) || null
}

function codexPrivateBranchIdleConfirmed(parentThreadId, branchThreadId, known) {
  const shadow = codexDesktopBridge?.shadows?.get(branchThreadId)
    || codexDesktopBridge?.sideShadows?.get(branchThreadId)
  const activity = codexDesktopShadowActivity(shadow)
  return activity?.status === 'idle'
    || branchThreadId === parentThreadId && known?.idleConfirmed === true
}

function codexInventorySnapshotLiveSequence(parentThreadId, branchThreadId, known, shadow) {
  return codexDesktopActivityResolution
    ? codexDesktopActivityResolution.codexInventorySnapshotLiveSequence(parentThreadId, branchThreadId, known, shadow)
    : 0
}

function codexStoredConnectorStatusAuthority(known) {
  return known?.connectorStatusAuthority === 'persisted-decision'
    ? 'persisted-decision'
    : 'connector'
}

function codexRestoreConnectorActivity(known) {
  if (!known) return
  known.status = known.connectorStatus
  known.activeFlags = [...known.connectorActiveFlags]
  known.planImplementationOnly = known.connectorPlanImplementationOnly === true
  known.statusAuthority = codexStoredConnectorStatusAuthority(known)
  if (known.status === 'active'
    && known.activeFlags.some((flag) => flag === 'waitingOnUserInput' || flag === 'waitingOnApproval')
    && codexTimestampMs(known.connectorWaitingSince)) known.waitingSince = known.connectorWaitingSince
  else delete known.waitingSince
  delete known.desktopActiveSince
}

function codexDesktopActivitySupersedesAppServer(known, shadows) {
  return codexDesktopActivityResolution?.codexDesktopActivitySupersedesAppServer(known, shadows) === true
}

function codexNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function codexTimestampMs(value) {
  const parsed = codexNumber(value)
  if (parsed <= 0) return 0
  return parsed < 10_000_000_000 ? parsed * 1000 : parsed
}

const CODEX_THREAD_GOAL_STATUSES = ['active', 'paused', 'blocked', 'usageLimited', 'budgetLimited', 'complete']
const CODEX_THREAD_GOAL_NON_ACTIVE_STATUSES = ['paused', 'blocked', 'usageLimited', 'budgetLimited', 'complete']

function sanitizeCodexThreadGoal(value) {
  const source = codexRecord(value)
  const goalStatus = CODEX_THREAD_GOAL_STATUSES.includes(source.status) ? source.status : ''
  const goalUpdatedAt = codexTimestampMs(source.updatedAt)
  if (!goalStatus || !goalUpdatedAt) return null
  return { goalStatus, goalUpdatedAt, goalFreshness: 'fresh' }
}

function codexPublishThreadGoalEvidence(threadId) {
  if (!validCodexThreadId(threadId)) return false
  const parentThreadId = codexDesktopBridge?.parentThreadIdFor?.(threadId)
    || codexSideParentThreadId(threadId)
    || threadId
  const known = codexActivityInventory.get(parentThreadId)
  if (!known) return false
  const goal = codexThreadGoalCache.get(threadId)
  const verifyResumeTurn = parentThreadId === threadId && known.lastTurnStatus === 'completed'
    && !codexIsConfirmedTurnEvidence(known.lastTurnEvidence)
    && goal?.goalFreshness === 'fresh' && ['paused', 'blocked'].includes(goal.goalStatus)
  if (verifyResumeTurn) markCodexThreadTurnStatusDirty(threadId)
  return emitCodexActivityDelta([known], verifyResumeTurn, verifyResumeTurn ? 'urgent' : 'normal', [], {
    allowWithoutFingerprint: true,
    forcePrivateEvidence: true
  }) === true
}

function codexSetThreadGoalEvidence(threadId, evidence, options = {}) {
  if (!validCodexThreadId(threadId)) return { accepted: false, entry: null }
  const source = codexRecord(evidence)
  const goalStatus = [...CODEX_THREAD_GOAL_STATUSES, 'none', 'unknown'].includes(source.goalStatus)
    ? source.goalStatus
    : 'unknown'
  const goalFreshness = source.goalFreshness === 'verifying' || goalStatus === 'unknown'
    ? 'verifying'
    : 'fresh'
  const goalUpdatedAt = goalStatus === 'none' || goalStatus === 'unknown'
    ? 0
    : codexTimestampMs(source.goalUpdatedAt)
  const current = codexThreadGoalCache.get(threadId)
  const requestBaselineSequence = Number(options.requestBaselineSequence)
  const explicitlyCleared = options.explicitClear === true
    || current?.explicitlyCleared === true && (goalStatus === 'none' || goalFreshness === 'verifying')
  if (current?.explicitlyCleared && goalUpdatedAt > 0 && goalFreshness === 'fresh'
    && !Number.isInteger(requestBaselineSequence) && goalUpdatedAt <= current.retiredGoalUpdatedAt) {
    return { accepted: false, entry: current }
  }
  if (Number.isInteger(requestBaselineSequence)
    && Number(current?.goalEvidenceSequence) > requestBaselineSequence) {
    return { accepted: false, entry: current || null }
  }
  if (goalUpdatedAt > 0
    && Number(current?.goalUpdatedAt) > goalUpdatedAt
    && current?.goalFreshness === 'fresh') {
    return { accepted: false, entry: current }
  }
  const retryAt = goalFreshness === 'verifying'
    ? Number(source.retryAt) || Date.now() + CODEX_THREAD_GOAL_RETRY_MS
    : 0
  const semanticSame = current?.goalStatus === goalStatus
    && current?.goalFreshness === goalFreshness
    && Number(current?.goalUpdatedAt) === goalUpdatedAt
  if (semanticSame && !options.explicitClear && Boolean(current.explicitlyCleared) === explicitlyCleared) {
    if (retryAt && retryAt !== current.retryAt) current.retryAt = retryAt
    return { accepted: false, entry: current }
  }
  const entry = {
    goalStatus,
    goalFreshness,
    goalUpdatedAt,
    explicitlyCleared,
    retiredGoalUpdatedAt: explicitlyCleared ? Math.max(current?.retiredGoalUpdatedAt || 0,
      current?.goalUpdatedAt || 0, options.retiredGoalUpdatedAt || 0) : 0,
    goalEvidenceSequence: Number.isInteger(options.sequence) && options.sequence > 0
      ? options.sequence
      : codexNextLiveEvidenceSequence(),
    retryAt
  }
  codexThreadGoalCache.set(threadId, entry)
  if (options.publish === true) codexPublishThreadGoalEvidence(threadId)
  return { accepted: true, entry }
}

function codexMarkThreadGoalRpcUnsupported(options = {}) {
  const changed = codexThreadGoalRpcAvailable !== false
  codexThreadGoalRpcAvailable = false
  const threadIds = new Set([
    ...codexThreadGoalCache.keys(),
    ...codexActivityInventory.keys(),
    ...codexAllSideRelations().keys()
  ])
  const changedParents = new Set()
  for (const threadId of threadIds) {
    const result = codexSetThreadGoalEvidence(threadId, {
      goalStatus: 'none',
      goalFreshness: 'fresh'
    })
    if (!result.accepted) continue
    const parentThreadId = codexDesktopBridge?.parentThreadIdFor?.(threadId)
      || codexSideParentThreadId(threadId)
      || threadId
    if (validCodexThreadId(parentThreadId)) changedParents.add(parentThreadId)
  }
  if (options.publish === true && changedParents.size) {
    const entries = [...changedParents].map((threadId) => codexActivityInventory.get(threadId)).filter(Boolean)
    if (entries.length) emitCodexActivityDelta(entries, false, 'normal', [], {
      allowWithoutFingerprint: true,
      forcePrivateEvidence: true
    })
  }
  return changed
}

function codexMarkThreadGoalVerifying(threadId, advanceSequence = false) {
  const current = codexThreadGoalCache.get(threadId)
  if (current?.goalFreshness === 'verifying') {
    if (advanceSequence) current.goalEvidenceSequence = codexNextLiveEvidenceSequence()
    return current
  }
  return codexSetThreadGoalEvidence(threadId, {
    goalStatus: current?.goalStatus || 'unknown',
    goalUpdatedAt: current?.goalUpdatedAt || 0,
    goalFreshness: 'verifying',
    retryAt: Date.now() + CODEX_THREAD_GOAL_RETRY_MS
  }).entry
}

function codexGoalOwnerShadow(threadId) {
  return codexDesktopBridge?.shadows?.get(threadId) || codexDesktopBridge?.sideShadows?.get(threadId)
}

function codexPrivateThreadGoalEvidence(threadId) {
  const hostExternal = codexhostDiscovery?.externalGoalEvidence?.(threadId) || null
  if (hostExternal) return { ...hostExternal, goalSource: 'external' }
  const entry = codexThreadGoalCache.get(threadId)
  const shadow = codexGoalOwnerShadow(threadId)
  const desktop = codexDesktopShadow?.codexDesktopSideGoalEvidence?.(shadow)
  const ownerGoal = desktop || codexDesktopShadow?.codexDesktopRootGoalEvidence?.(shadow)
  if (ownerGoal && selectCodexGoalEvidenceV7?.(ownerGoal, entry) === ownerGoal) {
    return { ...ownerGoal, goalSource: 'desktop' }
  }
  if (ownerGoal?.goalUpdatedAt && entry?.explicitlyCleared && (ownerGoal.goalUpdatedAt > entry.retiredGoalUpdatedAt
    || ownerGoal.goalUpdatedAt === entry.retiredGoalUpdatedAt && ownerGoal.goalEvidenceSequence > entry.goalEvidenceSequence)) {
    checkClearedCodexGoal(threadId, entry, ownerGoal.goalUpdatedAt, shadow.ownerClientId, ownerGoal.goalEvidenceSequence)
  }
  if (!entry) {
    return codexThreadGoalRpcAvailable === false
      ? { goalStatus: 'none', goalFreshness: 'fresh', goalEvidenceSequence: 0, goalUpdatedAt: 0, goalSource: 'absent' }
      : { goalStatus: 'unknown', goalFreshness: 'verifying', goalEvidenceSequence: 0, goalUpdatedAt: 0,
          goalSource: codexThreadGoalRefreshes.has(threadId) ? 'pending' : 'unobserved' }
  }
  return {
    goalStatus: entry.goalStatus,
    goalFreshness: entry.goalFreshness,
    goalSource: 'app-server',
    goalEvidenceSequence: Number(entry.goalEvidenceSequence) || 0,
    goalUpdatedAt: Number(entry.goalUpdatedAt) || 0
  }
}

function checkClearedCodexGoal(threadId, entry, updatedAt, owner = '', observationSequence = 0) {
  if (codexThreadGoalRpcAvailable === false || entry.retryAt > Date.now()) return
  const streamGeneration = codexDesktopBridge?.streamGeneration
  const signature = JSON.stringify([updatedAt, owner, streamGeneration, observationSequence])
  if (entry.clearCheck === signature) return
  entry.clearCheck = signature
  const read = () => {
    if (codexThreadGoalCache.get(threadId) !== entry || entry.clearCheck !== signature) return
    if (owner && (streamGeneration !== codexDesktopBridge?.streamGeneration
      || owner !== codexGoalOwnerShadow(threadId)?.ownerClientId)) return
    return refreshCodexThreadGoal(threadId, { force: true, publish: true, owner, streamGeneration })
  }
  // A pre-clear read cannot confirm a post-clear observation. Wait for its
  // baseline guard to settle before issuing a read for the current target.
  const pending = codexThreadGoalRefreshes.get(threadId)?.operation
  if (pending) void pending.then(read)
  else void read()
}

function codexThreadGoalNeedsTerminalRefresh(threadId, known) {
  if (codexThreadGoalRpcAvailable === false) return false
  const entry = codexPrivateThreadGoalEvidence(threadId)
  if (!entry || entry.goalFreshness === 'verifying' || entry.goalStatus === 'unknown') return true
  // A cached active Goal predates this exact terminal Turn observation. It may
  // legitimately remain active for another automatic Turn, but it may also
  // have completed without its notification reaching this process. Re-read it
  // before allowing either outcome to settle.
  if (entry.goalStatus === 'active') return true
  if (!CODEX_THREAD_GOAL_NON_ACTIVE_STATUSES.includes(entry.goalStatus)) return false
  const turnStartedAt = codexTimestampMs(known?.lastTurnStartedAt)
  const activeSequence = Number(known?.activeEvidenceSequence) || 0
  return (entry.goalUpdatedAt > 0 && turnStartedAt > entry.goalUpdatedAt)
    || (entry.goalUpdatedAt > 0
      && turnStartedAt === entry.goalUpdatedAt
      && activeSequence > Number(entry.goalEvidenceSequence || 0))
    || (entry.goalUpdatedAt === 0 && activeSequence > Number(entry.goalEvidenceSequence || 0))
}

function refreshCodexThreadGoal(threadId, options = {}) {
  if (!validCodexThreadId(threadId) || codexRetiredThreadIds.has(threadId)
    || codexSubagentDiscovery?.codexIsInternalReviewThread?.(threadId) === true) return Promise.resolve(null)
  // Extra-process ids never reach the App Server; a read would only leave a verifying entry.
  if (codexhostDiscovery?.externalGoalEvidence?.(threadId)) return Promise.resolve(null)
  const shadow = codexDesktopBridge?.sideShadows?.get(threadId)
  if (shadow?.ephemeral === true && !(options.owner && shadow.nativeGoal?.kind === 'goal')) {
    return Promise.resolve(codexDesktopShadow?.codexDesktopSideGoalEvidence?.(shadow) || null)
  }
  const generation = codexThreadGoalGeneration
  const sourceScope = options.inventoryScope || { ...currentCodexInventoryScope(), listVersion: null }
  const originalParent = codexSideParentThreadId(threadId) || ''
  const parentThreadId = options.parentThreadId ?? originalParent
  const scopeCurrent = () => {
    const liveParent = codexSideParentThreadId(threadId) || ''
    const parentCurrent = liveParent === parentThreadId || (!liveParent && !originalParent && Boolean(options.inventoryScope))
    return generation === codexThreadGoalGeneration && codexSnapshotScopeCurrent(sourceScope)
      && parentCurrent && !codexRetiredThreadIds.has(threadId)
      && !codexSubagentDiscovery?.codexIsInternalReviewThread?.(threadId)
      && (!options.owner || options.streamGeneration === codexDesktopBridge?.streamGeneration
        && options.owner === codexGoalOwnerShadow(threadId)?.ownerClientId
        && !codexGoalOwnerShadow(threadId)?.ownerDisconnectedAt)
  }
  if (!scopeCurrent()) return Promise.resolve(null)
  const current = codexThreadGoalCache.get(threadId)
  if (codexThreadGoalRpcAvailable === false) {
    return Promise.resolve(codexSetThreadGoalEvidence(threadId, {
      goalStatus: 'none',
      goalFreshness: 'fresh'
    }, { publish: options.publish === true }).entry)
  }
  if (options.force !== true && current) {
    if (current.goalFreshness === 'fresh') return Promise.resolve(current)
    if (Number(current.retryAt) > Date.now()) return Promise.resolve(current)
  }
  const inFlight = codexThreadGoalRefreshes.get(threadId)
  if (inFlight?.parentThreadId === parentThreadId && (!options.owner || options.owner === inFlight.owner) && inFlight.current()) {
    if (options.publish === true) inFlight.publish = true
    return inFlight.operation
  }
  const requestBaselineSequence = Number(current?.goalEvidenceSequence) || 0
  const request = { parentThreadId, owner: options.owner, publish: options.publish === true }
  request.current = () => codexThreadGoalRefreshes.get(threadId) === request
    && scopeCurrent()
    && (Number(codexThreadGoalCache.get(threadId)?.goalEvidenceSequence) || 0) <= requestBaselineSequence
  request.operation = Promise.resolve().then(async () => {
    if (!request.current()) return null
    try {
      const response = codexRecord(await requestCodexRpc(
        'thread/goal/get',
        { threadId },
        CODEX_THREAD_GOAL_TIMEOUT_MS,
        () => {
          if (!request.current()) return false
          options.onRead?.()
          return true
        }
      ))
      if (!request.current()) return null
      if (!Object.hasOwn(response, 'goal')) throw codexError('protocol-error', 'Codex Goal field missing')
      const goal = sanitizeCodexThreadGoal(response.goal)
      if (response.goal !== null && (!goal || response.goal.threadId != null && response.goal.threadId !== threadId)) {
        throw codexError('protocol-error', 'Codex Goal state is invalid')
      }
      codexThreadGoalRpcAvailable = true
      return codexSetThreadGoalEvidence(threadId, goal || {
        goalStatus: 'none',
        goalFreshness: 'fresh'
      }, {
        requestBaselineSequence,
        publish: request.publish
      }).entry
    } catch (error) {
      if (!request.current()) return null
      if (Number(error?.rpcCode) === -32601 || Number(error?.code) === -32601) {
        codexMarkThreadGoalRpcUnsupported({ publish: request.publish })
        codexSetThreadGoalEvidence(threadId, {
          goalStatus: 'none',
          goalFreshness: 'fresh'
        }, { publish: request.publish })
        return codexThreadGoalCache.get(threadId) || null
      }
      const latest = codexThreadGoalCache.get(threadId)
      return codexSetThreadGoalEvidence(threadId, {
        goalStatus: latest?.goalStatus || 'unknown',
        goalUpdatedAt: latest?.goalUpdatedAt || 0,
        goalFreshness: 'verifying',
        retryAt: Date.now() + CODEX_THREAD_GOAL_RETRY_MS
      }, {
        requestBaselineSequence,
        publish: request.publish
      }).entry
    }
  }).finally(() => {
    if (codexThreadGoalRefreshes.get(threadId) === request) codexThreadGoalRefreshes.delete(threadId)
  })
  codexThreadGoalRefreshes.set(threadId, request)
  return request.operation
}

async function readCodexThreadGoals(rows, scope = null, relations = null) {
  const listedIds = new Set((Array.isArray(rows) ? rows : []).map((row) => codexRecord(row).id).filter(validCodexThreadId))
  const queue = [...new Set([
    ...listedIds,
    ...(codexDesktopBridge?.sideShadows?.keys() || [])
  ])].filter(validCodexThreadId)
  const stats = { goalReads: 0, goalReused: 0, goalStopped: false }
  let nextMember = 0
  const onRead = () => { stats.goalReads += 1 }
  const workers = Array.from(
    { length: Math.min(CODEX_THREAD_TURN_STATUS_CONCURRENCY, queue.length) },
    async () => {
      for (;;) {
        if (scope && !codexSnapshotScopeCurrent(scope)) {
          stats.goalStopped = true
          return
        }
        const threadId = queue[nextMember++]
        if (!threadId) return
        const current = codexThreadGoalCache.get(threadId)
        const liveParent = codexSideParentThreadId(threadId) || ''
        const expectedParent = listedIds.has(threadId) ? relations?.get(threadId) || '' : liveParent
        if (relations && liveParent && expectedParent !== liveParent) continue
        const verifyResumeGoal = !expectedParent && ['paused', 'blocked'].includes(current?.goalStatus)
        if (!verifyResumeGoal && current?.goalFreshness === 'fresh' && current.goalStatus !== 'unknown') {
          stats.goalReused += 1
          continue
        }
        await refreshCodexThreadGoal(threadId, scope
          ? { inventoryScope: scope, parentThreadId: expectedParent, onRead, force: verifyResumeGoal }
          : { onRead, force: verifyResumeGoal })
      }
    }
  )
  await Promise.all(workers)
  return stats
}

function codexPercent(value) {
  return Math.max(0, Math.min(100, Math.round(codexNumber(value))))
}

function codexLaunchCandidate(source, state) {
  return codexLaunchPathPreference
    ? codexLaunchPathPreference.codexLaunchCandidate(source, state)
    : { source, state }
}

function codexLaunchResult(plan, launchMode, manualLaunchPathState, launchCandidates) {
  return codexLaunchPathPreference
    ? codexLaunchPathPreference.codexLaunchResult(plan, launchMode, manualLaunchPathState, launchCandidates)
    : { ...plan, launchMode, manualLaunchPathState, launchCandidates: launchCandidates.slice(0, 8) }
}

function codexSpawnEnvironment(command, additions = {}) {
  const platformPath = codexPlatformPath()
  const env = { ...(process.env || {}), ...additions }
  if (!platformPath.isAbsolute(command)) return env
  const pathKey = process.platform === 'win32'
    ? Object.keys(env).find((key) => key.toLowerCase() === 'path') || 'Path'
    : 'PATH'
  const commandDir = platformPath.dirname(command)
  const existing = typeof env[pathKey] === 'string' ? env[pathKey] : ''
  const entries = existing.split(platformPath.delimiter).filter(Boolean)
  env[pathKey] = [commandDir, ...entries.filter((entry) => entry !== commandDir)].join(platformPath.delimiter)
  return env
}

function resolveCodexLaunchPlan() {
  return codexLaunchPathPreference
    ? codexLaunchPathPreference.prepareCodexLaunchPlan()
    : codexLaunchResult(codexLaunchPlan('codex', 'unknown', false), 'automatic', 'not-configured', [])
}

function readCodexProbeResult(command, args, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      clearTimeout(guard)
      resolve(value)
    }
    const guard = setTimeout(() => finish({ ok: false, stdout: '' }), timeoutMs + 250)
    try {
      execFile(command, args, {
        encoding: 'utf8',
        maxBuffer: CODEX_PROCESS_OUTPUT_LIMIT,
        timeout: timeoutMs,
        windowsHide: true
      }, (error, stdout) => finish({ ok: !error, stdout: error ? '' : String(stdout || '') }))
    } catch {
      finish({ ok: false, stdout: '' })
    }
  })
}

function inspectCodexConfigFile() {
  const platformPath = codexPlatformPath()
  const env = process.env || {}
  const codexHome = typeof env.CODEX_HOME === 'string' && env.CODEX_HOME.trim()
    ? env.CODEX_HOME.trim()
    : platformPath.join(os.homedir(), '.codex')
  const configFile = platformPath.join(codexHome, 'config.toml')
  try {
    if (!fs.existsSync(configFile)) return 'missing'
    if (typeof fs.accessSync === 'function') fs.accessSync(configFile, fs.constants && fs.constants.R_OK)
    return 'detected'
  } catch {
    return 'unreadable'
  }
}

async function inspectCodexRelatedProcess() {
  if (codexProcessAlive()) return 'running'
  if (process.platform === 'darwin') {
    const result = await readCodexProbeResult('/bin/ps', ['-ax', '-o', 'comm='], 1_500)
    if (!result.ok) return 'unknown'
    const running = result.stdout.split(/\r?\n/).some((line) => {
      const executable = line.trim().split('/').pop() || ''
      return /^codex(?:\.exe)?$/i.test(executable)
    })
    return running ? 'running' : 'not-running'
  }
  if (process.platform === 'win32') {
    const platformPath = codexPlatformPath()
    const systemRoot = process.env.SystemRoot || 'C:\\Windows'
    const tasklist = platformPath.join(systemRoot, 'System32', 'tasklist.exe')
    const result = await readCodexProbeResult(tasklist, ['/FO', 'CSV', '/NH'], 1_500)
    if (!result.ok) return 'unknown'
    const running = result.stdout.split(/\r?\n/).some((line) => /^"?codex(?:\.exe)?"?,/i.test(line.trim()))
    return running ? 'running' : 'not-running'
  }
  return 'unknown'
}

async function inspectCodexEnvironment() {
  const platform = process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'unsupported'
  const launch = await resolveCodexLaunchPlan()
  const processState = await inspectCodexRelatedProcess()
  const desktopBridgeState = codexEnsureDesktopBridge().state
  const runtimeState = platform === 'unsupported' ? 'unsupported' : launch.detected ? 'detected' : launch.invalid ? 'unusable' : 'missing'
  return {
    version: 1,
    checking: false,
    platform,
    runtimeState,
    runtimeSource: launch.detected || launch.invalid ? launch.source : 'unknown',
    processState,
    configState: platform === 'unsupported' ? 'unknown' : inspectCodexConfigFile(),
    connectionState: codexProcessAlive() ? 'connected' : 'not-checked',
    desktopBridgeState,
    launchMode: launch.launchMode,
    manualLaunchPathState: launch.manualLaunchPathState,
    launchCandidates: launch.launchCandidates,
    statusFeedMode: desktopBridgeState === 'connected'
      ? 'desktop-live'
      : platform === 'unsupported' ? 'unavailable' : 'connector-fallback',
    ...(codexDesktopLaunch ? { codexhost: await codexDesktopLaunch.inspect(companionOpenReadinessSettings) } : {}),
    checkedAt: Date.now(),
    ...(launch.invalid ? { errorCode: 'runtime-unavailable' } : {})
  }
}

async function setCodexLaunchPath(pathValue) {
  const manualPath = normalizeCodexLaunchPathPreference(pathValue)
  if (!manualPath) throw codexError('runtime-unavailable', '请输入 Codex CLI 可执行文件的完整绝对路径')
  const exists = codexLaunchPathIsFile(manualPath)
  const plan = exists ? codexLaunchPlan(manualPath, 'manual', true) : null
  if (!plan || !plan.detected) throw codexError('runtime-unavailable', '所选 Codex CLI 路径不可用，请选择可执行文件本身')
  const previous = readCodexLaunchPathPreference()
  if (!writeCodexLaunchPathPreference(manualPath)) throw codexError('unavailable', '无法保存手动 Codex CLI 位置')
  if (previous !== manualPath) invalidateCompanionCodexSource('cli-path-changed')
  return inspectCodexEnvironment()
}

async function clearCodexLaunchPath() {
  const previous = readCodexLaunchPathPreference()
  if (!writeCodexLaunchPathPreference('')) throw codexError('unavailable', '无法清除手动 Codex CLI 位置')
  if (previous) invalidateCompanionCodexSource('cli-path-changed')
  return inspectCodexEnvironment()
}

async function setCodexhostPath(pathValue) {
  if (!codexDesktopLaunch) throw codexError('unavailable', '当前运行时不支持设置 codexhost 位置')
  if (!codexDesktopLaunch.writeCodexhostManualPath(pathValue)) {
    throw codexError('runtime-unavailable', '请输入 codexhost 可执行文件的完整绝对路径')
  }
  if (codexDesktopLaunch.resolveCodexhostCliPath().state !== 'manual-valid') {
    codexDesktopLaunch.clearCodexhostManualPath()
    throw codexError('runtime-unavailable', '所选 codexhost 路径不可用，请选择可执行文件本身')
  }
  return inspectCodexEnvironment()
}

async function clearCodexhostPath() {
  if (!codexDesktopLaunch || !codexDesktopLaunch.clearCodexhostManualPath()) {
    throw codexError('unavailable', '无法清除手动 codexhost 位置')
  }
  return inspectCodexEnvironment()
}

function rejectCodexPending(error) {
  for (const pending of codexRpcPending.values()) {
    clearTimeout(pending.timeoutId)
    pending.reject(error)
  }
  codexRpcPending.clear()
}

function inspectCodexStderr(chunk) {
  if (this !== codexProcess?.stderr) return
  const sample = Buffer.isBuffer(chunk)
    ? chunk.subarray(0, 512).toString('utf8')
    : String(chunk || '').slice(0, 512)
  const normalized = sample.toLowerCase()
  if ((normalized.includes('env: node') || normalized.includes('node: not found')) && normalized.includes('no such file')) {
    codexStartupHint = 'node-not-found'
  }
}

function codexProcessEndError(reason) {
  const reasonCode = reason && typeof reason === 'object' ? String(reason.code || '') : ''
  if (reasonCode === 'ENOENT' || codexStartupHint === 'node-not-found') {
    return codexError('runtime-unavailable', 'Codex runtime unavailable')
  }
  return codexError('process-exited', 'Codex App Server exited')
}

// A failed load degrades to "no endpoint, not secure": the connection
// attempt this feeds never fires, and callers already treat a missing
// endpoint as "Desktop IPC unavailable."
function codexDesktopIpcEndpoint() {
  return codexDesktopIpcEndpointModule ? codexDesktopIpcEndpointModule.codexDesktopIpcEndpoint() : ''
}

// A failed load falls back to answers that never claim a match or a wait
// state: no correlation, no timestamp, no flag. Callers already treat those
// as "nothing to report" rather than as a distinct case.
function codexDesktopRequestTimestamp(value) {
  return codexDesktopRequestProjection ? codexDesktopRequestProjection.codexDesktopRequestTimestamp(value) : 0
}

function codexDesktopRequestCorrelation(value) {
  return codexDesktopRequestProjection ? codexDesktopRequestProjection.codexDesktopRequestCorrelation(value) : ''
}

function codexDesktopProjectedRequest(value, observedAt = Date.now(), previous = null) {
  if (codexDesktopRequestProjection) return codexDesktopRequestProjection.codexDesktopProjectedRequest(value, observedAt, previous)
  const source = codexRecord(value)
  return {
    type: typeof source.type === 'string' ? source.type.slice(0, 80) : '',
    method: typeof source.method === 'string' ? source.method.slice(0, 120) : '',
    observedAt: codexTimestampMs(observedAt) || Date.now(),
    observedSequence: codexNextLiveEvidenceSequence()
  }
}

function codexDesktopProjectedRequests(values, previous = []) {
  if (codexDesktopRequestProjection) return codexDesktopRequestProjection.codexDesktopProjectedRequests(values, previous)
  const observedAt = Date.now()
  return values.map((value) => codexDesktopProjectedRequest(value, observedAt, null))
}

function codexDesktopIsPlanImplementationRequest(request) {
  return codexDesktopRequestProjection ? codexDesktopRequestProjection.codexDesktopIsPlanImplementationRequest(request) : false
}

function codexDesktopRequestKind(request) {
  return codexDesktopRequestProjection ? codexDesktopRequestProjection.codexDesktopRequestKind(request) : ''
}

function codexDesktopRequestFlag(request) {
  return codexDesktopRequestProjection ? codexDesktopRequestProjection.codexDesktopRequestFlag(request) : ''
}

function codexDesktopOpenPlanItemRequests(shadow) {
  return codexDesktopRequestProjection?.codexDesktopOpenPlanItemRequests?.(shadow, codexDesktopBridge) || []
}

// A failed load reads every observation as visible (clearSequence 0, no
// resolved-set check): the caller's own history-based edge detection still
// applies, it just loses the explicit-clear fast path.
function codexWaitingFlagClearSequence(waitingState, flag) {
  return codexWaitingEvidence ? codexWaitingEvidence.codexWaitingFlagClearSequence(waitingState, flag) : 0
}

function codexWaitingEvidenceVisible(waitingState, flag, observedSequence) {
  return codexWaitingEvidence ? codexWaitingEvidence.codexWaitingEvidenceVisible(waitingState, flag, observedSequence) : true
}

function codexDesktopRuntimeHasWaitingFlags(runtime) {
  return codexDesktopRequestProjection?.codexDesktopRuntimeHasWaitingFlags(runtime) === true
}

function codexDesktopRuntimeBecamePlainActive(previousRuntime, currentRuntime) {
  return codexDesktopRequestProjection?.codexDesktopRuntimeBecamePlainActive(previousRuntime, currentRuntime) === true
}

// A failed load returns no sequences rather than guessing at a watermark:
// callers merge this into a larger sequences map, so an empty result simply
// contributes nothing this round.
function codexDesktopRuntimeWaitingSequences(flags, previousFlags = [], previousSequences = {}, options = {}) {
  return codexDesktopShadow
    ? codexDesktopShadow.codexDesktopRuntimeWaitingSequences(flags, previousFlags, previousSequences, options)
    : {}
}

/**
 * One private reducer owns both edges of the actionable-wait lifecycle.
 * Callers provide only finite waiting flags and timestamps; request identity,
 * method payloads and rollout correlations never cross the preload boundary.
 */
function codexReduceWaitingEdge(input = {}) {
  return codexDesktopActivityResolution
    ? codexDesktopActivityResolution.codexReduceWaitingEdge(input)
    : { flags: [], waiting: false, waitingSince: 0, changed: false }
}

function codexDesktopPersistedUnread(known) {
  return codexDesktopShadow
    ? codexDesktopShadow.persistedConnectorUnread(known)
    : { hasUnreadTurn: false, unreadAuthority: 'unavailable' }
}

function codexIsConfirmedTurnEvidence(value) {
  return value === 'turn-completed' || value === 'targeted-after-exit' || value === 'snapshot-corroborated'
}

function honorHostExternalProjection(threadId, known, activity) {
  return typeof codexhostDiscovery?.honorExternalProjection === 'function'
    ? codexhostDiscovery.honorExternalProjection(threadId, known, activity)
    : activity
}

function honorHostExternalOpenRead(threadId, result) {
  return typeof codexhostDiscovery?.honorExternalOpenRead === 'function'
    ? codexhostDiscovery.honorExternalOpenRead(threadId, result, (id) => {
      codexEnsureDesktopBridge()?.markThreadOpenedRead(id)
    })
    : result
}

function codexDesktopUnreadObservation(bridge, known, threadId, shadow, persistedUnreadIds) {
  // A machine sub-run (subagent/guardian review) is never user-read: it sits in
  // the native unread set forever, so it answers read before any other source.
  if (codexSubagentDiscovery?.codexIsMachineRunThread?.(threadId) === true) {
    return { hasUnreadTurn: false, unreadAuthority: 'desktop-persisted' }
  }
  if (codexDesktopOpenedReadAcknowledgements.has(threadId)) {
    return { hasUnreadTurn: false, unreadAuthority: 'desktop-live' }
  }
  if (codexhostDiscovery?.isExternalThreadId?.(threadId) === true) {
    return codexhostDiscovery.compareHostDesktopUnread(known, {
      connected: bridge?.state === 'connected',
      liveUnread: bridge?.liveUnread.get(threadId),
      shadow,
      openedRead: codexhostDiscovery.isExternalOpenedRead?.(threadId) === true
    })
  }
  const cachedUnread = bridge?.liveUnread.get(threadId)
  const liveUnread = bridge?.state === 'connected' || cachedUnread?.ownerClientId === 'eypc-open'
    ? cachedUnread
    : null
  // Native Codex honours both polarities of exact Desktop evidence.
  const exactEvidence = codexDesktopShadow
    ? codexDesktopShadow.desktopReadEvidence({ connected: bridge?.state === 'connected', liveUnread: cachedUnread, shadow })
    : null
  if (exactEvidence) {
    return { hasUnreadTurn: exactEvidence === 'unread', unreadAuthority: 'desktop-live' }
  }
  // A refollow snapshot is the only replayable current-state evidence after
  // an exact read event was missed while EyPc was disconnected. Its explicit
  // false may clear a stale persisted true. A snapshot true remains weaker
  // than native non-membership; completion publication already clears any
  // pre-completion false before a new unread transition is reconciled.
  if (shadow?.unreadEvidence === 'snapshot' && shadow.hasUnreadTurn === false) {
    return { hasUnreadTurn: false, unreadAuthority: 'desktop-live' }
  }
  // A successfully parsed native set remains authoritative over snapshot true:
  // both membership and non-membership beat that weaker positive replay.
  if (persistedUnreadIds instanceof Set) {
    return { hasUnreadTurn: persistedUnreadIds.has(threadId), unreadAuthority: 'desktop-persisted' }
  }
  // Once this preload session has successfully parsed Codex's native unread
  // set, a transient atomic-replace/read failure must not demote that exact
  // membership/nonmembership to a weaker snapshot true. The bridge cache also
  // spans a full inventory object replacement, which prevents refresh/shortcut
  // paths from publishing one stale unread frame before Desktop corrects it.
  if (bridge?.persistedUnread?.has(threadId)) {
    return {
      hasUnreadTurn: bridge.persistedUnread.get(threadId) === true,
      unreadAuthority: 'desktop-persisted'
    }
  }
  const lastPersisted = codexDesktopPersistedUnread(known)
  if (lastPersisted.unreadAuthority === 'desktop-persisted') return lastPersisted
  if (typeof liveUnread?.hasUnreadTurn === 'boolean' || typeof shadow?.hasUnreadTurn === 'boolean') {
    const fallback = typeof liveUnread?.hasUnreadTurn === 'boolean' ? liveUnread : shadow
    return { hasUnreadTurn: fallback?.hasUnreadTurn === true, unreadAuthority: 'desktop-live' }
  }
  return codexDesktopPersistedUnread(known)
}

// A failed load reads as no unread evidence at all: the same shape an
// observation set with nothing positive already produces.
function codexDesktopAggregateUnread(bridge, known, parentThreadId, ownShadow, childEntries, persistedUnreadIds) {
  // A machine sub-run (subagent/guardian) sits in the desktop unread set
  // forever because the user never opens it. Letting it into this aggregation
  // pinned every parent 'desktop-persisted unread' while the opened-read
  // acknowledgement kept publishing read — the completed-unread tug-of-war.
  const humanChildEntries = (Array.isArray(childEntries) ? childEntries : [])
    .filter(([threadId]) => codexSubagentDiscovery?.codexIsMachineRunThread?.(threadId) !== true)
  return codexDesktopActivityAggregation
    ? codexDesktopActivityAggregation.codexDesktopAggregateUnread(bridge, known, parentThreadId, ownShadow, humanChildEntries, persistedUnreadIds)
    : { hasUnreadTurn: false, unreadAuthority: 'unavailable' }
}

function codexPersistDesktopSideRelationHints() {
  if (codexDesktopSideRelationPersistTimer) clearTimeout(codexDesktopSideRelationPersistTimer)
  codexDesktopSideRelationPersistTimer = null
  if (!codexSideRelationHints) return false
  try {
    return globalThis.utools?.dbStorage?.setItem?.(
      CODEX_DESKTOP_SIDE_RELATION_STORAGE_KEY,
      codexSideRelationHints.codexSideRelationHintPayload(
        codexDesktopSideRelations,
        codexDesktopSideRelationObservedAt,
        Date.now()
      )
    ) !== false
  } catch {
    return false
  }
}

function codexScheduleDesktopSideRelationHintPersist() {
  if (!codexSideRelationHints || codexDesktopSideRelationPersistTimer) return
  codexDesktopSideRelationPersistTimer = setTimeout(codexPersistDesktopSideRelationHints, 50)
  codexDesktopSideRelationPersistTimer.unref?.()
}

function codexRestoreDesktopSideRelationHints() {
  if (codexDesktopSideRelationHintsRestored) return
  codexDesktopSideRelationHintsRestored = true
  if (!codexSideRelationHints) return
  let rows = []
  try {
    rows = codexSideRelationHints.codexRestoredSideRelationHints(
      globalThis.utools?.dbStorage?.getItem?.(CODEX_DESKTOP_SIDE_RELATION_STORAGE_KEY),
      Date.now()
    )
  } catch {
    return
  }
  let restored = 0
  for (const row of rows) {
    if (codexDesktopSideRelations.has(row.threadId) || codexRejectInternalReviewThread(row.threadId)) continue
    // Restore fills the in-memory hint table only. No goal RPC, no shadow, no
    // activity: the follow plus targeted latest-Turn machinery decides state.
    codexDesktopSideRelations.set(row.threadId, row.parentThreadId)
    codexDesktopSideRelationObservedAt.set(row.threadId, row.observedAt)
    restored += 1
  }
  if (!restored) return
  codexInventoryRelationRevision += 1
  recordCompanionDiagnosticEvent({
    level: 'info',
    scope: 'task-topology',
    event: 'side-relation-hints-restored',
    outcome: 'restored',
    provider: 'codex',
    details: { count: restored }
  })
}

function codexSideParentThreadId(threadId) {
  return codexInventorySideRelations.get(threadId)
    || codexDesktopSideRelations.get(threadId)
    || ''
}

function codexAllSideRelations() {
  const relations = new Map(codexDesktopSideRelations)
  for (const [threadId, parentThreadId] of codexInventorySideRelations) {
    relations.set(threadId, parentThreadId)
  }
  return relations
}

function codexSideMembersForRoot(parentThreadId) {
  const bridge = codexDesktopBridge
  if (codexSideRootsIndex?.revision !== codexInventoryRelationRevision || codexSideRootsIndex.bridge !== bridge) {
    const relations = codexAllSideRelations()
    for (const [childId, shadow] of bridge?.sideShadows || []) {
      if (!relations.has(childId) && shadow.parentThreadId) relations.set(childId, shadow.parentThreadId)
    }
    const roots = new Map()
    for (const [childId, rootId] of relations) {
      if (!roots.has(rootId)) roots.set(rootId, new Set())
      roots.get(rootId).add(childId)
    }
    codexSideRootsIndex = { revision: codexInventoryRelationRevision, bridge, roots }
  }
  return codexSideRootsIndex.roots.get(parentThreadId)
}

function codexForgetEmptySideHistory(threadId, parentThreadId) {
  const cached = codexThreadTurnStatusCache.get(threadId)
  if (cached?.emptySideHistory && cached.emptySideHistory.parentThreadId === parentThreadId) {
    codexThreadTurnStatusCache.delete(threadId)
  }
}

function codexForgetInventorySideRelation(threadId, options = {}) {
  const parentThreadId = codexInventorySideRelations.get(threadId)
  if (parentThreadId) {
    codexTargetedInventoryFences.delete(threadId)
    codexInventoryRelationRevision += 1
  }
  const tracker = codexRolloutDecisionTrackers.get(threadId)
  if (tracker) delete tracker.rolloutSuccessorItem
  if (parentThreadId) codexDesktopRequestProjection?.codexDesktopReconcileOwnerTarget?.(codexDesktopBridge, threadId, true)
  if (validCodexThreadId(parentThreadId)) codexForgetPrivateBranchTerminal(parentThreadId, threadId)
  codexForgetEmptySideHistory(threadId, parentThreadId)
  codexInventorySideRelations.delete(threadId)
  codexInventorySideBranchEvidence.delete(threadId)
  if (options.preserveDesktopRelation === true) return
  codexDesktopBridge?.cancelLatestTurnRefresh(threadId)
  codexDesktopBridge?.cancelWaitingEdgeRefresh(threadId)
  codexDesktopBridge?.forgetWaitingState(threadId)
  codexAppServerSideActivities.delete(threadId)
  codexDesktopOpenedReadAcknowledgements.delete(threadId)
  if (parentThreadId) {
    const memberKey = `codex-child:${codexPrivateBranchRef(parentThreadId, threadId)}`
    codexDesktopRequestProjection?.codexDesktopClearFallbackInteractions(memberKey)
    codexCompleteRequestSetRevisions.delete(memberKey)
  }
  if (codexDesktopSideRelations.has(threadId)) codexForgetDesktopSideRelation(threadId)
  codexDesktopBridge?.sideShadows?.delete(threadId)
  codexDesktopBridge?.sideRecoveryPending?.delete(threadId)
  codexDesktopBridge?.liveUnread?.delete(threadId)
  codexDesktopBridge?.persistedUnread?.delete(threadId)
}

function codexForgetInventorySideRelationsForParent(parentThreadId) {
  for (const [threadId, parent] of codexInventorySideRelations) {
    if (parent === parentThreadId) codexForgetInventorySideRelation(threadId)
  }
}

// Source classification is retained by the discovery owner. Only explicit
// internal review evidence can revoke membership; unknown metadata cannot.
function codexRejectInternalReviewThread(threadId, sourceKind) {
  if (sourceKind) codexSubagentDiscovery?.codexObserveThreadSourceKind?.(threadId, sourceKind)
  if (codexSubagentDiscovery?.codexIsInternalReviewThread?.(threadId) !== true) return false
  const bridge = codexDesktopBridge
  const parents = [...new Set([codexInventorySideRelations.get(threadId), codexDesktopSideRelations.get(threadId), bridge?.sideShadows.get(threadId)?.parentThreadId])].filter(validCodexThreadId)
  const removedMemberKeys = parents.map((parent) => `codex-child:${codexPrivateBranchRef(parent, threadId)}`)
  const archivedKey = codexArchivedActivityKey(threadId)
  codexForgetInventorySideRelation(threadId)
  codexForgetDesktopSideRelation(threadId)
  bridge?.forgetWaitingState(threadId)
  bridge?.cancelLatestTurnRefresh(threadId)
  bridge?.cancelCompletionUnreadRefresh(threadId)
  bridge?.cancelWaitingEdgeRefresh(threadId)
  for (const map of [bridge?.shadows, bridge?.sideShadows, bridge?.sideRecoveryPending, bridge?.inventory, bridge?.liveUnread, bridge?.persistedUnread, codexDesktopOpenedReadAcknowledgements]) map?.delete(threadId)
  codexThreadTurnStatusCache.delete(threadId)
  codexThreadTurnStatusDirty.delete(threadId)
  codexThreadGoalCache.delete(threadId)
  codexThreadGoalRefreshes.delete(threadId)
  const entries = parents.map((parent) => codexActivityInventory.get(parent)).filter(Boolean)
  for (const parent of parents) {
    const known = codexActivityInventory.get(parent)
    if (!known) continue
    Object.assign(known, codexDesktopActivityAggregation?.codexParentActivityAfterMemberRemoval(codexPrivateBranchEvidence(parent, known)?.branches, known) || {})
  }
  if (removedMemberKeys.length || archivedKey) emitCodexActivityDelta(entries, false, 'urgent', archivedKey ? [archivedKey] : [], { removedMemberKeys, allowWithoutFingerprint: true, forcePrivateEvidence: true })
  return true
}

function codexObserveThreadMembership(rows) {
  codexRetainReferencedThreadIdentities()
  for (const threadId of codexSubagentDiscovery?.codexObserveThreadRows?.(rows) || []) codexRejectInternalReviewThread(threadId)
}

function codexRetainReferencedThreadIdentities() {
  codexSubagentDiscovery?.codexRetainThreadIds?.(new Set([
    ...codexActivityInventory.keys(),
    ...codexInventorySideRelations.keys(), ...codexInventorySideRelations.values(),
    ...codexDesktopSideRelations.keys(), ...codexDesktopSideRelations.values(),
    ...(codexDesktopBridge?.shadows?.keys() || []),
    ...(codexDesktopBridge?.sideShadows?.keys() || [])
  ]))
}

function codexRememberDesktopSideRelation(threadId, parentThreadId) {
  if (codexRejectInternalReviewThread(threadId) || !validCodexThreadId(threadId)
    || !validCodexThreadId(parentThreadId)
    || threadId === parentThreadId) return false
  const previousParentThreadId = codexDesktopSideRelations.get(threadId)
  if (previousParentThreadId !== parentThreadId) {
    codexTargetedInventoryFences.delete(threadId)
    codexInventoryRelationRevision += 1
  }
  if (validCodexThreadId(previousParentThreadId) && previousParentThreadId !== parentThreadId) {
    codexDesktopRequestProjection?.codexDesktopReconcileOwnerTarget?.(codexDesktopBridge, threadId, true)
    codexForgetPrivateBranchTerminal(previousParentThreadId, threadId)
    codexForgetEmptySideHistory(threadId, previousParentThreadId)
    codexAppServerSideActivities.delete(threadId)
  }
  codexDesktopSideRelations.delete(threadId)
  codexDesktopSideRelations.set(threadId, parentThreadId)
  codexDesktopSideRelationObservedAt.set(threadId, Date.now())
  while (codexDesktopSideRelations.size > CODEX_DESKTOP_SIDE_RELATION_LIMIT) {
    const oldest = codexDesktopSideRelations.keys().next().value
    if (!oldest) break
    const oldestParent = codexDesktopSideRelations.get(oldest)
    codexTargetedInventoryFences.delete(oldest)
    if (validCodexThreadId(oldestParent)) codexForgetPrivateBranchTerminal(oldestParent, oldest)
    if (!codexInventorySideRelations.has(oldest)) codexForgetEmptySideHistory(oldest, oldestParent)
    codexDesktopSideRelations.delete(oldest)
    codexInventoryRelationRevision += 1
    if (!codexInventorySideRelations.has(oldest)) codexAppServerSideActivities.delete(oldest)
    codexDesktopSideRelationObservedAt.delete(oldest)
  }
  codexScheduleDesktopSideRelationHintPersist()
  if (codexThreadGoalRpcAvailable !== false) {
    void refreshCodexThreadGoal(threadId, { publish: true })
  }
  return true
}

function codexForgetDesktopSideRelation(threadId) {
  const parentThreadId = codexDesktopSideRelations.get(threadId)
  if (parentThreadId) {
    codexTargetedInventoryFences.delete(threadId)
    codexInventoryRelationRevision += 1
  }
  if (parentThreadId) codexDesktopRequestProjection?.codexDesktopReconcileOwnerTarget?.(codexDesktopBridge, threadId, true)
  if (validCodexThreadId(parentThreadId)) codexForgetPrivateBranchTerminal(parentThreadId, threadId)
  if (parentThreadId) {
    const memberKey = `codex-child:${codexPrivateBranchRef(parentThreadId, threadId)}`
    codexDesktopRequestProjection?.codexDesktopClearFallbackInteractions(memberKey)
    codexCompleteRequestSetRevisions.delete(memberKey)
  }
  const removed = codexDesktopSideRelations.delete(threadId)
  if (!codexInventorySideRelations.has(threadId)) {
    codexForgetEmptySideHistory(threadId, parentThreadId)
    codexAppServerSideActivities.delete(threadId)
  }
  codexDesktopSideRelationObservedAt.delete(threadId)
  if (removed) codexScheduleDesktopSideRelationHintPersist()
}

function codexForgetDesktopSideRelationsForParent(parentThreadId) {
  codexForgetPrivateBranchTerminal(parentThreadId)
  let removed = false
  for (const [threadId, parent] of codexDesktopSideRelations) {
    if (parent !== parentThreadId) continue
    codexTargetedInventoryFences.delete(threadId)
    codexInventoryRelationRevision += 1
    const memberKey = `codex-child:${codexPrivateBranchRef(parentThreadId, threadId)}`
    codexDesktopRequestProjection?.codexDesktopClearFallbackInteractions(memberKey)
    codexCompleteRequestSetRevisions.delete(memberKey)
    codexDesktopSideRelations.delete(threadId)
    if (!codexInventorySideRelations.has(threadId)) {
      codexForgetEmptySideHistory(threadId, parentThreadId)
      codexAppServerSideActivities.delete(threadId)
    }
    codexDesktopSideRelationObservedAt.delete(threadId)
    removed = true
  }
  if (removed) codexScheduleDesktopSideRelationHintPersist()
}

function codexRememberDesktopOpenedRead(threadId, parentThreadId, known) {
  if (!validCodexThreadId(threadId) || !validCodexThreadId(parentThreadId)) return false
  const branchEvidence = codexInventorySideBranchEvidence.get(threadId)
  const aggregateParent = threadId === parentThreadId
    && [...codexAllSideRelations().values()].some((candidate) => candidate === parentThreadId)
  const turnStartedAt = codexTimestampMs(
    threadId === parentThreadId
      ? known?.lastTurnStartedAt
      : branchEvidence?.turnStartedAt || known?.lastTurnStartedAt
  ) || (codexhostDiscovery?.isExternalThreadId?.(threadId) === true ? Date.now() : 0)
  // A process-scope acknowledgement must be bound to a concrete Turn; an unbound false could
  // suppress every later completion. An extra-process id binds to the open time instead:
  // Host turns started before the jump are read, a later Host status change still supersedes.
  if (!turnStartedAt) return false
  codexDesktopOpenedReadAcknowledgements.delete(threadId)
  codexDesktopOpenedReadAcknowledgements.set(threadId, {
    parentThreadId,
    // A parent with Side Chats represents multiple independent Turn IDs. Bind
    // its acknowledgement by the aggregate causal timestamp. Inventory-backed
    // child receipts use their exact Turn ID; a Desktop-only child preserves
    // the prior parent-Turn fallback until inventory can supply its own Turn.
    turnId: !aggregateParent && typeof (threadId === parentThreadId
      ? known?.lastTurnId
      : branchEvidence?.turnId || known?.lastTurnId) === 'string'
      ? threadId === parentThreadId ? known.lastTurnId : branchEvidence?.turnId || known.lastTurnId
      : '',
    turnStartedAt,
    turnCompletedAt: codexTimestampMs(
      threadId === parentThreadId
        ? known?.lastTurnCompletedAt
        : branchEvidence?.terminalAt || known?.lastTurnCompletedAt
    )
  })
  while (codexDesktopOpenedReadAcknowledgements.size > CODEX_DESKTOP_OPENED_READ_LIMIT) {
    const oldest = codexDesktopOpenedReadAcknowledgements.keys().next().value
    if (!oldest) break
    codexDesktopOpenedReadAcknowledgements.delete(oldest)
  }
  return true
}

// The one rule for "does this opened-read acknowledgement still cover that
// Turn": Turn id first; else an older/equal start is covered, and on an equal
// start a completedAt merely filled in later is enrichment, not a new completion.
function codexAcknowledgementCoversTurn(acknowledgement, turn) {
  const currentStartedAt = codexTimestampMs(turn?.startedAt)
  const acknowledgementTurnId = typeof acknowledgement?.turnId === 'string' ? acknowledgement.turnId : ''
  const currentTurnId = typeof turn?.id === 'string' ? turn.id : ''
  if (acknowledgementTurnId && currentTurnId) return acknowledgementTurnId === currentTurnId
  if (!acknowledgement?.turnStartedAt || !currentStartedAt) return false
  if (currentStartedAt < acknowledgement.turnStartedAt) return true
  if (currentStartedAt > acknowledgement.turnStartedAt) return false
  const currentCompletedAt = codexTimestampMs(turn?.completedAt)
  return !acknowledgement.turnCompletedAt || currentCompletedAt <= acknowledgement.turnCompletedAt
}

function codexDesktopOpenedReadCoversCompletion(parentThreadId, known) {
  const acknowledgement = codexDesktopOpenedReadAcknowledgements.get(parentThreadId)
  if (!acknowledgement || acknowledgement.parentThreadId !== parentThreadId) return false
  return codexAcknowledgementCoversTurn(acknowledgement, {
    id: known?.lastTurnId,
    startedAt: known?.lastTurnStartedAt,
    completedAt: known?.lastTurnCompletedAt
  })
}

function codexClearDesktopOpenedRead(bridge, parentThreadId) {
  if (!validCodexThreadId(parentThreadId)) return false
  const relatedThreadIds = []
  for (const [threadId, acknowledgement] of codexDesktopOpenedReadAcknowledgements) {
    if (threadId === parentThreadId || acknowledgement.parentThreadId === parentThreadId) relatedThreadIds.push(threadId)
  }
  if (!relatedThreadIds.length) return false
  runtimeDiagnostics.record({ level: 'debug', scope: 'task-evidence', event: 'opened-read-cleared', outcome: 'cleared', provider: 'codex', taskRef: codexThreadKey(parentThreadId), count: relatedThreadIds.length, details: { caller: String(new Error().stack || '').split('\n').slice(2, 4).map((line) => line.trim().split(' ')[1] || '').join('<') } })
  for (const threadId of relatedThreadIds) {
    codexDesktopOpenedReadAcknowledgements.delete(threadId)
    const liveUnread = bridge?.liveUnread.get(threadId)
    if (liveUnread?.ownerClientId === 'eypc-open') bridge.liveUnread.delete(threadId)
    const shadow = bridge?.shadows.get(threadId) || bridge?.sideShadows.get(threadId)
    if (liveUnread?.ownerClientId === 'eypc-open'
      && shadow?.unreadEvidence === 'event'
      && shadow.hasUnreadTurn === false) {
      shadow.hasUnreadTurn = undefined
      shadow.unreadEvidence = ''
    }
  }
  return true
}

function codexReconcileDesktopOpenedReadWithTurn(bridge, parentThreadId, turn) {
  if (!codexDesktopOpenedReadAcknowledgements.has(parentThreadId)) return false
  if (!turn?.lastTurnStatus || !codexTimestampMs(turn.lastTurnStartedAt)) return false
  if (turn.lastTurnStatus === 'completed'
    && codexDesktopOpenedReadCoversCompletion(parentThreadId, turn)) return false
  return codexClearDesktopOpenedRead(bridge, parentThreadId)
}

function codexReconcileInventorySideOpenedReadWithTurn(threadId, parentThreadId, turn) {
  const acknowledgement = codexDesktopOpenedReadAcknowledgements.get(threadId)
  if (!acknowledgement || acknowledgement.parentThreadId !== parentThreadId) return false
  if (!turn?.status || !codexTimestampMs(turn.startedAt)) return false
  if (turn.status === 'completed' && codexAcknowledgementCoversTurn(acknowledgement, turn)) return false
  codexDesktopOpenedReadAcknowledgements.delete(threadId)
  return true
}

// A failed load returns null: the shadow build downstream already treats a
// null runtime as an unusable snapshot.
function codexDesktopRuntimeProjection(value) {
  return codexDesktopShadow ? codexDesktopShadow.codexDesktopRuntimeProjection(value) : null
}

// A failed load is a no-op: the waiting state's request history simply does
// not learn this round's observations.
function codexRememberDesktopRequestObservations(waitingState, requests) {
  if (codexDesktopShadow) codexDesktopShadow.codexRememberDesktopRequestObservations(waitingState, requests)
}

function codexDesktopRequestObservationCandidates(previousShadow, waitingState) {
  return codexDesktopShadow ? codexDesktopShadow.codexDesktopRequestObservationCandidates(previousShadow, waitingState) : []
}

// A failed load returns null: a snapshot the entry cannot build is treated
// exactly like a snapshot revision it decided not to accept.
function codexDesktopShadowFromSnapshot(change, previousShadow = null, waitingState = null, threadId = '') {
  return codexDesktopShadow ? codexDesktopShadow.codexDesktopShadowFromSnapshot(change, previousShadow, waitingState, threadId) : null
}

function codexDesktopShadowActivity(shadow) {
  return codexDesktopActivityResolution ? codexDesktopActivityResolution.codexDesktopShadowActivity(shadow) : null
}

function codexDesktopHasStickyPendingRequest(shadow) {
  return codexDesktopActivityResolution ? codexDesktopActivityResolution.codexDesktopHasStickyPendingRequest(shadow) : false
}

function codexRecordDesktopShadowInventoryBaseline(shadow, known) {
  if (!shadow || !known) return
  if (shadow.ownerDisconnectedAt && shadow.inventoryBaselineRecorded === true) return
  const turnStartedAt = codexTimestampMs(known.connectorLastTurnStartedAt || known.lastTurnStartedAt)
  const updatedAt = codexTimestampMs(known.connectorUpdatedAt)
  if (turnStartedAt) shadow.inventoryBaselineTurnStartedAt = turnStartedAt
  if (updatedAt) shadow.inventoryBaselineUpdatedAt = updatedAt
  if (typeof known.connectorLastTurnStatus === 'string') {
    shadow.inventoryBaselineTurnStatus = known.connectorLastTurnStatus
  }
  shadow.inventoryBaselineRecorded = true
}

function codexDesktopOrphanedPendingSuperseded(shadow, known) {
  return codexDesktopActivityResolution?.codexDesktopOrphanedPendingSuperseded(shadow, known) === true
}

// A failed load degrades to the parent's own unmerged status: no children
// evidence considered, no waiting flags asserted -- the same shape a parent
// with no Side Chats already produces.
function codexResolveParentActivity(own, childActivities, options = {}) {
  return codexDesktopActivityAggregation
    ? codexDesktopActivityAggregation.codexResolveParentActivity(own, childActivities, options)
    : {
      status: own?.status || 'idle',
      activeFlags: [],
      planImplementationOnly: false,
      hasInput: false,
      hasApproval: false,
      hasActive: false,
      hasSystemError: false,
      appServerActive: false,
      waitingSince: 0,
      desktopActiveSince: 0
    }
}

function codexAppServerActiveDominates(known, shadows) {
  return codexDesktopActivityAggregation ? codexDesktopActivityAggregation.codexAppServerActiveDominates(known, shadows) : false
}

function codexDesktopPatchIndex(value, length, allowEnd = false) {
  return codexDesktopShadow ? codexDesktopShadow.codexDesktopPatchIndex(value, length, allowEnd) : -1
}

// Failed projection requests the existing malformed-patch recovery.
function codexApplyDesktopShadowPatch(shadow, patch) {
  return codexDesktopShadow ? codexDesktopShadow.codexApplyDesktopShadowPatch(shadow, patch) : false
}

function codexApplyCachedCompletedTurnEvidence(known, threadId) {
  const turn = codexThreadTurnStatusCache.get(threadId)?.turn
  const update = codexInventoryTurnFieldsModule?.codexCompletedTurnUpdate(known, turn, true)
  if (!update) return false
  Object.assign(known, update.fields)
  for (const key of update.remove) delete known[key]
  codexMarkConfirmedTerminalEvidence(known, 'targeted-after-exit')
  codexClearAppServerLiveActive(known)
  return true
}

function codexRecordCompletedPlanArtifact(known) {
  const pending = known?.pendingCompletedPlanItem
  if (!pending || known.lastTurnStatus !== 'completed') return false
  delete known.pendingCompletedPlanItem
  if (pending !== true && pending !== known.lastTurnId) return false
  const projected = {
    planReady: true,
    planLifecycleState: 'ready',
    planClearReason: '',
    planLifecycleRevision: codexTimestampMs(known.lastTurnStartedAt)
      || codexTimestampMs(known.lastTurnCompletedAt)
      || Date.now()
  }
  const plan = codexRolloutEvidence?.codexMergeProjectedPlanLifecycle(projected, known) || projected
  if (!plan.planReady || plan.planLifecycleRevision !== projected.planLifecycleRevision) return false
  Object.assign(known, plan)
  known.turnMode = 'plan'
  return true
}

function codexApplyCompletedTurnNotification(bridge, known, threadId, value, options = {}) {
  if (!bridge || !known || !validCodexThreadId(threadId)) return false
  const evidence = options.evidence || (options.targetedRead ? 'targeted-after-exit' : 'turn-completed')
  const independent = options.targetedRead && evidence === 'targeted-after-exit'
  if (independent && !codexInventoryTurnFieldsModule?.codexTurnReadIsCurrent(value, known.statusReceivedAt)) return false
  const transition = codexInventoryTurnFieldsModule?.codexTerminalTurnTransition(known,
    options.targetedRead ? value : sanitizeCodexTurnStatus(value, { statusReceivedAt: options.receivedAt || Date.now() }),
    options.predecessorId)
  if (!transition) return false
  const { turn, order } = transition
  if (independent && codexDesktopActivityResolution?.codexDesktopTerminalConflictsWithOwner(
    turn, bridge.shadows?.get(threadId), codexDesktopRequestCorrelation({ id: turn.id }),
    codexDesktopRequestCorrelation({ id: turn.predecessorId })
  )) return false
  const previousStartedAt = codexTimestampMs(known.lastTurnStartedAt)
  const previousCompletedAt = codexTimestampMs(known.lastTurnCompletedAt)
  const currentStartedAt = codexTimestampMs(turn.startedAt)
  if (options.targetedRead && order === 'same' && known.lastTurnStatus === 'completed'
    && turn.status !== 'completed' && codexIsConfirmedTurnEvidence(known.lastTurnEvidence)) return false
  if (options.targetedRead && order === 'same' && known.lastTurnStatus === turn.status
    && codexIsConfirmedTurnEvidence(known.lastTurnEvidence)
    && (turn.completedAt || turn.interruptedAt || 0) <= (previousCompletedAt || codexReadPrivateBranchTerminal(threadId, threadId)?.terminalAt || 0)) return false
  // An exact turn/completed notification is stronger than the local time at
  // which an active shadow was observed. Provider timestamps may be only
  // second-granular, and a task-switch replay can also observe active after the
  // Turn has already completed. Freshness is therefore ordered by this Turn's
  // started/completed revision below, not by cross-clock millisecond ordering.
  // A resumed interrupted/failed Turn can keep the same startedAt. If its
  // exact latest outcome is now completed, that terminal transition is newer
  // even when the intermediate inProgress notification was missed.
  const orderedSuccessor = order === 'newer'
  const recoveredTerminalRevision = (order === 'same' || currentStartedAt === previousStartedAt)
    && known.lastTurnStatus !== turn.status
  const unresolvedLiveActive = known.status === 'active'
    && (known.statusAuthority === 'desktop-live' || known.statusAuthority === 'app-server-live')
    && !codexIsConfirmedTurnEvidence(known.lastTurnEvidence)
  const freshTerminal = orderedSuccessor || currentStartedAt > previousStartedAt
    || recoveredTerminalRevision
    || known.lastTurnStatus === turn.status
      && (order === 'same' || currentStartedAt === previousStartedAt)
      && (turn.status === 'interrupted' || turn.completedAt > previousCompletedAt || unresolvedLiveActive)
  if (!freshTerminal) return false
  const refreshGoal = codexThreadGoalNeedsTerminalRefresh(threadId, {
    ...known,
    lastTurnStartedAt: turn.startedAt
  })
  if (refreshGoal) codexMarkThreadGoalVerifying(threadId, orderedSuccessor || turn.startedAt > previousStartedAt
    || recoveredTerminalRevision || turn.completedAt > previousCompletedAt
    || unresolvedLiveActive || !codexIsConfirmedTurnEvidence(known.lastTurnEvidence))

  const retainedWaiting = codexReduceWaitingEdge({
    active: turn.status === 'interrupted',
    flags: known.activeFlags,
    previousFlags: known.activeFlags,
    previousWaitingSince: known.waitingSince,
    evidenceAt: turn.startedAt
  })
  const retainPendingRequest = turn.status === 'interrupted' && retainedWaiting.waiting
  const retainedWaitingAuthority = known.statusAuthority
  const retainedPlanImplementationOnly = known.planImplementationOnly === true
  bridge.cancelWaitingEdgeRefresh(threadId)
  if (!retainPendingRequest) bridge.clearOrphanedPending(threadId)
  known.connectorStatus = retainPendingRequest ? 'active' : 'notLoaded'
  known.connectorActiveFlags = retainPendingRequest ? [...retainedWaiting.flags] : []
  if (retainPendingRequest) known.connectorWaitingSince = retainedWaiting.waitingSince
  else delete known.connectorWaitingSince
  known.connectorPlanImplementationOnly = retainPendingRequest && retainedPlanImplementationOnly
  known.connectorStatusAuthority = retainPendingRequest && retainedWaitingAuthority === 'persisted-decision'
    ? 'persisted-decision'
    : 'connector'
  if (known.statusAuthority !== 'desktop-live') {
    known.status = retainPendingRequest ? 'active' : 'notLoaded'
    known.activeFlags = retainPendingRequest ? [...retainedWaiting.flags] : []
    known.planImplementationOnly = retainPendingRequest && retainedPlanImplementationOnly
    if (retainPendingRequest) known.waitingSince = retainedWaiting.waitingSince
    else delete known.waitingSince
    known.statusAuthority = retainPendingRequest ? retainedWaitingAuthority : 'connector'
    known.activityEvidence = 'connector'
    delete known.desktopActiveSince
  }

  codexThreadTurnStatusCache.set(threadId, { turn: { ...turn } })
  known.lastTurnStatus = turn.status
  known.lastTurnStartedAt = turn.startedAt
  known.turnStartedAtPrecisionMs = turn.turnStartedAtPrecisionMs
  known.terminalAtPrecisionMs = turn.terminalAtPrecisionMs
  known.statusRequestedAt = turn.statusRequestedAt
  known.statusReceivedAt = turn.statusReceivedAt
  if (turn.id) known.lastTurnId = turn.id
  else if (turn.startedAt !== previousStartedAt) delete known.lastTurnId
  if (turn.predecessorId) known.turnPredecessorId = turn.predecessorId
  else if (order === 'newer') delete known.turnPredecessorId
  if (turn.status === 'completed' && turn.completedAt) known.lastTurnCompletedAt = turn.completedAt
  else delete known.lastTurnCompletedAt
  const terminalEvidenceSequence = codexMarkConfirmedTerminalEvidence(known, evidence)
  codexRememberPrivateBranchTerminal(threadId, threadId, turn, evidence, {
    terminalEvidenceSequence,
    activeEvidenceSequence: known.activeEvidenceSequence,
    idleConfirmed: codexPrivateBranchIdleConfirmed(threadId, threadId, known)
  })
  codexClearAppServerLiveActive(known)
  codexDesktopRequestProjection?.codexDesktopReconcileOwnerTarget?.(bridge, threadId)
  if (turn.status === 'completed') codexRecordCompletedPlanArtifact(known)
  bridge.cancelLatestTurnRefreshByKey(threadId)
  // Any false already present when the exact completion arrives belongs to
  // the pre-completion epoch, even when an unresolved request flag is still
  // draining. Clear it through the shared completion publisher; a genuinely
  // later read-state event can immediately reassert explicit false.
  if (turn.status === 'completed') {
    if (options.deferPublish === true) {
      bridge.applyFreshCompletionUnread(known, threadId, { clearStaleLiveFalse: true })
    } else bridge.publishTargetedCompletion(known, threadId, turn, evidence)
  } else if (options.deferPublish !== true) emitCodexActivityDelta([known], false)
  if (refreshGoal) void refreshCodexThreadGoal(threadId, { force: true, publish: true })
  return true
}

function codexApplyStartedTurnNotification(bridge, known, threadId, value, waitingThreadId = threadId, deferPublish = false) {
  if (!bridge || !known || !validCodexThreadId(threadId)) return false
  const turn = sanitizeCodexTurnStatus(value, { statusReceivedAt: Date.now() })
  if (turn?.status !== 'inProgress' || !turn.startedAt) return false
  const waitingShadow = bridge.sideShadows.get(waitingThreadId) || bridge.shadows.get(waitingThreadId)
  const branchKnown = codexDesktopActivityResolution?.codexDesktopStartedBranchBaseline(known,
    codexThreadTurnStatusCache.get(waitingThreadId)?.turn, codexInventorySideBranchEvidence.get(waitingThreadId), waitingThreadId !== threadId)
    || (waitingThreadId === threadId ? known : {})
  const previousStartedAt = codexTimestampMs(branchKnown.lastTurnStartedAt)
  const order = codexInventoryTurnFieldsModule?.compareInventoryTurns(branchKnown, turn)
  if (order === 'older' || order === 'unknown' && (!branchKnown.lastTurnId || !turn.id) && turn.startedAt < previousStartedAt
    || order === 'same'
    && branchKnown.lastTurnEvidence === 'turn-completed' && branchKnown.lastTurnStatus === 'completed') return false
  if (codexDesktopActivityAggregation?.codexDesktopRepeatedStartPreservesQuestion(branchKnown, turn, [waitingShadow], codexDesktopRequestCorrelation({ id: turn.id }))) {
    bridge.publishCurrentShadow(waitingThreadId)
    return true
  }
  const goal = codexThreadGoalCache.get(waitingThreadId)
  const refreshGoal = codexThreadGoalRpcAvailable !== false && (
    !goal
    || goal.goalFreshness === 'verifying'
    || (CODEX_THREAD_GOAL_NON_ACTIVE_STATUSES.includes(goal.goalStatus)
      && (!goal.goalUpdatedAt || turn.startedAt >= goal.goalUpdatedAt))
  )
  const restoreAppServerActive = () => {
    const sequence = codexMarkAppServerLiveActive(
      known,
      turn.startedAt !== previousStartedAt || branchKnown.lastTurnStatus !== 'inProgress'
    )
    known.orderedTurnStart = true
    bridge.clearWaitingEvidence(
      waitingThreadId,
      ['waitingOnUserInput', 'waitingOnApproval'],
      { sequence }
    )
    known.status = 'active'
    known.activeFlags = []
    known.planImplementationOnly = false
    delete known.waitingSince
    known.statusAuthority = 'app-server-live'
    known.activityEvidence = 'activity-event'
    known.activityRevision = codexActivityGeneration
    delete known.desktopActiveSince
  }
  if (waitingThreadId !== threadId) {
    const prior = codexReadPrivateBranchTerminal(threadId, waitingThreadId)
    const turnRef = codexDesktopRequestCorrelation({ id: turn.id })
    const priorOrder = prior && codexInventoryTurnFieldsModule?.compareInventoryTurns(
      { id: prior.turnRef, startedAt: prior.turnStartedAt, turnStartedAtPrecisionMs: prior.turnStartedAtPrecisionMs },
      { ...turn, id: turnRef }
    )
    if (priorOrder === 'older'
      || prior?.lastTurnEvidence === 'turn-completed' && prior.lastTurnStatus === 'completed'
        && prior.turnRef === turnRef) return true
    const member = codexObserveAppServerSideActivity(threadId, waitingThreadId, { status: 'active', activeFlags: [] }, turn)
    if (!member) return false
    bridge.clearWaitingEvidence(waitingThreadId, ['waitingOnUserInput', 'waitingOnApproval'],
      { sequence: member.appServerLiveSequence })
    codexForgetPrivateBranchTerminal(threadId, waitingThreadId)
    bridge.cancelWaitingEdgeRefresh(waitingThreadId)
    bridge.clearOrphanedPending(waitingThreadId)
    codexClearDesktopOpenedRead(bridge, waitingThreadId)
    codexThreadTurnStatusCache.set(waitingThreadId, { turn: { ...turn } })
    if (waitingShadow) delete waitingShadow.suppressUncorroboratedActive
    bridge.cancelLatestTurnRefreshByKey(`${threadId}:${waitingThreadId}`)
    bridge.emitParentActivity(threadId)
    if (refreshGoal) void refreshCodexThreadGoal(waitingThreadId, { force: true, publish: true })
    return true
  }
  codexForgetPrivateBranchTerminal(threadId, waitingThreadId)
  bridge.cancelWaitingEdgeRefresh(waitingThreadId)
  bridge.clearOrphanedPending(threadId)
  delete known.pendingCompletedPlanItem
  known.connectorStatus = 'active'
  known.connectorActiveFlags = []
  delete known.connectorWaitingSince
  known.connectorPlanImplementationOnly = false
  known.connectorStatusAuthority = 'connector'
  if (known.lastTurnStatus === 'inProgress' && (order === 'same'
    || turn.startedAt === previousStartedAt && (!known.lastTurnId || !turn.id))) {
    if (turn.id && !known.lastTurnId) known.lastTurnId = turn.id
    restoreAppServerActive()
    bridge.cancelLatestTurnRefreshByKey(threadId)
    bridge.cancelCompletionUnreadRefresh(threadId)
    if (!deferPublish) emitCodexActivityDelta([known], false)
    if (refreshGoal) void refreshCodexThreadGoal(waitingThreadId, { force: true, publish: true })
    return true
  }
  // App Server notifications are ordered on one stream. A same-second
  // completed/interrupted → started transition is therefore a real restart,
  // not a timestamp regression. Only an actually older startedAt is stale.
  codexClearDesktopOpenedRead(bridge, threadId)
  codexThreadTurnStatusCache.set(threadId, { turn: { ...turn } })
  known.lastTurnStatus = 'inProgress'
  known.lastTurnStartedAt = turn.startedAt
  known.turnStartedAtPrecisionMs = turn.turnStartedAtPrecisionMs
  delete known.terminalAtPrecisionMs
  if (turn.id) known.lastTurnId = turn.id
  else if (turn.startedAt !== previousStartedAt) delete known.lastTurnId
  delete known.lastTurnCompletedAt
  known.lastTurnEvidence = 'turn-started'
  delete known.terminalEvidenceSequence
  restoreAppServerActive()
  bridge.cancelLatestTurnRefreshByKey(threadId)
  bridge.cancelCompletionUnreadRefresh(threadId)
  if (!deferPublish && !bridge.restoreSuppressedActive(threadId)) emitCodexActivityDelta([known], false)
  if (refreshGoal) void refreshCodexThreadGoal(waitingThreadId, { force: true, publish: true })
  return true
}

function codexApplySideTerminalNotification(bridge, parentThreadId, threadId, value, predecessorId, options = {}) {
  const candidate = sanitizeCodexTurnStatus(value, { statusReceivedAt: Date.now() })
  if (!candidate?.id || !['completed', 'interrupted', 'failed'].includes(candidate.status)
    || codexSideParentThreadId(threadId) !== parentThreadId) return false
  const live = codexAppServerSideActivity(parentThreadId, threadId)
  const cached = codexThreadTurnStatusCache.get(threadId)?.turn
  const previous = codexReadPrivateBranchTerminal(parentThreadId, threadId)
  const current = live?.turn || cached
  const transition = codexInventoryTurnFieldsModule?.codexTerminalTurnTransition(current, candidate, predecessorId)
  if (!transition) return false
  const { turn } = transition
  const ref = codexDesktopRequestCorrelation({ id: turn.id })
  const predecessorRef = predecessorId ? codexDesktopRequestCorrelation({ id: predecessorId }) : ''
  if (previous?.turnRef && previous.turnRef !== ref && codexInventoryTurnFieldsModule?.compareInventoryTurns(
    { id: previous.turnRef, startedAt: previous.turnStartedAt, turnStartedAtPrecisionMs: previous.turnStartedAtPrecisionMs },
    { ...turn, id: ref, predecessorId: predecessorRef }
  ) !== 'newer') return false
  if (previous?.turnRef === ref && previous.lastTurnStatus === turn.status
    && previous.lastTurnEvidence === 'turn-completed') {
    const terminalAt = turn.completedAt || turn.interruptedAt
    if (terminalAt && (!previous.terminalAt || previous.terminalAtPrecisionMs === 1000 && turn.terminalAtPrecisionMs === 1)) {
      codexRememberPrivateBranchTerminal(parentThreadId, threadId, turn, 'turn-completed', previous)
      if (options.deferPublish !== true) bridge.emitParentActivity(parentThreadId)
    }
    return true
  }
  codexAppServerSideActivities.delete(threadId)
  codexThreadTurnStatusCache.set(threadId, { turn: { ...turn } })
  codexRememberPrivateBranchTerminal(parentThreadId, threadId, turn, 'turn-completed', {
    terminalEvidenceSequence: codexNextLiveEvidenceSequence(),
    activeEvidenceSequence: live?.appServerLiveSequence,
    idleConfirmed: codexPrivateBranchIdleConfirmed(parentThreadId, threadId)
  })
  if (turn.status === 'completed') codexClearStalePreCompletionLiveUnread(bridge, threadId)
  if (bridge.hasOtherActiveBranch(parentThreadId, threadId)) codexNoteActivityDecision('branchTerminalDeferred')
  bridge.cancelLatestTurnRefreshByKey(`${parentThreadId}:${threadId}`)
  if (options.deferPublish !== true) bridge.emitParentActivity(parentThreadId)
  return true
}

function codexClearStalePreCompletionLiveUnread(bridge, threadId) {
  if (!bridge || !validCodexThreadId(threadId)) return
  const known = codexActivityInventory.get(threadId)
  if (codexDesktopOpenedReadCoversCompletion(threadId, known)) return
  codexClearDesktopOpenedRead(bridge, threadId)
  const shadow = bridge.shadows.get(threadId) || bridge.sideShadows.get(threadId)
  if (shadow && shadow.hasUnreadTurn === false) shadow.hasUnreadTurn = undefined
  const liveUnread = bridge.liveUnread.get(threadId)
  if (liveUnread && liveUnread.hasUnreadTurn === false) bridge.liveUnread.delete(threadId)
}

function codexDesktopCompletionEvidence(threadId) {
  const parentThreadId = codexSideParentThreadId(threadId) || threadId
  const terminal = codexReadPrivateBranchTerminal(parentThreadId, threadId)
  const latest = codexThreadTurnStatusCache.get(threadId)?.turn
  const known = parentThreadId === threadId ? codexActivityInventory.get(threadId) : codexInventorySideBranchEvidence.get(threadId)
  const latestRef = codexDesktopRequestCorrelation({ id: latest?.id })
  const sameSettledTurn = latestRef && latestRef === terminal?.turnRef && terminal.lastTurnStatus === 'completed'
    && latest.status === 'interrupted' && !latest.interruptedAt && known?.lastTurnStatus !== 'inProgress'
  const status = sameSettledTurn ? terminal.lastTurnStatus : latest?.status || terminal?.lastTurnStatus || known?.lastTurnStatus
  const startedAt = codexTimestampMs(latest?.startedAt || terminal?.turnStartedAt || known?.lastTurnStartedAt || known?.turnStartedAt)
  const completedAt = codexTimestampMs(latest?.completedAt || terminal?.terminalAt || known?.lastTurnCompletedAt || known?.terminalAt)
  const turnRef = latestRef || codexDesktopRequestCorrelation({ id: known?.lastTurnId || known?.turnId }) || terminal?.turnRef || ''
  return status === 'completed' && (turnRef || startedAt)
    ? { turnRef, instance: JSON.stringify([codexCausalDomain, parentThreadId, turnRef || [startedAt, completedAt]]) } : null
}

function codexDesktopCompletedInstance(threadId) {
  return codexDesktopCompletionEvidence(threadId)?.instance || ''
}

function codexRootCompletionRead(known, bridge) {
  const receipt = known?.targetedCompletionRead
  return receipt && receipt.domain === codexCausalDomain && receipt.binding === bridge?.readStateBinding ? receipt : undefined
}

function codexDesktopUnreadReadGuard(primary) {
  const bridge = codexDesktopBridge
  const generation = bridge?.streamGeneration
  const binding = bridge?.readStateBinding
  const state = bridge?.state
  const domain = codexCausalDomain
  const evidenceSequence = codexLiveEvidenceSequence
  return () => codexDesktopBridge === bridge && !bridge?.closed
    && bridge?.streamGeneration === generation && bridge?.readStateBinding === binding && bridge?.state === state
    && codexCausalDomain === domain && codexLiveEvidenceSequence === evidenceSequence
    && primary === codexNativeStatePaths().primary
}

class CodexDesktopCompanionBridge {
  constructor() {
    this.state = 'not-checked'
    this.socket = null
    this.frames = codexDesktopIpcEndpointModule?.createFrameReader(CODEX_DESKTOP_IPC_FRAME_MAX_BYTES)
    this.clientId = 'initializing-client'
    this.initializeRequestId = ''
    this.initializeTimer = null
    this.reconnectTimer = null
    this.reconnectAttempt = 0
    this.closed = false
    this.inventory = new Set()
    this.shadows = new Map()
    this.sideShadows = new Map()
    this.sideRecoveryPending = new Set()
    this.sideTerminalReads = new Set()
    this.liveMembershipReads = new Set()
    this.liveUnread = new Map()
    this.persistedUnread = new Map()
    this.persistedUnreadCompletions = new Map()
    this.turnRefreshes = new Map()
    this.unreadRefreshes = new Map()
    this.waitingEdgeRefreshes = new Map()
    this.waitingStates = new Map()
    this.unreadStateWatcher = null
    this.unreadStateWatchPath = ''
    this.pinMirrorLine = undefined
    this.unreadLine = undefined
    this.unreadStateStatWatchPaths = new Set()
    this.unreadStateRead = null
    this.unreadStateWatcherRetryAvailable = true
    this.lastSocketError = ''
    this.endpointCheck = null
    this.endpointReason = ''
    this.bridgeStateLine = ''
    this.streamGeneration = 0
    this.streamProtocols = new Map()
    this.unreadRecovery = codexDesktopShadow?.createCodexDesktopUnreadRecovery?.({
      record: recordCompanionDiagnosticEvent, knownThread: (id) => codexActivityInventory.get(id),
      completedInstance: codexDesktopCompletedInstance,
      sideRelations: codexAllSideRelations, now: Date.now,
      isExternalThreadId: (id) => codexhostDiscovery?.isExternalThreadId?.(id) === true,
      isMachineThreadId: (id) => codexSubagentDiscovery?.codexIsMachineRunThread?.(id) === true
    })
  }


  streamProtocolFor(threadId) {
    return validCodexThreadId(threadId) ? this.streamProtocols.get(threadId) : null
  }

  streamWriteContext(threadId) {
    const shadow = validCodexThreadId(threadId) ? this.shadows.get(threadId) || this.sideShadows.get(threadId) : null
    return {
      streamGeneration: this.streamGeneration,
      socket: this.socket || null,
      clientId: this.clientId,
      ownerClientId: typeof shadow?.ownerClientId === 'string' ? shadow.ownerClientId : '',
      ownerDisconnectedAt: shadow?.ownerDisconnectedAt || 0,
      parentThreadId: shadow?.sideConversation ? shadow.parentThreadId || '' : ''
    }
  }

  streamWriteCurrent(threadId, context) {
    if (!context || this.streamGeneration !== context.streamGeneration || this.socket !== context.socket || this.clientId !== context.clientId) return false
    const current = this.streamWriteContext(threadId)
    return current.ownerClientId === context.ownerClientId
      && current.ownerDisconnectedAt === context.ownerDisconnectedAt
      && current.parentThreadId === context.parentThreadId
  }

  forgetStreamProtocol(threadId) {
    const previousDegraded = this.hasDegradedStreams()
    if (validCodexThreadId(threadId)) this.streamProtocols.delete(threadId)
    this.publishStreamHealth(previousDegraded)
  }

  clearStreamProtocols(ownerClientId = '') {
    const previousDegraded = this.hasDegradedStreams()
    if (!ownerClientId) {
      this.streamGeneration += 1
      this.streamProtocols.clear()
      this.publishStreamHealth(previousDegraded)
      return
    }
    for (const [threadId, profile] of this.streamProtocols) {
      if (profile.ownerClientId === ownerClientId) this.streamProtocols.delete(threadId)
    }
    this.publishStreamHealth(previousDegraded)
  }

  streamStateReliable(threadId) {
    const profile = this.streamProtocolFor(threadId)
    return !profile || profile.available !== false
  }

  hasDegradedStreams() {
    for (const profile of this.streamProtocols.values()) if (profile.available === false) return true
    return false
  }

  streamProviderHealth(currentHealth) {
    const current = currentHealth && typeof currentHealth === 'object' ? currentHealth : {}
    const degraded = this.hasDegradedStreams()
    const owned = current.status === 'degraded' && current.errorCode === 'desktop-stream-unavailable'
    if (degraded && current.status === 'ready') {
      return { ...current, status: 'degraded', errorCode: 'desktop-stream-unavailable' }
    }
    if (!degraded && owned) return { ...current, status: 'ready', errorCode: '' }
    return currentHealth
  }

  publishStreamHealth(previousDegraded = this.hasDegradedStreams()) {
    if (previousDegraded === this.hasDegradedStreams()) return false
    return emitCodexActivityDelta([], false)
  }

  noteStreamProfile(threadId, ownerClientId, fields = {}) {
    if (!validCodexThreadId(threadId)) return null
    const current = this.streamProtocols.get(threadId)
    const profile = {
      ownerClientId,
      method: 'thread-stream-state-changed',
      generation: this.streamGeneration,
      version: fields.version,
      profile: fields.profile || '',
      available: fields.available !== false,
      reason: fields.reason || '',
      trustedSince: fields.available === false ? 0
        : current?.available === true && current.ownerClientId === ownerClientId && current.generation === this.streamGeneration
          ? current.trustedSince || Date.now() : Date.now(),
      recoveryIssued: fields.available === false
        && current?.available === false
        && current.ownerClientId === ownerClientId
        && current.generation === this.streamGeneration
        && current.recoveryIssued === true,
      trustedRevision: current?.ownerClientId === ownerClientId && current.generation === this.streamGeneration
        ? current.trustedRevision : null
    }
    if (Number.isSafeInteger(fields.trustedRevision) && fields.trustedRevision >= 0) profile.trustedRevision = fields.trustedRevision
    this.streamProtocols.set(threadId, profile)
    return profile
  }

  recoverStreamTarget(threadId, ownerClientId, reason, trustedRevision = null) {
    const previousDegraded = this.hasDegradedStreams()
    const activeRecovery = this.waitingEdgeRefreshes.get(threadId)
    const profile = this.noteStreamProfile(threadId, ownerClientId, {
      available: false,
      reason,
      trustedRevision
    })
    if (!profile) return
    recordCodexTaskSync(this.parentThreadIdFor(threadId), 'stream-rejected', {
      outcome: 'discarded', reason, streamRevision: trustedRevision
    }, threadId)
    this.publishStreamHealth(previousDegraded)
    if (profile.recoveryIssued || activeRecovery) return
    profile.recoveryIssued = true
    this.scheduleWaitingEdgeRefresh(threadId)
  }

  cancelLatestTurnRefreshByKey(refreshKey) {
    const refresh = this.turnRefreshes.get(refreshKey)
    if (!refresh) return false
    refresh.cancelled = true
    if (refresh.timer) clearTimeout(refresh.timer)
    this.turnRefreshes.delete(refreshKey)
    return true
  }

  cancelLatestTurnRefresh(threadId) {
    if (!validCodexThreadId(threadId)) return
    for (const [refreshKey, refresh] of [...this.turnRefreshes]) {
      if (refresh.parentThreadId === threadId || refresh.queryThreadId === threadId) {
        this.cancelLatestTurnRefreshByKey(refreshKey)
      }
    }
  }

  cancelCompletionUnreadRefresh(threadId) {
    const refresh = this.unreadRefreshes.get(threadId)
    if (!refresh) return
    refresh.cancelled = true
    if (refresh.timer) clearTimeout(refresh.timer)
    this.unreadRefreshes.delete(threadId)
  }

  clearLatestTurnRefreshes() {
    for (const refreshKey of [...this.turnRefreshes.keys()]) this.cancelLatestTurnRefreshByKey(refreshKey)
    for (const threadId of this.unreadRefreshes.keys()) this.cancelCompletionUnreadRefresh(threadId)
  }

  cancelWaitingEdgeRefresh(threadId) {
    const refresh = this.waitingEdgeRefreshes.get(threadId)
    if (!refresh) return false
    for (const timer of refresh.timers) clearTimeout(timer)
    this.waitingEdgeRefreshes.delete(threadId)
    return true
  }

  clearWaitingEdgeRefreshes() {
    codexDesktopRequestProjection?.codexDesktopClearOwnerRefreshes?.(this)
    for (const threadId of [...this.waitingEdgeRefreshes.keys()]) this.cancelWaitingEdgeRefresh(threadId)
  }

  waitingStateFor(threadId, create = true) {
    if (!validCodexThreadId(threadId)) return null
    let state = this.waitingStates.get(threadId)
    if (!state && create) {
      state = {
        inputClearSequence: 0,
        approvalClearSequence: 0,
        resolvedRequestSequences: new Map(),
        requestHistory: [],
        runtimeWaitingSequences: {}
      }
      this.waitingStates.set(threadId, state)
      while (this.waitingStates.size > CODEX_DESKTOP_WAITING_STATE_LIMIT) {
        const removable = [...this.waitingStates.keys()].find((candidate) => (
          candidate !== threadId
          && !this.shadows.has(candidate)
          && !this.sideShadows.has(candidate)
        ))
        const oldest = removable || this.waitingStates.keys().next().value
        if (!oldest || oldest === threadId) break
        this.waitingStates.delete(oldest)
      }
    }
    return state || null
  }

  forgetWaitingState(threadId, includeChildren = false) {
    const parentThreadId = codexSideParentThreadId(threadId) || this.sideShadows.get(threadId)?.parentThreadId
    codexDesktopRequestProjection?.codexDesktopClearFallbackInteractions(parentThreadId ? `codex-child:${codexPrivateBranchRef(parentThreadId, threadId)}` : codexActivityInventory.get(threadId)?.key)
    this.waitingStates.delete(threadId)
    if (!includeChildren) return
    for (const [childThreadId, parentThreadId] of codexAllSideRelations()) {
      if (parentThreadId === threadId) {
        this.waitingStates.delete(childThreadId)
        codexDesktopRequestProjection?.codexDesktopClearFallbackInteractions(`codex-child:${codexPrivateBranchRef(threadId, childThreadId)}`)
      }
    }
    for (const [childThreadId, shadow] of this.sideShadows) {
      if (shadow.parentThreadId === threadId) {
        this.waitingStates.delete(childThreadId)
        codexDesktopRequestProjection?.codexDesktopClearFallbackInteractions(`codex-child:${codexPrivateBranchRef(threadId, childThreadId)}`)
      }
    }
  }

  attachWaitingState(threadId, shadow) {
    if (!shadow) return null
    const state = this.waitingStateFor(threadId)
    shadow.waitingState = state
    const sequences = codexDesktopRuntimeWaitingSequences(
      shadow.runtime?.activeFlags,
      shadow.runtime?.activeFlags,
      shadow.runtimeWaitingSequences || state?.runtimeWaitingSequences || {}
    )
    shadow.runtimeWaitingSequences = sequences
    if (state) {
      state.runtimeWaitingSequences = {
        ...(state.runtimeWaitingSequences || {}),
        ...sequences
      }
      codexRememberDesktopRequestObservations(state, shadow.requests)
    }
    return state
  }

  rememberRuntimeWaitingSequences(threadId, shadow, previousFlags, refresh = false) {
    if (!shadow) return
    const state = this.attachWaitingState(threadId, shadow)
    const sequences = codexDesktopRuntimeWaitingSequences(
      shadow.runtime?.activeFlags,
      previousFlags,
      shadow.runtimeWaitingSequences || state?.runtimeWaitingSequences || {},
      { refresh }
    )
    shadow.runtimeWaitingSequences = sequences
    if (state) {
      state.runtimeWaitingSequences = {
        ...(state.runtimeWaitingSequences || {}),
        ...sequences
      }
    }
  }

  recordWaitingResolutionOnShadow(shadow, sequence) {
    if (!shadow || !Number.isInteger(sequence) || sequence <= 0) return false
    shadow.activityEvidence = 'activity-event'
    shadow.activityEventSequence = Math.max(Number(shadow.activityEventSequence) || 0, sequence)
    delete shadow.suppressUncorroboratedActive
    return true
  }

  resolveWaitingRequestObservations(threadId, requests, sequence = 0, shadow = null) {
    return codexDesktopRequestProjection?.codexDesktopResolveWaitingRequestObservations(
      this, threadId, requests, sequence, shadow, CODEX_DESKTOP_RESOLVED_REQUEST_LIMIT, codexWaitingEvidenceVisible) || 0
  }

  recordRemovedWaitingRequests(threadId, previousRequests, currentRequests, shadow = null, sequence = 0) {
    const removed = codexDesktopRequestProjection
      ? codexDesktopRequestProjection.codexDesktopRemovedWaitingRequests(previousRequests, currentRequests, shadow)
      : []
    return this.resolveWaitingRequestObservations(threadId, removed, sequence, shadow)
  }

  retainCausallyOpenWaitingRequests(threadId, previousState, shadow) {
    const knownThreadId = shadow.sideConversation && validCodexThreadId(shadow.parentThreadId)
      ? shadow.parentThreadId
      : threadId
    const known = validCodexThreadId(knownThreadId) ? codexActivityInventory.get(knownThreadId) : null
    return codexDesktopRequestProjection?.codexDesktopRetainCausallyOpenRequests(
      shadow, previousState, known?.planReady === true && known.lastTurnStatus === 'completed', this, threadId) === true
  }

  recordRemovedRuntimeWaitingFlags(threadId, previousFlags, currentFlags, currentRequests, sequence = 0, shadow = null) {
    if (shadow?.runtime?.type === 'active' && shadow.runtime.activeFlagSlots?.includes(null)) return 0
    const current = new Set(Array.isArray(currentFlags) ? currentFlags : [])
    const requestFlags = new Set((Array.isArray(currentRequests) ? currentRequests : [])
      .map(codexDesktopRequestFlag)
      .filter(Boolean))
    const removed = [...new Set((Array.isArray(previousFlags) ? previousFlags : [])
      .filter((flag) => flag === 'waitingOnUserInput' || flag === 'waitingOnApproval'))]
      .filter((flag) => !current.has(flag) && !requestFlags.has(flag))
    if (!removed.length) return 0
    const resolvedSequence = this.clearWaitingEvidence(threadId, removed, {
      sequence: Number.isInteger(sequence) && sequence > 0
        ? sequence
        : codexNextLiveEvidenceSequence()
    })
    this.recordWaitingResolutionOnShadow(shadow, resolvedSequence)
    return resolvedSequence
  }

  // A runtime transition can retire a coarse wait. Exact native requests
  // close independently through their instance or a complete request set.
  clearStaleWaitingAfterRuntimeResume(
    threadId,
    previousRuntime,
    currentRuntime,
    currentRequests,
    shadow = null,
    previousRequests = []
  ) {
    const resumed = codexDesktopRequestProjection?.codexDesktopResumedWaitingEvidence(
      previousRuntime, currentRuntime, currentRequests, previousRequests
    )
    if (!resumed || !resumed.flags.length && !resumed.residues.length) return false
    const sequence = codexNextLiveEvidenceSequence()
    if (resumed.residues.length) this.resolveWaitingRequestObservations(threadId, resumed.residues, sequence, shadow)
    if (resumed.flags.length) this.clearWaitingEvidence(threadId, resumed.flags, { sequence })
    if (shadow) {
      shadow.activityEvidence = 'activity-event'
      shadow.activityEventSequence = Math.max(Number(shadow.activityEventSequence) || 0, sequence)
      delete shadow.suppressUncorroboratedActive
    }
    const knownThreadId = shadow?.sideConversation && validCodexThreadId(shadow.parentThreadId)
      ? shadow.parentThreadId
      : threadId
    const known = codexActivityInventory.get(knownThreadId)
    if (known) {
      delete known.pendingCompletedPlanItem
      known.connectorPlanImplementationOnly = false
    }
    return true
  }

  clearWaitingEvidence(threadId, flags = ['waitingOnUserInput', 'waitingOnApproval'], options = {}) {
    const state = this.waitingStateFor(threadId)
    if (!state) return 0
    const sequence = Number.isInteger(options.sequence)
      ? options.sequence
      : codexNextLiveEvidenceSequence()
    if (flags.includes('waitingOnUserInput')) {
      state.inputClearSequence = Math.max(state.inputClearSequence || 0, sequence)
    }
    if (flags.includes('waitingOnApproval')) {
      state.approvalClearSequence = Math.max(state.approvalClearSequence || 0, sequence)
    }
    const shadow = this.shadows.get(threadId) || this.sideShadows.get(threadId)
    if (shadow) this.attachWaitingState(threadId, shadow)
    if (options.publish === true) this.publishCurrentShadow(threadId)
    return sequence
  }

  publishCurrentShadow(threadId) {
    const sideShadow = this.sideShadows.get(threadId)
    if (sideShadow) {
      this.publishSideShadow(threadId, sideShadow)
      return true
    }
    const mainShadow = this.shadows.get(threadId)
    if (mainShadow) {
      this.publishShadow(threadId, mainShadow)
      return true
    }
    return false
  }

  resolveServerRequest(threadId, correlation, identity) {
    if (!validCodexThreadId(threadId) || typeof correlation !== 'string' || !correlation) return false
    if (!codexDesktopRequestProjection?.codexDesktopResolveServerRequest(
      this, threadId, correlation, identity, CODEX_DESKTOP_RESOLVED_REQUEST_LIMIT
    )) return false
    codexDesktopRequestProjection?.codexDesktopReconcileOwnerTarget?.(this, threadId)
    this.cancelWaitingEdgeRefresh(threadId)
    recordCodexStreamSync(threadId, this.shadows.get(threadId) || this.sideShadows.get(threadId), 'request-resolution', Date.now(), this)
    this.publishCurrentShadow(threadId)
    return true
  }

  scheduleWaitingEdgeRefresh(threadId, { preserveOwner = false } = {}) {
    if (!validCodexThreadId(threadId) || this.closed) return false
    const pending = this.waitingEdgeRefreshes.get(threadId)
    if (preserveOwner && pending?.preserveOwner && this.streamWriteCurrent(threadId, pending.context)) return true
    const shadow = this.shadows.get(threadId) || this.sideShadows.get(threadId)
    if (shadow) shadow.executionSettings = null
    this.cancelWaitingEdgeRefresh(threadId)
    const context = this.streamWriteContext(threadId)
    const refresh = { startedAt: Date.now(), timers: new Set(), context, preserveOwner }
    this.waitingEdgeRefreshes.set(threadId, refresh)
    codexNoteActivityDecision('waitingEdgeResubscribe')
    for (const delay of CODEX_WAITING_EDGE_REFRESH_DELAYS_MS) {
      const timer = setTimeout(() => {
        refresh.timers.delete(timer)
        if (this.closed || this.waitingEdgeRefreshes.get(threadId) !== refresh || !this.streamWriteCurrent(threadId, context)) {
          if (this.waitingEdgeRefreshes.get(threadId) === refresh) this.waitingEdgeRefreshes.delete(threadId)
          return
        }
        if (Date.now() - refresh.startedAt > CODEX_WAITING_EDGE_REFRESH_DEADLINE_MS) return
        if (delay === 0 && !preserveOwner) this.resubscribe(threadId)
        else {
          this.followAny(threadId, false)
          this.followAny(threadId, true)
        }
      }, delay)
      timer.unref?.()
      refresh.timers.add(timer)
    }
    const deadlineTimer = setTimeout(() => {
      refresh.timers.delete(deadlineTimer)
      if (this.waitingEdgeRefreshes.get(threadId) !== refresh) return
      if (!this.streamWriteCurrent(threadId, context)) {
        this.waitingEdgeRefreshes.delete(threadId)
        return
      }
      this.waitingEdgeRefreshes.delete(threadId)
      codexNoteActivityDecision('waitingEdgeRecoveryExpired')
      emitCodexActivityDelta([], false)
    }, CODEX_WAITING_EDGE_REFRESH_DEADLINE_MS)
    deadlineTimer.unref?.()
    refresh.timers.add(deadlineTimer)
    return true
  }

  parentLiveEvidenceSequence(threadId, branchThreadId = '') {
    const known = codexActivityInventory.get(threadId)
    const ownShadow = this.shadows.get(threadId)
    const shadows = (branchThreadId ? [branchThreadId === threadId ? ownShadow : this.sideShadows.get(branchThreadId)] : [
      ownShadow,
      ...[...this.sideShadows.values()].filter((shadow) => shadow.parentThreadId === threadId)
    ]).filter(Boolean)
    const desktopSequence = codexDesktopActivityResolution?.codexLiveEvidenceSequence(known, shadows,
      !branchThreadId ? codexInventorySnapshotLiveSequence(threadId, threadId, known, ownShadow) : 0,
      branchThreadId, threadId) || 0
    if (branchThreadId === threadId) return desktopSequence
    const entries = branchThreadId ? [[branchThreadId, codexAppServerSideActivity(threadId, branchThreadId)]]
      : codexAppServerSideActivities
    let sequence = desktopSequence
    for (const [memberId, entry] of entries) {
      if (entry?.parentThreadId === threadId && codexAppServerActiveDominates(entry, [this.sideShadows.get(memberId)])) {
        sequence = Math.max(sequence, entry.appServerLiveSequence)
      }
    }
    return sequence
  }

  hasExactPositiveActivity(threadId) {
    return this.parentLiveEvidenceSequence(threadId) > 0
  }

  hasOtherActiveBranch(parentThreadId, branchThreadId) {
    return [...codexAppServerSideActivities].some(([memberId, entry]) => memberId !== branchThreadId
      && codexAppServerSideActivity(parentThreadId, memberId) === entry
      && codexAppServerActiveDominates(entry, [this.sideShadows.get(memberId)]))
      || codexDesktopActivityResolution?.codexHasOtherActiveBranch(
      parentThreadId, branchThreadId, codexActivityInventory.get(parentThreadId), this.shadows, this.sideShadows) === true
  }

  openParentLiveEpoch(threadId) {
    const known = codexActivityInventory.get(threadId)
    if (!known) return false
    codexClearDesktopOpenedRead(this, threadId)
    known.lastTurnStatus = 'inProgress'
    delete known.lastTurnId
    delete known.lastTurnCompletedAt
    delete known.lastTurnEvidence
    delete known.terminalEvidenceSequence
    known.idleConfirmed = false
    codexThreadTurnStatusCache.delete(threadId)
    this.cancelLatestTurnRefresh(threadId)
    this.cancelCompletionUnreadRefresh(threadId)
    codexNoteActivityDecision('liveEpochOpened')
    return true
  }

  applyFreshCompletionUnread(known, threadId, options = {}) {
    if (!known || !validCodexThreadId(threadId)) return false
    if (options.clearStaleLiveFalse === true) codexClearStalePreCompletionLiveUnread(this, threadId)
    let unreadIds = null
    try { unreadIds = readCodexDesktopUnreadIds() } catch {}
    codexDesktopShadow?.codexApplyNativeConnectorUnread(known, threadId, unreadIds)
    const observation = codexDesktopUnreadObservation(this, known, threadId, this.shadows.get(threadId), unreadIds)
    known.hasUnreadTurn = observation.hasUnreadTurn
    known.unreadAuthority = observation.unreadAuthority
    return known.hasUnreadTurn === true
  }

  publishTargetedCompletion(known, threadId, turn, evidence = 'targeted-after-exit') {
    const update = codexInventoryTurnFieldsModule?.codexCompletedTurnUpdate(known, turn)
    if (!update) return false
    codexClearAppServerLiveActive(known)
    Object.assign(known, update.fields)
    for (const key of update.remove) delete known[key]
    const terminalEvidenceSequence = codexMarkConfirmedTerminalEvidence(known, evidence)
    codexRememberPrivateBranchTerminal(threadId, threadId, update.turn, evidence, {
      terminalEvidenceSequence,
      activeEvidenceSequence: known.activeEvidenceSequence,
      idleConfirmed: codexPrivateBranchIdleConfirmed(threadId, threadId, known)
    })
    codexRecordCompletedPlanArtifact(known)
    this.applyFreshCompletionUnread(known, threadId, { clearStaleLiveFalse: true })
    emitCodexActivityDelta([known], false, 'normal', [], { interactionEvidence: this.companionInteractionEvidenceForParent(threadId) })
    if (known.hasUnreadTurn !== true && !codexDesktopOpenedReadCoversCompletion(threadId, known)) {
      this.scheduleCompletionUnreadRefresh(threadId)
    }
  }

  restoreSuppressedActive(threadId) {
    if (!validCodexThreadId(threadId)) return false
    const shadows = [
      this.shadows.get(threadId),
      ...[...this.sideShadows.values()].filter((shadow) => shadow.parentThreadId === threadId)
    ].filter(Boolean)
    let restored = false
    for (const shadow of shadows) {
      if (shadow.suppressUncorroboratedActive !== true) continue
      delete shadow.suppressUncorroboratedActive
      const activity = codexDesktopShadowActivity(shadow)
      if (activity?.status === 'active' && !codexTimestampMs(shadow.desktopActiveSince)) shadow.desktopActiveSince = Date.now()
      restored = true
    }
    if (restored) this.emitParentActivity(threadId)
    return restored
  }

  reconcileDesktopBranchTerminal(threadId, shadow, previousShadow) {
    const side = shadow.sideConversation === true
    const parentThreadId = side ? shadow.parentThreadId : threadId
    const known = codexActivityInventory.get(parentThreadId)
    const terminal = codexReadPrivateBranchTerminal(parentThreadId, threadId)
    const appServerSide = side ? codexAppServerSideActivity(parentThreadId, threadId) : null
    const exactLive = side ? codexAppServerActiveDominates(appServerSide, [shadow])
      : known?.appServerLiveActive === true
    const branchStartedAt = codexTimestampMs(exactLive
      ? side ? appServerSide.lastTurnStartedAt || codexInventorySideBranchEvidence.get(threadId)?.turnStartedAt : known.lastTurnStartedAt
      : terminal?.turnStartedAt)
    const decide = side ? codexDesktopActivityResolution?.codexDesktopSideTerminalDecision
      : codexDesktopActivityResolution?.codexDesktopCanonicalTerminalDecision
    const branchTurnRef = exactLive
      ? codexDesktopRequestCorrelation({ id: side ? codexThreadTurnStatusCache.get(threadId)?.turn?.id : known?.lastTurnId })
      : terminal?.turnRef
    const decisionOptions = {
      previousShadow, terminal,
      branchTurnStartedAt: branchStartedAt,
      branchTurnRef,
      branchLiveSequence: this.parentLiveEvidenceSequence(parentThreadId, threadId),
      branchLiveExact: exactLive
    }
    let decision = decide?.(shadow, decisionOptions)
    const ownerTurn = shadow.currentCanonicalTurn
    const corroboratedInterruption = !side && decision?.reason === 'exact-branch-live'
      && ownerTurn?.status === 'interrupted' && ownerTurn.turnRef === branchTurnRef
      && this.confirmTrackedRolloutInterruption(threadId, shadow, branchStartedAt)
    if (corroboratedInterruption) decision = decide(shadow, { ...decisionOptions, branchLiveExact: false })
    if (known && !side && decision?.turn && !this.hasOtherActiveBranch(threadId, threadId)) {
      known.groupActivityConfirmed = false
    }
    if (known && decision?.turn && !decision.duplicate) {
      const turn = decision.turn
      const refreshGoal = !side && codexThreadGoalNeedsTerminalRefresh(threadId, { ...known, lastTurnStartedAt: turn.startedAt })
      if (refreshGoal) codexMarkThreadGoalVerifying(threadId, true)
      const sequence = codexNextLiveEvidenceSequence()
      codexRememberPrivateBranchTerminal(parentThreadId, threadId, {
        ...turn, turnStartedAtPrecisionMs: 1, statusReceivedAt: shadow.statusReceivedAt
      }, 'snapshot-corroborated', {
        terminalEvidenceSequence: sequence, activeEvidenceSequence: shadow.activityEventSequence, idleConfirmed: true
      })
      if (corroboratedInterruption) codexClearAppServerLiveActive(known)
      if (!side) {
        codexMarkConfirmedTerminalEvidence(known, 'snapshot-corroborated', sequence)
        known.lastTurnStatus = turn.status
        known.lastTurnStartedAt = turn.startedAt
        known.turnStartedAtPrecisionMs = 1
        delete known.terminalAtPrecisionMs
        delete known.lastTurnId
        delete known.lastTurnCompletedAt
        this.cancelLatestTurnRefreshByKey(threadId)
        if (refreshGoal) void refreshCodexThreadGoal(threadId, { force: true, publish: true })
      }
    }
    if (side && shadow.ephemeral === true) {
      codexDesktopSideRelationObservedAt.set(threadId, Date.now())
      if (codexDesktopActivityResolution?.codexDesktopSideNeedsRecoveryHint(shadow,
        codexReadPrivateBranchTerminal(parentThreadId, threadId), codexPrivateThreadGoalEvidence(threadId)) === false) {
        codexDesktopSideRelationObservedAt.delete(threadId)
      }
      codexScheduleDesktopSideRelationHintPersist()
    }
    const diagnostic = codexDesktopActivityResolution?.codexDesktopTerminalDiagnostic(shadow, previousShadow, {
      decision, terminal, branchStartedAt, exactLive, taskRef: known?.key, memberRef: codexPrivateBranchRef(parentThreadId, threadId),
      goal: codexPrivateThreadGoalEvidence(threadId)
    })
    if (!diagnostic) return
    shadow.terminalDecisionReason = diagnostic.details.reason
    runtimeDiagnostics.record(diagnostic)
  }

  confirmTrackedRolloutInterruption(threadId, shadow, liveStartedAt) {
    const stream = this.streamProtocolFor(threadId)
    if (stream?.available !== true || stream.generation !== this.streamGeneration
      || stream.ownerClientId !== shadow.ownerClientId || stream.trustedRevision !== shadow.revision) return false
    const tracker = codexRolloutDecisionTrackers.get(threadId)
    if (!tracker || !liveStartedAt) return false
    const rollout = codexThreadRolloutCandidate({ path: tracker.candidate })
    if (!rollout || rollout.candidate !== tracker.candidate) return false
    const { candidate, stat } = rollout
    const signature = `${stat.ino}:${stat.size}:${stat.mtimeMs}`
    let runtime = tracker.interruptionRead?.signature === signature ? tracker.interruptionRead.runtime : null
    if (!runtime) {
      runtime = codexRolloutRuntimeStateText(codexReadRolloutTail(candidate, stat, CODEX_ROLLOUT_PENDING_INPUT_TAIL_BYTES))
      const current = codexThreadRolloutCandidate({ path: candidate })
      if (!current || current.candidate !== candidate
        || `${current.stat.ino}:${current.stat.size}:${current.stat.mtimeMs}` !== signature) return false
      if (runtime.known) tracker.interruptionRead = { signature, runtime }
    }
    const ownerTurn = shadow.currentCanonicalTurn
    return runtime.phase === 'interrupted' && runtime.edge === 'turn-aborted'
      && codexDesktopRequestCorrelation({ id: runtime.turnId }) === ownerTurn.turnRef
      && runtime.startedAt > 0 && runtime.edgeAt >= liveStartedAt
      && Math.floor(runtime.startedAt / 1000) === Math.floor(codexTimestampMs(ownerTurn.startedAt) / 1000)
  }

  sideTerminalReadAvailable(threadId) {
    return !this.sideTerminalReads.has(threadId) && this.sideTerminalReads.size < 8
  }

  async recoverUnloadedSideTerminal(parentId, threadId, shadow, ownerCurrent) {
    const resolution = codexDesktopActivityResolution
    if (!resolution?.codexDesktopUnloadedSideTerminal || parentId === threadId || !this.sideTerminalReadAvailable(threadId)) return
    const context = this.streamWriteContext(threadId)
    const domain = codexCausalDomain
    const shadowRevision = shadow?.revision
    const stillEligible = () => {
      const parent = codexActivityInventory.get(parentId)
      if (!parent || this.closed || this.state !== 'connected' || domain !== codexCausalDomain || ownerCurrent?.() === false
        || !this.inventory.has(parentId)
        || this.parentThreadIdFor(threadId) !== parentId || codexSideParentThreadId(threadId) !== parentId
        || !this.streamWriteCurrent(threadId, context)
        || this.sideShadows.get(threadId) !== shadow || this.shadows.has(threadId)
        || codexSubagentDiscovery?.codexIsMachineRunThread?.(threadId) === true) return false
      const eligibleSource = shadow
        ? shadow.revision === shadowRevision && this.streamProtocolFor(threadId)?.available === true
          && resolution.codexDesktopSideNeedsPersistedTerminal(shadow)
        : this.sideRecoveryPending.has(threadId)
      return eligibleSource && this.parentLiveEvidenceSequence(parentId, threadId) === 0
        && codexInventorySideBranchEvidence.get(threadId)?.status !== 'active'
        && !codexReadPrivateBranchTerminal(parentId, threadId)
    }
    if (!stillEligible()) return
    this.sideTerminalReads.add(threadId)
    recordCodexTaskSync(parentId, 'side-terminal-read', { outcome: 'requested' }, threadId)
    let turn
    let emptyHistory = false
    let reason = 'rpc-unavailable'
    try {
      const reply = await requestCodexRpc('thread/read', { threadId, includeTurns: false }, CODEX_DESKTOP_TURN_REFRESH_DEADLINE_MS)
      const thread = codexRecord(reply?.thread)
      reason = 'metadata-mismatch'
      const attachment = codexInventorySideBranchEvidence.get(threadId)?.nativeAttachedParent
      const metadata = attachment && thread.attachedToThreadId === undefined
        ? { ...thread, attachedToThreadId: attachment } : thread
      if (!resolution.codexDesktopUnloadedSideMetadata(metadata, threadId, parentId, attachment || parentId)) return
      const before = codexThreadRolloutCandidate(thread)
      const compressed = !before && codexNativeStatePathsModule?.codexCompressedSideHistoryCandidate(thread)
      reason = 'context-changed'
      if (!stillEligible()) return
      const historyScope = codexSideHistoryReadScope(threadId, this)
      reason = 'rpc-unavailable'
      const observation = {}
      const [page, goal] = await Promise.all([
        requestCodexRpc('thread/turns/list', { threadId, limit: 2, sortDirection: 'desc', itemsView: 'notLoaded' },
          CODEX_DESKTOP_TURN_REFRESH_DEADLINE_MS, stillEligible, { observation }),
        refreshCodexThreadGoal(threadId, { force: true })
      ])
      reason = 'turn-unverified'
      if (!Array.isArray(page?.data)
        || !page.data.length && !codexInventoryTurnFieldsModule?.codexExactEmptyTurnPage(page)) return
      const queried = sanitizeCodexTurnStatusPage(page, observation)
      if (page.data.length && !queried) return
      const tail = before ? codexReadRolloutTail(before.candidate, before.stat, CODEX_ROLLOUT_PENDING_INPUT_TAIL_BYTES) : ''
      const runtime = codexRolloutRuntimeStateText(tail)
      const order = codexInventoryTurnFieldsModule?.codexOrderedTurnPair({ id: runtime.turnId }, queried, page, observation)
      const candidate = resolution.codexDesktopUnloadedSideTerminal(order?.turn || queried, runtime)
      if (!candidate) {
        if (!stillEligible()) return
        emptyHistory = await codexRememberEmptySideHistory(metadata, parentId, page, historyScope,
          before || compressed, before ? tail : undefined, stillEligible)
        if (emptyHistory) emitCodexActivityDelta([codexActivityInventory.get(parentId)], false, 'normal', [], {
          allowWithoutFingerprint: true
        })
        return emptyHistory
      }
      reason = 'rollout-unavailable'
      if (!before) return
      reason = 'pending-decision'
      const currentGoal = codexPrivateThreadGoalEvidence(threadId) || goal
      if (currentGoal?.goalFreshness !== 'fresh' || !['none', 'complete'].includes(currentGoal.goalStatus)
        || codexThreadPersistedInputEvidence(thread, candidate)?.pending) return
      reason = 'context-changed'
      const after = codexThreadRolloutCandidate(thread)
      if (!after || after.candidate !== before.candidate || after.stat.size !== before.stat.size
        || after.stat.mtimeMs !== before.stat.mtimeMs || after.stat.ino !== before.stat.ino || !stillEligible()) return
      turn = candidate
      codexRememberPrivateBranchTerminal(parentId, threadId, turn, 'targeted-after-exit', {
        terminalEvidenceSequence: codexNextLiveEvidenceSequence(), idleConfirmed: thread.status.type === 'idle',
        ordinarySide: thread.ephemeral !== true
      })
      emitCodexActivityDelta([codexActivityInventory.get(parentId)], false, 'normal', [], {
        allowWithoutFingerprint: true, forcePrivateEvidence: true
      })
      return true
    } catch {} finally {
      this.sideTerminalReads.delete(threadId)
      recordCodexTaskSync(parentId, 'side-terminal-read', {
        outcome: turn || emptyHistory ? 'targeted' : 'unavailable', phase: turn?.status, turnStartedAt: turn?.startedAt,
        ...(emptyHistory ? { reason: 'empty-turn-history' } : turn ? {} : { reason })
      }, threadId)
    }
  }

  verifyUncorroboratedActiveSnapshot(threadId, shadow, options = {}) {
    if (!validCodexThreadId(threadId) || !shadow || shadow.ephemeral === true) return
    const parentThreadId = shadow.sideConversation ? shadow.parentThreadId : threadId
    const refresh = codexDesktopActivityResolution?.codexDesktopSnapshotRefreshOptions(threadId, shadow, {
      known: codexActivityInventory.get(parentThreadId), parentThreadId,
      parentTerminal: codexReadPrivateBranchTerminal(parentThreadId, parentThreadId),
      branchTerminal: codexReadPrivateBranchTerminal(parentThreadId, threadId),
      appServerSideActive: codexAppServerSideActivity(parentThreadId, threadId)?.appServerLiveActive === true,
      desktopRelation: codexDesktopSideRelations.get(threadId), inventoryRelation: codexInventorySideRelations.get(threadId),
      completeInventoryKnown: codexCompleteInventoryThreadIds instanceof Set,
      completeInventoryContains: codexCompleteInventoryThreadIds?.has(threadId),
      parentLiveSequence: this.parentLiveEvidenceSequence(parentThreadId, threadId === parentThreadId ? '' : threadId)
    })
    if (!refresh) return
    const schedule = () => this.scheduleLatestTurnRefresh(parentThreadId, { ...refresh, restart: options.restart === true })
    if (codexSubagentDiscovery?.codexIsMachineRunThread?.(threadId) !== true
      && codexDesktopActivityResolution.codexDesktopSideNeedsPersistedTerminal(shadow)) {
      if (!this.sideTerminalReadAvailable(threadId)) return
      const context = this.streamWriteContext(threadId)
      void this.recoverUnloadedSideTerminal(parentThreadId, threadId, shadow).then((recovered) => {
        if (!recovered && this.sideShadows.get(threadId) === shadow && shadow.activityRevision === refresh.snapshotActivityRevision
          && this.streamWriteCurrent(threadId, context) && !codexReadPrivateBranchTerminal(parentThreadId, threadId)) schedule()
      })
    } else schedule()
  }

  retireMissingDesktopSide(parentThreadId, refresh, known) {
    const threadId = refresh?.queryThreadId
    const shadow = this.sideShadows.get(threadId)
    const parentTerminal = codexReadPrivateBranchTerminal(parentThreadId, parentThreadId)
    if (!codexDesktopActivityResolution?.codexCanRetireMissingDesktopSide(parentThreadId, refresh, {
      shadow, parentTerminal, desktopRelation: codexDesktopSideRelations.get(threadId),
      appServerSideActive: codexAppServerSideActivity(parentThreadId, threadId)?.appServerLiveActive === true,
      inventoryRelation: codexInventorySideRelations.has(threadId),
      completeInventoryKnown: codexCompleteInventoryThreadIds instanceof Set,
      completeInventoryContains: codexCompleteInventoryThreadIds?.has(threadId)
    })) return false

    const otherBranchLive = this.hasOtherActiveBranch(parentThreadId, threadId)
    this.sideShadows.delete(threadId)
    this.sideRecoveryPending.delete(threadId)
    this.liveUnread.delete(threadId)
    this.persistedUnread.delete(threadId)
    this.waitingStates.delete(threadId)
    codexForgetDesktopSideRelation(threadId)
    if (!otherBranchLive && known) {
      known.lastTurnStatus = parentTerminal.lastTurnStatus
      known.lastTurnStartedAt = parentTerminal.turnStartedAt
      known.lastTurnEvidence = parentTerminal.lastTurnEvidence
      known.terminalEvidenceSequence = parentTerminal.terminalEvidenceSequence
      known.idleConfirmed = parentTerminal.idleConfirmed === true
      if (parentTerminal.lastTurnStatus === 'completed' && parentTerminal.terminalAt) {
        known.lastTurnCompletedAt = parentTerminal.terminalAt
      } else delete known.lastTurnCompletedAt
      codexClearAppServerLiveActive(known)
    }
    runtimeDiagnostics.record({
      level: 'info',
      scope: 'task-topology',
      event: 'desktop-side-reconciled',
      outcome: 'retired-missing',
      provider: 'codex',
      taskRef: typeof known?.key === 'string' ? known.key : '',
      details: { inventory: 'complete', latestTurn: 'empty' }
    })
    this.emitParentActivity(parentThreadId, undefined, false, '', [`codex-child:${codexPrivateBranchRef(parentThreadId, threadId)}`])
    return true
  }

  settleTerminalActiveSnapshot(threadId, refresh, known, turn) {
    const shadow = this.shadows.get(refresh.snapshotThreadId) || this.sideShadows.get(refresh.snapshotThreadId)
    if (!shadow || shadow.activityRevision !== refresh.snapshotActivityRevision) return false
    const activity = codexDesktopShadowActivity(shadow)
    if ((activity?.status !== 'active' && !(refresh.queryThreadId !== threadId && ['idle', 'notLoaded'].includes(activity?.status))) || activity?.activeFlags.length > 0) return false
    const parentThreadId = shadow.sideConversation ? shadow.parentThreadId : refresh.snapshotThreadId
    if (parentThreadId !== threadId || codexActivityInventory.get(threadId) !== known) return false
    if (refresh.queryThreadId !== threadId) {
      codexRememberPrivateBranchTerminal(threadId, refresh.queryThreadId, turn,
        turn.status === 'completed' ? 'snapshot-corroborated' : 'targeted-after-exit', {
          terminalEvidenceSequence: codexNextLiveEvidenceSequence(),
          activeEvidenceSequence: shadow.activityEventSequence,
          idleConfirmed: false
        })
      shadow.suppressUncorroboratedActive = true
      delete shadow.desktopActiveSince
      if (this.hasOtherActiveBranch(threadId, refresh.queryThreadId)) codexNoteActivityDecision('branchTerminalDeferred')
      this.emitParentActivity(threadId)
      return true
    }

    codexThreadTurnStatusCache.set(threadId, { turn: { ...turn } })
    known.lastTurnStatus = turn.status
    known.lastTurnStartedAt = turn.startedAt
    if (turn.id) known.lastTurnId = turn.id
    else delete known.lastTurnId
    if (turn.status === 'completed' && turn.completedAt) known.lastTurnCompletedAt = turn.completedAt
    else delete known.lastTurnCompletedAt
    if (turn.status === 'completed') codexClearAppServerLiveActive(known)
    shadow.suppressUncorroboratedActive = true
    delete shadow.desktopActiveSince
    codexNoteActivityDecision('snapshotConflictSuppressed')
    this.emitParentActivity(threadId)
    const settled = codexActivityInventory.get(threadId)
    if (settled?.status !== 'active') {
      if (turn.status === 'completed') {
        // The first non-active delta intentionally preserves the exact shadow
        // transition as unavailable. The corroborated terminal result then
        // closes only that unchanged activity epoch as idle, so Controller
        // cannot guard a recovered same-revision completion back to inProgress.
        settled.status = 'idle'
        settled.activeFlags = []
        settled.planImplementationOnly = false
        delete settled.desktopActiveSince
        this.publishTargetedCompletion(settled, threadId, turn, 'snapshot-corroborated')
      } else {
        // A replayed active snapshot and a failed/interrupted latest Turn are
        // conflicting evidence. Suppression projects unavailable/ongoing, not
        // synthetic idle/stopped, until a real non-active patch arrives.
        const terminalEvidenceSequence = codexMarkConfirmedTerminalEvidence(settled, 'targeted-after-exit')
        codexRememberPrivateBranchTerminal(threadId, refresh.queryThreadId, turn, 'targeted-after-exit', {
          terminalEvidenceSequence,
          activeEvidenceSequence: shadow.activityEventSequence,
          idleConfirmed: codexPrivateBranchIdleConfirmed(threadId, refresh.queryThreadId, settled)
        })
        emitCodexActivityDelta([settled], false)
      }
    }
    return true
  }

  scheduleCompletionUnreadRefresh(threadId) {
    if (!validCodexThreadId(threadId) || this.unreadRefreshes.has(threadId)) return
    const known = codexActivityInventory.get(threadId)
    if (!known) return
    if (known.lastTurnStatus === 'completed' && known.hasUnreadTurn === true) return
    const refresh = {
      cancelled: false,
      timer: null,
      attempt: 0,
      deadlineAt: Date.now() + CODEX_DESKTOP_TURN_REFRESH_DEADLINE_MS
    }
    const context = this.streamWriteContext(threadId)
    this.unreadRefreshes.set(threadId, refresh)
    const finish = () => {
      if (refresh.timer) clearTimeout(refresh.timer)
      refresh.timer = null
      if (this.unreadRefreshes.get(threadId) === refresh) this.unreadRefreshes.delete(threadId)
    }
    const run = () => {
      refresh.timer = null
      if (this.unreadRefreshes.get(threadId) !== refresh) return
      const latest = codexActivityInventory.get(threadId)
      if (refresh.cancelled || !latest || !this.streamWriteCurrent(threadId, context)) {
        if (this.unreadRefreshes.get(threadId) === refresh) this.unreadRefreshes.delete(threadId)
        finish()
        return
      }
      if (latest.lastTurnStatus === 'completed') {
        if (latest.hasUnreadTurn === true) {
          finish()
          return
        }
        const becameUnread = this.applyFreshCompletionUnread(latest, threadId)
        if (this.unreadRefreshes.get(threadId) !== refresh || !this.streamWriteCurrent(threadId, context)) {
          if (this.unreadRefreshes.get(threadId) === refresh) this.unreadRefreshes.delete(threadId)
          return
        }
        if (becameUnread) {
          emitCodexActivityDelta([{ ...latest, readStateOnly: true }], false)
          finish()
          return
        }
      }
      const remaining = refresh.deadlineAt - Date.now()
      if (remaining <= 0 || refresh.attempt >= CODEX_DESKTOP_TURN_REFRESH_DELAYS_MS.length) {
        finish()
        return
      }
      const nextDelay = CODEX_DESKTOP_TURN_REFRESH_DELAYS_MS[refresh.attempt]
      refresh.attempt += 1
      if (typeof nextDelay !== 'number' || Date.now() + nextDelay >= refresh.deadlineAt) {
        finish()
        return
      }
      refresh.timer = setTimeout(() => { run() }, nextDelay)
      refresh.timer.unref?.()
    }
    void run()
  }

  scheduleLatestTurnRefresh(threadId, options = {}) {
    if (!validCodexThreadId(threadId)) return
    const verifyStaleActive = options.verifyStaleActive === true
    const recheckInventorySnapshot = verifyStaleActive && options.recheckInventorySnapshot === true
    const confirmCompletionEvent = options.confirmCompletionEvent === true
    const forceQuery = options.forceQuery === true
    const settleSnapshotTerminal = verifyStaleActive && options.settleSnapshotTerminal === true
    const confirmCurrentTerminal = verifyStaleActive && !settleSnapshotTerminal && options.confirmCurrentTerminal === true
    const queryThreadId = validCodexThreadId(options.queryThreadId) ? options.queryThreadId : threadId
    const member = queryThreadId === threadId ? '' : queryThreadId
    if (this.sideShadows.get(queryThreadId)?.ephemeral === true || codexSubagentDiscovery?.codexIsInternalReviewThread?.(queryThreadId) === true) return
    const refreshKey = queryThreadId === threadId ? threadId : `${threadId}:${queryThreadId}`
    if (verifyStaleActive && !forceQuery && this.parentLiveEvidenceSequence(threadId, queryThreadId === threadId ? '' : queryThreadId) > 0 && !recheckInventorySnapshot) {
      codexNoteActivityDecision('staleTurnDiscarded')
      return
    }
    const snapshotThreadId = settleSnapshotTerminal && validCodexThreadId(options.snapshotThreadId) ? options.snapshotThreadId : ''
    const snapshotActivityRevision = settleSnapshotTerminal && Number.isInteger(options.snapshotActivityRevision) ? options.snapshotActivityRevision : -1
    const existing = this.turnRefreshes.get(refreshKey)
    if (existing) {
      if (member && settleSnapshotTerminal && existing.settleSnapshotTerminal && !options.restart
        && existing.forceQuery === forceQuery
        && existing.snapshotThreadId === snapshotThreadId && existing.snapshotActivityRevision === snapshotActivityRevision
        && existing.current()) return
      let incompatibleMode = options.restart === true
        || existing.exhausted
        || existing.baselineInventory !== codexActivityInventory.get(threadId)
        || existing.verifyStaleActive !== verifyStaleActive
        || existing.recheckInventorySnapshot !== recheckInventorySnapshot
        || existing.confirmCompletionEvent !== confirmCompletionEvent
        || existing.forceQuery !== forceQuery
      if (!incompatibleMode && verifyStaleActive) {
        if (settleSnapshotTerminal) {
          incompatibleMode = !existing.settleSnapshotTerminal
            || existing.snapshotThreadId !== snapshotThreadId
            || existing.snapshotActivityRevision !== snapshotActivityRevision
        } else if (confirmCurrentTerminal) {
          incompatibleMode = !existing.settleSnapshotTerminal && !existing.confirmCurrentTerminal
        }
      }
      if (!incompatibleMode) return
      this.cancelLatestTurnRefreshByKey(refreshKey)
    }
    const baseline = codexActivityInventory.get(threadId)
    const branchBaseline = queryThreadId !== threadId
      ? this.sideShadows.get(queryThreadId)?.asyncTurns?.at(-1) || this.sideShadows.get(queryThreadId)?.currentCanonicalTurn || codexInventorySideBranchEvidence.get(queryThreadId)
      : null
    const refresh = {
      cancelled: false,
      timer: null,
      attempt: 0,
      parentThreadId: threadId,
      queryThreadId,
      verifyStaleActive,
      recheckInventorySnapshot,
      confirmCompletionEvent,
      eventTurnId: options.eventTurn?.id || '',
      eventTurnStatus: options.eventTurn?.status || 'completed',
      forceQuery,
      settleSnapshotTerminal,
      confirmCurrentTerminal,
      snapshotThreadId,
      snapshotActivityRevision,
      exactEmptyTurnPages: 0,
      deadlineAt: Date.now() + CODEX_DESKTOP_TURN_REFRESH_DEADLINE_MS,
      baselineTurnStatus: queryThreadId === threadId ? baseline?.lastTurnStatus
        : options.branchTurn?.status || branchBaseline?.lastTurnStatus || branchBaseline?.status,
      baselineTurnStartedAt: codexTimestampMs(queryThreadId === threadId ? baseline?.lastTurnStartedAt
        : options.branchTurn?.startedAt || branchBaseline?.startedAt || branchBaseline?.turnStartedAt),
      baselineInventory: baseline,
      baselineStatusAuthority: baseline?.statusAuthority,
      baselineActivityEvidence: baseline?.activityEvidence,
      baselineActivityRevision: baseline?.activityRevision,
      baselinePositiveSequence: this.parentLiveEvidenceSequence(threadId, queryThreadId === threadId ? '' : queryThreadId),
      refreshDelays: confirmCompletionEvent
        ? CODEX_COMPLETION_EVENT_REFRESH_DELAYS_MS
        : CODEX_DESKTOP_TURN_REFRESH_DELAYS_MS
    }
    const context = this.streamWriteContext(queryThreadId)
    const scope = { ...currentCodexInventoryScope(), listVersion: null }
    const parentAtSchedule = codexSideParentThreadId(queryThreadId)
    const memberRevision = codexThreadTurnStatusDirty.get(queryThreadId)
    const readLiveSequence = () => this.parentLiveEvidenceSequence(threadId, member)
    this.turnRefreshes.set(refreshKey, refresh)

    const refreshCurrent = () => !refresh.cancelled && this.turnRefreshes.get(refreshKey) === refresh
      && codexSnapshotScopeCurrent(scope) && this.streamWriteCurrent(queryThreadId, context)
      && codexSideParentThreadId(queryThreadId) === parentAtSchedule
      && codexThreadTurnStatusDirty.get(queryThreadId) === memberRevision
      && !codexRetiredThreadIds.has(threadId) && !codexRetiredThreadIds.has(queryThreadId)
    refresh.current = refreshCurrent
    const mayRead = (known) => {
      const active = known.status === 'active'
      if (!refresh.verifyStaleActive) return !active || refresh.confirmCompletionEvent || refresh.forceQuery
      return (active || refresh.settleSnapshotTerminal && Boolean(member))
        && (refresh.forceQuery || !Array.isArray(known.activeFlags)
          || !known.activeFlags.some(flag => flag === 'waitingOnUserInput' || flag === 'waitingOnApproval'))
    }
    const finish = (inventoryChanged = false) => {
      if (refresh.timer) clearTimeout(refresh.timer)
      refresh.timer = null
      if (this.turnRefreshes.get(refreshKey) !== refresh) return
      if (inventoryChanged && member && refresh.settleSnapshotTerminal) {
        refresh.exhausted = true
        refresh.baselineInventory = null
        return
      }
      this.turnRefreshes.delete(refreshKey)
      if (inventoryChanged) {
        const known = codexActivityInventory.get(threadId)
        markCodexThreadTurnStatusDirty(threadId)
        emitCodexActivityDelta(known ? [known] : [], true, 'urgent')
      }
    }
    const run = async () => {
      refresh.timer = null
      let known = codexActivityInventory.get(threadId)
      if (!known || !refreshCurrent() || !mayRead(known)) {
        finish(false)
        return
      }
      const liveSequence = readLiveSequence()
      if ((refresh.confirmCompletionEvent || refresh.verifyStaleActive) && liveSequence !== refresh.baselinePositiveSequence) {
        codexNoteActivityDecision('staleTurnDiscarded')
        finish(false)
        return
      }
      if (queryThreadId === threadId && !refresh.confirmCompletionEvent
        && !refresh.verifyStaleActive
        && !refresh.forceQuery
        && codexApplyCachedCompletedTurnEvidence(known, threadId)) {
        finish(false)
        this.publishTargetedCompletion(known, threadId, codexThreadTurnStatusCache.get(threadId)?.turn,
          refresh.confirmCompletionEvent ? 'turn-completed' : 'targeted-after-exit')
        return
      }
      const remaining = refresh.deadlineAt - Date.now()
      if (remaining <= 0 || refresh.attempt >= refresh.refreshDelays.length) {
        finish(true)
        return
      }
      refresh.attempt += 1
      const cachedTurn = codexThreadTurnStatusCache.get(queryThreadId)
      const turnId = known.lastTurnId
      const turnStatus = known.lastTurnStatus
      const turnStartedAt = known.lastTurnStartedAt
      const beforeWriteCurrent = () => {
        const currentParent = codexActivityInventory.get(threadId)
        return refreshCurrent() && Boolean(currentParent) && mayRead(currentParent)
          && codexThreadTurnStatusCache.get(queryThreadId) === cachedTurn && readLiveSequence() === liveSequence
          && (Boolean(member) || currentParent === known && known.lastTurnId === turnId
            && known.lastTurnStatus === turnStatus && known.lastTurnStartedAt === turnStartedAt)
      }
      try {
        const observation = {}
        const page = await requestCodexRpc('thread/turns/list', {
          threadId: queryThreadId,
          limit: 1,
          sortDirection: 'desc',
          itemsView: 'notLoaded'
        }, refresh.confirmCompletionEvent
          ? Math.max(100, Math.min(350, remaining))
          : Math.max(250, Math.min(1_000, remaining)), beforeWriteCurrent, { observation })
        if (!beforeWriteCurrent()) {
          finish(false)
          return
        }
        if (member) known = codexActivityInventory.get(threadId)
        const emptyTurnPage = codexInventoryTurnFieldsModule?.codexExactEmptyTurnPage(page) === true
        if (emptyTurnPage) refresh.exactEmptyTurnPages += 1
        let queriedTurn = sanitizeCodexTurnStatusPage(page, observation)
        const previousTurn = queryThreadId === threadId && turnId ? known
          : codexAppServerSideActivity(threadId, queryThreadId)?.turn || options.branchTurn || cachedTurn?.turn
        let order = codexInventoryTurnFieldsModule?.compareInventoryTurns(previousTurn, queriedTurn)
        const previousTurnId = previousTurn?.lastTurnId || previousTurn?.id
        if (queriedTurn?.id && previousTurnId && previousTurnId !== queriedTurn.id && order === 'unknown') {
          const pairBudget = Math.min(1_000, refresh.deadlineAt - Date.now())
          const pairObservation = {}
          const pairPage = pairBudget > 0 ? await requestCodexRpc('thread/turns/list', {
            threadId: queryThreadId, limit: 2, sortDirection: 'desc', itemsView: 'notLoaded'
          }, pairBudget, beforeWriteCurrent, { observation: pairObservation }) : null
          if (!beforeWriteCurrent()) {
            finish(false)
            return
          }
          if (member) known = codexActivityInventory.get(threadId)
          const ordered = codexInventoryTurnFieldsModule?.codexOrderedTurnPair(previousTurn, queriedTurn, pairPage, pairObservation)
          order = ordered?.order
          queriedTurn = ordered?.turn || null
        }
        if (order === 'older') {
          codexNoteActivityDecision('staleTurnDiscarded')
          finish(false)
          return
        }
        queriedTurn = codexInventoryTurnFieldsModule?.codexAlignCompletedTurnStart(member ? previousTurn : known, queriedTurn) || queriedTurn
        const ownerShadow = this.shadows.get(queryThreadId) || this.sideShadows.get(queryThreadId)
        const liveObservedAt = liveSequence > 0 || options.branchTurn
          ? Math.max(previousTurn?.statusReceivedAt || 0, ownerShadow?.statusReceivedAt || 0) : 0
        if (!refresh.confirmCompletionEvent && queriedTurn && liveObservedAt
          && !codexInventoryTurnFieldsModule?.codexTurnReadIsCurrent(queriedTurn, liveObservedAt)) {
          codexNoteActivityDecision('staleTurnDiscarded')
          finish(false)
          return
        }
        let turn = codexDesktopActivityResolution?.codexDesktopTerminalConflictsWithOwner(
          queriedTurn, ownerShadow, codexDesktopRequestCorrelation({ id: queriedTurn?.id }),
          codexDesktopRequestCorrelation({ id: queriedTurn?.predecessorId })) ? null : queriedTurn
        let terminalEvidence = 'targeted-after-exit'
        if (!member && !refresh.confirmCompletionEvent && ['interrupted', 'failed'].includes(turn?.status)) {
          const corroborated = codexTargetedRootTerminal({ id: queryThreadId,
            path: codexRolloutDecisionTrackers.get(queryThreadId)?.candidate }, turn, known, this)
          if (!corroborated) {
            codexNoteActivityDecision('staleTurnDiscarded')
            finish(false)
            return
          }
          turn = corroborated.turn
          terminalEvidence = corroborated.evidence
        } else if (turn?.status === 'interrupted' && !refresh.confirmCompletionEvent && !turn.interruptedAt) {
          const connectorStatus = queryThreadId === threadId
            ? known.connectorStatus : codexInventorySideBranchEvidence.get(queryThreadId)?.status
          const idle = connectorStatus === 'idle' && this.parentLiveEvidenceSequence(threadId, queryThreadId) === 0
          if (!codexInventoryTerminalEvidence({
            status: { type: idle ? 'idle' : 'notLoaded' },
            path: codexRolloutDecisionTrackers.get(queryThreadId)?.candidate
          }, turn, true)) {
            codexNoteActivityDecision('staleTurnDiscarded')
            finish(false)
            return
          }
        }
        const terminalTurn = turn?.status === 'completed' || turn?.status === 'failed' || turn?.status === 'interrupted'
        const validTerminalTurn = terminalTurn && turn.startedAt > 0
        const finalAttempt = refresh.attempt >= refresh.refreshDelays.length
        if (refresh.settleSnapshotTerminal
          && finalAttempt
          && emptyTurnPage
          && refresh.exactEmptyTurnPages === refresh.refreshDelays.length
          && this.retireMissingDesktopSide(threadId, refresh, known)) {
          finish(false)
          return
        }
        if (refresh.settleSnapshotTerminal
          && validTerminalTurn
          && codexDesktopActivityResolution?.codexSnapshotTerminalReady(turn, refresh.baselineTurnStartedAt, refresh.baselineTurnStatus, finalAttempt,
            queryThreadId !== threadId && ['idle', 'notLoaded'].includes(codexDesktopShadowActivity(this.sideShadows.get(queryThreadId))?.status))
          && this.settleTerminalActiveSnapshot(threadId, refresh, known, turn)) {
          finish(false)
          return
        }
        if (refresh.confirmCompletionEvent && validTerminalTurn
          && (!refresh.eventTurnId || refresh.eventTurnId === turn.id)
          && (!refresh.eventTurnStatus || refresh.eventTurnStatus === turn.status)) {
          const applied = queryThreadId === threadId
            ? codexApplyCompletedTurnNotification(this, known, threadId, turn, { predecessorId: turn.predecessorId })
            : codexApplySideTerminalNotification(this, threadId, queryThreadId, turn, turn.predecessorId)
          if (applied) {
            finish(false)
            return
          }
        }
        const resumedTerminalRevision = turn?.startedAt === refresh.baselineTurnStartedAt
          && refresh.baselineTurnStatus !== 'inProgress'
        if (refresh.verifyStaleActive && turn?.status === 'inProgress'
          && (order === 'newer' || turn.startedAt > refresh.baselineTurnStartedAt
            || resumedTerminalRevision
            || (turn.startedAt === refresh.baselineTurnStartedAt
              && refresh.settleSnapshotTerminal
              && refresh.baselinePositiveSequence === 0))) {
          if (queryThreadId !== threadId) {
            finish(false)
            codexApplyStartedTurnNotification(this, known, threadId, turn, queryThreadId)
            return
          }
          codexForgetPrivateBranchTerminal(threadId, queryThreadId)
          const activeSequence = codexMarkAppServerLiveActive(known, true)
          codexThreadTurnStatusCache.set(threadId, { turn: { ...turn } })
          known.status = 'active'
          known.activeFlags = []
          known.planImplementationOnly = false
          delete known.waitingSince
          known.statusAuthority = 'app-server-live'
          known.activityEvidence = 'activity-event'
          known.activityRevision = Math.max(Number(known.activityRevision) || 0, activeSequence)
          known.lastTurnStatus = 'inProgress'
          known.lastTurnStartedAt = turn.startedAt
          known.turnStartedAtPrecisionMs = turn.turnStartedAtPrecisionMs
          known.statusRequestedAt = turn.statusRequestedAt
          known.statusReceivedAt = turn.statusReceivedAt
          delete known.terminalAtPrecisionMs
          if (turn.id) known.lastTurnId = turn.id
          else delete known.lastTurnId
          if (turn.predecessorId) known.turnPredecessorId = turn.predecessorId
          else if (order === 'newer') delete known.turnPredecessorId
          delete known.lastTurnCompletedAt
          delete known.lastTurnEvidence
          delete known.terminalEvidenceSequence
          finish(false)
          emitCodexActivityDelta([known], false)
          return
        }
        const unchangedActiveEpoch = known.status === 'active'
          && known.statusAuthority === refresh.baselineStatusAuthority
          && known.activityEvidence === refresh.baselineActivityEvidence
          && known.activityRevision === refresh.baselineActivityRevision
          && known.lastTurnEvidence !== 'turn-started'
        const corroboratedCurrentCompletion = refresh.confirmCurrentTerminal
          && finalAttempt
          && unchangedActiveEpoch
          && refresh.baselineTurnStatus === 'completed'
          && turn?.status === 'completed'
          && turn.startedAt === refresh.baselineTurnStartedAt
        const freshTerminalTurn = order === 'newer' || corroboratedCurrentCompletion
          || order === 'same' && turn?.startedAt >= refresh.baselineTurnStartedAt
            && (refresh.baselineTurnStatus === 'inProgress' || turn.status !== refresh.baselineTurnStatus)
          || !previousTurnId && (turn?.startedAt > refresh.baselineTurnStartedAt
            || turn?.startedAt === refresh.baselineTurnStartedAt
              && (refresh.baselineTurnStatus === 'inProgress' || turn.status !== refresh.baselineTurnStatus))
        if ((queryThreadId === threadId || !refresh.settleSnapshotTerminal) && turn?.startedAt
          && turn.status !== 'inProgress'
          && !refresh.confirmCompletionEvent
          && freshTerminalTurn) {
          if (queryThreadId !== threadId) {
            const branchShadow = this.shadows.get(queryThreadId) || this.sideShadows.get(queryThreadId)
            codexRememberPrivateBranchTerminal(
              threadId,
              queryThreadId,
              turn,
              refresh.confirmCompletionEvent ? 'turn-completed' : 'targeted-after-exit',
              {
                terminalEvidenceSequence: codexNextLiveEvidenceSequence(),
                activeEvidenceSequence: branchShadow?.activityEventSequence,
                idleConfirmed: codexPrivateBranchIdleConfirmed(threadId, queryThreadId, known)
              }
            )
            finish(false)
            this.emitParentActivity(threadId)
            return
          }
          codexThreadTurnStatusCache.set(threadId, { turn: { ...turn } })
          known.lastTurnStatus = turn.status
          known.lastTurnStartedAt = turn.startedAt
          known.turnStartedAtPrecisionMs = turn.turnStartedAtPrecisionMs
          known.terminalAtPrecisionMs = turn.terminalAtPrecisionMs
          known.statusRequestedAt = turn.statusRequestedAt
          known.statusReceivedAt = turn.statusReceivedAt
          if (turn.id) known.lastTurnId = turn.id
          else delete known.lastTurnId
          if (turn.predecessorId) known.turnPredecessorId = turn.predecessorId
          else if (order === 'newer') delete known.turnPredecessorId
          if (turn.status === 'completed' && turn.completedAt) known.lastTurnCompletedAt = turn.completedAt
          else delete known.lastTurnCompletedAt
          codexClearAppServerLiveActive(known)
          finish(false)
          if (turn.status === 'completed') this.publishTargetedCompletion(
            known,
            threadId,
            turn,
            terminalEvidence
          )
          else {
            const terminalEvidenceSequence = codexMarkConfirmedTerminalEvidence(known, terminalEvidence)
            const branchShadow = this.shadows.get(queryThreadId) || this.sideShadows.get(queryThreadId)
            codexRememberPrivateBranchTerminal(threadId, queryThreadId, turn, terminalEvidence, {
              terminalEvidenceSequence,
              activeEvidenceSequence: branchShadow?.activityEventSequence || known.activeEvidenceSequence,
              idleConfirmed: codexPrivateBranchIdleConfirmed(threadId, queryThreadId, known)
            })
            emitCodexActivityDelta([known], false)
          }
          return
        }
      } catch {
        if (!beforeWriteCurrent()) {
          finish(false)
          return
        }
      }

      const nextDelay = refresh.refreshDelays[refresh.attempt]
      if (this.turnRefreshes.get(refreshKey) !== refresh) return
      if (typeof nextDelay !== 'number' || Date.now() + nextDelay >= refresh.deadlineAt) {
        finish(true)
        return
      }
      refresh.timer = setTimeout(() => { void run() }, nextDelay)
      refresh.timer.unref?.()
    }

    void run()
  }

  setState(state) {
    codexDesktopIpcEndpointModule?.recordBridgeState?.(this, state)
    if (this.state === state) return
    this.state = state
    this.connectionStateSince = Date.now()
    if (state === 'connected') requestCodexPinReconciliation('desktop-connected')
    emitCodexActivityDelta([...codexActivityInventory.values()].map(codexActivityPublicEntry), false)
  }

  ensure() {
    if (!codexDesktopIpcEndpointModule?.ensureConnection) { this.setState('failed'); return }
    void codexDesktopIpcEndpointModule.ensureConnection(this)
  }

  scheduleReconnect() {
    if (this.closed || this.reconnectTimer || this.state === 'incompatible') return
    const delay = Math.min(CODEX_DESKTOP_IPC_RECONNECT_MAX_MS, 250 * (2 ** Math.min(this.reconnectAttempt, 5)))
    this.reconnectAttempt += 1
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.ensure()
    }, delay)
    this.reconnectTimer.unref?.()
  }

  async reconnectAfterUnavailable(checkDesktopProcess) {
    let running
    if (checkDesktopProcess) {
      const check = this.endpointCheck = {}
      try { running = await codexDesktopProcessProbe?.codexDesktopIsRunning() } catch {}
      if (this.closed || this.endpointCheck !== check) return
      this.endpointCheck = null
    }
    this.scheduleReconnect()
    this.setState(running === false ? 'not-running' : 'failed')
  }

  initialize() {
    this.initializeRequestId = crypto.randomUUID()
    this.send({
      type: 'request',
      method: 'initialize',
      requestId: this.initializeRequestId,
      sourceClientId: 'initializing-client',
      version: 0,
      params: { clientType: 'eypc-desktop-companion' }
    })
    this.initializeTimer = setTimeout(() => this.failConnection('failed'), 2_000)
    this.initializeTimer.unref?.()
  }

  send(message, callback) {
    if (!this.socket || !this.socket.writable) return false
    try {
      const body = Buffer.from(JSON.stringify(message), 'utf8')
      if (!body.length || body.length > CODEX_DESKTOP_IPC_FRAME_MAX_BYTES) return false
      const frame = Buffer.allocUnsafe(body.length + 4)
      frame.writeUInt32LE(body.length, 0)
      body.copy(frame, 4)
      this.socket.write(frame, callback)
      return true
    } catch {
      return false
    }
  }

  sendBroadcast(method, params, targetClientIds, callback) {
    const version = CODEX_DESKTOP_IPC_VERSIONS[method]
    if (!Number.isInteger(version) || this.clientId === 'initializing-client') return false
    return this.send({
      type: 'broadcast',
      method,
      sourceClientId: this.clientId,
      ...(Array.isArray(targetClientIds) ? { targetClientIds } : {}),
      params,
      version
    }, callback)
  }

  handleData(chunk) {
    if (!Buffer.isBuffer(chunk) || !chunk.length) return
    const valid = this.frames?.push(chunk, (payload) => {
      const startedAt = Date.now()
      let message
      try { message = JSON.parse(payload.toString('utf8')) } catch { return false }
      this.handleMessage(message)
      if (payload.length >= 8 * 1024 * 1024) runtimeDiagnostics.record({ level: 'info', scope: 'desktop-ipc',
        event: 'desktop-large-frame-decoded', outcome: 'accepted', count: payload.length, durationMs: Date.now() - startedAt,
        details: { frameBytes: payload.length, copiedBytes: this.frames.stats().copiedBytes } })
      return true
    })
    if (valid !== true) this.failConnection('incompatible')
  }

  handleMessage(value) {
    const message = codexRecord(value)
    if (codexDesktopTaskTurn?.handleMessage(message)) return
    if (message.type === 'client-discovery-request') {
      if (typeof message.requestId === 'string') {
        this.send({ type: 'client-discovery-response', requestId: message.requestId, response: { canHandle: false } })
      }
      return
    }
    if (message.type === 'response' && message.requestId === this.initializeRequestId) {
      const result = codexRecord(message.result)
      if (message.resultType !== 'success' || message.method !== 'initialize' || typeof result.clientId !== 'string' || !result.clientId) {
        this.failConnection('incompatible')
        return
      }
      if (this.initializeTimer) clearTimeout(this.initializeTimer)
      this.initializeTimer = null
      this.clientId = result.clientId
      this.reconnectAttempt = 0
      this.setState('connected')
      this.refreshPersistedUnread(false)
      this.followAll(true)
      if (codexInventoryMembershipEnabled()) {
        ensureCodexInventoryMembershipWatchers({ reconcile: false })
        codexWakeNativeInventory()
        if (!codexVerifiedOfficialThreadIds) queueCompanionHostReconciliation('codex', false)
        for (const threadId of codexThreadTurnStatusDirty.keys()) queueCodexTargetedInventoryRead(threadId)
      }
      return
    }
    if (this.state !== 'connected') return
    if (codexDesktopRequestProjection?.codexDesktopHandleOwnerDiscoveryResponse?.(this, message)) return
    if (message.type !== 'broadcast' || typeof message.method !== 'string') return
    if (message.method === 'thread-stream-state-changed') {
      this.handleStreamState(message)
      return
    }
    if (Array.isArray(message.targetClientIds) && !message.targetClientIds.includes(this.clientId)) return
    if (message.method === 'thread/section/changed' || message.method === 'thread-section-changed') {
      requestCodexPinReconciliation('desktop-section-changed')
      return
    }
    if (!codexDesktopIpcVersionAccepted(message.method, message.version)) {
      if (message.method === 'thread-read-state-changed') this.handleReadState(codexRecord(message.params), message.sourceClientId, message.version)
      this.failConnection('incompatible')
      return
    }
    const params = codexRecord(message.params)
    if (message.method === 'client-status-changed') {
      const clientId = typeof params.clientId === 'string' ? params.clientId : ''
      if (clientId && clientId !== this.clientId) {
        if (params.status === 'connected' || params.connected === true) this.followAll(true, [clientId])
        else if (params.status === 'disconnected' || params.status === 'closed' || params.connected === false) {
          codexDesktopRequestProjection?.codexDesktopClearOwnerRefreshes?.(this)
          this.dropOwner(clientId)
          this.clearStreamProtocols(clientId)
          this.followAll(true)
        }
      }
      return
    }
    if (message.method === 'thread-stream-following-status-requested') {
      if (params.hostId === 'local' && validCodexThreadId(params.conversationId)) {
        const targetClientIds = typeof message.sourceClientId === 'string' && message.sourceClientId
          ? [message.sourceClientId]
          : undefined
        if (this.inventory.has(params.conversationId)
          || this.shadows.size + this.sideShadows.size < CODEX_DESKTOP_PROVISIONAL_FOLLOW_LIMIT) {
          this.followAny(params.conversationId, true, targetClientIds)
        }
      }
      return
    }
    if (message.method === 'thread-stream-following-changed') {
      const threadId = params.conversationId
      const ownerClientId = typeof message.sourceClientId === 'string' ? message.sourceClientId : ''
      const shadow = validCodexThreadId(threadId)
        ? (this.shadows.get(threadId) || this.sideShadows.get(threadId))
        : null
      const sideParentThreadId = shadow?.sideConversation ? shadow.parentThreadId : ''
      if (params.hostId === 'local' && params.following === false && ownerClientId && validCodexThreadId(threadId)) {
        const ownsShadow = shadow?.ownerClientId === ownerClientId
        const ownsUnread = this.liveUnread.get(threadId)?.ownerClientId === ownerClientId
        if (!ownsShadow && !ownsUnread) return
        const stillInventoried = this.inventory.has(threadId)
          || Boolean(sideParentThreadId && this.inventory.has(sideParentThreadId))
        // Codex Desktop changes its own followed conversation when the user
        // switches tasks. EyPc still follows every inventoried task, so keep
        // the last exact shadow while requesting a replacement snapshot from
        // the same live owner. A real owner disconnect is handled separately
        // by client-status-changed and still drops all of its live authority.
        if (ownsShadow && stillInventoried && this.followAny(threadId, true, [ownerClientId])) {
          recordCompanionDiagnosticEvent({
            level: 'info',
            scope: 'task-recovery',
            event: 'desktop-replacement-snapshot',
            outcome: 'refollowed',
            provider: 'codex',
            taskRef: threadId,
            details: { shadowRetained: true }
          })
          const parentThreadId = sideParentThreadId || threadId
          const known = codexActivityInventory.get(parentThreadId)
          const activity = codexDesktopShadowActivity(shadow)
          const waitingLive = activity?.activeFlags.includes('waitingOnUserInput')
            || activity?.activeFlags.includes('waitingOnApproval')
          // A task switch can race with turn/completed: the refollowed owner may
          // replay the old active snapshot after the completion notification was
          // missed. Confirm that one ambiguous active edge from latest-Turn data.
          if (known
            && activity?.status === 'active'
            && !waitingLive
            && shadow.activityEvidence === 'initial-snapshot'
            && !this.hasExactPositiveActivity(parentThreadId)) {
            this.scheduleLatestTurnRefresh(parentThreadId, {
              verifyStaleActive: true,
              queryThreadId: threadId,
              restart: true
            })
          }
          return
        }
        if (ownsShadow) {
          this.shadows.delete(threadId)
          this.sideShadows.delete(threadId)
          this.forgetStreamProtocol(threadId)
        }
        if (ownsUnread) this.liveUnread.delete(threadId)
        const known = codexActivityInventory.get(threadId)
        if (ownsShadow && sideParentThreadId) {
          this.refreshPersistedUnread(false)
          this.emitParentActivity(sideParentThreadId)
          return
        }
        if (known) {
          if (!ownsShadow && shadow) {
            this.publishShadow(threadId, shadow)
            return
          }
          if (ownsShadow) {
            if (sideParentThreadId) this.emitParentActivity(sideParentThreadId)
            else {
              codexRestoreConnectorActivity(known)
            }
          }
          this.refreshPersistedUnread(false)
          emitCodexActivityDelta([known], false)
        }
      }
      // `following=true` announces the sender's own follower state; it is not
      // a request for our state. Only `thread-stream-following-status-requested`
      // asks us to re-announce, otherwise two followers can echo forever.
      return
    }
    if (message.method === 'thread-read-state-changed') {
      this.handleReadState(params, message.sourceClientId, message.version)
      return
    }
    if (message.method === 'thread-archived' || message.method === 'thread-unarchived') {
      if (params.hostId === 'local' && validCodexThreadId(params.conversationId)) {
        if (message.method === 'thread-archived') revokeCodexThreadMapping(params.conversationId, 'thread-archived')
        else restoreCodexThreadMapping(params.conversationId)
        if (message.method === 'thread-archived'
          && (codexArchiveBridge?.observeNativeAck(params.conversationId, 'desktop', message.sourceClientId) ?? false)) return
        const archivedKey = message.method === 'thread-archived'
          ? codexArchivedActivityKey(params.conversationId)
          : ''
        const sideShadow = this.sideShadows.get(params.conversationId)
        if (message.method === 'thread-archived') {
          if (sideShadow || codexSideParentThreadId(params.conversationId)) {
            codexDesktopOpenedReadAcknowledgements.delete(params.conversationId)
            this.forgetWaitingState(params.conversationId)
            codexForgetDesktopSideRelation(params.conversationId)
            codexForgetInventorySideRelation(params.conversationId)
          } else {
            codexClearDesktopOpenedRead(this, params.conversationId)
            this.forgetWaitingState(params.conversationId, true)
            codexForgetDesktopSideRelationsForParent(params.conversationId)
            codexForgetInventorySideRelationsForParent(params.conversationId)
          }
          this.sideRecoveryPending.delete(params.conversationId)
          this.persistedUnread.delete(params.conversationId)
        }
        this.shadows.delete(params.conversationId)
        this.sideShadows.delete(params.conversationId)
        this.forgetStreamProtocol(params.conversationId)
        this.liveUnread.delete(params.conversationId)
        if (sideShadow?.parentThreadId) this.emitParentActivity(sideShadow.parentThreadId)
        codexhostDiscovery?.codexhostForgetThread?.(params.conversationId)
        emitCodexActivityDelta([], true, archivedKey ? 'urgent' : 'normal', archivedKey ? [archivedKey] : [])
      }
      return
    }
    if (message.method === 'ipc-connection-reset') {
      this.resetLiveAuthority()
      requestCodexPinReconciliation('desktop-connection-reset')
      this.followAll(true)
    }
  }

  handleStreamState(message) {
    const receivedAt = Date.now()
    const params = codexRecord(message?.params)
    const ownerClientId = typeof message?.sourceClientId === 'string' ? message.sourceClientId : ''
    const protocolVersion = message?.version
    const threadId = params.conversationId
    const previousForDecision = this.shadows.get(threadId) || this.sideShadows.get(threadId)
    const decision = codexDesktopProtocol?.codexDesktopStreamMessageDecision(message, { clientId: this.clientId, validThreadId: validCodexThreadId, previousShadow: previousForDecision })
    if (!decision || decision.kind === 'ignore') return
    const currentProfile = this.streamProtocolFor(threadId)
    const trustedRevision = currentProfile?.ownerClientId === ownerClientId && currentProfile.generation === this.streamGeneration ? currentProfile.trustedRevision : null
    const observedRevision = Number.isSafeInteger(decision.revision) && decision.revision >= 0 ? decision.revision : null
    const requiredRevision = [trustedRevision, observedRevision].filter((value) => Number.isSafeInteger(value)).reduce((highest, value) => Math.max(highest, value), null)
    if (decision.kind === 'recover') { this.recoverStreamTarget(threadId, ownerClientId, decision.reason, requiredRevision); return }
    if (currentProfile?.available === false && !(decision.kind === 'snapshot' && (!Number.isSafeInteger(trustedRevision) || decision.revision >= trustedRevision))) {
      this.recoverStreamTarget(threadId, ownerClientId, currentProfile.reason, trustedRevision); return
    }
    if (decision.kind === 'snapshot' && Number.isSafeInteger(trustedRevision) && decision.revision < trustedRevision) return
    const change = codexRecord(params.change)
    if (change.type === 'snapshot' && decision.kind === 'snapshot') {
      const previousShadow = previousForDecision
      const waitingState = this.waitingStateFor(threadId)
      const isolatedWaitingState = typeof codexDesktopShadow?.cloneCodexDesktopValue === 'function' ? codexDesktopShadow.cloneCodexDesktopValue(waitingState) : null
      const normalizedChange = decision.legacyUnrevisioned ? { ...change, revision: decision.revision } : change
      if (!isolatedWaitingState) { this.recoverStreamTarget(threadId, ownerClientId, 'waiting-isolation-unavailable', requiredRevision); return }
      if (this.unreadRecovery?.snapshotAllowed(this, params.conversationId, normalizedChange, previousShadow, ownerClientId, decision.legacyUnrevisioned) === false) return
      if (previousShadow?.ephemeral === true && previousShadow.sideConversation
        && previousShadow.ownerClientId === ownerClientId && normalizedChange.revision < previousShadow.revision) return
      const shadow = codexDesktopShadowFromSnapshot(normalizedChange, previousShadow, isolatedWaitingState, threadId)
      if (!shadow) {
        this.recoverStreamTarget(threadId, ownerClientId, 'snapshot-unparsed', requiredRevision)
        return
      }
      if (codexRejectInternalReviewThread(threadId, shadow.threadSourceKind)) { this.forgetStreamProtocol(threadId); return }
      shadow.statusReceivedAt = receivedAt
      if (waitingState && isolatedWaitingState && isolatedWaitingState !== waitingState) {
        waitingState.runtimeWaitingSequences = isolatedWaitingState.runtimeWaitingSequences
      }
      shadow.waitingState = waitingState
      shadow.ownerClientId = ownerClientId
      const coverageReason = codexDesktopRequestProjection?.codexDesktopRefreshRequestCoverage(shadow, previousShadow)
      const previousDegraded = this.hasDegradedStreams()
      this.noteStreamProfile(threadId, ownerClientId, { version: protocolVersion, profile: decision.profile, available: true, trustedRevision: decision.revision })
      this.publishStreamHealth(previousDegraded)
      const waitingUnconfirmed = codexDesktopRequestProjection?.codexDesktopBindRequestScope(this, threadId, shadow, previousShadow, ownerClientId)
      this.retainCausallyOpenWaitingRequests(params.conversationId, previousShadow, shadow)
      const requestClearSequence = this.recordRemovedWaitingRequests(
        params.conversationId,
        previousShadow?.requests,
        shadow.requests,
        shadow
      )
      this.attachWaitingState(params.conversationId, shadow)
      this.recordRemovedRuntimeWaitingFlags(
        params.conversationId,
        previousShadow?.runtime?.activeFlags,
        shadow.runtime?.activeFlags,
        shadow.requests,
        requestClearSequence,
        shadow
      )
      this.clearStaleWaitingAfterRuntimeResume(
        params.conversationId,
        previousShadow?.runtime,
        shadow.runtime,
        shadow.requests,
        shadow,
        previousShadow?.requests
      )
      if (!waitingUnconfirmed && !coverageReason) this.cancelWaitingEdgeRefresh(threadId)
      this.unreadRecovery?.snapshotAccepted(this, params.conversationId, shadow, previousShadow, ownerClientId)
      const hintedParentThreadId = codexSideParentThreadId(params.conversationId)
      if (shadow.sideConversation && validCodexThreadId(hintedParentThreadId)) {
        shadow.parentThreadId = hintedParentThreadId
      }
      const recoveryRequested = this.sideRecoveryPending.delete(params.conversationId)
      const recoveringSide = recoveryRequested
        && shadow.sideConversation
        && shadow.parentThreadId === hintedParentThreadId
      if (recoveryRequested && hintedParentThreadId && !recoveringSide && !shadow.sideConversation) {
        codexForgetDesktopSideRelation(params.conversationId)
      }
      const previousActivity = codexDesktopShadowActivity(previousShadow)
      const snapshotActivity = codexDesktopShadowActivity(shadow)
      if (snapshotActivity?.activeFlags.includes('waitingOnUserInput') && ['inProgress', 'completed'].includes(shadow.currentCanonicalTurn?.status)) {
        this.recordWaitingResolutionOnShadow(shadow, Math.max(0, ...shadow.requests.filter((request) => request.asyncQuestion).map((request) => request.observedSequence)))
      }
      const sameLiveSemantics = previousActivity?.status === 'active'
        && snapshotActivity?.status === 'active'
        && JSON.stringify(previousActivity.activeFlags || []) === JSON.stringify(snapshotActivity.activeFlags || [])
        && previousActivity.planImplementationOnly === snapshotActivity.planImplementationOnly
      if (sameLiveSemantics
        && previousShadow?.activityEvidence === 'activity-event'
        && Number(previousShadow.activityEventSequence) > 0) {
        shadow.activityEvidence = 'activity-event'
        shadow.activityEventSequence = previousShadow.activityEventSequence
        if (codexTimestampMs(previousShadow.desktopActiveSince)) {
          shadow.desktopActiveSince = previousShadow.desktopActiveSince
        }
      }
      const canonicalOwner = codexActivityInventory.get(params.conversationId)
      if (codexDesktopActivityResolution?.codexDesktopSnapshotRunningWitness(shadow, previousShadow, {
        known: canonicalOwner, knownTurnRef: codexDesktopRequestCorrelation({ id: canonicalOwner?.lastTurnId }),
        threadId: params.conversationId, parentThreadId: shadow.parentThreadId || params.conversationId,
        branchTerminal: codexReadPrivateBranchTerminal(shadow.parentThreadId || params.conversationId, params.conversationId)
      }) === true) {
        shadow.activityEvidence = 'activity-event'
        shadow.activityEventSequence = codexNextLiveEvidenceSequence()
        shadow.desktopActiveSince = codexTimestampMs(shadow.currentCanonicalTurn.startedAt)
        delete shadow.suppressUncorroboratedActive
      }
      recordCodexStreamSync(threadId, shadow, decision.kind, receivedAt, this, previousShadow)
      // A Desktop sideConversation snapshot is direct topology evidence and
      // must win over a stale inventory membership race. Otherwise the child
      // is briefly republished as an independent public task.
      if (shadow.sideConversation && validCodexThreadId(shadow.parentThreadId)) {
        this.shadows.delete(params.conversationId)
        this.sideShadows.set(params.conversationId, shadow)
        codexRememberDesktopSideRelation(params.conversationId, shadow.parentThreadId)
        this.reconcileDesktopBranchTerminal(params.conversationId, shadow, previousShadow)
        this.publishSideShadow(params.conversationId, shadow)
        this.verifyUncorroboratedActiveSnapshot(params.conversationId, shadow)
      } else if (this.inventory.has(params.conversationId)) {
        this.sideShadows.delete(params.conversationId)
        this.shadows.set(params.conversationId, shadow)
        this.publishShadow(params.conversationId, shadow, false, previousShadow)
        this.verifyUncorroboratedActiveSnapshot(params.conversationId, shadow)
      } else {
        // Keep an unregistered main-task shadow inside preload until the
        // verified inventory scan supplies its anonymous key and action alias.
        this.shadows.set(params.conversationId, shadow)
        this.holdUnregisteredStream(params.conversationId, shadow)
      }
      if (waitingUnconfirmed || coverageReason && (coverageReason !== previousShadow?.requestCoverageReason
        || ownerClientId !== previousShadow?.ownerClientId)) this.scheduleWaitingEdgeRefresh(threadId, { preserveOwner: true })
      codexDesktopRequestProjection?.codexDesktopReconcileOwnerTarget?.(this, threadId)
      return
    }
    if (change.type !== 'patches' || decision.kind !== 'patches') return
    const liveShadow = previousForDecision
    let shadow = typeof codexDesktopShadow?.cloneCodexDesktopValue === 'function' ? codexDesktopShadow.cloneCodexDesktopValue(liveShadow) : null
    if (!shadow) { this.recoverStreamTarget(threadId, ownerClientId, 'candidate-unavailable', requiredRevision); return }
    const legacyUnrevisioned = decision.legacyUnrevisioned
    const baseRevision = decision.baseRevision
    const revision = decision.revision
    if (!liveShadow
      || shadow.ownerClientId !== ownerClientId
      || !Number.isInteger(baseRevision)
      || baseRevision !== shadow.revision
      || !Number.isInteger(revision)
      || revision <= shadow.revision
      || !Array.isArray(change.patches)
      || change.patches.length > 50_000) {
      this.scheduleWaitingEdgeRefresh(params.conversationId)
      return
    }
    const previousShadow = { ...liveShadow }
    const previousActivity = codexDesktopShadowActivity(liveShadow)
    const wasActive = previousActivity?.status === 'active'
    const previousRuntime = liveShadow.runtime
      ? { ...liveShadow.runtime, activeFlags: [...(liveShadow.runtime.activeFlags || [])] }
      : null
    const previousRuntimeFlags = [...(liveShadow.runtime?.activeFlags || [])]
    const previousRequestState = {
      requests: [...(liveShadow.requests || [])],
      runtime: previousRuntime,
      requestSetRevision: liveShadow.requestSetRevision,
      requestSetComplete: liveShadow.requestSetComplete,
      requestSetAuthority: liveShadow.requestSetAuthority
    }
    let containsReadStatePatch = false
    let containsActivityPatch = false
    let containsRequestSetPatch = false
    let containsCanonicalRunningProgress = false
    let refreshRuntimeWaitingSequences = false
    for (const patch of change.patches) {
      const patchSource = codexRecord(patch)
      const patchPath = Array.isArray(patchSource.path) ? patchSource.path : []
      if (patchPath[0] === 'hasUnreadTurn') containsReadStatePatch = true
      if (patchPath[0] === 'threadRuntimeStatus'
        && (patchPath.length === 1 || patchPath[1] === 'activeFlags')) {
        refreshRuntimeWaitingSequences = true
      }
      if (!codexApplyDesktopShadowPatch(shadow, patch)) {
        this.recoverStreamTarget(threadId, ownerClientId, 'patch-unparsed', requiredRevision)
        return
      }
      if (patchPath[0] === 'threadRuntimeStatus' || patchPath[0] === 'requests' || shadow.asyncRequestSetChanged || shadow.liveTurnActivityChanged) containsActivityPatch = true
      if (patchPath[0] === 'requests' || shadow.asyncRequestSetChanged) containsRequestSetPatch = true
      containsCanonicalRunningProgress ||= shadow.canonicalRunningProgress === true
    }
    const coverageReason = codexDesktopRequestProjection?.codexDesktopRefreshRequestCoverage(shadow, previousShadow)
    if (codexRejectInternalReviewThread(threadId, shadow.threadSourceKind)) { this.forgetStreamProtocol(threadId); return }
    codexDesktopShadow?.commitCodexDesktopShadowCandidate(liveShadow, shadow)
    shadow = liveShadow
    const waitingUnconfirmed = codexDesktopRequestProjection?.codexDesktopBindRequestScope(this, threadId, shadow,
      previousShadow, ownerClientId, containsRequestSetPatch)
    const parentThreadId = shadow.sideConversation ? shadow.parentThreadId : params.conversationId
    const currentKnown = codexActivityInventory.get(parentThreadId)
    const canonicalRunningWitness = codexDesktopActivityResolution?.codexDesktopCanonicalRunningWitness(
      shadow, currentKnown, containsCanonicalRunningProgress, codexDesktopRequestCorrelation({ id: currentKnown?.lastTurnId })) === true
    if (canonicalRunningWitness) {
      delete shadow.suppressUncorroboratedActive
      containsActivityPatch = true
    }
    const retainedOpenRequest = this.retainCausallyOpenWaitingRequests(params.conversationId, previousRequestState, shadow)
    if (waitingUnconfirmed || coverageReason && coverageReason !== previousShadow.requestCoverageReason) {
      this.scheduleWaitingEdgeRefresh(threadId, { preserveOwner: true })
    } else if (!coverageReason) this.cancelWaitingEdgeRefresh(threadId)
    shadow.revision = revision
    if (containsRequestSetPatch && !retainedOpenRequest) {
      shadow.requestSetRevision = codexNextLiveEvidenceSequence()
      shadow.requestSetComplete = !coverageReason
      shadow.requestSetAuthority = 'provider-live'
    }
    delete shadow.ownerDisconnectedAt
    const nextActivity = codexDesktopShadowActivity(shadow)
    const semanticActivityChanged = previousActivity?.status !== nextActivity?.status
      || JSON.stringify(previousActivity?.activeFlags || []) !== JSON.stringify(nextActivity?.activeFlags || [])
      || previousActivity?.planImplementationOnly !== nextActivity?.planImplementationOnly
    const activityObservedAt = containsActivityPatch && (semanticActivityChanged || canonicalRunningWitness) ? Date.now() : 0
    if (containsActivityPatch) {
      shadow.activityRevision = revision
      if (semanticActivityChanged || canonicalRunningWitness) {
        shadow.activityEvidence = 'activity-event'
        shadow.activityEventSequence = codexNextLiveEvidenceSequence()
        delete shadow.suppressUncorroboratedActive
      }
    }
    const requestClearSequence = this.recordRemovedWaitingRequests(
      params.conversationId,
      previousRequestState.requests,
      shadow.requests,
      shadow,
      activityObservedAt ? shadow.activityEventSequence : 0
    )
    this.recordRemovedRuntimeWaitingFlags(
      params.conversationId,
      previousRuntimeFlags,
      shadow.runtime?.activeFlags,
      shadow.requests,
      requestClearSequence || shadow.activityEventSequence,
      shadow
    )
    this.clearStaleWaitingAfterRuntimeResume(
      params.conversationId,
      previousRuntime,
      shadow.runtime,
      shadow.requests,
      shadow,
      previousRequestState.requests
    )
    const waitingState = this.attachWaitingState(params.conversationId, shadow)
    codexRememberDesktopRequestObservations(waitingState, shadow.requests)
    this.rememberRuntimeWaitingSequences(
      params.conversationId,
      shadow,
      previousRuntimeFlags,
      refreshRuntimeWaitingSequences
    )
    const runtimeEdge = codexReduceWaitingEdge({
      flags: shadow.runtime?.activeFlags,
      previousFlags: previousRuntimeFlags,
      previousWaitingSince: shadow.runtimeWaitingSince,
      evidenceAt: activityObservedAt
    })
    if (runtimeEdge.waitingSince) shadow.runtimeWaitingSince = runtimeEdge.waitingSince
    else delete shadow.runtimeWaitingSince
    const currentActivity = codexDesktopShadowActivity(shadow)
    const isActive = currentActivity?.status === 'active'
    const exactLiveActivityPatch = containsActivityPatch
      && isActive
      && (semanticActivityChanged || canonicalRunningWitness
        || codexDesktopActivityResolution?.codexDesktopHasResolvedCanonicalRun(shadow, requestClearSequence, currentActivity, currentKnown, codexDesktopRequestCorrelation({ id: currentKnown?.lastTurnId })))
      && shadow.activityEvidence === 'activity-event'
      && Number(shadow.activityEventSequence) > 0
    if (exactLiveActivityPatch && !coverageReason && !shadow.sideConversation && !currentActivity.activeFlags.length) {
      const evidenceThreadId = params.conversationId
      const known = codexActivityInventory.get(evidenceThreadId)
      if (known) {
        delete known.pendingCompletedPlanItem
        known.connectorPlanImplementationOnly = false
        this.openParentLiveEpoch(evidenceThreadId)
      }
    }
    const canonicalTurnChanged = previousShadow.currentCanonicalTurn?.turnRef !== shadow.currentCanonicalTurn?.turnRef
      || previousShadow.currentCanonicalTurn?.status !== shadow.currentCanonicalTurn?.status
    if (exactLiveActivityPatch || canonicalTurnChanged) shadow.statusReceivedAt = receivedAt
    if (exactLiveActivityPatch) {
      shadow.desktopActiveSince = activityObservedAt || Date.now()
    } else if (!isActive) {
      delete shadow.desktopActiveSince
    }
    if (containsReadStatePatch) this.unreadRecovery?.notificationAccepted(this, params.conversationId)
    const readStateOnly = containsReadStatePatch && !containsActivityPatch
      && !change.patches.some((patch) => ['turnHistory', 'turns', 'threadGoal', 'ephemeral', 'unconfirmedTurnSubmissions'].includes(patch.path?.[0]))
    this.noteStreamProfile(params.conversationId, ownerClientId, { version: protocolVersion, profile: decision.profile, available: true, trustedRevision: revision })
    recordCodexStreamSync(threadId, shadow, decision.kind, receivedAt, this, previousShadow)
    this.publishStreamHealth()
    if (this.sideShadows.has(params.conversationId)) {
      this.reconcileDesktopBranchTerminal(params.conversationId, shadow, previousShadow)
      this.publishSideShadow(params.conversationId, shadow, readStateOnly, wasActive && !isActive)
      if (exactLiveActivityPatch || (wasActive && !isActive)) {
        this.verifyUncorroboratedActiveSnapshot(params.conversationId, shadow, { restart: true })
      }
    }
    else if (codexActivityInventory.has(threadId)) this.publishShadow(threadId, shadow, readStateOnly, previousShadow)
    else if (exactLiveActivityPatch) this.holdUnregisteredStream(threadId, shadow)
    codexDesktopRequestProjection?.codexDesktopReconcileOwnerTarget?.(this, threadId)
  }

  holdUnregisteredStream(threadId, shadow) {
    if (this.liveMembershipReads.has(threadId)) return
    const turn = shadow.currentCanonicalTurn
    const turnStartedAt = codexTimestampMs(turn?.startedAt)
    recordCodexTaskSync(threadId, 'stream-held', {
      outcome: 'held', phase: turn?.status, turnStartedAt, streamRevision: shadow.revision
    })
    markCodexThreadTurnStatusDirty(threadId)
    if (this.liveMembershipReads.size >= 4 || turn?.status !== 'inProgress' || !turnStartedAt
      || !turn.turnRef || shadow.ephemeral === true || codexActivityInventory.has(threadId)
      || (shadow.canonicalLatestComplete !== true && shadow.activityEvidence !== 'activity-event')
      || codexDesktopShadowActivity(shadow)?.status !== 'active' || !codexInventoryMembershipEnabled()) {
      emitCodexActivityDelta([], true, 'urgent')
      return
    }
    void this.admitUnregisteredStream(threadId, turn)
  }

  async admitUnregisteredStream(threadId, turn) {
    const context = this.streamWriteContext(threadId)
    const domain = codexCausalDomain
    this.liveMembershipReads.add(threadId)
    const turnStartedAt = codexTimestampMs(turn.startedAt)
    const current = () => !this.closed && this.state === 'connected' && domain === codexCausalDomain
      && this.streamWriteCurrent(threadId, context) && codexInventoryMembershipEnabled()
      && !codexRetiredThreadIds.has(threadId)
    recordCodexTaskSync(threadId, 'inventory-targeted-read', { outcome: 'requested', turnStartedAt })
    let admitted = false
    try {
      const thread = await readCodexThreadMembershipRow(threadId, current)
      if (!thread || !current() || thread.threadSource !== 'user' || thread.parentThreadId || thread.forkedFromId
        || !codexThreadRolloutCandidate(thread)) return
      const registry = await readCodexNativeRegistry({ refresh: true })
      const shadow = this.shadows.get(threadId)
      const profile = this.streamProtocolFor(threadId)
      if (!current() || codexLocalArchiveRecoverySuppressions.has(threadId)
        || codexSideParentThreadId(threadId) || codexActivityInventory.has(threadId)
        || profile?.available !== true
        || profile.generation !== this.streamGeneration || profile.ownerClientId !== shadow?.ownerClientId
        || profile.trustedRevision !== shadow?.revision
        || shadow?.ephemeral === true || shadow?.currentCanonicalTurn?.turnRef !== turn.turnRef
        || shadow.currentCanonicalTurn.status !== 'inProgress' || codexDesktopShadowActivity(shadow)?.status !== 'active') return
      const native = codexThreadNativeProject(thread, registry)
      if (!native) return
      const known = registerCodexLiveThreadMembership(thread, registry, native.project, { shadow, turnStartedAt })
      if (!known) return
      codexActivitySourceFingerprint ||= registry.fingerprint
      this.inventory.add(threadId)
      admitted = true
      recordCodexTaskSync(threadId, 'inventory-admitted', { outcome: 'admitted', turnStartedAt })
      recordCodexTaskSync(threadId, 'stream-replayed', {
        outcome: 'replayed', phase: turn.status, turnStartedAt, streamRevision: shadow.revision
      })
      this.publishShadow(threadId, shadow, false, undefined, known.key)
    } catch {} finally {
      this.liveMembershipReads.delete(threadId)
      recordCodexTaskSync(threadId, 'inventory-targeted-read', { outcome: admitted ? 'admitted' : 'unavailable', turnStartedAt })
      if (!this.closed && domain === codexCausalDomain) emitCodexActivityDelta([], true, 'urgent')
    }
  }

  companionInteractionEvidenceForParent(parentThreadId) {
    return codexDesktopRequestProjection?.codexDesktopCompanionInteractionsForParent(
      this, parentThreadId, codexActivityInventory.get(parentThreadId),
      codexPrivateBranchRef, codexWaitingEvidenceVisible) || null
  }

  publishShadow(threadId, shadow, readStateOnly = false, previousShadow, verifiedRootKey) {
    const known = codexActivityInventory.get(threadId)
    const activity = honorHostExternalProjection(threadId, known, codexDesktopShadowActivity(shadow))
    if (!known || !activity) return
    codexRecordDesktopShadowInventoryBaseline(shadow, known)
    const previousStatus = known.status
    const desktopEvidence = shadow.activityEvidence === 'activity-event' ? 'activity-event' : 'initial-snapshot'
    const appServerShadow = shadow
    const desktopInactiveSupersedes = desktopEvidence === 'activity-event'
      && appServerShadow === shadow
      && activity.status !== 'active'
      && codexDesktopActivitySupersedesAppServer(known, [shadow])
    if (desktopInactiveSupersedes) codexClearAppServerLiveActive(known)
    this.reconcileDesktopBranchTerminal(threadId, shadow, previousShadow)
    const appServerActive = codexAppServerActiveDominates(known, [appServerShadow])
    known.status = appServerActive ? 'active' : activity.status
    known.activeFlags = appServerActive ? [...known.connectorActiveFlags] : activity.activeFlags
    known.planImplementationOnly = !appServerActive && activity.planImplementationOnly === true
    known.statusAuthority = appServerActive ? 'app-server-live' : 'desktop-live'
    known.activityEvidence = appServerActive ? 'activity-event' : desktopEvidence
    known.activityRevision = shadow.activityRevision
    if (known.status === 'active') {
      const sequence = appServerActive
        ? Number(known.appServerLiveSequence) || 0
        : Math.max(
            Number(shadow.activityEventSequence) || 0,
            codexInventorySnapshotLiveSequence(threadId, threadId, known, shadow)
          )
      if (sequence) known.activeEvidenceSequence = Math.max(Number(known.activeEvidenceSequence) || 0, sequence)
    }
    if (appServerActive && codexTimestampMs(known.connectorWaitingSince)) known.waitingSince = known.connectorWaitingSince
    else if (!appServerActive && activity.waitingSince) known.waitingSince = activity.waitingSince
    else delete known.waitingSince
    if (activity.desktopActiveSince) known.desktopActiveSince = activity.desktopActiveSince
    else delete known.desktopActiveSince
    let unreadIds = null
    try { unreadIds = readCodexDesktopUnreadIds() } catch {}
    const unread = codexDesktopUnreadObservation(this, known, threadId, shadow, unreadIds)
    known.hasUnreadTurn = unread.hasUnreadTurn
    known.unreadAuthority = unread.unreadAuthority
    this.emitParentActivity(threadId, previousStatus, readStateOnly, '', [], verifiedRootKey)
  }

  emitParentActivity(parentThreadId, previousStatus, readStateOnly = false, exitQueryThreadId = '', removedMemberKeys = [], verifiedRootKey) {
    const known = codexActivityInventory.get(parentThreadId)
    if (!known) return
    const priorStatus = previousStatus || known.status
    const own = honorHostExternalProjection(parentThreadId, known, codexDesktopShadowActivity(this.shadows.get(parentThreadId))) || {
      status: known.connectorStatus,
      activeFlags: [...known.connectorActiveFlags],
      ...(codexTimestampMs(known.connectorWaitingSince) ? { waitingSince: known.connectorWaitingSince } : {})
    }
    const childEntries = [...this.sideShadows.entries()].filter(([, shadow]) => shadow.parentThreadId === parentThreadId)
    const children = childEntries.map(([, shadow]) => shadow)
    const members = new Map(childEntries.map(([threadId, shadow]) => [threadId, codexDesktopShadowActivity(shadow)]))
    for (const [threadId, entry] of codexAppServerSideActivities) {
      if (codexAppServerSideActivity(parentThreadId, threadId) !== entry) continue
      const shadow = this.sideShadows.get(threadId)
      if (codexAppServerActiveDominates(entry, [shadow]) || !members.get(threadId)) members.set(threadId, entry)
    }
    const childActivities = [...members.values()].filter(Boolean)
    if (known.connectorPlanImplementationOnly === true) {
      childActivities.push({
        status: 'active',
        activeFlags: ['waitingOnUserInput'],
        planImplementationOnly: true,
        ...(codexTimestampMs(known.connectorWaitingSince) ? { waitingSince: known.connectorWaitingSince } : {})
      })
    }
    const evidenceShadows = [this.shadows.get(parentThreadId), ...children].filter(Boolean)
    const appServerShadow = this.shadows.get(parentThreadId)
    for (const shadow of evidenceShadows) codexRecordDesktopShadowInventoryBaseline(shadow, known)
    const desktopActivityEvent = evidenceShadows.some((shadow) => shadow.activityEvidence === 'activity-event')
    let appServerActive = codexAppServerActiveDominates(known, [appServerShadow])
    const desktopInactiveSupersedes = desktopActivityEvent
      && own.status !== 'active'
      && codexDesktopActivitySupersedesAppServer(known, [appServerShadow])
    if (desktopInactiveSupersedes) {
      codexClearAppServerLiveActive(known)
      appServerActive = false
    }
    const ownActivity = appServerActive ? {
      status: 'active', activeFlags: known.connectorActiveFlags || [],
      waitingSince: known.connectorWaitingSince, planImplementationOnly: known.connectorPlanImplementationOnly
    } : own
    const projection = codexResolveParentActivity(ownActivity, childActivities)
    const { status, activeFlags, waitingSince, desktopActiveSince } = projection
    known.status = status
    known.legacySideActive = [...members.values()].some((activity) => activity?.status === 'active')
    known.activeFlags = activeFlags
    known.planImplementationOnly = projection.planImplementationOnly === true
    known.statusAuthority = appServerActive ? 'app-server-live' : 'desktop-live'
    known.activityEvidence = appServerActive || evidenceShadows.some((shadow) => shadow.activityEvidence === 'activity-event')
      ? 'activity-event'
      : 'initial-snapshot'
    known.activityRevision = Math.max(0, ...evidenceShadows.map((shadow) => Number.isInteger(shadow.activityRevision) ? shadow.activityRevision : 0))
    if (known.status === 'active') {
      known.idleConfirmed = false
      const sequence = Math.max(
        appServerActive ? Number(known.appServerLiveSequence) || 0 : 0,
        codexInventorySnapshotLiveSequence(
          parentThreadId,
          parentThreadId,
          known,
          this.shadows.get(parentThreadId)
        ),
        ...evidenceShadows.map((shadow) => Number(shadow.activityEventSequence) || 0)
      )
      if (sequence) known.activeEvidenceSequence = Math.max(Number(known.activeEvidenceSequence) || 0, sequence)
    }
    if (waitingSince) known.waitingSince = waitingSince
    else delete known.waitingSince
    if (desktopActiveSince) known.desktopActiveSince = desktopActiveSince
    else delete known.desktopActiveSince
    const ownShadow = this.shadows.get(parentThreadId)
    let unreadIds = null
    try { unreadIds = readCodexDesktopUnreadIds() } catch {}
    const unread = codexDesktopAggregateUnread(
      this,
      known,
      parentThreadId,
      ownShadow,
      childEntries,
      unreadIds
    )
    known.hasUnreadTurn = unread.hasUnreadTurn
    known.unreadAuthority = unread.unreadAuthority
    const waitingLive = status === 'active'
      && (activeFlags.includes('waitingOnUserInput') || activeFlags.includes('waitingOnApproval'))
    emitCodexActivityDelta(
      [readStateOnly ? { ...known, readStateOnly: true } : known],
      false,
      'normal',
      [],
      { interactionEvidence: this.companionInteractionEvidenceForParent(parentThreadId), removedMemberKeys,
        ...(verifiedRootKey === known.key ? {
          targetedMembership: { parents: new Map([[verifiedRootKey, '']]), replacements: new Map() },
          relationCoverage: new Map([[verifiedRootKey, false]])
        } : {}) }
    )
    if (status === 'active') {
      if (!waitingLive && (known.lastTurnStatus === 'completed'
        || priorStatus !== 'active' && known.lastTurnStatus !== 'inProgress')) {
        for (const [evidenceThreadId, shadow] of [
          [parentThreadId, this.shadows.get(parentThreadId)],
          ...childEntries
        ]) {
          this.verifyUncorroboratedActiveSnapshot(evidenceThreadId, shadow)
        }
      } else if (waitingLive) {
        this.cancelLatestTurnRefresh(parentThreadId)
      }
    } else if (priorStatus === 'active') {
      const cachedCompleted = codexApplyCachedCompletedTurnEvidence(known, parentThreadId)
      const terminal = codexReadPrivateBranchTerminal(parentThreadId, parentThreadId)
      const confirmedCompletion = terminal?.lastTurnStatus === 'completed'
        && codexIsConfirmedTurnEvidence(terminal.lastTurnEvidence)
      if (cachedCompleted || confirmedCompletion) this.publishTargetedCompletion(known, parentThreadId,
        cachedCompleted ? codexThreadTurnStatusCache.get(parentThreadId)?.turn : {
          status: terminal.lastTurnStatus, startedAt: terminal.turnStartedAt, completedAt: terminal.terminalAt
        }, cachedCompleted ? 'targeted-after-exit' : terminal.lastTurnEvidence)
      else this.scheduleLatestTurnRefresh(parentThreadId, {
        queryThreadId: validCodexThreadId(exitQueryThreadId) ? exitQueryThreadId : parentThreadId
      })
    }
  }

  publishSideShadow(threadId, shadow, readStateOnly = false, exitedActive = false) {
    if (!shadow?.parentThreadId || !this.sideShadows.has(threadId)) return
    const live = codexAppServerSideActivity(shadow.parentThreadId, threadId)
    if (live?.appServerLiveActive && shadow.activityEvidence === 'activity-event'
      && codexDesktopShadowActivity(shadow)?.status !== 'active'
      && codexDesktopActivitySupersedesAppServer(live, [shadow])) codexAppServerSideActivities.delete(threadId)
    this.emitParentActivity(shadow.parentThreadId, undefined, readStateOnly, exitedActive ? threadId : '')
  }

  handleReadState(params, ownerClientId, version) {
    const decision = codexDesktopShadow?.codexDesktopReadNotificationDecision?.(params, version)
    recordCompanionDiagnosticEvent({ level: decision?.accepted ? 'debug' : 'info',
      scope: 'task-evidence', event: 'desktop-read-notification', outcome: decision?.accepted ? 'received' : 'rejected',
      provider: 'codex', taskRef: validCodexThreadId(params?.conversationId) ? params.conversationId : '',
      details: { reason: decision?.reason || 'read-module-unavailable', version: Number.isSafeInteger(version) ? version : 0,
        bindingKnown: Boolean(decision?.binding), unread: decision?.accepted ? params.hasUnreadTurn : undefined } })
    const threadId = validCodexThreadId(params?.conversationId) ? params.conversationId : ''
    if (!decision?.accepted) {
      if (threadId && params?.hasUnreadTurn === false && decision?.reason === 'version-unsupported'
        && codexhostDiscovery?.isExternalThreadId?.(threadId) !== true) this.requestGuardedUnreadReread(threadId)
      return
    }
    const binding = decision.binding
    const bound = this.readStateBinding
    const completion = codexDesktopCompletionEvidence(threadId)
    const currentCompletion = completion?.instance || ''
    const previousRead = this.liveUnread.get(threadId)
    const { codexDesktopFalsyReadAction } = require('./codex/desktop-unread-evidence.cjs')
    const readAction = codexDesktopFalsyReadAction({
      hasUnreadTurn: params.hasUnreadTurn,
      version,
      binding: !bound || binding?.identityKey === bound.identityKey && binding?.executionHostKey === bound.executionHostKey
        ? binding : null,
      eventTurn: codexDesktopRequestCorrelation({ id: params.turnId }),
      currentTurn: completion?.turnRef,
      eventRevision: params.readStateRevision ?? params.revision,
      currentRevision: previousRead?.completionRef === currentCompletion ? previousRead?.readRevision : undefined,
      currentCompletion
    })
    const openVerdict = params.hasUnreadTurn === false && readAction === 'apply'
      ? codexDesktopOpenObservation?.nativeRead(threadId, binding)
      : true
    if (readAction === 'reread' || openVerdict === 'reread' || openVerdict === false) {
      this.requestGuardedUnreadReread(threadId)
      return
    }
    const readRevision = params.readStateRevision ?? params.revision
    const readRevisionField = currentCompletion && (typeof readRevision === 'string' || Number.isSafeInteger(readRevision))
      ? { readRevision, completionRef: currentCompletion } : {}
    const bindingChanged = decision.binding && this.unreadRecovery?.bindingChanged(this, decision.binding)
    this.unreadRecovery?.notificationAccepted(this, params.conversationId)
    const known = codexActivityInventory.get(params.conversationId)
    const ownShadow = this.shadows.get(params.conversationId)
    const sideShadow = this.sideShadows.get(params.conversationId)
    const sideParent = sideShadow?.parentThreadId || codexSideParentThreadId(params.conversationId)
    if (!known && !ownShadow && !sideParent) {
      if (bindingChanged) this.refreshPersistedUnread(true)
      codexWakeNativeSideRecovery()
      return
    }
    if (sideParent) {
      const turnRef = codexDesktopRequestCorrelation({ id: params.turnId })
      const currentTurnRef = sideShadow?.currentCanonicalTurn?.turnRef
        || codexDesktopRequestCorrelation({ id: codexThreadTurnStatusCache.get(params.conversationId)?.turn?.id })
      if (turnRef && currentTurnRef && turnRef !== currentTurnRef) {
        if (bindingChanged) this.refreshPersistedUnread(true)
        codexWakeNativeSideRecovery()
        return
      }
      if (sideShadow) sideShadow.hasUnreadTurn = params.hasUnreadTurn
      this.liveUnread.set(params.conversationId, {
        ownerClientId: typeof ownerClientId === 'string' && ownerClientId ? ownerClientId : 'desktop-live',
        hasUnreadTurn: params.hasUnreadTurn,
        unreadEvidence: 'event',
        readObservedAt: Date.now(),
        turnRef,
        ...readRevisionField
      })
      const attachedRead = codexInventorySideBranchEvidence.get(params.conversationId)?.attachedRead
      if (!turnRef && attachedRead && attachedRead.unread !== params.hasUnreadTurn) codexWakeNativeSideRecovery()
      if (bindingChanged) this.refreshPersistedUnread(true)
      this.emitParentActivity(sideParent, undefined, true)
      this.reconcileLateUnread(sideParent, params.hasUnreadTurn, params.conversationId)
      return
    }
    this.liveUnread.set(params.conversationId, {
      ownerClientId: typeof ownerClientId === 'string' && ownerClientId ? ownerClientId : 'desktop-live',
      hasUnreadTurn: params.hasUnreadTurn,
      unreadEvidence: 'event',
      ...readRevisionField
    })
    if (ownShadow) {
      ownShadow.hasUnreadTurn = params.hasUnreadTurn
      ownShadow.unreadEvidence = 'event'
    }
    if (!known) {
      if (bindingChanged) this.refreshPersistedUnread(true)
      return
    }
    known.hasUnreadTurn = codexDesktopOpenedReadAcknowledgements.has(params.conversationId)
      ? false
      : params.hasUnreadTurn
    known.unreadAuthority = 'desktop-live'
    if (bindingChanged) this.refreshPersistedUnread(true)
    emitCodexActivityDelta([{ ...known, readStateOnly: true }], false)
    this.reconcileLateUnread(params.conversationId, params.hasUnreadTurn, params.conversationId)
  }

  markThreadOpenedRead(parentThreadId, targetThreadId = parentThreadId) {
    if (!validCodexThreadId(parentThreadId)) return false
    const known = codexActivityInventory.get(parentThreadId)
    this.cancelCompletionUnreadRefresh(parentThreadId)
    const relatedThreadIds = new Set([parentThreadId])
    if (validCodexThreadId(targetThreadId)) relatedThreadIds.add(targetThreadId)
    for (const [threadId, shadow] of this.sideShadows) {
      if (shadow.parentThreadId === parentThreadId) relatedThreadIds.add(threadId)
    }
    for (const [threadId, relatedParentThreadId] of codexAllSideRelations()) {
      if (relatedParentThreadId === parentThreadId) relatedThreadIds.add(threadId)
    }
    for (const threadId of relatedThreadIds) {
      codexRememberDesktopOpenedRead(threadId, parentThreadId, known)
      this.liveUnread.set(threadId, {
        ownerClientId: 'eypc-open',
        hasUnreadTurn: false,
        unreadEvidence: 'event'
      })
      const shadow = this.shadows.get(threadId) || this.sideShadows.get(threadId)
      if (shadow) {
        shadow.hasUnreadTurn = false
        shadow.unreadEvidence = 'event'
      }
    }
    if (!known) return false
    this.emitParentActivity(parentThreadId, undefined, true)
    return true
  }

  reconcileLateUnread(threadId, hasUnreadTurn, queryThreadId = threadId, options = {}) {
    if (hasUnreadTurn !== true || !validCodexThreadId(threadId)) return
    const known = codexActivityInventory.get(threadId)
    if (!known) return
    const forceTerminalCheck = options.forceTerminalCheck === true
    if (known.status === 'active') {
      if (!forceTerminalCheck && known.lastTurnEvidence === 'turn-started') return
      const ownShadow = this.shadows.get(threadId)
      const inventorySnapshotLive = codexInventorySnapshotLiveSequence(
        threadId,
        threadId,
        known,
        ownShadow
      ) > 0
      // A real-time Turn/activity event is newer than a late unread signal.
      // A cold inventory+snapshot corroboration is only a restart baseline;
      // a later unread edge must re-check that branch instead of preserving
      // the baseline forever.
      if (!forceTerminalCheck && this.hasExactPositiveActivity(threadId) && !inventorySnapshotLive) return
      const waitingLive = Array.isArray(known.activeFlags)
        && known.activeFlags.some((flag) => flag === 'waitingOnUserInput' || flag === 'waitingOnApproval')
      if (!forceTerminalCheck
        && (waitingLive || known.lastTurnStatus === 'completed' && codexIsConfirmedTurnEvidence(known.lastTurnEvidence))) return
      if (known.lastTurnStatus === 'completed' && ownShadow?.activityEvidence === 'initial-snapshot') {
        this.verifyUncorroboratedActiveSnapshot(threadId, ownShadow, { restart: true })
      }
      else this.scheduleLatestTurnRefresh(threadId, {
        verifyStaleActive: true,
        forceQuery: forceTerminalCheck,
        queryThreadId,
        confirmCurrentTerminal: known.lastTurnStatus === 'completed',
        recheckInventorySnapshot: inventorySnapshotLive,
        restart: true
      })
      return
    }
    if (known.lastTurnStatus === 'completed') return
    this.scheduleLatestTurnRefresh(threadId)
  }

  follow(threadId, following, targetClientIds) {
    if (!this.inventory.has(threadId) && following) return false
    return this.followAny(threadId, following, targetClientIds)
  }

  followAny(threadId, following, targetClientIds) {
    if (!validCodexThreadId(threadId)) return false
    return this.sendBroadcast('thread-stream-following-changed', {
      hostId: 'local',
      conversationId: threadId,
      following: following === true
    }, targetClientIds)
  }

  followAll(following, targetClientIds) {
    if (this.state !== 'connected') return
    for (const threadId of this.inventory) {
      this.follow(threadId, following, targetClientIds)
      if (following) this.refreshSubscribedOwner(threadId)
    }
    this.followInventorySides(following, targetClientIds)
  }

  followInventorySides(following, targetClientIds, previous) {
    if (this.state !== 'connected') return
    for (const [threadId, parentThreadId] of codexAllSideRelations()) {
      if (!this.inventory.has(parentThreadId)) continue
      const unresolved = !this.sideShadows.has(threadId)
      if (!previous || unresolved && (!previous.has(parentThreadId) || !this.sideRecoveryPending.has(threadId))) {
        if (following && unresolved) this.sideRecoveryPending.add(threadId)
        this.followAny(threadId, following, targetClientIds)
      }
      if (following) this.refreshSubscribedOwner(threadId, parentThreadId)
    }
  }

  ownerEvidenceFor(threadId, parentId) {
    const known = codexActivityInventory.get(parentId)
    if (!known || (codexSideParentThreadId(threadId) || this.parentThreadIdFor(threadId)) !== parentId) return null
    const terminal = codexReadPrivateBranchTerminal(parentId, threadId)
    const openRollout = codexRolloutDecisionTrackers.get(threadId)?.externalOpen === true
    if (threadId === parentId) return { known, terminal, openRollout }
    const live = codexAppServerSideActivity(parentId, threadId)
    const inventory = codexInventorySideBranchEvidence.get(threadId)
    const member = live ? { ...inventory, ...live, turnId: live.turn?.id,
      turnStartedAt: live.lastTurnStartedAt, lastTurnStatus: live.turn?.status } : inventory
    return { known, terminal, openRollout, member: member?.parentThreadId === parentId ? member : null,
      machine: codexSubagentDiscovery?.codexIsMachineRunThread?.(threadId) === true,
      appServerSide: live, liveTurn: live?.turn }
  }

  refreshSubscribedOwner(threadId, parentId = threadId) {
    return codexDesktopRequestProjection?.codexDesktopRefreshInventoryOwner?.(this, threadId, undefined, parentId)
  }

  resubscribe(threadId) {
    // Instrumented because the error memory guarding this path counts
    // resubscribe activity to tell stream-continuity failure apart from real
    // task deletion — and an unlogged path makes "no events" prove nothing.
    recordCompanionDiagnosticEvent({
      level: 'info',
      scope: 'task-recovery',
      event: 'desktop-resubscribe',
      outcome: 'shadow-rebuilt',
      provider: 'codex',
      taskRef: threadId,
      details: { inventorySize: this.inventory.size }
    })
    const mainShadow = this.shadows.get(threadId)
    const sideShadow = this.sideShadows.get(threadId)
    const stickyShadow = mainShadow || sideShadow
    const preserveWaiting = codexDesktopHasStickyPendingRequest(stickyShadow)
    if (preserveWaiting) {
      const parentThreadId = sideShadow?.parentThreadId || threadId
      this.markOwnerDisconnected(stickyShadow, codexActivityInventory.get(parentThreadId))
    } else {
      this.shadows.delete(threadId)
      this.sideShadows.delete(threadId)
    }
    this.liveUnread.delete(threadId)
    this.refreshPersistedUnread(false)
    if (sideShadow?.parentThreadId) this.emitParentActivity(sideShadow.parentThreadId)
    else if (preserveWaiting) this.publishShadow(threadId, mainShadow)
    else this.restoreConnectorAuthority(threadId)
    this.followAny(threadId, false)
    this.followAny(threadId, true)
  }

  markOwnerDisconnected(shadow, known) {
    if (!shadow) return
    shadow.executionSettings = null
    codexRecordDesktopShadowInventoryBaseline(shadow, known)
    shadow.ownerDisconnectedAt = Date.now()
  }

  clearOrphanedPending(parentThreadId) {
    if (!validCodexThreadId(parentThreadId)) return false
    let changed = false
    const ownShadow = this.shadows.get(parentThreadId)
    if (ownShadow?.ownerDisconnectedAt) {
      this.shadows.delete(parentThreadId)
      changed = true
    }
    for (const [threadId, shadow] of this.sideShadows) {
      if (shadow.parentThreadId !== parentThreadId || !shadow.ownerDisconnectedAt) continue
      this.sideShadows.delete(threadId)
      this.sideRecoveryPending.delete(threadId)
      changed = true
    }
    if (!changed) return false
    const known = codexActivityInventory.get(parentThreadId)
    if (known) {
      codexRestoreConnectorActivity(known)
      known.activityEvidence = 'connector'
    }
    return true
  }

  discardSupersededOrphanedPending() {
    for (const [threadId, shadow] of this.shadows) {
      const known = codexActivityInventory.get(threadId)
      if (!codexDesktopOrphanedPendingSuperseded(shadow, known)) continue
      this.shadows.delete(threadId)
    }
    for (const [threadId, shadow] of this.sideShadows) {
      const known = codexActivityInventory.get(shadow.parentThreadId)
      if (!codexDesktopOrphanedPendingSuperseded(shadow, known)) continue
      this.sideShadows.delete(threadId)
      this.sideRecoveryPending.delete(threadId)
    }
  }

  dropOwner(clientId) {
    const affected = new Set()
    const affectedParents = new Set()
    const retainedParents = new Set()
    for (const [threadId, shadow] of this.shadows) {
      if (shadow.ownerClientId !== clientId) continue
      const known = codexActivityInventory.get(threadId)
      if (codexDesktopHasStickyPendingRequest(shadow)) {
        this.markOwnerDisconnected(shadow, known)
        retainedParents.add(threadId)
        continue
      }
      this.shadows.delete(threadId)
      if (!known) continue
      codexRestoreConnectorActivity(known)
      affected.add(threadId)
    }
    for (const [threadId, shadow] of this.sideShadows) {
      if (shadow.ownerClientId !== clientId) continue
      const known = codexActivityInventory.get(shadow.parentThreadId)
      if (codexDesktopHasStickyPendingRequest(shadow)) {
        this.markOwnerDisconnected(shadow, known)
        if (shadow.parentThreadId) retainedParents.add(shadow.parentThreadId)
        continue
      }
      this.sideShadows.delete(threadId)
      if (shadow.parentThreadId) affectedParents.add(shadow.parentThreadId)
    }
    for (const [threadId, unread] of this.liveUnread) {
      if (unread.ownerClientId !== clientId) continue
      this.liveUnread.delete(threadId)
      affected.add(threadId)
    }
    for (const threadId of [...affected]) {
      const shadow = this.shadows.get(threadId)
      if (!shadow) continue
      this.publishShadow(threadId, shadow)
      affected.delete(threadId)
    }
    if (!affected.size && !affectedParents.size && !retainedParents.size) return
    this.refreshPersistedUnread(false)
    emitCodexActivityDelta([...affected].map((threadId) => codexActivityInventory.get(threadId)).filter(Boolean), false)
    for (const parentThreadId of new Set([...affectedParents, ...retainedParents])) this.emitParentActivity(parentThreadId)
  }

  restoreConnectorAuthority(threadId) {
    const known = codexActivityInventory.get(threadId)
    if (!known) return
    codexRestoreConnectorActivity(known)
    emitCodexActivityDelta([codexActivityPublicEntry(known)], false)
  }

  // The mirror signals a change. The subsequent inventory reads native sections.
  notePinMirror(line) {
    if (typeof line !== 'string') return
    if (this.pinMirrorLine === undefined) { this.pinMirrorLine = line; return }
    if (line === this.pinMirrorLine) return
    if (!requestCodexPinReconciliation('mirror-changed')) return
    this.pinMirrorLine = line
    runtimeDiagnostics.record({ level: 'info', scope: 'codex-pin-mirror', event: 'changed', outcome: 'reconciliation-requested' })
  }

  dropExactUnreadForPersistedRead(threadId) {
    const live = this.liveUnread.get(threadId)
    if (live?.ownerClientId === 'eypc-open' || codexhostDiscovery?.isExternalThreadId?.(threadId) === true) return
    if (live?.unreadEvidence === 'event' && live.hasUnreadTurn === true) this.liveUnread.delete(threadId)
    const shadow = this.shadows.get(threadId) || this.sideShadows.get(threadId)
    if (shadow?.unreadEvidence === 'event' && shadow.hasUnreadTurn === true) {
      delete shadow.hasUnreadTurn
      delete shadow.unreadEvidence
    }
  }

  dropStaleExactUnreadAgainstNativeSet(unreadIds) {
    if (!(unreadIds instanceof Set) || typeof this.unreadLine !== 'string') return
    const previousUnreadIds = new Set(this.unreadLine.split(','))
    for (const [threadId, live] of [...this.liveUnread]) {
      if (live?.unreadEvidence !== 'event' || live.hasUnreadTurn !== true) continue
      if (live.ownerClientId === 'eypc-open') continue
      if (codexhostDiscovery?.isExternalThreadId?.(threadId) === true) continue
      if (!previousUnreadIds.has(threadId) || unreadIds.has(threadId)) continue
      const previousCompletion = this.persistedUnreadCompletions.get(threadId)
      const currentCompletion = codexDesktopCompletedInstance(threadId)
      if (previousCompletion && currentCompletion && previousCompletion !== currentCompletion) continue
      this.dropExactUnreadForPersistedRead(threadId)
    }
  }

  notePersistedUnread(threadId, unread) {
    const changed = this.persistedUnread.get(threadId) !== unread
    if (unread) this.persistedUnreadCompletions.set(threadId, codexDesktopCompletedInstance(threadId))
    else this.persistedUnreadCompletions.delete(threadId)
    if (changed) this.persistedUnread.set(threadId, unread)
    return changed
  }

  requestGuardedUnreadReread(threadId) {
    if (!validCodexThreadId(threadId) || codexhostDiscovery?.isExternalThreadId?.(threadId) === true) return
    const completion = codexDesktopCompletedInstance(threadId)
    const generation = this.streamGeneration
    const binding = this.readStateBinding
    const { primary } = codexNativeStatePaths()
    if (!this.guardedUnreadRereads) this.guardedUnreadRereads = new Map()
    const previous = this.guardedUnreadRereads.get(threadId)
    if (previous && previous.completion === completion && previous.generation === generation
      && previous.binding === binding && previous.primary === primary) return
    const token = { completion, generation, binding, primary }
    this.guardedUnreadRereads.set(threadId, token)
    const still = () => this.guardedUnreadRereads?.get(threadId) === token && !this.closed
      && this.streamGeneration === generation && this.readStateBinding === binding
      && codexNativeStatePaths().primary === primary
      && codexDesktopCompletedInstance(threadId) === completion
    const finish = (refresh) => {
      try { if (refresh && still()) this.refreshPersistedUnread(true) } finally {
        if (this.guardedUnreadRereads.get(threadId) === token) this.guardedUnreadRereads.delete(threadId)
      }
    }
    const storage = codexDesktopOpenObservation?.unreadStorage
    const operation = storage?.refresh(primary, still)
    if (!operation) {
      queueMicrotask(() => finish(true))
      return
    }
    void operation.then((value) => {
      finish(Boolean(value) || !storage.snapshot(primary))
    })
  }

  captureOpenRead(threadId) {
    const parentThreadId = this.inventory.has(threadId) ? threadId : (codexSideParentThreadId(threadId) || '')
    const known = codexActivityInventory.get(parentThreadId)
    const child = Boolean(parentThreadId) && parentThreadId !== threadId
    const shadow = child ? this.sideShadows.get(threadId) : this.shadows.get(threadId)
    const binding = this.readStateBinding
    const completion = codexDesktopCompletedInstance(threadId)
    const checkpoint = companionTaskKernel?.getActivityCheckpoint?.(known?.key)
    if (!known || !parentThreadId || !binding || !completion
      || (!child && checkpoint?.phase && checkpoint.phase !== 'completed')
      || codexhostDiscovery?.isExternalThreadId?.(threadId) === true
      || !this.inventory.has(parentThreadId)
      || codexDesktopUnreadObservation(this, known, threadId, shadow).hasUnreadTurn !== true) return null
    const generation = this.streamGeneration
    const connected = this.state === 'connected'
    const stream = connected ? this.streamWriteContext(threadId) : null
    const transportCurrent = () => codexDesktopBridge === this && !this.closed && this.streamGeneration === generation
      && this.readStateBinding === binding && (this.state === 'connected') === connected
      && (!stream || this.streamWriteCurrent(threadId, stream))
    const current = () => {
      const activity = companionTaskKernel?.getActivityCheckpoint?.(known.key)
      return transportCurrent()
        && this.inventory.has(parentThreadId) && codexActivityInventory.get(parentThreadId)?.key === known.key
        && (child || !activity || activity.phase === 'completed')
        && (child || !checkpoint || activity?.causalKey === checkpoint.causalKey)
        && codexDesktopCompletedInstance(threadId) === completion
    }
    const acceptsLive = (observed) => connected && transportCurrent()
      && (!observed || observed.identityKey === binding.identityKey && observed.executionHostKey === binding.executionHostKey)
    const canReadPersisted = !connected && this.persistedUnread.get(threadId) === true
      && this.persistedUnreadCompletions.get(threadId) === completion
    const { primary } = codexNativeStatePaths()
    const readPersisted = !canReadPersisted ? undefined : async (pending) => {
      const readCurrent = () => pending() && current() && codexNativeStatePaths().primary === primary
      const unreadIds = await codexDesktopOpenObservation?.readBoundUnread(primary, binding, readCurrent)
      if (!readCurrent()) return 'scope-changed'
      if (!unreadIds) return 'bound-state-unavailable'
      if (unreadIds.has(threadId)) return 'still-unread'
      this.dropExactUnreadForPersistedRead(threadId)
      this.notePersistedUnread(threadId, false)
      if (child) {
        if (!current()) return 'scope-changed'
        this.emitParentActivity(parentThreadId, undefined, true)
        return 'read'
      }
      const latest = codexActivityInventory.get(threadId)
      codexDesktopShadow?.codexApplyNativeConnectorUnread(latest, threadId, unreadIds)
      const children = [...codexAllSideRelations()].filter(([, parent]) => parent === threadId)
        .map(([child]) => [child, this.sideShadows.get(child)])
      const observation = codexDesktopAggregateUnread(this, latest, threadId, this.shadows.get(threadId), children)
      latest.hasUnreadTurn = observation.hasUnreadTurn
      latest.unreadAuthority = observation.unreadAuthority
      emitCodexActivityDelta([{ ...latest, readStateOnly: true }], false)
      return 'read'
    }
    return { current, acceptsLive, readPersisted }
  }

  refreshPersistedUnread(emit = true, inventorySample = null) {
    let unreadIds = inventorySample?.unreadIds || null
    if (!inventorySample) {
      try { unreadIds = readCodexDesktopUnreadIds() } catch (error) { this.unreadRecovery?.persistenceFailed(this, error, emit) }
    }
    if (unreadIds) {
      const unreadLine = typeof unreadIds.unreadLine === 'string'
        ? unreadIds.unreadLine
        : [...unreadIds].sort().join(',')
      const unreadSetChanged = this.unreadLine !== undefined && unreadLine !== this.unreadLine
      if (unreadSetChanged) this.dropStaleExactUnreadAgainstNativeSet(unreadIds)
      this.unreadLine = unreadLine
    }
    const changed = []
    const needsTurnRead = (threadId) => this.persistedUnread.has(threadId)
      || inventorySample?.turnsRead.has(threadId) !== true
    for (const threadId of this.inventory) {
      const known = codexActivityInventory.get(threadId)
      if (!known) continue
      const shadow = this.shadows.get(threadId)
      const nativeUnread = codexDesktopShadow?.codexApplyNativeConnectorUnread(known, threadId, unreadIds) || { applied: false, hasUnreadTurn: false }
      const connectorHasUnreadTurn = nativeUnread.applied
        ? nativeUnread.hasUnreadTurn
        : known.connectorHasUnreadTurn === true
      let persistedBecameTrueQuery = Boolean(unreadIds)
        && this.persistedUnread.get(threadId) !== true && needsTurnRead(threadId)
        && connectorHasUnreadTurn
        ? threadId
        : ''
      let memberUnreadChanged = false
      if (nativeUnread.applied) {
        memberUnreadChanged = this.notePersistedUnread(threadId, connectorHasUnreadTurn)
        if (memberUnreadChanged) recordCodexTaskSync(threadId, 'native-unread', {
          outcome: connectorHasUnreadTurn ? 'unread' : 'read', turnStartedAt: codexTimestampMs(known.lastTurnStartedAt)
        })
      }
      const childEntries = [...this.sideShadows.entries()]
        .filter(([, sideShadow]) => sideShadow.parentThreadId === threadId)
      for (const [childThreadId, parentThreadId] of codexInventorySideRelations) {
        if (parentThreadId === threadId && !childEntries.some(([candidate]) => candidate === childThreadId)) {
          childEntries.push([childThreadId, null])
        }
      }
      if (unreadIds) {
        for (const [childThreadId] of childEntries) {
          const childHasUnreadTurn = unreadIds.has(childThreadId)
          if (!persistedBecameTrueQuery
            && this.persistedUnread.get(childThreadId) !== true && needsTurnRead(childThreadId)
            && childHasUnreadTurn) persistedBecameTrueQuery = childThreadId
          if (this.notePersistedUnread(childThreadId, childHasUnreadTurn)) {
            memberUnreadChanged = true
            recordCodexTaskSync(threadId, 'native-unread', {
              outcome: childHasUnreadTurn ? 'unread' : 'read',
              turnStartedAt: codexTimestampMs(codexThreadTurnStatusCache.get(childThreadId)?.turn?.startedAt)
            }, childThreadId)
          }
        }
      }
      const observation = codexDesktopAggregateUnread(
        this,
        known,
        threadId,
        shadow,
        childEntries,
        unreadIds
      )
      if (known.hasUnreadTurn === observation.hasUnreadTurn && known.unreadAuthority === observation.unreadAuthority) {
        if (memberUnreadChanged) changed.push(codexActivityPublicEntry({ ...known, readStateOnly: true }))
        if (persistedBecameTrueQuery) this.reconcileLateUnread(threadId, true, persistedBecameTrueQuery, { forceTerminalCheck: true })
        continue
      }
      known.hasUnreadTurn = observation.hasUnreadTurn
      known.unreadAuthority = observation.unreadAuthority
      changed.push(codexActivityPublicEntry({ ...known, readStateOnly: true }))
      if (persistedBecameTrueQuery || inventorySample?.turnsRead.has(threadId) !== true) {
        this.reconcileLateUnread(threadId, observation.hasUnreadTurn, persistedBecameTrueQuery || threadId, {
          forceTerminalCheck: Boolean(persistedBecameTrueQuery)
        })
      }
    }
    if (emit && changed.length) emitCodexActivityDelta(changed, false)
  }

  refreshPersistedUnreadFromStorage(primary) {
    if (this.unreadStateRead) {
      this.unreadStateRead.pending = true
      return
    }
    const request = { pending: false }
    const scopeCurrent = codexDesktopUnreadReadGuard(primary)
    const readCurrent = () => !request.pending && scopeCurrent()
    const storage = codexDesktopOpenObservation?.unreadStorage
    const operation = storage?.refresh(primary, readCurrent)
    if (!operation) {
      this.refreshPersistedUnread(true)
      return
    }
    this.unreadStateRead = request
    void operation.then((value) => {
      if (this.unreadStateRead !== request) return
      this.unreadStateRead = null
      if (this.closed || this.unreadStateWatchPath !== primary || primary !== codexNativeStatePaths().primary) return
      const superseded = !value && Boolean(storage.snapshot(primary))
      if (!readCurrent() || superseded) this.refreshPersistedUnreadFromStorage(primary)
      else this.refreshPersistedUnread(true)
    })
  }

  ensureUnreadStateWatcher() {
    if (!this.inventory.size || this.closed) return
    const { primary } = codexNativeStatePaths()
    if (this.unreadStateWatchPath && this.unreadStateWatchPath !== primary) this.closeUnreadStateWatcher()
    const initial = this.unreadStateWatchPath !== primary
    this.unreadStateWatchPath = primary
    const sources = codexDesktopOpenObservation?.unreadStorage?.watchPaths(primary) || [primary]
    for (const source of sources) {
      if (this.unreadStateStatWatchPaths.has(source) || typeof fs.watchFile !== 'function') continue
      try {
        fs.watchFile(source, {
          persistent: false,
          interval: CODEX_NATIVE_STATE_RECOVERY_INTERVAL_MS
        }, () => {
          if (this.closed || !this.inventory.size || this.unreadStateWatchPath !== primary) return
          this.refreshPersistedUnreadFromStorage(primary)
          if (!this.unreadStateWatcher) {
            this.unreadStateWatcherRetryAvailable = true
            this.ensureUnreadStateDirectoryWatcher(primary)
          }
        })
        this.unreadStateStatWatchPaths.add(source)
        runtimeDiagnostics.record({
          level: 'debug',
          scope: 'codex-unread-watcher',
          event: 'stat-recovery',
          outcome: 'installed',
          count: CODEX_NATIVE_STATE_RECOVERY_INTERVAL_MS
        })
      } catch {
        runtimeDiagnostics.record({
          level: 'error',
          scope: 'codex-unread-watcher',
          event: 'stat-recovery',
          outcome: 'failed',
          code: 'watch-file-install-failed'
        })
      }
    }
    this.ensureUnreadStateDirectoryWatcher(primary)
    if (initial && codexDesktopOpenObservation?.unreadStorage?.snapshot(primary) === null) {
      this.refreshPersistedUnreadFromStorage(primary)
    }
  }

  ensureUnreadStateDirectoryWatcher(primary = this.unreadStateWatchPath) {
    if (this.unreadStateWatcher || !this.inventory.size || this.closed
      || !primary || typeof fs.watch !== 'function') return
    try {
      const sources = codexDesktopOpenObservation?.unreadStorage?.watchPaths(primary) || [primary]
      const names = new Set(sources.map(source => path.basename(source)))
      this.unreadStateWatcher = fs.watch(path.dirname(primary), { persistent: false }, (_event, filename) => {
        if (filename && !names.has(String(filename))) return
        this.unreadStateWatcherRetryAvailable = true
        if (!this.closed && this.unreadStateWatchPath === primary) this.refreshPersistedUnreadFromStorage(primary)
      })
      this.unreadStateWatcher.unref?.()
      const watcher = this.unreadStateWatcher
      watcher.on?.('error', () => {
        if (this.unreadStateWatcher !== watcher) return
        try { watcher.close() } catch {}
        this.unreadStateWatcher = null
        runtimeDiagnostics.record({
          level: 'error',
          scope: 'codex-unread-watcher',
          event: 'directory-watch',
          outcome: 'failed',
          code: 'watch-error'
        })
        if (!this.unreadStateWatcherRetryAvailable) return
        this.unreadStateWatcherRetryAvailable = false
        queueMicrotask(() => {
          if (!this.closed && this.inventory.size && !this.unreadStateWatcher) {
            this.ensureUnreadStateDirectoryWatcher(primary)
          }
        })
      })
    } catch {
      this.unreadStateWatcher = null
      runtimeDiagnostics.record({
        level: 'error',
        scope: 'codex-unread-watcher',
        event: 'directory-watch',
        outcome: 'failed',
        code: 'watch-install-failed'
      })
    }
  }

  closeUnreadStateWatcher() {
    this.unreadRecovery?.clear(this)
    try { this.unreadStateWatcher?.close() } catch {}
    this.unreadStateWatcher = null
    if (typeof fs.unwatchFile === 'function') {
      for (const source of this.unreadStateStatWatchPaths) {
        try { fs.unwatchFile(source) } catch {}
      }
    }
    this.unreadStateStatWatchPaths.clear()
    this.unreadStateRead = null
    this.unreadStateWatchPath = ''
    this.pinMirrorLine = undefined
    this.unreadLine = undefined
    this.unreadStateWatcherRetryAvailable = true
  }

  resetLiveAuthority() {
    this.clearStreamProtocols()
    this.unreadRecovery?.clear(this, process.platform === 'win32')
    this.clearLatestTurnRefreshes()
    this.clearWaitingEdgeRefreshes()
    const retainedParents = new Set()
    const readTargets = new Set(codexThreadTurnStatusDirty.keys())
    for (const [threadId, shadow] of this.shadows) {
      const known = codexActivityInventory.get(threadId)
      if (codexDesktopShadowActivity(shadow)?.status === 'active') readTargets.add(threadId)
      if (codexDesktopHasStickyPendingRequest(shadow)) {
        this.markOwnerDisconnected(shadow, known)
        retainedParents.add(threadId)
      } else {
        this.shadows.delete(threadId)
        this.forgetStreamProtocol(threadId)
      }
    }
    for (const [threadId, shadow] of this.sideShadows) {
      const known = codexActivityInventory.get(shadow.parentThreadId)
      if (codexDesktopShadowActivity(shadow)?.status === 'active') readTargets.add(threadId)
      if (codexDesktopHasStickyPendingRequest(shadow)) {
        this.markOwnerDisconnected(shadow, known)
        if (shadow.parentThreadId) retainedParents.add(shadow.parentThreadId)
      } else {
        this.sideShadows.delete(threadId)
        this.forgetStreamProtocol(threadId)
      }
    }
    this.sideRecoveryPending.clear()
    this.liveUnread.clear()
    const changed = []
    for (const threadId of this.inventory) {
      const known = codexActivityInventory.get(threadId)
      if (!known) continue
      if (retainedParents.has(threadId)) continue
      codexRestoreConnectorActivity(known)
      changed.push(known)
    }
    this.refreshPersistedUnread(false)
    emitCodexActivityDelta(changed, false)
    for (const parentThreadId of retainedParents) this.emitParentActivity(parentThreadId)
    for (const threadId of readTargets) queueCodexTargetedInventoryRead(threadId)
  }

  updateInventory(threadIds, options = {}) {
    const next = new Set([...threadIds].filter(validCodexThreadId))
    const previous = this.inventory
    if (this.state === 'connected') {
      for (const threadId of previous) {
        if (next.has(threadId)) continue
        this.follow(threadId, false)
        codexDesktopRequestProjection?.codexDesktopReconcileOwnerTarget?.(this, threadId, true)
      }
    }
    for (const [threadId, shadow] of this.shadows) {
      if (next.has(threadId)) continue
      const pendingLiveRegistration = !previous.has(threadId)
        && codexDesktopShadowActivity(shadow)?.status === 'active'
      if (!pendingLiveRegistration) {
        this.shadows.delete(threadId)
        this.forgetStreamProtocol(threadId)
      }
    }
    for (const threadId of this.liveUnread.keys()) if (!next.has(threadId)) this.liveUnread.delete(threadId)
    for (const threadId of this.persistedUnread.keys()) {
      const sideParentThreadId = codexSideParentThreadId(threadId)
      if (!next.has(threadId) && !(sideParentThreadId && next.has(sideParentThreadId))) {
        this.persistedUnread.delete(threadId)
      }
    }
    for (const threadId of this.persistedUnreadCompletions.keys()) {
      if (!this.persistedUnread.has(threadId)) this.persistedUnreadCompletions.delete(threadId)
    }
    for (const [refreshKey, refresh] of [...this.turnRefreshes]) {
      if (!next.has(refresh.parentThreadId)) this.cancelLatestTurnRefreshByKey(refreshKey)
    }
    for (const threadId of [...this.waitingEdgeRefreshes.keys()]) {
      const sideParentThreadId = this.sideShadows.get(threadId)?.parentThreadId
      if (!next.has(threadId) && !(sideParentThreadId && next.has(sideParentThreadId))) {
        this.cancelWaitingEdgeRefresh(threadId)
      }
    }
    for (const threadId of this.unreadRefreshes.keys()) if (!next.has(threadId)) this.cancelCompletionUnreadRefresh(threadId)
    for (const [threadId, shadow] of this.sideShadows) {
      if (next.has(shadow.parentThreadId)) continue
      this.sideShadows.delete(threadId)
      this.forgetStreamProtocol(threadId)
      this.sideRecoveryPending.delete(threadId)
      if (this.state === 'connected') this.followAny(threadId, false)
    }
    if (options.preserveSideRelations !== true) {
      for (const [threadId, parentThreadId] of codexAllSideRelations()) {
        if (next.has(parentThreadId)) continue
        if (this.state === 'connected') this.followAny(threadId, false)
        this.sideRecoveryPending.delete(threadId)
        this.persistedUnread.delete(threadId)
        if (codexDesktopSideRelations.has(threadId)) codexForgetDesktopSideRelation(threadId)
        if (codexInventorySideRelations.has(threadId)) codexForgetInventorySideRelation(threadId)
      }
      for (const threadId of [...this.waitingStates.keys()]) {
        const parentThreadId = this.sideShadows.get(threadId)?.parentThreadId
          || codexSideParentThreadId(threadId)
        if (!next.has(threadId) && !(parentThreadId && next.has(parentThreadId))) {
          this.waitingStates.delete(threadId)
        }
      }
    }
    this.inventory = next
    for (const threadId of next) {
      if (!previous.has(threadId)) {
        recordCodexTaskSync(threadId, 'inventory-admitted', { outcome: 'admitted',
          turnStartedAt: codexTimestampMs(codexActivityInventory.get(threadId)?.lastTurnStartedAt) })
        if (this.state === 'connected') this.follow(threadId, true)
      }
      if (this.state === 'connected') this.refreshSubscribedOwner(threadId)
    }
    this.discardSupersededOrphanedPending()
    this.refreshPersistedUnread(false, options.unreadSample)
    if (next.size) this.ensureUnreadStateWatcher()
    else this.closeUnreadStateWatcher()
    this.ensure()
    for (const [threadId, shadow] of this.shadows) {
      if (next.has(threadId)) {
        if (!previous.has(threadId)) recordCodexTaskSync(threadId, 'stream-replayed', {
          outcome: 'replayed', phase: shadow.currentCanonicalTurn?.status,
          streamRevision: shadow.revision, turnStartedAt: codexTimestampMs(shadow.currentCanonicalTurn?.startedAt)
        })
        codexDesktopRequestProjection?.codexDesktopRefreshPendingOwner?.(this, threadId, codexActivityInventory.get(threadId))
        this.publishShadow(threadId, shadow)
        this.verifyUncorroboratedActiveSnapshot(threadId, shadow)
      }
    }
    const sideParents = new Set()
    for (const [threadId, shadow] of this.sideShadows) {
      if (!next.has(shadow.parentThreadId)) continue
      codexDesktopRequestProjection?.codexDesktopRefreshPendingOwner?.(this, threadId, codexActivityInventory.get(shadow.parentThreadId))
      sideParents.add(shadow.parentThreadId)
      if (!previous.has(shadow.parentThreadId) && shadow.ephemeral === false) this.reconcileDesktopBranchTerminal(threadId, shadow)
      this.verifyUncorroboratedActiveSnapshot(threadId, shadow)
    }
    for (const parentThreadId of sideParents) this.emitParentActivity(parentThreadId)
    this.followInventorySides(true, undefined, previous)
  }

  activityForThread(threadId) {
    if (this.state !== 'connected') return null
    const shadow = this.shadows.get(threadId)
    return shadow ? codexDesktopShadowActivity(shadow) : null
  }

  parentThreadIdFor(threadId) {
    if (!validCodexThreadId(threadId)) return ''
    const parentThreadId = this.sideShadows.get(threadId)?.parentThreadId
      || codexSideParentThreadId(threadId)
      || threadId
    return validCodexThreadId(parentThreadId) ? parentThreadId : threadId
  }

  notifyThreadArchived(threadId, cwd) {
    if (this.state === 'incompatible') return Promise.resolve('incompatible')
    if (this.state === 'not-running') return Promise.resolve('not-running')
    if (this.state !== 'connected' || !this.socket?.writable) return Promise.resolve('failed')
    return new Promise((resolve) => {
      let settled = false
      const finish = (value) => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        resolve(value)
      }
      const timeout = setTimeout(() => finish('failed'), 1_000)
      const sent = this.sendBroadcast('thread-archived', {
        hostId: 'local',
        conversationId: threadId,
        cwd: typeof cwd === 'string' ? cwd : ''
      }, undefined, () => finish('dispatched'))
      if (!sent) finish('failed')
    })
  }

  failConnection(state) {
    if (this.state === 'connected') {
      codexDesktopTaskTurn?.clear()
      this.resetLiveAuthority()
    }
    this.setState(state)
    try { this.socket?.destroy() } catch {}
  }

  handleClose(socket) {
    if (this.socket !== socket) return
    const wasConnected = this.state === 'connected'
    if (this.initializeTimer) clearTimeout(this.initializeTimer)
    this.initializeTimer = null
    this.socket = null
    this.frames?.reset()
    this.clientId = 'initializing-client'
    if (this.closed) return
    if (wasConnected) {
      codexDesktopTaskTurn?.clear()
      this.resetLiveAuthority()
    }
    if (this.state !== 'incompatible') {
      if (wasConnected) this.setState('failed')
      void this.reconnectAfterUnavailable(['ENOENT', 'ECONNREFUSED'].includes(this.lastSocketError))
    }
  }

  dispose() {
    codexDesktopTaskTurn?.clear()
    this.closed = true
    this.endpointCheck = null
    this.clearLatestTurnRefreshes()
    this.clearWaitingEdgeRefreshes()
    this.closeUnreadStateWatcher()
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    if (this.initializeTimer) clearTimeout(this.initializeTimer)
    this.reconnectTimer = null
    this.initializeTimer = null
    if (this.state === 'connected') this.followAll(false)
    try { this.socket?.destroy() } catch {}
    this.socket = null
    this.shadows.clear()
    this.sideShadows.clear()
    this.sideRecoveryPending.clear()
    this.liveUnread.clear()
    this.persistedUnread.clear()
    this.persistedUnreadCompletions.clear()
    this.waitingStates.clear()
    this.state = 'not-checked'
  }
}

function codexEnsureDesktopBridge() {
  codexRestoreDesktopSideRelationHints()
  if (!codexDesktopBridge || codexDesktopBridge.closed) codexDesktopBridge = new CodexDesktopCompanionBridge()
  codexDesktopBridge.ensure()
  return codexDesktopBridge
}

function closeCodexDesktopBridge() {
  codexDesktopOpenObservation?.clear()
  codexDesktopBridge?.dispose()
  codexDesktopBridge = null
}

function resetCodexThreadSessionState(options = {}) {
  const preserveIdentityScope = options.preserveDesktopActivity === true && Boolean(codexDesktopBridge && !codexDesktopBridge.closed)
  if (!preserveIdentityScope) {
    codexCausalDomain = crypto.randomBytes(16).toString('hex')
    codexDesktopOpenObservation?.clear()
    companionCodexOpenEntries.clear()
    codexRetiredThreadIds.clear()
  }
  codexDesktopRequestProjection?.codexDesktopResetFallbackInteractions()
  codexThreadActions.clear()
  codexProjectActions.clear()
  codexActivityInventory = new Map()
  codexActivityThreadIds.clear()
  codexAppServerSideActivities.clear()
  codexPendingActivity.length = 0
  codexPendingGaps.clear()
  codexDedupInventoryGeneration = -1
  clearTimeout(codexPendingRecoveryTimer)
  codexPendingRecoveryTimer = null
  codexPendingRecoveryAttempts = 0
  codexActivitySourceFingerprint = ''
  codexActivityGeneration += 1
  codexActivitySemanticFingerprints.clear()
  codexInteractionSemanticFingerprints.clear()
  codexCompleteRequestSetRevisions.clear()
  codexActivityBridgeFingerprint = ''
  codexInventoryRefreshPending = false
  codexInventoryMembershipGeneration += 1
  codexPinObserver?.reset()
  codexInventoryMembershipReconcileInFlight = null
  codexInventoryMembershipReconcilePending = false
  codexInventoryMembershipForcePending = false
  clearTimeout(codexWatchedRolloutWakeTimer)
  codexWatchedRolloutWakeTimer = null
  codexWatchedRolloutCandidates.clear()
  codexTargetedInventoryPending.clear()
  codexTargetedInventoryFences.clear()
  codexTargetedInventoryReads.clear()
  codexNativeIndexTimers.clearTimeout(codexNativeInventoryWake)
  codexNativeInventoryWake = null
  codexNativeInventoryWakePending = false
  codexNativeInventorySample = null
  codexNativeInventoryPrimed = null
  clearTimeout(codexNativeInventoryCoverageWake)
  codexNativeInventoryCoverageWake = null
  codexNativeRosterRefreshVersion = null
  codexLastNativeInventoryCoverageAt = 0
  codexLocalArchiveRecoverySuppressions.clear()
  for (const threadId of [...codexInventorySideRelations.keys()]) {
    codexForgetInventorySideRelation(threadId, {
      preserveDesktopRelation: options.preserveDesktopActivity === true
    })
  }
  codexInventorySideBranchEvidence.clear()
  codexSubagentDiscovery?.codexResetSubagentDiscovery?.({
    preserveIdentities: preserveIdentityScope
  })
  codexRuntimeDiagnostics?.resetStateEvidence?.()
  codexSourceIdentityPublishes.clear()
  codexhostDiscovery?.codexhostResetDiscovery?.()
  codexCompleteInventoryThreadIds = null
  codexVerifiedOfficialThreadIds = null
  codexVerifiedOfficialRosterScope = null
  codexVerifiedTurnInventoryFingerprint = ''
  codexRosterForPreflight = null
  codexThreadListSamples.clear()
  companionCodexVerifiedSnapshotCacheV7 = null
  codexInventoryThreadTopologyModule?.codexResetSideTopologyDiagnostics()
  codexPrivateBranchTerminals.clear()
  codexActivityDecisionCounters = {
    liveEpochOpened: 0,
    hydrationActiveDeferred: 0,
    staleTurnDiscarded: 0,
    branchTerminalDeferred: 0,
    snapshotConflictSuppressed: 0,
    missingMappingRetained: 0,
    waitingEdgeResubscribe: 0,
    waitingEdgeRecoveryExpired: 0
  }
  if (options.preserveDesktopActivity !== true) {
    codexDesktopBridge?.updateInventory(new Set(), { preserveSideRelations: true })
    codexDesktopBridge?.waitingStates.clear()
  }
  codexThreadTurnStatusCache.clear()
  codexThreadTurnStatusDirty.clear()
  codexThreadTurnStatusDirtyGeneration += 1
  codexThreadGoalCache.clear()
  codexThreadGoalRefreshes.clear()
  codexThreadGoalRpcAvailable = null
  codexThreadGoalGeneration += 1
  codexThreadFirstPromptCache.clear()
  codexThreadPendingInputCache.clear()
  codexThreadPendingPlanCache.clear()
  codexNativeStatePathsModule?.clearRolloutTailSamples()
  codexClearRolloutDecisionTrackers()
  codexThreadTurnStatusRpcAvailable = null
  codexThreadFirstPromptScanRunning = false
  codexThreadFirstPromptScanGeneration += 1
}

function sanitizeCodexActivityStatus(value) {
  const source = codexRecord(value)
  const status = ['active', 'idle', 'notLoaded', 'systemError'].includes(source.type) ? source.type : ''
  if (!status) return null
  const activeFlags = status === 'active' && Array.isArray(source.activeFlags)
    ? [...new Set(source.activeFlags.filter((flag) => flag === 'waitingOnApproval' || flag === 'waitingOnUserInput'))]
    : []
  return { status, activeFlags }
}

function codexActivityPublicEntry(value) {
  if (codexActivityPublicProjection) return codexActivityPublicProjection.codexActivityPublicEntry(value)
  const source = codexRecord(value)
  return { key: typeof source.key === 'string' ? source.key : '', unreadAuthority: 'unavailable' }
}

function codexArchivedActivityKey(threadId) {
  const known = codexActivityInventory.get(threadId)
  if (!known || typeof known.key !== 'string' || !/^[a-f0-9]{32}$/.test(known.key)) return ''
  codexDesktopRequestProjection?.codexDesktopClearFallbackInteractions(known.key)
  codexDesktopBridge?.forgetWaitingState(threadId, true)
  codexForgetPrivateBranchTerminal(threadId)
  for (const [alias, action] of codexThreadActions) {
    if (action.threadId === threadId) codexThreadActions.delete(alias)
  }
  codexThreadTurnStatusCache.delete(threadId)
  codexThreadTurnStatusDirty.delete(threadId)
  codexThreadGoalCache.delete(threadId)
  codexThreadGoalRefreshes.delete(threadId)
  codexThreadFirstPromptCache.delete(threadId)
  codexInteractionSemanticFingerprints.delete(known.key)
  codexCompleteRequestSetRevisions.delete(known.key)
  codexActivityInventory.delete(threadId)
  codexActivityThreadIds.delete(known.key)
  companionCodexOpenEntries.delete(known.key)
  return known.key
}

function codexInventoryMembershipReason(value) {
  return [
    'watcher-event',
    'index-candidate',
    'state-file',
    'stat-recovery',
    'watcher-rebuilt',
    'plugin-enter',
    'desktop-ipc-connected',
    'tasks-bootstrap'
  ].includes(value) ? value : 'watcher-event'
}

function codexInventoryMembershipEnabled() {
  const current = companionTaskKernel?.getPackage?.()
  return current?.enabled === true && current.providers?.codex === true
    && (current.complete || current.sourceLaneGenerations?.codex?.membership > 0
      || current.tasks?.some(task => task.provider === 'codex')
      || companionTaskKernel.isProviderCached('codex') || companionHostReconcileInFlight.has('codex'))
}

function codexPinScope() {
  const kernel = companionTaskKernel
  const current = kernel?.getPackage()
  if (!current?.enabled || current.providers.codex !== true
    || kernel.providerEpoch('codex') === undefined) return null
  return { ...currentCodexInventoryScope(), listVersion: null }
}

function codexStateSqliteDirectory() {
  const sqliteHome = process.env.CODEX_SQLITE_HOME?.trim()
  return codexPinSqliteHome || (sqliteHome ? path.resolve(sqliteHome) : codexNativeStatePaths().codexHome)
}

function readCodexAttachedSides(scope, directory = codexStateSqliteDirectory()) {
  if (codexAttachedSideRead?.directory === directory && codexSnapshotScopeCurrent(codexAttachedSideRead.scope)) {
    return codexAttachedSideRead.operation
  }
  const pending = codexSubagentDiscovery?.codexReadAttachedSides?.(directory, () =>
    codexSnapshotScopeCurrent(scope) && directory === codexStateSqliteDirectory())
  if (!pending) return undefined
  const request = { scope, directory, operation: pending.finally(() => {
    if (codexAttachedSideRead === request) codexAttachedSideRead = null
  }) }
  codexAttachedSideRead = request
  return request.operation
}

function codexWakeNativeSideRecovery() {
  if (!codexInventoryMembershipEnabled()) return
  const scope = { ...currentCodexInventoryScope(), listVersion: null }
  if (codexAttachedSideWake && codexSnapshotScopeCurrent(codexAttachedSideWake.scope)) {
    codexAttachedSideWake.pending = true
    return
  }
  const operation = readCodexAttachedSides(scope)
  if (!operation) return
  const wake = { scope, pending: false }
  codexAttachedSideWake = wake
  void operation.then(sample => {
    if (!sample?.verified || codexAttachedSideWake !== wake || !codexSnapshotScopeCurrent(scope)) return
    const roots = new Set()
    const archive = { roots: new Set(), archivedKeys: new Set(), removedMemberKeys: new Set() }
    for (const childId of sample.retired) {
      if (codexSideParentThreadId(childId) || codexActivityInventory.has(childId)) {
        codexForgetExternallyArchivedThread(childId, archive)
      }
    }
    if (archive.archivedKeys.size || archive.removedMemberKeys.size) {
      publishCodexInventoryArchive(archive, false)
    }
    for (const [childId, evidence] of codexInventorySideBranchEvidence) {
      if (evidence.nativeAttachedParent && !sample.parents.has(childId) && !sample.retired.has(childId)
        && !queueCodexTargetedInventoryRead(childId)) scheduleCodexNativeInventoryCoverage()
    }
    for (const [childId, parentId] of sample.parents) {
      if (codexRetiredThreadIds.get(childId) === 'archive-inventory-confirmed') restoreCodexThreadMapping(childId)
      const evidence = codexInventorySideBranchEvidence.get(childId)
      if (evidence?.nativeAttachedParent !== parentId) {
        if (!queueCodexTargetedInventoryRead(childId)) scheduleCodexNativeInventoryCoverage()
        continue
      }
      const receipt = sample.receipts.get(childId)
      if (receipt === evidence.attachedRead) continue
      evidence.attachedRead = receipt
      const currentTurnId = codexThreadTurnStatusCache.get(childId)?.turn?.id || evidence.turnId
      if (receipt && receipt.turnId !== currentTurnId) {
        markCodexThreadTurnStatusDirty(childId)
        if (!queueCodexTargetedInventoryRead(childId)) scheduleCodexNativeInventoryCoverage()
        continue
      }
      const root = codexActivityInventory.get(evidence.parentThreadId)
      if (root) roots.add(root)
    }
    if (roots.size) emitCodexActivityDelta([...roots], false, 'normal', [], { unreadOnly: true })
  }).catch(() => undefined).finally(() => {
    if (codexAttachedSideWake !== wake) return
    codexAttachedSideWake = null
    if (wake.pending) codexWakeNativeSideRecovery()
  })
}

function requestCodexPinReconciliation(reason, options) {
  if (!codexPinScope()) {
    codexPinStateWatcher?.update([])
    codexPinObserver?.reset()
    return false
  }
  if (!codexPinObserver) return false
  codexPinStateWatcher?.update([codexStateSqliteDirectory()])
  return codexPinObserver?.request(reason, options) === true
}

function codexInventoryMembershipRoots() {
  return codexNativeStatePathsModule ? codexNativeStatePathsModule.codexInventoryMembershipRoots() : []
}

function codexWakeWatchedRolloutCandidates() {
  if (codexWatchedRolloutWakeTimer || !codexInventoryMembershipEnabled()) return
  const now = Date.now()
  const candidates = [...codexWatchedRolloutCandidates].filter(([, hint]) =>
    hint.wakes < CODEX_WATCHED_ROLLOUT_WAKE_DELAYS_MS.length
    && now - hint.observedAt <= CODEX_MISSING_ACTIVITY_MAPPING_RETENTION_MS)
  if (!candidates.length) return
  const nextWake = Math.min(...candidates.map(([, hint]) => hint.nextWakeAt))
  codexWatchedRolloutWakeTimer = setTimeout(() => {
    codexWatchedRolloutWakeTimer = null
    if (!codexInventoryMembershipEnabled()) return
    const at = Date.now()
    let exhausted = false
    let rosterChanged = false
    for (const [id, hint] of candidates) {
      if (codexWatchedRolloutCandidates.get(id) !== hint || at < hint.nextWakeAt
        || at - hint.observedAt > CODEX_MISSING_ACTIVITY_MAPPING_RETENTION_MS) continue
      hint.wakes += 1
      hint.nextWakeAt = at + (CODEX_WATCHED_ROLLOUT_WAKE_DELAYS_MS[hint.wakes] || 0)
      queueCodexTargetedInventoryRead(id, hint)
      if (hint.wakes === CODEX_WATCHED_ROLLOUT_WAKE_DELAYS_MS.length) {
        exhausted = true
        rosterChanged ||= !codexNativeInventorySample?.rows.has(id) && Boolean(codexRolloutProof(hint))
      }
    }
    if (exhausted) scheduleCodexNativeInventoryCoverage(rosterChanged)
    codexWakeWatchedRolloutCandidates()
  }, Math.max(0, nextWake - now))
  codexWatchedRolloutWakeTimer.unref?.()
}

function scheduleCodexNativeInventoryCoverage(rosterChanged = false) {
  if (!codexInventoryMembershipEnabled()) return
  if (rosterChanged) codexNativeRosterRefreshVersion = codexThreadListVersion
  if (codexNativeInventoryCoverageWake) return
  const scope = { ...currentCodexInventoryScope(), listVersion: null }
  const directory = codexStateSqliteDirectory()
  const delay = Math.max(0, codexLastNativeInventoryCoverageAt
    + CODEX_MISSING_ACTIVITY_MAPPING_RETENTION_MS - Date.now())
  const wake = setTimeout(() => {
    if (codexNativeInventoryCoverageWake !== wake) return
    codexNativeInventoryCoverageWake = null
    const refreshVersion = codexNativeRosterRefreshVersion
    codexNativeRosterRefreshVersion = null
    if (!codexSnapshotScopeCurrent(scope) || directory !== codexStateSqliteDirectory()) return
    if (refreshVersion === null && codexSnapshotScopeCurrent(codexVerifiedInventoryInFlight?.scope)) return
    codexLastNativeInventoryCoverageAt = Date.now()
    if (refreshVersion !== null) {
      if (refreshVersion === codexThreadListVersion) invalidateCodexThreadList('state-file')
      requestCodexInventoryMembershipReconciliation('state-file', { forceTasksOnly: true, preserveCurrentList: true })
      return
    }
    codexInventoryRefreshPending = true
    void queueCompanionHostReconciliation('codex')
  }, delay)
  codexNativeInventoryCoverageWake = wake
  wake.unref?.()
}

function readCodexNativeInventoryIndex(scope, directory, options) {
  return codexSubagentDiscovery?.codexReadInventoryIndex?.(directory, () =>
    codexSnapshotScopeCurrent(scope) && directory === codexStateSqliteDirectory(), options)
}

function codexApplyNativeInventoryIndex(sample, previous, queuedAt) {
  const archive = { roots: new Set(), archivedKeys: new Set(), removedMemberKeys: new Set() }
  const uncertainRoots = new Map()
  let changed = 0
  let targeted = 0
  let attachmentChanged = !previous
  let rosterChanged = false
  let pinChanged = false
  for (const [threadId, row] of sample.rows) {
    const before = previous?.rows.get(threadId)
    const rosterMember = codexVerifiedOfficialThreadIds?.has(threadId)
      || !row.attachedParent && !row.spawnParent && !['subagent', 'guardian_review'].includes(row.kind)
    if (previous && rosterMember && (before?.archived !== row.archived)
      && (before?.archived === 0 || row.archived === 0)) rosterChanged = true
    if ((row.attachedParent || before?.attachedParent) && (!before || row.attachedParent !== before.attachedParent
      || row.readRevision !== before.readRevision || row.archived !== before.archived)) attachmentChanged = true
    const parentChanged = previous && (row.attachedParent !== before?.attachedParent || row.spawnParent !== before?.spawnParent)
    if (parentChanged) {
      codexTargetedInventoryFences.delete(threadId)
      for (const id of [threadId, row.attachedParent, row.spawnParent, before?.attachedParent, before?.spawnParent].filter(Boolean)) {
        const root = codexActivityInventory.get(codexSideParentThreadId(id) || id)
        if (root) uncertainRoots.set(root.key, root)
      }
    }
    const known = codexActivityInventory.has(threadId) || Boolean(codexSideParentThreadId(threadId))
    if (row.archived === 1) {
      if (!codexLocalArchiveRecoverySuppressions.has(threadId) && known) {
        codexForgetExternallyArchivedThread(threadId, archive)
        changed += 1
      }
      continue
    }
    if (codexRetiredThreadIds.has(threadId)) {
      if (before?.archived === 1) codexLocalArchiveRecoverySuppressions.delete(threadId)
      if (codexRetiredThreadIds.get(threadId) === 'thread-deleted'
        || codexLocalArchiveRecoverySuppressions.has(threadId)) continue
      if (before?.archived === 1 || codexRetiredThreadIds.get(threadId) === 'archive-inventory-confirmed') {
        restoreCodexThreadMapping(threadId)
      }
    }
    if (before && Object.keys(row).every(key => key === 'pinned' || row[key] === before[key])) {
      pinChanged ||= row.pinned !== before.pinned
      continue
    }
    if (!previous) continue
    if (row.kind === 'guardian_review' || codexSubagentDiscovery?.codexIsInternalReviewThread?.(threadId)) continue
    changed += 1
    if (queueCodexTargetedInventoryRead(threadId, codexWatchedRolloutCandidates.get(threadId), queuedAt)) targeted += 1
  }
  if (archive.archivedKeys.size || archive.removedMemberKeys.size) {
    publishCodexInventoryArchive(archive, false)
  }
  const missingIds = [...(previous?.rows.keys() || [])].filter(id => !sample.rows.has(id))
  for (const id of missingIds) {
    if (codexVerifiedOfficialThreadIds?.has(id)) rosterChanged = true
    const root = codexActivityInventory.get(codexSideParentThreadId(id) || id)
    if (root) uncertainRoots.set(root.key, root)
  }
  if (uncertainRoots.size) {
    codexInventoryRelationRevision += 1
    emitCodexActivityDelta([...uncertainRoots.values()], false, 'urgent', [], {
      forcePrivateEvidence: true, relationCoverage: new Map([...uncertainRoots.keys()].map(key => [key, false]))
    })
  }
  const lostCoverage = missingIds.length > 0
  if (pinChanged) requestCodexPinReconciliation('state-file', { fence: false })
  if (attachmentChanged || lostCoverage) codexWakeNativeSideRecovery()
  if (rosterChanged || lostCoverage || changed > targeted + archive.archivedKeys.size + archive.removedMemberKeys.size) {
    scheduleCodexNativeInventoryCoverage(rosterChanged)
  }
  return { changed: changed + Number(pinChanged), targeted, lostCoverage }
}

function codexPrimeNativeInventory(scope, sample) {
  if (!sample?.complete || !codexSnapshotScopeCurrent(scope) || codexNativeInventoryPrimed === scope.session
    || !codexInventoryMembershipEnabled()) return
  codexNativeInventoryPrimed = scope.session
  const cutoff = Date.now() - CODEX_MISSING_ACTIVITY_MAPPING_RETENTION_MS
  const priority = [...sample.rows.values()].filter(row => row.archived === 0 && row.kind !== 'guardian_review'
    && (row.unread === 1 && row.kind !== 'subagent' || row.pinned === 1
      || Math.max(row.updatedMs || row.updatedSecond * 1_000, row.recency || 0) >= cutoff))
  priority.sort((left, right) => (right.updatedMs || right.updatedSecond * 1_000)
    - (left.updatedMs || left.updatedSecond * 1_000))
  for (const row of priority.slice(0, CODEX_TARGETED_INVENTORY_BATCH_SIZE * CODEX_TARGETED_INVENTORY_BATCH_LIMIT)) {
    queueCodexTargetedInventoryRead(row.id, undefined, Date.now(), true)
  }
}

function codexWakeNativeInventory() {
  if (!codexInventoryMembershipEnabled()) return
  codexNativeInventoryWakePending ||= Date.now()
  if (codexNativeInventoryWake) return
  const queuedAt = codexNativeInventoryWakePending
  const scope = { ...currentCodexInventoryScope(), listVersion: null }
  const directory = codexStateSqliteDirectory()
  const current = () => codexSnapshotScopeCurrent(scope) && directory === codexStateSqliteDirectory()
  const wake = codexNativeIndexTimers.setTimeout(async () => {
    if (codexNativeInventoryWake !== wake) return
    codexNativeInventoryWakePending = 0
    try {
      if (!current()) return
      const startedAt = Date.now()
      const sample = await readCodexNativeInventoryIndex(scope, directory)
      if (!current()) return
      const baseline = codexNativeInventorySample
      if (!sample?.complete) {
        if (baseline?.complete) {
          codexNativeInventorySample = null
          emitCodexActivityDelta([], true, 'urgent')
        }
        codexWakeNativeSideRecovery()
        scheduleCodexNativeInventoryCoverage()
        noteCodexInventorySample('native-index', 'sampled', {
          segment: 'page', segmentIndex: 0, segmentCount: 1, coverage: 'unknown', disposition: 'fallback',
          readCount: 0, totalCount: 0, truncated: false, durationMs: Date.now() - queuedAt
        })
        return
      }
      if (baseline && baseline.identity !== sample.identity) {
        codexVerifiedOfficialRosterScope = null
        codexNativeInventoryPrimed = null
        scheduleCodexNativeInventoryCoverage(true)
      }
      codexNativeInventorySample = sample
      const { changed, targeted, lostCoverage } = codexApplyNativeInventoryIndex(
        sample, baseline?.identity === sample.identity ? baseline : null, queuedAt)
      codexPrimeNativeInventory(scope, sample)
      if (!baseline?.complete && codexInventoryListVersion === codexThreadListVersion) emitCodexActivityDelta([], true, 'urgent')
      noteCodexInventorySample('native-index', 'sampled', {
        segment: 'page', segmentIndex: 0, segmentCount: 1, coverage: lostCoverage ? 'partial' : 'complete',
        readCount: sample.rows.size, totalCount: sample.rows.size, truncated: false,
        disposition: changed || lostCoverage ? 'changed' : baseline ? 'unchanged' : 'seeded',
        queuedAt, startedAt, durationMs: Date.now() - queuedAt, changed, targeted
      })
    } catch {
      if (current()) scheduleCodexNativeInventoryCoverage()
    } finally {
      if (codexNativeInventoryWake === wake) {
        codexNativeInventoryWake = null
        if (codexNativeInventoryWakePending) codexWakeNativeInventory()
      }
    }
  }, Math.max(0, queuedAt + CODEX_NATIVE_INDEX_WAKE_DELAY_MS - Date.now()))
  codexNativeInventoryWake = wake
  wake.unref?.()
}

function queueCodexTargetedInventoryRead(threadId, hint, queuedAt = Date.now(), background = false, registryRetry = false) {
  if (!validCodexThreadId(threadId) || !codexInventoryMembershipEnabled()
    || codexRetiredThreadIds.has(threadId) || codexSubagentDiscovery?.codexIsInternalReviewThread?.(threadId)) return false
  const pending = codexTargetedInventoryPending.get(threadId)
  const inFlight = [...codexTargetedInventoryReads.values()].find(targets => targets.has(threadId))?.get(threadId)
  if (!registryRetry && inFlight?.requestedAt >= queuedAt && codexSnapshotScopeCurrent(inFlight.scope)
    && (!hint || hint === inFlight.hint)) return true
  if (!pending && codexTargetedInventoryPending.size >= CODEX_WATCHED_ROLLOUT_LIMIT) {
    noteCodexInventorySample('targeted-inventory', 'capacity', { queuedAt })
    scheduleCodexNativeInventoryCoverage()
    return false
  }
  if (pending) {
    pending.hint = hint || pending.hint
    const promoted = pending.background && !background
    pending.background &&= background
    if (promoted) queueMicrotask(drainCodexTargetedInventoryReads)
    return true
  }
  const delayMs = Math.max(0, Date.now() - queuedAt)
  const target = { hint, queuedAt, requestedAt: 0, background, registryRetry,
    queuedMonotonicAt: (globalThis.performance?.now() ?? Date.now()) - delayMs }
  codexTargetedInventoryPending.set(threadId, target)
  const scope = { ...currentCodexInventoryScope(), listVersion: null }
  setTimeout(() => {
    if (target.requestedAt || target.settled || !codexSnapshotScopeCurrent(scope)) return
    recordCodexTargetedInventoryDispatch(threadId, target, 0, 'queue-deadline')
  }, Math.max(0, CODEX_INVENTORY_RECHECK_DEADLINE_MS - delayMs)).unref?.()
  queueMicrotask(drainCodexTargetedInventoryReads)
  return true
}

function codexHotUpdateConnectionEvidence(bridge, threadId, shadow = bridge?.shadows?.get(threadId) || bridge?.sideShadows?.get(threadId)) {
  if (!bridge?.connectionStateSince) return undefined
  if (['not-running', 'failed', 'incompatible'].includes(bridge.state)) {
    return { connectionMode: 'disconnected', connectionSince: bridge.connectionStateSince }
  }
  const stream = bridge?.streamProtocolFor?.(threadId)
  if (bridge.state !== 'connected' || stream?.available !== true || !stream.trustedSince
    || stream.generation !== bridge.streamGeneration
    || !shadow?.ownerClientId || shadow.ownerDisconnectedAt || stream.ownerClientId !== shadow.ownerClientId
    || stream.trustedRevision !== shadow.revision) return undefined
  return { connectionMode: 'normal', connectionSince: Math.max(bridge.connectionStateSince, stream.trustedSince) }
}

function recordCodexTargetedInventoryDispatch(threadId, target, requestedAt, reason = '') {
  const parent = codexSideParentThreadId(threadId) || threadId
  const durationMs = Math.max(0, Math.round((globalThis.performance?.now() ?? Date.now()) - target.queuedMonotonicAt))
  if (requestedAt) {
    target.requestedAt = requestedAt
    target.connectionEvidence = codexHotUpdateConnectionEvidence(codexDesktopBridge, threadId)
  } else target.expired = true
  recordCodexTaskSync(parent, 'inventory-targeted-read', {
    outcome: requestedAt ? 'requested' : 'expired', receivedAt: requestedAt || Date.now(),
    queuedAt: target.queuedAt, requestedAt, durationMs, reason
  }, threadId)
  if (companionTaskStateBridge && !target.background) {
    const memberKey = parent === threadId ? codexThreadKey(threadId) : `codex-child:${codexPrivateBranchRef(parent, threadId)}`
    noteCodexInventorySample('targeted-dispatch', 'sampled', {
      segment: 'targeted', segmentIndex: 1, segmentCount: 2, coverage: 'unknown',
      readCount: requestedAt ? 1 : 0, totalCount: 1, truncated: !requestedAt,
      queuedAt: target.queuedAt, requestedAt, durationMs, emittedAt: requestedAt || Date.now(), dispatchReason: reason,
      taskRef: companionDiagnosticTaskRef('codex', codexThreadKey(parent)),
      members: [{ memberRef: companionDiagnosticTaskRef('codex', memberKey), root: parent === threadId }]
    })
  }
}

function drainCodexTargetedInventoryReads() {
  if (!codexTargetedInventoryPending.size || !codexInventoryMembershipEnabled()) return
  for (const [operation, targets] of codexTargetedInventoryReads) {
    const target = targets.values().next().value
    if (!codexSnapshotScopeCurrent(target.scope)) codexTargetedInventoryReads.delete(operation)
  }
  if (codexTargetedInventoryReads.size >= CODEX_TARGETED_INVENTORY_BATCH_LIMIT) return
  codexEnsureDesktopBridge()
  const scope = { ...currentCodexInventoryScope(), listVersion: null }
  const busy = new Set([...codexTargetedInventoryReads.values()].flatMap(targets => [...targets.keys()]))
  const pending = [...codexTargetedInventoryPending].filter(([id]) => !busy.has(id))
    .sort((left, right) => Number(left[1].background) - Number(right[1].background) || left[1].queuedAt - right[1].queuedAt)
  while (pending.length && codexTargetedInventoryReads.size < CODEX_TARGETED_INVENTORY_BATCH_LIMIT) {
    const background = pending[0][1].background
    if (background && codexTargetedInventoryReads.size >= CODEX_TARGETED_INVENTORY_BATCH_LIMIT - 2) break
    const nextPriority = pending.findIndex(([, target]) => target.background !== background)
    const batchSize = nextPriority < 0
      ? CODEX_TARGETED_INVENTORY_BATCH_SIZE : Math.min(nextPriority, CODEX_TARGETED_INVENTORY_BATCH_SIZE)
    const targets = new Map(pending.splice(0, batchSize))
    for (const [id, target] of targets) {
      target.scope = scope
      codexTargetedInventoryPending.delete(id)
    }
    const operation = recoverCodexTargetedInventory(targets, scope).catch(() => {
      if (codexSnapshotScopeCurrent(scope)) scheduleCodexNativeInventoryCoverage()
    }).finally(() => {
      if (!codexTargetedInventoryReads.delete(operation)) return
      if (!codexTargetedInventoryReads.size) codexTargetedInventoryFences.clear()
      for (const [id, target] of targets) {
        target.settled = true
        if (!target.requestedAt && !target.expired && codexSnapshotScopeCurrent(scope)) {
          recordCodexTargetedInventoryDispatch(id, target, 0, target.dispatchReason || 'read-unavailable')
        }
      }
      drainCodexTargetedInventoryReads()
    })
    codexTargetedInventoryReads.set(operation, targets)
  }
}

function codexForgetExternallyArchivedThread(threadId, evidence, reason = 'archive-inventory-confirmed') {
  revokeCodexThreadMapping(threadId, reason, false)
  const bridge = codexDesktopBridge
  const sideShadow = bridge?.sideShadows?.get(threadId)
  const parents = new Set([sideShadow?.parentThreadId, codexInventorySideRelations.get(threadId),
    codexDesktopSideRelations.get(threadId)].filter(validCodexThreadId))
  if (parents.size) {
    codexDesktopOpenedReadAcknowledgements.delete(threadId)
    bridge?.forgetWaitingState?.(threadId)
    codexForgetInventorySideRelation(threadId)
  } else {
    codexClearDesktopOpenedRead(bridge, threadId)
    bridge?.forgetWaitingState?.(threadId, true)
    codexForgetDesktopSideRelationsForParent(threadId)
    codexForgetInventorySideRelationsForParent(threadId)
  }
  bridge?.sideRecoveryPending?.delete(threadId)
  bridge?.persistedUnread?.delete(threadId)
  bridge?.shadows?.delete(threadId)
  bridge?.sideShadows?.delete(threadId)
  bridge?.liveUnread?.delete(threadId)
  const removedKey = codexArchivedActivityKey(threadId)
  if (!removedKey) {
    for (const [alias, action] of codexThreadActions) {
      if (action.threadId === threadId) codexThreadActions.delete(alias)
    }
    codexThreadTurnStatusCache.delete(threadId)
    codexThreadTurnStatusDirty.delete(threadId)
    codexThreadGoalCache.delete(threadId)
    codexThreadGoalRefreshes.delete(threadId)
    codexThreadFirstPromptCache.delete(threadId)
  }
  if (removedKey || !parents.size) evidence.archivedKeys.add(removedKey || codexThreadKey(threadId))
  for (const parent of parents) {
    evidence.removedMemberKeys.add(`codex-child:${codexPrivateBranchRef(parent, threadId)}`)
    const known = codexActivityInventory.get(parent)
    if (!known) continue
    Object.assign(known, codexDesktopActivityAggregation?.codexParentActivityAfterMemberRemoval(
      codexPrivateBranchEvidence(parent, known)?.branches, known) || {})
    evidence.roots.add(known)
  }
}

function publishCodexInventoryArchive(archive, inventoryChanged) {
  emitCodexActivityDelta([...archive.roots].filter(root => !archive.archivedKeys.has(root.key)),
    inventoryChanged, 'urgent', [...archive.archivedKeys], {
      removedMemberKeys: [...archive.removedMemberKeys], allowWithoutFingerprint: true,
      forcePrivateEvidence: true, scheduleInventory: false
    })
}

async function reconcileCodexInventoryMembership(reason, forceTasksOnly, scope) {
  const startedAt = Date.now()
  const archiveRevision = codexInventoryArchiveRevision
  const [unarchivedRows, archivedRows] = await Promise.all([
    listAllCodexThreads(false, { scope, background: true }),
    listAllCodexThreads(true, { scope, background: true })
  ])
  if (!codexSnapshotScopeCurrent(scope) || !codexInventoryMembershipEnabled()) return false
  if (archiveRevision !== codexInventoryArchiveRevision) {
    codexInventoryMembershipReconcilePending = true
    codexInventoryMembershipForcePending ||= forceTasksOnly
    return false
  }
  if (codexInventoryMembershipReconcilePending) {
    codexInventoryMembershipForcePending ||= forceTasksOnly
    return false
  }

  const unarchivedIds = new Set(unarchivedRows.map((row) => codexRecord(row).id).filter(validCodexThreadId))
  const archivedIds = new Set(archivedRows.map((row) => codexRecord(row).id).filter(validCodexThreadId))
  for (const threadId of [...codexLocalArchiveRecoverySuppressions]) {
    if (unarchivedIds.has(threadId) && !archivedIds.has(threadId)) codexLocalArchiveRecoverySuppressions.delete(threadId)
  }

  const currentPackage = companionTaskKernel?.getPackage?.()
  const currentCodexKeys = new Set((Array.isArray(currentPackage?.tasks) ? currentPackage.tasks : [])
    .filter((task) => task?.provider === 'codex' && typeof task.key === 'string')
    .map((task) => task.key))
  for (const activity of codexActivityInventory.values()) {
    if (typeof activity?.key === 'string' && /^[a-f0-9]{32}$/.test(activity.key)) currentCodexKeys.add(activity.key)
  }
  const archive = { roots: new Set(), archivedKeys: new Set(), removedMemberKeys: new Set() }
  for (const threadId of archivedIds) {
    if (unarchivedIds.has(threadId) || codexLocalArchiveRecoverySuppressions.has(threadId)) continue
    if (!currentCodexKeys.has(codexThreadKey(threadId)) && !codexSideParentThreadId(threadId)) continue
    codexForgetExternallyArchivedThread(threadId, archive)
  }
  const confirmedArchivedCount = archive.archivedKeys.size + archive.removedMemberKeys.size

  const previousOfficialIds = codexVerifiedOfficialThreadIds
  const membershipChanged = !previousOfficialIds || unarchivedIds.size !== previousOfficialIds.size
    || [...unarchivedIds].some((threadId) => !previousOfficialIds.has(threadId))
  const missingCutoff = Date.now() - CODEX_MISSING_ACTIVITY_MAPPING_RETENTION_MS
  const expiredMissing = [...codexActivityInventory.values()].some((activity) => activity.inventoryMissingSince
    && activity.inventoryMissingSince < missingCutoff)
  const contradictory = [...unarchivedIds].some((threadId) => archivedIds.has(threadId))
  const inventoryChanged = confirmedArchivedCount > 0 || membershipChanged || expiredMissing || contradictory
  if (inventoryChanged || forceTasksOnly) {
    codexRosterForPreflight = { scope, archiveRevision: codexInventoryArchiveRevision, unarchivedRows, archivedRows }
  }
  if (inventoryChanged) {
    requestCodexPinReconciliation('inventory-membership', { fence: false })
    publishCodexInventoryArchive(archive, true)
  }
  if (inventoryChanged || forceTasksOnly) {
    codexInventoryRefreshPending = true
    const roster = codexRosterForPreflight
    const pendingInventory = codexVerifiedInventoryInFlight
    const reconcile = () => {
      if (codexRosterForPreflight === roster && codexSnapshotScopeCurrent(scope)) {
        queueCompanionHostReconciliation('codex')
      }
    }
    if (codexSnapshotScopeCurrent(pendingInventory?.scope)) void pendingInventory.sample.then(reconcile, reconcile)
    else reconcile()
  }
  runtimeDiagnostics.record({
    level: inventoryChanged || forceTasksOnly ? 'info' : 'debug',
    scope: 'task-recovery',
    event: 'codex-inventory-membership',
    outcome: confirmedArchivedCount ? 'archived-confirmed' : inventoryChanged ? 'reconciliation-queued' : forceTasksOnly ? 'forced' : 'unchanged',
    durationMs: Date.now() - startedAt,
    slowMs: 250,
    count: unarchivedIds.size + archivedIds.size,
    cache: 'provider-direct',
    details: {
      reason,
      unarchivedCount: unarchivedIds.size,
      archivedCount: archivedIds.size,
      confirmedArchivedCount,
      forceTasksOnly: forceTasksOnly === true
    }
  })
  return inventoryChanged || forceTasksOnly
}

function requestCodexInventoryMembershipReconciliation(reasonValue, options = {}) {
  if (!codexInventoryMembershipEnabled()) return false
  const reason = codexInventoryMembershipReason(reasonValue)
  const forceTasksOnly = options.forceTasksOnly === true
  const watchedChange = reason === 'watcher-event' || reason === 'stat-recovery'
  if (codexInventoryMembershipReconcileInFlight) {
    if (!codexInventoryMembershipReconcilePending && options.preserveCurrentList !== true) invalidateCodexThreadList(reason)
    codexInventoryMembershipReconcilePending = true
    codexInventoryMembershipForcePending ||= forceTasksOnly
    return true
  }
  if (options.preserveCurrentList !== true && (codexInventoryListVersion === codexThreadListVersion
    || codexThreadListSamples.size && (watchedChange || !codexSnapshotScopeCurrent(codexVerifiedInventoryInFlight?.scope)))) {
    invalidateCodexThreadList(reason)
  }
  const scope = currentCodexInventoryScope()
  const operation = reconcileCodexInventoryMembership(reason, forceTasksOnly, scope)
    .catch((error) => {
      if (codexSnapshotScopeCurrent(scope)) {
        if (codexRuntimeDiagnostics) codexRuntimeDiagnostics.inventoryFailure(error, reason, forceTasksOnly)
        else runtimeDiagnostics.record({ level: 'error', scope: 'task-recovery', event: 'codex-inventory-membership', outcome: 'failed', code: 'provider-read-failed',
          details: { reason, forceTasksOnly, failure: 'diagnostics-unavailable', modules: codexCliModules.summary() } })
      }
      return false
    })
    .finally(() => {
      if (codexInventoryMembershipReconcileInFlight !== operation) return
      codexInventoryMembershipReconcileInFlight = null
      if (!codexInventoryMembershipReconcilePending) return
      const nextForce = codexInventoryMembershipForcePending
      codexInventoryMembershipReconcilePending = false
      codexInventoryMembershipForcePending = false
      queueMicrotask(() => requestCodexInventoryMembershipReconciliation('watcher-event', {
        forceTasksOnly: nextForce, preserveCurrentList: true
      }))
    })
  codexInventoryMembershipReconcileInFlight = operation
  return true
}

function ensureCodexInventoryMembershipWatchers(options = {}) {
  if (!codexInventoryMembershipEnabled()) return false
  let rebuilt = false
  const roots = codexInventoryMembershipRoots()
  for (const root of roots) {
    if (!codexInventoryMembershipWatchers.has(root) && typeof fs.watch === 'function') {
      let watcher = null
      const listener = (eventType, filename) => {
        if (eventType !== 'rename' && eventType !== 'change') return
        const rolloutId = root === roots[0] && filename
          ? codexSubagentDiscovery?.codexRolloutFilenameThreadId?.(path.basename(String(filename))) : ''
        const unknownRollout = Boolean(rolloutId && !codexCompleteInventoryThreadIds?.has(rolloutId)
          && !codexVerifiedOfficialThreadIds?.has(rolloutId))
        // A disconnected desktop may materialize a file with just a change
        // event. Wake once for that new member, never for ordinary appends.
        if (eventType === 'change') {
          if (!unknownRollout || codexWatchedRolloutCandidates.has(rolloutId)
            || !['failed', 'not-running', 'incompatible'].includes(codexDesktopBridge?.state)
            || codexActivityInventory.has(rolloutId) || codexRolloutDecisionTrackers.has(rolloutId)
            || codexRetiredThreadIds.has(rolloutId) || codexSideParentThreadId(rolloutId)) return
        } else ensureCodexInventoryMembershipWatchers()
        const emptySide = Boolean(rolloutId && codexThreadTurnStatusCache.get(rolloutId)?.emptySideHistory)
        if (emptySide) markCodexThreadTurnStatusDirty(rolloutId)
        if (unknownRollout) {
          const observedAt = Date.now()
          codexWatchedRolloutCandidates.set(rolloutId, {
            path: path.resolve(root, String(filename)), observedAt, wakes: 0,
            nextWakeAt: observedAt + CODEX_WATCHED_ROLLOUT_WAKE_DELAYS_MS[0]
          })
          if (codexWatchedRolloutCandidates.size > CODEX_WATCHED_ROLLOUT_LIMIT) {
            codexWatchedRolloutCandidates.delete(codexWatchedRolloutCandidates.keys().next().value)
          }
          queueCodexTargetedInventoryRead(rolloutId, codexWatchedRolloutCandidates.get(rolloutId))
          codexWakeWatchedRolloutCandidates()
          return
        }
        if (emptySide && queueCodexTargetedInventoryRead(rolloutId)) return
        if (rolloutId && codexRolloutProof({ id: rolloutId, path: path.resolve(root, String(filename)) })
          && queueCodexTargetedInventoryRead(rolloutId)) return
        codexWakeNativeInventory()
      }
      try {
        watcher = fs.watch(root, { persistent: false, recursive: true }, listener)
      } catch {
        try { watcher = fs.watch(root, { persistent: false }, listener) } catch {}
      }
      if (watcher) {
        codexInventoryMembershipWatchers.set(root, watcher)
        watcher.unref?.()
        watcher.on?.('error', () => {
          if (codexInventoryMembershipWatchers.get(root) !== watcher) return
          try { watcher.close() } catch {}
          codexInventoryMembershipWatchers.delete(root)
          ensureCodexInventoryMembershipWatchers({ forceReconcile: true })
        })
        rebuilt = true
      }
    }
    if (!codexInventoryMembershipStatPaths.has(root) && typeof fs.watchFile === 'function') {
      try {
        const statWatcher = fs.watchFile(root, {
          persistent: false,
          interval: CODEX_INVENTORY_MEMBERSHIP_RECOVERY_INTERVAL_MS
        }, () => {
          ensureCodexInventoryMembershipWatchers()
          codexWakeNativeInventory()
        })
        statWatcher?.unref?.()
        codexInventoryMembershipStatPaths.add(root)
        rebuilt = true
      } catch {}
    }
  }
  if (options.reconcile !== false && (rebuilt || options.forceReconcile === true)) {
    codexWakeNativeInventory()
  }
  return rebuilt
}

function closeCodexInventoryMembershipWatchers() {
  for (const watcher of codexInventoryMembershipWatchers.values()) {
    try { watcher.close() } catch {}
  }
  codexInventoryMembershipWatchers.clear()
  if (typeof fs.unwatchFile === 'function') {
    for (const root of codexInventoryMembershipStatPaths) {
      try { fs.unwatchFile(root) } catch {}
    }
  }
  codexInventoryMembershipStatPaths.clear()
}

function codexActivityDelta(entries, inventoryChanged, receivedAt = Date.now(), inventoryRefreshPriority = 'normal', archivedKeys = [], options = {}) {
  const normalizedArchivedKeys = [...new Set(archivedKeys.filter((key) => typeof key === 'string' && /^[a-f0-9]{32}$/.test(key)))]
  const interactionEvidence = codexRecord(options.interactionEvidence)
  const interactions = Array.isArray(interactionEvidence.interactions) ? interactionEvidence.interactions : []
  const interactionSets = Array.isArray(interactionEvidence.interactionSets) ? interactionEvidence.interactionSets : []
  return {
    version: 2,
    sourceFingerprint: codexActivitySourceFingerprint,
    generation: codexActivityGeneration,
    entries: entries.map(codexActivityPublicEntry).filter((entry) => entry.key),
    ...(interactions.length || interactionSets.length ? { interactions, interactionSets } : {}),
    ...(normalizedArchivedKeys.length ? { archivedKeys: normalizedArchivedKeys } : {}),
    inventoryChanged: inventoryChanged === true,
    ...(inventoryChanged === true ? { inventoryRefreshPriority: inventoryRefreshPriority === 'urgent' ? 'urgent' : 'normal' } : {}),
    desktopBridgeState: codexDesktopBridge?.state || 'not-checked',
    decisionDiagnostics: codexActivityDecisionDiagnostics(),
    receivedAt
  }
}

function sampleCodexActivityEvidence(value, interactionEvidence) {
  const match = companionCodexInventoryMatchV7(value.key)
  return {
    match,
    privateEvidence: match ? codexPrivateBranchEvidence(match.threadId, match.known) : null,
    nativeInteraction: interactionEvidence?.taskKey === value.key ? interactionEvidence
      : match && value.readStateOnly !== true
        ? codexDesktopBridge?.companionInteractionEvidenceForParent?.(match.threadId) : null
  }
}

function codexActivitySemanticFingerprint(value, sample = sampleCodexActivityEvidence(value)) {
  const entry = codexActivityPublicEntry(value)
  if (!entry.key) return null
  const semanticEntry = { ...entry }
  delete semanticEntry.activityRevision
  const branches = (sample.privateEvidence?.branches || []).map((branch) => {
    if (entry.readStateOnly === true) return {
      ref: branch.ref, unreadKnown: branch.unreadKnown, hasUnreadTurn: branch.hasUnreadTurn
    }
    const semantic = { ...branch }
    delete semantic.observedAt
    return semantic
  }).sort((left, right) => String(left.ref).localeCompare(String(right.ref)))
  return {
    lane: `${entry.key}:${entry.readStateOnly === true ? 'read' : 'state'}`,
    value: JSON.stringify({ entry: semanticEntry, branches })
  }
}

function codexActivityInventorySemanticFingerprint() {
  const entries = [...codexActivityInventory.values()]
    .map((value) => codexActivitySemanticFingerprint(value))
    .filter(Boolean)
    .sort((left, right) => left.lane.localeCompare(right.lane))
    .map((entry) => [entry.lane, entry.value])
  return JSON.stringify({
    sourceFingerprint: codexActivitySourceFingerprint,
    bridgeState: codexDesktopBridge?.state || 'not-checked',
    entries
  })
}

function codexPrimeActivitySemanticFingerprints() {
  codexActivitySemanticFingerprints.clear()
  codexInteractionSemanticFingerprints.clear()
  for (const value of codexActivityInventory.values()) {
    const sample = sampleCodexActivityEvidence(value)
    for (const candidate of [value, { ...value, readStateOnly: true }]) {
      const fingerprint = codexActivitySemanticFingerprint(candidate, sample)
      if (fingerprint) codexActivitySemanticFingerprints.set(fingerprint.lane, fingerprint.value)
    }
  }
  codexActivityBridgeFingerprint = `${codexActivitySourceFingerprint}\0${codexDesktopBridge?.state || 'not-checked'}`
}

function emitCodexActivityDelta(entries, inventoryChanged, inventoryRefreshPriority = 'normal', archivedKeys = [], options = {}) {
  if (!codexActivitySourceFingerprint && options.allowWithoutFingerprint !== true) return
  const providerEpoch = companionTaskKernel?.providerEpoch?.('codex')
  if (codexRequestSetProviderEpoch !== providerEpoch) {
    codexRequestSetProviderEpoch = providerEpoch
    codexCompleteRequestSetRevisions.clear()
    codexInteractionSemanticFingerprints.clear()
  }
  const removedMemberKeys = [...new Set((Array.isArray(options.removedMemberKeys) ? options.removedMemberKeys : [])
    .filter((key) => typeof key === 'string' && /^codex-child:[a-f0-9]{32}$/.test(key)))]
  const changedEntries = []
  const nextFingerprints = []
  const samples = new Map()
  const inputEntries = Array.isArray(entries) ? entries : []
  for (const value of inputEntries) {
    if (!value?.key) continue
    let sample = samples.get(value.key)
    if (!sample) {
      sample = sampleCodexActivityEvidence(options.unreadOnly === true ? { ...value, readStateOnly: true } : value,
        options.interactionEvidence)
      samples.set(value.key, sample)
    }
    const fingerprint = codexActivitySemanticFingerprint(options.unreadOnly === true ? { ...value, readStateOnly: true } : value, sample)
    if (!fingerprint) continue
    if (options.forcePrivateEvidence === true
      || codexActivitySemanticFingerprints.get(fingerprint.lane) !== fingerprint.value) changedEntries.push(value)
    nextFingerprints.push(fingerprint)
    if (value.readStateOnly !== true && options.unreadOnly !== true) {
      const readFingerprint = codexActivitySemanticFingerprint({ ...value, readStateOnly: true }, sample)
      if (readFingerprint) nextFingerprints.push(readFingerprint)
    }
  }
  const bridgeFingerprint = `${codexActivitySourceFingerprint}\0${codexDesktopBridge?.state || 'not-checked'}`
    + `\0${codexDesktopBridge?.hasDegradedStreams() === true ? 'degraded' : 'clear'}`
  const bridgeChanged = bridgeFingerprint !== codexActivityBridgeFingerprint
  const normalizedArchivedKeys = [...new Set((Array.isArray(archivedKeys) ? archivedKeys : [])
    .filter((key) => typeof key === 'string' && /^[a-f0-9]{32}$/.test(key)))]
  const inventorySignal = inventoryChanged === true
    && (!codexInventoryRefreshPending || normalizedArchivedKeys.length > 0)
  const onlyReadState = options.unreadOnly === true || inputEntries.length > 0 && inputEntries.every(value => value.readStateOnly === true)
  const interactionEvidence = onlyReadState ? {} : codexRecord(options.interactionEvidence)
  const interactionTaskKey = typeof interactionEvidence.taskKey === 'string' ? interactionEvidence.taskKey : ''
  const completeSets = Array.isArray(interactionEvidence.interactionSets)
    ? interactionEvidence.interactionSets.filter((set) => set?.complete === true && typeof set.taskKey === 'string'
      && Number.isSafeInteger(set.requestSetRevision)
      && set.requestSetRevision > (codexCompleteRequestSetRevisions.get(set.taskKey) || 0))
    : []
  const semanticInteractions = Array.isArray(interactionEvidence.interactions)
    ? interactionEvidence.interactions.map((value) => {
        const interaction = codexRecord(value)
        return {
          branchRef: interaction.branchRef,
          interactionRef: interaction.interactionRef,
          kind: interaction.kind,
          state: interaction.state,
          sequence: interaction.sequence,
          exact: interaction.exact === true
        }
      }).sort((left, right) => `${left.branchRef}:${left.interactionRef}`.localeCompare(`${right.branchRef}:${right.interactionRef}`))
    : []
  const interactionFingerprint = interactionTaskKey
    ? JSON.stringify({
        complete: Array.isArray(interactionEvidence.interactionSets) && interactionEvidence.interactionSets.length > 0,
        interactions: semanticInteractions
      })
    : ''
  const previousInteractionFingerprint = interactionTaskKey
    ? codexInteractionSemanticFingerprints.get(interactionTaskKey)
    : undefined
  const canonicalNeedsInteractionClear = previousInteractionFingerprint === undefined
    && semanticInteractions.length === 0
    && companionTaskKernel?.getPackage?.().tasks?.some((task) => (
      task.key === interactionTaskKey && (task.phase === 'waiting-input' || task.phase === 'waiting-approval')
    ))
  const interactionChanged = Boolean(interactionTaskKey && interactionFingerprint
    && (completeSets.length > 0 || (previousInteractionFingerprint === undefined
      ? semanticInteractions.length > 0 || canonicalNeedsInteractionClear
      : previousInteractionFingerprint !== interactionFingerprint)))
  if (interactionChanged && !changedEntries.some((value) => codexActivityPublicEntry(value).key === interactionTaskKey)) {
    const matchingEntry = inputEntries.find((value) => codexActivityPublicEntry(value).key === interactionTaskKey)
    if (matchingEntry) changedEntries.push(matchingEntry)
  }
  if (!changedEntries.length && !bridgeChanged && !inventorySignal && !normalizedArchivedKeys.length && !removedMemberKeys.length && !interactionChanged) return false
  if (inventoryChanged === true) codexInventoryRefreshPending = true
  if (interactionChanged) {
    const kinds = Object.fromEntries(['user-input', 'approval', 'plan-choice', 'plan-implementation'].map((kind) => [
      kind,
      semanticInteractions.filter((interaction) => interaction.kind === kind && interaction.state === 'opened').length
    ]))
    const states = Object.fromEntries(['opened', 'resolved', 'cancelled', 'execution-started'].map((state) => [
      state,
      semanticInteractions.filter((interaction) => interaction.state === state).length
    ]))
    runtimeDiagnostics.record({
      level: 'debug',
      scope: 'task-interaction',
      event: 'request-set',
      outcome: 'observed',
      provider: 'codex',
      taskRef: companionDiagnosticTaskRef('codex', interactionTaskKey),
      observationGeneration: Number(interactionEvidence.requestSetRevision) || 0,
      count: semanticInteractions.length,
      details: {
        revision: companionV7Revisions.interaction,
        requestSetRevision: Number(interactionEvidence.requestSetRevision) || 0,
        complete: Array.isArray(interactionEvidence.interactionSets) && interactionEvidence.interactionSets.length > 0,
        kinds,
        states,
        exactCount: semanticInteractions.filter((interaction) => interaction.exact).length
      }
    })
  }
  codexActivityGeneration += 1
  const delta = codexActivityDelta(
    changedEntries,
    inventoryChanged === true,
    Date.now(),
    inventoryRefreshPriority,
    normalizedArchivedKeys,
    { interactionEvidence: interactionChanged || semanticInteractions.some((interaction) => interaction.state === 'opened') ? interactionEvidence : null }
  )
  let processed = !codexActivityListeners.has(applyCodexActivityToCompanionKernel)
  for (const listener of codexActivityListeners) {
    try {
      // Exact Side retirement belongs to the same private Kernel transaction;
      // keep member deletion metadata off the public Activity Delta contract.
      if (listener === applyCodexActivityToCompanionKernel) processed = listener(delta, removedMemberKeys, {
        unreadOnly: options.unreadOnly === true, scheduleInventory: options.scheduleInventory, samples,
        targetedMembership: options.targetedMembership, relationCoverage: options.relationCoverage
      })
      else listener(delta)
    } catch {}
  }
  // Source deduplication includes facts owned by the replay queue. This
  // preserves A -> B -> A while B is pending. Only V7 settles the queue.
  if ((processed === true || processed === 'buffered') && codexActivityGeneration === delta.generation) {
    for (const fingerprint of nextFingerprints) codexActivitySemanticFingerprints.set(fingerprint.lane, fingerprint.value)
    if (interactionChanged) {
      codexInteractionSemanticFingerprints.set(interactionTaskKey, interactionFingerprint)
      for (const { taskKey, requestSetRevision } of completeSets) {
        codexCompleteRequestSetRevisions.set(taskKey, Math.max(requestSetRevision, codexCompleteRequestSetRevisions.get(taskKey) || 0))
      }
    }
    for (const key of [...normalizedArchivedKeys, ...removedMemberKeys]) codexCompleteRequestSetRevisions.delete(key)
    codexActivityBridgeFingerprint = bridgeFingerprint
  }
  return true
}

function registerCodexLiveThreadMembership(thread, registry, project, desktop = null) {
  const threadId = thread.id
  if (codexRetiredThreadIds.has(threadId)) return null
  const observedAt = Date.now()
  const action = codexThreadAlias(threadId, observedAt, {
    projectKey: project.key,
    sourceFingerprint: registry?.fingerprint || codexActivitySourceFingerprint || '',
    cwd: codexNormalizeNativeRoot(thread.cwd)
  })
  const connector = desktop ? sanitizeCodexActivityStatus(thread.status) : null
  const status = desktop ? 'active' : 'notLoaded'
  const displayName = desktop && typeof thread.name === 'string' ? codexNativeString(thread.name.trim().slice(0, 120)) : ''
  const known = {
    key: action.key,
    actionAlias: action.alias,
    displayName: displayName || '新 Codex 任务',
    minimalMembership: true,
    projectKey: project.key,
    projectName: project.name,
    projectKind: project.kind === 'chats' ? 'chats' : 'project',
    status,
    activeFlags: [],
    connectorStatus: connector?.status || status,
    connectorActiveFlags: connector?.activeFlags || [],
    connectorStatusAuthority: 'connector',
    connectorPlanImplementationOnly: false,
    rolloutFallbackStatus: connector?.status || status,
    rolloutFallbackActiveFlags: connector?.activeFlags || [],
    statusAuthority: desktop ? 'desktop-live' : 'connector',
    activityEvidence: desktop ? 'activity-event' : 'connector',
    activityRevision: codexActivityGeneration + 1,
    planImplementationOnly: false,
    hasUnreadTurn: false,
    unreadAuthority: 'unavailable',
    updatedAt: observedAt
  }
  if (desktop) {
    const { shadow, turnStartedAt } = desktop
    shadow.activityEvidence = 'activity-event'
    shadow.activityEventSequence ||= codexNextLiveEvidenceSequence()
    shadow.desktopActiveSince = turnStartedAt
    known.lastTurnStatus = 'inProgress'
    known.lastTurnEvidence = 'turn-started'
    known.lastTurnStartedAt = turnStartedAt
    known.activeEvidenceSequence = shadow.activityEventSequence
  }
  codexActivityInventory.set(threadId, known)
  codexActivityThreadIds.set(known.key, threadId)
  markCodexThreadTurnStatusDirty(threadId)
  return known
}

function handleCodexServerMessage(message) {
  if (!message || typeof message !== 'object' || typeof message.method !== 'string') return false
  const method = message.method
  const params = codexRecord(message.params)
  if (method === 'account/updated') {
    if (params.reason === 'workspaceRoutingReady') {
      requestCodexPinReconciliation('app-server-connected', { fence: false })
    } else {
      invalidateCompanionCodexSource('account-updated')
      requestCodexPinReconciliation('account-updated')
    }
    return true
  }
  if (method === 'thread/section/changed') {
    if (validCodexThreadId(params.threadId)) requestCodexPinReconciliation('section-changed')
    return true
  }
  if (method === 'thread/started') codexObserveThreadMembership([params.thread])
  if (codexRejectInternalReviewThread(params.threadId || codexRecord(params.thread).id)) return true
  if (method === 'serverRequest/resolved') {
    const threadId = typeof params.threadId === 'string' ? params.threadId : ''
    const requestId = params.requestId
    const validRequestId = typeof requestId === 'string'
      ? requestId.length > 0 && requestId.length <= 512
      : Number.isSafeInteger(requestId)
    if (validCodexThreadId(threadId) && validRequestId) {
      const correlation = codexDesktopRequestCorrelation({ requestId })
      const turnRef = typeof params.turnId === 'string' ? codexDesktopRequestCorrelation({ id: params.turnId }) : ''
      const requestMethod = typeof params.requestMethod === 'string' ? params.requestMethod.slice(0, 120) : ''
      codexEnsureDesktopBridge().resolveServerRequest(threadId, correlation, { turnRef, method: requestMethod })
    } else if (validCodexThreadId(threadId)) {
      codexEnsureDesktopBridge().scheduleWaitingEdgeRefresh(threadId)
    }
    return true
  }
  if (method === 'thread/goal/updated' || method === 'thread/goal/cleared') {
    const threadId = typeof params.threadId === 'string' ? params.threadId : ''
    if (!validCodexThreadId(threadId)) return true
    codexThreadGoalRpcAvailable = true
    if (method === 'thread/goal/cleared') {
      codexSetThreadGoalEvidence(threadId, {
        goalStatus: 'none',
        goalFreshness: 'fresh'
      }, {
        explicitClear: true,
        retiredGoalUpdatedAt: codexGoalOwnerShadow(threadId)?.nativeGoal?.updatedAt,
        sequence: codexNextLiveEvidenceSequence(),
        publish: true
      })
      return true
    }
    const goal = params.goal?.threadId == null || params.goal.threadId === threadId
      ? sanitizeCodexThreadGoal(params.goal) : null
    if (goal) {
      const previous = codexThreadGoalCache.get(threadId)
      if (previous?.explicitlyCleared) {
        if (goal.goalUpdatedAt >= previous.retiredGoalUpdatedAt) {
          checkClearedCodexGoal(threadId, previous, goal.goalUpdatedAt, '', codexNextLiveEvidenceSequence())
        }
        return true
      }
      codexSetThreadGoalEvidence(threadId, goal, {
        sequence: codexNextLiveEvidenceSequence(),
        publish: true
      })
    } else {
      codexMarkThreadGoalVerifying(threadId)
      codexPublishThreadGoalEvidence(threadId)
      void refreshCodexThreadGoal(threadId, { force: true, publish: true })
    }
    return true
  }
  if (method === 'thread/status/changed') {
    const evidenceThreadId = typeof params.threadId === 'string' ? params.threadId : ''
    const bridge = codexEnsureDesktopBridge()
    const threadId = bridge.parentThreadIdFor(evidenceThreadId)
    const known = codexActivityInventory.get(threadId)
    const activity = sanitizeCodexActivityStatus(params.status)
    if (known && activity) {
      // Opening/hydrating an already terminal thread can emit a transient
      // App Server `active` before any real Turn exists. Preserve the exact
      // terminal and wait for turn/started (or another live authority).
      const hydrationMember = evidenceThreadId === threadId ? known
        : codexReadPrivateBranchTerminal(threadId, evidenceThreadId)
      if (codexShouldDeferHydrationActive(bridge, hydrationMember, threadId, evidenceThreadId, activity)) {
        codexDeferHydrationActive(bridge, known, threadId, evidenceThreadId)
        return true
      }
      if (evidenceThreadId !== threadId) {
        const member = codexObserveAppServerSideActivity(threadId, evidenceThreadId, activity)
        if (!member) {
          if (activity.status === 'active' && codexSideParentThreadId(evidenceThreadId) === threadId) {
            if (!codexThreadTurnStatusDirty.has(evidenceThreadId)) markCodexThreadTurnStatusDirty(evidenceThreadId)
            queueCodexTargetedInventoryRead(evidenceThreadId)
          }
          return true
        }
        if (activity.status === 'active') {
          bridge.cancelWaitingEdgeRefresh(evidenceThreadId)
          if (!member.activeFlags.length) {
            bridge.clearWaitingEvidence(
              evidenceThreadId,
              ['waitingOnUserInput', 'waitingOnApproval'],
              { sequence: member.appServerLiveSequence }
            )
          }
          bridge.refreshSubscribedOwner(evidenceThreadId, threadId)
        } else {
          bridge.scheduleLatestTurnRefresh(threadId, { queryThreadId: evidenceThreadId, forceQuery: true })
        }
        bridge.emitParentActivity(threadId)
        return true
      }
      if (activity.status !== 'active') known.groupActivityConfirmed = false
      bridge.cancelWaitingEdgeRefresh(threadId)
      const exitedActive = known.connectorStatus === 'active' && activity.status !== 'active'
      const waitingEdge = codexReduceWaitingEdge({
        active: activity.status === 'active',
        flags: activity.activeFlags,
        previousFlags: known.connectorActiveFlags,
        previousWaitingSince: known.connectorWaitingSince
      })
      known.connectorStatus = activity.status
      known.connectorActiveFlags = activity.activeFlags
      known.connectorStatusAuthority = 'connector'
      known.rolloutFallbackStatus = activity.status
      known.rolloutFallbackActiveFlags = [...activity.activeFlags]
      if (waitingEdge.waitingSince) known.connectorWaitingSince = waitingEdge.waitingSince
      else delete known.connectorWaitingSince
      if (activity.status === 'active') {
        bridge.clearOrphanedPending(threadId)
        known.connectorPlanImplementationOnly = false
        const sequence = codexMarkAppServerLiveActive(
          known,
          JSON.stringify(activity.activeFlags) !== JSON.stringify(known.activeFlags || [])
        )
        if (!waitingEdge.waiting) {
          bridge.clearWaitingEvidence(
            threadId,
            ['waitingOnUserInput', 'waitingOnApproval'],
            { sequence }
          )
        }
        known.status = 'active'
        known.activeFlags = activity.activeFlags
        known.planImplementationOnly = false
        if (waitingEdge.waitingSince) known.waitingSince = waitingEdge.waitingSince
        else delete known.waitingSince
        known.statusAuthority = 'app-server-live'
        known.activityEvidence = 'activity-event'
        known.activityRevision = codexActivityGeneration
        if (!waitingEdge.waiting) {
          delete known.pendingCompletedPlanItem
          bridge.openParentLiveEpoch(threadId)
        }
        bridge.cancelLatestTurnRefresh(threadId)
        bridge.cancelCompletionUnreadRefresh(threadId)
        delete known.desktopActiveSince
      } else {
        codexClearAppServerLiveActive(known)
        if (known.statusAuthority !== 'desktop-live') {
          known.status = activity.status
          known.activeFlags = activity.activeFlags
          known.planImplementationOnly = known.connectorPlanImplementationOnly === true
          if (waitingEdge.waitingSince) known.waitingSince = waitingEdge.waitingSince
          else delete known.waitingSince
          known.statusAuthority = 'connector'
          known.activityEvidence = 'connector'
          known.activityRevision = codexActivityGeneration
          delete known.desktopActiveSince
        }
      }
      if (exitedActive) {
        markCodexThreadTurnStatusDirty(threadId)
        bridge.scheduleLatestTurnRefresh(threadId, { forceQuery: true })
      }
      if (activity.status === 'active') bridge.refreshSubscribedOwner(evidenceThreadId, threadId)
      emitCodexActivityDelta([known], false, exitedActive ? 'urgent' : 'normal')
    } else {
      markCodexThreadTurnStatusDirty(evidenceThreadId)
      if (!queueCodexTargetedInventoryRead(evidenceThreadId)) emitCodexActivityDelta([], true, 'urgent')
    }
    return true
  }
  if (['turn/started', 'turn/completed', 'thread/started'].includes(method)) {
    const startedThread = method === 'thread/started' ? codexRecord(params.thread) : null
    const threadId = typeof params.threadId === 'string'
      ? params.threadId
      : typeof startedThread?.id === 'string' ? startedThread.id : ''
    if ((method === 'turn/started' || method === 'turn/completed') && validCodexThreadId(threadId)) {
      const bridge = codexEnsureDesktopBridge()
      recordCodexTaskSync(bridge.parentThreadIdFor(threadId), 'turn-notification', {
        outcome: method === 'turn/started' ? 'started' : 'completed',
        phase: params.turn?.status, turnStartedAt: codexTimestampMs(params.turn?.startedAt)
      }, threadId)
      const activityThreadId = method === 'turn/started' ? bridge.parentThreadIdFor(threadId) : threadId
      const known = codexActivityInventory.get(activityThreadId)
      if (known && method === 'turn/started'
        && codexApplyStartedTurnNotification(bridge, known, activityThreadId, params.turn, threadId)) {
        bridge.refreshSubscribedOwner(threadId, activityThreadId)
        return true
      }
      if (known && method === 'turn/completed' && codexApplyCompletedTurnNotification(bridge, known, threadId, params.turn)) return true
      if (method === 'turn/completed') {
        const parentThreadId = bridge.parentThreadIdFor(threadId)
        const parent = codexActivityInventory.get(parentThreadId)
        if (parent) {
          if (parentThreadId !== threadId && codexApplySideTerminalNotification(bridge, parentThreadId, threadId, params.turn)) return true
          bridge.scheduleLatestTurnRefresh(parentThreadId, {
            confirmCompletionEvent: true,
            eventTurn: sanitizeCodexTurnStatus(params.turn),
            queryThreadId: threadId,
            restart: true
          })
          return true
        }
      }
    }
    const chatgptLiveProject = method === 'turn/started' && validCodexThreadId(threadId) && !codexActivityInventory.get(threadId)
      ? codexChatgptProjectIndex?.projectForThread?.(threadId) || null
      : null
    if ((method === 'thread/started' || chatgptLiveProject) && validCodexThreadId(threadId)) {
      let registry = null
      let native = null
      let metadataErrorCode = ''
      try {
        registry = readCodexNativeRegistry()
        native = codexThreadNativeProject({ ...startedThread, id: threadId }, registry)
      } catch {
        metadataErrorCode = 'native-project-unavailable'
      }
      if (!native && chatgptLiveProject) native = { project: chatgptLiveProject, reason: 'chatgpt-project' }
      const project = native?.project || chatgptLiveProject || { key: 'chats', name: 'Chats', kind: 'chats' }
      if (startedThread?.threadSource === 'user' && validCodexThreadId(startedThread.attachedToThreadId)) {
        markCodexThreadTurnStatusDirty(threadId)
        if (!queueCodexTargetedInventoryRead(threadId)) emitCodexActivityDelta([], true, 'urgent', [], { allowWithoutFingerprint: true })
        return true
      }
      if (startedThread?.parentThreadId || startedThread?.forkedFromId || startedThread?.ephemeral === true
        || codexSubagentDiscovery?.codexIsMachineRunThread?.(threadId)) {
        queueCodexTargetedInventoryRead(threadId)
        return true
      }
      const known = codexActivityInventory.get(threadId)
        || registerCodexLiveThreadMembership({ ...startedThread, id: threadId }, registry, project)
      if (!known) return true
      if (method === 'thread/started' && codexVerifiedOfficialThreadIds && !codexVerifiedOfficialThreadIds.has(threadId)) {
        scheduleCodexNativeInventoryCoverage(true)
      }
      if (method === 'turn/started') {
        codexApplyStartedTurnNotification(codexEnsureDesktopBridge(), known, threadId, params.turn, threadId, true)
      }
      runtimeDiagnostics.record({
        level: metadataErrorCode || !native ? 'debug' : 'info',
        scope: 'task-evidence',
        event: 'codex-membership-minimal',
        outcome: metadataErrorCode || !native ? 'metadata-pending' : 'admitted',
        provider: 'codex',
        taskRef: companionDiagnosticTaskRef('codex', threadId),
        code: metadataErrorCode || undefined,
        observationGeneration: known.activityRevision,
        cache: 'process-package',
        details: { projectFallback: !native, metadataTargetedReadQueued: true }
      })
      const queued = queueCodexTargetedInventoryRead(threadId)
      emitCodexActivityDelta([known], !queued, 'urgent', [], { allowWithoutFingerprint: true })
      if (!codexThreadGoalCache.has(threadId) && codexThreadGoalRpcAvailable !== false) {
        void refreshCodexThreadGoal(threadId, { publish: true })
      }
      return true
    }
    markCodexThreadTurnStatusDirty(threadId)
    if (!queueCodexTargetedInventoryRead(threadId)) emitCodexActivityDelta([], true, 'urgent')
    return true
  }
  if (method === 'item/completed') {
    const threadId = typeof params.threadId === 'string' ? params.threadId : ''
    const known = codexActivityInventory.get(threadId)
    const item = codexRecord(params.item)
    if (known && String(item.type || '').toLowerCase() === 'plan') {
      const turnId = typeof params.turnId === 'string' ? params.turnId : ''
      if (!turnId || !known.lastTurnId || turnId === known.lastTurnId) {
        known.pendingCompletedPlanItem = turnId || true
      }
    }
    return true
  }
  if (method === 'thread/archived') {
    const threadId = typeof params.threadId === 'string' ? params.threadId : typeof params.conversationId === 'string' ? params.conversationId : ''
    if (validCodexThreadId(threadId)) revokeCodexThreadMapping(threadId, 'thread-archived')
    if (validCodexThreadId(threadId) && (codexArchiveBridge?.observeNativeAck(threadId, 'app-server') ?? false)) return true
    if (validCodexThreadId(threadId)) {
      const archive = { roots: new Set(), archivedKeys: new Set(), removedMemberKeys: new Set() }
      codexForgetExternallyArchivedThread(threadId, archive, 'thread-archived')
      publishCodexInventoryArchive(archive, false)
      scheduleCodexNativeInventoryCoverage()
    }
    return true
  }
  if (['thread/unarchived', 'thread/deleted'].includes(method)) {
    const threadId = typeof params.threadId === 'string' ? params.threadId : typeof params.conversationId === 'string' ? params.conversationId : ''
    if (method === 'thread/deleted' && validCodexThreadId(threadId)) {
      revokeCodexThreadMapping(threadId, 'thread-deleted')
      const archive = { roots: new Set(), archivedKeys: new Set(), removedMemberKeys: new Set() }
      codexForgetExternallyArchivedThread(threadId, archive, 'thread-deleted')
      publishCodexInventoryArchive(archive, false)
      scheduleCodexNativeInventoryCoverage()
      return true
    }
    restoreCodexThreadMapping(threadId)
    if (!queueCodexTargetedInventoryRead(threadId)) scheduleCodexNativeInventoryCoverage()
    return true
  }
  // Server-initiated approval/input requests are deliberately not answered by
  // this read-only companion. They belong to the client that owns the turn.
  return true
}

function onCodexProcessEnd(processRef = codexProcess, reason = null) {
  if (processRef && processRef !== codexProcess) return
  if (processRef) codexRuntimeDiagnostics?.processEnd(reason, codexProcessEndError(reason), codexStartupHint)
  rejectCodexPending(codexProcessEndError(reason))
  codexProcess = null
  codexLaunchKey = ''
  codexStartupHint = ''
  codexReadyPromise = null
  codexAppServerRosterIdentity = ''
  codexRpcBuffer = ''
  codexNativePlanExecutionCapabilityPromise = null
  codexNativePlanExecutionCapability = null
  resetCodexThreadSessionState({ preserveDesktopActivity: true })
  if (companionTaskKernel?.isProviderCached('codex')) queueCompanionHostReconciliation('codex', false)
}

function handleCodexStdout(chunk) {
  // ChildProcess 'exit' can precede its stdout drain. Only the current pipe
  // may submit a notification or append bytes to the shared frame buffer.
  if (this !== codexProcess?.stdout) return
  codexRpcBuffer += String(chunk || '')
  if (codexRpcBuffer.length > 1_000_000) {
    codexRpcBuffer = ''
    rejectCodexPending(codexError('protocol-error', 'Codex App Server frame overflow'))
    return
  }
  for (;;) {
    const newline = codexRpcBuffer.indexOf('\n')
    if (newline < 0) break
    const line = codexRpcBuffer.slice(0, newline).trim()
    codexRpcBuffer = codexRpcBuffer.slice(newline + 1)
    if (!line) continue
    let message
    try {
      message = JSON.parse(line)
    } catch {
      continue
    }
    if (!message || typeof message !== 'object') continue
    if (typeof message.method === 'string') {
      handleCodexServerMessage(message)
      continue
    }
    if (!Number.isInteger(message.id)) continue
    const pending = codexRpcPending.get(message.id)
    if (!pending) continue
    codexRpcPending.delete(message.id)
    clearTimeout(pending.timeoutId)
    if (message.error) {
      const error = codexError('protocol-error', 'Codex App Server request failed')
      const rpcCode = Number(codexRecord(message.error).code)
      if (Number.isFinite(rpcCode)) error.rpcCode = rpcCode
      Object.assign(error, codexRuntimeDiagnostics?.rpcFailure?.(message.error))
      pending.reject(error)
    } else {
      if (pending.observation) pending.observation.statusReceivedAt = Date.now()
      pending.resolve(codexRecord(message.result))
    }
  }
}

function sendCodexRpc(method, params, timeoutMs = CODEX_RPC_TIMEOUT_MS, observation) {
  if (!codexProcess || !codexProcess.stdin || typeof codexProcess.stdin.write !== 'function') {
    return Promise.reject(codexError('process-exited', 'Codex App Server is unavailable'))
  }
  const threadId = codexRecord(params).threadId
  if (['turn/start', 'thread/archive', 'thread/goal/set'].includes(method)
    && validCodexThreadId(threadId)
    && codexDesktopBridge?.streamStateReliable(threadId) === false) {
    return Promise.reject(codexError('state-changed', 'Codex 状态待核验，未发送'))
  }
  const id = ++codexRpcId
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      codexRpcPending.delete(id)
      reject(codexError('timeout', 'Codex App Server request timed out'))
    }, timeoutMs)
    codexRpcPending.set(id, { resolve, reject, timeoutId, observation })
    try {
      if (observation) observation.statusRequestedAt = Date.now()
      const frame = `${JSON.stringify({ method, id, params: params || {} })}\n`
      if (typeof observation?.onSent === 'function') {
        codexProcess.stdin.write(frame, error => {
          if (error) return
          try { observation.onSent(Date.now()) } catch {}
        })
      } else codexProcess.stdin.write(frame)
    } catch {
      clearTimeout(timeoutId)
      codexRpcPending.delete(id)
      reject(codexError('process-exited', 'Codex App Server write failed'))
      return
    }
  })
}

function notifyCodexRpc(method, params) {
  try {
    codexProcess?.stdin?.write(`${JSON.stringify({ method, params: params || {} })}\n`)
  } catch {}
}

function codexProcessAlive() {
  return Boolean(codexProcess && codexProcess.exitCode == null && codexProcess.killed !== true)
}

async function startCodexServer() {
  if (typeof spawn !== 'function') throw codexError('unavailable', 'Codex process bridge is unavailable')
  const startupGeneration = codexStartupState.generation, selected = resolveCodexLaunchPlan()
  const launch = selected && typeof selected.then === 'function' ? await selected : selected
  if (startupGeneration !== codexStartupState.generation) throw codexError('process-exited', 'Codex App Server session closed')
  if (!launch.detected) {
    const error = codexError('runtime-unavailable', 'Codex runtime unavailable')
    codexRuntimeDiagnostics?.captureLaunch?.(error, launch)
    codexRuntimeDiagnostics?.startup?.(launch, 'failed', error)
    throw error
  }
  if (codexReadyPromise && codexLaunchKey === launch.key) return codexReadyPromise
  if (codexProcessAlive()) throw codexError('unavailable', 'Previous Codex App Server session is still exiting')
  codexLaunchKey = launch.key
  codexStartupHint = ''
  codexPinSqliteHome = ''
  const readyPromise = (async () => {
    const proxyEnvironment = await resolveCodexProxyEnvironment()
    if (codexReadyPromise !== readyPromise) throw codexError('process-exited', 'Codex App Server session closed')
    codexRuntimeDiagnostics?.startup?.(launch, 'spawn-requested')
    codexProcess = spawn(launch.command, [...launch.argsPrefix, 'app-server', '--listen', 'stdio://'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: codexSpawnEnvironment(launch.command, proxyEnvironment),
      cwd: os.homedir()
    })
    if (!codexProcess || !codexProcess.stdin || !codexProcess.stdout) {
      onCodexProcessEnd()
      throw codexError('unavailable', 'Codex App Server pipes unavailable')
    }
    const processRef = codexProcess
    const processEnd = (reason) => onCodexProcessEnd(processRef, reason)
    codexProcess.stdout.on('data', handleCodexStdout)
    codexProcess.stderr?.on('data', inspectCodexStderr)
    codexProcess.once?.('error', processEnd)
    codexProcess.once?.('exit', (code) => processEnd({ exitCode: code }))
    const initialized = await sendCodexRpc('initialize', {
      clientInfo: { name: 'eypc_codex_quota', title: 'EyPc Codex Quota', version: '0.1.0' },
      capabilities: { experimentalApi: true }
    })
    if (typeof initialized.userAgent === 'string' && initialized.userAgent
      && typeof initialized.codexHome === 'string' && initialized.codexHome) {
      codexAppServerRosterIdentity = crypto.createHash('sha256').update(JSON.stringify([
        launch.key, initialized.userAgent, initialized.codexHome
      ])).digest('hex')
    }
    notifyCodexRpc('initialized', {})
    codexRuntimeDiagnostics?.startup?.(launch, 'initialized')
    requestCodexPinReconciliation('app-server-connected', { fence: false })
    if (codexPinStateWatcher) void sendCodexRpc('config/read', { includeLayers: false }, 2_000).then((result) => {
      const sqliteHome = result?.config?.sqlite_home
      if (codexProcess !== processRef || typeof sqliteHome !== 'string' || !path.isAbsolute(sqliteHome)) return
      codexPinSqliteHome = sqliteHome
      const { codexHome } = codexNativeStatePaths()
      if (codexPinScope() && codexHome !== sqliteHome) {
        requestCodexPinReconciliation('state-directory', { fence: false })
        codexWakeNativeSideRecovery()
      }
    }).catch(() => {})
    return true
  })()
  codexReadyPromise = readyPromise
  return readyPromise.catch((error) => {
    codexRuntimeDiagnostics?.captureLaunch?.(error, launch)
    codexRuntimeDiagnostics?.startup?.(launch, 'failed', error)
    if (codexReadyPromise === readyPromise) closeCodexServer()
    throw error
  })
}

async function requestCodexRpc(method, params, timeoutMs = CODEX_RPC_TIMEOUT_MS, isCurrent, options = {}) {
  const sourceDomain = codexCausalDomain
  let result
  if (codexRuntimeDiagnostics) result = await codexRuntimeDiagnostics.request(method, params, timeoutMs, isCurrent, options.observation)
  else {
    await startCodexServer()
    if (isCurrent?.() === false) return null
    result = await sendCodexRpc(method, params, timeoutMs, options.observation)
  }
  if (options.observeMembership !== false && (method === 'thread/list' || method === 'thread/read')
    && sourceDomain === codexCausalDomain && isCurrent?.() !== false) {
    if (method === 'thread/list') codexObserveThreadMembership(codexRecord(result).data)
    else if (codexRecord(codexRecord(result).thread).id === params?.threadId) codexObserveThreadMembership([result.thread])
  }
  return result
}

async function inspectCodexNativePlanExecutionCapability() {
  if (codexNativePlanExecutionCapability) return codexNativePlanExecutionCapability
  if (codexNativePlanExecutionCapabilityPromise) return codexNativePlanExecutionCapabilityPromise
  const operation = Promise.resolve().then(async () => {
    try {
      const result = codexRecord(await requestCodexRpc('collaborationMode/list', {}, CODEX_PLAN_CAPABILITY_TIMEOUT_MS))
      const rows = [result.data, result.modes, result.collaborationModes]
        .find((value) => Array.isArray(value)) || []
      const defaultSupported = rows.some((value) => {
        const row = codexRecord(value)
        return row.mode === 'default' || row.name === 'default' || row.id === 'default'
      })
      codexNativePlanExecutionCapability = defaultSupported
        ? { available: true, reason: 'ready' }
        : { available: false, reason: 'default-mode-unavailable' }
    } catch {
      codexNativePlanExecutionCapability = { available: false, reason: 'protocol-unavailable' }
    }
    return codexNativePlanExecutionCapability
  }).finally(() => {
    if (codexNativePlanExecutionCapabilityPromise === operation) codexNativePlanExecutionCapabilityPromise = null
  })
  codexNativePlanExecutionCapabilityPromise = operation
  return operation
}

function closeCodexServer() {
  codexStartupState.generation += 1
  const processRef = codexProcess
  rejectCodexPending(codexError('process-exited', 'Codex App Server session closed'))
  codexProcess = null
  codexLaunchKey = ''
  codexStartupHint = ''
  codexReadyPromise = null
  codexAppServerRosterIdentity = ''
  codexRpcBuffer = ''
  codexNativePlanExecutionCapabilityPromise = null
  codexNativePlanExecutionCapability = null
  try { processRef?.stdout?.off?.('data', handleCodexStdout) } catch {}
  try { processRef?.stderr?.off?.('data', inspectCodexStderr) } catch {}
  try { processRef?.stdin?.end() } catch {}
  try { processRef?.stdout?.destroy?.() } catch {}
  try { processRef?.stderr?.destroy?.() } catch {}
  resetCodexThreadSessionState({ preserveDesktopActivity: true })
}

function closeCodexConnections(options = {}) {
  if (options.preserveDesktop !== true) codexPinStateWatcher?.update([])
  if (options.preserveDesktop !== true) closeCodexInventoryMembershipWatchers()
  if (options.preserveDesktop !== true) closeCodexDesktopBridge()
  if (options.force !== true && shouldDeferCodexActionServerClose()) {
    codexActionDeferredServerClose = true
    return
  }
  codexActionDeferredServerClose = false
  closeCodexServer()
}

// A failed load leaves quota unreadable rather than misread: every window
// comes back empty instead of guessing at a partial shape.
function sanitizeCodexQuota(rateResult, accountResult) {
  return codexQuotaSanitizer
    ? codexQuotaSanitizer.sanitizeCodexQuota(rateResult, accountResult)
    : { plan: '', short: null, weekly: null, normal: { limitId: 'codex', limitName: 'Codex', family: 'normal', short: null, weekly: null }, spark: [] }
}

function sanitizeCodexQuotaAccount(accountResult) {
  return codexQuotaSanitizer && typeof codexQuotaSanitizer.sanitizeCodexQuotaAccount === 'function'
    ? codexQuotaSanitizer.sanitizeCodexQuotaAccount(accountResult)
    : null
}

function sanitizeMagpieQuotaIdentity(provider) {
  return codexQuotaSanitizer && typeof codexQuotaSanitizer.sanitizeMagpieQuotaIdentity === 'function'
    ? codexQuotaSanitizer.sanitizeMagpieQuotaIdentity(provider)
    : null
}

function sanitizeCodexModelList(value) {
  const source = codexRecord(value)
  const rows = Array.isArray(source.data) ? source.data : Array.isArray(source.models) ? source.models : []
  const seen = new Set()
  const models = rows.flatMap((value) => {
    const row = codexRecord(value)
    const idCandidate = typeof row.id === 'string' ? row.id : typeof row.model === 'string' ? row.model : typeof row.slug === 'string' ? row.slug : ''
    const id = /^[A-Za-z0-9._:-]{1,120}$/.test(idCandidate) ? idCandidate : ''
    if (!id || seen.has(id) || row.hidden === true || row.visibility === 'hidden' || row.visibility === 'hide') return []
    const modalities = Array.isArray(row.inputModalities) ? row.inputModalities : Array.isArray(row.supportedInputModalities) ? row.supportedInputModalities : null
    const supportsText = !modalities || modalities.includes('text')
    if (!supportsText) return []
    seen.add(id)
    return [{
      id,
      displayName: typeof row.displayName === 'string' && row.displayName.trim()
        ? row.displayName.trim().slice(0, 160)
        : typeof row.name === 'string' && row.name.trim() ? row.name.trim().slice(0, 160) : id,
      description: typeof row.description === 'string' ? row.description.trim().slice(0, 240) : '',
      family: /(?:^|[-_.])spark(?:$|[-_.])/i.test(id) ? 'spark' : 'normal',
      isDefault: row.isDefault === true || row.default === true,
      supportsText: true
    }]
  }).sort((left, right) => Number(right.isDefault) - Number(left.isDefault) || left.displayName.localeCompare(right.displayName)).slice(0, 80)
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify(models)).digest('hex')
  return { models, fingerprint }
}

function codexNewThreadContextFingerprint(quota, modelCatalogFingerprint, projectFingerprint) {
  const stableQuota = {
    normal: codexRecord(quota).normal || null,
    spark: Array.isArray(codexRecord(quota).spark) ? codexRecord(quota).spark : []
  }
  return crypto.createHash('sha256').update(JSON.stringify({ quota: stableQuota, modelCatalogFingerprint, projectFingerprint })).digest('hex')
}

function sanitizeCodexConfig(value) {
  const config = codexRecord(codexRecord(value).config)
  return {
    model: typeof config.model === 'string' ? config.model.slice(0, 120) : '',
    reasoningEffort: typeof config.model_reasoning_effort === 'string' ? config.model_reasoning_effort.slice(0, 80) : '',
    serviceTier: typeof config.service_tier === 'string' ? config.service_tier.slice(0, 80) : ''
  }
}

function validCodexThreadId(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}

function codexThreadKey(threadId) {
  return crypto.createHash('sha256').update(threadId).digest('hex').slice(0, 32)
}

function currentCodexInventoryScope() {
  const desktop = codexDesktopBridge
  return {
    bridge: desktop,
    stream: desktop?.streamGeneration,
    session: codexInventoryMembershipGeneration,
    domain: codexCausalDomain,
    providerEpoch: companionTaskKernel?.providerEpoch?.('codex'),
    listVersion: codexThreadListVersion
  }
}

function invalidateCodexThreadList(reason) {
  codexThreadListVersion += 1
  codexRosterForPreflight = null
  codexThreadListSamples.clear()
  companionCodexVerifiedSnapshotCacheV7 = null
  codexNativeStatePathsModule?.clearRolloutTailSamples()
  noteCodexInventorySample(reason, 'invalidated')
}

function noteCodexInventorySample(reason, outcome, details = {}) {
  const entry = { level: 'debug', scope: 'task-recovery', event: 'codex-inventory-sample',
    outcome, provider: 'codex', observationGeneration: codexThreadListVersion,
    durationMs: details.durationMs, details: { reason, ...details } }
  if (details.segment && companionTaskStateBridge) {
    companionTaskStateBridge.recordReceipt({
      ...entry,
      details: { sourceGeneration: codexInventoryMembershipGeneration, readGeneration: codexThreadListVersion,
        ...entry.details, listReads: { ...codexRosterReadCounts } }
    })
  }
  runtimeDiagnostics.record(entry)
}

function revokeCodexThreadMapping(threadId, reason, invalidateList = true) {
  if (!validCodexThreadId(threadId)) return
  const previous = codexRetiredThreadIds.get(threadId)
  if (previous === 'thread-deleted' || previous === reason
    || previous === 'archive-inventory-confirmed' && reason === 'thread-archived') return
  codexTargetedInventoryFences.delete(threadId)
  codexInventoryRelationRevision += 1
  codexInventoryArchiveRevision += 1
  codexRetiredThreadIds.set(threadId, reason)
  codexWatchedRolloutCandidates.delete(threadId)
  requestCodexPinReconciliation('archive-membership')
  const key = codexActivityInventory.get(threadId)?.key || codexThreadKey(threadId)
  for (const [alias, action] of codexThreadActions) {
    if (action.threadId === threadId) codexThreadActions.delete(alias)
  }
  if (companionCodexOpenEntries.get(key)?.threadId === threadId) companionCodexOpenEntries.delete(key)
  codexClearDesktopOpenedRead(codexDesktopBridge, threadId)
  codexThreadTurnStatusCache.delete(threadId)
  codexThreadGoalCache.delete(threadId)
  codexThreadGoalRefreshes.delete(threadId)
  if (invalidateList) invalidateCodexThreadList(reason)
  else companionCodexVerifiedSnapshotCacheV7 = null
}

function restoreCodexThreadMapping(threadId) {
  const retired = codexRetiredThreadIds.get(threadId)
  if (retired === 'thread-archived' || retired === 'archive-inventory-confirmed') {
    codexTargetedInventoryFences.delete(threadId)
    codexInventoryRelationRevision += 1
    codexInventoryArchiveRevision += 1
    codexRetiredThreadIds.delete(threadId)
    invalidateCodexThreadList('thread-unarchived')
  }
  if (retired !== 'thread-deleted' && validCodexThreadId(threadId)) requestCodexPinReconciliation('restore-membership')
}

function codexRolloutProof(thread) {
  const rollout = codexThreadRolloutCandidate(thread)
  const stat = rollout?.stat
  if (!rollout?.candidate || !Number.isSafeInteger(stat?.dev) || !Number.isSafeInteger(stat?.ino)
    || stat.ino <= 0 || !Number.isFinite(stat.mtimeMs)) return null
  return { candidate: rollout.candidate, dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs }
}

function codexSameRolloutProof(left, right) {
  if (!left && !right) return true
  return Boolean(left && right && left.candidate === right.candidate && left.ino === right.ino
    && left.dev === right.dev && left.size === right.size && left.mtimeMs === right.mtimeMs)
}

function codexCachedTurnReusable(thread, cached, parentThreadId) {
  if (!cached?.scope || !codexSnapshotScopeCurrent(cached.scope)) return false
  if ((cached.parentThreadId || '') !== (parentThreadId || '')) return false
  if (cached.connectorStatus !== codexRecord(thread.status).type || cached.connectorStatus === 'active') return false
  if (!cached.rollout) return false
  if (!cached.nonConversation && !(cached.turn?.id
    && (['completed', 'failed'].includes(cached.turn.status) || cached.turn.interruptedAt > 0))) return false
  const proof = codexRolloutProof(thread)
  return codexSameRolloutProof(proof, cached.rollout)
}

function codexStoreTurnCache(thread, value, parentThreadId, rollout, scope) {
  const { bridge, stream, session, domain, providerEpoch } = scope
  codexThreadTurnStatusCache.set(thread.id, {
    ...value,
    parentThreadId: parentThreadId || '',
    connectorStatus: codexRecord(thread.status).type,
    scope: { bridge, stream, session, domain, providerEpoch },
    rollout
  })
}

function codexPrivateBranchRef(parentThreadId, branchThreadId) {
  return crypto.createHash('sha256')
    // Authority may move connector -> Desktop -> App Server within one Turn.
    // The ref identifies the branch, not the transport lane, so the Kernel can
    // causally merge those observations instead of treating them as siblings.
    .update(`codex-branch\0${parentThreadId}\0${branchThreadId}`)
    .digest('hex')
    .slice(0, 32)
}

function codexConfirmInventoryBranchTerminal(parentId, childId, turn, { status, live, pending, expectedStatus, sequence, ordinarySide }) {
  const shadow = codexDesktopBridge?.sideShadows?.get(childId) || codexDesktopBridge?.shadows?.get(childId)
  const turnRef = codexDesktopRequestCorrelation({ id: turn?.id })
  const previous = codexReadPrivateBranchTerminal(parentId, childId)
  const sameTerminal = previous?.turnRef === turnRef && previous?.lastTurnStatus === expectedStatus
  const incomingAt = codexTimestampMs(turn?.completedAt || turn?.interruptedAt)
  const enrich = sameTerminal && incomingAt > 0
    && (!previous.terminalAt || previous.terminalAtPrecisionMs === 1000 && turn.terminalAtPrecisionMs === 1)
  if (!turnRef || sameTerminal && !enrich) return null
  if (previous?.turnRef && previous.turnRef !== turnRef && codexInventoryTurnFieldsModule?.compareInventoryTurns(
    { id: previous.turnRef, startedAt: previous.turnStartedAt, turnStartedAtPrecisionMs: previous.turnStartedAtPrecisionMs },
    { ...turn, id: turnRef, predecessorId: codexDesktopRequestCorrelation({ id: turn.predecessorId }) }
  ) !== 'newer') return null
  const shadowActivity = codexDesktopShadowActivity(shadow)
  if (!codexInventoryTurnFieldsModule?.codexTurnReadIsCurrent(turn, shadow?.statusReceivedAt)
    || !codexDesktopActivityResolution?.codexVerifiedInventoryTerminal(turn, {
      status, live: live || shadowActivity?.status === 'active', shadow,
      pending: pending || Boolean(shadowActivity?.activeFlags?.length), turnRef, expectedStatus
    })) return null
  return codexRememberPrivateBranchTerminal(parentId, childId, turn, sameTerminal ? previous.lastTurnEvidence : 'targeted-after-exit', {
    terminalEvidenceSequence: sameTerminal ? previous.terminalEvidenceSequence : sequence || codexNextLiveEvidenceSequence(),
    idleConfirmed: status === 'idle' || sameTerminal && previous.idleConfirmed, ordinarySide
  })
}

function codexRefreshSpawnEdgeEvidence(threadIds) {
  if (typeof codexSubagentDiscovery?.codexReadSpawnEdges !== 'function') return
  const targeted = Boolean(threadIds)
  if (!targeted && codexSpawnEdgeRead?.domain === codexCausalDomain) {
    codexSpawnEdgeRead.refresh = true
    return
  }
  const entries = targeted ? [...new Set(threadIds)].map(childId => [childId, codexInventorySideRelations.get(childId)])
    : [...codexInventorySideRelations]
  const pairs = entries.flatMap(([childId, rootId]) => {
    const member = codexInventorySideBranchEvidence.get(childId)
    return rootId && member?.parentThreadId === rootId && (targeted || member.spawnEdgeStatus === undefined)
      && codexSubagentDiscovery.codexGetThreadSourceIdentity(childId) === 'machine'
      ? [[childId, member.spawnEdgeParentId || rootId]] : []
  })
  if (!pairs.length) return
  const request = { domain: codexCausalDomain, refresh: false, startedAt: Date.now(),
    sequence: codexNextLiveEvidenceSequence(),
    relations: new Map(pairs.map(([childId]) => [childId, codexInventorySideBranchEvidence.get(childId)?.spawnEdgeBasis])) }
  if (!targeted) codexSpawnEdgeRead = request
  const directory = codexStateSqliteDirectory()
  const database = codexNativeInventorySample?.identity
  const isCurrent = () => request.domain === codexCausalDomain && directory === codexStateSqliteDirectory()
    && (!database || database === codexNativeInventorySample?.identity)
  return Promise.resolve().then(() => codexSubagentDiscovery.codexReadSpawnEdges(directory, pairs, { targeted, isCurrent }))
    .then(({ outcome, driver, edges, remaining }) => {
      if (!targeted && codexSpawnEdgeRead !== request || !isCurrent()) return
      const parents = new Set()
      const members = []
      let accepted = 0
      for (const { childId, parentId, status, reason } of edges) {
        const evidence = codexInventorySideBranchEvidence.get(childId)
        const rootId = codexInventorySideRelations.get(childId)
        if (!evidence || evidence.parentThreadId !== rootId || (evidence.spawnEdgeParentId || rootId) !== parentId
          || evidence.spawnEdgeBasis !== request.relations.get(childId) || evidence.spawnEdgeReadSequence > request.sequence) continue
        const shadow = codexDesktopBridge?.sideShadows?.get(childId)
        const active = evidence.status === 'active'
          || shadow?.parentThreadId === rootId && codexDesktopShadowActivity(shadow)?.status === 'active'
          || codexAppServerActiveDominates(codexAppServerSideActivity(rootId, childId), [shadow])
        const latest = codexThreadTurnStatusCache.get(childId)
        const currentInterruption = !active && latest?.turn?.id && latest.turn.id === evidence.latestTurn?.id
          && latest.turn.status === 'interrupted' && evidence.latestTurn.status === 'interrupted'
          && !codexThreadTurnStatusDirty.has(childId) && codexSnapshotScopeCurrent(latest.scope)
          && (!latest.rollout || codexSameRolloutProof(latest.rollout, codexRolloutProof({ path: latest.rollout.candidate })))
        const persistedInput = currentInterruption && latest.rollout
          ? codexThreadPersistedInputEvidence({ path: latest.rollout.candidate }, latest.turn) : null
        const interrupted = currentInterruption
          && codexConfirmInventoryBranchTerminal(rootId, childId, latest.turn, {
            status: evidence.status, live: active, pending: persistedInput?.pending,
            expectedStatus: 'interrupted', sequence: request.sequence
          })
        const terminal = interrupted || codexReadPrivateBranchTerminal(rootId, childId)
        const closedTurn = status === 'closed' && !active
          && terminal?.turnRef && terminal.turnRef === codexDesktopRequestCorrelation({ id: evidence.latestTurn?.id })
          ? evidence.latestTurn.id : ''
        evidence.spawnEdgeReadSequence = request.sequence
        if (status !== 'unknown') accepted += 1
        if (targeted) {
          const key = `codex-child:${codexPrivateBranchRef(rootId, childId)}`
          const directParentKey = parentId === rootId ? codexThreadKey(rootId) : `codex-child:${codexPrivateBranchRef(rootId, parentId)}`
          const turnKey = companionCausalKey('codex', key, terminal?.turnRef)
          members.push({
            memberRef: companionDiagnosticTaskRef('codex', key),
            taskRef: companionDiagnosticTaskRef('codex', codexThreadKey(rootId)),
            edgeParentRef: companionDiagnosticTaskRef('codex', directParentKey),
            ...(turnKey ? { turnRef: companionDiagnosticTaskRef('codex', `turn:${turnKey}`) } : {}),
            spawnStatus: status,
            reason,
            root: false
          })
        }
        if (evidence.spawnEdgeStatus === status && evidence.closedSpawnTurnId === closedTurn && !interrupted) continue
        evidence.spawnEdgeStatus = status
        evidence.closedSpawnTurnId = closedTurn
        if (closedTurn) codexDesktopRequestProjection?.codexDesktopReconcileOwnerTarget?.(codexDesktopBridge, childId)
        parents.add(rootId)
      }
      runtimeDiagnostics.record({
        level: 'info', scope: 'task-evidence', event: 'codex-spawn-edges', provider: 'codex', outcome,
        count: edges.length, durationMs: Date.now() - request.startedAt,
        details: { driver: driver || 'unavailable', affectedParents: parents.size, targeted, accepted, candidates: pairs.length }
      })
      if (targeted && companionTaskStateBridge) {
        noteCodexInventorySample('spawn-edge', 'sampled', {
          segment: 'targeted', segmentIndex: 2, segmentCount: 3,
          readCount: accepted, totalCount: pairs.length, truncated: accepted !== pairs.length,
          coverage: accepted === pairs.length ? 'complete' : accepted ? 'partial' : 'unknown',
          queuedAt: request.startedAt, emittedAt: Date.now(), durationMs: Date.now() - request.startedAt, members
        })
      }
      const roots = [...parents].map((parentId) => codexActivityInventory.get(parentId)).filter(Boolean)
      if (roots.length) emitCodexActivityDelta(roots, false, 'normal', [], {
        allowWithoutFingerprint: true, forcePrivateEvidence: true
      })
      if (!targeted && outcome === 'read' && remaining > 0) request.refresh = true
    }).catch(() => undefined).finally(() => {
      if (codexSpawnEdgeRead !== request) return
      codexSpawnEdgeRead = null
      if (request.refresh && request.domain === codexCausalDomain) codexRefreshSpawnEdgeEvidence()
    })
}

function codexSyncInventorySideTopology(relations, depths, rowById, turns, unreadIds, orphanCount = 0, attached, complete = true, targeted = false) {
  if (complete) {
    codexCompleteInventoryThreadIds = new Set(rowById.keys())
    for (const [threadId, parentThreadId] of [...codexInventorySideRelations]) {
      if (relations.get(threadId) === parentThreadId) continue
      codexForgetInventorySideRelation(threadId)
    }
  }
  const nextEvidence = new Map()
  const recoveredLiveByParent = new Map()
  for (const [threadId, parentThreadId] of relations) {
    if (codexRejectInternalReviewThread(threadId)) continue
    const desktopParent = codexDesktopSideRelations.get(threadId)
    const inventoryParent = codexInventorySideRelations.get(threadId)
    if (desktopParent && desktopParent !== parentThreadId || inventoryParent && inventoryParent !== parentThreadId) {
      codexForgetInventorySideRelation(threadId)
    }
    // A row that was previously standalone may already have a public action
    // alias. Once verified as a Side Chat it must not remain a direct-open
    // target while the new root-only package replaces an older Renderer row.
    for (const [alias, action] of codexThreadActions) {
      if (action.threadId === threadId) codexThreadActions.delete(alias)
    }
    const row = codexRecord(rowById.get(threadId))
    const statusSource = codexRecord(row.status)
    const connectorStatus = ['active', 'idle', 'notLoaded', 'systemError'].includes(statusSource.type)
      ? statusSource.type
      : 'notLoaded'
    const activeFlags = connectorStatus === 'active' && Array.isArray(statusSource.activeFlags)
      ? statusSource.activeFlags.filter((flag) => flag === 'waitingOnApproval' || flag === 'waitingOnUserInput')
      : []
    const turn = turns.latest.get(threadId)
    const rolloutLive = codexAppServerSideActivity(parentThreadId, threadId)
    if (rolloutLive?.fromRollout && (connectorStatus === 'active' && activeFlags.length
      || codexInventoryTurnFieldsModule?.compareInventoryTurns(rolloutLive.turn, turn) === 'newer')) {
      codexAppServerSideActivities.delete(threadId)
    }
    const plan = codexThreadPersistedPlanLifecycle(row, turn)
    codexReconcileInventorySideOpenedReadWithTurn(threadId, parentThreadId, turn)
    const previous = codexInventorySideBranchEvidence.get(threadId)
    const sameTurn = turn && previous?.parentThreadId === parentThreadId
      && (turn.id && previous.turnId ? turn.id === previous.turnId
        : codexTimestampMs(previous.turnStartedAt) === codexTimestampMs(turn.startedAt))
    const spawnEdgeParentId = validCodexThreadId(row.parentThreadId) && row.parentThreadId !== threadId
      ? row.parentThreadId : parentThreadId
    const retainedSpawnEdge = previous?.parentThreadId === parentThreadId && previous.spawnEdgeParentId === spawnEdgeParentId
      && (sameTurn && !(turn.status === 'inProgress' && previous.latestTurn?.status !== 'inProgress')
        || !turn && !previous.latestTurn)
    let terminal = codexReadPrivateBranchTerminal(parentThreadId, threadId)
    const repeatedTerminalTurn = turn?.id && terminal?.turnRef === codexDesktopRequestCorrelation({ id: turn.id })
    const machine = codexSubagentDiscovery?.codexIsMachineRunThread?.(threadId) === true
    const turnLive = turn?.status === 'inProgress' && !repeatedTerminalTurn
      && (connectorStatus === 'active' || !machine && turns.readSucceededIds?.has(threadId) === true)
    if (turnLive && connectorStatus !== 'active') {
      recoveredLiveByParent.set(parentThreadId, (recoveredLiveByParent.get(parentThreadId) || 0) + 1)
    }
    const persistedWaiting = connectorStatus === 'active' && activeFlags.length > 0 && turn?.status !== 'inProgress'
    const activeEvidenceSequence = turnLive
      ? sameTurn && Number(previous?.activeEvidenceSequence) > 0
        ? previous.activeEvidenceSequence
        : codexNextLiveEvidenceSequence()
      : 0
    if (inventoryParent !== parentThreadId || previous?.nativeAttachedParent !== (row.attachedToThreadId || '')
      || previous?.spawnEdgeParentId !== spawnEdgeParentId) {
      codexTargetedInventoryFences.delete(threadId)
      codexInventoryRelationRevision += 1
    }
    codexInventorySideRelations.set(threadId, parentThreadId)
    if (turnLive) {
      codexForgetPrivateBranchTerminal(parentThreadId, threadId)
      terminal = null
    } else if (!row.attachmentReadFailed && turns.readSucceededIds?.has(threadId) === true
      && ['completed', 'interrupted', 'failed'].includes(turn?.status)) {
      const interrupted = turn?.status === 'interrupted'
      const pending = persistedWaiting || interrupted && codexThreadPersistedInputEvidence(row, turn)?.pending
      terminal = codexConfirmInventoryBranchTerminal(parentThreadId, threadId, turn, {
        status: connectorStatus, live: codexAppServerActiveDominates(codexAppServerSideActivity(parentThreadId, threadId), []),
        pending, expectedStatus: turn.status, ordinarySide: interrupted && row.threadSource === 'user' && !machine
      }) || terminal
    }
    // Raw native membership only; machine-run and opened-read resolution live
    // in codexDesktopUnreadObservation, which the branch projection asks first.
    const unreadKnown = unreadIds instanceof Set
    const nativeAttachedParent = row.attachedToThreadId || ''
    // An unloaded Desktop Side can have a weak, untimed interruption while
    // its actual owner is still writing. Require a verified native attachment
    // and a matching user row before applying the live rollout rules to it.
    const verifiedAttachedParent = nativeAttachedParent && attached?.verified && !row.attachmentReadFailed
      && attached.parents.get(threadId) === nativeAttachedParent && row.threadSource === 'user'
      && codexSubagentDiscovery?.codexGetThreadSourceIdentity?.(threadId) === 'human'
      ? nativeAttachedParent : ''
    const attachedRead = nativeAttachedParent && attached?.parents.get(threadId) === nativeAttachedParent
      ? attached.receipts.get(threadId) : null
    const evidence = {
      ...plan,
      parentThreadId,
      nativeAttachedParent,
      verifiedAttachedParent,
      ...(attachedRead ? { attachedRead } : {}),
      ...(nativeAttachedParent ? { attachedMetadata: { id: threadId, threadSource: 'user',
        attachedToThreadId: nativeAttachedParent, ...(typeof row.path === 'string' ? { path: row.path } : {}) } } : {}),
      latestTurn: turn,
      spawnEdgeParentId,
      spawnEdgeBasis: retainedSpawnEdge ? previous.spawnEdgeBasis : codexNextLiveEvidenceSequence(),
      ...(retainedSpawnEdge ? {
        spawnEdgeStatus: previous.spawnEdgeStatus,
        spawnEdgeReadSequence: previous.spawnEdgeReadSequence,
        closedSpawnTurnId: turnLive ? '' : previous.closedSpawnTurnId
      } : {}),
      status: turnLive || persistedWaiting ? 'active' : connectorStatus,
      activeFlags,
      statusAuthority: turnLive ? 'app-server-live' : persistedWaiting ? 'persisted-decision' : 'connector',
      activityEvidence: turnLive ? 'activity-event' : 'initial-snapshot',
      activeEvidenceSequence,
      unreadKnown,
      hasUnreadTurn: unreadKnown && unreadIds.has(threadId),
      turnId: typeof turn?.id === 'string' ? turn.id : '',
      turnStartedAt: codexTimestampMs(turn?.startedAt),
      turnStartedAtPrecisionMs: turn?.turnStartedAtPrecisionMs,
      lastTurnStatus: repeatedTerminalTurn && !turnLive && turn?.status === 'inProgress'
        ? terminal.lastTurnStatus : turn?.status || terminal?.lastTurnStatus || '',
      lastTurnEvidence: turnLive ? 'turn-started' : terminal?.lastTurnEvidence || 'inventory',
      terminalEvidenceSequence: Number(terminal?.terminalEvidenceSequence) || 0,
      terminalAt: Number(terminal?.terminalAt) || 0,
      idleConfirmed: terminal?.idleConfirmed === true,
      observedAt: Math.max(
        activeEvidenceSequence,
        Number(terminal?.terminalEvidenceSequence) || 0,
        Number(codexPrivateThreadGoalEvidence(threadId).goalEvidenceSequence) || 0
      )
    }
    nextEvidence.set(threadId, evidence)
  }
  if (complete) codexInventorySideBranchEvidence.clear()
  for (const [threadId, evidence] of nextEvidence) codexInventorySideBranchEvidence.set(threadId, evidence)
  if (!targeted) codexRefreshSpawnEdgeEvidence()
  else if (nextEvidence.size) codexRefreshSpawnEdgeEvidence(nextEvidence.keys())
  codexInventoryThreadTopologyModule?.codexRecordSideTopologyDecision(rowById.size, relations, depths, orphanCount, recoveredLiveByParent)
}

function codexPrivateBranchEvidence(parentThreadId, known) {
  if (!validCodexThreadId(parentThreadId) || !known || typeof known.key !== 'string') return null
  const bridge = codexDesktopBridge
  const ownShadow = bridge?.shadows?.get(parentThreadId)
  const childEntries = [...(codexSideMembersForRoot(parentThreadId) || [])].flatMap(threadId => {
    const shadow = bridge?.sideShadows?.get(threadId)
    const currentShadow = shadow?.parentThreadId === parentThreadId ? shadow : null
    return currentShadow || codexSideParentThreadId(threadId) === parentThreadId ? [[threadId, currentShadow]] : []
  })
  const ownDesktopActivity = honorHostExternalProjection(
    parentThreadId,
    known,
    codexDesktopShadowActivity(ownShadow)
  )
  const appServerOwn = known.appServerLiveActive === true
    && Number(known.appServerLiveSequence) > 0
    && known.activityEvidence === 'activity-event'
    && codexAppServerActiveDominates(known, [ownShadow])
  const ownActivity = appServerOwn
    ? {
      status: 'active',
      activeFlags: [...(known.connectorActiveFlags || [])],
      waitingSince: known.connectorWaitingSince,
      planImplementationOnly: known.connectorPlanImplementationOnly === true
      }
    : ownDesktopActivity || {
        status: known.connectorStatus || 'notLoaded',
        activeFlags: [...(known.connectorActiveFlags || [])],
        waitingSince: known.connectorWaitingSince,
        planImplementationOnly: known.connectorPlanImplementationOnly === true
      }
  const rows = [{
    threadId: parentThreadId,
    activity: ownActivity,
    shadow: ownShadow,
    authority: appServerOwn
      ? 'app-server-live'
      : ownDesktopActivity
        ? 'desktop-live'
        : known.connectorStatusAuthority || 'connector',
    lane: appServerOwn ? 'app-server' : ownDesktopActivity ? 'desktop' : 'connector'
  }, ...childEntries.map(([threadId, shadow]) => {
    const sideActivity = codexAppServerSideActivity(parentThreadId, threadId)
    const appServerChild = codexAppServerActiveDominates(sideActivity, [shadow])
    const inventoryEvidence = codexInventorySideBranchEvidence.get(threadId)
    const desktopActivity = codexDesktopShadowActivity(shadow)
    return {
      threadId,
      activity: appServerChild
        ? sideActivity
        : desktopActivity || (inventoryEvidence
          ? {
              status: inventoryEvidence.status,
              activeFlags: [...(inventoryEvidence.activeFlags || [])],
              waitingSince: inventoryEvidence.waitingSince,
              planImplementationOnly: inventoryEvidence.planImplementationOnly === true
            }
          : sideActivity?.appServerLiveActive === false ? sideActivity : { status: 'notLoaded', activeFlags: [] }),
      shadow,
      inventoryEvidence,
      appServerActivity: appServerChild ? sideActivity : null,
      authority: appServerChild
        ? 'app-server-live'
        : desktopActivity ? 'desktop-live' : inventoryEvidence?.statusAuthority || 'unavailable',
      lane: appServerChild ? 'app-server' : 'desktop'
    }
  })]
  const branchIsLive = (row) => row.activity?.status === 'active' && (
    (row.authority === 'desktop-live'
      && (row.shadow?.activityEvidence === 'activity-event'
        || (row.activity?.activeFlags || []).length > 0
        || codexInventorySnapshotLiveSequence(parentThreadId, row.threadId, known, row.shadow) > 0))
    || (row.authority === 'app-server-live'
      && (row.appServerActivity || appServerOwn && row.threadId === parentThreadId
        || row.inventoryEvidence?.activityEvidence === 'activity-event'))
    || (row.authority === 'persisted-decision'
      && ((row.activity?.activeFlags || []).length > 0 || row.activity?.planImplementationOnly === true))
    || row.activity?.planImplementationOnly === true
    // Host extra-process connector-active is live before Desktop follow. The
    // official follow of these ids is notLoaded, which must not strip flags.
    || codexhostDiscovery?.isExternalThreadId?.(row.threadId) === true
  )
  const exactParentTerminal = ['completed', 'interrupted', 'failed'].includes(known.lastTurnStatus)
    && ['turn-completed', 'targeted-after-exit', 'snapshot-corroborated'].includes(known.lastTurnEvidence)
  const branches = rows.map((row) => {
    const live = branchIsLive(row)
    const sourceIdentity = codexSubagentDiscovery?.codexGetThreadSourceIdentity?.(row.threadId) || 'unknown'
    const sourceRecoveryKey = codexPrivateBranchTerminalKey(parentThreadId, row.threadId)
    if (row.threadId !== parentThreadId && sourceIdentity === 'unknown'
      && !codexSourceIdentityPublishes.has(sourceRecoveryKey)
      && typeof codexSubagentDiscovery?.codexRecoverThreadSourceIdentity === 'function') {
      const sourceDomain = codexCausalDomain
      const pending = codexSubagentDiscovery.codexRecoverThreadSourceIdentity(row.threadId).then((identity) => {
        if (!identity || identity === 'unknown' || sourceDomain !== codexCausalDomain
          || codexActivityInventory.get(parentThreadId) !== known
          || codexInventorySideRelations.get(row.threadId) !== parentThreadId
            && codexDesktopSideRelations.get(row.threadId) !== parentThreadId) return
        if (identity === 'machine') codexRefreshSpawnEdgeEvidence([row.threadId])
        emitCodexActivityDelta([{ ...known, readStateOnly: true }], false, 'normal', [], {
          allowWithoutFingerprint: true, forcePrivateEvidence: true, unreadOnly: true
        })
      }).catch(() => undefined).finally(() => {
        if (codexSourceIdentityPublishes.get(sourceRecoveryKey) === pending) codexSourceIdentityPublishes.delete(sourceRecoveryKey)
      })
      codexSourceIdentityPublishes.set(sourceRecoveryKey, pending)
    }
    const activeSequence = row.lane === 'app-server'
      ? row.appServerActivity?.appServerLiveSequence || Number(known.appServerLiveSequence) || Number(known.activeEvidenceSequence) || 0
      : Math.max(
          Number(row.shadow?.activityEventSequence) || 0,
          codexInventorySnapshotLiveSequence(parentThreadId, row.threadId, known, row.shadow),
          Number(row.inventoryEvidence?.activeEvidenceSequence) || 0
        )
    let terminal = codexReadPrivateBranchTerminal(parentThreadId, row.threadId)
    if (terminal?.causalDomain !== codexCausalDomain) terminal = null
    if (!terminal && row.threadId === parentThreadId && exactParentTerminal) {
      terminal = codexDesktopActivityResolution?.codexDesktopMainTerminalFallback(known, activeSequence)
      if (terminal) terminal = { ...terminal,
        turnRef: codexDesktopRequestCorrelation({ id: known.lastTurnId }) || '', causalDomain: codexCausalDomain }
    }
    const idleConfirmed = Boolean(terminal) && (
      terminal.idleConfirmed === true
      || row.activity?.status === 'idle'
      || row.threadId === parentThreadId && known.idleConfirmed === true
    )
    const goalEvidence = codexPrivateThreadGoalEvidence(row.threadId)
    const plan = row.threadId === parentThreadId ? known : row.inventoryEvidence
    const cachedTurn = codexThreadTurnStatusCache.get(row.threadId)?.turn
    const liveSideTurn = row.appServerActivity?.turn || (row.threadId === parentThreadId && known.turnPredecessorId
      ? { id: known.lastTurnId, predecessorId: known.turnPredecessorId } : cachedTurn)
    const inventoryTurnRef = row.appServerActivity
      ? codexDesktopRequestCorrelation({ id: row.inventoryEvidence?.turnId }) : ''
    const branchTurnRef = codexDesktopRequestCorrelation({ id: row.lane === 'app-server'
      ? row.threadId === parentThreadId ? known.lastTurnId : liveSideTurn?.id
      : row.inventoryEvidence?.lastTurnStatus ? row.inventoryEvidence.turnId
        : row.threadId === parentThreadId ? known.connectorLastTurnStatus ? known.connectorLastTurnId : known.lastTurnId : '' })
    const turnFields = codexDesktopActivityResolution?.codexDesktopBranchTurnFields(row, known, {
      terminal, live, activeSequence, idleConfirmed, causalDomain: codexCausalDomain, main: row.threadId === parentThreadId,
      turnRef: branchTurnRef,
      inventoryTurnRef,
      latestTurnRef: codexDesktopRequestCorrelation({ id: liveSideTurn?.id }),
      latestTurnPredecessorRef: codexDesktopRequestCorrelation({ id: liveSideTurn?.predecessorId }),
      liveTurnStartedAt: row.threadId === parentThreadId ? known.lastTurnStartedAt : liveSideTurn?.startedAt,
      liveTurnStartedAtPrecisionMs: row.threadId === parentThreadId ? known.turnStartedAtPrecisionMs : liveSideTurn?.turnStartedAtPrecisionMs
    }) || {}
    const tracker = codexRolloutDecisionTrackers.get(row.threadId)
    const question = (tracker?.decisionState?.plan || codexThreadPendingPlanCache.get(tracker?.candidate))?.questionCard
    const questionCardRef = question && turnFields.lastTurnStatus === 'completed'
      && !['machine', 'guardian_review'].includes(sourceIdentity)
      && !codexhostDiscovery?.isExternalThreadId?.(row.threadId)
      && turnFields.turnRef === codexDesktopRequestCorrelation({ id: question.turnId })
      ? codexDesktopRequestCorrelation({ id: question.itemId }) : ''
    const questionInput = tracker && codexThreadPendingInputCache.get(tracker.candidate)
    const localQuestionTurn = turnFields.turnRef && sourceIdentity === 'human'
      && !codexhostDiscovery?.isExternalThreadId?.(row.threadId)
    const questionEvidence = localQuestionTurn && codexDesktopRequestProjection?.codexDesktopQuestionEvidence(
      row.threadId, row.shadow, questionInput, turnFields.turnRef)
    const desktopUnread = codexDesktopUnreadObservation(bridge, row.threadId === parentThreadId ? known : null,
      row.threadId, row.shadow)
    const main = row.threadId === parentThreadId
    const completionRead = sourceIdentity === 'human' && turnFields.lastTurnStatus === 'completed'
      && (main ? codexRootCompletionRead(known, bridge)
        : row.inventoryEvidence?.attachedRead)
    const receiptMatches = completionRead && turnFields.turnRef
      && turnFields.turnRef === codexDesktopRequestCorrelation({ id: completionRead.turnId })
    const opened = receiptMatches && codexDesktopOpenedReadAcknowledgements.get(row.threadId)?.turnId === completionRead.turnId
    const directRead = receiptMatches && bridge?.state === 'connected' && bridge.liveUnread.get(row.threadId)
    let unread = desktopUnread
    if (opened) unread = { hasUnreadTurn: false, unreadAuthority: 'desktop-live' }
    else if (directRead && directRead.turnRef === turnFields.turnRef && directRead.readObservedAt >= completionRead.requestedAt) {
      unread = { hasUnreadTurn: directRead.hasUnreadTurn === true, unreadAuthority: 'desktop-live' }
    } else if (receiptMatches && (!main || unread.unreadAuthority === 'unavailable')) {
      unread = { hasUnreadTurn: completionRead.unread, unreadAuthority: 'desktop-persisted' }
    } else if (unread.unreadAuthority === 'unavailable' && row.inventoryEvidence?.unreadKnown === true) {
      unread = { hasUnreadTurn: row.inventoryEvidence.hasUnreadTurn === true, unreadAuthority: 'desktop-persisted' }
    }
    const machineWithSpawn = sourceIdentity === 'machine' && row.inventoryEvidence?.parentThreadId === parentThreadId
      && row.inventoryEvidence.spawnEdgeStatus !== undefined
    const exactTerminal = terminal?.turnRef && terminal.turnRef === turnFields.turnRef
      && terminal.lastTurnStatus === turnFields.lastTurnStatus
    const closedMachineRun = machineWithSpawn && row.inventoryEvidence.spawnEdgeStatus === 'closed'
      && exactTerminal && !live && row.inventoryEvidence.turnId
      && terminal.turnRef === codexDesktopRequestCorrelation({ id: row.inventoryEvidence.turnId })
    const machineRunCoverageCurrent = machineWithSpawn && bridge?.state === 'connected'
      && [[parentThreadId, ownShadow], [row.threadId, row.shadow]].every(([threadId, shadow]) => {
        const stream = bridge.streamProtocolFor(threadId)
        return shadow?.requestSetComplete === true && !shadow.ownerDisconnectedAt
          && stream?.available === true && stream.generation === bridge.streamGeneration
          && stream.ownerClientId === shadow.ownerClientId
      })
    const machineRunInterruptedAt = sourceIdentity === 'machine' && turnFields.lastTurnStatus === 'interrupted'
      && exactTerminal
      ? terminal.sideInterruptedAt : undefined
    if (machineRunInterruptedAt) {
      turnFields.terminalAt = machineRunInterruptedAt
      turnFields.terminalAtPrecisionMs = terminal.interruptedAtPrecisionMs
    }
    const planReady = plan?.planReady === true && (!turnFields.turnStartedAt
      || turnFields.turnStartedAt <= plan.planLifecycleRevision)
    const exactBranchLive = Boolean(row.appServerActivity) || appServerOwn && row.threadId === parentThreadId
    const terminalDecision = row.shadow && terminal && terminal.causalDomain === codexCausalDomain
      ? codexDesktopActivityResolution?.codexDesktopCanonicalTerminalDecision(row.shadow, {
          terminal,
          branchTurnStartedAt: exactBranchLive
            ? row.threadId === parentThreadId ? known.lastTurnStartedAt : liveSideTurn?.startedAt
            : turnFields.turnStartedAt,
          branchTurnRef: exactBranchLive ? codexDesktopRequestCorrelation({ id: row.threadId === parentThreadId
            ? known.lastTurnId : liveSideTurn?.id }) : turnFields.turnRef,
          branchLiveExact: exactBranchLive,
          branchLiveSequence: activeSequence
        }) : null
    const nodeKey = row.threadId === parentThreadId ? known.key : `codex-child:${codexPrivateBranchRef(parentThreadId, row.threadId)}`
    const causalKey = companionCausalKey('codex', nodeKey, turnFields.turnRef)
    const turnPredecessorKey = companionCausalKey('codex', nodeKey, turnFields.turnPredecessorRef)
    const relationOnly = row.threadId !== parentThreadId
      && (codexInventorySideRelations.get(row.threadId) === parentThreadId
        || codexDesktopSideRelations.get(row.threadId) === parentThreadId)
      && !live && !terminal && !row.shadow?.requests?.length && !row.inventoryEvidence?.activeFlags?.length
      && !turnFields.turnRef && !turnFields.turnStartedAt && !turnFields.lastTurnStatus && !turnFields.terminalAt
      && (goalEvidence.goalSource === 'unobserved' || goalEvidence.goalStatus === 'none' && goalEvidence.goalFreshness === 'fresh')
      && !planReady && !row.activity?.planImplementationOnly
    const emptySideHistory = row.threadId === parentThreadId ? null
      : codexThreadTurnStatusCache.get(row.threadId)?.emptySideHistory
    const contradictsEmptyHistory = row.activity?.status === 'active' || row.activity?.status === 'systemError'
      || sourceIdentity === 'machine' || sourceIdentity === 'guardian_review'
      || row.shadow?.currentCanonicalTurn?.turnRef || row.shadow?.liveTurnRunning
      || row.shadow?.requests?.length || planReady || row.activity?.planImplementationOnly
      || goalEvidence.goalFreshness === 'fresh' && goalEvidence.goalStatus !== 'none'
      || row.shadow?.nativeTurnSubmissions?.some((settled) => settled !== true)
      || terminal || turnFields.turnRef || turnFields.lastTurnStatus
    let emptyTurnHistory = false
    if (emptySideHistory) {
      emptyTurnHistory = !contradictsEmptyHistory && emptySideHistory.parentThreadId === parentThreadId
        && codexSideHistoryScopeCurrent(emptySideHistory)
        && (!emptySideHistory.rollout || codexSideHistoryRolloutCurrent(emptySideHistory.rollout))
      if (!emptyTurnHistory) codexThreadTurnStatusCache.delete(row.threadId)
    }
    codexRuntimeDiagnostics?.stateEvidence?.('member-unread-eligibility', companionDiagnosticTaskRef('codex', nodeKey), {
      sourceIdentity, eligible: sourceIdentity === 'machine' || sourceIdentity === 'guardian_review' ? false : sourceIdentity === 'human' ? true : null,
      unreadKnown: unread.unreadAuthority !== 'unavailable', unread: unread.hasUnreadTurn === true,
      unreadAuthority: unread.unreadAuthority || 'unavailable'
    })
    codexRuntimeDiagnostics?.stateEvidence?.('branch-activity-evidence', companionDiagnosticTaskRef('codex', nodeKey), {
      turnRef: turnFields.turnRef || '', status: turnFields.lastTurnStatus || 'unknown',
      turnStartedAt: turnFields.turnStartedAt || 0, timestampSource: turnFields.turnStartedAtSource || 'unknown',
      terminalAt: turnFields.terminalAt || 0, terminalAtPrecisionMs: turnFields.terminalAtPrecisionMs || 0,
      activeSequence: turnFields.activeEvidenceSequence || 0, terminalSequence: turnFields.terminalEvidenceSequence || 0,
      relationOnly, emptyTurnHistory, goalSource: goalEvidence.goalSource, goalSequence: goalEvidence.goalEvidenceSequence || 0,
      terminalDecision: terminalDecision?.reason || 'unavailable', domainRef: codexCausalDomain
    })
    return {
      ref: codexPrivateBranchRef(parentThreadId, row.threadId),
      branchKind: row.threadId === parentThreadId ? 'main' : 'side',
      closedMachineRun: machineWithSpawn ? Boolean(closedMachineRun) : undefined,
      machineRunCoverageCurrent: machineWithSpawn ? machineRunCoverageCurrent : undefined,
      machineRunInterruptedAt,
      relationOnly,
      emptyTurnHistory,
      ordinarySideInterruptedAt: exactTerminal && turnFields.lastTurnStatus === 'interrupted'
        && row.shadow?.ephemeral !== true && !['machine', 'guardian_review'].includes(sourceIdentity)
        ? terminal.ordinarySideInterruptedAt : undefined,
      topologyExact: row.threadId === parentThreadId
        || codexInventorySideRelations.get(row.threadId) === parentThreadId
        || codexDesktopSideRelations.get(row.threadId) === parentThreadId,
      topologyAuthority: codexInventorySideRelations.get(row.threadId) === parentThreadId
        ? 'codex-app-server-inventory' : 'codex-desktop-side',
      unreadKnown: unread.unreadAuthority !== 'unavailable',
      hasUnreadTurn: unread.hasUnreadTurn === true,
      unreadEligible: sourceIdentity === 'machine' || sourceIdentity === 'guardian_review' ? false : sourceIdentity === 'human' ? true : null,
      causalKey,
      ...(turnPredecessorKey ? { turnPredecessorKey } : {}),
      causalDomain: causalKey ? codexCausalDomain : '',
      terminalSnapshotRevision: terminalDecision?.turn?.turnRef === turnFields.turnRef ? row.shadow.revision : -1,
      status: row.activity?.status || 'notLoaded',
      groupActivityConfirmed: row.threadId === parentThreadId && known.groupActivityConfirmed === true
        && !(row.shadow?.activityEvidence === 'activity-event' && row.activity?.status !== 'active'),
      connectorOnly: row.threadId === parentThreadId && known.connectorOnly === true && row.lane === 'connector',
      submissionPending: row.shadow?.nativeTurnSubmissions?.some((terminal) => terminal !== true) === true,
      orderedTurnStart: row.lane === 'app-server' && (row.appServerActivity?.turn?.status === 'inProgress'
        || row.threadId === parentThreadId && known.orderedTurnStart === true),
      statusAuthority: row.authority,
      activityEvidence: row.shadow?.activityEvidence === 'activity-event'
        || row.lane === 'app-server'
        || row.inventoryEvidence?.activityEvidence === 'activity-event'
        ? 'activity-event'
        : 'initial-snapshot',
      activeFlags: live ? [...(row.activity?.activeFlags || [])] : [],
      waitingResolvedSequence: row.threadId === parentThreadId ? 0
        : Math.max(Number(terminal?.terminalEvidenceSequence) || 0,
          row.activity?.status !== 'active' ? Number(codexAppServerSideActivity(parentThreadId, row.threadId)?.appServerLiveSequence) || 0 : 0),
      planImplementationOnly: row.activity?.planImplementationOnly === true,
      planReady: planReady || row.activity?.planImplementationOnly === true,
      planLifecycleState: plan?.planLifecycleState === 'cleared'
        ? 'cleared'
        : planReady || row.activity?.planImplementationOnly === true ? 'ready' : 'unknown',
      planLifecycleRevision: Number(plan?.planLifecycleRevision) || 0,
      ...(['cancel', 'execution-start', 'archive', 'removal'].includes(plan?.planClearReason)
        ? { planClearReason: plan.planClearReason }
        : {}),
      ...goalEvidence,
      ...turnFields,
      ...(questionCardRef ? { questionCardRef } : {}),
      ...questionEvidence,
      waitingSince: Number(row.activity?.waitingSince) || 0,
      transitionAt: live
        ? Math.max(
            Number(row.activity?.waitingSince) || 0,
            Number(row.activity?.desktopActiveSince) || 0,
            Number(row.inventoryEvidence?.turnStartedAt) || 0,
            row.threadId === parentThreadId ? Number(known.lastTurnStartedAt) || 0 : 0
          )
        : Math.max(Number(terminal?.terminalAt) || 0, Number(terminal?.turnStartedAt) || 0),
      observedAt: Math.max(
        Number(row.shadow?.activityRevision) || 0,
        activeSequence,
        Number(terminal?.terminalEvidenceSequence) || 0,
        Number(terminal?.observedAt) || 0,
        Number(row.inventoryEvidence?.observedAt) || 0,
        Number(known.terminalEvidenceSequence) || 0,
        Number(known.activityRevision) || 0,
        Number(goalEvidence.goalEvidenceSequence) || 0
      )
    }
  })
  return {
    key: known.key,
    complete: true,
    observedAt: Math.max(0, ...branches.map((branch) => Number(branch.observedAt) || 0)),
    branches
  }
}

function codexThreadAlias(threadId, now, metadata = {}) {
  const key = codexThreadKey(threadId)
  if (codexRetiredThreadIds.has(threadId)) return { key, alias: '' }
  if (metadata.sourceFingerprint) cacheCompanionCodexOpenTarget(key, threadId, metadata.sourceFingerprint)
  for (const [alias, entry] of codexThreadActions) {
    if (entry.expiresAt <= now) codexThreadActions.delete(alias)
    else if (entry.key === key && entry.threadId === threadId) {
      entry.expiresAt = now + CODEX_THREAD_ALIAS_TTL_MS
      entry.projectKey = metadata.projectKey || entry.projectKey || ''
      entry.sourceFingerprint = metadata.sourceFingerprint || entry.sourceFingerprint || ''
      entry.cwd = metadata.cwd || entry.cwd || ''
      if (metadata.codexhostExternal === true) entry.codexhostExternal = true
      return { key, alias }
    }
  }
  const alias = `ct_${crypto.randomBytes(18).toString('base64url')}`
  codexThreadActions.set(alias, {
    key,
    threadId,
    expiresAt: now + CODEX_THREAD_ALIAS_TTL_MS,
    projectKey: metadata.projectKey || '',
    sourceFingerprint: metadata.sourceFingerprint || '',
    cwd: metadata.cwd || '',
    ...(metadata.codexhostExternal === true ? { codexhostExternal: true } : {})
  })
  return { key, alias }
}

function codexNativeString(value, maximum = 240) {
  return typeof value === 'string' && value.length > 0 && value.length <= maximum && !/[\u0000-\u001f]/.test(value) ? value : ''
}

function codexNormalizeNativeRoot(value) {
  if (typeof value !== 'string' || !value.trim()) return ''
  const pathApi = process.platform === 'win32' ? path.win32 : path
  if (!pathApi.isAbsolute(value)) return ''
  let normalized = pathApi.normalize(value)
  try {
    if (fs.existsSync(normalized)) normalized = fs.realpathSync(normalized)
  } catch {}
  normalized = pathApi.normalize(normalized).replace(/[\\/]+$/, '') || pathApi.parse(normalized).root
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function codexNativeStatePaths() {
  return codexNativeStatePathsModule
    ? codexNativeStatePathsModule.codexNativeStatePaths()
    : { codexHome: '', primary: '', backup: '' }
}

function readCodexNativeRegistry(options) {
  if (!codexNativeRegistry) throw codexError('protocol-error', 'Codex native project state is unavailable')
  return codexNativeRegistry.readCodexNativeRegistry(options)
}

/** The desktop unread set flips whole groups when its read outcome flips, so
 * transitions (ok<->failed, size changes) are logged; steady reads are not. */
let codexDesktopUnreadReadLastLine = ''
function codexNoteDesktopUnreadRead(outcome, size, reason = '') {
  const line = `${outcome}:${size}:${reason}`
  if (line === codexDesktopUnreadReadLastLine) return
  codexDesktopUnreadReadLastLine = line
  runtimeDiagnostics.record({
    level: outcome === 'ok' ? 'info' : 'error',
    scope: 'task-evidence',
    event: 'desktop-unread-read',
    outcome,
    provider: 'codex',
    details: { size, reason, bindingKnown: Boolean(codexDesktopBridge?.readStateBinding) }
  })
}

function readCodexDesktopUnreadIds() {
  try {
    const result = readCodexDesktopUnreadIdsInner()
    codexNoteDesktopUnreadRead('ok', result.size)
    return result
  } catch (error) {
    codexNoteDesktopUnreadRead('failed', -1, codexDesktopShadow?.codexDesktopUnreadReadFailureReason?.(error) || 'read-failed')
    throw error
  }
}

function readCodexDesktopUnreadIdsInner() {
  const { primary } = codexNativeStatePaths()
  const sqliteState = codexDesktopOpenObservation?.unreadStorage?.snapshot(primary)
  let parsed = sqliteState
  if (parsed === null) throw codexError('protocol-error', 'Codex desktop unread database is unavailable')
  if (parsed === undefined) {
    const stat = fs.statSync(primary)
    if (!stat || typeof stat.size !== 'number' || stat.size <= 0 || stat.size > CODEX_NATIVE_STATE_MAX_BYTES) {
      throw codexError('protocol-error', 'Codex desktop unread state is invalid')
    }
    try { parsed = JSON.parse(fs.readFileSync(primary, 'utf8')) } catch {
      throw codexError('protocol-error', 'Codex desktop unread state is invalid')
    }
  }
  const state = codexRecord(parsed)
  const pinMirror = state['pinned-thread-ids']
  const pinLine = Array.isArray(pinMirror) ? pinMirror.filter(validCodexThreadId).slice(0, 500).join(',')
    : pinMirror === undefined ? '' : null
  codexDesktopBridge?.notePinMirror?.(pinLine)
  if (state['electron-thread-read-state-v1'] !== undefined && state['electron-renderer-content-owner'] === 'signed-out'
    && codexDesktopBridge?.state !== 'connected') {
    codexDesktopBridge?.unreadRecovery?.clear(codexDesktopBridge, true)
    const failure = codexError('protocol-error', 'Codex desktop unread binding is unavailable')
    failure.unreadFailureReason = 'binding-unavailable'
    throw failure
  }
  codexDesktopBridge?.unreadRecovery?.bootstrapBinding?.(codexDesktopBridge, parsed)
  const retainedBinding = codexDesktopBridge?.readStateBinding
  const requireOwner = Boolean(sqliteState && retainedBinding && state['electron-thread-read-state-v1'] !== undefined
    && codexDesktopBridge?.state !== 'connected')
  let local
  try {
    const binding = codexDesktopShadow?.codexDesktopPersistedReadBinding(parsed, retainedBinding, requireOwner)
    local = codexDesktopShadow?.parseCodexDesktopUnreadState(parsed, binding)
  } catch (error) {
    if (error?.unreadBindingConflict) codexDesktopBridge?.unreadRecovery?.clearPersistedBaseline?.(codexDesktopBridge)
    const failure = codexError('protocol-error', 'Codex desktop unread state is invalid')
    failure.unreadFailureReason = codexDesktopShadow?.codexDesktopUnreadReadFailureReason?.(error) || 'read-failed'
    failure.unreadSourceFingerprint = codexDesktopBridge?.unreadRecovery?.fingerprint(parsed) || ''
    throw failure
  }
  if (!Array.isArray(local) || local.length > 100_000 || local.some((threadId) => !validCodexThreadId(threadId))) {
    throw codexError('protocol-error', 'Codex desktop unread state is invalid')
  }
  const ids = new Set(local)
  Object.defineProperty(ids, 'unreadLine', {
    value: [...ids].sort().join(','),
    enumerable: false
  })
  return ids
}

// A failed load leaves the runtime phase unknown rather than misread: the
// caller already widens its evidence search on an unknown result.
function codexRolloutRuntimeStateText(text, appendedBytes, orderedTurn, observedTurnId) {
  return codexRolloutRuntimeState
    ? codexRolloutRuntimeState.codexRolloutRuntimeStateText(text, appendedBytes, orderedTurn, observedTurnId)
    : { known: false, phase: 'unknown', edge: 'none', startedAt: 0, edgeAt: 0 }
}

function codexPathInside(root, candidate) {
  return codexNativeStatePathsModule ? codexNativeStatePathsModule.codexPathInside(root, candidate) : false
}

function codexThreadRolloutCandidate(thread) {
  return codexNativeStatePathsModule ? codexNativeStatePathsModule.codexThreadRolloutCandidate(thread) : null
}

function codexReadRolloutTail(candidate, stat, maximumBytes, sample) {
  return codexNativeStatePathsModule?.readRolloutTail(candidate, stat, maximumBytes, sample) ?? ''
}

function codexThreadPersistedInputEvidence(thread, lastTurn, options = {}) {
  const blocking = ['interrupted', 'failed', 'inProgress'].includes(lastTurn?.status)
  if (!thread || typeof thread.path !== 'string'
    || !blocking && (lastTurn?.status !== 'completed' || !lastTurn.id)) return null
  const rollout = options.rollout || codexThreadRolloutCandidate(thread)
  if (!rollout) return null
  const { candidate, stat } = rollout
  const cached = codexThreadPendingInputCache.get(candidate)
  const mtimeMs = codexTimestampMs(stat.mtimeMs)
  const needsRuntime = lastTurn.status === 'interrupted'
  const turnId = lastTurn.id || ''
  const maximumBytes = (options.targeted && codexNativeStatePathsModule?.rolloutTailCacheBytes) || CODEX_ROLLOUT_PENDING_INPUT_TAIL_BYTES
  if (cached && cached.dev === stat.dev && cached.ino === stat.ino && cached.size === stat.size && cached.mtimeMs === mtimeMs
    && cached.turnId === turnId && (!blocking || cached.blockingChecked) && (!needsRuntime || cached.runtime)
    && (!options.targeted || cached.asyncQuestionCovered || cached.readStart <= Math.max(0, stat.size - maximumBytes))) return cached
  const sample = options.sample || {}
  const text = options.sample ? options.text : codexReadRolloutTail(candidate, stat, maximumBytes, sample)
  // A failed read has no range. Never advance the signature on that result.
  if (sample.start === undefined) return null
  const seed = sample.start > 0 && codexNativeStatePathsModule.continuousRolloutInput(stat, mtimeMs, turnId, sample, cached)
  const state = blocking || options.targeted || seed?.asyncQuestionEdges?.length || seed?.asyncQuestionTerminal || seed?.asyncQuestionFinalAnswer
    || text.includes('"questions"') || text.includes('<send_user_message_question_reply>')
    ? codexRolloutPendingUserInputStateText(text, undefined, turnId,
      seed?.asyncQuestionEdges, seed?.asyncQuestionTerminal, seed?.asyncQuestionIdentityOverflow, seed?.asyncQuestionFinalAnswer)
    : {}
  const inputCurrent = blocking && (!turnId || state.turnId === turnId)
  const evidence = {
    dev: stat.dev,
    ino: stat.ino,
    size: stat.size,
    mtimeMs,
    turnId,
    blockingChecked: blocking,
    pending: inputCurrent && state.pending,
    waitingSince: inputCurrent ? state.waitingSince : 0,
    correlations: inputCurrent ? state.correlations : new Set(),
    requestCoverageRevision: codexNextLiveEvidenceSequence(),
    ...codexNativeStatePathsModule.rolloutInputSample(stat, sample, state, turnId, seed),
    ...(needsRuntime ? { runtime: codexRolloutRuntimeStateText(text, 0, undefined, turnId) } : {})
  }
  codexThreadPendingInputCache.set(candidate, evidence)
  return evidence
}

function codexInventoryTerminalEvidence(thread, turn, side = false) {
  if (turn.evidence) return turn.evidence
  if (turn.status === 'completed' && thread.codexhostExternal === true) return 'snapshot-corroborated'
  if (turn.status === 'failed' && (side || thread.codexhostExternal === true)) return 'targeted-after-exit'
  if (turn.status !== 'interrupted') return ''
  if (thread.codexhostExternal === true || side && (thread.status?.type === 'idle' || turn.interruptedAt > 0)) {
    return 'targeted-after-exit'
  }
  if (!side) {
    const terminal = codexTargetedRootTerminal(thread, turn)
    return terminal?.turn.status === turn.status ? terminal.evidence : ''
  }
  const runtime = codexThreadPersistedInputEvidence(thread, turn)?.runtime
  const abort = codexDesktopActivityResolution?.codexDesktopUnloadedSideTerminal(turn, runtime)
  return abort?.id === turn.id && abort?.interruptedAt > 0 ? 'targeted-after-exit' : ''
}

function codexTargetedRootTerminal(thread, turn, known, bridge = codexDesktopBridge) {
  if (!turn?.id || !['completed', 'interrupted', 'failed'].includes(turn.status)) return null
  const owner = bridge?.shadows?.get(thread.id)
  if (owner?.canonicalLatestComplete && codexHotUpdateConnectionEvidence(bridge, thread.id, owner)?.connectionMode === 'normal'
    && owner.currentCanonicalTurn?.turnRef === codexDesktopRequestCorrelation({ id: turn.id })
    && owner.currentCanonicalTurn.status === turn.status) return { turn, evidence: 'snapshot-corroborated' }
  const rollout = codexRolloutProof(thread)
  const cached = rollout && codexThreadPendingInputCache.get(rollout.candidate)
  const runtime = cached?.runtime?.observedTurnId === turn.id && codexSameRolloutProof(rollout, { candidate: rollout.candidate, ...cached })
    ? cached.runtime : rollout && codexRolloutRuntimeStateText(
      codexReadRolloutTail(rollout.candidate, rollout, CODEX_ROLLOUT_PENDING_INPUT_TAIL_BYTES), 0, undefined, turn.id)
  if (rollout && !codexSameRolloutProof(rollout, codexRolloutProof(thread))) return null
  const terminal = codexRolloutRuntimeState?.codexRolloutTerminalForInventory?.(runtime, turn)
  if (terminal) return { turn: terminal, evidence: 'turn-completed' }
  // Detached history can reliably supply an already persisted completion,
  // but idle/interrupted is also returned for a Turn still open in Desktop.
  const progressAt = runtime?.observedTurnProgressAt || 0
  if (turn.status !== 'completed' || !turn.completedAt
    || runtime?.phase === 'active' && runtime.turnId === turn.id
    || progressAt > turn.statusRequestedAt || progressAt >= turn.completedAt + (turn.terminalAtPrecisionMs || 1)
    || known && !codexInventoryTurnFieldsModule?.codexTurnReadIsCurrent(turn, known.statusReceivedAt)) return null
  return { turn, evidence: 'targeted-after-exit' }
}

function codexThreadPersistedPlanLifecycle(thread, lastTurn) {
  const empty = { known: false, planReady: false, planLifecycleState: 'unknown', planLifecycleRevision: 0, planClearReason: '', turnMode: 'unknown' }
  if (!lastTurn) return empty
  const rollout = codexThreadRolloutCandidate(thread)
  if (!rollout) return empty
  const { candidate, stat } = rollout
  const mtimeMs = codexTimestampMs(stat.mtimeMs)
  const cached = codexThreadPendingPlanCache.get(candidate)
  if (cached && cached.dev === stat.dev && cached.ino === stat.ino && cached.size === stat.size && cached.mtimeMs === mtimeMs) {
    codexThreadPersistedInputEvidence(thread, lastTurn, { rollout })
    return codexRolloutEvidence?.codexRolloutNormalizedPlanLifecycle(cached, lastTurn) || empty
  }
  let state = empty
  let sample
  let text = ''
  let sampledBytes = 0
  for (const maximumBytes of CODEX_ROLLOUT_PENDING_PLAN_TAIL_BYTES) {
    const attempt = {}
    const read = codexReadRolloutTail(candidate, stat, maximumBytes, attempt)
    if (attempt.start === undefined) continue
    sample = attempt
    sampledBytes = maximumBytes
    text = read
    state = codexRolloutPendingPlanStateText(text)
    if (state.known || maximumBytes >= stat.size) break
  }
  // Plan coverage can end before an unanswered Question in the same Turn.
  const inputCovered = sampledBytes >= Math.min(stat.size, CODEX_ROLLOUT_PENDING_INPUT_TAIL_BYTES)
    || Boolean(lastTurn.id && state.latestStartedTurnId === lastTurn.id)
  codexThreadPersistedInputEvidence(thread, lastTurn, { rollout, ...(inputCovered ? { sample, text } : {}) })
  const normalized = codexRolloutEvidence?.codexRolloutNormalizedPlanLifecycle(state) || empty
  if (sample) codexThreadPendingPlanCache.set(candidate, {
    dev: stat.dev,
    ino: stat.ino,
    size: stat.size,
    mtimeMs,
    pending: normalized.planReady,
    ...normalized,
    ...(state.questionCard ? { questionCard: state.questionCard } : {})
  })
  return codexRolloutEvidence?.codexRolloutNormalizedPlanLifecycle(normalized, lastTurn) || empty
}

function codexCloseRolloutFileWatcher(tracker) {
  const watcher = codexRolloutFileWatchers.get(tracker)
  codexRolloutFileWatchers.delete(tracker)
  try { watcher?.close() } catch {}
}

function codexCloseRolloutDecisionTracker(tracker) {
  if (!tracker) return
  codexDeferredRolloutObservations.delete(tracker)
  if (tracker.rolloutActivityTimer) clearTimeout(tracker.rolloutActivityTimer)
  tracker.rolloutActivityTimer = null
  codexCloseRolloutFileWatcher(tracker)
  try { tracker.watcher?.close() } catch {}
  tracker.watcher = null
  const statWatcher = tracker.statWatcher
  tracker.statWatcher = null
  if (statWatcher && typeof fs.unwatchFile === 'function') {
    try { fs.unwatchFile(tracker.candidate, statWatcher) } catch {}
  }
}

function codexClearRolloutDecisionTrackers() {
  if (codexRolloutProcessProbeTimer) clearTimeout(codexRolloutProcessProbeTimer)
  codexRolloutProcessProbeTimer = null
  codexRolloutProcessProbeGeneration += 1
  codexRolloutProcessProbeInFlight = false
  codexRolloutProcessProbePending = false
  for (const tracker of codexRolloutDecisionTrackers.values()) codexCloseRolloutDecisionTracker(tracker)
  codexRolloutDecisionTrackers.clear()
}

function codexRolloutDecisionState(candidate, stat, initialCorrelations, appendedBytes, knownTurnId, previousInput, orderedTurn) {
  const sample = {}
  const inputText = codexReadRolloutTail(candidate, stat, CODEX_ROLLOUT_PENDING_INPUT_TAIL_BYTES, sample)
  if (sample.start === undefined) return null
  const mtimeMs = codexTimestampMs(stat.mtimeMs)
  const cached = codexNativeStatePathsModule.continuousRolloutInput(stat, mtimeMs, knownTurnId, sample, codexThreadPendingInputCache.get(candidate))
  const continuous = sample.start <= stat.size - appendedBytes
  const seed = sample.start > 0 && (cached || (continuous ? previousInput : undefined))
  const input = codexRolloutPendingUserInputStateText(inputText, continuous ? initialCorrelations : undefined,
    knownTurnId, seed?.asyncQuestionEdges, seed?.asyncQuestionTerminal, seed?.asyncQuestionIdentityOverflow, seed?.asyncQuestionFinalAnswer)
  const runtime = codexRolloutRuntimeStateText(inputText, appendedBytes, orderedTurn, knownTurnId)
  let plan = { known: false, pending: false, planReady: false, planLifecycleState: 'unknown', planLifecycleRevision: 0, planClearReason: '', turnMode: 'unknown' }
  let planRead = false
  for (const maximumBytes of CODEX_ROLLOUT_PENDING_PLAN_TAIL_BYTES) {
    const attempt = {}
    const text = codexReadRolloutTail(candidate, stat, maximumBytes, attempt)
    if (attempt.start === undefined) continue
    planRead = true
    plan = codexRolloutPendingPlanStateText(text)
    if (plan.known || maximumBytes >= stat.size) break
  }
  const inputEvidence = {
    dev: stat.dev,
    ino: stat.ino,
    size: stat.size,
    mtimeMs,
    turnId: input.turnId,
    blockingChecked: true,
    pending: input.pending,
    waitingSince: input.waitingSince,
    correlations: input.correlations,
    requestCoverageRevision: codexNextLiveEvidenceSequence(),
    ...codexNativeStatePathsModule.rolloutInputSample(stat, sample, input, knownTurnId || input.turnId, seed),
    runtime
  }
  const normalizedPlan = codexRolloutEvidence?.codexRolloutNormalizedPlanLifecycle(plan, {}) || plan
  const planEvidence = planRead ? {
    dev: stat.dev,
    ino: stat.ino,
    size: stat.size,
    mtimeMs,
    pending: normalizedPlan.planReady === true,
    ...normalizedPlan,
    ...(plan.questionCard ? { questionCard: plan.questionCard } : {})
  } : null
  return { input, plan, runtime, inputEvidence, planEvidence }
}

function codexApplyRolloutLiveActive(tracker, known, runtime) {
  const previousTurnId = known.lastTurnId
  const sameTurn = runtime.turnId ? previousTurnId === runtime.turnId : !previousTurnId && !runtime.startAppended
  if (previousTurnId && !sameTurn && (!runtime.turnId || codexInventoryTurnFieldsModule?.compareInventoryTurns(known, {
    id: runtime.turnId, startedAt: runtime.startedAt,
    turnStartedAtPrecisionMs: runtime.turnStartedAtPrecisionMs, predecessorId: runtime.predecessorId
  }) !== 'newer')) return false
  const sameDomain = tracker.rolloutLiveDomain === codexCausalDomain
  if (sameTurn && sameDomain && tracker.rolloutLiveSequence
    && tracker.rolloutLiveSequence === known.appServerLiveSequence
    && known.appServerLiveActive === true) return false
  const bridge = codexEnsureDesktopBridge()
  codexForgetPrivateBranchTerminal(tracker.threadId, tracker.threadId)
  bridge.cancelWaitingEdgeRefresh(tracker.threadId)
  bridge.clearOrphanedPending(tracker.threadId)
  codexClearDesktopOpenedRead(bridge, tracker.threadId)
  const sequence = codexMarkAppServerLiveActive(
    known,
    !sameTurn || !sameDomain || tracker.rolloutLiveSequence !== known.appServerLiveSequence
  )
  tracker.rolloutLiveSequence = sequence
  tracker.rolloutLiveDomain = codexCausalDomain
  bridge.clearWaitingEvidence(
    tracker.threadId,
    ['waitingOnUserInput', 'waitingOnApproval'],
    { sequence }
  )
  known.status = 'active'
  known.activeFlags = []
  known.planImplementationOnly = false
  delete known.waitingSince
  known.statusAuthority = 'app-server-live'
  known.activityEvidence = 'activity-event'
  known.activityRevision = Math.max(Number(known.activityRevision) || 0, sequence)
  known.lastTurnStatus = 'inProgress'
  if (codexTimestampMs(runtime.startedAt)) {
    known.lastTurnStartedAt = codexTimestampMs(runtime.startedAt)
    known.turnStartedAtPrecisionMs = runtime.turnStartedAtPrecisionMs
    known.lastTurnEvidence = 'turn-started'
  } else delete known.lastTurnEvidence
  if (runtime.turnId) known.lastTurnId = runtime.turnId
  else delete known.lastTurnId
  if (runtime.predecessorId && runtime.predecessorId !== runtime.turnId) known.turnPredecessorId = runtime.predecessorId
  else if (!sameTurn) delete known.turnPredecessorId
  delete known.lastTurnCompletedAt
  delete known.terminalAtPrecisionMs
  delete known.terminalEvidenceSequence
  known.idleConfirmed = false
  delete known.desktopActiveSince
  codexThreadTurnStatusCache.delete(tracker.threadId)
  bridge.cancelLatestTurnRefresh(tracker.threadId)
  bridge.cancelCompletionUnreadRefresh(tracker.threadId)
  bridge.refreshSubscribedOwner(tracker.threadId)
  return true
}

function codexApplyRolloutTerminal(tracker, known, runtime) {
  const status = ['completed', 'interrupted', 'failed'].includes(runtime.phase) ? runtime.phase : ''
  const runtimeStartedAt = codexTimestampMs(runtime.startedAt)
  const knownStartedAt = codexTimestampMs(known.lastTurnStartedAt)
  const startedAt = runtimeStartedAt || knownStartedAt || codexTimestampMs(tracker.lastTurnStartedAt)
  const turnStartedAtPrecisionMs = runtimeStartedAt ? runtime.turnStartedAtPrecisionMs
    : knownStartedAt ? known.turnStartedAtPrecisionMs : undefined
  if (!status || !startedAt) return false
  const endedAt = runtime.terminalAtPrecisionMs
    ? codexTimestampMs(status === 'interrupted' ? runtime.interruptedAt : runtime.edgeAt) : 0
  const applied = codexApplyCompletedTurnNotification(
    codexEnsureDesktopBridge(),
    known,
    tracker.threadId,
    {
      status,
      startedAt,
      turnStartedAtPrecisionMs,
      ...(runtime.turnId ? { id: runtime.turnId } : {}),
      ...(endedAt > 0 ? { completedAt: endedAt, terminalAtPrecisionMs: runtime.terminalAtPrecisionMs } : {})
    },
    { deferPublish: true, predecessorId: runtime.predecessorId }
  )
  if (applied) tracker.rolloutLiveSequence = 0
  return applied
}

function codexArmRolloutSideActivityExpiry(tracker, expiresAt) {
  if (expiresAt <= (tracker.rolloutActivityExpiresAt || 0)) return
  if (tracker.rolloutActivityTimer) clearTimeout(tracker.rolloutActivityTimer)
  tracker.rolloutActivityExpiresAt = expiresAt
  const timer = setTimeout(() => {
    if (tracker.rolloutActivityTimer !== timer || codexRolloutDecisionTrackers.get(tracker.threadId) !== tracker
      || tracker.sideDomain !== codexCausalDomain) return
    tracker.rolloutActivityTimer = null
    codexRefreshRolloutDecisionTracker(tracker.threadId)
    if (!tracker.rolloutActivityTimer) codexRestoreRolloutFallback(tracker)
  }, Math.max(0, expiresAt - Date.now()))
  tracker.rolloutActivityTimer = timer
  timer.unref?.()
}

function codexApplyRolloutSideRuntime(tracker, state, emit, options) {
  const { threadId, parentThreadId } = tracker
  const { runtime } = state
  if (options.observeRuntime !== true || !runtime?.turnId || tracker.sideDomain !== codexCausalDomain
    || !codexActivityInventory.has(parentThreadId) || codexSideParentThreadId(threadId) !== parentThreadId
    || codexRetiredThreadIds.has(threadId) || codexRetiredThreadIds.has(parentThreadId)) return false
  const side = codexInventorySideBranchEvidence.get(threadId)
  const live = codexAppServerSideActivity(parentThreadId, threadId)
  const bridge = codexEnsureDesktopBridge()
  const shadow = bridge.sideShadows.get(threadId)
  if (runtime.phase === 'active') {
    const turn = side?.latestTurn
    const now = Date.now()
    const expiresAt = runtime.edgeAt + CODEX_ROLLOUT_SIDE_ACTIVITY_MAX_AGE_MS
    const withdrawn = tracker.rolloutSettlingTurn
    if (!runtime.edgeAt || runtime.edgeAt > now || expiresAt <= now
      || side?.parentThreadId !== parentThreadId || side.status !== 'notLoaded'
      || !side.verifiedAttachedParent && codexSubagentDiscovery?.codexIsMachineRunThread?.(threadId) !== true
      || side.verifiedAttachedParent && (runtime.turnOrderUnclear || shadow?.ownerClientId && !shadow.ownerDisconnectedAt)
      || turn?.id !== runtime.turnId || !turn.startedAt || !['interrupted', 'inProgress'].includes(turn.status) || turn.interruptedAt
      || runtime.edgeAt < turn.startedAt
      || withdrawn?.id === runtime.turnId && (!options.appended || !runtime.appended || runtime.edgeAt <= withdrawn.rolloutActivityAt)
      || state.input?.pending || state.plan?.planReady || codexDesktopHasStickyPendingRequest(shadow)
      || codexDesktopShadowActivity(shadow)?.status === 'active'
      || shadow?.nativeTurnSubmissions?.some(settled => settled !== true)) return false
    if (live) {
      if (live.fromRollout && live.appServerLiveSequence === tracker.rolloutLiveSequence
        && live.turn?.id === runtime.turnId && options.appended && runtime.appended) {
        codexArmRolloutSideActivityExpiry(tracker, expiresAt)
      }
      return false
    }
    const turnRef = codexDesktopRequestCorrelation({ id: turn.id })
    const terminal = codexReadPrivateBranchTerminal(parentThreadId, threadId)
    if (terminal && codexInventoryTurnFieldsModule?.compareInventoryTurns(
      { id: terminal.turnRef, startedAt: terminal.turnStartedAt, turnStartedAtPrecisionMs: terminal.turnStartedAtPrecisionMs },
      { ...turn, id: turnRef, predecessorId: codexDesktopRequestCorrelation({ id: turn.predecessorId }) }
    ) !== 'newer') return false
    const itemAt = runtime.appendedTurnItemAt || 0
    const appendedItem = itemAt >= turn.startedAt && itemAt <= now && itemAt + CODEX_ROLLOUT_SIDE_ACTIVITY_MAX_AGE_MS > now
      && (withdrawn?.id !== runtime.turnId || itemAt > withdrawn.rolloutActivityAt)
    const activity = codexRolloutRuntimeState?.codexRolloutRuntimeForTurn(runtime, {
      known: { lastTurnId: turn.id, lastTurnStatus: turn.status, lastTurnStartedAt: turn.startedAt },
      owner: shadow, appended: options.appended && (appendedItem || runtime.edgeAt >= (turn.statusRequestedAt || 0)),
      writable: options.writable, cachedTurn: turn, turnRef
    })
    if (activity?.phase !== 'active') return false
    const member = codexObserveAppServerSideActivity(parentThreadId, threadId, { status: 'active', activeFlags: [] }, {
      id: turn.id, status: 'inProgress', startedAt: activity.startedAt,
      turnStartedAtPrecisionMs: activity.turnStartedAtPrecisionMs, predecessorId: turn.predecessorId,
      rolloutStartedAt: runtime.startedAt,
      statusRequestedAt: turn.statusRequestedAt, statusReceivedAt: Math.max(Date.now(), turn.statusReceivedAt || 0)
    }, true)
    if (!member) return false
    tracker.rolloutLiveSequence = member.appServerLiveSequence
    tracker.rolloutLiveProviderEpoch = companionTaskKernel?.providerEpoch?.('codex')
    delete tracker.rolloutSettlingTurn
    codexArmRolloutSideActivityExpiry(tracker, expiresAt)
    delete tracker.rolloutWriterMissingAt
    recordCodexTaskSync(parentThreadId, 'cold-rollout', {
      outcome: 'admitted', phase: 'inProgress', turnStartedAt: activity.startedAt
    }, threadId)
    if (emit) bridge.emitParentActivity(parentThreadId)
    return true
  }
  const settlingTurn = runtime.appended === true && side?.parentThreadId === parentThreadId
    && side.latestTurn?.id === runtime.turnId && tracker.rolloutSettlingTurn?.id === runtime.turnId
    ? tracker.rolloutSettlingTurn : null
  const status = runtime.edge === 'task-complete' ? runtime.phase
    : runtime.edge === 'turn-aborted' && runtime.appended && runtime.interruptedAt > 0 ? 'interrupted' : ''
  if (!status) return false
  if (live?.fromRollout && runtime.appended !== true) return false
  if (live?.appServerLiveActive === true && (live.turn?.status !== 'inProgress' || live.activeFlags?.length)) return false
  const current = live?.appServerLiveActive === true
    ? live.turn
    : settlingTurn || (side?.parentThreadId === parentThreadId && (side.lastTurnStatus === 'inProgress'
      || runtime.appended && runtime.terminalAtPrecisionMs && side.latestTurn?.id === runtime.turnId && side.lastTurnStatus === status)
      ? side.latestTurn
      : null)
  const startedAt = codexTimestampMs(current?.startedAt)
  const endedAt = runtime.terminalAtPrecisionMs ? codexTimestampMs(runtime.edgeAt) : 0
  const terminalBound = endedAt + (runtime.terminalAtPrecisionMs === 1000 ? 999 : 0)
  if (!startedAt || current.id !== runtime.turnId || endedAt && terminalBound < startedAt
    || (live?.fromRollout || settlingTurn) && (!endedAt || terminalBound < (current.rolloutStartedAt || startedAt))) return false
  const turn = { id: current.id, status, startedAt, turnStartedAtPrecisionMs: current.turnStartedAtPrecisionMs,
    ...(endedAt ? { completedAt: endedAt, terminalAtPrecisionMs: runtime.terminalAtPrecisionMs } : {}) }
  if (codexDesktopHasStickyPendingRequest(shadow)
    || codexDesktopActivityResolution?.codexDesktopTerminalConflictsWithOwner(turn, shadow,
      codexDesktopRequestCorrelation({ id: turn.id }))) return false
  const accepted = codexApplySideTerminalNotification(bridge, parentThreadId, threadId, turn, current.predecessorId, { deferPublish: !emit })
  if (accepted && (live?.fromRollout || settlingTurn)) {
    tracker.rolloutLiveSequence = 0
    if (tracker.rolloutActivityTimer) clearTimeout(tracker.rolloutActivityTimer)
    tracker.rolloutActivityTimer = null
    delete tracker.rolloutActivityExpiresAt
    delete tracker.rolloutSettlingTurn
    delete tracker.rolloutWriterMissingAt
  }
  return accepted
}

function codexRestoreRolloutFallback(tracker, emit = true) {
  if (tracker.parentThreadId) {
    const live = codexAppServerSideActivity(tracker.parentThreadId, tracker.threadId)
    const sequence = tracker.rolloutLiveSequence
    const epoch = tracker.rolloutLiveProviderEpoch
    const latestActivityAt = (tracker.rolloutActivityExpiresAt || 0) - CODEX_ROLLOUT_SIDE_ACTIVITY_MAX_AGE_MS
    tracker.rolloutLiveSequence = 0
    delete tracker.rolloutLiveProviderEpoch
    if (tracker.rolloutActivityTimer) clearTimeout(tracker.rolloutActivityTimer)
    tracker.rolloutActivityTimer = null
    delete tracker.rolloutActivityExpiresAt
    delete tracker.rolloutWriterMissingAt
    if (!live?.fromRollout || live.appServerLiveSequence !== sequence) return false
    codexAppServerSideActivities.delete(tracker.threadId)
    tracker.rolloutSettlingTurn = { ...live.turn, rolloutActivityAt: latestActivityAt }
    const parentId = tracker.parentThreadId
    const memberId = tracker.threadId
    if (tracker.sideDomain === codexCausalDomain) {
      const key = `codex-child:${codexPrivateBranchRef(parentId, memberId)}`
      companionTaskKernel?.withdrawCodexRolloutActivity({
        key, causalDomain: tracker.sideDomain, sequence, epoch,
        causalKey: companionCausalKey('codex', key, codexDesktopRequestCorrelation({ id: live.turn.id }))
      })
    }
    if (emit) {
      codexDesktopBridge?.emitParentActivity(parentId)
      if (!queueCodexTargetedInventoryRead(memberId)) {
        codexDesktopBridge?.scheduleLatestTurnRefresh(parentId, {
          queryThreadId: memberId, forceQuery: true, branchTurn: live.turn
        })
      }
      codexRefreshSpawnEdgeEvidence([memberId])
    }
    return true
  }
  const known = codexActivityInventory.get(tracker.threadId)
  if (!known || !tracker.rolloutLiveSequence
    || known.appServerLiveSequence !== tracker.rolloutLiveSequence) return false
  const before = JSON.stringify(codexActivityPublicEntry(known))
  tracker.rolloutLiveSequence = 0
  codexClearAppServerLiveActive(known)
  codexRestoreConnectorActivity(known)
  known.activityEvidence = 'connector'
  const sameTrackerTurn = known.lastTurnId === tracker.lastTurnId
  const sameConnectorTurn = known.lastTurnId === known.connectorLastTurnId
  const lastTurnStatus = sameConnectorTurn && known.connectorLastTurnStatus || (sameTrackerTurn ? tracker.lastTurnStatus : '')
  const lastTurnStartedAt = codexTimestampMs(sameConnectorTurn && known.connectorLastTurnStartedAt)
    || codexTimestampMs(sameTrackerTurn && tracker.lastTurnStartedAt)
  if (lastTurnStatus && lastTurnStartedAt) {
    known.lastTurnStatus = lastTurnStatus
    known.lastTurnStartedAt = lastTurnStartedAt
    if (sameTrackerTurn && lastTurnStatus === 'completed' && codexTimestampMs(tracker.lastTurnCompletedAt)) {
      known.lastTurnCompletedAt = codexTimestampMs(tracker.lastTurnCompletedAt)
    } else delete known.lastTurnCompletedAt
    if (sameTrackerTurn && tracker.lastTurnId && lastTurnStatus === tracker.lastTurnStatus
      && codexIsConfirmedTurnEvidence(tracker.lastTurnEvidence)) {
      const terminalEvidenceSequence = codexMarkConfirmedTerminalEvidence(known, tracker.lastTurnEvidence)
      codexRememberPrivateBranchTerminal(
        tracker.threadId,
        tracker.threadId,
        { id: tracker.lastTurnId, status: lastTurnStatus, startedAt: lastTurnStartedAt, completedAt: tracker.lastTurnCompletedAt },
        tracker.lastTurnEvidence,
        { terminalEvidenceSequence, idleConfirmed: tracker.idleConfirmed === true }
      )
    } else delete known.lastTurnEvidence
  } else if (known.lastTurnId) queueCodexTargetedInventoryRead(tracker.threadId)
  const changed = before !== JSON.stringify(codexActivityPublicEntry(known))
  if (changed) emitCodexActivityDelta([known], false)
  return changed
}

function codexApplyRolloutDecisionState(tracker, state, emit = true, options = {}) {
  if (tracker.parentThreadId) {
    return codexApplyRolloutSideRuntime(tracker, state, emit, options)
  }
  const known = codexActivityInventory.get(tracker.threadId)
  if (!known) return false
  const bridge = codexEnsureDesktopBridge()
  const before = JSON.stringify(codexActivityPublicEntry(known))
  const runtime = options.observeRuntime === true ? codexRolloutRuntimeState?.codexRolloutRuntimeForTurn(state.runtime, {
    known, owner: bridge.shadows.get(tracker.threadId) || bridge.sideShadows?.get(tracker.threadId),
    appended: options.appended, writable: options.writable, confirmedTerminal: codexHasConfirmedTerminalEvidence(known),
    cachedTurn: codexThreadTurnStatusCache.get(tracker.threadId)?.turn,
    turnRef: codexDesktopRequestCorrelation({ id: state.runtime?.turnId })
  }) : null
  let completedRuntime = false
  if (options.observeRuntime === true && runtime?.phase === 'active') {
    codexApplyRolloutLiveActive(tracker, known, runtime)
  } else if (options.observeRuntime === true
    && ['completed', 'interrupted', 'failed'].includes(runtime?.phase)) {
    completedRuntime = codexApplyRolloutTerminal(tracker, known, runtime) && runtime.phase === 'completed'
  }
  const planClearPatch = codexRolloutEvidence?.codexRolloutPlanClearPatch(known, state.plan)
  if (planClearPatch) Object.assign(known, planClearPatch)
  const lastTurnStatus = known.lastTurnStatus || known.connectorLastTurnStatus || tracker.lastTurnStatus
  const turnStartedAt = codexTimestampMs(known.lastTurnStartedAt) || codexTimestampMs(known.connectorLastTurnStartedAt)
  if (!planClearPatch && state.plan.planReady === true && lastTurnStatus === 'completed'
    && turnStartedAt > 0 && state.plan.planLifecycleRevision >= turnStartedAt
    && (!state.plan.planTurnId || !known.lastTurnId || state.plan.planTurnId === known.lastTurnId)) {
    const plan = codexRolloutEvidence?.codexMergeProjectedPlanLifecycle(state.plan, known)
    if (plan) Object.assign(known, plan)
  }
  const currentTurnId = known.lastTurnId || known.connectorLastTurnId || tracker.lastTurnId
  const inputCurrent = !state.input.turnId || !currentTurnId || state.input.turnId === currentTurnId
  const pendingInput = inputCurrent && ['interrupted', 'failed', 'inProgress'].includes(lastTurnStatus)
    && state.input.pending === true
  const mainShadow = bridge.shadows.get(tracker.threadId)
  const hasCurrentLiveOwner = mainShadow && !mainShadow.ownerDisconnectedAt
  const hadCurrentLiveWaiting = hasCurrentLiveOwner && codexDesktopHasStickyPendingRequest(mainShadow)
  if (inputCurrent) bridge.cancelWaitingEdgeRefresh(tracker.threadId)

  if (pendingInput) {
    const waitingEdge = codexReduceWaitingEdge({
      flags: ['waitingOnUserInput'],
      previousFlags: known.connectorActiveFlags,
      previousWaitingSince: known.connectorWaitingSince,
      evidenceAt: state.input.waitingSince
        || Math.max(codexTimestampMs(known.lastTurnCompletedAt), turnStartedAt, Date.now())
    })
    known.connectorStatus = 'active'
    known.connectorActiveFlags = waitingEdge.flags
    known.connectorStatusAuthority = 'persisted-decision'
    known.connectorPlanImplementationOnly = false
    known.connectorWaitingSince = waitingEdge.waitingSince
    if (tracker.rolloutLiveSequence && known.appServerLiveSequence === tracker.rolloutLiveSequence) {
      known.status = 'active'
      known.activeFlags = [...waitingEdge.flags]
      known.planImplementationOnly = false
      known.waitingSince = waitingEdge.waitingSince
      known.statusAuthority = 'persisted-decision'
      known.activityEvidence = 'activity-event'
    } else if (!hasCurrentLiveOwner && known.statusAuthority !== 'app-server-live') {
      codexRestoreConnectorActivity(known)
      known.activityEvidence = 'connector'
    } else if (!codexDesktopHasStickyPendingRequest(mainShadow)) {
      bridge.scheduleWaitingEdgeRefresh(tracker.threadId)
    }
  } else if (inputCurrent && known.connectorStatusAuthority === 'persisted-decision') {
    const resumed = state.input.edge === 'resume'
    known.connectorStatus = resumed
      ? 'active'
      : ['active', 'idle', 'notLoaded', 'systemError'].includes(known.rolloutFallbackStatus)
        ? known.rolloutFallbackStatus
        : 'notLoaded'
    known.connectorActiveFlags = resumed
      ? []
      : known.connectorStatus === 'active'
        ? [...(known.rolloutFallbackActiveFlags || [])]
        : []
    known.connectorStatusAuthority = 'connector'
    known.connectorPlanImplementationOnly = false
    delete known.connectorWaitingSince
    if (mainShadow?.ownerDisconnectedAt) bridge.clearOrphanedPending(tracker.threadId)
    if (resumed) {
      const nativeClearSequence = hasCurrentLiveOwner
        && known.appServerLiveActive === true
        && tracker.rolloutLiveSequence === known.appServerLiveSequence
        ? tracker.rolloutLiveSequence : 0
      const sequence = codexMarkAppServerLiveActive(known, true)
      tracker.rolloutLiveSequence = sequence
      tracker.rolloutLiveDomain = codexCausalDomain
      bridge.clearWaitingEvidence(
        tracker.threadId,
        ['waitingOnUserInput'],
        { sequence: nativeClearSequence || sequence }
      )
      const remainingWaitingFlags = known.activeFlags
        .filter((flag) => flag === 'waitingOnApproval')
      known.status = 'active'
      known.activeFlags = remainingWaitingFlags
      known.planImplementationOnly = false
      if (!remainingWaitingFlags.length) delete known.waitingSince
      delete known.desktopActiveSince
      known.statusAuthority = remainingWaitingFlags.length && hasCurrentLiveOwner
        ? 'desktop-live'
        : 'app-server-live'
      known.activityEvidence = 'activity-event'
    } else if (known.statusAuthority !== 'desktop-live' && known.statusAuthority !== 'app-server-live') {
      codexRestoreConnectorActivity(known)
      known.activityEvidence = 'connector'
    }
    if (hadCurrentLiveWaiting) {
      bridge.scheduleWaitingEdgeRefresh(tracker.threadId)
    }
  }

  const changed = before !== JSON.stringify(codexActivityPublicEntry(known))
  if (changed && emit) {
    emitCodexActivityDelta([known], false)
    if (completedRuntime
      && known.hasUnreadTurn !== true
      && !codexDesktopOpenedReadCoversCompletion(tracker.threadId, known)) {
      bridge.scheduleCompletionUnreadRefresh(tracker.threadId)
    }
  }
  return changed
}

function codexClearPublishedRolloutStart(tracker, known) {
  const pending = tracker?.rolloutPendingRootStart
  if (!pending || known?.lastTurnId !== pending.turnId) return
  const checkpoint = companionTaskKernel?.getActivityCheckpoint?.(known.key)
  const key = companionCausalKey('codex', known.key, codexDesktopRequestCorrelation({ id: pending.turnId }))
  if (checkpoint?.causalDomain === pending.domain && checkpoint.causalKey === key
    && (checkpoint.phase === 'running' || codexHasConfirmedTerminalEvidence(known)
      && ['completed', 'stopped'].includes(checkpoint.phase))) delete tracker.rolloutPendingRootStart
}

function codexFinishRolloutObservation(tracker, observation, published, waitForTurn = false) {
  if (observation.domain !== codexCausalDomain) {
    codexDeferredRolloutObservations.delete(tracker)
    return
  }
  const { threadId } = tracker
  const { key, ref, causalKey, turn, previousCheckpoint, previousRevision, callbackAt, observedAt, nativeEventAt } = observation
  const checkpoint = companionTaskKernel?.getActivityCheckpoint?.(key)
  const turnRef = companionDiagnosticTaskRef('codex', `turn:${causalKey}`)
  const member = companionTaskKernel?.getCodexDiagnosticMembers?.(published)?.get(key)?.find(row => row.root && row.turnRef === turnRef)
  const admission = codexInventoryTurnFieldsModule?.codexTargetedTurnAdmission?.(
    turn, causalKey, observation.domain, previousCheckpoint, checkpoint, true, member?.turn || '') || 'held'
  if (waitForTurn && admission === 'held') return
  codexDeferredRolloutObservations.delete(tracker)
  codexClearPublishedRolloutStart(tracker, codexActivityInventory.get(threadId))
  recordCodexHotUpdateEvidence('rollout-observation', threadId, threadId, ref, observation.connection, observedAt, {
    nativeEventAt, callbackAt, parsedAt: observedAt, decisionAt: Date.now(), admission,
    ...(admission === 'admitted' && published?.packageRevision > previousRevision ? { packageRevision: published.packageRevision } : {})
  })
}

function codexRefreshRolloutDecisionTracker(threadId, options = {}) {
  const tracker = codexRolloutDecisionTrackers.get(threadId)
  if (!tracker) return false
  const callbackAt = Date.now()
  const known = codexActivityInventory.get(threadId)
  const knownTurnId = known?.lastTurnId || known?.connectorLastTurnId || tracker.lastTurnId || ''
  const previousQuestion = tracker.decisionState?.plan?.questionCard
  const previousQuestionEdges = tracker.decisionState?.input?.asyncQuestionEdges || []
  const previousQuestionCoverage = tracker.decisionState?.inputEvidence?.asyncQuestionCovered
  let rollout // Cached parsing never suppresses live evidence application.
  let appendedBytes = 0
  let writable = false
  let sameRolloutHistory = false
  let orderedRootTurn
  try {
    const stat = fs.statSync(tracker.candidate)
    if (!stat?.isFile?.() || !Number.isFinite(stat.size) || stat.size <= 0) return false
    const signature = `${stat.size}:${codexTimestampMs(stat.mtimeMs)}`
    const sameFile = tracker.dev === stat.dev && tracker.ino === stat.ino
    const sameSample = sameFile && signature === tracker.signature
    const turnChanged = tracker.decisionState && tracker.sampledInputTurnId !== knownTurnId
    sameRolloutHistory = sameFile && (sameSample || stat.size > tracker.size)
    const pending = tracker.rolloutPendingRootStart
    if (pending && (!sameRolloutHistory || pending.domain !== codexCausalDomain
      || knownTurnId !== pending.predecessorId && knownTurnId !== pending.turnId)) delete tracker.rolloutPendingRootStart
    const ordered = options.orderedRootTurn
    if (tracker.rolloutPendingRootStart && ordered?.id === pending.turnId && ordered.predecessorId === pending.predecessorId) orderedRootTurn = ordered
    if (sameSample && tracker.decisionState && !turnChanged && options.force !== true
      && !orderedRootTurn && (options.emit === false || !tracker.questionPublicationPending)) return false
    appendedBytes = sameFile && Number.isFinite(tracker.size) ? Math.max(0, stat.size - tracker.size) : 0
    writable = Boolean(options.writableFile && options.writableFile.dev === stat.dev && options.writableFile.ino === stat.ino)
    const inputCorrelations = (sameSample || appendedBytes > 0) && tracker.inputTurnId === knownTurnId
      ? tracker.inputCorrelations : undefined
    const previousInput = appendedBytes > 0 && tracker.decisionState?.inputEvidence?.turnId === knownTurnId
      ? tracker.decisionState.inputEvidence : undefined
    rollout = sameSample && !turnChanged && !orderedRootTurn && tracker.decisionState ? tracker.decisionState
      : codexRolloutDecisionState(tracker.candidate, stat, inputCorrelations, appendedBytes, knownTurnId, previousInput, orderedRootTurn)
    if (!rollout) return false
    if (writable || appendedBytes || orderedRootTurn || options.observeRuntime === true) {
      const current = fs.statSync(tracker.candidate)
      if (current.ino !== stat.ino || current.dev !== stat.dev
        || current.size !== stat.size || current.mtimeMs !== stat.mtimeMs) return false
    }
    if (rollout !== tracker.decisionState) {
      if (rollout.inputEvidence) codexThreadPendingInputCache.set(tracker.candidate, rollout.inputEvidence)
      if (rollout.planEvidence) codexThreadPendingPlanCache.set(tracker.candidate, rollout.planEvidence)
    }
    tracker.signature = signature
    tracker.size = stat.size
    tracker.dev = stat.dev
    tracker.ino = stat.ino
    tracker.decisionState = rollout
    tracker.sampledInputTurnId = knownTurnId
  } catch {
    return false
  }
  tracker.inputTurnId = rollout.input.turnId
  tracker.inputCorrelations = rollout.input.correlations
  const observedAt = Date.now()
  const runtime = rollout.runtime
  const pendingRoot = !tracker.parentThreadId && appendedBytes > 0
    ? codexRolloutRuntimeState?.codexRolloutPendingRootStart?.(runtime, known) : null
  if (pendingRoot && (tracker.rolloutPendingRootStart?.turnId !== pendingRoot.turnId
    || tracker.rolloutPendingRootStart?.predecessorId !== pendingRoot.predecessorId)) {
    tracker.rolloutPendingRootStart = { ...pendingRoot, domain: codexCausalDomain }
    queueCodexTargetedInventoryRead(threadId, undefined, callbackAt)
  }
  const replayedRootStart = orderedRootTurn && runtime?.turnId === orderedRootTurn.id
    && runtime.predecessorId === orderedRootTurn.predecessorId
  if (replayedRootStart) rollout = { ...rollout, runtime: { ...runtime, appended: true, startAppended: true } }
  const traceRoot = known?.key && !tracker.parentThreadId && companionTaskStateBridge?.isWatching?.()
    && (pendingRoot || replayedRootStart || appendedBytes > 0 && runtime?.appended
      && runtime.turnId && (runtime.startAppended || runtime.terminalAtPrecisionMs))
  const previousCheckpoint = traceRoot && companionTaskKernel?.getActivityCheckpoint?.(known.key)
  const previousRevision = traceRoot && companionTaskKernel?.getPackage?.()?.packageRevision
  const side = tracker.parentThreadId && codexInventorySideBranchEvidence.get(threadId)
  const matchingSide = side && side.parentThreadId === tracker.parentThreadId && tracker.sideDomain === codexCausalDomain
    && (side.verifiedAttachedParent || codexSubagentDiscovery?.codexIsMachineRunThread?.(threadId) === true)
  const edgeParentId = side?.verifiedAttachedParent || side?.spawnEdgeParentId || tracker.parentThreadId
  const sideTurn = matchingSide && runtime?.phase === 'active' && !runtime.turnOrderUnclear ? runtime.turnId : ''
  const previousItem = tracker.rolloutSuccessorItem
  if (previousItem && (!sameRolloutHistory || previousItem.turnId !== sideTurn || previousItem.edgeParentId !== edgeParentId
    || previousItem.at + CODEX_ROLLOUT_SIDE_ACTIVITY_MAX_AGE_MS <= observedAt)) {
    delete tracker.rolloutSuccessorItem
  }
  // The first new task_started can precede both the first item and the
  // targeted read. Replay it only after that read verifies the same Turn.
  const appendedItemAt = sideTurn && appendedBytes > 0
    ? runtime.appendedTurnItemAt || (side.verifiedAttachedParent && runtime.startAppended ? runtime.startedAt : 0) : 0
  const itemAt = appendedItemAt > 0 && appendedItemAt <= observedAt
    && appendedItemAt + CODEX_ROLLOUT_SIDE_ACTIVITY_MAX_AGE_MS > observedAt ? appendedItemAt : 0
  const pendingItem = tracker.rolloutSuccessorItem
  const rechecking = sideTurn && sideTurn === options.recheckRolloutTurn && side.latestTurn?.id === sideTurn
  const statusRequestedAt = rechecking && side.latestTurn.statusRequestedAt
  const latestItemAt = rechecking ? runtime.latestTurnItemAt : 0
  const readItemAt = sameRolloutHistory && statusRequestedAt > 0 && latestItemAt >= statusRequestedAt
    && latestItemAt <= observedAt && latestItemAt + CODEX_ROLLOUT_SIDE_ACTIVITY_MAX_AGE_MS > observedAt ? latestItemAt : 0
  if (itemAt || readItemAt && !pendingItem) {
    const connection = codexHotUpdateConnectionEvidence(codexDesktopBridge, threadId)
    if (connection?.connectionMode === 'disconnected') recordCodexHotUpdateEvidence('rollout-evidence', tracker.parentThreadId,
      threadId, codexDesktopRequestCorrelation({ id: sideTurn }), connection, observedAt)
  }
  if (itemAt && side.latestTurn?.id !== sideTurn) {
    tracker.rolloutSuccessorItem = { turnId: sideTurn, edgeParentId, at: itemAt }
    if (!pendingItem) queueCodexTargetedInventoryRead(threadId)
  }
  const replayAt = rechecking && (pendingItem || readItemAt) ? Math.max(pendingItem?.at || 0, itemAt, readItemAt) : 0
  if (replayAt) {
    delete tracker.rolloutSuccessorItem
    rollout = { ...rollout, runtime: { ...runtime, edgeAt: replayAt, appended: true, appendedTurnItemAt: replayAt } }
  }
  const question = rollout.plan?.questionCard
  const newQuestionEdges = rollout.input.asyncQuestionEdges?.length
    ? codexDesktopRequestProjection?.codexDesktopRolloutQuestionEvidence(threadId, rollout.input.asyncQuestionEdges, '', previousQuestionEdges) || [] : []
  const parentThreadId = tracker.parentThreadId || threadId
  if (appendedBytes > 0 && newQuestionEdges.length && codexActivityInventory.has(parentThreadId)) {
    const connection = codexHotUpdateConnectionEvidence(codexDesktopBridge, threadId)
    if (connection?.connectionMode === 'disconnected') for (const { turnRef, ...request } of newQuestionEdges) {
      recordCodexHotUpdateEvidence('rollout-evidence', parentThreadId, threadId, turnRef, connection, observedAt, request)
    }
  }
  const changed = codexApplyRolloutDecisionState(
    tracker, rollout, options.emit !== false,
    { observeRuntime: options.observeRuntime === true || writable || appendedBytes > 0 || replayedRootStart, writable,
      appended: appendedBytes > 0 || replayAt > 0 || !!replayedRootStart }
  )
  if (traceRoot) {
    const candidate = pendingRoot || runtime
    const ref = codexDesktopRequestCorrelation({ id: candidate.turnId })
    const observation = { key: known.key, ref, causalKey: companionCausalKey('codex', known.key, ref), domain: codexCausalDomain,
      turn: { status: pendingRoot || runtime.phase === 'active' ? 'inProgress' : runtime.phase },
      previousCheckpoint, previousRevision: previousRevision || 0, callbackAt, observedAt,
      nativeEventAt: pendingRoot?.edgeAt || (runtime.phase === 'active' ? runtime.startedAt : runtime.edgeAt),
      connection: codexHotUpdateConnectionEvidence(codexDesktopBridge, threadId) }
    if (changed && options.emit === false && !pendingRoot) codexDeferredRolloutObservations.set(tracker, observation)
    else codexFinishRolloutObservation(tracker, observation, companionTaskKernel?.getPackage?.())
  }
  if (options.emit !== false && tracker.rolloutPendingRootStart) codexClearPublishedRolloutStart(tracker, known)
  const questionChanged = question?.itemId !== previousQuestion?.itemId || question?.turnId !== previousQuestion?.turnId
  const incompleteCoverageChanged = (rollout.inputEvidence?.asyncQuestionCovered === false) !== (previousQuestionCoverage === false)
  if (questionChanged || newQuestionEdges.length || incompleteCoverageChanged) tracker.questionPublicationPending = true
  if (options.emit === false) return changed
  const persistedTurnId = changed && runtime?.appended && (runtime.startAppended && !itemAt || runtime.terminalAtPrecisionMs)
    ? runtime.turnId : questionChanged && appendedBytes > 0 ? question?.turnId : ''
  const root = tracker.questionPublicationPending ? codexActivityInventory.get(parentThreadId) : null
  const projectionChanged = changed || (!!root && emitCodexActivityDelta([root], false))
  if (root) delete tracker.questionPublicationPending
  if (projectionChanged && persistedTurnId) {
    const connection = codexHotUpdateConnectionEvidence(codexDesktopBridge, threadId)
    if (connection?.connectionMode === 'disconnected') recordCodexHotUpdateEvidence('rollout-evidence', parentThreadId, threadId,
      codexDesktopRequestCorrelation({ id: persistedTurnId }), connection, observedAt)
  }
  return projectionChanged
}

function codexRefreshRolloutDecisionTrackers(options = {}) {
  let changed = false
  for (const threadId of codexRolloutDecisionTrackers.keys()) {
    changed = codexRefreshRolloutDecisionTracker(threadId, options) || changed
  }
  return changed
}

function codexProbeExternalRolloutProcesses(candidates, options = {}) {
  if (process.platform !== 'darwin' || typeof execFile !== 'function') return Promise.resolve(null)
  const paths = [...new Set((Array.isArray(candidates) ? candidates : [])
    .filter((candidate) => typeof candidate === 'string' && candidate && !/[\r\n]/.test(candidate)))]
  if (!paths.length) return Promise.resolve(new Map())
  const budgetMs = options.timeoutMs ?? 3_000
  const deadline = Date.now() + budgetMs
  const probeGroup = (group, timeout) => new Promise((resolve) => {
    const finish = (error, stdout) => {
      const code = codexRecord(error).code
      if (error && ['E2BIG', 'ETIMEDOUT', 'ENOBUFS', 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'].includes(code) && group.length > 1) {
        resolve('split')
        return
      }
      if (error && code !== 1 && String(code) !== '1') {
        resolve(null)
        return
      }
      const exact = new Set(group)
      const opened = new Map()
      const ownPid = Number(codexProcess?.pid) || 0
      let pid = 0
      let command = ''
      let access = ''
      for (const line of String(stdout || '').split(/\r?\n/)) {
        if (!line) continue
        if (line[0] === 'p') {
          pid = Number(line.slice(1)) || 0
          command = ''
          access = ''
        } else if (line[0] === 'c') command = line.slice(1).toLowerCase()
        else if (line[0] === 'f') access = ''
        else if (line[0] === 'a') access = line.slice(1)
        else if (line[0] === 'n') {
          const candidate = line.slice(1)
          if (pid > 0 && pid !== ownPid && command.startsWith('codex') && exact.has(candidate)) {
            opened.set(candidate, access === 'w' || access === 'u' || opened.get(candidate) === true)
          }
        }
      }
      for (const candidate of group) if (!opened.has(candidate)) opened.set(candidate, null)
      resolve(opened)
    }
    try {
      execFile('/usr/sbin/lsof', ['-n', '-Fpcfan', '--', ...group], {
        windowsHide: true, timeout, maxBuffer: 256 * 1024
      }, finish)
    } catch (error) {
      finish(error)
    }
  })
  const visit = async (group, timeout) => {
    if (timeout <= 0) return null
    const opened = await probeGroup(group, timeout)
    if (opened !== 'split') return opened
    const merged = new Map()
    const midpoint = Math.ceil(group.length / 2)
    for (const part of [group.slice(0, midpoint), group.slice(midpoint)]) {
      const result = await visit(part, deadline - Date.now())
      if (result) for (const [candidate, writable] of result) merged.set(candidate, writable)
    }
    return merged
  }
  return visit(paths, budgetMs)
}

async function codexProbeColdRolloutActivity(rows, turns, sideRelations) {
  if (process.platform !== 'darwin' || typeof execFile !== 'function') return null
  const candidates = new Map()
  for (const thread of rows) {
    const turn = turns.latest.get(thread.id)
    const detachedRootStop = turn?.status === 'interrupted' && sideRelations && !sideRelations.has(thread.id)
    if (thread.codexhostExternal === true || !turns.readSucceededIds.has(thread.id)
      || !turn?.id || !turn.startedAt || turn.interruptedAt && !detachedRootStop
      || !['inProgress', 'interrupted'].includes(turn.status)
      || !(['notLoaded', 'active'].includes(thread.status?.type) || detachedRootStop && thread.status?.type === 'idle')
      || thread.status?.activeFlags?.length) continue
    const rollout = codexThreadRolloutCandidate(thread)
    if (!rollout) continue
    candidates.set(thread.id, rollout)
  }
  if (!candidates.size) return null
  const opened = await codexProbeExternalRolloutProcesses([...candidates.values()].map(({ candidate }) => candidate), {
    timeoutMs: CODEX_COLD_ROLLOUT_PROBE_TIMEOUT_MS
  }).catch(() => null)
  if (!opened) return null
  for (const rollout of candidates.values()) rollout.writable = opened.get(rollout.candidate) === true
  return candidates
}

function codexScheduleRolloutProcessProbe(delay = 0) {
  if (!codexRolloutDecisionTrackers.size) return
  if (codexRolloutProcessProbeInFlight) {
    codexRolloutProcessProbePending = true
    return
  }
  if (codexRolloutProcessProbeTimer) {
    if (delay > 0) return
    clearTimeout(codexRolloutProcessProbeTimer)
  }
  const generation = codexRolloutProcessProbeGeneration
  const fullProbe = Math.max(0, Number(delay) || 0) === 0
  codexRolloutProcessProbeTimer = setTimeout(async () => {
    codexRolloutProcessProbeTimer = null
    if (generation !== codexRolloutProcessProbeGeneration || !codexRolloutDecisionTrackers.size) return
    const trackers = [...codexRolloutDecisionTrackers.values()]
      .filter((tracker) => fullProbe || tracker.coldWriterRetry
        || tracker.externalOpen === true || Number(tracker.rolloutLiveSequence) > 0)
    if (!trackers.length) return
    codexRolloutProcessProbeInFlight = true
    const scope = { bridge: codexDesktopBridge, stream: codexDesktopBridge?.streamGeneration,
      session: codexInventoryMembershipGeneration, domain: codexCausalDomain }
    const samples = new Map(trackers.map((tracker) => {
      if (!fullProbe) tracker.coldWriterRetry = false
      return [tracker.threadId, {
        parent: codexSideParentThreadId(tracker.threadId), signature: tracker.signature, dev: tracker.dev, ino: tracker.ino,
        turnRevision: codexThreadTurnStatusDirty.get(tracker.threadId)
      }]
    }))
    let opened = null
    try {
      opened = await codexProbeExternalRolloutProcesses(trackers.map((tracker) => tracker.candidate))
    } catch {}
    const probeAvailable = opened instanceof Map && codexSnapshotScopeCurrent(scope)
    if (generation === codexRolloutProcessProbeGeneration && probeAvailable) {
      for (const tracker of trackers) {
        const sample = samples.get(tracker.threadId)
        if (codexRolloutDecisionTrackers.get(tracker.threadId) !== tracker
          || sample.parent !== codexSideParentThreadId(tracker.threadId)
          || sample.turnRevision !== codexThreadTurnStatusDirty.get(tracker.threadId)
          || sample.dev !== tracker.dev || sample.ino !== tracker.ino) continue
        const descriptor = opened.get(tracker.candidate)
        if (descriptor === undefined) continue
        const externalOpen = descriptor === true
        const newlyOpen = externalOpen && !tracker.externalOpen
        tracker.externalOpen = externalOpen
        if (externalOpen) {
          delete tracker.rolloutWriterMissingAt
          tracker.coldWriterRetry = false
          codexRefreshRolloutDecisionTracker(tracker.threadId, {
            force: true,
            writableFile: sample
          })
          if (newlyOpen && codexDesktopBridge) {
            codexDesktopBridge.refreshSubscribedOwner(tracker.threadId, codexDesktopBridge.parentThreadIdFor(tracker.threadId))
          }
        } else if (descriptor === null || tracker.parentThreadId && descriptor === false) {
          if (tracker.signature !== sample.signature) codexRolloutProcessProbePending = true
          else if (tracker.parentThreadId && tracker.rolloutLiveSequence > 0) {
            codexRefreshRolloutDecisionTracker(tracker.threadId)
            if (tracker.signature !== sample.signature) {
              delete tracker.rolloutWriterMissingAt
              continue
            }
            const missedAt = Date.now()
            if (!tracker.rolloutWriterMissingAt) tracker.rolloutWriterMissingAt = missedAt
            else if (missedAt - tracker.rolloutWriterMissingAt >= CODEX_ROLLOUT_PROCESS_PROBE_MS) {
              codexRestoreRolloutFallback(tracker)
            }
          } else {
            codexRefreshRolloutDecisionTracker(tracker.threadId)
            if (tracker.signature === sample.signature) codexRestoreRolloutFallback(tracker)
            else codexRolloutProcessProbePending = true
          }
        }
      }
    }
    if (generation !== codexRolloutProcessProbeGeneration) return
    codexRolloutProcessProbeInFlight = false
    const pending = codexRolloutProcessProbePending
    codexRolloutProcessProbePending = false
    const needsFollowup = [...codexRolloutDecisionTrackers.values()]
      .some((tracker) => tracker.coldWriterRetry || Number(tracker.rolloutLiveSequence) > 0)
    if (probeAvailable && pending) codexScheduleRolloutProcessProbe(0)
    else if (probeAvailable && needsFollowup) codexScheduleRolloutProcessProbe(CODEX_ROLLOUT_PROCESS_PROBE_MS)
  }, Math.max(0, Number(delay) || 0))
  codexRolloutProcessProbeTimer.unref?.()
}

function codexArmRolloutFileWatcher(tracker) {
  if (process.platform !== 'darwin' || typeof fs.watch !== 'function'
    || codexRolloutDecisionTrackers.get(tracker.threadId) !== tracker) return
  const existing = codexRolloutFileWatchers.get(tracker)
  if (existing) {
    codexRolloutFileWatchers.delete(tracker)
    codexRolloutFileWatchers.set(tracker, existing)
    return
  }
  if (codexRolloutFileWatchers.size >= CODEX_ROLLOUT_FILE_WATCH_LIMIT) {
    codexCloseRolloutFileWatcher(codexRolloutFileWatchers.keys().next().value)
  }
  try {
    const watcher = fs.watch(tracker.candidate, { persistent: false }, (event) => {
      if (codexRolloutFileWatchers.get(tracker) !== watcher
        || codexRolloutDecisionTrackers.get(tracker.threadId) !== tracker) return
      if (event === 'rename') codexCloseRolloutFileWatcher(tracker)
      codexRefreshRolloutDecisionTracker(tracker.threadId)
      codexArmRolloutFileWatcher(tracker)
    })
    codexRolloutFileWatchers.set(tracker, watcher)
    watcher.unref?.()
    watcher.on?.('error', () => {
      if (codexRolloutFileWatchers.get(tracker) === watcher) codexCloseRolloutFileWatcher(tracker)
    })
  } catch {
    codexCloseRolloutFileWatcher(tracker)
  }
}

function codexArmRolloutDecisionWatcher(tracker) {
  const isCurrent = () => codexRolloutDecisionTrackers.get(tracker.threadId) === tracker
  if (!isCurrent()) return
  if (!tracker.statWatcher && typeof fs.watchFile === 'function') {
    const onStatChange = (current, previous) => {
      if (!isCurrent() || tracker.statWatcher !== onStatChange) return
      if (current.dev !== previous.dev || current.ino !== previous.ino) codexCloseRolloutFileWatcher(tracker)
      codexRefreshRolloutDecisionTracker(tracker.threadId)
      if (current.size > 0) codexArmRolloutFileWatcher(tracker)
      if (!tracker.watcher) {
        tracker.watcherRetryAvailable = true
        codexArmRolloutDecisionWatcher(tracker)
      }
    }
    try {
      fs.watchFile(tracker.candidate, { persistent: false, interval: CODEX_NATIVE_STATE_RECOVERY_INTERVAL_MS }, onStatChange)
      tracker.statWatcher = onStatChange
    } catch {}
  }
  if (!tracker.watcher && typeof fs.watch === 'function') {
    try {
      const watcher = fs.watch(path.dirname(tracker.candidate), { persistent: false }, (_event, filename) => {
        if (!isCurrent() || tracker.watcher !== watcher) return
        if (filename && String(filename) !== path.basename(tracker.candidate)) return
        tracker.watcherRetryAvailable = true
        if (codexRefreshRolloutDecisionTracker(tracker.threadId)) codexArmRolloutFileWatcher(tracker)
      })
      tracker.watcher = watcher
      watcher.unref?.()
      watcher.on?.('error', () => {
        if (!isCurrent() || tracker.watcher !== watcher) return
        tracker.watcher = null
        try { watcher.close() } catch {}
        if (!tracker.watcherRetryAvailable) return
        tracker.watcherRetryAvailable = false
        queueMicrotask(() => codexArmRolloutDecisionWatcher(tracker))
      })
    } catch {
      try { tracker.watcher?.close() } catch {}
      tracker.watcher = null
    }
  }
}

function codexSyncRolloutDecisionTrackers(rows, turns, coldRollouts, dirtySnapshot, complete = true, targets) {
  const retained = new Set()
  for (const raw of rows) {
    const thread = codexRecord(raw)
    const lastTurn = turns.latest.get(thread.id)
    if (!validCodexThreadId(thread.id) || !lastTurn
      || !['interrupted', 'failed', 'inProgress', 'completed'].includes(lastTurn.status)) continue
    const rollout = codexThreadRolloutCandidate(thread)
    if (!rollout) continue
    retained.add(thread.id)
    const parentThreadId = codexSideParentThreadId(thread.id)
    const side = parentThreadId ? codexInventorySideBranchEvidence.get(thread.id) : null
    const signature = `${rollout.stat.size}:${codexTimestampMs(rollout.stat.mtimeMs)}`
    let tracker = codexRolloutDecisionTrackers.get(thread.id)
    let withdrawn = null
    if (tracker && (tracker.candidate !== rollout.candidate || tracker.parentThreadId !== parentThreadId
      || parentThreadId && tracker.sideDomain !== codexCausalDomain)) {
      if (tracker.parentThreadId) codexRestoreRolloutFallback(tracker, false)
      if (tracker.parentThreadId === parentThreadId && tracker.sideDomain === codexCausalDomain) {
        withdrawn = tracker.rolloutSettlingTurn
      }
      codexCloseRolloutDecisionTracker(tracker)
      tracker = null
    }
    const verifySide = side?.lastTurnStatus === 'inProgress' && side.turnId && tracker?.lastTurnId !== side.turnId
    if (tracker) {
      // Inventory refreshes and fs.watch callbacks race on the same rollout.
      // Reduce an unseen append before advancing the tracker's baseline, or the
      // refresh can consume the only live edge and leave stale terminal state.
      codexRefreshRolloutDecisionTracker(thread.id, { emit: false,
        orderedRootTurn: !parentThreadId && turns.readSucceededIds?.has(thread.id) ? lastTurn : undefined })
    }
    const lastTurnEvidence = ['interrupted', 'failed'].includes(lastTurn.status)
      ? codexInventoryTerminalEvidence(thread, lastTurn, Boolean(parentThreadId)) || 'inventory'
      : 'inventory'
    const idleConfirmed = codexIsConfirmedTurnEvidence(lastTurnEvidence)
    if (!tracker) {
      tracker = {
        threadId: thread.id,
        parentThreadId,
        sideDomain: parentThreadId ? codexCausalDomain : '',
        candidate: rollout.candidate,
        signature,
        size: rollout.stat.size,
        dev: rollout.stat.dev,
        ino: rollout.stat.ino,
        lastTurnId: lastTurn.id,
        lastTurnStatus: lastTurn.status,
        lastTurnStartedAt: lastTurn.startedAt,
        lastTurnCompletedAt: lastTurn.completedAt,
        lastTurnEvidence,
        idleConfirmed,
        inputCorrelations: new Set(),
        externalOpen: false,
        rolloutLiveSequence: 0,
        rolloutSettlingTurn: withdrawn,
        watcher: null,
        statWatcher: null,
        watcherRetryAvailable: true
      }
      codexRolloutDecisionTrackers.set(thread.id, tracker)
    } else {
      tracker.lastTurnId = lastTurn.id
      tracker.lastTurnStatus = lastTurn.status
      tracker.lastTurnStartedAt = lastTurn.startedAt
      tracker.lastTurnCompletedAt = lastTurn.completedAt
      tracker.lastTurnEvidence = lastTurnEvidence
      tracker.idleConfirmed = idleConfirmed
    }
    const inputCache = codexThreadPendingInputCache.get(rollout.candidate)
    const inputSampleCurrent = inputCache?.dev === rollout.stat.dev && inputCache?.ino === rollout.stat.ino
      && inputCache?.size === rollout.stat.size && inputCache.mtimeMs === codexTimestampMs(rollout.stat.mtimeMs)
      && inputCache.turnId === (lastTurn.id || '')
    if (inputSampleCurrent && inputCache.correlations instanceof Set) {
      tracker.inputTurnId = inputCache.turnId
      tracker.inputCorrelations = new Set(inputCache.correlations)
    }
    const warmSideRead = targets?.has(thread.id) && side?.status === 'notLoaded'
      && lastTurn.status === 'interrupted' && !lastTurn.interruptedAt
      && Date.now() - rollout.stat.mtimeMs < CODEX_ROLLOUT_SIDE_ACTIVITY_MAX_AGE_MS
      && (side.verifiedAttachedParent || codexSubagentDiscovery?.codexIsMachineRunThread?.(thread.id) === true)
    const recheckRolloutTurn = side && turns.readSucceededIds?.has(thread.id)
      && (lastTurn.id === tracker.rolloutSuccessorItem?.turnId || warmSideRead) ? lastTurn.id : undefined
    if (verifySide || recheckRolloutTurn) {
      codexRefreshRolloutDecisionTracker(thread.id, { force: true, observeRuntime: true, emit: false, recheckRolloutTurn })
    }
    const coldRollout = coldRollouts?.get(thread.id)
    if (coldRollout?.candidate === rollout.candidate && coldRollout.stat.ino === rollout.stat.ino
      && coldRollout.stat.dev === rollout.stat.dev
      && dirtySnapshot.get(thread.id) === codexThreadTurnStatusDirty.get(thread.id)) {
      tracker.coldWriterRetry = !coldRollout.writable
      if (coldRollout.writable) {
        codexRefreshRolloutDecisionTracker(thread.id, { force: true, emit: false, writableFile: coldRollout.stat })
        if (tracker.rolloutLiveSequence > 0) {
          tracker.externalOpen = true
          if (!parentThreadId) recordCodexTaskSync(thread.id, 'cold-rollout', { outcome: 'admitted', phase: 'inProgress', turnStartedAt: lastTurn.startedAt })
        }
      }
    }
    codexArmRolloutDecisionWatcher(tracker)
    const lastActivityAt = Math.max(lastTurn.startedAt || 0, lastTurn.completedAt || 0, lastTurn.interruptedAt || 0)
    if (!targets && thread.threadSource === 'user' && inputSampleCurrent && inputCache.asyncQuestionCovered === false
      && inputCache.readStart > Math.max(0, rollout.stat.size - codexNativeStatePathsModule.rolloutTailCacheBytes)
      && (lastTurn.status === 'inProgress' || Date.now() - lastActivityAt <= CODEX_MISSING_ACTIVITY_MAPPING_RETENTION_MS)) {
      queueCodexTargetedInventoryRead(thread.id, undefined, Date.now(), true)
    }
    if (codexRolloutFileWatchers.size < CODEX_ROLLOUT_FILE_WATCH_LIMIT
      && (lastTurn.status === 'inProgress' || Date.now() - lastActivityAt <= CODEX_MISSING_ACTIVITY_MAPPING_RETENTION_MS)) {
      codexArmRolloutFileWatcher(tracker)
    }
  }
  if (complete) {
    for (const [threadId, tracker] of [...codexRolloutDecisionTrackers]) {
      if (retained.has(threadId)) continue
      if (tracker.parentThreadId) codexRestoreRolloutFallback(tracker, false)
      codexCloseRolloutDecisionTracker(tracker)
      codexRolloutDecisionTrackers.delete(threadId)
    }
    codexScheduleRolloutProcessProbe(0)
  }
}

function readCodexNativePrimaryState() {
    const freezeSpan = freezeTrace.begin('main.read-codex-native-primary-state')
    try {
  const paths = codexNativeStatePaths()
  const stat = fs.statSync(paths.primary)
  if (!stat || typeof stat.size !== 'number' || stat.size <= 0 || stat.size > CODEX_NATIVE_STATE_MAX_BYTES) {
    throw codexError('protocol-error', 'Codex native project state is invalid')
  }
  const buffer = fs.readFileSync(paths.primary)
  const text = buffer.toString('utf8')
  let value
  try { value = JSON.parse(text) } catch { throw codexError('protocol-error', 'Codex native project state is invalid') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw codexError('protocol-error', 'Codex native project state is invalid')
  return { paths, stat, buffer, value, registry: parseCodexNativeRegistryText(text) }

    } finally { freezeTrace.end(freezeSpan) }
  }

function codexProbeExactProcess(command, args, noMatchCode = 1) {
  return codexDesktopProcessProbe
    ? codexDesktopProcessProbe.codexProbeExactProcess(command, args, noMatchCode)
    : Promise.resolve(false)
}

async function codexDesktopIsRunning() {
  return codexDesktopProcessProbe ? codexDesktopProcessProbe.codexDesktopIsRunning() : false
}

function codexProjectActionAlias(project, sourceFingerprint, now) {
  for (const [alias, entry] of codexProjectActions) {
    if (entry.expiresAt <= now) codexProjectActions.delete(alias)
    else if (entry.projectKey === project.key) {
      entry.expiresAt = now + CODEX_THREAD_ALIAS_TTL_MS
      entry.sourceFingerprint = sourceFingerprint
      entry.projectId = project.id || ''
      entry.kind = project.kind || 'project'
      return alias
    }
  }
  const alias = `cp_${crypto.randomBytes(18).toString('base64url')}`
  codexProjectActions.set(alias, {
    projectKey: project.key,
    projectId: project.id || '',
    kind: project.kind || 'project',
    sourceFingerprint,
    expiresAt: now + CODEX_THREAD_ALIAS_TTL_MS
  })
  return alias
}

function codexThreadNativeProject(thread, registry) {
  const threadId = thread.id
  if (registry.assignments.has(threadId)) {
    const project = registry.projectById.get(registry.assignments.get(threadId))
    return project ? { project, reason: 'assignment' } : null
  }
  if (registry.projectlessThreadIds.has(threadId)) {
    return { project: { id: '', key: 'chats', name: 'Chats', roots: [], kind: 'chats' }, reason: 'projectless' }
  }
  const cwd = codexNormalizeNativeRoot(thread.cwd)
  if (!cwd) return null
  const pathApi = process.platform === 'win32' ? path.win32 : path
  const matches = []
  for (const project of registry.projects) {
    for (const root of project.roots) {
      if (cwd === root || cwd.startsWith(`${root}${pathApi.sep}`)) matches.push({ project, depth: root.length })
    }
  }
  matches.sort((left, right) => right.depth - left.depth || left.project.insertionOrder - right.project.insertionOrder)
  if (matches.length > 1 && matches[0].depth === matches[1].depth && matches[0].project.key !== matches[1].project.key) throw codexError('protocol-error', 'Codex native project roots are ambiguous')
  return matches[0] ? { project: matches[0].project, reason: 'cwd' } : null
}

function codexInventoryProjectAssignments(rows, registry, relations, retainedRoots) {
  const assignments = new Map()
  const sideRelations = new Map()
  const chatsAssignment = {
    project: { id: '', key: 'chats', name: 'Chats', roots: [], kind: 'chats' },
    reason: 'projectless'
  }
  const assignStandalone = (thread) => {
    const native = codexThreadNativeProject(thread, registry)
    if (native) assignments.set(thread.id, native)
    else if (thread.codexhostExternal === true) assignments.set(thread.id, chatsAssignment)
  }
  for (const thread of rows) {
    if (relations.has(thread.id)) continue
    assignStandalone(thread)
    if (assignments.has(thread.id) || registry.assignments.has(thread.id) || thread.ephemeral || thread.codexhostExternal
      || thread.parentThreadId || thread.attachedToThreadId || thread.forkedFromId
      || (thread.threadSource != null && thread.threadSource !== 'user')) continue
    const retained = retainedRoots?.get(thread.id)
    const project = retained && !retained.minimalMembership
      && registry.projects.find(candidate => candidate.key === retained.projectKey)
    if (project) {
      assignments.set(thread.id, { project, reason: 'retained' })
      continue
    }
    const origin = codexNativeStatePathsModule?.codexThreadWorktreeOrigin(thread)
    if (origin) assignStandalone({ ...thread, cwd: origin })
  }
  for (const thread of rows) {
    const parentId = relations.get(thread.id)
    if (!parentId) continue
    const parentAssignment = assignments.get(parentId)
    if (parentAssignment) {
      assignments.set(thread.id, parentAssignment)
      sideRelations.set(thread.id, parentId)
    } else assignStandalone(thread)
  }
  return { assignments, sideRelations }
}

function sanitizeCodexTurnStatus(value, observation) {
  return codexInventoryTurnFieldsModule?.sanitizeCodexTurnStatus?.(value, observation) || null
}

function sanitizeCodexTurnStatusPage(value, observation) {
  return codexInventoryTurnFieldsModule?.sanitizeCodexTurnStatusPage?.(value, observation) || null
}

function codexNativeConnectorLiveTurn(thread) {
  return codexInventoryTurnFieldsModule?.codexNativeConnectorLiveTurn?.(thread) || null
}

function scheduleCodexFirstPromptScan(value) {
  if (codexThreadFirstPromptScanRunning || codexThreadTurnStatusRpcAvailable === false) return
  const source = codexRecord(value)
  const rows = Array.isArray(source.data) ? source.data : []
  const currentIds = new Set(rows.map((row) => codexRecord(row).id).filter(validCodexThreadId))
  for (const threadId of codexThreadFirstPromptCache.keys()) {
    if (!currentIds.has(threadId)) codexThreadFirstPromptCache.delete(threadId)
  }
  const candidates = rows.map((row) => codexRecord(row)).filter((thread) => validCodexThreadId(thread.id))
  if (!candidates.some((thread) => !codexThreadFirstPromptCache.get(thread.id)?.done)) return
  codexThreadFirstPromptScanRunning = true
  const generation = codexThreadFirstPromptScanGeneration
  Promise.resolve().then(async () => {
    let budget = CODEX_THREAD_FIRST_PROMPT_PAGE_BUDGET
    for (const thread of candidates) {
      if (budget <= 0) break
      let entry = codexThreadFirstPromptCache.get(thread.id) || { cursor: null, oldestStartedAt: 0, firstPromptAt: 0, done: false, retryAt: 0 }
      if (entry.done || entry.retryAt > Date.now()) continue
      while (!entry.done && budget > 0) {
        if (generation !== codexThreadFirstPromptScanGeneration) return
        try {
          const params = {
            threadId: thread.id,
            limit: CODEX_THREAD_FIRST_PROMPT_PAGE_LIMIT,
            sortDirection: 'desc',
            itemsView: 'notLoaded',
            ...(entry.cursor ? { cursor: entry.cursor } : {})
          }
          const page = await requestCodexRpc('thread/turns/list', params, CODEX_THREAD_TURN_STATUS_TIMEOUT_MS)
          if (generation !== codexThreadFirstPromptScanGeneration) return
          const pageSource = codexRecord(page)
          const turns = Array.isArray(pageSource.data) ? pageSource.data : []
          for (const row of turns) {
            const startedAt = codexTimestampMs(codexRecord(row).startedAt)
            if (startedAt && (!entry.oldestStartedAt || startedAt < entry.oldestStartedAt)) entry.oldestStartedAt = startedAt
          }
          entry.cursor = typeof pageSource.nextCursor === 'string' && pageSource.nextCursor ? pageSource.nextCursor : null
          entry.done = !entry.cursor
          if (entry.done && entry.oldestStartedAt) entry.firstPromptAt = entry.oldestStartedAt
          entry.retryAt = 0
          codexThreadFirstPromptCache.set(thread.id, { ...entry })
          budget -= 1
        } catch {
          if (generation !== codexThreadFirstPromptScanGeneration) return
          entry.retryAt = Date.now() + CODEX_THREAD_TURN_STATUS_RETRY_MS
          codexThreadFirstPromptCache.set(thread.id, { ...entry })
          break
        }
      }
    }
  }).finally(() => {
    if (generation === codexThreadFirstPromptScanGeneration) codexThreadFirstPromptScanRunning = false
  })
}

function listAllCodexThreads(archived, options = {}) {
  const scope = options.scope || currentCodexInventoryScope()
  if (options.fresh === true) return readCodexThreadListPages(archived, options, scope)
  const kind = archived === true ? 'archived' : 'active'
  const archiveRevision = codexInventoryArchiveRevision
  const sample = codexThreadListSamples.get(kind)
  if (sample?.archiveRevision === archiveRevision && codexSnapshotScopeCurrent(sample.scope) && codexSnapshotScopeCurrent(scope)) {
    noteCodexInventorySample(kind, 'joined')
    return sample.operation
  }
  if (!codexSnapshotScopeCurrent(scope)) return Promise.reject(codexError('inventory-superseded', 'Codex thread list changed before pagination'))
  const read = archived === true
    ? readCodexThreadListPages(true, options, scope)
    : readCodexActiveInventoryPages(options, scope)
  const operation = read.then((rows) => {
    noteCodexInventorySample(kind, 'sampled')
    return rows
  }).catch((error) => {
    if (codexThreadListSamples.get(kind)?.operation === operation) codexThreadListSamples.delete(kind)
    throw error
  })
  codexThreadListSamples.set(kind, { scope, archiveRevision, operation })
  return operation
}

async function codexInventoryRosterProof(rows, scope) {
  if (!codexAppServerRosterIdentity || !codexSubagentDiscovery?.codexReadInventoryIndex || !rows.length) return null
  const directory = codexStateSqliteDirectory()
  const index = await readCodexNativeInventoryIndex(scope, directory)
  if (!index?.complete || !codexSnapshotScopeCurrent(scope)) return null
  const directories = codexSubagentDiscovery.codexInventoryDirectories?.(codexInventoryMembershipRoots())
  if (!directories?.stamps) return null
  const source = crypto.createHash('sha256').update(JSON.stringify([
    codexAppServerRosterIdentity, index.identity, directories.stamps, 'active-default-provider'
  ])).digest('hex')
  const membership = crypto.createHash('sha256').update(rows.map(row => row.id).sort().join('\n')).digest('hex')
  return { source, membership }
}

function codexInventoryRosterFingerprint(index) {
  if (!index?.complete || !index.rows.size) return ''
  return JSON.stringify([index.identity, Array.from(index.rows, ([id, row]) => [
    id, row.archived, row.kind, row.provider, row.visible, row.attachedParent, row.rolloutPath,
    row.archived === 0 && !['subagent', 'guardian_review'].includes(row.kind)
      ? row.recency || row.updatedMs || row.updatedSecond : 0
  ])])
}

async function codexIndexedRosterWitness(scope, directory, indexed) {
  if (!codexSubagentDiscovery?.codexInventoryDirectories) return null
  const index = await readCodexNativeInventoryIndex(scope, directory, { rosterWitness: true })
  const fingerprint = codexInventoryRosterFingerprint(index)
  if (!fingerprint || !codexSnapshotScopeCurrent(scope)) return null
  const directories = codexSubagentDiscovery.codexInventoryDirectories(codexInventoryMembershipRoots(),
    indexed ? index.rows : undefined)
  if (!directories) return null
  if (indexed && (!indexed.length || !indexed.every(thread => {
    const row = index.rows.get(thread.id)
    const rollout = typeof thread.path === 'string' ? thread.path.replace(/\.zst$/, '') : ''
    return row?.archived === 0 && typeof row.rolloutPath === 'string'
      && row.rolloutPath.replace(/\.zst$/, '') === rollout && directories.rolloutPaths.get(rollout) === thread.id
  }))) return null
  return { identity: index.identity, fingerprint, directories: JSON.stringify(directories.stamps) }
}

async function readCodexActiveInventoryPages(options, scope) {
  const startedAt = Date.now()
  const directory = codexStateSqliteDirectory()
  const previous = codexVerifiedOfficialRosterScope
  const previousIds = previous && codexSnapshotScopeCurrent(previous)
    && previous.fingerprint === readCodexNativeRegistry().fingerprint
    && previous.directory === directory ? codexVerifiedOfficialThreadIds : null
  let indexed = []
  let proof = null
  const proofKey = 'eypc.codex.inventory.active-roster-proof.v2'
  const noteRoster = (disposition, complete) => noteCodexInventorySample('active-index', 'sampled', {
    segment: 'page', segmentIndex: 0, segmentCount: 1, stage: 'activity',
    coverage: complete ? 'complete' : 'unknown', disposition,
    readCount: indexed.length, totalCount: indexed.length, truncated: false,
    durationMs: Date.now() - startedAt
  })
  const readIndex = deadlineAt => readCodexThreadListPages(false, {
    ...options, stateDbOnly: true, observeMembership: false, deadlineAt
  }, scope)
  const sameWitness = (before, after) => after?.fingerprint === before.fingerprint
    && after.directories === before.directories
  try {
    let before = codexSubagentDiscovery?.codexInventoryDirectories
      ? await codexIndexedRosterWitness(scope, directory) : null
    indexed = await readIndex(startedAt + CODEX_THREAD_TURN_STATUS_TIMEOUT_MS)
    if (!before && previousIds && previous.archiveRevision === codexInventoryArchiveRevision
      && indexed.length === previousIds.size && indexed.every(thread => previousIds.has(thread.id))) {
      noteRoster('verified-cache', true)
      return indexed
    }
    if (typeof codexAppServerRosterIdentity !== 'undefined' && codexAppServerRosterIdentity) {
      if (before) {
        let after = await codexIndexedRosterWitness(scope, directory, indexed)
        if (after?.identity === before.identity && !sameWitness(before, after)) {
          before = after
          indexed = await readIndex(Date.now() + CODEX_INVENTORY_RECHECK_DEADLINE_MS)
          after = await codexIndexedRosterWitness(scope, directory, indexed)
        }
        if (sameWitness(before, after)) {
          noteRoster('verified-index', true)
          return indexed
        }
      } else {
        proof = await codexInventoryRosterProof(indexed, scope)
        const cachedProof = globalThis.utools?.dbStorage?.getItem?.(proofKey)
        if (proof && cachedProof?.source === proof.source && cachedProof.membership === proof.membership
          && Number.isSafeInteger(cachedProof.verifiedAt) && cachedProof.verifiedAt <= Date.now()
          && Date.now() - cachedProof.verifiedAt < 24 * 60 * 60 * 1_000) {
          noteRoster('verified-cache', true)
          return indexed
        }
      }
    }
  } catch (error) {
    if (error?.code === 'inventory-superseded' || !codexSnapshotScopeCurrent(scope)) throw error
  }
  if (options.background === true) {
    noteRoster('deferred', false)
    await new Promise(resolve => setTimeout(resolve, CODEX_INVENTORY_RECHECK_DEADLINE_MS))
  }
  if (!codexSnapshotScopeCurrent(scope)) throw codexError('inventory-superseded', 'Codex thread list changed before fallback')
  noteRoster('fallback', false)
  const listed = await readCodexThreadListPages(false, options, scope)
  const listedIds = new Set(listed.map(thread => thread.id))
  if (proof && indexed.length === listedIds.size && indexed.every(row => listedIds.has(row.id))) {
    const currentProof = await codexInventoryRosterProof(indexed, scope).catch(() => null)
    if (currentProof?.source === proof.source && currentProof.membership === proof.membership) {
      try { globalThis.utools?.dbStorage?.setItem?.(proofKey, { ...proof, verifiedAt: Date.now() }) } catch {}
    }
  }
  const indexedOnly = indexed.filter(thread => !listedIds.has(thread.id) && !codexRetiredThreadIds.has(thread.id)
    && codexThreadRolloutCandidate(thread))
  if (!indexedOnly.length) return listed
  let archivedIds
  try {
    archivedIds = new Set((await listAllCodexThreads(true, { scope, background: options.background })).map(thread => thread.id))
  } catch (error) {
    if (error?.code === 'inventory-superseded' || !codexSnapshotScopeCurrent(scope)) throw error
    return listed
  }
  return [...listed, ...indexedOnly.filter(thread => !archivedIds.has(thread.id) && !codexRetiredThreadIds.has(thread.id))]
    .sort((left, right) =>
      (Number(right.recencyAt) || Number(right.updatedAt) || 0) - (Number(left.recencyAt) || Number(left.updatedAt) || 0))
}

async function readCodexThreadListPages(archived, options, scope) {
  try {
    const rows = []
    const seenThreadIds = new Set()
    const seenCursors = new Set()
    let cursor = ''
    const current = options.isCurrent || (() => codexSnapshotScopeCurrent(scope))
    const strictPagination = options.sectionId || options.stateDbOnly === true
    for (let pageIndex = 0; pageIndex < (options.maxPages ?? Infinity); pageIndex += 1) {
      if (options.background === true && !options.stateDbOnly) {
        const foreground = [...codexTargetedInventoryReads]
          .filter(([, targets]) => [...targets.values()].some(target => target.background === false))
          .map(([operation]) => operation)
        if (foreground.length) await Promise.race(foreground)
      }
      if (!current()) throw codexError('inventory-superseded', 'Codex thread list changed during pagination')
      const timeout = options.deadlineAt === undefined ? undefined : options.deadlineAt - Date.now()
      if (timeout !== undefined && timeout <= 0) throw codexError('timeout', 'Codex thread list observation expired')
      const listRead = options.sectionId ? '' : archived ? 'archive' : options.stateDbOnly ? 'index' : 'activity'
      const observation = listRead && { onSent: () => { codexRosterReadCounts[listRead] += 1 } }
      const page = codexRecord(await requestCodexRpc('thread/list', {
        limit: CODEX_THREAD_PAGE_SIZE,
        archived: archived === true,
        ...(options.sectionId
          ? { sectionId: options.sectionId, sortKey: 'section_position', sortDirection: 'asc', useStateDbOnly: true, modelProviders: [] }
          : { sortKey: 'recency_at', sortDirection: 'desc', ...(options.stateDbOnly === true ? { useStateDbOnly: true } : {}) }),
        ...(cursor ? { cursor } : {})
      }, timeout, current, { observeMembership: options.observeMembership, observation }))
      if (!current()) throw codexError('inventory-superseded', 'Codex thread list changed during pagination')
      if (!Array.isArray(page.data) || strictPagination && !Object.hasOwn(page, 'nextCursor')) {
        throw codexError('protocol-error', 'Codex thread pagination is invalid')
      }
      for (const value of page.data) {
        const thread = codexRecord(value)
        if (!validCodexThreadId(thread.id)) throw codexError('protocol-error', 'Codex thread identity is invalid')
        const id = options.sectionId ? thread.id.toLowerCase() : thread.id
        if (seenThreadIds.has(id)) {
          if (strictPagination) throw codexError('protocol-error', 'Codex thread list changed during pagination')
          continue
        }
        seenThreadIds.add(id)
        rows.push(thread)
      }
      const nextCursor = page.nextCursor === null || !strictPagination && page.nextCursor == null ? ''
        : typeof page.nextCursor === 'string' && (!strictPagination || page.nextCursor.trim()) ? page.nextCursor : null
      if (nextCursor === null) throw codexError('protocol-error', 'Codex thread cursor is invalid')
      if (!nextCursor) return rows
      if (seenCursors.has(nextCursor)) throw codexError('protocol-error', 'Codex thread cursor loop detected')
      seenCursors.add(nextCursor)
      cursor = nextCursor
    }
    throw codexError('protocol-error', 'Codex section pagination limit reached')
  } catch (error) {
    if (error?.code === 'inventory-superseded') throw error
    throw codexRuntimeDiagnostics?.captureFailure(error, { stage: 'app-server', category: 'invalid-data' }) || error
  }
}

function readCodexPinnedSection(isCurrent, deadlineAt) {
  return readCodexThreadListPages(false, {
    sectionId: codexPinBridgeModule.CODEX_PINNED_SECTION_ID,
    maxPages: 5,
    deadlineAt,
    isCurrent,
    observeMembership: false
  })
}

function readCodexPinMirror() {
  return [...readCodexNativePrimaryState().registry.pinnedThreadOrder.keys()]
}

async function readCodexThreadMembershipRow(threadId, isCurrent) {
  const response = await requestCodexRpc('thread/read', { threadId, includeTurns: false },
    CODEX_THREAD_TURN_STATUS_TIMEOUT_MS, isCurrent, { observeMembership: false })
  const thread = codexRecord(response?.thread)
  return isCurrent?.() !== false && thread.id === threadId && sanitizeCodexActivityStatus(thread.status) ? thread : null
}

async function recoverCodexTargetedInventory(targets, scope) {
  const startedAt = Date.now()
  const directory = codexStateSqliteDirectory()
  const current = () => codexSnapshotScopeCurrent(scope) && directory === codexStateSqliteDirectory()
    && codexInventoryMembershipEnabled()
  const registryUnavailable = () => {
    if (!current()) return
    scheduleCodexNativeInventoryCoverage()
    for (const [id, target] of targets) {
      target.dispatchReason = 'registry-unavailable'
      if (target.requestedAt) recordCodexTaskSync(codexSideParentThreadId(id) || id, 'inventory-targeted-read', {
        outcome: 'held', reason: target.dispatchReason, queuedAt: target.queuedAt, requestedAt: target.requestedAt
      }, id)
      if (!target.registryRetry && !target.background && (!target.hint || codexWatchedRolloutCandidates.get(id) === target.hint)) {
        queueCodexTargetedInventoryRead(id, target.hint, Date.now(), false, true)
      }
    }
  }
  let registry
  try { registry = await readCodexNativeRegistry({ refresh: true }) } catch { return registryUnavailable() }
  if (!current()) return
  // A new thread itself changes the registry. Rebuild the global roster in
  // the background without holding its first Turn behind the coverage timer.
  const registryDrift = Boolean(codexActivitySourceFingerprint && codexActivitySourceFingerprint !== registry.fingerprint)
  if (registryDrift) scheduleCodexNativeInventoryCoverage()
  const attachmentRead = readCodexAttachedSides(scope, directory)
  const completionReadIds = [...targets.keys()].filter(id => {
    const known = codexActivityInventory.get(id)
    return !codexSideParentThreadId(id) && (!known || known.minimalMembership
      || known.unreadAuthority === 'unavailable' || known.targetedCompletionRead)
  })
  const completionRead = completionReadIds.length
    ? codexSubagentDiscovery?.codexReadRootCompletionReceipts?.(directory, completionReadIds, current) : null
  const unreadStorage = codexDesktopOpenObservation?.unreadStorage
  const unreadPath = completionReadIds.length && unreadStorage ? codexNativeStatePaths().primary : ''
  const unreadBinding = codexDesktopBridge?.readStateBinding
  const desktopUnread = unreadPath && !codexDesktopBridge?.inventory?.size
    ? unreadStorage.loadIfMissing(unreadPath, codexDesktopUnreadReadGuard(unreadPath)) : null
  let attached
  const attachmentCurrent = () => ((codexSubagentDiscovery?.codexCurrentAttachedSides?.(directory) || attached)?.topologyRevision
    || 0) === (attached?.topologyRevision || 0)
  const reads = new Map()
  const guards = new Map()
  const proofs = new Map()
  const prefetchedTurns = new Map()
  function read(threadId) {
    if (reads.has(threadId)) return reads.get(threadId)
    const parent = codexSideParentThreadId(threadId)
    const target = targets.get(threadId)
    const hint = target?.hint
    const hintedFile = hint && codexRolloutProof(hint)
    const fence = codexTargetedInventoryFences.get(threadId) || {}
    codexTargetedInventoryFences.set(threadId, fence)
    const memberCurrent = () => current() && codexTargetedInventoryFences.get(threadId) === fence
      && !codexRetiredThreadIds.has(threadId)
      && !codexLocalArchiveRecoverySuppressions.has(threadId)
      && !codexSubagentDiscovery?.codexIsInternalReviewThread?.(threadId)
      && codexSideParentThreadId(threadId) === parent
      && (!hint || codexWatchedRolloutCandidates.get(threadId) === hint)
    const guard = () => memberCurrent() && attachmentCurrent() && !attached?.retired.has(threadId)
    guards.set(threadId, guard)
    const operation = (async () => {
      if (!memberCurrent() || hint && !hintedFile) {
        if (target) target.dispatchReason = hint && !hintedFile ? 'rollout-unavailable' : 'member-changed'
        return null
      }
      if (target) {
        target.dispatchReason = 'send-unavailable'
        const dirty = codexThreadTurnStatusDirty.get(threadId)
        const cached = codexThreadTurnStatusCache.get(threadId)
        const liveSequence = () => codexDesktopBridge?.parentLiveEvidenceSequence?.(parent || threadId, parent ? threadId : '') || 0
        const live = liveSequence()
        const turnCurrent = () => {
          const valid = memberCurrent() && codexThreadTurnStatusDirty.get(threadId) === dirty
            && codexThreadTurnStatusCache.get(threadId) === cached && liveSequence() === live
          if (!valid && !target.requestedAt) target.dispatchReason = 'turn-superseded'
          return valid
        }
        const observation = {
          onSent: requestedAt => {
            if (!current()) return
            target.statusRequestedAt = observation.statusRequestedAt
            recordCodexTargetedInventoryDispatch(threadId, target, requestedAt, registryDrift ? 'registry-drift' : '')
          }
        }
        const result = requestCodexRpc('thread/turns/list', {
          threadId, limit: 2, sortDirection: 'desc', itemsView: 'notLoaded'
        }, CODEX_THREAD_TURN_STATUS_TIMEOUT_MS, turnCurrent, { observation }).catch(() => null)
        prefetchedTurns.set(threadId, { result, observation, current: turnCurrent })
      }
      const [thread, attachmentSample] = await Promise.all([
        readCodexThreadMembershipRow(threadId, memberCurrent).catch(() => null), attachmentRead
      ])
      if (!attached) attached = attachmentSample
      const indexedParent = attached?.parents.get(threadId)
      if (!thread || !guard() || thread.ephemeral === true || thread.threadSource === 'guardian_review') return null
      const proof = codexRolloutProof(thread)
      if (!proof && !indexedParent && !thread.attachedToThreadId) return null
      if (hintedFile && (!proof || hintedFile.candidate !== proof.candidate
        || hintedFile.dev !== proof.dev || hintedFile.ino !== proof.ino)) return null
      if (indexedParent && (thread.threadSource !== 'user'
        || thread.attachedToThreadId && thread.attachedToThreadId !== indexedParent
        || !attached.verified && thread.attachedToThreadId !== indexedParent)) return null
      if (!attached?.verified && !thread.attachedToThreadId
        && codexInventorySideBranchEvidence.get(threadId)?.nativeAttachedParent) return null
      proofs.set(threadId, proof)
      return indexedParent ? { ...thread, attachedToThreadId: indexedParent } : thread
    })()
    reads.set(threadId, operation)
    return operation
  }
  const rows = new Map()
  const directParent = codexInventoryThreadTopologyModule?.codexInventoryDirectParent
  if (!directParent) return
  const queued = [...targets.keys()]
  await Promise.all(Array.from({ length: Math.min(queued.length, CODEX_THREAD_TURN_STATUS_CONCURRENCY) }, async () => {
    while (current() && queued.length) {
      let id = queued.shift()
      const pathIds = new Set()
      while (validCodexThreadId(id) && !pathIds.has(id) && pathIds.size < 8) {
        pathIds.add(id)
        const thread = await read(id)
        if (!thread) break
        rows.set(id, thread)
        id = directParent(thread)
      }
    }
  }))
  if (!current()) return
  const discoveredParents = codexInventoryThreadTopologyModule?.codexAttachedSideParentsForRoots(
    attached?.parents || new Map(), rows.keys()) || new Map()
  const descendants = [...discoveredParents].filter(([id, parent]) =>
    !rows.has(id) && codexInventorySideBranchEvidence.get(id)?.nativeAttachedParent !== parent)
    .slice(0, CODEX_WATCHED_ROLLOUT_LIMIT).map(([id]) => id)
  if ([...targets.values()].some(target => target.background === false)) {
    for (const id of descendants.splice(0)) queueCodexTargetedInventoryRead(id, undefined, Date.now(), true)
  }
  while (descendants.length && current()) {
    await Promise.all(descendants.splice(0, CODEX_THREAD_TURN_STATUS_CONCURRENCY).map(async id => {
      const row = await read(id)
      if (row) rows.set(id, row)
    }))
  }
  const topology = codexInventoryThreadTopologyModule?.codexInventoryThreadTopology([...rows.values()],
    codexDesktopSideRelations, attached?.parents)
  if (!topology || !current()) return
  const pathCurrent = threadId => {
    const visited = new Set()
    for (let id = threadId; id; id = directParent(rows.get(id))) {
      if (visited.has(id) || !rows.has(id) || !guards.get(id)?.()) return false
      visited.add(id)
    }
    return true
  }
  const validRows = [...rows.values()].filter(row => !topology.isolated.has(row.id)
    && (!directParent(row) || topology.relations.has(row.id)))
  const retainedRoots = codexActivitySourceFingerprint === registry.fingerprint ? codexActivityInventory : undefined
  const initialProjects = codexInventoryProjectAssignments(validRows, registry, topology.relations, retainedRoots)
  const { assignments, sideRelations } = initialProjects
  const eligibleRows = validRows.filter(row => assignments.has(row.id)
    && (sideRelations.has(row.id) || !directParent(row)))
  const dirty = new Map(eligibleRows.map(row => [row.id, codexThreadTurnStatusDirty.get(row.id)]))
  const dirtyIds = new Set(eligibleRows.filter(row => targets.has(row.id)
    || !codexThreadTurnStatusCache.has(row.id)).map(row => row.id))
  const turns = await readCodexThreadTurnStatuses(eligibleRows, dirtyIds, sideRelations, scope, pathCurrent, prefetchedTurns)
  const [cold, attachmentCheck, completionReceipts] = await Promise.all([
    codexProbeColdRolloutActivity(eligibleRows.filter(row => !codexRolloutDecisionTrackers.has(row.id)), turns, sideRelations),
    attached?.verified ? readCodexAttachedSides(scope, directory) : null,
    completionRead,
    desktopUnread
  ])
  if (!current()) return
  let currentRegistry
  try { currentRegistry = await readCodexNativeRegistry({ refresh: true }) } catch { return registryUnavailable() }
  if (!current()) return
  if (!attachmentCurrent() || attached?.verified && !attachmentCheck?.verified
    && (attachmentCheck?.readSequence || 0) <= attached.readSequence) {
    scheduleCodexNativeInventoryCoverage()
    return
  }
  const changedDuringRead = registry.fingerprint !== currentRegistry.fingerprint
  const baselineChanged = Boolean(codexActivitySourceFingerprint && codexActivitySourceFingerprint !== registry.fingerprint)
  const finalProjects = changedDuringRead || (retainedRoots && baselineChanged)
    ? codexInventoryProjectAssignments(validRows, currentRegistry, topology.relations) : initialProjects
  const conflicts = registryDrift || changedDuringRead || baselineChanged
    ? codexInventoryThreadTopologyModule.codexTargetedProjectConflicts(validRows, initialProjects, finalProjects, codexActivityInventory)
    : null
  if (changedDuringRead || (baselineChanged && !registryDrift)) scheduleCodexNativeInventoryCoverage()
  for (const [id, target] of targets) {
    const parent = topology.relations.get(id) || id
    if (!conflicts?.has(id) && !conflicts?.has(parent)) continue
    recordCodexTaskSync(parent, 'inventory-targeted-read', {
      outcome: 'held', reason: 'project-unverified', queuedAt: target.queuedAt, requestedAt: target.requestedAt
    }, id)
    if (changedDuringRead && !target.registryRetry && pathCurrent(id)) {
      queueCodexTargetedInventoryRead(id, target.hint, Date.now(), target.background, true)
    }
  }
  let unreadIds = null
  if (unreadPath && unreadPath === codexNativeStatePaths().primary) {
    try { unreadIds = readCodexDesktopUnreadIds() } catch {}
  }
  const stableRows = new Set(eligibleRows.filter(row => {
    if (conflicts?.has(row.id)) return false
    if (dirty.get(row.id) !== codexThreadTurnStatusDirty.get(row.id)) return false
    const before = proofs.get(row.id)
    const after = codexRolloutProof(row)
    return before ? after?.candidate === before.candidate && after.ino === before.ino && after.dev === before.dev : !after
  }).map(row => row.id))
  const liveRows = eligibleRows.filter(row => {
    if (!pathCurrent(row.id)) return false
    for (let id = row.id; id; id = directParent(rows.get(id))) {
      if (!stableRows.has(id)) return false
    }
    return true
  })
  const retiredRoots = new Set()
  const roots = new Map()
  const removedMembers = []
  const priorPackageRevision = companionTaskKernel?.getPackage?.()?.packageRevision || 0
  const priorCheckpoints = new Map(liveRows.filter(row => targets.has(row.id)).map(row => {
    const parent = sideRelations.get(row.id)
    const key = parent ? `codex-child:${codexPrivateBranchRef(parent, row.id)}` : codexThreadKey(row.id)
    return [row.id, companionTaskKernel?.getActivityCheckpoint?.(key)]
  }))
  const targetedMembership = { parents: new Map(), replacements: new Map() }
  for (const row of liveRows) {
    if (sideRelations.has(row.id)) continue
    const known = codexActivityInventory.get(row.id)
    // A concurrent live event owns its current Turn. Only missing or
    // still-minimal roots take their initial evidence from this read.
    const turn = turns.latest.get(row.id)
    if ((!known || known.minimalMembership) && turn) {
      const [projection] = sanitizeCodexThreads([row], currentRegistry, finalProjects.assignments, turns.latest, unreadIds, turns.unresolvedIds)
      if (!projection) continue
      const connector = sanitizeCodexActivityStatus(row.status)
      const activity = known || {}
      const merged = codexMergedInventoryTurnFields({ ...projection, lastTurnId: turn.id,
        turnPredecessorId: turn.predecessorId, turnStartedAtPrecisionMs: turn.turnStartedAtPrecisionMs,
        terminalAtPrecisionMs: turn.terminalAtPrecisionMs, statusRequestedAt: turn.statusRequestedAt,
        statusReceivedAt: turn.statusReceivedAt }, activity)
      const retainedLive = activity.appServerLiveActive === true && activity.lastTurnId
      Object.assign(activity, {
        key: projection.key, actionAlias: projection.actionAlias, displayName: projection.name,
        projectKey: projection.projectKey, projectName: projection.projectName, projectKind: projection.projectKind,
        minimalMembership: false, targetedInventoryProjection: projection, updatedAt: projection.updatedAt,
        ...(!retainedLive ? {
          ...projection, ...merged, connectorStatus: projection.status, connectorActiveFlags: projection.activeFlags,
          connectorStatusAuthority: projection.statusAuthority, connectorWaitingSince: projection.waitingSince,
          rolloutFallbackStatus: connector.status, rolloutFallbackActiveFlags: connector.activeFlags,
          activityEvidence: 'connector', groupActivityConfirmed: false,
          lastTurnId: merged.lastTurnId || turn.id
        } : {})
      })
      if (!retainedLive && connector.status === 'active' && !connector.activeFlags.length
        && turn.status === 'inProgress' && turns.readSucceededIds.has(row.id)) {
        codexMarkAppServerLiveActive(activity, true)
        activity.status = 'active'
        activity.statusAuthority = 'app-server-live'
        activity.activityEvidence = 'activity-event'
      }
      codexActivityInventory.set(row.id, activity)
      codexActivityThreadIds.set(activity.key, row.id)
      roots.set(row.id, activity)
    } else if (known) {
      if (targets.has(row.id) && turn?.id && turns.readSucceededIds.has(row.id)) {
        const tracker = codexRolloutDecisionTrackers.get(row.id)
        if (tracker?.rolloutPendingRootStart || ['completed', 'interrupted', 'failed'].includes(turn.status) && tracker) {
          codexRefreshRolloutDecisionTracker(row.id, { emit: false, orderedRootTurn: turn })
        }
        const turnIsCurrent = codexInventoryTurnFieldsModule?.codexTurnReadIsCurrent(turn, known.statusReceivedAt)
        const order = codexInventoryTurnFieldsModule?.compareInventoryTurns(known, turn)
        if (turnIsCurrent && row.status?.type === 'active' && turn.status === 'inProgress' && (order === 'newer' || !known.lastTurnId)
          && !row.status?.activeFlags?.length) {
          codexApplyStartedTurnNotification(codexDesktopBridge, known, row.id, turn, row.id, true)
        } else {
          const terminal = codexTargetedRootTerminal(row, turn, known)
          if (terminal) codexApplyCompletedTurnNotification(codexDesktopBridge, known, row.id, terminal.turn, {
            predecessorId: terminal.turn.predecessorId, deferPublish: true, targetedRead: true, evidence: terminal.evidence
          })
        }
      }
      roots.set(row.id, known)
    }
    const root = roots.get(row.id)
    if (!root) continue
    const nativeUnread = unreadIds && codexDesktopShadow?.codexApplyNativeConnectorUnread(root, row.id, unreadIds)
    if (nativeUnread?.applied) codexDesktopBridge?.notePersistedUnread(row.id, nativeUnread.hasUnreadTurn)
    const receipt = completionReceipts?.get(row.id)
    if (row.threadSource === 'user' && row.codexhostExternal !== true && turn?.status === 'completed'
      && turns.readSucceededIds.has(row.id) && receipt?.turnId === turn.id
      && unreadBinding === codexDesktopBridge?.readStateBinding
      && receipt.requestedAt >= (codexRootCompletionRead(root, codexDesktopBridge)?.requestedAt || 0)) {
      root.targetedCompletionRead = { ...receipt, domain: scope.domain, binding: unreadBinding }
    }
    targetedMembership.parents.set(root.key, '')
    const previousParent = codexSideParentThreadId(row.id)
    if (previousParent) {
      const previousKey = `codex-child:${codexPrivateBranchRef(previousParent, row.id)}`
      removedMembers.push(previousKey)
      targetedMembership.replacements.set(previousKey, root.key)
      const previousRoot = codexActivityInventory.get(previousParent)
      if (previousRoot) roots.set(previousParent, previousRoot)
      codexForgetInventorySideRelation(row.id)
    }
  }
  const relations = new Map()
  const rowsById = new Map()
  const stableIds = new Set(liveRows.map(row => row.id))
  for (const row of liveRows) {
    const parent = sideRelations.get(row.id)
    const root = roots.get(parent)
    if (!root || !targetedMembership.parents.has(root.key) || !stableIds.has(directParent(row))) continue
    const memberKey = `codex-child:${codexPrivateBranchRef(parent, row.id)}`
    targetedMembership.parents.set(memberKey, root.key)
    const previousParent = codexSideParentThreadId(row.id)
    if (previousParent && previousParent !== parent) {
      const previousKey = `codex-child:${codexPrivateBranchRef(previousParent, row.id)}`
      removedMembers.push(previousKey)
      targetedMembership.replacements.set(previousKey, memberKey)
      const previousRoot = codexActivityInventory.get(previousParent)
      if (previousRoot) roots.set(previousParent, previousRoot)
    }
    const previousKey = codexArchivedActivityKey(row.id)
    if (previousKey) {
      retiredRoots.add(previousKey)
      targetedMembership.replacements.set(previousKey, memberKey)
      roots.delete(row.id)
    }
    relations.set(row.id, parent)
    rowsById.set(row.id, row)
  }
  codexObserveThreadMembership(liveRows)
  codexSyncInventorySideTopology(relations, topology.depths, rowsById, turns, null, 0, attachmentCheck || attached, false, true)
  const trackedRows = liveRows.filter(row => roots.has(row.id) || relations.has(row.id))
  for (const row of trackedRows) {
    if (!targets.has(row.id) || !turns.readSucceededIds.has(row.id) || row.threadSource !== 'user') continue
    const turn = turns.latest.get(row.id)
    if (turn?.id) codexThreadPersistedInputEvidence(row, turn, { targeted: true })
  }
  if (trackedRows.length) codexSyncRolloutDecisionTrackers(trackedRows, turns, cold, dirty, false, targets)
  if (!codexActivitySourceFingerprint && roots.size) codexActivitySourceFingerprint = currentRegistry.fingerprint
  const verifiedTopology = codexAllSideRelations()
  const unresolved = attachmentCheck?.verified && codexSubagentDiscovery?.codexInventorySideCoverage?.(
    codexNativeInventorySample, new Set(roots.keys()), verifiedTopology, verifiedTopology)
  const missingRoots = unresolved && new Set(unresolved.values())
  const relationCoverage = missingRoots && new Map([...roots].filter(([id]) =>
    codexVerifiedOfficialThreadIds?.has(id) && !codexRetiredThreadIds.has(id)).map(([id, root]) => [root.key, !missingRoots.has(id)]))
  if (roots.size) emitCodexActivityDelta([...roots.values()], false, 'urgent', [...retiredRoots], {
    removedMemberKeys: removedMembers, allowWithoutFingerprint: true, forcePrivateEvidence: true, targetedMembership, relationCoverage
  })
  const published = companionTaskKernel?.getPackage?.()
  const publishedMembers = companionTaskKernel?.getCodexDiagnosticMembers?.(published)
  for (const [id, root] of roots) {
    const tracker = codexRolloutDecisionTrackers.get(id)
    if (!tracker) continue
    const observation = codexDeferredRolloutObservations.get(tracker)
    if (observation) codexFinishRolloutObservation(tracker, observation, published)
    if (tracker.rolloutPendingRootStart) codexClearPublishedRolloutStart(tracker, root)
  }
  let admittedTargetCount = 0
  const nativeSamples = []
  for (const row of trackedRows) {
    if (!targets.has(row.id)) continue
    const parent = relations.get(row.id) || row.id
    const memberKey = parent === row.id ? roots.get(row.id)?.key : `codex-child:${codexPrivateBranchRef(parent, row.id)}`
    const turn = turns.latest.get(row.id)
    const turnKey = turn?.id && memberKey ? companionCausalKey('codex', memberKey, codexDesktopRequestCorrelation({ id: turn.id })) : ''
    const checkpoint = companionTaskKernel?.getActivityCheckpoint?.(memberKey)
    const runtime = codexRolloutDecisionTrackers.get(row.id)?.decisionState?.runtime
    const nativeEnded = runtime?.turnId === turn?.id && runtime?.phase === turn?.status && runtime?.terminalAtPrecisionMs
    const newerNativeProgress = !nativeEnded && ['interrupted', 'completed', 'failed'].includes(turn?.status)
      && (runtime?.observedTurnId === turn.id && runtime.observedTurnProgressAt > turn.statusRequestedAt
        || runtime?.phase === 'active' && runtime.turnId === turn.id && runtime.edgeAt > turn.statusRequestedAt)
    const olderTurn = turn?.id && parent === row.id && codexInventoryTurnFieldsModule?.compareInventoryTurns(roots.get(row.id), turn) === 'older'
    const memberRef = memberKey && typeof companionDiagnosticTaskRef === 'function' ? companionDiagnosticTaskRef('codex', memberKey) : ''
    const turnRef = memberRef && turnKey ? companionDiagnosticTaskRef('codex', `turn:${turnKey}`) : ''
    const member = publishedMembers?.get(codexThreadKey(parent))?.find(row => row.memberRef === memberRef && row.turnRef === turnRef)
    const outcome = codexInventoryTurnFieldsModule?.codexTargetedTurnAdmission?.(
      turn, turnKey, scope.domain, priorCheckpoints.get(row.id), checkpoint,
      turns.readSucceededIds.has(row.id) && !newerNativeProgress && !olderTurn, member?.turn || '') || 'held'
    const decisionAt = Date.now()
    let packageRevision
    if (turn?.id && memberRef) {
      if (outcome === 'admitted' && published?.packageRevision > priorPackageRevision) packageRevision = published.packageRevision
      const terminalAt = turn.completedAt || turn.interruptedAt
      nativeSamples.push({
        memberRef,
        taskRef: companionDiagnosticTaskRef('codex', codexThreadKey(parent)),
        ...(turnRef ? { turnRef } : {}),
        admission: outcome, decisionAt, packageRevision,
        statusRequestedAt: turn.statusRequestedAt,
        statusReceivedAt: turn.statusReceivedAt,
        ...(turns.readSucceededIds.has(row.id) && turn.statusRequestedAt === targets.get(row.id).statusRequestedAt
          ? targets.get(row.id).connectionEvidence : {}),
        root: parent === row.id,
        turn: codexInventoryTurnFieldsModule?.codexDiagnosticTurnKind?.(turn),
        ...(turn.startedAt ? turn.turnStartedAtPrecisionMs === 1_000
          ? { turnStartedSecond: Math.floor(turn.startedAt / 1_000) } : { turnStartedAt: turn.startedAt } : {}),
        ...(terminalAt ? turn.terminalAtPrecisionMs === 1_000
          ? { terminalSecond: Math.floor(terminalAt / 1_000) } : { terminalAt } : {})
      })
    }
    recordCodexTaskSync(parent, 'inventory-targeted-read', {
      outcome, receivedAt: turn?.statusReceivedAt || decisionAt, durationMs: decisionAt - startedAt,
      turnStartedAt: turn?.startedAt, packageRevision,
      queuedAt: targets.get(row.id).queuedAt, requestedAt: turn?.statusRequestedAt
    }, row.id)
    if (!checkpoint) {
      scheduleCodexNativeInventoryCoverage()
      continue
    }
    if (!turns.unresolvedIds.has(row.id)) admittedTargetCount += 1
    if (codexWatchedRolloutCandidates.get(row.id) === targets.get(row.id)?.hint) codexWatchedRolloutCandidates.delete(row.id)
    if (turns.unresolvedIds.has(row.id)) scheduleCodexNativeInventoryCoverage()
    else if (codexThreadTurnStatusDirty.get(row.id) === dirty.get(row.id)) codexThreadTurnStatusDirty.delete(row.id)
    if (!codexThreadGoalCache.has(row.id) && codexThreadGoalRpcAvailable !== false) {
      void refreshCodexThreadGoal(row.id, { publish: true })
    }
  }
  if ([...targets.keys()].some(id => !roots.has(id) && !relations.has(id)
    && !codexWatchedRolloutCandidates.has(id))) scheduleCodexNativeInventoryCoverage()
  noteCodexInventorySample('targeted-inventory', 'sampled', {
    segment: 'targeted', segmentIndex: 0, segmentCount: 2,
    coverage: admittedTargetCount === targets.size ? 'complete' : 'partial',
    readCount: admittedTargetCount, totalCount: targets.size, truncated: admittedTargetCount < targets.size,
    firstReadback: admittedTargetCount > 0, emittedAt: Date.now(), durationMs: Date.now() - startedAt, members: nativeSamples
  })
}

async function recoverCodexThreadsMissingFromInventory(rows, candidateThreadIds, archivedThreadIds, sideParents, scope, attachedParents = new Map(), watchedRollouts = new Map()) {
  const knownIds = new Set(rows.map((row) => codexRecord(row).id).filter(validCodexThreadId))
  const canRecover = threadId => {
    const retired = codexRetiredThreadIds.get(threadId)
    return !retired || retired === 'archive-inventory-confirmed' && attachedParents.has(threadId)
  }
  const candidateIds = [...candidateThreadIds]
    .filter((threadId) => validCodexThreadId(threadId)
      && !knownIds.has(threadId)
      && !archivedThreadIds.has(threadId)
      && canRecover(threadId))
  if (!candidateIds.length) return rows

  const queue = [...candidateIds]
  const recovered = new Map()
  const workers = Array.from(
    { length: Math.min(CODEX_THREAD_TURN_STATUS_CONCURRENCY, queue.length) },
    async () => {
      for (;;) {
        if (!codexSnapshotScopeCurrent(scope)) return
        const threadId = queue.shift()
        if (!threadId) return
        const attachedParent = attachedParents.get(threadId)
        const watched = watchedRollouts.get(threadId)
        const retirement = codexRetiredThreadIds.get(threadId)
        try {
          const current = () => codexSnapshotScopeCurrent(scope) && canRecover(threadId)
            && codexRetiredThreadIds.get(threadId) === retirement
            && (!watched || codexWatchedRolloutCandidates.get(threadId) === watched)
          const thread = await readCodexThreadMembershipRow(threadId, current)
          if (!current()) continue
          if (attachedParent) {
            if (thread?.threadSource === 'user' && (thread.attachedToThreadId === undefined || thread.attachedToThreadId === attachedParent)) {
              recovered.set(threadId, { ...thread, attachedToThreadId: attachedParent })
            }
            continue
          }
          const parentId = sideParents.get(threadId)
          if (watched && !parentId) {
            if (!thread || !['cli', 'vscode'].includes(thread.source) || thread.ephemeral === true
              || thread.parentThreadId || thread.attachedToThreadId || thread.forkedFromId
              || codexSideParentThreadId(threadId) || codexLocalArchiveRecoverySuppressions.has(threadId)
              || codexSubagentDiscovery?.codexIsMachineRunThread?.(threadId)) continue
            const expected = codexThreadRolloutCandidate(watched)
            const actual = codexThreadRolloutCandidate(thread)
            if (!expected || !actual || expected.candidate !== actual.candidate
              || expected.stat.dev !== actual.stat.dev || expected.stat.ino !== actual.stat.ino) continue
            recordCodexTaskSync(threadId, 'inventory-targeted-read', { outcome: 'admitted' })
          }
          if (thread && (!parentId || thread.threadSource === 'user' && thread.forkedFromId === parentId
            && (!thread.parentThreadId || thread.parentThreadId === parentId)
            && codexThreadRolloutCandidate(thread))) recovered.set(threadId, thread)
        } catch {
          const previous = attachedParent && codexInventorySideBranchEvidence.get(threadId)
          if (codexSnapshotScopeCurrent(scope) && !codexRetiredThreadIds.has(threadId)
            && previous?.nativeAttachedParent === attachedParent && previous.attachedMetadata) {
            recovered.set(threadId, { ...previous.attachedMetadata, status: { type: 'notLoaded' }, attachmentReadFailed: true })
          }
        }
      }
    }
  )
  await Promise.all(workers)
  return recovered.size
    ? [...rows, ...candidateIds.map((threadId) => recovered.get(threadId)).filter(Boolean)]
    : rows
}

function markCodexThreadTurnStatusDirty(threadId) {
  if (!validCodexThreadId(threadId)) return
  if (codexThreadTurnStatusCache.get(threadId)?.emptySideHistory) codexThreadTurnStatusCache.delete(threadId)
  codexThreadTurnStatusDirtyGeneration += 1
  codexThreadTurnStatusDirty.set(threadId, codexThreadTurnStatusDirtyGeneration)
}

function codexSideHistoryReadScope(threadId, desktop) {
  return {
    generation: codexInventoryMembershipGeneration,
    desktop,
    stream: desktop?.streamGeneration,
    dirty: codexThreadTurnStatusDirty.get(threadId)
  }
}

function codexSideHistoryScopeCurrent(scope) {
  return scope.generation === codexInventoryMembershipGeneration
    && (!scope.desktop || scope.desktop === codexDesktopBridge && scope.stream === scope.desktop.streamGeneration)
}

function codexSideHistoryRolloutCurrent(rollout) {
  const after = rollout.logicalPath
    ? codexNativeStatePathsModule?.codexCompressedSideHistoryCandidate({ path: rollout.logicalPath })
    : codexThreadRolloutCandidate({ path: rollout.candidate })
  return after?.candidate === rollout.candidate && after.stat.ino === rollout.stat.ino
    && after.stat.dev === rollout.stat.dev && after.stat.size === rollout.stat.size && after.stat.mtimeMs === rollout.stat.mtimeMs
}

async function codexReadCompressedSideHistory(rollout) {
  const maximumBytes = CODEX_ROLLOUT_PENDING_INPUT_TAIL_BYTES
  if (rollout.stat.size > maximumBytes) return ''
  try {
    const zlib = require('node:zlib')
    if (typeof zlib.zstdDecompress === 'function') {
      const file = await fs.promises.open(rollout.candidate, 'r')
      const buffer = Buffer.alloc(rollout.stat.size)
      try {
        const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
        const stat = await file.stat()
        if (bytesRead !== buffer.length || stat.dev !== rollout.stat.dev || stat.ino !== rollout.stat.ino
          || stat.size !== rollout.stat.size || stat.mtimeMs !== rollout.stat.mtimeMs
          || !codexSideHistoryRolloutCurrent(rollout)) return ''
      } finally {
        await file.close()
      }
      const params = { [zlib.constants.ZSTD_d_windowLogMax]: Math.log2(maximumBytes) }
      return await new Promise(resolve => zlib.zstdDecompress(buffer, { maxOutputLength: maximumBytes, params },
        (error, output) => resolve(error ? '' : output.toString('utf8'))))
    }
    if (process.platform !== 'darwin' || typeof execFile !== 'function') return ''
    const command = ['/usr/bin/zstd', '/opt/homebrew/bin/zstd', '/usr/local/bin/zstd'].find(candidate => fs.existsSync(candidate))
    if (!command) return ''
    return await new Promise(resolve => execFile(command, ['-d', '-c', '-q', '-M8MB', '--', rollout.candidate], {
      encoding: 'utf8', maxBuffer: maximumBytes, timeout: CODEX_THREAD_TURN_STATUS_TIMEOUT_MS, windowsHide: true
    }, (error, output) => resolve(error ? '' : output)))
  } catch {
    return ''
  }
}

async function codexRememberEmptySideHistory(thread, parentThreadId, page, scope, rollout, tail, isCurrent) {
  // A complete empty page can describe a registered Side before its first Turn.
  // Keep it in the Turn cache so new Turn evidence replaces it at this boundary.
  if (!codexDesktopActivityResolution?.codexDesktopUnloadedSideMetadata(thread, thread.id, parentThreadId, thread.attachedToThreadId)
    || !codexInventoryTurnFieldsModule?.codexExactEmptyTurnPage(page)
    || !codexSideHistoryScopeCurrent(scope) || scope.dirty !== codexThreadTurnStatusDirty.get(thread.id)
    || codexThreadTurnStatusCache.get(thread.id)?.turn) return false
  const evidence = rollout || codexThreadRolloutCandidate(thread)
  if (!evidence && typeof thread.path === 'string' && thread.path) return false
  if (evidence) {
    const text = evidence.logicalPath ? await codexReadCompressedSideHistory(evidence)
      : tail ?? codexReadRolloutTail(evidence.candidate, evidence.stat, CODEX_ROLLOUT_PENDING_INPUT_TAIL_BYTES)
    if (!text || !codexSideHistoryRolloutCurrent(evidence) || codexRolloutRuntimeStateText(text).edge !== 'none'
      || codexRolloutPendingUserInputStateText(text).pending
      || codexRolloutPendingPlanStateText(text).planReady) return false
    if (evidence.logicalPath) {
      try {
        const header = JSON.parse(text.slice(0, text.indexOf('\n')))
        if (header.type !== 'session_meta' || header.payload?.id !== thread.id) return false
      } catch {
        return false
      }
    }
  }
  if (isCurrent?.() === false || !codexSideHistoryScopeCurrent(scope) || scope.dirty !== codexThreadTurnStatusDirty.get(thread.id)
    || codexThreadTurnStatusCache.get(thread.id)?.turn) return false
  // The query scope protects admission. Accepted history stays tied to the
  // source session, relation and rollout even when the Desktop stream drops.
  codexThreadTurnStatusCache.set(thread.id, { nonConversation: true,
    emptySideHistory: { generation: scope.generation, parentThreadId, rollout: evidence } })
  return true
}

function codexRecoverAttachedSideInterruption(thread, proof, observation) {
  if (!thread.attachedToThreadId || !proof || !codexSameRolloutProof(proof, codexRolloutProof(thread))) return null
  const text = codexReadRolloutTail(proof.candidate, proof, CODEX_ROLLOUT_PENDING_INPUT_TAIL_BYTES)
  const runtime = codexRolloutRuntimeStateText(text)
  const turn = codexDesktopActivityResolution?.codexDesktopUnloadedSideTerminal(null, runtime)
  if (turn?.status !== 'interrupted' || !turn.interruptedAt
    || codexRolloutPendingUserInputStateText(text, undefined, turn.id).pending
    || !codexSameRolloutProof(proof, codexRolloutProof(thread))) return null
  return { ...turn, turnStartedAtPrecisionMs: runtime.turnStartedAtPrecisionMs,
    terminalAtPrecisionMs: runtime.terminalAtPrecisionMs, statusRequestedAt: observation.statusRequestedAt,
    statusReceivedAt: observation.statusReceivedAt }
}

async function readCodexThreadTurnStatuses(rows, dirtyThreadIds = new Set(), sideRelations = new Map(),
  scope = currentCodexInventoryScope(), memberCurrent = () => true, prefetchedTurns = new Map()) {
  const candidates = rows.map(codexRecord)
  const latest = new Map()
  const nonConversationIds = new Set()
  const readSucceededIds = new Set()
  const unresolvedIds = new Set()
  const queue = []
  let unavailableError = null

  for (const thread of candidates) {
    if (!memberCurrent(thread.id)) continue
    const cached = codexThreadTurnStatusCache.get(thread.id)
    const parentThreadId = sideRelations.get(thread.id) || ''
    const sideHistoryNeedsRead = cached?.nonConversation === true && sideRelations.has(thread.id)
      && codexDesktopActivityResolution?.codexDesktopUnloadedSideMetadata(thread, thread.id, parentThreadId, thread.attachedToThreadId)
      && (!cached.emptySideHistory || !codexSideHistoryScopeCurrent(cached.emptySideHistory)
        || cached.emptySideHistory.parentThreadId !== sideRelations.get(thread.id)
        || cached.emptySideHistory.rollout && !codexSideHistoryRolloutCurrent(cached.emptySideHistory.rollout))
    if (dirtyThreadIds.has(thread.id) || sideHistoryNeedsRead
      || !codexCachedTurnReusable(thread, cached, parentThreadId)) {
      queue.push(thread)
      continue
    }
    if (cached.nonConversation === true) nonConversationIds.add(thread.id)
    else if (cached.turn) latest.set(thread.id, { ...cached.turn })
    else queue.push(thread)
  }

  const readOne = async (thread) => {
    if (!codexSnapshotScopeCurrent(scope) || !memberCurrent(thread.id)) return false
    const parentThreadId = sideRelations.get(thread.id) || ''
    const liveParent = codexSideParentThreadId(thread.id)
    const startedRetirement = codexRetiredThreadIds.get(thread.id)
    const startedDirty = codexThreadTurnStatusDirty.get(thread.id)
    const startedCache = codexThreadTurnStatusCache.get(thread.id)
    const startedProof = codexRolloutProof(thread)
    const liveSequence = () => typeof codexDesktopBridge === 'undefined' ? 0
      : codexDesktopBridge?.parentLiveEvidenceSequence?.(liveParent || thread.id, thread.id) || 0
    const startedLiveSequence = liveSequence()
    const verifyEmptySide = parentThreadId
      && codexDesktopActivityResolution?.codexDesktopUnloadedSideMetadata(thread, thread.id, parentThreadId, thread.attachedToThreadId)
    const historyScope = verifyEmptySide ? codexSideHistoryReadScope(thread.id) : null
    const compressedHistory = verifyEmptySide && !startedProof
      && codexNativeStatePathsModule?.codexCompressedSideHistoryCandidate(thread)
    const rolloutCurrent = proof => !startedProof || Boolean(proof && startedProof.dev === proof.dev && startedProof.ino === proof.ino
      && startedProof.candidate === proof.candidate && startedProof.size <= proof.size)
    const beforeWriteCurrent = () => codexSnapshotScopeCurrent(scope)
      && memberCurrent(thread.id)
      && codexThreadTurnStatusDirty.get(thread.id) === startedDirty
      && codexSideParentThreadId(thread.id) === liveParent
      && (sideRelations.get(thread.id) || '') === parentThreadId
      && codexThreadTurnStatusCache.get(thread.id) === startedCache
      && liveSequence() === startedLiveSequence
      && codexRetiredThreadIds.get(thread.id) === startedRetirement
      && codexSubagentDiscovery?.codexIsInternalReviewThread?.(thread.id) !== true
    let pageSource
    let observation = {}
    try {
      const prefetched = prefetchedTurns.get(thread.id)
      if (prefetched?.current()) {
        const page = await prefetched.result
        if (prefetched.current() && Array.isArray(page?.data)) {
          pageSource = page
          observation = prefetched.observation
        }
      }
      if (!pageSource && beforeWriteCurrent()) {
        pageSource = codexRecord(await requestCodexRpc('thread/turns/list', {
          threadId: thread.id, limit: prefetched ? 2 : 1, sortDirection: 'desc', itemsView: 'notLoaded'
        }, CODEX_THREAD_TURN_STATUS_TIMEOUT_MS, beforeWriteCurrent, { observation }))
      }
      if (!Array.isArray(pageSource?.data)) throw codexError('protocol-error', 'Codex latest Turn response is invalid')
    } catch (error) {
      if (error?.rpcCode === -32601) unavailableError = error
      return false
    }
    let observedProof = codexRolloutProof(thread)
    if (!beforeWriteCurrent() || !rolloutCurrent(observedProof)) return false
    if (pageSource.data.length === 0) {
      if (!codexInventoryTurnFieldsModule?.codexExactEmptyTurnPage(pageSource)) return false
      const reuseProof = codexSameRolloutProof(observedProof, startedProof) ? observedProof : null
      const previousTurn = startedCache?.turn
      const recovered = verifyEmptySide ? codexRecoverAttachedSideInterruption(thread, reuseProof, observation) : null
      if (!beforeWriteCurrent()) return false
      if (recovered) {
        const order = codexInventoryTurnFieldsModule.compareInventoryTurns(previousTurn, recovered)
        const canReplace = !previousTurn || order === 'newer'
          || order === 'same' && ['inProgress', 'interrupted'].includes(previousTurn.status)
        const selected = canReplace ? recovered : previousTurn
        latest.set(thread.id, selected)
        if (canReplace) {
          readSucceededIds.add(thread.id)
          codexStoreTurnCache(thread, { turn: { ...recovered } }, parentThreadId, reuseProof, scope)
        }
        return true
      }
      if (previousTurn) return false
      const liveTurn = codexNativeConnectorLiveTurn(thread)
      if (liveTurn) {
        liveTurn.connectorOnly = true
        latest.set(thread.id, liveTurn)
        readSucceededIds.add(thread.id)
        codexStoreTurnCache(thread, { turn: { ...liveTurn } }, parentThreadId, reuseProof, scope)
        return true
      }
      if (verifyEmptySide) {
        if (!await codexRememberEmptySideHistory(thread, parentThreadId, pageSource, historyScope,
          compressedHistory, undefined, beforeWriteCurrent)) return false
      } else {
        codexStoreTurnCache(thread, { nonConversation: true }, parentThreadId, reuseProof, scope)
      }
      nonConversationIds.add(thread.id)
      readSucceededIds.add(thread.id)
      return true
    }
    let turn = sanitizeCodexTurnStatusPage(pageSource, observation)
    // Turn timestamps are nullable in the provider contract. Never invent a
    // start time, or let one malformed row abort unrelated task reads.
    if (!turn) {
      runtimeDiagnostics.record({ level: 'info', scope: 'task-probe', event: 'codex-invalid-turn', outcome: 'skipped', provider: 'codex', count: 1 })
      return false
    }
    if (parentThreadId && turn.id && observedProof
      && (turn.status === 'completed' && !turn.completedAt || turn.status === 'interrupted' && !turn.interruptedAt)) {
      const text = codexReadRolloutTail(observedProof.candidate, observedProof, CODEX_ROLLOUT_PENDING_INPUT_TAIL_BYTES)
      const runtime = codexRolloutRuntimeStateText(text)
      if (!beforeWriteCurrent() || !codexSameRolloutProof(observedProof, codexRolloutProof(thread))) return false
      if (runtime.turnId === turn.id && !runtime.turnOrderUnclear) {
        const corroborated = codexDesktopActivityResolution?.codexDesktopUnloadedSideTerminal(turn, runtime)
        if (corroborated?.id === turn.id) {
          const derivedEnd = !turn.interruptedAt && corroborated.interruptedAt > 0
          turn = { ...turn, ...corroborated, startedAt: turn.startedAt || corroborated.startedAt,
            turnStartedAtPrecisionMs: turn.turnStartedAtPrecisionMs || runtime.turnStartedAtPrecisionMs,
            terminalAtPrecisionMs: derivedEnd ? runtime.terminalAtPrecisionMs : corroborated.terminalAtPrecisionMs }
        }
      }
    }
    const pendingStart = !parentThreadId && codexRolloutDecisionTrackers.get(thread.id)?.rolloutPendingRootStart
    const rootTurn = pendingStart?.domain === codexCausalDomain ? codexActivityInventory.get(thread.id) : null
    const previousTurn = rootTurn?.lastTurnId === pendingStart?.predecessorId && rootTurn
      ? { id: rootTurn.lastTurnId, status: rootTurn.lastTurnStatus, startedAt: rootTurn.lastTurnStartedAt,
        turnStartedAtPrecisionMs: rootTurn.turnStartedAtPrecisionMs, predecessorId: rootTurn.turnPredecessorId }
      : rootTurn && rootTurn.lastTurnId === pendingStart.turnId ? { id: pendingStart.predecessorId } : startedCache?.turn
    const order = previousTurn?.id && turn.id
      ? codexInventoryTurnFieldsModule?.compareInventoryTurns(previousTurn, turn)
      : 'unknown'
    if (order === 'older') {
      latest.set(thread.id, previousTurn)
      return true
    }
    if (order === 'same' && previousTurn.predecessorId) {
      turn = { ...turn, predecessorId: previousTurn.predecessorId }
    }
    if (previousTurn?.id && turn.id && previousTurn.id !== turn.id
      && (order === 'unknown' || order === 'newer' && pendingStart?.turnId === turn.id
        && pendingStart.predecessorId === previousTurn.id)) {
      let ordered = pageSource.data.length >= 2 ? pageSource : null
      const pairObservation = ordered ? observation : {}
      try {
        ordered ||= codexRecord(await requestCodexRpc('thread/turns/list', {
          threadId: thread.id, limit: 2, sortDirection: 'desc', itemsView: 'notLoaded'
        }, CODEX_THREAD_TURN_STATUS_TIMEOUT_MS, beforeWriteCurrent, { observation: pairObservation }))
      } catch (error) {
        if (error?.rpcCode === -32601) unavailableError = error
        return false
      }
      observedProof = codexRolloutProof(thread)
      if (!beforeWriteCurrent() || !rolloutCurrent(observedProof)) return false
      const pair = codexInventoryTurnFieldsModule?.codexOrderedTurnPair(previousTurn, turn, ordered, pairObservation)
      if (pair?.order === 'older') {
        latest.set(thread.id, previousTurn)
        return true
      }
      if (!pair?.turn) return false
      turn = pair.turn
    }
    latest.set(thread.id, turn)
    readSucceededIds.add(thread.id)
    const reuseProof = codexSameRolloutProof(observedProof, startedProof) ? observedProof : null
    codexStoreTurnCache(thread, { turn: { ...turn } }, parentThreadId, reuseProof, scope)
    return true
  }

  const readQueue = [...queue.filter(thread => thread.attachedToThreadId), ...queue.filter(thread => !thread.attachedToThreadId)]
  const workers = Array.from(
    { length: Math.min(CODEX_THREAD_TURN_STATUS_CONCURRENCY, queue.length) },
    async () => {
      for (;;) {
        if (unavailableError || !codexSnapshotScopeCurrent(scope)) return
        const thread = readQueue.shift()
        if (!thread) return
        if (await readOne(thread)) continue
        if (unavailableError || !codexSnapshotScopeCurrent(scope)) return
        if (await readOne(thread)) continue
        const retained = thread.attachedToThreadId && codexThreadTurnStatusCache.get(thread.id)
        if (retained?.turn && retained.parentThreadId === sideRelations.get(thread.id)
          && codexSnapshotScopeCurrent(retained.scope)) latest.set(thread.id, retained.turn)
        unresolvedIds.add(thread.id)
      }
    }
  )
  await Promise.all(workers)
  if (unavailableError) throw unavailableError
  return { latest, nonConversationIds, readSucceededIds, unresolvedIds }
}

function sanitizeCodexThreads(rows, registry, assignments, turnStatuses = new Map(), unreadIds = null, unresolvedIds = new Set()) {
  const now = Date.now()
  const threads = []
  for (const row of rows) {
    const thread = codexRecord(row)
    const native = assignments.get(thread.id)
    if (!native) continue
    const statusSource = codexRecord(thread.status)
    const connectorStatus = ['active', 'idle', 'notLoaded', 'systemError'].includes(statusSource.type) ? statusSource.type : 'notLoaded'
    const verifyingTurn = unresolvedIds.has(thread.id)
    const independentTurn = turnStatuses.get(thread.id) || (verifyingTurn ? {} : null)
    if (!independentTurn) continue
    const known = codexActivityInventory.get(thread.id)
    const lastTurn = codexDesktopActivityResolution?.codexDesktopInventoryTurnCandidate(independentTurn,
      codexDesktopBridge?.shadows.get(thread.id), known, codexDesktopRequestCorrelation({ id: independentTurn.id })) || independentTurn
    if (lastTurn !== independentTurn) codexThreadTurnStatusCache.delete(thread.id)
    const persistedInput = connectorStatus !== 'active' && lastTurn.status !== 'completed'
      ? codexThreadPersistedInputEvidence(thread, lastTurn) : null
    const planLifecycle = codexThreadPersistedPlanLifecycle(thread, lastTurn)
    const lastTurnEvidence = codexInventoryTerminalEvidence(thread, lastTurn)
    const persistedDecision = persistedInput?.pending === true
    const status = persistedDecision ? 'active' : verifyingTurn ? 'notLoaded' : connectorStatus
    const activeFlags = persistedDecision
      ? ['waitingOnUserInput']
      : status === 'active' && Array.isArray(statusSource.activeFlags)
      ? statusSource.activeFlags.filter((flag) => flag === 'waitingOnApproval' || flag === 'waitingOnUserInput')
      : []
    const project = native.project
    const action = codexThreadAlias(thread.id, now, {
      projectKey: project.key,
      sourceFingerprint: registry.fingerprint,
      cwd: codexNormalizeNativeRoot(thread.cwd),
      ...(thread.codexhostExternal === true ? { codexhostExternal: true } : {})
    })
    threads.push({
      key: action.key,
      actionAlias: action.alias,
      name: typeof thread.name === 'string' && thread.name.trim() ? thread.name.trim().slice(0, 120) : '未命名任务',
      status,
      activeFlags,
      ...(activeFlags.length
        ? { waitingSince: persistedInput?.waitingSince || codexTimestampMs(lastTurn.completedAt) || codexTimestampMs(lastTurn.startedAt) || now }
        : {}),
      ...(['ready', 'cleared'].includes(planLifecycle.planLifecycleState) ? {
        planReady: planLifecycle.planReady,
        planLifecycleState: planLifecycle.planLifecycleState,
        planLifecycleRevision: planLifecycle.planLifecycleRevision || lastTurn.startedAt,
        ...(planLifecycle.planClearReason ? { planClearReason: planLifecycle.planClearReason } : {})
      } : {}),
      turnMode: planLifecycle.turnMode,
      statusAuthority: persistedDecision ? 'persisted-decision' : 'connector',
      // Which Harness runs this row; shape and validation live in discovery.
      ...(codexhostDiscovery ? codexhostDiscovery.codexhostExternalIdentity(thread) : {}),
      // Extra-process unread is Host-owned; the Host-silent fallback to Desktop
      // evidence lives with it in the discovery owner.
      ...(thread.codexhostExternal === true && codexhostDiscovery
        ? codexhostDiscovery.codexhostExternalUnreadFields(
          thread.codexhostHasUnreadTurn,
          unreadIds ? unreadIds.has(thread.id) : null,
          lastTurn.status === 'completed',
          codexDesktopOpenedReadCoversCompletion(thread.id, { lastTurnId: lastTurn.id, lastTurnStartedAt: lastTurn.startedAt, lastTurnCompletedAt: lastTurn.completedAt })
            || codexhostDiscovery.isExternalOpenedRead?.(thread.id) === true)
        : {
          hasUnreadTurn: unreadIds ? unreadIds.has(thread.id) : false,
          unreadAuthority: unreadIds ? 'desktop-persisted' : 'unavailable'
        }),
      updatedAt: codexTimestampMs(thread.recencyAt) || codexTimestampMs(thread.updatedAt) || lastTurn.startedAt,
      ...(codexTimestampMs(thread.createdAt) ? { createdAt: codexTimestampMs(thread.createdAt) } : {}),
      ...(codexThreadFirstPromptCache.get(thread.id)?.firstPromptAt ? { firstPromptAt: codexThreadFirstPromptCache.get(thread.id).firstPromptAt } : {}),
      ...(lastTurn.status ? { lastTurnStatus: lastTurn.status } : {}),
      ...(verifyingTurn ? { verifyingTurn: true } : {}),
      ...(lastTurn.startedAt ? { lastTurnStartedAt: lastTurn.startedAt } : {}),
      ...(lastTurn.completedAt ? { lastTurnCompletedAt: lastTurn.completedAt } : {}),
      ...(lastTurnEvidence ? {
        lastTurnEvidence,
        ...(!lastTurn.evidence ? { idleConfirmed: connectorStatus !== 'active' } : {})
      } : {}),
      projectKey: project.key,
      projectName: project.name,
      projectKind: project.kind === 'chats' ? 'chats' : 'project',
      ...(thread.codexhostExternal === true ? codexPinBridgeModule?.codexhostPinFields(thread) : {})
    })
  }
  return threads
}

function sanitizeCodexProjects(registry) {
  const now = Date.now()
  const projects = registry.projects
    .slice()
    .sort((left, right) => (left.nativeOrder ?? Number.MAX_SAFE_INTEGER) - (right.nativeOrder ?? Number.MAX_SAFE_INTEGER))
    .map((project) => ({
      key: project.key,
      actionAlias: codexProjectActionAlias(project, registry.fingerprint, now),
      name: project.name,
      kind: 'project',
      nativePinned: typeof project.nativePinnedOrder === 'number',
      selected: registry.selectedProjectId === project.id,
      ...(typeof project.nativePinnedOrder === 'number' ? { nativePinnedOrder: project.nativePinnedOrder } : {}),
      ...(typeof project.nativeOrder === 'number' ? { nativeOrder: project.nativeOrder } : {})
    }))
  const chats = { id: '', key: 'chats', name: 'Chats', kind: 'chats' }
  projects.push({
    key: 'chats',
    actionAlias: codexProjectActionAlias(chats, registry.fingerprint, now),
    name: 'Chats',
    kind: 'chats',
    nativePinned: false
  })
  return projects
}

// A failed load merges nothing: every field on the returned object is
// `undefined`, which callers already treat as "no new turn evidence" rather
// than as a distinct case.
function codexMergedInventoryTurnFields(projection, previousActivity) {
  return codexInventoryTurnFieldsModule
    ? codexInventoryTurnFieldsModule.codexMergedInventoryTurnFields(projection, previousActivity)
    : {}
}

async function scanVerifiedCodexInventory(scope = currentCodexInventoryScope()) {
  // The queued inventory signal has now been consumed. A new signal arriving
  // during this scan may schedule one more scan; identical repeats do not.
  codexInventoryRefreshPending = false
  const roster = codexRosterForPreflight
  codexRosterForPreflight = null
  let retryRoster = null
  codexRestoreDesktopSideRelationHints()
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const startedAt = Date.now()
    const writeStart = runtimeDiagnostics.getWriteTiming?.()
    const checkScope = () => {
      if (!codexSnapshotScopeCurrent(scope)) {
        runtimeDiagnostics.record({ scope: 'task-recovery', event: 'codex-inventory-scope', outcome: 'discarded',
          level: 'info', provider: 'codex', details: {
            sessionChanged: scope.session !== codexInventoryMembershipGeneration,
            streamChanged: scope.bridge !== codexDesktopBridge || scope.stream !== codexDesktopBridge?.streamGeneration,
            listChanged: scope.listVersion !== codexThreadListVersion
          } })
        throw codexError('inventory-superseded', 'Codex source changed during the inventory read')
      }
    }
    const dirtySnapshot = new Map(codexThreadTurnStatusDirty)
    const archiveRevision = codexInventoryArchiveRevision
    const archiveChanged = () => {
      if (archiveRevision === codexInventoryArchiveRevision) return false
      noteCodexInventorySample('archive-membership-changed', attempt === 0 ? 'retrying' : 'discarded')
      if (attempt === 0) return true
      scheduleCodexNativeInventoryCoverage()
      throw codexError('protocol-error', 'Codex archive membership changed during the inventory read')
    }
    const registry = await readCodexNativeRegistry({ refresh: true })
    checkScope()
    const attachedDirectory = codexStateSqliteDirectory()
    if (typeof readCodexNativeInventoryIndex === 'function'
      && (codexNativeInventoryPrimed !== scope.session || !codexNativeInventorySample?.complete)) {
      const nativeScope = { ...scope, listVersion: null }
      const previousNativeIndex = codexNativeInventorySample
      void readCodexNativeInventoryIndex(nativeScope, attachedDirectory)?.then(sample => {
        if (!sample?.complete || !codexSnapshotScopeCurrent(nativeScope)
          || attachedDirectory !== codexStateSqliteDirectory() || codexNativeInventorySample !== previousNativeIndex) return
        codexNativeInventorySample = sample
        codexPrimeNativeInventory(nativeScope, sample)
        if (codexInventoryListVersion === codexThreadListVersion) {
          emitCodexActivityDelta([], true, 'urgent')
        }
      }).catch(() => undefined)
    }
    const reusedRoster = retryRoster?.archiveRevision === archiveRevision ? retryRoster
      : (attempt === 0 && roster?.archiveRevision === archiveRevision && codexSnapshotScopeCurrent(roster.scope)
      && roster.scope.listVersion === scope.listVersion && roster)
    const previousList = codexThreadListSamples.get('active')
    const listedRows = reusedRoster ? reusedRoster.unarchivedRows : await listAllCodexThreads(false, { scope, background: true })
    checkScope()
    if (archiveChanged()) continue
    const listedThreadIds = new Set(listedRows.map((row) => codexRecord(row).id).filter(validCodexThreadId))
    const coldInventory = codexVerifiedOfficialThreadIds === null
    const nativeListComplete = listedThreadIds.size === listedRows.length
    if (nativeListComplete) {
      codexVerifiedOfficialThreadIds = listedThreadIds
      codexVerifiedOfficialRosterScope = { ...scope, listVersion: null, archiveRevision,
        fingerprint: registry.fingerprint, directory: attachedDirectory }
    }
    codexPinObserver?.observeProtocol(listedRows)
    const listedAt = Date.now()
    const relationRevision = codexInventoryRelationRevision
    const attached = await readCodexAttachedSides(scope, attachedDirectory)
    checkScope()
    const nativeIndex = codexNativeInventorySample
    const watchedRollouts = new Map()
    for (const [threadId, hint] of codexWatchedRolloutCandidates) {
      if (listedAt - hint.observedAt > CODEX_MISSING_ACTIVITY_MAPPING_RETENTION_MS) {
        codexWatchedRolloutCandidates.delete(threadId)
      } else if (!listedThreadIds.has(threadId)
        && (!attached?.parents.has(threadId) || listedThreadIds.has(attached.parents.get(threadId)))) {
        watchedRollouts.set(threadId, hint)
      }
    }
    let attachedParents = codexInventoryThreadTopologyModule?.codexAttachedSideParentsForRoots(attached?.parents, listedThreadIds) || new Map()
    const missingSides = new Map([...codexDesktopSideRelations].filter(([threadId, parentId]) =>
      listedThreadIds.has(parentId) && !listedThreadIds.has(threadId)
      && !['machine', 'guardian_review'].includes(codexSubagentDiscovery?.codexGetThreadSourceIdentity?.(threadId))))
    const previousSideIds = new Set([...codexInventorySideRelations.keys(), ...codexDesktopSideRelations.keys()])
    const retainedSides = codexSubagentDiscovery?.codexInventorySideCoverage
      ? codexAllSideRelations() : null
    const nativeRelated = retainedSides && codexSubagentDiscovery.codexInventorySideCoverage(
      nativeIndex, listedThreadIds, new Map(), retainedSides)
    const heldRoots = codexDesktopBridge?.shadows?.size ? codexInventoryThreadTopologyModule?.codexRecoverableDesktopRoots?.(codexDesktopBridge.shadows,
      codexActivityInventory, listedThreadIds, listedAt - CODEX_MISSING_ACTIVITY_MAPPING_RETENTION_MS,
      shadow => codexDesktopShadowActivity(shadow)?.status === 'active') || [] : []
    const recoveryIds = new Set([...heldRoots, ...watchedRollouts.keys(), ...dirtySnapshot.keys(), ...missingSides.keys(), ...attachedParents.keys()])
    const hasMissingRecoveryThread = [...heldRoots, ...watchedRollouts.keys(), ...dirtySnapshot.keys()]
      .some((threadId) => validCodexThreadId(threadId) && !listedThreadIds.has(threadId) && !nativeIndex?.rows.has(threadId))
    const hasArchiveToVerify = [...codexRetiredThreadIds].some(([threadId, reason]) =>
      !nativeIndex?.rows.has(threadId) && (reason === 'thread-archived'
        || reason === 'archive-inventory-confirmed' && listedThreadIds.has(threadId)))
    const archiveRequired = hasMissingRecoveryThread || hasArchiveToVerify
    const archiveSample = codexThreadListSamples.get('archived')
    const archiveAlreadyRead = archiveSample?.archiveRevision === archiveRevision
      && codexSnapshotScopeCurrent(archiveSample.scope)
    const archivedRows = reusedRoster?.archivedRows
      ?? (coldInventory || archiveRequired || archiveAlreadyRead
        ? await listAllCodexThreads(true, { scope, background: true }).catch(error => {
          if (archiveRequired || error?.code === 'inventory-superseded') throw error
          return null
        })
        : null)
    checkScope()
    if (archiveChanged()) continue
    const archivedThreadIds = new Set([...(archivedRows || []).map((row) => codexRecord(row).id).filter(validCodexThreadId), ...(attached?.retired || [])])
    for (const [threadId, row] of nativeIndex?.rows || []) {
      if (row.archived === 1 && !listedThreadIds.has(threadId)) archivedThreadIds.add(threadId)
    }
    const cachedList = Boolean(retryRoster && retryRoster === reusedRoster || previousList?.archiveRevision === archiveRevision
      && codexSnapshotScopeCurrent(previousList?.scope))
    const listedWithAttachments = listedRows.map(row => {
      const thread = cachedList && ['active', 'idle'].includes(row.status?.type)
        ? { ...row, status: { type: 'notLoaded' } } : row
      const parent = attachedParents.get(thread.id)
      return parent && thread.threadSource === 'user' && thread.attachedToThreadId === undefined
        ? { ...thread, attachedToThreadId: parent } : thread
    })
    let recoveredRows = await recoverCodexThreadsMissingFromInventory(listedWithAttachments, recoveryIds,
      archivedThreadIds, missingSides, scope, attachedParents, watchedRollouts)
    checkScope()
    if (attached && recoveredRows.length > listedWithAttachments.length) {
      const recoveredIds = new Set(recoveredRows.map(thread => thread.id))
      const expanded = codexInventoryThreadTopologyModule?.codexAttachedSideParentsForRoots(attached.parents, recoveredIds) || attachedParents
      const additionalSides = new Set([...expanded.keys()].filter(id => !attachedParents.has(id)))
      if (additionalSides.size) {
        attachedParents = expanded
        recoveredRows = await recoverCodexThreadsMissingFromInventory(recoveredRows, additionalSides,
          archivedThreadIds, missingSides, scope, attachedParents)
        checkScope()
      }
    }
    // `thread/list` omits subagent runs; rollout-file discovery hands back
    // `thread/read`-verified rows so the ordinary pipeline can member them.
    // CodexHost external Harness conversations are invisible to the official
    // app-server; the codexhost CLI is their contract surface. Their turn
    // evidence is synthesized because thread/turns/list cannot answer them.
    // A lane that failed to load contributes zero rows and looks exactly like
    // one with no extra processes; say so instead of disappearing silently.
    if (!codexhostDiscovery) runtimeDiagnostics.record({ level: 'error', scope: 'task-recovery', event: 'codexhost-discovery', outcome: 'unloaded', provider: 'codex', count: 0, details: {} })
    const [subagentRows, codexhost] = await Promise.all([
      codexSubagentDiscovery?.codexDiscoverSubagentThreadRows({
        root: codexInventoryMembershipRoots()[0] || '',
        rows: recoveredRows,
        directory: attachedDirectory,
        archivedThreadIds,
        knownSideIds: new Set([...previousSideIds, ...[...(nativeRelated?.keys() || [])]
          .filter(id => nativeIndex.rows.get(id)?.spawnParent)]),
        isCurrent: () => codexSnapshotScopeCurrent(scope) && attachedDirectory === codexStateSqliteDirectory()
      }) || [],
      codexhostDiscovery?.codexhostRowsForScan({
          roots: [...new Set([
            ...listedRows.map((row) => codexNormalizeNativeRoot(codexRecord(row).cwd)),
            ...registry.projects.flatMap((project) => Array.isArray(project.roots) ? project.roots : [])
          ].filter(Boolean))],
          threadKey: codexThreadKey
      }) || { rows: [], turns: new Map() }
    ])
    checkScope()
    const discoveredAt = Date.now()
    const codexhostRemovedKeys = (codexhostDiscovery?.codexhostTakeRemovedThreadIds?.() || []).map((threadId) => codexArchivedActivityKey(threadId)).filter(Boolean)
    if (codexhostRemovedKeys.length) emitCodexActivityDelta([], true, 'urgent', codexhostRemovedKeys, { allowWithoutFingerprint: true })
    const rows = subagentRows.length || codexhost.rows.length
      ? [...recoveredRows, ...subagentRows, ...codexhost.rows]
      : recoveredRows
    codexObserveThreadMembership(rows)
    const topology = codexInventoryThreadTopologyModule?.codexInventoryThreadTopology(rows, missingSides, attachedParents)
      || { rowById: new Map(), relations: new Map(), depths: new Map(), isolated: new Set() }
    const restoredAttachedIds = new Set()
    for (const [childId, parentId] of attachedParents) {
      if (!archivedThreadIds.has(childId) && topology.relations.has(childId)
        && topology.rowById.get(childId)?.attachedToThreadId === parentId
        && codexRetiredThreadIds.get(childId) === 'archive-inventory-confirmed') {
        restoredAttachedIds.add(childId)
      }
    }
    const memberRows = rows.filter((thread) => (codexRetiredThreadIds.get(thread.id) === 'archive-inventory-confirmed'
      ? !archivedThreadIds.has(thread.id) && (listedThreadIds.has(thread.id) || restoredAttachedIds.has(thread.id))
      : !codexRetiredThreadIds.has(thread.id))
      && codexSubagentDiscovery?.codexIsInternalReviewThread?.(thread.id) !== true
      && !attached?.retired.has(thread.id)
      && (!(attachedParents.has(thread.id) || thread.attachedToThreadId) || topology.relations.has(thread.id))
      && (attachedParents.has(thread.id) || !missingSides.has(thread.id)
        || topology.relations.get(thread.id) === missingSides.get(thread.id)))
    const retainedRoots = codexActivitySourceFingerprint === registry.fingerprint ? codexActivityInventory : undefined
    const { assignments, sideRelations } = codexInventoryProjectAssignments(memberRows, registry, topology.relations, retainedRoots)
    const eligibleRows = memberRows.filter((thread) => assignments.has(thread.id))
    const publicRows = eligibleRows.filter((thread) => !sideRelations.has(thread.id))
    const eligibleRowById = new Map(eligibleRows.map((thread) => [thread.id, codexRecord(thread)]))
    const eligibleDepths = new Map([...topology.depths].filter(([threadId]) => sideRelations.has(threadId)))
    const orphanCount = eligibleRows.filter((thread) => topology.isolated.has(thread.id)
      || topology.relations.has(thread.id) && !sideRelations.has(thread.id)).length
    const excludedSourceCount = rows.length - eligibleRows.length
    const officialEligibleRows = codexhost.rows.length
      ? eligibleRows.filter((thread) => !codexhostDiscovery.isExternalThreadId(codexRecord(thread).id))
      : eligibleRows
    const stages = { turnMs: 0, goalMs: 0, coldMs: 0, turnCount: 0, goalReads: 0, goalReused: 0, coldCount: 0 }
    const goalStarted = Date.now()
    const goalWork = readCodexThreadGoals(officialEligibleRows, scope, sideRelations).then((stats) => {
      stages.goalMs = Date.now() - goalStarted
      stages.goalReads = stats.goalReads
      stages.goalReused = stats.goalReused
      stages.goalStopped = stats.goalStopped === true
    })
    const turnStarted = Date.now()
    const turnAndAdmission = readCodexThreadTurnStatuses(officialEligibleRows, new Set(dirtySnapshot.keys()), sideRelations, scope)
      .then(async (turns) => {
        stages.turnMs = Date.now() - turnStarted
        stages.turnCount = turns.readSucceededIds.size
        for (const [threadId, turn] of codexhost.turns) turns.latest.set(threadId, turn)
        checkScope()
        await codexChatgptProjectIndex?.admitIntoScan({ rows: memberRows, assignments, publicRows, turns })
        checkScope()
        const coldStarted = Date.now()
        const coldRows = coldInventory ? officialEligibleRows
          : officialEligibleRows.filter(thread => !codexRolloutDecisionTrackers.has(thread.id)
            && (sideRelations.has(thread.id)
              ? codexSubagentDiscovery?.codexIsMachineRunThread?.(thread.id) === true || dirtySnapshot.has(thread.id)
              : !codexActivityInventory.has(thread.id)))
        const coldRollouts = coldRows.length ? await codexProbeColdRolloutActivity(coldRows, turns, sideRelations) : null
        stages.coldMs = Date.now() - coldStarted
        stages.coldCount = coldRollouts ? [...coldRollouts.values()].filter((rollout) => rollout.writable).length : 0
        return { turns, coldRollouts }
      })
    const [admitted] = await Promise.all([turnAndAdmission, goalWork])
    const { turns, coldRollouts } = admitted
    const decisionStartedAt = Date.now()
    let sliceStartedAt = decisionStartedAt
    for (const thread of publicRows) {
      if (Date.now() - sliceStartedAt >= CODEX_INVENTORY_PROJECTION_SLICE_MS) {
        await new Promise(resolve => setImmediate(resolve))
        checkScope()
        if (archiveRevision !== codexInventoryArchiveRevision) break
        sliceStartedAt = Date.now()
      }
      const turn = turns.latest.get(thread.id)
      if (!turn) continue
      if (thread.status?.type !== 'active' && turn.status !== 'completed') codexThreadPersistedInputEvidence(thread, turn)
      codexThreadPersistedPlanLifecycle(thread, turn)
    }
    const decisionMs = Date.now() - decisionStartedAt
    const { primary: unreadPath } = codexNativeStatePaths()
    const unreadCurrent = codexDesktopUnreadReadGuard(unreadPath)
    const unreadRead = codexDesktopOpenObservation?.unreadStorage?.refresh(unreadPath,
      () => codexSnapshotScopeCurrent(scope) && unreadCurrent())
    const unreadState = await unreadRead
    checkScope()
    const evidenceAt = Date.now()
    const endingRegistry = await readCodexNativeRegistry({ refresh: true })
    checkScope()
    const latestAttached = codexSubagentDiscovery?.codexCurrentAttachedSides?.(attachedDirectory) || attached
    const sourceChanged = attachedDirectory !== codexStateSqliteDirectory() || endingRegistry.fingerprint !== registry.fingerprint
    if (archiveChanged()) continue
    const sideRelationChanged = relationRevision !== codexInventoryRelationRevision
      || (latestAttached?.topologyRevision || 0) !== (attached?.topologyRevision || 0)
      || [...missingSides].some(([threadId, parentId]) => sideRelations.has(threadId) && !attachedParents.has(threadId)
        && codexSideParentThreadId(threadId) !== parentId)
    if (sourceChanged || sideRelationChanged) {
      if (attempt === 0) {
        if (sourceChanged) {
          const inFlight = codexVerifiedInventoryInFlight
          invalidateCodexThreadList('project-inventory-changed')
          const replacement = currentCodexInventoryScope()
          if (inFlight?.scope === scope) inFlight.scope = replacement
          scope = replacement
        } else {
          retryRoster = { archiveRevision, unarchivedRows: listedRows, archivedRows }
          noteCodexInventorySample('side-relationship-changed', 'retrying')
        }
        continue
      }
      if (!sourceChanged) scheduleCodexNativeInventoryCoverage()
      const reason = sourceChanged ? 'project-inventory-changed' : 'side-relationship-changed'
      noteCodexInventorySample(reason, 'discarded')
      throw codexError('protocol-error', `Codex inventory changed during the scan (${reason})`)
    }
    for (const threadId of archivedThreadIds) {
      if (codexRetiredThreadIds.get(threadId) === 'thread-archived' && !listedThreadIds.has(threadId)) {
        codexRetiredThreadIds.set(threadId, 'archive-inventory-confirmed')
      }
    }
    for (const childId of restoredAttachedIds) codexRetiredThreadIds.delete(childId)
    if (restoredAttachedIds.size) codexInventoryArchiveRevision += 1
    let unreadIds = null
    if (!unreadRead || unreadState && unreadCurrent()) {
      try { unreadIds = readCodexDesktopUnreadIds() } catch {}
    }
    const archive = { roots: new Set(), archivedKeys: new Set(), removedMemberKeys: new Set() }
    for (const childId of latestAttached?.retired || []) {
      if (!listedThreadIds.has(childId) && (codexInventorySideRelations.has(childId) || codexDesktopSideRelations.has(childId))) {
        codexForgetExternallyArchivedThread(childId, archive)
      }
    }
    if (archive.archivedKeys.size || archive.removedMemberKeys.size) publishCodexInventoryArchive(archive, false)
    const eligibleRootIds = new Set(publicRows.map(row => row.id))
    const nativeMissing = retainedSides && codexSubagentDiscovery.codexInventorySideCoverage(
      codexNativeInventorySample, eligibleRootIds, sideRelations, retainedSides)
    const membershipGaps = new Map(nativeMissing || [])
    for (const id of previousSideIds) {
      if (!sideRelations.has(id) && !archivedThreadIds.has(id) && !membershipGaps.has(id)) {
        membershipGaps.set(id, retainedSides?.get(id) || codexSideParentThreadId(id))
      }
    }
    const missingRelationCount = membershipGaps.size
    const uncoveredRelationRoots = new Set(membershipGaps.values())
    const completeRelations = Boolean(nativeMissing && attached?.verified) && missingRelationCount === 0
    for (const [id, parent] of membershipGaps) {
      if (!parent) continue
      recordCodexTaskSync(parent, 'inventory-targeted-read', { outcome: 'held' }, id)
      queueCodexTargetedInventoryRead(id, undefined, Date.now(), true)
    }
    const verifiedPartialRelations = completeRelations ? sideRelations : new Map(sideRelations)
    if (!completeRelations) {
      for (const [childId, parentId] of sideRelations) {
        const previousParent = codexSideParentThreadId(childId)
        if (previousParent && previousParent !== parentId || codexActivityInventory.has(childId)) {
          verifiedPartialRelations.delete(childId)
          if (!queueCodexTargetedInventoryRead(childId)) scheduleCodexNativeInventoryCoverage()
        }
      }
    }
    const previousInventoryFingerprint = codexActivityInventorySemanticFingerprint()
    const previousActivityInventory = codexActivityInventory
    codexSyncInventorySideTopology(
      verifiedPartialRelations,
      eligibleDepths,
      eligibleRowById,
      turns,
      unreadIds,
      orphanCount,
      // The cache carries the newest receipts but no read-verification flag.
      // Its topology revision was checked against this scan's actual read.
      attached?.verified && latestAttached ? { ...latestAttached, verified: true } : latestAttached,
      completeRelations
    )
    // An archive that landed during the turn reads already left the Host roster; do not republish that row.
    const liveRows = publicRows.filter((thread) => codexSubagentDiscovery?.codexIsInternalReviewThread?.(thread.id) !== true
      && (thread.codexhostExternal !== true || codexhostDiscovery?.isExternalThreadId(thread.id)))
    for (const thread of liveRows) {
      if (codexRetiredThreadIds.get(thread.id) === 'archive-inventory-confirmed' && listedThreadIds.has(thread.id)
        && !archivedThreadIds.has(thread.id)) {
        codexRetiredThreadIds.delete(thread.id)
        codexInventoryArchiveRevision += 1
      }
    }
    const threads = sanitizeCodexThreads(liveRows, registry, assignments, turns.latest, unreadIds, turns.unresolvedIds)
    // How many extra processes survived into the published set. A lane that
    // discovers nine and publishes none is otherwise completely invisible.
    if (codexhost.rows.length) runtimeDiagnostics.record({ level: 'info', scope: 'task-recovery', event: 'codexhost-published', outcome: 'projected', provider: 'codex', count: threads.filter((thread) => thread.codexhostHarnessId).length, details: { discovered: codexhost.rows.length, publicRows: publicRows.length } })
    const eligibleIds = new Set(eligibleRows.map((thread) => thread.id).filter((id) => codexSubagentDiscovery?.codexIsInternalReviewThread?.(id) !== true))
    for (const [threadId, cached] of codexThreadTurnStatusCache) {
      if (eligibleIds.has(threadId) || !archivedThreadIds.has(threadId)
        && (!nativeListComplete || !completeRelations && codexInventorySideRelations.has(threadId))) continue
      // A targeted read can verify a Desktop-only member between inventory scans.
      const history = cached.emptySideHistory
      if (history && codexDesktopSideRelations.get(threadId) === history.parentThreadId
        && codexSideHistoryScopeCurrent(history) && !archivedThreadIds.has(threadId)) continue
      codexThreadTurnStatusCache.delete(threadId)
    }
    const retainedGoalIds = new Set([...eligibleIds, ...codexAllSideRelations().keys()])
    for (const threadId of codexThreadGoalCache.keys()) {
      if (!retainedGoalIds.has(threadId) && (nativeListComplete || archivedThreadIds.has(threadId))) {
        codexThreadGoalCache.delete(threadId)
      }
    }
    const validKeys = new Set(threads.map((thread) => thread.key))
    const threadByKey = new Map(threads.map((thread) => [thread.key, thread]))
    const interruptedSideRoots = new Set([...sideRelations].filter(([childId]) => {
      const turn = turns.latest.get(childId)
      return turn?.status === 'interrupted' && turn.interruptedAt > 0
    }).map(([, parentId]) => parentId))
    const activityInventory = new Map()
    for (const row of publicRows) {
      const thread = codexRecord(row)
      const key = validCodexThreadId(thread.id) ? codexThreadKey(thread.id) : ''
      if (!key || !validKeys.has(key)) continue
      const projection = threadByKey.get(key)
      const activity = sanitizeCodexActivityStatus({
        type: projection?.status,
        activeFlags: projection?.activeFlags
      })
      if (!activity) throw codexError('protocol-error', 'Codex thread activity status is invalid')
      const rolloutFallback = sanitizeCodexActivityStatus(thread.status)
      if (!rolloutFallback) throw codexError('protocol-error', 'Codex thread connector status is invalid')
      const previousActivity = previousActivityInventory.get(thread.id)
      const latestTurn = turns.latest.get(thread.id)
      const projectedTurn = latestTurn && latestTurn.startedAt === projection?.lastTurnStartedAt && latestTurn.status === projection?.lastTurnStatus
        ? { ...projection, lastTurnId: latestTurn.id, turnPredecessorId: latestTurn.predecessorId,
            turnStartedAtPrecisionMs: latestTurn.turnStartedAtPrecisionMs, terminalAtPrecisionMs: latestTurn.terminalAtPrecisionMs,
            statusRequestedAt: latestTurn.statusRequestedAt, statusReceivedAt: latestTurn.statusReceivedAt }
        : projection
      const turnFields = codexMergedInventoryTurnFields(projectedTurn, previousActivity)
      const replacedLiveTurn = codexInventoryTurnFieldsModule?.compareInventoryTurns(previousActivity, turnFields) === 'newer'
      const preserveAppServerActive = previousActivity?.appServerLiveActive === true && !replacedLiveTurn
      const connectorStatusAuthority = projection?.statusAuthority === 'persisted-decision'
        ? 'persisted-decision'
        : 'connector'
      const latestTurnMatchesProjection = latestTurn?.startedAt === turnFields.lastTurnStartedAt
        && latestTurn?.status === turnFields.lastTurnStatus
      const previousTurnMatchesProjection = previousActivity?.lastTurnStartedAt === turnFields.lastTurnStartedAt
        && previousActivity?.lastTurnStatus === turnFields.lastTurnStatus
        && !replacedLiveTurn
      const lastTurnId = turnFields.lastTurnId || (latestTurnMatchesProjection && latestTurn?.id
        ? latestTurn.id
        : previousTurnMatchesProjection ? previousActivity?.lastTurnId || '' : '')
      const completionRead = codexRootCompletionRead(previousActivity, codexDesktopBridge)
      const inventoryReadSucceeded = turns.readSucceededIds?.has(thread.id) === true
      const goal = codexThreadGoalCache.get(thread.id)
      const needsVerifiedCompletion = goal?.goalFreshness === 'fresh' && ['paused', 'blocked'].includes(goal.goalStatus)
        || interruptedSideRoots.has(thread.id)
      const verifiedTerminal = inventoryReadSucceeded && !preserveAppServerActive && latestTurn?.id === lastTurnId
        && needsVerifiedCompletion
        && codexConfirmInventoryBranchTerminal(thread.id, thread.id, latestTurn, {
          status: activity.status, live: previousActivity?.appServerLiveActive === true && !replacedLiveTurn,
          pending: activity.activeFlags.length, expectedStatus: 'completed'
        })
      if (verifiedTerminal) turnFields.lastTurnEvidence = verifiedTerminal.lastTurnEvidence
      const inventoryInProgress = latestTurn?.status === 'inProgress' && codexTimestampMs(latestTurn.startedAt) > 0
      const previousInventoryTurnSequence = Number(previousActivity?.inventoryTurnEvidenceSequence) || 0
      const sameInventoryTurn = inventoryInProgress
        && (latestTurn.id && previousActivity?.inventoryTurnId ? latestTurn.id === previousActivity.inventoryTurnId
          : codexTimestampMs(previousActivity?.inventoryTurnStartedAt) === codexTimestampMs(latestTurn.startedAt))
      const inventoryTurnEvidenceSequence = inventoryInProgress
        ? sameInventoryTurn && previousInventoryTurnSequence > 0
          ? previousInventoryTurnSequence
          : inventoryReadSucceeded ? codexNextLiveEvidenceSequence() : 0
        : 0
      const exactTerminal = !preserveAppServerActive && codexIsConfirmedTurnEvidence(turnFields.lastTurnEvidence)
      const terminalEvidenceSequence = verifiedTerminal?.terminalEvidenceSequence || (exactTerminal
        ? previousTurnMatchesProjection
          && previousActivity?.lastTurnEvidence === turnFields.lastTurnEvidence
          && Number.isInteger(previousActivity?.terminalEvidenceSequence)
            ? previousActivity.terminalEvidenceSequence
            : codexNextLiveEvidenceSequence()
        : 0)
      codexReconcileDesktopOpenedReadWithTurn(codexDesktopBridge, thread.id, {
        ...turnFields,
        ...(lastTurnId ? { lastTurnId } : {})
      })
      if (turnFields.lastTurnStatus && turnFields.lastTurnStartedAt && !codexThreadTurnStatusCache.has(thread.id)
        && codexThreadTurnStatusDirty.get(thread.id) === dirtySnapshot.get(thread.id)) {
        codexThreadTurnStatusCache.set(thread.id, {
          turn: {
            ...(lastTurnId ? { id: lastTurnId } : {}),
            status: turnFields.lastTurnStatus,
            startedAt: turnFields.lastTurnStartedAt,
            ...(turnFields.turnStartedAtPrecisionMs ? { turnStartedAtPrecisionMs: turnFields.turnStartedAtPrecisionMs } : {}),
            ...(turnFields.terminalAtPrecisionMs ? { terminalAtPrecisionMs: turnFields.terminalAtPrecisionMs } : {}),
            ...(turnFields.lastTurnCompletedAt ? { completedAt: turnFields.lastTurnCompletedAt } : {})
          }
        })
      }
      const planLifecycle = codexRolloutEvidence?.codexMergeProjectedPlanLifecycle(projection, previousActivity)
        || { planReady: projection?.planReady === true || previousActivity?.planReady === true,
          planLifecycleState: projection?.planReady === true || previousActivity?.planReady === true ? 'ready' : 'unknown',
          planLifecycleRevision: Number(projection?.planLifecycleRevision) || Number(previousActivity?.planLifecycleRevision) || 0,
          planClearReason: '' }
      activityInventory.set(thread.id, {
        key,
        ...(typeof projection?.actionAlias === 'string' ? { actionAlias: projection.actionAlias } : {}),
        ...(typeof projection?.name === 'string' ? { displayName: projection.name } : {}),
        ...(typeof projection?.projectKey === 'string' ? { projectKey: projection.projectKey } : {}),
        ...(typeof projection?.projectName === 'string' ? { projectName: projection.projectName } : {}),
        ...(projection?.projectKind === 'project' || projection?.projectKind === 'chats' ? { projectKind: projection.projectKind } : {}),
        ...(projection?.nativePinLane ? {
          nativePinned: projection.nativePinned,
          nativePinLane: projection.nativePinLane,
          nativePinnedOrder: projection.nativePinnedOrder
        } : {}),
        ...activity,
        connectorStatus: activity.status,
        connectorOnly: latestTurn?.connectorOnly === true,
        groupActivityConfirmed: thread.codexhostExternal !== true && rolloutFallback.status === 'active'
          && !rolloutFallback.activeFlags.length && (latestTurn?.connectorOnly === true
            || latestTurn?.status === 'completed'),
        connectorActiveFlags: activity.activeFlags,
        rolloutFallbackStatus: rolloutFallback.status,
        rolloutFallbackActiveFlags: rolloutFallback.activeFlags,
        ...(codexTimestampMs(projection?.waitingSince)
          ? { connectorWaitingSince: codexTimestampMs(projection.waitingSince) }
          : {}),
        connectorPlanImplementationOnly: projection?.planImplementationOnly === true,
        connectorPlanReady: projection?.planReady === true,
        connectorPlanLifecycleRevision: Number(projection?.planLifecycleRevision) || 0,
        connectorTurnMode: projection?.turnMode === 'plan' || projection?.turnMode === 'default' ? projection.turnMode : 'unknown',
        connectorStatusAuthority,
        connectorUpdatedAt: projection?.updatedAt,
        connectorLastTurnStatus: projection?.lastTurnStatus,
        connectorLastTurnStartedAt: projection?.lastTurnStartedAt,
        connectorLastTurnStartedAtPrecisionMs: projectedTurn.turnStartedAtPrecisionMs,
        connectorLastTurnId: latestTurn?.id && latestTurn.startedAt === projection?.lastTurnStartedAt
          && latestTurn.status === projection?.lastTurnStatus ? latestTurn.id : '',
        ...(preserveAppServerActive ? { status: 'active', activeFlags: [...(previousActivity.activeFlags || [])] } : {}),
        statusAuthority: preserveAppServerActive ? 'app-server-live' : connectorStatusAuthority,
        activityEvidence: preserveAppServerActive ? 'activity-event' : 'connector',
        activityRevision: 0,
        planImplementationOnly: projection?.planImplementationOnly === true,
        planReady: planLifecycle.planReady,
        planLifecycleState: planLifecycle.planLifecycleState,
        planLifecycleRevision: planLifecycle.planLifecycleRevision,
        ...(planLifecycle.planClearReason ? { planClearReason: planLifecycle.planClearReason } : {}),
        turnMode: projection?.turnMode === 'plan' || projection?.turnMode === 'default'
          ? projection.turnMode
          : previousActivity?.turnMode || 'unknown',
        idleConfirmed: preserveAppServerActive ? false : projection?.idleConfirmed === true,
        ...((preserveAppServerActive
          ? codexTimestampMs(previousActivity.waitingSince) || codexTimestampMs(previousActivity.connectorWaitingSince)
          : codexTimestampMs(projection?.waitingSince))
          ? { waitingSince: preserveAppServerActive
              ? codexTimestampMs(previousActivity.waitingSince) || codexTimestampMs(previousActivity.connectorWaitingSince)
              : codexTimestampMs(projection.waitingSince) }
          : {}),
        ...(preserveAppServerActive ? {
          appServerLiveActive: true,
          orderedTurnStart: previousActivity.orderedTurnStart === true,
          ...(Number.isInteger(previousActivity.appServerLiveSequence)
            ? { appServerLiveSequence: previousActivity.appServerLiveSequence }
            : {})
        } : {}),
        ...(!replacedLiveTurn && Number.isInteger(previousActivity?.activeEvidenceSequence)
          ? { activeEvidenceSequence: previousActivity.activeEvidenceSequence }
          : {}),
        ...(Number.isInteger(previousActivity?.inventoryOrder) ? { inventoryOrder: previousActivity.inventoryOrder } : {}),
        ...(inventoryTurnEvidenceSequence ? {
          inventoryTurnEvidenceSequence,
          inventoryTurnStartedAt: latestTurn.startedAt,
          ...(latestTurn.id ? { inventoryTurnId: latestTurn.id } : {})
        } : {}),
        ...(terminalEvidenceSequence ? { terminalEvidenceSequence } : {}),
        hasUnreadTurn: projection?.hasUnreadTurn === true,
        connectorHasUnreadTurn: projection?.hasUnreadTurn === true,
        connectorUnreadAuthority: projection?.unreadAuthority || 'unavailable',
        unreadAuthority: projection?.unreadAuthority || 'unavailable',
        ...(completionRead?.turnId === lastTurnId && turnFields.lastTurnStatus === 'completed'
          ? { targetedCompletionRead: completionRead } : {}),
        ...(lastTurnId ? { lastTurnId } : {}),
        ...turnFields
      })
    }
    const retainedAt = Date.now()
    const retainMissingMappings = codexActivitySourceFingerprint === registry.fingerprint
    for (const [threadId, previousActivity] of retainMissingMappings ? previousActivityInventory : []) {
      if (activityInventory.has(threadId)
        || sideRelations.has(threadId)
        || !validCodexThreadId(threadId)
        || archivedThreadIds.has(threadId) || codexRetiredThreadIds.has(threadId)
        || codexSubagentDiscovery?.codexIsInternalReviewThread?.(threadId) === true) continue
      const missingSince = codexTimestampMs(previousActivity.inventoryMissingSince) || retainedAt
      if (nativeListComplete && retainedAt - missingSince > CODEX_MISSING_ACTIVITY_MAPPING_RETENTION_MS) continue
      if (previousActivity.targetedInventoryProjection && !validKeys.has(previousActivity.key)) {
        const projection = { ...previousActivity.targetedInventoryProjection }
        threads.push(projection)
        validKeys.add(previousActivity.key)
      }
      activityInventory.set(threadId, {
        ...previousActivity,
        inventoryMissingSince: missingSince
      })
      codexNoteActivityDecision('missingMappingRetained')
    }
    codexActivityInventory = activityInventory
    codexActivityThreadIds = new Map([...activityInventory].map(([threadId, known]) => [known.key, threadId]))
    codexActivitySourceFingerprint = registry.fingerprint
    if (!turns.unresolvedIds.size) codexVerifiedTurnInventoryFingerprint = registry.fingerprint
    for (const threadId of codexWatchedRolloutCandidates.keys()) {
      if (listedThreadIds.has(threadId) || archivedThreadIds.has(threadId)) codexWatchedRolloutCandidates.delete(threadId)
    }
    codexInventoryListVersion = scope.listVersion
    codexSyncRolloutDecisionTrackers(eligibleRows.filter((thread) => eligibleIds.has(thread.id)),
      turns, coldRollouts, dirtySnapshot, completeRelations && activityInventory.size === publicRows.length)
    // Official thread/follow cannot answer extra-process ids; following them
    // plants notLoaded shadows that later hide Host running/completed rows.
    codexEnsureDesktopBridge().updateInventory(
      [...activityInventory.keys()].filter((threadId) => !codexhostDiscovery?.isExternalThreadId?.(threadId)),
      { unreadSample: { unreadIds, turnsRead: turns.readSucceededIds } }
    )
    const inventoryChanged = previousInventoryFingerprint !== codexActivityInventorySemanticFingerprint()
    if (inventoryChanged) codexActivityGeneration += 1
    if (!companionTaskKernel) codexPrimeActivitySemanticFingerprints()
    const activityByKey = new Map([...activityInventory.values()].map((entry) => [entry.key, entry]))
    for (const thread of threads) applyCodexActivityEvidenceToThreadV7(thread, activityByKey.get(thread.key))
    for (const [threadId, generation] of dirtySnapshot) {
      if (codexThreadTurnStatusDirty.get(threadId) === generation) codexThreadTurnStatusDirty.delete(threadId)
    }
    for (const id of codexThreadTurnStatusDirty.keys()) queueCodexTargetedInventoryRead(id)
    for (const id of turns.unresolvedIds) queueCodexTargetedInventoryRead(id, undefined, Date.now(), true)
    const membershipComplete = nativeListComplete && completeRelations
      && heldRoots.every(id => archivedThreadIds.has(id) || recoveredRows.some(row => row.id === id))
    const inventory = {
      threads,
      projects: codexChatgptProjectIndex?.appendProjectCards?.(sanitizeCodexProjects(registry), (project) => codexProjectActionAlias(project, registry.fingerprint, Date.now())) || sanitizeCodexProjects(registry),
      activityGeneration: codexActivityGeneration,
      sourceFingerprint: registry.fingerprint,
      membershipComplete,
      rawSourceCount: rows.length,
      eligibleSourceCount: eligibleRows.length,
      excludedSourceCount,
      nonConversationCount: turns.nonConversationIds.size,
      ...(turns.unresolvedIds.size || !membershipComplete ? { inventoryDegraded: true } : {})
    }
    rememberCodexSnapshotScope(threads)
    const sample = codexSnapshotScopes.get(threads)
    sample.relationRevision = codexInventoryRelationRevision
    sample.relationCoverage = new Map(publicRows.map(row => [codexThreadKey(row.id), Boolean(nativeMissing && attached?.verified
      && nativeListComplete && listedThreadIds.has(row.id) && !uncoveredRelationRoots.has(row.id))]))
    inventory.inventoryRevision = [registry.fingerprint, sample.domain, sample.session, sample.listVersion, sample.sampledAt].join(':')
    const finishedAt = Date.now()
    const writeEnd = runtimeDiagnostics.getWriteTiming?.()
    const segments = [
      [listedThreadIds.size, listedThreadIds.size, nativeListComplete ? 'complete' : 'partial'],
      [archivedThreadIds.size, archivedThreadIds.size, archivedRows !== null ? 'complete' : 'unknown'],
      [sideRelations.size, sideRelations.size + missingRelationCount, completeRelations ? 'complete' : 'partial'],
      [eligibleRows.length - turns.unresolvedIds.size, eligibleRows.length, turns.unresolvedIds.size ? 'partial' : 'complete']
    ]
    for (const [segmentIndex, [readCount, totalCount, coverage]] of segments.entries()) {
      const gaps = segmentIndex === 2 ? membershipGaps : segmentIndex === 3
        ? new Map([...turns.unresolvedIds].map(id => [id, sideRelations.get(id)])) : new Map()
      const members = [...gaps].slice(0, 32).map(([id, parent]) => {
        const root = !parent || parent === id
        const memberKey = root ? codexThreadKey(id) : `codex-child:${codexPrivateBranchRef(parent, id)}`
        const nativeRow = codexNativeInventorySample?.rows.get(id)
        const directParent = nativeRow?.attachedParent || nativeRow?.spawnParent
        const edgeParentKey = segmentIndex === 2 && parent && validCodexThreadId(directParent)
          ? directParent === parent ? codexThreadKey(parent) : `codex-child:${codexPrivateBranchRef(parent, directParent)}`
          : ''
        const candidateTurn = segmentIndex === 3 && turns.latest.get(id)
        const turnKey = candidateTurn?.id
          && companionCausalKey('codex', memberKey, codexDesktopRequestCorrelation({ id: candidateTurn.id }))
        return {
          memberRef: companionDiagnosticTaskRef('codex', memberKey),
          taskRef: companionDiagnosticTaskRef('codex', codexThreadKey(parent || id)),
          ...(edgeParentKey ? { edgeParentRef: companionDiagnosticTaskRef('codex', edgeParentKey) } : {}),
          ...(turnKey ? { turnRef: companionDiagnosticTaskRef('codex', `turn:${turnKey}`) } : {}),
          reason: segmentIndex === 3 ? 'unverified-turn' : nativeRow?.archived === 1 ? 'child-archived'
            : !nativeRow && codexNativeInventorySample?.complete ? 'missing-index-row'
            : sideRelations.has(id) && sideRelations.get(id) !== parent ? 'conflicting-parents' : 'unverified-membership',
          root
        }
      })
      noteCodexInventorySample('inventory-baseline', coverage === 'unknown' ? 'sampled' : coverage, {
        segment: 'full', segmentIndex, segmentCount: segments.length, readCount, totalCount,
        truncated: readCount < totalCount, coverage, readGeneration: scope.listVersion, emittedAt: finishedAt,
        rootCount: threads.length, memberCount: eligibleRows.length, durationMs: finishedAt - startedAt, members
      })
    }
    runtimeDiagnostics.record({ level: 'info', scope: 'task-recovery', event: 'codex-inventory-read',
      outcome: inventory.membershipComplete ? 'verified' : 'partial', provider: 'codex', count: threads.length, durationMs: finishedAt - startedAt,
      cache: reusedRoster ? 'membership-roster' : 'native-list',
      details: { listMs: listedAt - startedAt, discoveryMs: discoveredAt - listedAt,
        evidenceMs: evidenceAt - discoveredAt, projectionMs: finishedAt - evidenceAt,
        nativeListComplete, completeRelations, missingRelationCount, unresolvedTurnCount: turns.unresolvedIds.size,
        archivedIndexComplete: Boolean(nativeIndex?.complete), archivedListComplete: archivedRows !== null,
        turnMs: stages.turnMs, goalMs: stages.goalMs, coldMs: stages.coldMs, decisionMs,
        turnCount: stages.turnCount, goalReads: stages.goalReads, goalReused: stages.goalReused,
        coldCount: stages.coldCount, goalStopped: stages.goalStopped === true,
        ...(writeStart && writeEnd && writeEnd.syncWrites >= writeStart.syncWrites ? {
          diagnosticDrainMs: Math.round(Math.max(0, writeEnd.drainMs - writeStart.drainMs)),
          diagnosticSyncWrites: writeEnd.syncWrites - writeStart.syncWrites
        } : {}) } })
    return inventory
  }
  throw codexError('protocol-error', 'Codex native project state changed during the scan')
}

function cacheVerifiedCodexInventory(inventory) {
  const scope = codexSnapshotScopes.get(inventory.threads)
  if (!codexSnapshotScopeCurrent(scope)) throw codexError('inventory-superseded', 'Codex inventory is no longer current')
  const value = {
    ...inventory, version: 2, receivedAt: scope.sampledAt,
    ...(inventory.membershipComplete !== false ? { completeness: 'verified', threadsPartial: false } : { completeness: 'partial' }),
    taskAuthority: inventory.threads.length > 0 && inventory.threads.every((thread) => thread.status === 'notLoaded') ? 'inventory-only' : 'mixed'
  }
  companionCodexVerifiedSnapshotCacheV7 = { result: { ok: true, value, receivedAt: value.receivedAt } }
  return value
}

function readVerifiedCodexInventory(retrySuperseded = true) {
  const pending = codexVerifiedInventoryInFlight
  if (codexSnapshotScopeCurrent(pending?.scope)) return retrySuperseded ? pending.operation : pending.sample
  if (!codexDesktopBridge || codexDesktopBridge.closed) codexEnsureDesktopBridge()
  const scope = currentCodexInventoryScope()
  const startupGeneration = codexStartupState.generation
  const providerWasEnabled = companionTaskKernel?.getPackage()?.providers.codex === true
  const sample = scanVerifiedCodexInventory(scope).then(cacheVerifiedCodexInventory)
  const recovered = retrySuperseded ? sample.catch(error => {
    if (error?.code !== 'inventory-superseded' || scope.bridge !== codexDesktopBridge || codexDesktopBridge?.closed
      || startupGeneration !== codexStartupState.generation
      || (providerWasEnabled && companionTaskKernel?.getPackage()?.providers.codex !== true)) throw error
    noteCodexInventorySample('scope-changed', 'retrying')
    return reuseVerifiedCodexSnapshot()?.value || readVerifiedCodexInventory(false)
  }) : sample
  const operation = recovered.finally(() => {
    if (codexVerifiedInventoryInFlight?.operation === operation) codexVerifiedInventoryInFlight = null
  })
  codexVerifiedInventoryInFlight = { scope, operation, sample }
  return operation
}

async function readCodexActivitySnapshot(options) {
  try {
    if (!codexActivitySourceFingerprint) throw codexError('protocol-error', 'Codex activity baseline is unavailable')
    const input = codexRecord(options)
    const bridge = codexEnsureDesktopBridge()
    if (input.phaseOnly === true) codexRefreshRolloutDecisionTrackers({ emit: false })
    else bridge.refreshPersistedUnread(false)
    const receivedAt = Date.now()
    return {
      ok: true,
      value: codexActivityDelta([...codexActivityInventory.values()], false, receivedAt),
      receivedAt
    }
  } catch (error) {
    return codexErrorResult(error)
  }
}

let companionCodexVerifiedSnapshotCacheV7 = null

function applyCodexActivityEvidenceToThreadV7(thread, activity) {
  if (!thread || !activity) return thread
  thread.status = activity.status
  thread.activeFlags = [...(Array.isArray(activity.activeFlags) ? activity.activeFlags : [])]
  thread.planImplementationOnly = activity.planImplementationOnly === true
  thread.planReady = activity.planReady === true
  thread.planLifecycleState = activity.planLifecycleState === 'cleared'
    ? 'cleared'
    : activity.planReady === true ? 'ready' : 'unknown'
  thread.planLifecycleRevision = Number(activity.planLifecycleRevision) || 0
  if (thread.planLifecycleState === 'cleared' && activity.planClearReason) thread.planClearReason = activity.planClearReason
  else delete thread.planClearReason
  thread.turnMode = activity.turnMode === 'plan' || activity.turnMode === 'default' ? activity.turnMode : 'unknown'
  thread.idleConfirmed = activity.idleConfirmed === true
  thread.statusAuthority = activity.statusAuthority
  thread.activityEvidence = activity.activityEvidence
  thread.activityRevision = activity.activityRevision
  if (activity.waitingSince) thread.waitingSince = activity.waitingSince
  else delete thread.waitingSince
  if (activity.desktopActiveSince) thread.desktopActiveSince = activity.desktopActiveSince
  else delete thread.desktopActiveSince
  thread.hasUnreadTurn = activity.hasUnreadTurn === true
  thread.unreadAuthority = activity.unreadAuthority
  if (activity.lastTurnStatus && activity.lastTurnStartedAt) {
    thread.lastTurnStatus = activity.lastTurnStatus
    thread.lastTurnStartedAt = activity.lastTurnStartedAt
    if (activity.lastTurnStatus === 'completed' && activity.lastTurnCompletedAt) thread.lastTurnCompletedAt = activity.lastTurnCompletedAt
    else delete thread.lastTurnCompletedAt
  }
  if (activity.lastTurnEvidence) thread.lastTurnEvidence = activity.lastTurnEvidence
  else delete thread.lastTurnEvidence
  if (activity.activeEvidenceSequence) thread.activeEvidenceSequence = activity.activeEvidenceSequence
  else delete thread.activeEvidenceSequence
  if (activity.terminalEvidenceSequence) thread.terminalEvidenceSequence = activity.terminalEvidenceSequence
  else delete thread.terminalEvidenceSequence
  return thread
}

function reuseVerifiedCodexSnapshot(maxAge = Infinity) {
  const cached = companionCodexVerifiedSnapshotCacheV7
  const threads = cached?.result.value.threads
  const scope = codexSnapshotScopes.get(threads)
  if (!cached || codexInventoryRefreshPending || Date.now() - cached.result.receivedAt > maxAge
    || cached.result.value.sourceFingerprint !== codexActivitySourceFingerprint
    || !codexSnapshotScopeCurrent(scope)) return null
  if (cached.result.value.activityGeneration === codexActivityGeneration) return cached.result
  const result = {
    ...cached.result,
    value: {
      ...cached.result.value,
      threads: threads.map((thread) => applyCodexActivityEvidenceToThreadV7(
        { ...thread }, codexActivityInventory.get(codexActivityThreadIds.get(thread.key)))),
      activityGeneration: codexActivityGeneration
    }
  }
  codexSnapshotScopes.set(result.value.threads, scope)
  companionCodexVerifiedSnapshotCacheV7 = { result }
  return result
}

function reuseCodexInventoryMetadata() {
  const cached = reuseVerifiedCodexSnapshot()
  const cachedKeys = new Set(cached?.value.threads.map(thread => thread.key))
  const additions = [...codexActivityInventory.values()].filter(activity =>
    activity.targetedInventoryProjection && !cachedKeys.has(activity.key))
  if (!additions.length) return cached
  const registry = readCodexNativeRegistry()
  if (registry.fingerprint !== codexActivitySourceFingerprint) return cached
  const receivedAt = Date.now()
  const projects = sanitizeCodexProjects(registry)
  return { ok: true, receivedAt, value: {
    version: 2,
    receivedAt,
    threads: [...(cached?.value.threads || []), ...additions.map(activity =>
      applyCodexActivityEvidenceToThreadV7({ ...activity.targetedInventoryProjection }, activity))],
    projects: cached?.value.projects || (codexChatgptProjectIndex?.appendProjectCards?.(projects,
      project => codexProjectActionAlias(project, registry.fingerprint, receivedAt)) || projects),
    activityGeneration: codexActivityGeneration,
    sourceFingerprint: registry.fingerprint,
    completeness: 'partial',
    inventoryRevision: `${registry.fingerprint}:${codexCausalDomain}:${codexActivityGeneration}`
  } }
}

async function readCodexSnapshot(options) {
  const input = codexRecord(options)
  const includeQuota = input.includeQuota !== false
  const includeConfig = input.includeConfig !== false
  const includeThreads = input.includeThreads !== false
  try {
    if (includeThreads) ensureCodexInventoryMembershipWatchers({ reconcile: false })
    if (includeThreads && !includeQuota && !includeConfig && input.inventoryPolicy === 'reuse-verified') {
      const registry = await readCodexNativeRegistry({ refresh: true })
      const candidate = reuseCodexInventoryMetadata()
      const cached = candidate?.value.sourceFingerprint === registry.fingerprint ? candidate : null
      if (candidate && !cached) codexInventoryRefreshPending = true
      noteCodexInventorySample('reuse-verified', cached ? 'hit' : 'miss')
      if (cached) return cached
      if (!codexSnapshotScopeCurrent(codexVerifiedInventoryInFlight?.scope)) {
        await queueCompanionHostReconciliation('codex', false)
        const recovered = reuseCodexInventoryMetadata()
        if (recovered?.value.sourceFingerprint === readCodexNativeRegistry().fingerprint) return recovered
        throw codexError('unavailable', 'Codex verified inventory metadata is not ready')
      }
    }
    const value = { version: 2, receivedAt: Date.now() }
    if (includeQuota) {
      const accountBefore = await requestCodexRpc('account/read', { refreshToken: false })
      const rateResult = await requestCodexRpc('account/rateLimits/read', {})
      const accountAfter = await requestCodexRpc('account/read', { refreshToken: false })
      const beforeAccount = sanitizeCodexQuotaAccount(accountBefore)
      const afterAccount = sanitizeCodexQuotaAccount(accountAfter)
      const identityBound = Boolean(beforeAccount && afterAccount
        && beforeAccount.emailDigest === afterAccount.emailDigest
        && (beforeAccount.workspaceName || '') === (afterAccount.workspaceName || ''))
      if (codexRecord(accountAfter).requiresOpenaiAuth === true && !codexRecord(accountAfter).account) throw codexError('not-authenticated', 'Codex authentication required')
      value.quota = sanitizeCodexQuota(rateResult, accountAfter)
      if (identityBound) value.quotaAccount = afterAccount
    }
    if (includeConfig) {
      value.config = sanitizeCodexConfig(await requestCodexRpc('config/read', { includeLayers: false }))
      try {
        const catalog = sanitizeCodexModelList(await requestCodexRpc('model/list', {}))
        value.models = catalog.models
        value.modelCatalogFingerprint = catalog.fingerprint
      } catch (error) {
        value.modelCatalogErrorCode = typeof codexRecord(error).code === 'string' ? codexRecord(error).code.slice(0, 80) : 'model-list-failed'
      }
    }
    if (includeThreads) {
      const inventory = await readVerifiedCodexInventory()
      const scope = codexSnapshotScopes.get(inventory.threads)
      if (!codexSnapshotScopeCurrent(scope)) throw codexError('inventory-superseded', 'Codex inventory is no longer current')
      Object.assign(value, inventory)
    }
    if (value.quota && value.modelCatalogFingerprint) {
      try {
        const projectFingerprint = value.sourceFingerprint || readCodexNativeRegistry().fingerprint
        value.newThreadContextFingerprint = codexNewThreadContextFingerprint(value.quota, value.modelCatalogFingerprint, projectFingerprint)
      } catch {}
    }
    if (!includeThreads) value.receivedAt = Date.now()
    return { ok: true, value, receivedAt: value.receivedAt }
  } catch (error) {
    return codexRuntimeDiagnostics?.snapshotFailure(error) || codexErrorResult(error)
  }
}

function readCompanionCodexPreflightSnapshotV7() {
  const freezeSpan = freezeTrace.begin('main.read-companion-codex-preflight-snapshot-v7')
  try {
    ensureCodexInventoryMembershipWatchers({ reconcile: false })
    const cached = reuseVerifiedCodexSnapshot(500)
    return cached ? Promise.resolve(cached)
      : readCodexSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
  } finally {
    freezeTrace.end(freezeSpan)
  }
}

async function removeCodexProject(actionAlias, request) {
  const input = codexRecord(request)
  const expectedSourceFingerprint = typeof input.expectedSourceFingerprint === 'string' && /^[a-f0-9]{64}$/.test(input.expectedSourceFingerprint)
    ? input.expectedSourceFingerprint
    : ''
  const failed = (status, message) => ({ status, message })
  if (typeof actionAlias !== 'string' || !/^cp_[A-Za-z0-9_-]{16,80}$/.test(actionAlias) || !expectedSourceFingerprint) {
    return failed('stale-source', '项目移除请求已失效，请刷新后重试')
  }

  let desktopRunning
  try {
    desktopRunning = await codexDesktopIsRunning()
  } catch {
    return failed('write-failed', '无法可靠确认 Codex 桌面进程状态，未修改项目')
  }
  if (desktopRunning) return failed('codex-running', 'Codex 正在运行；请先完全退出 Codex，再次执行移除')

  const action = codexProjectActions.get(actionAlias)
  if (!action || action.expiresAt <= Date.now() || action.kind !== 'project') {
    codexProjectActions.delete(actionAlias)
    return failed('stale-source', '项目动作已过期，请刷新后重试')
  }

  let primaryState
  try {
    if (await codexNativeRegistry?.refreshSqliteProjectState?.(codexNativeStatePaths().primary)) {
      return failed('unsupported-schema', '项目登记由 Codex 数据库管理，请在 Codex 中移除')
    }
    primaryState = readCodexNativePrimaryState()
  } catch {
    return failed('unsupported-schema', 'Codex 主项目状态缺失、无效或结构不受支持，未执行移除')
  }
  const { registry } = primaryState
  if (registry.fingerprint !== expectedSourceFingerprint || action.sourceFingerprint !== expectedSourceFingerprint) {
    return failed('stale-source', 'Codex 项目状态已更新，未执行移除')
  }
  const project = registry.projectById.get(action.projectId)
  if (!project || project.key !== action.projectKey || action.projectId !== project.id) {
    return failed('stale-source', '目标项目已变化或不再存在，未执行移除')
  }

  const result = await codexNativeRegistry.removeLegacyProject(primaryState, project, {
    isDesktopRunning: codexDesktopIsRunning,
    closeServer: closeCodexServer
  })
  if (result.status === 'verified') {
    for (const [alias, entry] of codexProjectActions) {
      if (entry.projectKey === action.projectKey) codexProjectActions.delete(alias)
    }
  }
  return result
}

function codexOpenHandoff(handoffId, stage) {
  const confirmed = stage === 'native-confirmed' || stage === 'applied'
  return {
    revision: 'companion-open-handoff-v1',
    handoffId,
    stage,
    sourceRelease: 'unknown',
    nativeVisible: confirmed,
    controlOwner: confirmed ? 'target-native' : 'unknown',
    confirmsRead: false
  }
}

async function openCodexThread(actionAlias, request) {
  if (typeof actionAlias !== 'string' || !/^ct_[A-Za-z0-9_-]{16,80}$/.test(actionAlias)) return { outcome: 'failed', errorCode: 'invalid-alias', message: '线程动作已失效' }
  const entry = codexThreadActions.get(actionAlias)
  if (!entry || entry.expiresAt <= Date.now() || !validCodexThreadId(entry.threadId)) {
    codexThreadActions.delete(actionAlias)
    return { outcome: 'failed', errorCode: 'expired-alias', message: '线程动作已过期，请刷新后重试' }
  }
  return dispatchCodexThreadOpen(entry, request, {
    current: () => codexThreadActions.get(actionAlias) === entry && entry.expiresAt > Date.now()
  })
}

async function dispatchCodexThreadOpen(entry, request, identity = null) {
  const threadId = typeof entry?.threadId === 'string' ? entry.threadId : ''
  const explicitKey = typeof identity?.key === 'string' && /^[a-f0-9]{32}$/.test(identity.key) ? identity.key : ''
  const entryKey = typeof entry?.key === 'string' && /^[a-f0-9]{32}$/.test(entry.key) ? entry.key : ''
  const key = explicitKey || entryKey
  const entryCurrent = typeof identity?.current === 'function' ? identity.current : null
  const dispatchCurrent = () => request?.isCurrent?.() !== false
    && validCodexThreadId(threadId)
    && entry?.threadId === threadId
    && (!entryCurrent || entryCurrent())
  if (!dispatchCurrent()) return companionOpenTargetUnavailable()
  const handoffId = `coh_${crypto.randomBytes(12).toString('base64url')}`
  const target = `codex://threads/${encodeURIComponent(threadId)}`
  const shell = electronShell()
  const electronOpen = typeof shell?.openExternal === 'function'
  const utoolsOpen = typeof globalThis.utools?.shellOpenExternal === 'function'
  if (!electronOpen && !utoolsOpen) {
    return { outcome: 'failed', confirmsRead: false, handoff: codexOpenHandoff(handoffId, 'failed'),
      errorCode: 'unsupported', message: '当前宿主不支持打开 Codex 线程' }
  }
  const diagnostics = request?.operationId && process.platform === 'darwin' ? runtimeDiagnostics.getSettings?.() : null
  let trial = null
  if (request?.source === 'global-shortcut' && diagnostics?.enabled === true && diagnostics.level === 'debug'
    && codexDesktopOpenObservation?.prepareBenchmarkTrial) {
    trial = await codexDesktopOpenObservation.prepareBenchmarkTrial(threadId, { operationId: request.operationId, key })
    if (!dispatchCurrent()) return companionOpenTargetUnavailable()
  }
  if (trial?.ready === false) {
    return { outcome: 'unavailable', errorCode: trial.errorCode, message: trial.message }
  }
  const readScope = codexDesktopBridge?.captureOpenRead(threadId)
  if (trial && !trial.start()) return companionOpenTargetUnavailable()
  const observed = codexDesktopOpenObservation?.begin({
    threadId, key, operationId: request?.operationId || handoffId,
    source: request?.source || 'codex-thread-open',
    route: trial?.open ? 'explicit-app' : electronOpen ? 'electron-deep-link' : 'utools-deep-link',
    pair: trial?.pair, arm: trial?.arm, run: trial?.run, app: trial?.app,
    dispatchTimeoutMs: trial?.open ? trial.timeoutMs : electronOpen ? FILE_ACTION_TIMEOUT_MS : 0,
    readScope,
    observeForeground: diagnostics?.enabled === true && diagnostics.level !== 'error'
  })
  try {
    if (trial?.open) await trial.open(target)
    else if (electronOpen) {
      if (await withFileActionTimeout(shell.openExternal(target)) === false) throw new Error('openExternal rejected')
    }
    else if (globalThis.utools.shellOpenExternal(target) === false) throw new Error('shellOpenExternal rejected')
  } catch (error) {
    if (error?.code === 'ETIMEDOUT' && (trial?.open || electronOpen)) {
      observed?.(false, 'unconfirmed')
      return { outcome: 'unavailable', errorCode: 'dispatch-unconfirmed', confirmsRead: false,
        message: 'Codex 打开请求已发出，结果尚未确认' }
    }
    observed?.(false)
    return { outcome: 'failed', confirmsRead: false, handoff: codexOpenHandoff(handoffId, 'failed'),
      errorCode: trial?.open || electronOpen ? 'open-failed' : 'unsupported', message: 'Codex 线程打开请求失败' }
  }
  observed?.(true)
  return honorHostExternalOpenRead(threadId, {
    outcome: 'dispatched',
    confirmsRead: false,
    handoff: codexOpenHandoff(handoffId, 'dispatched'),
    message: '已发送打开请求，等待 Codex 原生确认'
  })
}

async function openCodexBlank() {
  const target = 'codex://new'
  const shell = electronShell()
  if (shell && typeof shell.openExternal === 'function') {
    try {
      await withFileActionTimeout(shell.openExternal(target))
      return {
        outcome: 'dispatched',
        message: 'Codex 空白页打开请求已发送，等待 Codex 原生界面确认'
      }
    } catch {
      return { outcome: 'failed', errorCode: 'open-failed', message: 'Codex 空白页打开失败' }
    }
  }
  try {
    if (globalThis.utools && typeof globalThis.utools.shellOpenExternal === 'function') {
      globalThis.utools.shellOpenExternal(target)
      return { outcome: 'dispatched' }
    }
  } catch {}
  return { outcome: 'failed', errorCode: 'unsupported', message: '当前宿主不支持打开 Codex 空白页' }
}

async function freshCodexNewThreadContext() {
  const [rateResult, accountResult, modelResult] = await Promise.all([
    requestCodexRpc('account/rateLimits/read', {}),
    requestCodexRpc('account/read', { refreshToken: false }),
    requestCodexRpc('model/list', {})
  ])
  if (codexRecord(accountResult).requiresOpenaiAuth === true && !codexRecord(accountResult).account) throw codexError('not-authenticated', 'Codex authentication required')
  const quota = sanitizeCodexQuota(rateResult, accountResult)
  const catalog = sanitizeCodexModelList(modelResult)
  const registry = await readCodexNativeRegistry({ refresh: true })
  const receivedAt = Date.now()
  return {
    quota: { version: 2, status: 'ok', ...quota, updatedAt: receivedAt },
    modelCatalog: { version: 1, status: 'ok', models: catalog.models, fingerprint: catalog.fingerprint, updatedAt: receivedAt },
    contextFingerprint: codexNewThreadContextFingerprint(quota, catalog.fingerprint, registry.fingerprint),
    projectFingerprint: registry.fingerprint,
    receivedAt,
    registry
  }
}

async function cleanupCodexZeroTurn(threadId) {
  try {
    await requestCodexRpc('thread/archive', { threadId })
    return true
  } catch {
    return false
  }
}

function safeCodexNewThreadContext(context) {
  return {
    quota: context.quota,
    modelCatalog: context.modelCatalog,
    contextFingerprint: context.contextFingerprint,
    projectFingerprint: context.projectFingerprint,
    receivedAt: context.receivedAt
  }
}

function refreshedCodexNewThreadTarget(projectKey, context) {
  if (projectKey === 'chats') {
    const project = { id: '', key: 'chats', name: 'Chats', kind: 'chats' }
    return {
      projectKey: 'chats',
      projectAlias: codexProjectActionAlias(project, context.projectFingerprint, Date.now()),
      projectName: 'Chats',
      projectKind: 'chats',
      projectFingerprint: context.projectFingerprint
    }
  }
  const project = context.registry.projects.find((item) => item.key === projectKey)
  if (!project) return undefined
  return {
    projectKey: project.key,
    projectAlias: codexProjectActionAlias({ ...project, kind: 'project' }, context.projectFingerprint, Date.now()),
    projectName: project.name,
    projectKind: 'project',
    projectFingerprint: context.projectFingerprint
  }
}

async function createCodexThread(request) {
  const input = codexRecord(request)
  const target = codexRecord(input.target)
  const projectKey = typeof target.projectKey === 'string' && /^(?:[a-f0-9]{16,64}|chats)$/.test(target.projectKey) ? target.projectKey : ''
  const projectAlias = typeof target.projectAlias === 'string' && /^cp_[A-Za-z0-9_-]{16,80}$/.test(target.projectAlias) ? target.projectAlias : ''
  const projectFingerprint = typeof target.projectFingerprint === 'string' && /^[a-f0-9]{64}$/.test(target.projectFingerprint) ? target.projectFingerprint : ''
  const contextFingerprint = typeof input.contextFingerprint === 'string' && /^[a-f0-9]{64}$/.test(input.contextFingerprint) ? input.contextFingerprint : ''
  const modelId = typeof input.modelId === 'string' && /^[A-Za-z0-9._:-]{1,120}$/.test(input.modelId) ? input.modelId : ''
  const mode = input.mode === 'send-and-open' || input.mode === 'create-empty' ? input.mode : ''
  const prompt = typeof input.prompt === 'string' && input.prompt.length <= 50_000 ? input.prompt : ''
  if (!projectKey || !projectAlias || !projectFingerprint || !contextFingerprint || !modelId || !mode || (mode === 'send-and-open' && !prompt.trim())) {
    return { outcome: 'failed', errorCode: 'invalid-request', message: '新会话请求已失效，请重新打开编辑器', retryAllowed: true }
  }

  try {
    const context = await freshCodexNewThreadContext()
    const refreshedTarget = refreshedCodexNewThreadTarget(projectKey, context)
    if (context.contextFingerprint !== contextFingerprint || context.projectFingerprint !== projectFingerprint) {
      return { outcome: 'stale-selection', errorCode: 'selection-stale', message: '额度、模型目录或项目状态已更新，请确认刷新后的模型后再次提交', retryAllowed: true, context: safeCodexNewThreadContext(context), ...(refreshedTarget ? { target: refreshedTarget } : {}) }
    }
    const projectAction = codexProjectActions.get(projectAlias)
    if (!projectAction || projectAction.expiresAt <= Date.now() || projectAction.projectKey !== projectKey || projectAction.sourceFingerprint !== projectFingerprint) {
      return { outcome: 'stale-selection', errorCode: 'project-stale', message: '目标项目已更新，请重新确认后提交', retryAllowed: true, context: safeCodexNewThreadContext(context), ...(refreshedTarget ? { target: refreshedTarget } : {}) }
    }
    const model = context.modelCatalog.models.find((item) => item.id === modelId && item.supportsText === true)
    if (!model) {
      return { outcome: 'stale-selection', errorCode: 'model-unavailable', message: '所选模型已不在可用目录中，请重新选择', retryAllowed: true, context: safeCodexNewThreadContext(context), ...(refreshedTarget ? { target: refreshedTarget } : {}) }
    }

    let cwd
    if (projectKey !== 'chats') {
      const project = context.registry.projectById.get(projectAction.projectId)
      if (!project || project.key !== projectKey || !project.roots[0]) {
        return { outcome: 'stale-selection', errorCode: 'project-stale', message: '目标项目根目录已更新，请重新确认后提交', retryAllowed: true, context: safeCodexNewThreadContext(context), ...(refreshedTarget ? { target: refreshedTarget } : {}) }
      }
      cwd = project.roots[0]
    }

    const started = codexRecord(await requestCodexRpc('thread/start', {
      ...(cwd ? { cwd } : {}),
      model: modelId,
      allowProviderModelFallback: false,
      ephemeral: false
    }))
    const thread = codexRecord(started.thread)
    const threadId = validCodexThreadId(thread.id) ? thread.id : ''
    if (!threadId) return { outcome: 'failed', errorCode: 'thread-start-invalid', message: 'Codex 未返回有效的新会话', retryAllowed: true }
    const actualModel = typeof started.model === 'string' ? started.model : ''
    const actualCwd = codexNormalizeNativeRoot(started.cwd)
    if (actualModel !== modelId || (cwd && actualCwd !== cwd)) {
      const cleaned = await cleanupCodexZeroTurn(threadId)
      return cleaned
        ? { outcome: 'failed', errorCode: actualModel !== modelId ? 'model-mismatch' : 'project-mismatch', message: 'Codex 未按指定模型或项目创建会话，已清理本次空会话', retryAllowed: true }
        : { outcome: 'failed', errorCode: 'cleanup-failed', message: '新会话校验失败且清理未确认，已停止自动重试', retryAllowed: false }
    }

    const alias = codexThreadAlias(threadId, Date.now(), { projectKey, sourceFingerprint: projectFingerprint }).alias
    if (mode === 'send-and-open') {
      try {
        const turnResult = codexRecord(await requestCodexRpc('turn/start', { threadId, input: [{ type: 'text', text: prompt }] }))
        const turn = codexRecord(turnResult.turn)
        if (typeof turn.id !== 'string' || !turn.id) throw codexError('protocol-error', 'Codex did not return a Turn identity')
      } catch {
        const cleaned = await cleanupCodexZeroTurn(threadId)
        return cleaned
          ? { outcome: 'failed', errorCode: 'turn-start-failed', message: '首轮发送失败，空会话已清理；提示词仍保留，可重试', retryAllowed: true }
          : { outcome: 'failed', errorCode: 'cleanup-failed', message: '首轮发送失败且空会话清理未确认，已停止自动重试', retryAllowed: false }
      }
    }

    const opened = await openCodexThread(alias)
    if (opened.outcome === 'opened' || opened.outcome === 'dispatched') {
      return {
        outcome: opened.outcome === 'opened' ? 'opened' : 'created',
        modelId,
        retryAllowed: false,
        ...(opened.handoff ? { handoff: opened.handoff } : {}),
        ...(opened.message ? { message: opened.message } : {})
      }
    }
    if (mode === 'send-and-open') {
      return { outcome: 'reopen-available', modelId, reopenAlias: alias, errorCode: opened.errorCode || 'open-failed', message: '首轮已启动，但 Codex 页面未打开；可在短时间内重试打开', retryAllowed: true }
    }
    const cleaned = await cleanupCodexZeroTurn(threadId)
    return cleaned
      ? { outcome: 'failed', errorCode: 'open-failed', message: '空会话未能打开，已清理本次零轮会话', retryAllowed: true }
      : { outcome: 'failed', errorCode: 'cleanup-failed', message: '空会话未能打开且清理未确认，已停止自动重试', retryAllowed: false }
  } catch (error) {
    const code = typeof codexRecord(error).code === 'string' ? codexRecord(error).code : 'unavailable'
    if (['unavailable', 'runtime-unavailable', 'process-exited', 'not-authenticated', 'timeout'].includes(code)) {
      return { outcome: 'manual-only', errorCode: code, message: 'Codex App Server 当前不可用；不会复制或写入提示词，可显式打开 Codex 空白页手动创建', retryAllowed: true }
    }
    return { outcome: 'failed', errorCode: code, message: '新会话创建失败，请刷新后重试', retryAllowed: true }
  }
}

function electronIpcRenderer() {
  try {
    const electron = require('electron')
    return electron.ipcRenderer || null
  } catch {
    return null
  }
}

const companionCodexOpenResolutionInFlight = new Map()

function companionCodexActionForKey(key, excludedAlias = '') {
  if (typeof key !== 'string' || !key) return null
  const matches = [...codexThreadActions.entries()].filter(([alias, entry]) => (
    alias !== excludedAlias
    && entry?.key === key && entry.expiresAt > Date.now() && validCodexThreadId(entry.threadId)
  ))
  return matches.length === 1 ? { alias: matches[0][0], entry: matches[0][1] } : null
}

function companionCodexActionForHint(key, actionAlias) {
  if (typeof key !== 'string' || !key || typeof actionAlias !== 'string' || !actionAlias) return null
  const entry = codexThreadActions.get(actionAlias)
  if (!entry || entry.key !== key || entry.expiresAt <= Date.now() || !validCodexThreadId(entry.threadId)) return null
  return { alias: actionAlias, entry }
}

function renewCompanionCodexAliasFromPrivateInventory(key) {
  const match = companionCodexInventoryMatchV7(key)
  if (!match || match.known.inventoryMissingSince || !validCodexThreadId(match.threadId)) return null
  const { threadId, known } = match
  const action = codexThreadAlias(threadId, Date.now(), {
    projectKey: typeof known.projectKey === 'string' ? known.projectKey : '',
    sourceFingerprint: codexActivitySourceFingerprint
  })
  return action.key === key ? companionCodexActionForHint(key, action.alias) : null
}

function publishCompanionCodexAlias(key, actionAlias, fallbackTarget = null, metadata = null) {
  const current = companionTaskKernel?.getLatest?.() || companionTaskKernel?.getPackage?.()
  const task = current?.tasks?.find((candidate) => candidate.key === key && candidate.provider === 'codex')
  if (!current || typeof actionAlias !== 'string' || !actionAlias) return false
  if (task?.actionAlias === actionAlias && task.capabilities?.open === true) return true
  // Alias renewal is Host-private and open commands resolve by stable key. It
  // must not trigger an otherwise unnecessary Provider cold reconciliation.
  return true
}

async function readCompanionCodexOpenTarget(key) {
  if (typeof key !== 'string' || !/^[a-f0-9]{32}$/.test(key)) return null
  const scope = currentCodexInventoryScope()
  const registry = await readCodexNativeRegistry({ refresh: true })
  const rows = await listAllCodexThreads(false, { fresh: true, scope })
  const currentRegistry = await readCodexNativeRegistry({ refresh: true })
  if (!codexSnapshotScopeCurrent(scope) || currentRegistry.fingerprint !== registry.fingerprint) return null
  const matches = rows.filter((value) => {
    const thread = codexRecord(value)
    return validCodexThreadId(thread.id) && !codexRetiredThreadIds.has(thread.id)
      && codexThreadKey(thread.id) === key
      && Boolean(codexThreadNativeProject(thread, registry))
  })
  if (matches.length !== 1) return null
  const thread = codexRecord(matches[0])
  const native = codexThreadNativeProject(thread, registry)
  if (!native) return null
  const action = codexThreadAlias(thread.id, Date.now(), {
    projectKey: native.project.key,
    sourceFingerprint: registry.fingerprint,
    cwd: codexNormalizeNativeRoot(thread.cwd)
  })
  const resolved = action.key === key ? companionCodexActionForHint(key, action.alias) : null
  return resolved ? {
    ...resolved,
    metadata: {
      displayName: typeof thread.name === 'string' && thread.name ? thread.name : '新 Codex 任务',
      projectKey: native.project.key,
      projectName: native.project.name,
      projectKind: native.project.kind === 'chats' ? 'chats' : 'project'
    }
  } : null
}

function resolveCompanionCodexOpenTarget(key, excludedAlias = '') {
  const privateTarget = companionCodexActionForKey(key, excludedAlias)
    || renewCompanionCodexAliasFromPrivateInventory(key)
  if (privateTarget && privateTarget.alias !== excludedAlias) return Promise.resolve(privateTarget)
  const existing = companionCodexOpenResolutionInFlight.get(key)
  if (existing) return existing
  const operation = Promise.resolve()
    .then(() => readCompanionCodexOpenTarget(key))
    .finally(() => {
      if (companionCodexOpenResolutionInFlight.get(key) === operation) {
        companionCodexOpenResolutionInFlight.delete(key)
      }
    })
  companionCodexOpenResolutionInFlight.set(key, operation)
  return operation
}

function companionOpenTargetUnavailable() {
  return { outcome: 'unavailable', errorCode: 'stale-target', message: '任务或打开位置已变化，请重试' }
}

function cacheCompanionCodexOpenTarget(key, threadId, sourceFingerprint = codexActivitySourceFingerprint) {
  if (codexRetiredThreadIds.has(threadId)) return
  const sourceEpoch = companionTaskKernel?.providerEpoch?.('codex')
  const existing = companionCodexOpenEntries.get(key)
  if (existing?.threadId !== threadId || existing.sourceFingerprint !== sourceFingerprint
    || existing.session !== codexInventoryMembershipGeneration || existing.providerEpoch !== sourceEpoch) {
    companionCodexOpenEntries.set(key, {
      threadId, sourceFingerprint,
      session: codexInventoryMembershipGeneration, providerEpoch: sourceEpoch
    })
  }
}

function companionCodexOpenEntryCurrent(key, entry) {
  return companionCodexOpenEntries.get(key) === entry && validCodexThreadId(entry?.threadId)
    && entry.sourceFingerprint === codexActivitySourceFingerprint && entry.session === codexInventoryMembershipGeneration
    && entry.providerEpoch === companionTaskKernel?.providerEpoch?.('codex') && !codexRetiredThreadIds.has(entry.threadId)
}

function queueCompanionCodexOpenTargetRecovery(key) {
  const domain = codexCausalDomain
  const fingerprint = codexActivitySourceFingerprint
  const membershipGeneration = codexInventoryMembershipGeneration
  const epoch = companionTaskKernel?.providerEpoch('codex')
  if (!fingerprint || epoch === undefined) return
  void Promise.resolve().then(() => {
    if (domain !== codexCausalDomain || fingerprint !== codexActivitySourceFingerprint || membershipGeneration !== codexInventoryMembershipGeneration
      || epoch !== companionTaskKernel?.providerEpoch('codex') || companionCodexOpenEntries.has(key)) return
    const match = companionCodexInventoryMatchV7(key)
    if (!match || match.known.inventoryMissingSince || !validCodexThreadId(match.threadId) || codexRetiredThreadIds.has(match.threadId)
      || codexThreadKey(match.threadId) !== key) return
    cacheCompanionCodexOpenTarget(key, match.threadId)
  })
}

function invalidateCompanionCodexSource(reason) {
  companionCodexVerifiedSnapshotCacheV7 = null
  resetCodexThreadSessionState()
  runtimeDiagnostics.record({ level: 'info', scope: 'task-recovery', event: 'codex-inventory-scope',
    outcome: 'invalidated', provider: 'codex', details: { reason } })
  companionTaskKernel?.invalidateProvider('codex')
  queueCompanionHostReconciliation('codex')
}

async function openCompanionCodexTarget(target, request) {
  const key = typeof target?.key === 'string' ? target.key : ''
  if (!/^[a-f0-9]{32}$/.test(key)) {
    return { outcome: 'failed', errorCode: 'invalid-target', message: '线程身份无效' }
  }
  if (request?.cacheOnly === true) {
    const entry = companionCodexOpenEntries.get(key)
    if (!companionCodexOpenEntryCurrent(key, entry)) {
      if (entry) companionCodexOpenEntries.delete(key)
      if (request.isCurrent?.() !== false) queueCompanionCodexOpenTargetRecovery(key)
      return companionOpenTargetUnavailable()
    }
    return dispatchCodexThreadOpen(entry, request, {
      key,
      current: () => companionCodexOpenEntryCurrent(key, entry)
    })
  }
  let resolved = companionCodexActionForHint(key, target.actionAlias)
  if (!resolved) {
    try { resolved = await resolveCompanionCodexOpenTarget(key, target.actionAlias) } catch {}
  }
  if (!resolved) return { outcome: 'failed', errorCode: 'target-missing', message: '未找到同一任务，未跳转到其它任务' }
  publishCompanionCodexAlias(key, resolved.alias, target, resolved.metadata)
  let result = await openCodexThread(resolved.alias, request)
  if (!['expired-alias', 'invalid-alias', 'stale-alias'].includes(result?.errorCode || '')) return result
  if (codexThreadActions.get(resolved.alias)?.key === key) codexThreadActions.delete(resolved.alias)
  let refreshed = null
  try { refreshed = await resolveCompanionCodexOpenTarget(key, resolved.alias) } catch {}
  if (!refreshed) return result
  publishCompanionCodexAlias(key, refreshed.alias, target, refreshed.metadata)
  result = await openCodexThread(refreshed.alias, request)
  return result
}

async function openCompanionClaudeTarget(target, request) {
  const exactAlias = typeof target?.key === 'string' && target.key.startsWith('claude:')
    ? target.key.slice('claude:'.length)
    : ''
  return claudeBridge
    ? claudeBridge.openTask(exactAlias || target.actionAlias, request)
    : claudeUnavailable('open')
}

async function openCompanionCursorTarget(target, request) {
  const exactAlias = typeof target?.key === 'string' && target.key.startsWith('cursor:')
    ? target.key.slice('cursor:'.length)
    : ''
  return cursorBridge
    ? cursorBridge.openTask(String(exactAlias || target.actionAlias || ''), request)
    : cursorUnavailable('open')
}

async function openCompanionOrcaTarget(target, request) {
  const exactAlias = typeof target?.key === 'string' && target.key.startsWith('orca:')
    ? target.key.slice('orca:'.length)
    : ''
  return orcaBridge
    ? orcaBridge.openTask(String(exactAlias || target.actionAlias || ''), request)
    : orcaUnavailable('open')
}

function codexPrivateThreadSettings(...values) {
  for (const value of values) {
    const source = codexRecord(value)
    const thread = codexRecord(source.thread)
    const model = [source.model, thread.model, source.modelId, thread.modelId]
      .find((candidate) => typeof candidate === 'string' && candidate.trim())
    if (!model) continue
    const effort = [
      source.reasoningEffort,
      source.reasoning_effort,
      thread.reasoningEffort,
      thread.reasoning_effort,
      source.model_reasoning_effort,
      thread.model_reasoning_effort
    ].find((candidate) => typeof candidate === 'string' && candidate.trim())
    return { model: model.trim().slice(0, 120), reasoningEffort: effort ? effort.trim().slice(0, 80) : null }
  }
  return { model: '', reasoningEffort: null }
}

function captureCodexCommandScope(threadId) {
  const session = codexThreadGoalGeneration
  const domain = codexCausalDomain
  return {
    current: () => session === codexThreadGoalGeneration && domain === codexCausalDomain,
    goalSequence: Number(codexThreadGoalCache.get(threadId)?.goalEvidenceSequence) || 0
  }
}

async function markCodexTaskTurnStarted(threadId, turnValue, target, previousTurnId, scope, implementingPlan = false) {
  if (!scope.current()) return
  let turn = sanitizeCodexTurnStatus(turnValue)
  if (turn?.id && turn.status === 'inProgress' && !turn.startedAt) {
    try {
      const latest = sanitizeCodexTurnStatusPage(await requestCodexRpc('thread/turns/list', {
        threadId, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded'
      }, CODEX_THREAD_TURN_STATUS_TIMEOUT_MS))
      if (latest?.id === turn.id) turn = latest
    } catch { /* One read can qualify the receipt. The native write already succeeded. */ }
  }
  if (!scope.current()) return
  const known = codexActivityInventory.get(threadId)
  const currentTask = companionTaskKernel?.getLatest?.().tasks?.find(task => task.key === target?.key)
  const bridge = codexEnsureDesktopBridge()
  const alreadyRunning = turn?.id && known?.lastTurnId === turn.id && known.lastTurnStatus === 'inProgress'
    && currentTask?.phase === 'running'
  if (!known || known.key !== target?.key || !currentTask
    || !alreadyRunning && (currentTask.revisionAt !== target.revisionAt || currentTask.phase !== target.phase)
    || currentTask.planLifecycleRevision !== target.planLifecycleRevision
    || implementingPlan && known.planLifecycleRevision > 0 && known.planLifecycleRevision !== target.planLifecycleRevision
    || !turn?.startedAt || turn.status !== 'inProgress'
    || known.lastTurnId && known.lastTurnId !== turn.id && known.lastTurnId !== previousTurnId
      && known.lastTurnStartedAt >= turn.startedAt
    || turn.startedAt < (known.lastTurnStartedAt || 0)
    || known.lastTurnId === turn.id && ['completed', 'interrupted', 'failed'].includes(known.lastTurnStatus)) {
    bridge?.scheduleLatestTurnRefresh(threadId)
    return
  }
  if (implementingPlan) {
    known.turnMode = 'default'
    known.connectorTurnMode = 'default'
    known.planReady = false
    known.planImplementationOnly = false
    known.connectorPlanReady = false
    known.connectorPlanImplementationOnly = false
    known.planLifecycleState = 'cleared'
    known.planClearReason = 'execution-start'
    known.planLifecycleRevision = Math.max(target.planLifecycleRevision + 1, turn.startedAt)
    known.connectorPlanLifecycleRevision = known.planLifecycleRevision
  }
  if (alreadyRunning) {
    if (implementingPlan) emitCodexActivityDelta([known], false, 'normal', [], { forcePrivateEvidence: true })
    return
  }
  if (!codexApplyStartedTurnNotification(bridge, known, threadId, turn)) {
    bridge?.scheduleLatestTurnRefresh(threadId)
  }
}

async function confirmCodexPlanExecutionStarted(threadId, beforeTurn, target, scope) {
  if (!scope.current()) return false
  try {
    const reread = sanitizeCodexTurnStatusPage(await requestCodexRpc('thread/turns/list', {
      threadId,
      limit: 1,
      sortDirection: 'desc',
      itemsView: 'notLoaded'
    }, CODEX_THREAD_TURN_STATUS_TIMEOUT_MS))
    const newTurn = reread?.id && reread.id !== beforeTurn?.id
      && reread.startedAt >= Number(beforeTurn?.startedAt || 0)
    if (!scope.current() || !newTurn || reread.status !== 'inProgress') return false
    codexDesktopTaskTurn?.confirmStarted(threadId)
    await markCodexTaskTurnStarted(threadId, reread, target, beforeTurn?.id, scope, true)
    return true
  } catch {
    return false
  }
}

let continueCompanionCodexTask = null
try {
  const { createCodexContinueTask } = require('./codex/continue-task.cjs')
  continueCompanionCodexTask = createCodexContinueTask({
    resolveTarget: async (target) => {
      if (!/^[a-f0-9]{32}$/.test(target?.key || '')) return null
      const resolved = companionCodexActionForHint(target.key, target.actionAlias)
        || await resolveCompanionCodexOpenTarget(target.key, target.actionAlias)
      if (!resolved || codexhostDiscovery?.isExternalThreadId?.(resolved.entry.threadId) === true) return null
      publishCompanionCodexAlias(target.key, resolved.alias, target, resolved.metadata)
      return { threadId: resolved.entry.threadId, alias: resolved.alias }
    },
    currentTask: (key) => companionTaskKernel?.getLatest?.().tasks?.find((task) => task.key === key),
    getKnown: (threadId) => codexActivityInventory.get(threadId),
    rpc: async (method, params) => {
      try { return await requestCodexRpc(method, params) } catch (error) {
        // App Server transport keeps JSON-RPC codes separate from its public error code.
        if (error?.rpcCode === -32601) throw Object.assign(new Error('method unavailable'), { code: -32601 })
        throw error
      }
    },
    open: (target) => companionOpenReadiness
      ? companionOpenReadiness.wrapOpen('codex', openCompanionCodexTarget)(target)
      : openCompanionCodexTarget(target),
    captureScope: captureCodexCommandScope,
    markStarted: (threadId, turn, target, previousTurnId, scope) => {
      if (!scope.current()) return
      codexDesktopTaskTurn?.confirmStarted(threadId)
      return markCodexTaskTurnStarted(threadId, turn, target, previousTurnId, scope)
    },
    canStartDesktop: (threadId) => codexDesktopTaskTurn?.canStart(threadId) === true,
    startDesktopTurn: (threadId, params) => codexDesktopTaskTurn.startTurn(threadId, params),
    markGoalActive: (threadId, goal, target, scope) => {
      if (!scope.current()) return
      const task = companionTaskKernel?.getLatest?.().tasks?.find(value => value.key === target.key)
      if (task?.revisionAt !== target.revisionAt || task.phase !== target.phase
        || task.planLifecycleRevision !== target.planLifecycleRevision || codexThreadGoalCache.get(threadId)?.explicitlyCleared) {
        void refreshCodexThreadGoal(threadId, { force: true, publish: true })
        return
      }
      const evidence = sanitizeCodexThreadGoal(goal)
      if (evidence) codexSetThreadGoalEvidence(threadId, evidence, { publish: true, requestBaselineSequence: scope.goalSequence })
    },
    sanitizeTurnPage: sanitizeCodexTurnStatusPage
  })
} catch { /* Missing module fails closed until the complete preload bundle is installed. */ }

async function executeCompanionCodexPlan(target, request = {}) {
  const key = typeof target?.key === 'string' ? target.key : ''
  if (!/^[a-f0-9]{32}$/.test(key)) {
    return { outcome: 'failed', errorCode: 'invalid-target', message: '线程身份无效' }
  }
  let resolved = companionCodexActionForHint(key, target.actionAlias)
  if (!resolved) {
    try { resolved = await resolveCompanionCodexOpenTarget(key, target.actionAlias) } catch {}
  }
  if (!resolved) {
    return { outcome: 'failed', errorCode: 'target-missing', message: '未找到同一任务，未执行其它任务' }
  }
  publishCompanionCodexAlias(key, resolved.alias, target, resolved.metadata)
  const threadId = resolved.entry.threadId
  const currentPlanTask = () => companionTaskKernel?.getLatest?.().tasks?.find((task) => task.key === target.key)
    || companionTaskKernel?.getPackage?.().tasks?.find((task) => task.key === target.key)
  const inputFlagsOnly = (flags) => Array.isArray(flags) && flags.length > 0
    && flags.every((flag) => flag === 'waitingOnUserInput')
  const rootPlanConfirmation = (task) => {
    const known = codexActivityInventory.get(threadId)
    const shadow = codexDesktopBridge?.shadows?.get(threadId)
    if (task?.key !== key || task.phase !== 'waiting-input' || task.planImplementation !== true
      || !Number.isSafeInteger(target.planLifecycleRevision) || target.planLifecycleRevision <= 0
      || task.planLifecycleRevision !== target.planLifecycleRevision
      || known?.key !== key
      || Number(known.planLifecycleRevision) > 0 && known.planLifecycleRevision !== target.planLifecycleRevision
      || known.planImplementationOnly !== true || !inputFlagsOnly(known.activeFlags)
      || shadow?.sideConversation === true || shadow?.requestSetComplete !== true
      || shadow.nativeTurnSubmissions?.some((terminal) => terminal !== true)) return null
    const rootBranch = codexPrivateBranchEvidence(threadId, known)?.branches
      ?.find((branch) => branch.branchKind === 'main')
    if (rootBranch?.status !== 'active' || rootBranch.planImplementationOnly !== true
      || !inputFlagsOnly(rootBranch.activeFlags)
      || (shadow.runtime?.activeFlags || []).some((flag) => flag !== 'waitingOnUserInput')) return null
    const observation = codexBranchObservationV7(rootBranch)
    if (observation.interactionKind !== 'plan-implementation' || observation.planActionable !== true
      || !observation.candidates.some((candidate) => candidate.exact === true && candidate.kind === 'turn-completed')) return null
    const rootTurn = shadow.asyncTurns?.at(-1) || shadow.currentCanonicalTurn
    const turnRef = rootTurn?.turnRef || ''
    const startedAt = Number(rootTurn?.startedAt) || 0
    if (startedAt > target.planLifecycleRevision) return null
    const requests = [...(shadow.requests || []), ...codexDesktopOpenPlanItemRequests(shadow)].filter((request) => (
      !['resolved', 'cancelled', 'execution-started'].includes(request.interactionState)
      && codexWaitingEvidenceVisible(shadow.waitingState, codexDesktopRequestFlag(request), request.observedSequence)
    ))
    if (requests.length !== 1 || requests.some((request) => (
      !codexDesktopIsPlanImplementationRequest(request)
      || codexDesktopRequestFlag(request) !== 'waitingOnUserInput'
      || request.planTurnRef && turnRef && request.planTurnRef !== turnRef
      || request.planMemberRef && request.planMemberRef !== codexDesktopRequestCorrelation({ id: threadId })
      || !/^[a-f0-9]{16,64}$/i.test(request.interactionRef || '')
      || !Number.isSafeInteger(request.observedSequence) || request.observedSequence <= 0
      || request.identityExact !== true && !(Number.isSafeInteger(shadow.requestSetRevision) && shadow.requestSetRevision > 0)
      || request.startedAt > 0 && request.startedAt < startedAt
    ))) return null
    const confirmationTurnRef = turnRef || requests[0].planTurnRef || ''
    return {
      turnRef: confirmationTurnRef,
      startedAt,
      signature: JSON.stringify([confirmationTurnRef, startedAt,
        requests.map((request) => [request.interactionRef, request.observedSequence,
          request.type, request.method, request.startedAt || 0,
          request.identityExact === true ? 0 : shadow.requestSetRevision]).sort()])
    }
  }
  const scope = captureCodexCommandScope(threadId)
  const initialTask = currentPlanTask()
  const expectedConfirmation = rootPlanConfirmation(initialTask)
  const samePlanConfirmation = (task) => {
    const confirmation = rootPlanConfirmation(task)
    return expectedConfirmation && confirmation?.signature === expectedConfirmation.signature ? confirmation : null
  }
  const planTaskAllowed = (task) => task?.planReady === true
    && task.planLifecycleRevision === target.planLifecycleRevision
    && task.capabilities?.executePlan === true
    && ((!task.topology?.attentionCount && !task.topology?.liveCount)
      || task.topology?.attentionCount === 1 && task.topology?.liveCount === 1 && Boolean(samePlanConfirmation(task)))
    && (isSettledTaskPhase(task.phase) || task.phase === 'waiting-input')
  if (!planTaskAllowed(initialTask)) {
    return { outcome: 'failed', errorCode: 'state-changed', message: 'Plan 生命周期已变化，未启动执行' }
  }
  const expectedRevision = initialTask.revisionAt
  const activityBlockReason = (thread, turn, task) => {
    const known = codexActivityInventory.get(threadId)
    if (!scope.current() || !known || known.key !== key) return 'target-changed'
    if (!planTaskAllowed(task)) return 'plan-changed'
    if (task.revisionAt !== expectedRevision) return 'revision-changed'
    const branches = codexPrivateBranchEvidence(threadId, known)?.branches || []
    if (branches.some((branch) => branch.branchKind === 'side' && (
      branch.status === 'active' || branch.activeFlags?.length > 0
      || branch.lastTurnStatus === 'inProgress' || branch.submissionPending === true || branch.goalStatus === 'active'
      || branch.goalFreshness === 'verifying' && branch.goalSource !== 'unobserved'
    ))) return 'side-active'
    const confirmation = samePlanConfirmation(task)
    const samePlanTurn = Boolean(confirmation && turn?.id
      && (!confirmation.turnRef || codexDesktopRequestCorrelation({ id: turn.id }) === confirmation.turnRef)
      && (confirmation.turnRef || confirmation.startedAt > 0 && turn.startedAt === confirmation.startedAt)
      && (turn.status === 'completed' || turn.status === 'inProgress'
        && Boolean(confirmation.turnRef || confirmation.startedAt)))
    if (expectedConfirmation && !samePlanTurn) return 'confirmation-turn-changed'
    const rootBranch = branches.find((branch) => branch.branchKind === 'main')
    const knownFlags = known.activeFlags || []
    const nativeFlags = thread?.status?.activeFlags || []
    const rootFlags = rootBranch?.activeFlags || []
    const flags = [...knownFlags, ...nativeFlags, ...rootFlags]
    if (turn?.status === 'inProgress' && !(samePlanTurn && inputFlagsOnly(nativeFlags))) return 'turn-active'
    if (flags.length > 0 && !(samePlanTurn && inputFlagsOnly(flags))) return 'other-request'
    if (known.status === 'active' && !(samePlanTurn && inputFlagsOnly(knownFlags))) return 'inventory-active'
    if (thread?.status?.type === 'active' && !(samePlanTurn && inputFlagsOnly(nativeFlags))) return 'native-active'
    if (rootBranch?.status === 'active' && !(samePlanTurn && rootBranch.planImplementationOnly === true
      && inputFlagsOnly(rootFlags))) return 'root-active'
    return ''
  }

  let stage = 'preflight'
  let beforeTurn = null
  const stateChanged = (reason) => {
    const messages = {
      'target-changed': '目标线程身份已变化，未启动执行',
      'plan-changed': 'Plan 版本或实施确认已变化，未启动执行',
      'revision-changed': '任务版本已更新，请核对当前 Plan 后再实施',
      'side-active': '子任务仍有活动、提交或待核验证据，未启动执行',
      'confirmation-turn-changed': '实施确认与当前轮次身份不一致，未启动执行',
      'turn-active': '当前轮次仍在运行，未启动执行',
      'other-request': '目标线程存在实施确认之外的待决请求，未启动执行',
      'inventory-active': '任务活动状态尚未收敛为同一实施确认，未启动执行',
      'native-active': '原生线程仍有其它活动，未启动执行',
      'root-active': '主任务仍有实施确认之外的活动，未启动执行',
      'turn-unavailable': '未能读取当前轮次，未启动执行',
      'newer-turn': 'Plan 生成后已有新轮次，未启动执行',
      'resume-turn-changed': '恢复期间当前轮次已变化，未启动执行'
    }
    runtimeDiagnostics.record({
      level: 'info', scope: 'task-action', event: 'plan-execution-gate', outcome: 'blocked',
      provider: 'codex', taskRef: companionDiagnosticTaskRef('codex', key),
      operationId: request.operationId, details: { stage, gate: reason }
    })
    return { outcome: 'failed', errorCode: 'state-changed', message: messages[reason] || '任务状态已变化，未启动执行' }
  }
  try {
    const capabilityPromise = inspectCodexNativePlanExecutionCapability()
    const [threadResult, turnPage] = await Promise.all([
      requestCodexRpc('thread/read', { threadId, includeTurns: false }),
      requestCodexRpc('thread/turns/list', {
        threadId,
        limit: 1,
        sortDirection: 'desc',
        itemsView: 'notLoaded'
      }, CODEX_THREAD_TURN_STATUS_TIMEOUT_MS)
    ])
    const thread = codexRecord(codexRecord(threadResult).thread)
    beforeTurn = sanitizeCodexTurnStatusPage(turnPage)
    if (thread.id !== threadId) return stateChanged('target-changed')
    if (!beforeTurn) return stateChanged('turn-unavailable')
    const beforeBlockReason = activityBlockReason(thread, beforeTurn, currentPlanTask())
    if (beforeBlockReason) return stateChanged(beforeBlockReason)
    if (beforeTurn.startedAt > target.planLifecycleRevision) return stateChanged('newer-turn')
    const capability = await capabilityPromise
    if (capability.available !== true) {
      return { outcome: 'failed', errorCode: 'default-mode-unavailable', message: '未确认 Codex 支持切换执行模式，未发送实施指令' }
    }

    stage = 'open'
    const opened = await openCompanionCodexTarget({ ...target, actionAlias: resolved.alias })
    if (!opened || !['opened', 'dispatched'].includes(opened.outcome)) {
      return { outcome: 'failed', errorCode: opened?.errorCode || 'open-failed', message: opened?.message || '原 Codex 对话未能打开，未发送执行指令' }
    }

    const useDesktopOwner = codexDesktopTaskTurn?.canStart(threadId) === true
    stage = useDesktopOwner ? 'desktop-preflight' : 'resume'
    runtimeDiagnostics.record({
      level: 'info', scope: 'task-action', event: 'plan-execution-route', outcome: 'selected',
      provider: 'codex', taskRef: companionDiagnosticTaskRef('codex', key),
      operationId: request.operationId, details: { route: useDesktopOwner ? 'desktop-owner' : 'app-server' }
    })
    const resumed = codexRecord(await requestCodexRpc(useDesktopOwner ? 'thread/read' : 'thread/resume', {
      threadId,
      ...(useDesktopOwner ? { includeTurns: false } : { excludeTurns: true })
    }))
    const latestTurn = sanitizeCodexTurnStatusPage(await requestCodexRpc('thread/turns/list', {
      threadId, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded'
    }, CODEX_THREAD_TURN_STATUS_TIMEOUT_MS))
    const latestTask = currentPlanTask()
    if (resumed.thread?.id !== threadId) return stateChanged('target-changed')
    if (!latestTurn) return stateChanged('turn-unavailable')
    if (latestTurn.id !== beforeTurn.id || latestTurn.status !== beforeTurn.status
      || latestTurn.startedAt !== beforeTurn.startedAt) return stateChanged('resume-turn-changed')
    const latestBlockReason = activityBlockReason(resumed.thread, latestTurn, latestTask)
    if (latestBlockReason) return stateChanged(latestBlockReason)
    const settings = useDesktopOwner
      ? codexRecord(codexDesktopBridge?.shadows.get(threadId)?.executionSettings)
      : codexPrivateThreadSettings(resumed, threadResult)
    if (!settings.model) {
      return { outcome: 'failed', errorCode: 'execution-settings-unavailable', message: '未取得原任务模型及思考强度，无法保留原设置切换执行模式，未发送实施指令' }
    }

    stage = 'turn-start'
    const turnStartParams = {
      threadId,
      input: [{ type: 'text', text: EXECUTE_PLAN_PROMPT_V1 }],
      collaborationMode: {
        mode: 'default',
        settings: {
          model: settings.model,
          reasoning_effort: settings.reasoningEffort,
          developer_instructions: null
        }
      }
    }
    const started = codexRecord(await (useDesktopOwner
      ? codexDesktopTaskTurn.startTurn(threadId, turnStartParams)
      : requestCodexRpc('turn/start', turnStartParams)))
    const turn = codexRecord(started.turn)
    if (typeof turn.id !== 'string' || !turn.id || turn.id === beforeTurn.id || turn.status !== 'inProgress') {
      if (await confirmCodexPlanExecutionStarted(threadId, beforeTurn, target, scope)) {
        return { outcome: 'executed', operationId: request.operationId, message: '已通过定向复读确认 Plan 正在执行' }
      }
      return { outcome: 'indeterminate', errorCode: 'turn-start-invalid', message: 'Codex 未返回可确认的新 Turn；未自动重发' }
    }
    await markCodexTaskTurnStarted(threadId, turn, target, beforeTurn.id, scope, true)
    return {
      outcome: 'executed',
      operationId: request.operationId,
      message: '已按原 Plan 启动执行'
    }
  } catch (error) {
    const code = typeof codexRecord(error).code === 'string' ? codexRecord(error).code : 'execute-failed'
    if (stage === 'resume' && error?.rpcReason === 'thread-already-active') {
      return { outcome: 'failed', errorCode: 'resume-thread-already-active', message: '原线程已由 Codex 持有，独立执行进程无法恢复；尚未发送实施指令' }
    }
    if (error?.rpcReason === 'model-provider-mismatch') {
      return { outcome: 'failed', errorCode: `${stage}-model-provider-mismatch`, message: '执行进程与原任务的模型提供方不一致，未启动执行' }
    }
    if (['desktop-owner-unavailable', 'desktop-send-failed', 'desktop-turn-rejected'].includes(code)) {
      return { outcome: 'failed', errorCode: code, message: '桌面原会话未接收实施请求，未改用其它通路重发' }
    }
    if (code !== 'timeout' && code !== 'process-exited' && error?.indeterminate !== true) {
      return { outcome: 'failed', errorCode: `${stage}-${code}`.slice(0, 80), message: `Plan 执行在 ${stage} 阶段失败` }
    }
    if (stage === 'turn-start' && await confirmCodexPlanExecutionStarted(threadId, beforeTurn, target, scope)) {
      return { outcome: 'executed', operationId: request.operationId, message: '已通过定向复读确认 Plan 正在执行' }
    }
    return { outcome: stage === 'turn-start' ? 'indeterminate' : 'failed', errorCode: `${stage}-indeterminate`, message: '执行结果未能确认；未自动重发，可核验状态后重新确认' }
  }
}

function companionTaskConfiguration() {
  const state = codexRecord(readState())
  const appSettings = codexRecord(state.settings)
  const featureConfigs = Array.isArray(appSettings.featureConfigs) ? appSettings.featureConfigs : []
  const feature = featureConfigs.map(codexRecord).find((item) => item.id === 'codex')
  const settings = codexRecord(codexRecord(state.codex).settings)
  const providerSource = codexRecord(settings.providers)
  return {
    enabled: feature?.enabled !== false && settings.conversationInboxEnabled !== false,
    dynamicTaskWindowHours: Number.isFinite(settings.dynamicTaskWindowHours)
      ? Math.max(1, Math.min(24 * 30, Math.trunc(settings.dynamicTaskWindowHours)))
      : 168,
    providers: {
      codex: providerSource.codex === undefined ? true : providerSource.codex === true,
      claude: providerSource.claude === true,
      cursor: providerSource.cursor === true,
      orca: providerSource.orca === true
    }
  }
}

function companionPersistedTaskState() {
  const codex = codexRecord(codexRecord(readState()).codex)
  const aliases = new Map(
    (Array.isArray(codex.taskAliases) ? codex.taskAliases : [])
      .map(codexRecord)
      .filter((entry) => typeof entry.key === 'string' && typeof entry.alias === 'string' && entry.alias.trim())
      .map((entry) => [entry.key, entry.alias.trim().slice(0, 120)])
  )
  const taskPins = (Array.isArray(codex.localPins) ? codex.localPins : [])
      .map(codexRecord)
      .filter((pin) => pin.kind === 'task' && typeof pin.key === 'string')
  const pins = new Set(taskPins.map((pin) => pin.key))
  const pinOrder = new Map(taskPins.map((pin, index) => [pin.key, index]))
  const manualPhases = new Map(
    (Array.isArray(codex.manualPhases) ? codex.manualPhases : [])
      .map(codexRecord)
      .filter((entry) => typeof entry.key === 'string' && isManualTaskPhase(entry.phase)
        && Number.isFinite(entry.setAt) && entry.setAt > 0)
      .map((entry) => [entry.key, { phase: entry.phase, setAt: entry.setAt }])
  )
  const receipts = new Map(
    (Array.isArray(codex.receipts) ? codex.receipts : [])
      .map(codexRecord)
      .filter((receipt) => typeof receipt.key === 'string')
      .map((receipt) => [receipt.key, receipt])
  )
  const collapsed = new Set(
    (Array.isArray(codex.collapsedTaskKeys) ? codex.collapsedTaskKeys : [])
      .filter((key) => typeof key === 'string' && key)
  )
  return { aliases, pins, pinOrder, receipts, collapsed, manualPhases }
}

/** Derived from the bound vocabulary so the entry adds no second phase list. */
function isManualTaskPhase(phase) {
  return phase !== 'unknown' && typeof isKnownTaskPhase === 'function' && isKnownTaskPhase(phase)
}

function persistCompanionPreference(input = {}) {
  const command = typeof input.command === 'string' ? input.command : ''
  const key = typeof input.key === 'string' && input.key.length <= 256 ? input.key : ''
  if (!key || (command !== 'set-alias' && command !== 'set-collapse' && command !== 'set-manual-phase')) return false
  const state = readState()
  if (!state || typeof state !== 'object') return false
  const codex = codexRecord(state.codex)
  const nextCodex = { ...codex }
  if (command === 'set-alias') {
    const alias = typeof input.payload?.alias === 'string' ? input.payload.alias.trim().slice(0, 120) : ''
    const entries = (Array.isArray(codex.taskAliases) ? codex.taskAliases : [])
      .map(codexRecord)
      .filter((entry) => typeof entry.key === 'string' && entry.key !== key
        && typeof entry.alias === 'string' && entry.alias.trim())
      .map((entry) => ({ key: entry.key, alias: entry.alias.trim().slice(0, 120) }))
    nextCodex.taskAliases = [...entries, ...(alias ? [{ key, alias }] : [])].slice(-500)
  } else if (command === 'set-manual-phase') {
    // An empty/invalid phase is the retire signal, so one command covers both
    // setting the stand-in and clearing it once real evidence arrives.
    const phase = isManualTaskPhase(input.payload?.phase) ? input.payload.phase : ''
    const entries = (Array.isArray(codex.manualPhases) ? codex.manualPhases : [])
      .map(codexRecord)
      .filter((entry) => typeof entry.key === 'string' && entry.key !== key && isManualTaskPhase(entry.phase)
        && Number.isFinite(entry.setAt) && entry.setAt > 0)
      .map((entry) => ({ key: entry.key, phase: entry.phase, setAt: entry.setAt }))
    nextCodex.manualPhases = [...entries, ...(phase ? [{ key, phase, setAt: Date.now() }] : [])].slice(-500)
  } else {
    const collapsed = new Set((Array.isArray(codex.collapsedTaskKeys) ? codex.collapsedTaskKeys : [])
      .filter((value) => typeof value === 'string' && value))
    if (input.payload?.collapsed === true) collapsed.add(key)
    else collapsed.delete(key)
    nextCodex.collapsedTaskKeys = [...collapsed].slice(-500)
  }
  return writeState({ ...state, codex: nextCodex, updatedAt: Date.now() })
}

function migrateHiddenCompanionPlan(input = {}) {
  const key = typeof input.key === 'string' ? input.key : ''
  if (!key) return false
  const state = readState()
  const source = codexRecord(state)
  const codex = codexRecord(source.codex)
  if (!Array.isArray(codex.receipts)) return true
  const receipts = codex.receipts.filter((value) => codexRecord(value).key !== key)
  if (receipts.length === codex.receipts.length) return true
  return writeState({ ...source, codex: { ...codex, receipts } })
}

function companionPrivateChildKey(provider, parentKey, childId) {
  return `${provider}-child:${crypto.createHash('sha256')
    .update(String(provider))
    .update('\0')
    .update(String(parentKey))
    .update('\0')
    .update(String(childId))
    .digest('hex')
    .slice(0, 32)}`
}

function companionCausalKey(provider, taskKey, identity) {
  if (typeof identity !== 'string' && !Number.isFinite(Number(identity))) return ''
  const value = String(identity || '')
  if (!value) return ''
  return crypto.createHash('sha256')
    .update('companion-causal-v1')
    .update('\0')
    .update(String(provider || 'unknown'))
    .update('\0')
    .update(String(taskKey || ''))
    .update('\0')
    .update(value)
    .digest('hex')
    .slice(0, 32)
}

function companionDiagnosticTaskRef(provider, taskRef) {
  if (typeof taskRef !== 'string' || !taskRef) return ''
  const digest = crypto.createHash('sha256')
    .update(COMPANION_DIAGNOSTIC_TASK_SALT)
    .update(String(provider || 'unknown'))
    .update(taskRef)
    .digest('hex')
    .slice(0, 16)
  return `h:${digest}`
}

function recordCodexTaskSync(parentThreadId, stage, details, memberThreadId = parentThreadId) {
  if (!validCodexThreadId(parentThreadId)) return
  const taskRef = companionDiagnosticTaskRef('codex', codexThreadKey(parentThreadId))
  const memberRef = memberThreadId !== parentThreadId && validCodexThreadId(memberThreadId)
    ? companionDiagnosticTaskRef('codex', `codex-child:${codexPrivateBranchRef(parentThreadId, memberThreadId)}`) : ''
  codexRuntimeDiagnostics?.syncStage?.(taskRef, stage, { ...details, memberRef })
}

function recordCodexHotUpdateEvidence(reason, parentThreadId, threadId, turnRef, connection, observedAt, request) {
  if (!companionTaskStateBridge?.isWatching?.() || !validCodexThreadId(parentThreadId) || !validCodexThreadId(threadId) || !turnRef) return
  const rootKey = codexThreadKey(parentThreadId)
  const key = threadId === parentThreadId ? rootKey : `codex-child:${codexPrivateBranchRef(parentThreadId, threadId)}`
  const taskRef = companionDiagnosticTaskRef('codex', rootKey)
  noteCodexInventorySample(reason, 'sampled', {
    segment: 'targeted', segmentIndex: 0, segmentCount: 1, coverage: 'unknown',
    readCount: 1, totalCount: 1, truncated: false, emittedAt: observedAt, taskRef,
    members: [{ taskRef, memberRef: companionDiagnosticTaskRef('codex', key), ...connection, ...request,
      turnRef: companionDiagnosticTaskRef('codex', `turn:${companionCausalKey('codex', key, turnRef)}`) }]
  })
}

function recordCodexStreamSync(threadId, shadow, outcome, receivedAt, bridge, previous) {
  const parentThreadId = shadow.sideConversation ? shadow.parentThreadId : threadId
  const turn = shadow.currentCanonicalTurn
  const terminalOnly = outcome === 'request-resolution'
  if (!terminalOnly) recordCodexTaskSync(parentThreadId, 'stream-received', {
    outcome, receivedAt, reason: shadow.requestCoverageReason, streamRevision: shadow.revision, phase: shadow.currentCanonicalTurn?.status,
    turnStartedAt: codexTimestampMs(shadow.currentCanonicalTurn?.startedAt)
  }, threadId)
  if (!companionTaskStateBridge?.isWatching?.()) return
  const connection = codexHotUpdateConnectionEvidence(bridge, threadId, shadow)
  if (connection?.connectionMode !== 'normal') return
  const edges = codexDesktopRequestProjection?.codexDesktopSampleRequestEdges(bridge, threadId, shadow, previous, terminalOnly) || []
  for (const { turnRef, ...request } of edges) recordCodexHotUpdateEvidence('stream-evidence', parentThreadId, threadId, turnRef, connection, receivedAt, request)
  if (terminalOnly || !turn?.turnRef) return
  if (previous?.currentCanonicalTurn?.turnRef === turn.turnRef && previous.currentCanonicalTurn.status === turn.status
    && previous.hasUnreadTurn === shadow.hasUnreadTurn
    && previous.runtime?.type === shadow.runtime?.type
    && (previous.runtime?.activeFlags || []).join(',') === (shadow.runtime?.activeFlags || []).join(',')
    && previous.requestSetRevision === shadow.requestSetRevision) return
  recordCodexHotUpdateEvidence('stream-evidence', parentThreadId, threadId, turn.turnRef, connection, receivedAt)
}

function recordCompanionDiagnosticEvent(event) {
  const source = codexRecord(event)
  const taskRef = /^h:[0-9a-f]{16}$/.test(source.taskRef)
    ? source.taskRef : companionDiagnosticTaskRef(source.provider, source.taskRef)
  const mainPresentation = source.event === 'main-task-presented' || source.event === 'main-task-package-ack'
  const diagnostic = {
    ...source,
    level: source.level,
    ...(source.taskRef ? { taskRef } : {}),
    ...(mainPresentation ? {
      details: {
        ...source.details, windowGeneration: mainRuntimeWindowGeneration,
        hostAssetId: runtimeIdentityArtifact?.hostAssetId, rendererAssetId: runtimeIdentityArtifact?.rendererAssetId,
        builtAt: runtimeIdentityArtifact?.builtAt
      }
    } : {})
  }
  companionTaskStateBridge?.recordReceipt(diagnostic, taskRef)
  return runtimeDiagnostics.record(diagnostic)
}

function recordCompanionStateDecision(provider, key, decision, evidence, previous = null, next = null, generation = 0, packageRevision = 0) {
  runtimeDiagnostics.record({
    level: 'info',
    scope: 'task-push',
    // This is the Evidence Adapter's bounded proposal. Only the provider-level
    // event emitted after Kernel publication may say accepted/superseded.
    event: 'state-proposal',
    outcome: 'proposed',
    provider,
    phase: decision.phase,
    reason: decision.reason,
    evidence: evidence || 'none',
    taskRef: companionDiagnosticTaskRef(provider, key),
    ...(previous?.phase ? { beforePhase: previous.phase } : {}),
    ...(next?.phase || decision.phase ? { afterPhase: next?.phase || decision.phase } : {}),
    ...(typeof previous?.unread === 'boolean' ? { beforeUnread: previous.unread } : {}),
    ...(typeof next?.unread === 'boolean' ? { afterUnread: next.unread } : {}),
    turnStartedAt: Number(next?.turnStartedAt || decision.details?.lastTurnStartedAt) || 0,
    statusEnteredAt: Number(next?.statusEnteredAt) || 0,
    terminalAt: Number(next?.terminalAt || decision.details?.lastTurnCompletedAt) || 0,
    observationGeneration: Number(generation || next?.observationGeneration) || 0,
    semanticRevision: Number(next?.semanticRevision || previous?.semanticRevision) || 0,
    packageRevision: Number(packageRevision) || 0,
    cache: 'process-package',
    details: decision.details
  })
}

function recordCompanionProbeGate(event, outcome, details = {}) {
  runtimeDiagnostics.record({
    level: 'debug',
    scope: 'task-probe',
    event,
    outcome,
    details
  })
}

function companionEvidenceSequenceV7(...values) {
  return Math.max(0, ...values.flat().map((value) => {
    const numeric = Math.trunc(Number(value))
    return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0
  }))
}

function companionSyntheticInteractionRefV7(input = {}) {
  const source = codexRecord(input)
  return crypto.createHash('sha256')
    .update('companion-interaction-v7')
    .update('\0')
    .update(String(source.provider || 'unknown'))
    .update('\0')
    .update(String(source.taskKey || ''))
    .update('\0')
    .update(String(source.branchRef || 'root'))
    .update('\0')
    .update(String(source.kind || 'user-input'))
    .update('\0')
    .update(String(source.turnEpoch || 0))
    .update('\0')
    .update(String(source.sequence || 0))
    .digest('hex')
    .slice(0, 32)
}

function companionSyntheticInteractionBundleV7(input = {}) {
  const source = codexRecord(input)
  const sequence = companionEvidenceSequenceV7(source.sequence)
  const requestSetRevision = companionEvidenceSequenceV7(source.requestSetRevision, sequence)
  if (!requestSetRevision || typeof source.taskKey !== 'string' || !source.taskKey) {
    return { interactions: [], interactionSets: [] }
  }
  const interaction = source.kind
    ? createCompanionInteractionEvidenceV7({
        provider: source.provider,
        taskKey: source.taskKey,
        branchRef: source.branchRef || 'root',
        interactionRef: companionSyntheticInteractionRefV7({ ...source, sequence }),
        kind: source.kind,
        state: source.state || 'opened',
        sequence,
        turnEpoch: companionEvidenceSequenceV7(source.turnEpoch),
        requestSetRevision,
        authority: source.authority || 'provider-live',
        exact: source.exact === true
      })
    : null
  const interactionSet = source.complete === false
    ? null
    : createCompanionInteractionSetV7({
        provider: source.provider,
        taskKey: source.taskKey,
        requestSetRevision,
        complete: true
      })
  return {
    interactions: interaction ? [interaction] : [],
    interactionSets: interactionSet ? [interactionSet] : []
  }
}

function companionProjectLeafName(value) {
  if (typeof value !== 'string' || !value.trim()) return ''
  const trimmed = value.trim().replace(/[\\/]+$/, '')
  const segments = trimmed.split(/[\\/]/).filter(Boolean)
  const last = segments.at(-1) || ''
  if (!last || last === '.' || last === '..' || /^[0-9a-f]{32}$/i.test(last)) return ''
  return last.slice(0, 240)
}

function companionProviderProjectFields(source = {}) {
  const record = codexRecord(source)
  const projectKey = typeof record.projectKey === 'string' ? record.projectKey.trim() : ''
  const named = typeof record.projectName === 'string' ? record.projectName.trim() : ''
  const projectName = named || companionProjectLeafName(record.originCwd || record.cwd)
  if (!projectKey && !projectName) return {}
  return {
    ...(projectKey ? { projectKey: projectKey.slice(0, 256) } : {}),
    ...(projectName ? { projectName: projectName.slice(0, 240), projectKind: 'project' } : {})
  }
}

function companionProviderMetadataV7(input = {}) {
  const source = codexRecord(input)
  const revisionAt = companionEvidenceSequenceV7(source.revisionAt, 1)
  return {
    kind: source.kind,
    actionAlias: typeof source.actionAlias === 'string' ? source.actionAlias : '',
    capabilityToken: typeof source.capabilityToken === 'string' ? source.capabilityToken : source.actionAlias || '',
    revisionAt,
    membershipRevision: companionEvidenceSequenceV7(source.membershipRevision, revisionAt),
    visibilityRevision: companionEvidenceSequenceV7(source.visibilityRevision, revisionAt),
    metadataRevision: companionEvidenceSequenceV7(source.metadataRevision, revisionAt),
    lastQuestionAt: companionEvidenceSequenceV7(source.lastQuestionAt),
    createdAt: companionEvidenceSequenceV7(source.createdAt),
    displayOrder: companionEvidenceSequenceV7(source.displayOrder),
    cycleOrder: companionEvidenceSequenceV7(source.cycleOrder),
    attentionOrder: companionEvidenceSequenceV7(source.attentionOrder),
    hidden: source.hidden === true,
    paused: false,
    turnMode: source.turnMode === 'plan' || source.turnMode === 'default' ? source.turnMode : 'unknown',
    idleConfirmed: source.idleConfirmed === true,
    localPin: source.localPin === true,
    ...(typeof source.codexNativePin === 'boolean' ? { codexNativePin: source.codexNativePin } : {}),
    providerPin: source.providerPin === true ? true : source.providerPin === false ? false : null,
    providerPinOrder: companionEvidenceSequenceV7(source.providerPinOrder),
    providerPinAuthority: typeof source.providerPinAuthority === 'string' ? source.providerPinAuthority : '',
    manualPhase: isManualTaskPhase(source.manualPhase) ? source.manualPhase : '',
    manualPhaseSetAt: companionEvidenceSequenceV7(source.manualPhaseSetAt),
    dynamicEligible: source.dynamicEligible === true,
    ...(typeof source.displayName === 'string' ? { displayName: source.displayName.slice(0, 240) } : {}),
    ...(typeof source.originalTitle === 'string' ? { originalTitle: source.originalTitle.slice(0, 240) } : {}),
    alias: typeof source.alias === 'string' ? source.alias.slice(0, 120) : '',
    ...(typeof source.projectKey === 'string' ? { projectKey: source.projectKey.slice(0, 256) } : {}),
    ...(typeof source.projectName === 'string' ? { projectName: source.projectName.slice(0, 240) } : {}),
    ...(source.projectKind === 'project' || source.projectKind === 'chats' ? { projectKind: source.projectKind } : {}),
    ...(source.archiveRequest && typeof source.archiveRequest === 'object' ? { archiveRequest: source.archiveRequest } : {}),
    ...(source.requestCoverageRevision > 0 ? { requestCoverageIncomplete: source.requestCoverageIncomplete === true,
      requestCoverageRevision: source.requestCoverageRevision } : {}),
    ...(source.topologyComplete === true ? { topologyComplete: true } : {})
  }
}

function companionUnknownObservationV7(input = {}) {
  const source = codexRecord(input)
  return {
    kind: 'unknown',
    exact: false,
    candidates: [{
      kind: 'unknown',
      exact: false,
      sequence: companionEvidenceSequenceV7(source.activitySequence),
      observedAt: companionEvidenceSequenceV7(source.observedAt),
      statusEnteredAt: 0,
      turnStartedAt: 0,
      terminalAt: 0
    }],
    sequence: companionEvidenceSequenceV7(source.activitySequence),
    statusEnteredAt: 0,
    turnStartedAt: 0,
    terminalAt: 0,
    unreadKnown: source.unreadKnown === true,
    unread: source.unreadKnown === true && source.unread === true,
    unreadSequence: companionEvidenceSequenceV7(source.unreadSequence),
    interactionKind: '',
    interactionSequence: 0,
    planState: source.planState || 'unknown',
    planSequence: companionEvidenceSequenceV7(source.planSequence),
    planActionable: source.planActionable === true,
    planReason: source.planReason || ''
  }
}

function companionCodexInventoryMatchV7(key) {
  if (typeof key !== 'string' || !key) return null
  const threadId = codexActivityThreadIds.get(key)
  const known = codexActivityInventory.get(threadId)
  return known?.key === key ? { threadId, known } : null
}

/** The completed-unread badge oscillated because two evidence builders kept
 * publishing different root unread values for the same tasks. Logging only
 * per-key transitions of that value names both sides of the tug-of-war. */
const codexRootUnreadEvidenceLines = new Map()
function noteCodexRootUnreadEvidence(key, details) {
  const line = JSON.stringify(details)
  if (codexRootUnreadEvidenceLines.get(key) === line) return
  codexRootUnreadEvidenceLines.set(key, line)
  runtimeDiagnostics.record({
    level: 'info',
    scope: 'task-evidence',
    event: 'root-unread-evidence',
    outcome: details.observationUnread ? 'unread' : details.observationKnown ? 'read' : 'unknown',
    provider: 'codex',
    taskRef: key,
    details
  })
}

function companionCodexFallbackBranchV7(threadValue) {
  const thread = codexRecord(threadValue)
  return {
    ref: 'root',
    branchKind: 'main',
    topologyExact: true,
    unreadKnown: thread.unreadAuthority !== 'unavailable' && typeof thread.hasUnreadTurn === 'boolean',
    hasUnreadTurn: thread.hasUnreadTurn === true,
    status: thread.status,
    groupActivityConfirmed: thread.groupActivityConfirmed === true,
    connectorOnly: thread.connectorOnly === true,
    statusAuthority: thread.statusAuthority,
    activityEvidence: thread.activityEvidence,
    activeFlags: Array.isArray(thread.activeFlags) ? thread.activeFlags : [],
    planImplementationOnly: thread.planImplementationOnly === true,
    planReady: thread.planReady === true || thread.planImplementationOnly === true,
    planLifecycleState: thread.planLifecycleState,
    planLifecycleRevision: Number(thread.planLifecycleRevision) || 0,
    planClearReason: thread.planClearReason,
    goalStatus: thread.goalStatus,
    goalFreshness: thread.goalFreshness,
    goalUpdatedAt: Number(thread.goalUpdatedAt) || 0,
    goalEvidenceSequence: Number(thread.goalEvidenceSequence) || 0,
    lastTurnStatus: thread.lastTurnStatus,
    lastTurnEvidence: thread.lastTurnEvidence,
    activeEvidenceSequence: Number(thread.activeEvidenceSequence) || Number(thread.activityRevision) || 0,
    terminalEvidenceSequence: Number(thread.terminalEvidenceSequence) || 0,
    idleConfirmed: thread.idleConfirmed === true,
    waitingSince: Number(thread.waitingSince) || 0,
    turnStartedAt: Number(thread.lastTurnStartedAt) || 0,
    terminalAt: Number(thread.lastTurnCompletedAt) || 0,
    transitionAt: Number(thread.waitingSince)
      || Number(thread.lastTurnCompletedAt)
      || Number(thread.lastTurnStartedAt)
      || 0,
    observedAt: companionEvidenceSequenceV7(
      thread.activityRevision,
      thread.activeEvidenceSequence,
      thread.terminalEvidenceSequence,
      thread.updatedAt
    )
  }
}

function companionCodexEvidenceV7(threadValue, input = {}) {
  const thread = codexRecord(threadValue)
  const key = typeof thread.key === 'string' ? thread.key : ''
  if (!key) return { nodes: [], interactions: [], interactionSets: [], relations: [], maxima: {} }
  const persisted = input.persisted || companionPersistedTaskState()
  const { match, privateEvidence, nativeInteraction } = input.sample || sampleCodexActivityEvidence(thread)
  const hostExternal = thread.codexhostExternal === true || match?.known?.codexhostExternal === true
    || Boolean(match?.threadId && codexhostDiscovery?.isExternalThreadId?.(match.threadId) === true)
  const branches = (Array.isArray(privateEvidence?.branches) && privateEvidence.branches.length
    ? privateEvidence.branches
    : [companionCodexFallbackBranchV7({ ...(match?.known || {}), ...thread })])
    .map((branch) => hostExternal ? { ...codexRecord(branch), hostExternal: true } : branch)
  const family = `codex:${key}`
  const dynamicCutoff = Number(input.dynamicCutoff) || 0
  const nodes = []
  const relations = []
  const fallbackMembers = []
  let order = Number(input.order) || 0
  if (match?.known) {
    if (input.authority === 'provider-snapshot') match.known.inventoryOrder = order
    else if (Number.isInteger(match.known.inventoryOrder)) order = match.known.inventoryOrder
  }
  const rootSource = { ...(match?.known || {}), ...thread }
  const rootActionAlias = typeof rootSource.actionAlias === 'string' ? rootSource.actionAlias : ''
  const originalTitle = typeof rootSource.displayName === 'string' && rootSource.displayName
    ? rootSource.displayName.slice(0, 240)
    : typeof rootSource.name === 'string' && rootSource.name
      ? rootSource.name.slice(0, 240)
      : 'Codex 任务'
  const alias = persisted.aliases.get(key) || ''
  for (const branchValue of branches) {
    const branch = codexRecord(branchValue)
    const isRoot = branch.branchKind !== 'side'
    const branchRef = isRoot ? 'root' : branch.ref
    const nodeKey = isRoot ? key : `codex-child:${branch.ref}`
    const observation = codexBranchObservationV7(branch.competingTurn ? {
      ...branch,
      competingTurn: {
        ...branch.competingTurn,
        causalKey: companionCausalKey('codex', nodeKey, branch.competingTurn.turnRef),
        causalDomain: branch.causalDomain,
        turnPredecessorKey: companionCausalKey('codex', nodeKey, branch.competingTurn.turnPredecessorRef)
      }
    } : branch)
    const hydrationOnlyActive = isRoot
      && input.authority === 'provider-live'
      && thread.status === 'active'
      && thread.activityEvidence !== 'activity-event'
      && Number(thread.activeEvidenceSequence) <= 0
      && (!Array.isArray(thread.activeFlags) || thread.activeFlags.length === 0)
      && hostExternal !== true
      && !observation.candidates.some((candidate) => candidate.exact === true
        && ['terminal', 'live-turn', 'goal'].includes(candidate.authority))
    if (hydrationOnlyActive) {
      // A hydration row is membership evidence, not proof of a running or
      // terminal Turn. Conflicting private history therefore enters the V7
      // unknown state until an exact Turn/Goal event arrives.
      observation.candidates = [{
        kind: 'unknown',
        authority: 'unknown',
        exact: false,
        sequence: observation.sequence,
        observedAt: observation.sequence,
        statusEnteredAt: 0,
        turnStartedAt: 0,
        terminalAt: 0
      }]
    }
    // Memberless root: the thread value is its own reading; with members the Kernel is the one merger.
    if (isRoot && branches.length === 1 && branch.unreadEligible !== false
      && typeof thread.hasUnreadTurn === 'boolean' && thread.unreadAuthority !== 'unavailable') {
      observation.unreadKnown = true
      observation.unread = thread.hasUnreadTurn === true
    }
    if (isRoot) noteCodexRootUnreadEvidence(key, {
      entryUnread: typeof thread.hasUnreadTurn === 'boolean' ? thread.hasUnreadTurn : null,
      entryAuthority: typeof thread.unreadAuthority === 'string' ? thread.unreadAuthority : '',
      observationUnread: observation.unread === true,
      observationKnown: observation.unreadKnown === true,
      branchSource: privateEvidence ? 'private' : 'fallback',
      branchCount: branches.length,
      branchUnreadKnown: branch.unreadKnown === true,
      branchUnread: branch.hasUnreadTurn === true,
      sideKnownCount: branches.filter(value => value.branchKind === 'side' && value.unreadKnown === true).length,
      sideUnreadCount: branches.filter(value => value.branchKind === 'side' && value.unreadKnown === true && value.hasUnreadTurn === true).length,
      readBridgeState: codexDesktopBridge?.state || 'not-checked',
      ownLiveReadKnown: typeof codexDesktopBridge?.liveUnread?.get(match?.threadId)?.hasUnreadTurn === 'boolean',
      ownLiveUnread: codexDesktopBridge?.liveUnread?.get(match?.threadId)?.hasUnreadTurn === true,
      ownLiveReadEvidence: codexDesktopBridge?.liveUnread?.get(match?.threadId)?.unreadEvidence || 'none',
      ownShadowReadKnown: typeof codexDesktopBridge?.shadows?.get(match?.threadId)?.hasUnreadTurn === 'boolean',
      ownShadowUnread: codexDesktopBridge?.shadows?.get(match?.threadId)?.hasUnreadTurn === true,
      ownShadowReadEvidence: codexDesktopBridge?.shadows?.get(match?.threadId)?.unreadEvidence || 'none',
      authority: typeof input.authority === 'string' ? input.authority : '',
      // A rebuilt node overwrites kernel-local pin state with this value, so
      // its transitions are the other half of any pin-flash forensics.
      localPin: persisted.pins.has(key),
      persistedPinCount: persisted.pins.size
    })
    if (observation.unreadKnown === true && input.unreadSequence) {
      observation.unreadSequence = Math.max(
        companionEvidenceSequenceV7(observation.unreadSequence),
        companionEvidenceSequenceV7(input.unreadSequence)
      )
    }
    if (input.unreadOnly === true) {
      if (observation.unreadKnown) nodes.push(createCompanionEvidenceNodeV7({
        provider: 'codex', key: nodeKey, family, role: isRoot ? 'root' : 'child',
        observation: { unreadKnown: true, unread: observation.unread, unreadSequence: observation.unreadSequence },
        metadata: { kind: isRoot ? 'codex-thread' : 'topology-child', revisionAt: observation.unreadSequence },
        metadataPartial: true, standaloneEligible: isRoot
      }))
      continue
    }
    if (!isRoot) observation.planActionable = false
    const revisionAt = companionEvidenceSequenceV7(
      observation.sequence,
      rootSource.updatedAt,
      rootSource.lastTurnStartedAt,
      rootSource.lastTurnCompletedAt,
      1
    )
    const localPin = isRoot && persisted.pins.has(key)
    const manualPhaseEntry = persisted.manualPhases?.get(key)
    const hidden = isRoot && Number(persisted.receipts.get(key)?.dismissedActivityRecency) >= revisionAt
    const terminalCandidate = (observation.candidates || []).some((candidate) => (
      candidate.exact === true && ['turn-completed', 'turn-interrupted', 'turn-failed'].includes(candidate.kind)
    ))
    const archiveRequest = isRoot && terminalCandidate
      && Number(rootSource.updatedAt) > 0
      && Number(rootSource.lastTurnStartedAt) > 0
      && typeof input.sourceFingerprint === 'string' && input.sourceFingerprint
      ? {
          expectedUpdatedAt: Number(rootSource.updatedAt),
          expectedRevisionAt: Number(rootSource.lastTurnCompletedAt) || Number(rootSource.lastTurnStartedAt),
          ...(Number(rootSource.lastTurnCompletedAt) ? { expectedCompletionAt: Number(rootSource.lastTurnCompletedAt) } : {}),
          expectedLastTurnStartedAt: Number(rootSource.lastTurnStartedAt),
          expectedSourceFingerprint: input.sourceFingerprint,
          evidence: rootSource.lastTurnStatus === 'completed' ? 'completed' : 'stopped'
        }
      : undefined
    const hostPin = isRoot && hostExternal && rootSource.nativePinLane === 'codexhost'
    const capabilities = isRoot
      ? [
          ...(companionCodexOpenEntries.has(key) ? ['open'] : []),
          ...(terminalCandidate ? ['archive'] : []),
          ...(observation.planState === 'available' ? ['pause', 'resume', 'execute-plan'] : []),
          ...(rootActionAlias && !hostExternal ? ['continue-task'] : []),
          ...(rootActionAlias && hostPin ? ['pin'] : [])
        ]
      : []
    const metadata = companionProviderMetadataV7({
      kind: isRoot ? localPin ? 'local-pin' : 'codex-thread' : 'topology-child',
      actionAlias: isRoot ? rootActionAlias : '',
      capabilityToken: isRoot ? rootActionAlias : '',
      revisionAt,
      membershipRevision: companionEvidenceSequenceV7(rootSource.updatedAt, revisionAt),
      visibilityRevision: companionEvidenceSequenceV7(rootSource.updatedAt, revisionAt),
      metadataRevision: companionEvidenceSequenceV7(rootSource.updatedAt, revisionAt),
      lastQuestionAt: isRoot ? companionEvidenceSequenceV7(rootSource.lastQuestionAt, rootSource.lastTurnStartedAt) : observation.turnStartedAt,
      createdAt: isRoot ? companionEvidenceSequenceV7(rootSource.createdAt) : observation.turnStartedAt,
      displayOrder: isRoot && localPin ? persisted.pinOrder?.get(key) ?? order : order,
      cycleOrder: order,
      attentionOrder: order++,
      hidden,
      requestCoverageIncomplete: branch.requestCoverageIncomplete,
      requestCoverageRevision: branch.requestCoverageRevision,
      turnMode: isRoot ? rootSource.turnMode : 'unknown',
      idleConfirmed: branch.idleConfirmed === true || !observation.candidates.some((candidate) => candidate.kind === 'turn-running'),
      localPin,
      ...(isRoot ? { codexNativePin: !hostExternal } : {}),
      ...companionProviderPinFields({ pinned: hostPin ? rootSource.nativePinned === true : null,
        order: rootSource.nativePinnedOrder, authority: hostPin ? 'codexhost' : '', fallbackOrder: order }),
      // Only a root row carries a hand-set phase: a topology child has its own
      // evidence and must not inherit the parent's stand-in.
      manualPhase: isRoot ? manualPhaseEntry?.phase || '' : '',
      manualPhaseSetAt: isRoot ? manualPhaseEntry?.setAt || 0 : 0,
      dynamicEligible: !isRoot || dynamicCutoff === 0 || companionEvidenceSequenceV7(
        rootSource.lastQuestionAt,
        rootSource.lastTurnStartedAt,
        rootSource.waitingSince,
        rootSource.lastTurnCompletedAt,
        rootSource.verifyingTurn === true ? rootSource.updatedAt : 0,
        rootSource.createdAt
      ) >= dynamicCutoff,
      ...(isRoot ? {
        displayName: alias || originalTitle,
        originalTitle,
        alias,
        projectKey: rootSource.projectKey,
        projectName: rootSource.projectName,
        projectKind: rootSource.projectKind,
        archiveRequest
      } : {})
    })
    const node = createCompanionEvidenceNodeV7({
      provider: 'codex',
      key: nodeKey,
      family,
      role: isRoot ? 'root' : 'child',
      observation,
      causalKey: branch.causalKey || '',
      causalDomain: branch.causalDomain || '',
      activityRebase: codexDesktopActivityResolution?.codexDesktopActivityRebase(branch,
        companionTaskKernel?.getActivityCheckpoint?.(nodeKey), codexCausalDomain),
      observedAt: observation.sequence,
      metadata: isRoot ? {
        ...metadata, ...(typeof input.relationCoverage === 'boolean' ? {
          relationCoverageComplete: input.relationCoverage,
          relationCoverageGeneration: input.topologyGeneration
        } : {})
      } : { ...metadata, closedMachineRun: branch.closedMachineRun,
        machineRunCoverageCurrent: branch.machineRunCoverageCurrent, machineRunInterruptedAt: branch.machineRunInterruptedAt,
        relationOnly: branch.relationOnly === true },
      capabilities,
      standaloneEligible: isRoot
    })
    if (node) nodes.push(node)
    if (!isRoot) {
      relations.push({
        childKey: nodeKey,
        parentKey: key,
        provider: 'codex',
        family,
        relation: 'side-thread',
        authority: branch.topologyAuthority || 'codex-app-server-inventory',
        exact: branch.topologyExact === true,
        generation: companionEvidenceSequenceV7(input.topologyGeneration, observation.sequence)
      })
    }
    fallbackMembers.push({
      taskKey: nodeKey, branchRef, kind: observation.interactionKind,
      turnEpoch: observation.turnStartedAt, waitingSince: branch.waitingSince,
      turnRef: branch.turnRef, turnPredecessorRef: branch.turnPredecessorRef,
      turnStartedAtPrecisionMs: branch.turnStartedAtPrecisionMs, questionCardRef: branch.questionCardRef,
      rolloutQuestionEdges: branch.rolloutQuestionEdges,
      desktopQuestionAnswers: branch.desktopQuestionAnswers,
      clearSequence: observation.interactionKind ? 0
        : branch.waitingResolvedSequence || (observation.candidates.some((candidate) => candidate.exact === true
          && candidate.kind === 'turn-running' && ['live-turn', 'inventory'].includes(candidate.authority))
          ? branch.activeEvidenceSequence : 0),
      authority: input.authority || 'provider-snapshot', exact: true
    })
  }
  if (input.unreadOnly === true) return { nodes, relations, interactions: [], interactionSets: [] }
  const projected = codexDesktopRequestProjection.codexDesktopProjectFallbackInteractions({
    parentTaskKey: key, members: fallbackMembers, nativeEvidence: nativeInteraction
  })
  const interactions = projected.interactions.map((value) => createCompanionInteractionEvidenceV7(value)).filter(Boolean)
  const interactionSets = projected.interactionSets.map((value) => createCompanionInteractionSetV7(value)).filter(Boolean)
  return {
    nodes,
    interactions,
    interactionSets,
    relations,
    maxima: {
      activity: Math.max(0, ...nodes.map((node) => companionEvidenceSequenceV7(node.activity?.sequence))),
      interaction: companionEvidenceSequenceV7(
        ...interactionSets.map((value) => value.requestSetRevision),
        ...interactions.flatMap((value) => [value.sequence, value.requestSetRevision])
      ),
      unread: Math.max(0, ...nodes.map((node) => companionEvidenceSequenceV7(node.unread?.sequence))),
      planArtifact: Math.max(0, ...nodes.map((node) => companionEvidenceSequenceV7(node.planArtifact?.sequence))),
      topology: Math.max(0, ...relations.map((relation) => companionEvidenceSequenceV7(relation.generation)))
    }
  }
}

function companionClaudeEvidenceV7(sessionValue, unread, input = {}) {
  const session = codexRecord(sessionValue)
  const sessionId = typeof session.sessionId === 'string' ? session.sessionId : ''
  if (!sessionId || session.isArchived === true) return { nodes: [], interactions: [], interactionSets: [], relations: [], maxima: {} }
  const key = `claude:${sessionId}`
  const family = key
  const persisted = input.persisted || companionPersistedTaskState()
  const unreadKnown = input.unreadKnown === true && typeof unread === 'boolean'
  const metadataOnly = input.metadataOnly === true
  const observation = metadataOnly
    ? companionUnknownObservationV7({
        unreadKnown,
        unread: unread === true,
        unreadSequence: input.unreadSequence
      })
    : claudeSessionObservationV7(session, unread === true)
  // Claude phase snapshots and inventory mutations may reuse the last exact
  // unread set, but they do not own its clock. Keep the boolean unknown until
  // that set exists and bind its per-node revision to the unread lane rather
  // than to an unrelated phase/metadata timestamp.
  observation.unreadKnown = unreadKnown
  observation.unread = unreadKnown && unread === true
  observation.unreadSequence = unreadKnown
    ? companionEvidenceSequenceV7(input.unreadSequence)
    : 0
  const revisionAt = metadataOnly
    ? companionEvidenceSequenceV7(
        session.lastActivityAt,
        session.lastFocusedAt,
        session.metadataUpdatedAt,
        input.acceptedAt,
        1
      )
    : companionEvidenceSequenceV7(
        session.stateGeneration,
        session.phaseUpdatedAt,
        session.turnStartedAt,
        session.lastStopAt,
        session.lastActivityAt,
        session.metadataUpdatedAt,
        input.acceptedAt,
        1
      )
  const localPin = persisted.pins.has(key)
  const manualPhaseEntry = persisted.manualPhases?.get(key)
  const originalTitle = typeof session.title === 'string' && session.title.trim()
    ? session.title.trim().slice(0, 240)
    : 'Claude 任务'
  const alias = persisted.aliases.get(key) || ''
  const terminal = ['turn-completed', 'turn-interrupted', 'turn-failed'].includes(observation.kind)
  const compatible = session.stateCompatibility === 'compatible' || session.compatibility === 'compatible'
  const capabilities = Array.isArray(input.capabilities)
    ? input.capabilities.filter((value) => typeof value === 'string')
    : ['open', ...(terminal && compatible ? ['archive'] : [])]
  const root = createCompanionEvidenceNodeV7({
    provider: 'claude',
    key,
    family,
    role: 'root',
    observation,
    causalKey: companionCausalKey('claude', key, observation.turnStartedAt || observation.sequence),
    observedAt: observation.sequence,
    metadata: companionProviderMetadataV7({
      kind: localPin ? 'local-pin' : 'claude-session',
      actionAlias: sessionId,
      revisionAt,
      membershipRevision: companionEvidenceSequenceV7(session.lastActivityAt, session.metadataUpdatedAt, input.acceptedAt, revisionAt),
      visibilityRevision: companionEvidenceSequenceV7(session.metadataUpdatedAt, input.acceptedAt, revisionAt),
      metadataRevision: companionEvidenceSequenceV7(session.metadataUpdatedAt, input.acceptedAt, revisionAt),
      lastQuestionAt: companionEvidenceSequenceV7(session.turnStartedAt, session.lastStopAt, session.lastActivityAt, session.metadataUpdatedAt, session.createdAt),
      createdAt: session.createdAt,
      displayOrder: localPin ? persisted.pinOrder?.get(key) ?? input.order : input.order,
      cycleOrder: input.order,
      attentionOrder: input.order,
      hidden: Number(persisted.receipts.get(key)?.dismissedActivityRecency) >= revisionAt,
      idleConfirmed: terminal,
      topologyComplete: !metadataOnly && session.topologyComplete === true,
      localPin,
      // Inbound only (manifest `pin.outbound: false`): the App sidebar star.
      ...companionProviderPinFields({ pinned: session.isStarred === true, authority: 'claude-metadata', fallbackOrder: input.order }),
      manualPhase: manualPhaseEntry?.phase || '',
      manualPhaseSetAt: manualPhaseEntry?.setAt || 0,
      dynamicEligible: !input.dynamicCutoff || companionEvidenceSequenceV7(session.turnStartedAt, session.lastActivityAt) >= input.dynamicCutoff,
      displayName: alias || originalTitle,
      originalTitle,
      alias,
      ...companionProviderProjectFields(session)
    }),
    capabilities,
    standaloneEligible: true
  })
  const nodes = root ? [root] : []
  const relations = []
  let childOrder = Number(input.order) || 0
  for (const childValue of metadataOnly ? [] : Array.isArray(session.subagents) ? session.subagents : []) {
    const child = codexRecord(childValue)
    const agentId = typeof child.agentId === 'string' ? child.agentId : ''
    const childRevision = companionEvidenceSequenceV7(child.startedAt, child.stoppedAt)
    if (!agentId || !childRevision) continue
    const childKey = companionPrivateChildKey('claude', key, agentId)
    const childRunning = child.active === true
    const childObservation = companionUnknownObservationV7({ activitySequence: childRevision })
    childObservation.kind = childRunning ? 'turn-running' : 'turn-completed'
    childObservation.exact = true
    childObservation.candidates = [{
      kind: childObservation.kind,
      exact: true,
      sequence: childRevision,
      observedAt: childRevision,
      statusEnteredAt: childRevision,
      turnStartedAt: companionEvidenceSequenceV7(child.startedAt),
      terminalAt: childRunning ? 0 : companionEvidenceSequenceV7(child.stoppedAt, childRevision)
    }]
    childObservation.sequence = childRevision
    childObservation.statusEnteredAt = childRevision
    childObservation.turnStartedAt = companionEvidenceSequenceV7(child.startedAt)
    childObservation.terminalAt = childRunning ? 0 : companionEvidenceSequenceV7(child.stoppedAt, childRevision)
    const node = createCompanionEvidenceNodeV7({
      provider: 'claude',
      key: childKey,
      family,
      role: 'child',
      observation: childObservation,
      causalKey: companionCausalKey('claude', childKey, child.startedAt || childRevision),
      metadata: companionProviderMetadataV7({
        kind: 'topology-child',
        revisionAt: childRevision,
        membershipRevision: childRevision,
        visibilityRevision: childRevision,
        metadataRevision: childRevision,
        lastQuestionAt: child.startedAt,
        createdAt: child.startedAt,
        displayOrder: ++childOrder,
        cycleOrder: childOrder,
        attentionOrder: childOrder,
        idleConfirmed: !childRunning,
        dynamicEligible: true
      }),
      capabilities: [],
      standaloneEligible: false
    })
    if (node) nodes.push(node)
    relations.push({
      childKey,
      parentKey: key,
      provider: 'claude',
      family,
      relation: 'subagent',
      authority: 'claude-hook',
      exact: true,
      generation: companionEvidenceSequenceV7(input.topologyGeneration, childRevision)
    })
  }
  const interactionBundle = metadataOnly
    ? { interactions: [], interactionSets: [] }
    : companionSyntheticInteractionBundleV7({
        provider: 'claude',
        taskKey: key,
        branchRef: 'root',
        kind: observation.interactionKind,
        sequence: observation.interactionSequence || observation.sequence,
        turnEpoch: observation.turnStartedAt,
        requestSetRevision: observation.interactionSequence || observation.sequence,
        authority: input.authority || 'provider-snapshot',
        exact: observation.exact === true,
        complete: true
      })
  return {
    nodes,
    interactions: interactionBundle.interactions,
    interactionSets: interactionBundle.interactionSets,
    relations,
    maxima: {
      activity: observation.sequence,
      interaction: companionEvidenceSequenceV7(observation.interactionSequence, observation.sequence),
      unread: observation.unreadSequence,
      planArtifact: 0,
      topology: Math.max(0, ...relations.map((relation) => companionEvidenceSequenceV7(relation.generation)))
    }
  }
}

function companionCursorEvidenceV7(sessionValue, hookValue, input = {}) {
  const session = codexRecord(sessionValue)
  const hook = codexRecord(hookValue)
  const composerId = typeof session.composerId === 'string' ? session.composerId.toLowerCase() : ''
  if (!composerId) return { nodes: [], interactions: [], interactionSets: [], relations: [], maxima: {} }
  const key = `cursor:${composerId}`
  const family = key
  const persisted = input.persisted || companionPersistedTaskState()
  const observation = cursorSessionObservationV7(session, hook)
  const revisionAt = companionEvidenceSequenceV7(
    hook.lastEventAt,
    session.lastUpdatedAt,
    session.unfinishedRunAt,
    session.createdAt,
    input.acceptedAt,
    1
  )
  const localPin = persisted.pins.has(key)
  const originalTitle = typeof session.name === 'string' && session.name.trim()
    ? session.name.trim().slice(0, 240)
    : typeof session.subtitle === 'string' && session.subtitle.trim()
      ? session.subtitle.trim().slice(0, 240)
      : 'Cursor Agent'
  const alias = persisted.aliases.get(key) || ''
  const terminal = ['turn-completed', 'turn-interrupted', 'turn-failed'].includes(observation.kind)
  const root = createCompanionEvidenceNodeV7({
    provider: 'cursor',
    key,
    family,
    role: 'root',
    observation,
    causalKey: companionCausalKey('cursor', key, hook.generationId || observation.turnStartedAt || observation.sequence),
    observedAt: observation.sequence,
    metadata: companionProviderMetadataV7({
      kind: localPin ? 'local-pin' : 'cursor-session',
      actionAlias: composerId,
      revisionAt,
      membershipRevision: companionEvidenceSequenceV7(input.acceptedAt, revisionAt),
      visibilityRevision: revisionAt,
      metadataRevision: companionEvidenceSequenceV7(session.lastUpdatedAt, input.acceptedAt, revisionAt),
      lastQuestionAt: companionEvidenceSequenceV7(session.unfinishedRunAt, hook.turnStartedAt, session.lastUpdatedAt, session.createdAt),
      createdAt: session.createdAt,
      displayOrder: localPin ? persisted.pinOrder?.get(key) ?? input.order : input.order,
      cycleOrder: input.order,
      attentionOrder: input.order,
      hidden: Number(persisted.receipts.get(key)?.dismissedActivityRecency) >= revisionAt,
      idleConfirmed: terminal,
      localPin,
      // Inbound only (manifest `pin.outbound: false`): the workspace sidebar pin.
      ...companionProviderPinFields({ pinned: session.pinned, order: session.pinnedOrder, authority: 'cursor-workspace', fallbackOrder: input.order }),
      dynamicEligible: !input.dynamicCutoff || companionEvidenceSequenceV7(session.lastUpdatedAt, session.unfinishedRunAt) >= input.dynamicCutoff,
      displayName: alias || originalTitle,
      originalTitle,
      alias,
      ...companionProviderProjectFields(session)
    }),
    capabilities: ['open', ...(terminal ? ['archive'] : []), ...(observation.planState === 'available' ? ['execute-plan'] : [])],
    standaloneEligible: true
  })
  const nodes = root ? [root] : []
  const relations = []
  let childOrder = Number(input.order) || 0
  for (const childValue of Array.isArray(session.subagents) ? session.subagents : []) {
    const child = codexRecord(childValue)
    const childId = typeof child.composerId === 'string' ? child.composerId : ''
    if (!childId) continue
    const hotChild = (Array.isArray(hook.subagents) ? hook.subagents : [])
      .map(codexRecord)
      .find((candidate) => candidate.subagentId === childId
        && (!candidate.parentConversationId || String(candidate.parentConversationId).toLowerCase() === composerId))
    const childKey = companionPrivateChildKey('cursor', key, childId)
    const childRevision = companionEvidenceSequenceV7(
      hotChild?.lastEventAt,
      hotChild?.startedAt,
      hotChild?.stoppedAt,
      child.unfinishedRunAt,
      child.lastUpdatedAt,
      child.createdAt
    )
    // Root metadata revision includes poll acceptance. Only the child's own
    // source clocks can advance its activity or renew the family's window.
    const hotCurrent = Number(hotChild?.lastEventAt) > 0
      && Number(hotChild.lastEventAt) >= Number(child.unfinishedRunAt || 0)
    const childRunning = hotCurrent ? hotChild.active === true : Number(child.unfinishedRunAt) > 0
    const childObservation = companionUnknownObservationV7({ activitySequence: childRevision })
    childObservation.kind = childRunning ? 'turn-running' : 'turn-completed'
    childObservation.exact = true
    childObservation.candidates = [{
      kind: childObservation.kind,
      exact: true,
      sequence: childRevision,
      observedAt: childRevision,
      statusEnteredAt: childRevision,
      turnStartedAt: companionEvidenceSequenceV7(hotChild?.startedAt, child.unfinishedRunAt),
      terminalAt: childRunning ? 0 : companionEvidenceSequenceV7(hotChild?.stoppedAt, childRevision)
    }]
    childObservation.sequence = childRevision
    childObservation.statusEnteredAt = childRevision
    childObservation.turnStartedAt = companionEvidenceSequenceV7(hotChild?.startedAt, child.unfinishedRunAt)
    childObservation.terminalAt = childRunning ? 0 : companionEvidenceSequenceV7(hotChild?.stoppedAt, childRevision)
    const node = createCompanionEvidenceNodeV7({
      provider: 'cursor',
      key: childKey,
      family,
      role: 'child',
      observation: childObservation,
      causalKey: companionCausalKey('cursor', childKey, hotChild?.generationId || childObservation.turnStartedAt || childRevision),
      metadata: companionProviderMetadataV7({
        kind: 'topology-child',
        revisionAt: childRevision,
        membershipRevision: childRevision,
        visibilityRevision: childRevision,
        metadataRevision: childRevision,
        lastQuestionAt: child.unfinishedRunAt,
        createdAt: child.createdAt,
        displayOrder: ++childOrder,
        cycleOrder: childOrder,
        attentionOrder: childOrder,
        idleConfirmed: !childRunning,
        dynamicEligible: true
      }),
      capabilities: [],
      standaloneEligible: false
    })
    if (node) nodes.push(node)
    relations.push({
      childKey,
      parentKey: key,
      provider: 'cursor',
      family,
      relation: 'subagent',
      authority: 'cursor-inventory',
      exact: true,
      generation: companionEvidenceSequenceV7(input.topologyGeneration, childRevision)
    })
  }
  const interactionBundle = companionSyntheticInteractionBundleV7({
    provider: 'cursor',
    taskKey: key,
    branchRef: 'root',
    kind: observation.interactionKind,
    sequence: observation.interactionSequence || observation.sequence,
    turnEpoch: observation.turnStartedAt,
    requestSetRevision: observation.interactionSequence || observation.sequence,
    authority: input.authority || 'provider-snapshot',
    exact: observation.exact === true,
    complete: true
  })
  return {
    nodes,
    interactions: interactionBundle.interactions,
    interactionSets: interactionBundle.interactionSets,
    relations,
    maxima: {
      activity: observation.sequence,
      interaction: observation.sequence,
      unread: observation.unreadSequence,
      planArtifact: observation.planSequence,
      topology: Math.max(0, ...relations.map((relation) => companionEvidenceSequenceV7(relation.generation)))
    }
  }
}

function companionOrcaEvidenceV7(sessionValue, input = {}) {
  const session = codexRecord(sessionValue)
  const paneKey = typeof session.paneKey === 'string' ? session.paneKey.toLowerCase() : ''
  if (!paneKey) return { nodes: [], interactions: [], interactionSets: [], relations: [], maxima: {} }
  const key = `orca:${paneKey}`
  const family = key
  const persisted = input.persisted || companionPersistedTaskState()
  const observation = orcaSessionObservationV7(session, { acceptedAt: input.acceptedAt })
  const revisionAt = companionEvidenceSequenceV7(
    session.lastUpdatedAt,
    session.createdAt,
    input.acceptedAt,
    1
  )
  const localPin = persisted.pins.has(key)
  const originalTitle = typeof session.name === 'string' && session.name.trim()
    ? session.name.trim().slice(0, 240)
    : 'Orca'
  const alias = persisted.aliases.get(key) || ''
  const terminal = ['turn-completed', 'turn-interrupted', 'turn-failed'].includes(observation.kind)
  const root = createCompanionEvidenceNodeV7({
    provider: 'orca',
    key,
    family,
    role: 'root',
    observation,
    causalKey: companionCausalKey('orca', key, observation.turnStartedAt || observation.sequence),
    observedAt: observation.sequence,
    metadata: companionProviderMetadataV7({
      kind: localPin ? 'local-pin' : 'orca-session',
      actionAlias: paneKey,
      revisionAt,
      membershipRevision: companionEvidenceSequenceV7(input.acceptedAt, revisionAt),
      visibilityRevision: revisionAt,
      metadataRevision: companionEvidenceSequenceV7(session.lastUpdatedAt, input.acceptedAt, revisionAt),
      lastQuestionAt: companionEvidenceSequenceV7(session.lastQuestionAt),
      createdAt: session.createdAt,
      displayOrder: localPin ? persisted.pinOrder?.get(key) ?? input.order : input.order,
      cycleOrder: input.order,
      attentionOrder: input.order,
      hidden: Number(persisted.receipts.get(key)?.dismissedActivityRecency) >= revisionAt,
      idleConfirmed: terminal,
      localPin,
      ...companionProviderPinFields({ pinned: session.pinned === true, order: input.order, authority: 'orca-tab', fallbackOrder: input.order }),
      dynamicEligible: !input.dynamicCutoff || companionEvidenceSequenceV7(session.lastQuestionAt, session.lastUpdatedAt) >= input.dynamicCutoff,
      displayName: alias || originalTitle,
      originalTitle,
      alias,
      ...companionProviderProjectFields(session)
    }),
    capabilities: [...(session.handle ? ['open'] : []), 'pin', ...(terminal ? ['archive'] : [])],
    standaloneEligible: true
  })
  const interactionBundle = companionSyntheticInteractionBundleV7({
    provider: 'orca',
    taskKey: key,
    branchRef: 'root',
    kind: observation.interactionKind,
    sequence: observation.interactionSequence || observation.sequence,
    turnEpoch: observation.turnStartedAt,
    requestSetRevision: observation.interactionSequence || observation.sequence,
    authority: input.authority || 'provider-snapshot',
    exact: observation.exact === true,
    complete: true
  })
  return {
    nodes: root ? [root] : [],
    interactions: interactionBundle.interactions,
    interactionSets: interactionBundle.interactionSets,
    relations: [],
    maxima: {
      activity: observation.sequence,
      interaction: observation.interactionSequence || observation.sequence,
      unread: observation.unreadSequence,
      planArtifact: 0,
      topology: 0
    }
  }
}

const codexPendingActivity = []
const codexEvidenceScopes = new WeakMap()
const codexSnapshotScopes = new WeakMap()
const CODEX_PENDING_ACTIVITY_LIMIT = 128
const codexPendingGaps = new Map()
let codexPendingRecoveryTimer = null
let codexPendingRecoveryAttempts = 0

function rememberCodexSnapshotScope(threads) {
  codexSnapshotScopes.set(threads, { bridge: codexDesktopBridge, stream: codexDesktopBridge?.streamGeneration,
    session: codexInventoryMembershipGeneration, domain: codexCausalDomain, sampledAt: Date.now(),
    listVersion: codexThreadListVersion, archiveRevision: codexInventoryArchiveRevision,
    providerEpoch: companionTaskKernel?.providerEpoch?.('codex') })
}

function codexSnapshotScopeCurrent(scope) {
  return scope && scope.domain === codexCausalDomain && scope.session === codexInventoryMembershipGeneration
    && scope.bridge === codexDesktopBridge && scope.stream === codexDesktopBridge?.streamGeneration
    && (scope.listVersion == null || scope.listVersion === codexThreadListVersion)
    && (scope.archiveRevision == null || scope.archiveRevision === codexInventoryArchiveRevision)
    && (scope.providerEpoch == null || scope.providerEpoch === companionTaskKernel?.providerEpoch?.('codex'))
}

function scheduleCodexPendingRecovery() {
  if (codexPendingRecoveryTimer || codexPendingRecoveryAttempts >= 2) return
  codexPendingRecoveryTimer = setTimeout(() => {
    codexPendingRecoveryTimer = null
    if (!codexPendingActivity.length && !codexPendingGaps.size) return
    codexPendingRecoveryAttempts++
    queueCompanionHostReconciliation('codex')
  }, codexPendingRecoveryAttempts ? 5_000 : 500)
  codexPendingRecoveryTimer.unref?.()
}

function selectCodexEvidenceMembers(batch, include, keepRemovals = false) {
  return {
    ...batch,
    nodes: batch.nodes.filter(node => include(node.key)),
    interactions: batch.interactions.filter(event => include(event.taskKey)),
    interactionSets: batch.interactionSets.filter(set => include(set.taskKey)),
    relations: batch.relations.filter(edge => include(edge.childKey)),
    channels: keepRemovals ? batch.channels : {
      ...batch.channels, membership: { ...batch.channels.membership, removedKeys: [] }
    },
    removedRelationChildKeys: keepRemovals ? batch.removedRelationChildKeys : []
  }
}

function hasCodexMemberEvidence(batch) {
  return Boolean(batch.nodes.length || batch.interactions.length || batch.interactionSets.length || batch.relations.length
    || batch.channels.membership.removedKeys.length || batch.removedRelationChildKeys.length)
}

function noteLostCodexEvidence(pending) {
  const { batch, generation, bridge, stream, domain, fingerprint } = pending
  const mark = (key, lane) => {
    const previous = codexPendingGaps.get(key)
    const lanes = previous?.domain === domain && previous.stream === stream && previous.fingerprint === fingerprint
      ? previous.lanes : new Set()
    lanes.add(lane)
    codexPendingGaps.set(key, { lanes, generation, domain, bridge, stream, fingerprint })
  }
  for (const node of batch.nodes) {
    if (node.metadata.partial !== true) mark(node.key, 'activity')
    if (node.unread.known) mark(node.key, 'unread')
    if (node.planArtifact.state !== 'unknown') mark(node.key, 'planArtifact')
    const rootKey = node.role === 'root' ? node.key : node.family.slice('codex:'.length)
    const match = companionCodexInventoryMatchV7(rootKey)
    if (match) markCodexThreadTurnStatusDirty(match.threadId)
  }
  for (const value of [...batch.interactions, ...batch.interactionSets]) mark(value.taskKey, 'interaction')
  for (const edge of batch.relations) mark(edge.childKey, 'topology')
  for (const key of batch.channels.membership.removedKeys) mark(key, 'membership')
  // The queue and its recovery bookkeeping are both bounded. A lost edge
  // remains in the diagnostic history even if its recovery key is evicted.
  while (codexPendingGaps.size > CODEX_PENDING_ACTIVITY_LIMIT) codexPendingGaps.delete(codexPendingGaps.keys().next().value)
  recordCompanionProbeGate('codex-activity-v7-gate', 'baseline-needed', { generation })
}

function retainCodexActivity(batch, generation, fingerprint) {
  if (codexPendingActivity.length >= CODEX_PENDING_ACTIVITY_LIMIT) noteLostCodexEvidence(codexPendingActivity.shift())
  codexPendingActivity.push({ batch, generation, fingerprint, domain: codexCausalDomain, bridge: codexDesktopBridge, stream: codexDesktopBridge?.streamGeneration })
  recordCompanionProbeGate('codex-activity-v7-gate', 'buffered', { generation })
  scheduleCodexPendingRecovery()
}

function retirePendingCodexMembers(removedKeys) {
  if (!removedKeys.length || !codexPendingActivity.length && !codexPendingGaps.size) return
  const removed = new Set(removedKeys)
  for (const pending of codexPendingActivity) {
    for (const node of pending.batch.nodes) {
      if (removed.has(node.family.slice('codex:'.length))) removed.add(node.key)
    }
    pending.batch = selectCodexEvidenceMembers(pending.batch, key => !removed.has(key), true)
  }
  for (const key of removed) codexPendingGaps.delete(key)
}

function preparePendingCodexEvidence(draft) {
  const baseline = draft.evidenceBatches?.codex
  if (!baseline || !draft.providers?.codex) return null
  const scope = codexEvidenceScopes.get(baseline)
  if (scope && (!codexSnapshotScopeCurrent(scope) || scope.fingerprint !== codexActivitySourceFingerprint)) return false
  const inventory = baseline.channels.membership.mode === 'snapshot' && baseline.channels.membership.complete
  if (!scope) {
    if (draft.producer === 'host-preflight' && (codexPendingActivity.length || codexPendingGaps.size)) {
      scheduleCodexPendingRecovery()
    }
    return null
  }
  if (!inventory && !codexPendingActivity.length && !codexPendingGaps.size) return null
  const currentMembership = companionTaskKernel.getPackage().sourceLaneGenerations?.codex?.membership || 0
  if (inventory && baseline.channels.membership.generation < currentMembership) return null
  const covered = scope.generation ?? baseline.channels.activity.generation
  const admitted = new Map(baseline.nodes.filter(node => !node.metadata.partial).map(node => [node.key, node]))
  if (!inventory && !admitted.size) return null
  const parents = new Map(baseline.relations.map(edge => [edge.childKey, edge.parentKey]))
  const sameScope = item => item.domain === scope.domain && item.bridge === scope.bridge && item.stream === scope.stream
    && (item.fingerprint === scope.fingerprint || !item.fingerprint && item.stream != null)
  const before = []
  const after = []
  const remaining = []
  const decisions = []
  const queuedCount = codexPendingActivity.length
  for (const pending of codexPendingActivity) {
    const { generation, batch } = pending
    if (!sameScope(pending)) {
      decisions.push(['scope-changed', generation])
      continue
    }
    const reparented = new Set(batch.relations.filter(edge => parents.has(edge.childKey)
      && parents.get(edge.childKey) !== edge.parentKey).map(edge => edge.childKey))
    const accepted = selectCodexEvidenceMembers(batch, key => admitted.has(key) && !reparented.has(key), inventory)
    const coveredRelation = edge => admitted.has(edge.childKey) && parents.get(edge.childKey) === edge.parentKey
    if (!inventory) accepted.relations = accepted.relations.filter(coveredRelation)
    if (hasCodexMemberEvidence(accepted)) {
      if (generation <= covered) before.push(accepted)
      else after.push(accepted)
      decisions.push(['replayed', generation])
    }
    if (reparented.size) decisions.push(['parent-changed', generation])
    const missing = selectCodexEvidenceMembers(batch, key => !admitted.has(key), !inventory)
    if (!inventory) missing.relations = batch.relations.filter(edge => !reparented.has(edge.childKey) && !coveredRelation(edge))
    if (hasCodexMemberEvidence(missing)) remaining.push({ ...pending, batch: missing })
  }
  const completeSets = new Set(baseline.interactionSets.filter(set => set.complete).map(set => set.taskKey))
  const coveredGaps = []
  for (const [key, gap] of codexPendingGaps) {
    if (!sameScope(gap)) { coveredGaps.push(key); continue }
    if (gap.generation > covered) continue
    const node = admitted.get(key)
    const observed = {
      membership: inventory || Boolean(node),
      activity: Boolean(node) && (node.activity.kind !== 'unknown' || node.activity.candidates?.some(candidate => candidate.kind !== 'unknown')),
      unread: node?.unread.known === true,
      planArtifact: Boolean(node) && node.planArtifact.state !== 'unknown',
      interaction: completeSets.has(key),
      topology: parents.has(key) && baseline.relationsComplete
    }
    if ([...gap.lanes].every(lane => observed[lane])) coveredGaps.push(key)
  }
  return { before, after, acknowledge() {
    if (inventory && covered === codexActivityGeneration && covered !== codexDedupInventoryGeneration) {
      // A full read may change a member without an emitted delta. The next
      // real event can establish its source fingerprint from scratch.
      codexActivitySemanticFingerprints.clear()
      codexInteractionSemanticFingerprints.clear()
      codexDedupInventoryGeneration = covered
    }
    codexPendingActivity.splice(0, queuedCount, ...remaining)
    for (const key of coveredGaps) codexPendingGaps.delete(key)
    for (const [outcome, generation] of decisions) recordCompanionProbeGate('codex-activity-v7-gate', outcome, { generation })
    if (codexPendingActivity.length || codexPendingGaps.size) scheduleCodexPendingRecovery()
    else codexPendingRecoveryAttempts = 0
  } }
}

let companionPreflightDraftSequence = 0

async function preflightCompanionTaskPackageV7(input = {}) {
  const startedAt = Date.now()
  const configuration = companionTaskConfiguration()
  const requested = codexRecord(input.providers)
  const providers = {
    codex: requested.codex === true && configuration.providers.codex,
    claude: requested.claude === true && configuration.providers.claude,
    cursor: requested.cursor === true && configuration.providers.cursor,
    orca: requested.orca === true && configuration.providers.orca
  }
  if (!configuration.enabled) throw new Error('companion-disabled')
  const reads = []
  if (providers.codex) {
    reads.push(Promise.resolve(readCompanionCodexPreflightSnapshotV7())
      .catch(codexErrorResult)
      .then((result) => {
        const read = codexRuntimeDiagnostics.preflightRead(result)
        if (read.status === 'unavailable' && codexVerifiedTurnInventoryFingerprint
          && codexVerifiedTurnInventoryFingerprint === codexActivitySourceFingerprint
          && companionTaskKernel?.isProviderCached('codex')) {
          return { ...read, status: 'degraded' }
        }
        return read
      }))
  }
  if (providers.claude) {
    reads.push(Promise.resolve().then(() => Promise.all([
      claudeBridge?.readCodeSnapshot({ now: Date.now() }),
      claudeBridge?.readCodeUnread()
    ])).then(([value, unread]) => {
      if (!claudeBridge || !value || value.available === false || !Array.isArray(value.sessions) || value.truncated === true) {
        return { provider: 'claude', status: 'unavailable', errorCode: 'claude-task-preflight-failed' }
      }
      if (!unread || !Array.isArray(unread.ids)) {
        return { provider: 'claude', status: 'degraded', errorCode: 'claude-unread-preflight-failed', value, unread: null }
      }
      return { provider: 'claude', status: 'ready', value, unread }
    }).catch(() => ({ provider: 'claude', status: 'unavailable', errorCode: 'claude-task-preflight-failed' })))
  }
  if (providers.cursor) {
    reads.push(Promise.resolve().then(() => cursorBridge?.readInventory?.()).then((inventory) => ({
      inventory,
      hooks: cursorBridge?.readHookState?.() || []
    })).then(({ inventory, hooks }) => inventory?.available === true
      && Array.isArray(inventory.sessions) && inventory.truncated !== true
      ? { provider: 'cursor', status: 'ready', value: inventory, hooks: Array.isArray(hooks) ? hooks : [] }
      : { provider: 'cursor', status: 'unavailable', errorCode: `cursor-${inventory?.reason || 'task-preflight-failed'}`.slice(0, 80) })
      .catch(() => ({ provider: 'cursor', status: 'unavailable', errorCode: 'cursor-task-preflight-failed' })))
  }
  if (providers.orca) {
    reads.push(Promise.resolve().then(() => orcaBridge?.readInventory?.() || orcaUnavailable('inventory'))
      .then((inventory) => inventory?.available === true
        && Array.isArray(inventory.sessions) && inventory.truncated !== true
        ? { provider: 'orca', status: 'ready', value: inventory }
        : { provider: 'orca', status: 'unavailable', errorCode: `orca-${inventory?.reason || 'task-preflight-failed'}`.slice(0, 80) })
      .catch(() => ({ provider: 'orca', status: 'unavailable', errorCode: 'orca-task-preflight-failed' })))
  }
  if (!reads.length) throw new Error('no-enabled-provider')
  const rows = await Promise.all(reads)
  if (input.isCurrent?.() === false) return null
  const persisted = companionPersistedTaskState()
  const dynamicCutoff = Date.now() - configuration.dynamicTaskWindowHours * 60 * 60 * 1_000
  const sourceLaneGenerations = Object.fromEntries(companionProviderOrder.map((provider) => [
    provider,
    Object.fromEntries(companionEvidenceChannelsV7.map((lane) => [lane, 0]))
  ]))
  const providerHealth = Object.fromEntries(companionProviderOrder.map((provider) => [provider, {
    status: providers[provider] ? 'unavailable' : 'disabled',
    generation: 0,
    errorCode: ''
  }]))
  const evidenceBatches = Object.fromEntries(companionProviderOrder.map((provider) => [provider, null]))
  let taskCount = 0
  function projectProvider(result) {
    const provider = result.provider
    const snapshotScope = provider === 'codex' && result.value ? codexSnapshotScopes.get(result.value.threads) : null
    if (provider === 'codex' && result.value && (!codexSnapshotScopeCurrent(snapshotScope)
      || result.value.sourceFingerprint !== codexActivitySourceFingerprint)) {
      result.status = 'unavailable'
      result.errorCode = 'codex-snapshot-scope-changed'
    }
    const available = result.status !== 'unavailable' && result.value
    const readAt = snapshotScope?.sampledAt || companionEvidenceSequenceV7(result.value?.readAt, Date.now())
    providerHealth[provider] = {
      status: result.status,
      generation: available ? readAt : 0,
      errorCode: result.errorCode || ''
    }
    if (provider === 'codex') providerHealth.codex = codexDesktopBridge?.streamProviderHealth(providerHealth.codex) || providerHealth.codex
    if (!available) return
    let claudeUnread = null
    const nodes = []
    const interactions = []
    const interactionSets = []
    const relations = []
    let order = 0
    let topologyComplete = false
    let completeLanes = [...companionEvidenceChannelsV7]
    if (provider === 'codex') {
      // Native request completeness belongs to each member's request set.
      completeLanes = completeLanes.filter(lane => lane !== 'interaction')
      if (result.value.membershipComplete === false) completeLanes = []
      const providerGeneration = companionEvidenceSequenceV7(result.value.activityGeneration)
      Object.assign(sourceLaneGenerations.codex, {
        membership: readAt,
        activity: providerGeneration,
        interaction: providerGeneration,
        unread: providerGeneration,
        planArtifact: providerGeneration,
        metadata: readAt,
        topology: providerGeneration
      })
      topologyComplete = result.value.membershipComplete !== false
      const seen = new Set()
      for (const thread of result.value.threads) {
        const key = typeof thread?.key === 'string' ? thread.key : ''
        if (!key || seen.has(key)) continue
        seen.add(key)
        const evidence = companionCodexEvidenceV7(thread, {
          persisted,
          dynamicCutoff,
          order,
          sourceFingerprint: String(result.value.sourceFingerprint || '').slice(0, 80),
          topologyGeneration: providerGeneration,
          relationCoverage: snapshotScope?.relationCoverage && snapshotScope.relationRevision === codexInventoryRelationRevision
            ? snapshotScope.relationCoverage?.get(key) : undefined,
          unreadSequence: providerGeneration,
          authority: 'provider-snapshot'
        })
        nodes.push(...evidence.nodes)
        interactions.push(...evidence.interactions)
        interactionSets.push(...evidence.interactionSets)
        relations.push(...evidence.relations)
        order += evidence.nodes.length
      }
    } else if (provider === 'claude') {
      const unreadIds = result.unread
        ? new Set(result.unread.ids.filter((value) => typeof value === 'string'))
        : companionClaudeUnreadSnapshot.available ? new Set(companionClaudeUnreadSnapshot.ids) : new Set()
      if (result.unread) {
        claudeUnread = {
          ids: unreadIds,
          generation: Number(result.unread.generation) || 0,
          readAt: companionEvidenceSequenceV7(result.unread.readAt, readAt),
          available: true
        }
      }
      const activityGeneration = companionEvidenceSequenceV7(result.value.generation, result.value.stateGeneration)
      const unreadGeneration = result.unread
        ? companionEvidenceSequenceV7(result.unread.generation, result.unread.readAt)
        : 0
      const topologyGeneration = companionEvidenceSequenceV7(activityGeneration, result.value.readAt)
      Object.assign(sourceLaneGenerations.claude, {
        membership: readAt,
        activity: activityGeneration,
        interaction: activityGeneration,
        unread: unreadGeneration,
        planArtifact: activityGeneration,
        metadata: readAt,
        topology: topologyGeneration
      })
      topologyComplete = result.value.topologyComplete === true
      if (!result.unread) completeLanes = completeLanes.filter((lane) => lane !== 'unread')
      for (const session of result.value.sessions) {
        const evidence = companionClaudeEvidenceV7(session, unreadIds.has(session?.sessionId), {
          persisted,
          dynamicCutoff,
          order,
          acceptedAt: readAt,
          topologyGeneration,
          unreadKnown: Boolean(result.unread),
          unreadSequence: unreadGeneration,
          authority: 'provider-snapshot'
        })
        nodes.push(...evidence.nodes)
        interactions.push(...evidence.interactions)
        interactionSets.push(...evidence.interactionSets)
        relations.push(...evidence.relations)
        order += evidence.nodes.length
      }
    } else if (provider === 'orca') {
      const generation = readAt
      Object.assign(sourceLaneGenerations.orca, {
        membership: generation,
        activity: generation,
        interaction: generation,
        unread: generation,
        planArtifact: generation,
        metadata: generation,
        topology: generation
      })
      topologyComplete = true
      for (const session of result.value.sessions) {
        const evidence = companionOrcaEvidenceV7(session, {
          persisted,
          dynamicCutoff,
          order,
          acceptedAt: readAt,
          topologyGeneration: generation,
          authority: 'provider-snapshot'
        })
        nodes.push(...evidence.nodes)
        interactions.push(...evidence.interactions)
        interactionSets.push(...evidence.interactionSets)
        relations.push(...evidence.relations)
        order += evidence.nodes.length
      }
    } else if (provider === 'cursor') {
      const hooks = new Map((Array.isArray(result.hooks) ? result.hooks : [])
        .filter((value) => value && typeof value.sessionId === 'string')
        .map((value) => [String(value.sessionId).toLowerCase(), codexRecord(value)]))
      const generation = readAt
      Object.assign(sourceLaneGenerations.cursor, {
        membership: generation,
        activity: generation,
        interaction: generation,
        unread: generation,
        planArtifact: generation,
        metadata: generation,
        topology: generation
      })
      topologyComplete = result.value.topologyComplete === true
      for (const session of result.value.sessions) {
        const composerId = typeof session?.composerId === 'string' ? session.composerId.toLowerCase() : ''
        const evidence = companionCursorEvidenceV7(session, hooks.get(composerId), {
          persisted,
          dynamicCutoff,
          order,
          acceptedAt: readAt,
          topologyGeneration: generation,
          authority: 'provider-snapshot'
        })
        nodes.push(...evidence.nodes)
        interactions.push(...evidence.interactions)
        interactionSets.push(...evidence.interactionSets)
        relations.push(...evidence.relations)
        order += evidence.nodes.length
      }
    }
    const snapshotLanes = completeLanes.filter((lane) => lane !== 'topology')
    if (topologyComplete) snapshotLanes.push('topology')
    const batch = createCompanionEvidenceBatchV7({
      provider,
      nodes,
      interactions,
      interactionSets,
      relations,
      laneGenerations: sourceLaneGenerations[provider],
      snapshotLanes,
      completeLanes: topologyComplete ? completeLanes : completeLanes.filter((lane) => lane !== 'topology'),
      relationsComplete: topologyComplete,
      health: result.status
    })
    if (provider === 'codex') codexEvidenceScopes.set(batch, {
      ...snapshotScope, fingerprint: result.value.sourceFingerprint || ''
    })
    if (claudeUnread) companionClaudeUnreadSnapshot = claudeUnread
    evidenceBatches[provider] = batch
    result.taskCount = nodes.filter((node) => node.role === 'root').length
    taskCount += result.taskCount
    result.projection = 'completed'
  }
  let projectionError = null
  for (const result of rows) {
    try {
      projectProvider(result)
    } catch (error) {
      const { provider } = result
      projectionError ||= error
      result.projection = 'failed'
      result.status = companionTaskKernel?.isProviderCached(provider) ? 'degraded' : 'unavailable'
      result.errorCode = `${provider}-evidence-projection-failed`
      providerHealth[provider] = { status: result.status, generation: 0, errorCode: result.errorCode }
      for (const lane of companionEvidenceChannelsV7) sourceLaneGenerations[provider][lane] = 0
    }
  }
  for (const provider of companionProviderOrder) {
    if (evidenceBatches[provider]) continue
    evidenceBatches[provider] = createCompanionEvidenceBatchV7({
      provider,
      laneGenerations: sourceLaneGenerations[provider],
      health: providerHealth[provider].status
    })
  }
  const sourceGenerations = Object.fromEntries(companionProviderOrder.map((provider) => [
    provider,
    companionCounterAggregate(sourceLaneGenerations[provider])
  ]))
  codexRuntimeDiagnostics.coldPreflight({ startedAt, providers, rows, taskCount, providerHealth, sourceGenerations, sourceLaneGenerations }, projectionError)
  return {
    schema: companionV7Revisions.draft,
    producer: 'host-preflight',
    sourceTaskStateRevision: `${companionV7Revisions.taskState}:cold-preflight-v7`,
    draftRevision: ++companionPreflightDraftSequence,
    acceptedAt: Date.now(),
    enabled: true,
    providers,
    complete: true,
    focusedKey: '',
    sourceGenerations,
    sourceLaneGenerations,
    providerHealth,
    evidenceBatches
  }
}

// Open readiness: probe, launch and wait before any provider opener runs. A
// failed load keeps today's direct dispatch for every provider.
let companionOpenReadiness = null
try {
  let openReadinessModule = null
  try {
    openReadinessModule = require('./companion/open-readiness.cjs')
  } catch {}
  if (!openReadinessModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        openReadinessModule = require(path.join(base, 'companion', 'open-readiness.cjs'))
        break
      } catch {}
    }
  }
  if (typeof openReadinessModule?.createCompanionOpenReadiness === 'function') {
    const desktopAppStrategy = (options) => openReadinessModule.createDesktopAppStrategy({
      ...options,
      probeExactProcess: (...args) => codexProbeExactProcess(...args),
      execFile,
      run,
      process,
      windowsList: () => windowSubsystem ? windowSubsystem.list() : Promise.resolve({ windows: [] })
    })
    companionOpenReadiness = openReadinessModule.createCompanionOpenReadiness({
      record: (entry) => recordCompanionDiagnosticEvent(entry),
      readSettings: companionOpenReadinessSettings,
      strategies: {
        ...(codexDesktopLaunch ? { codex: codexDesktopLaunch.strategy(companionOpenReadinessSettings) } : {}),
        claude: desktopAppStrategy({
          label: 'Claude',
          executables: ['Claude'],
          bundleId: 'com.anthropic.claudefordesktop',
          appName: 'Claude',
          windowAppIdPrefix: 'com.anthropic.claude'
        }),
        cursor: desktopAppStrategy({
          label: 'Cursor',
          executables: ['Cursor'],
          bundleId: 'com.todesktop.230313mzl4w4u92',
          appName: 'Cursor',
          windowAppIdPrefix: 'com.todesktop.'
        }),
        ...(orcaBridge && typeof orcaBridge.runtimeStrategy === 'function'
          ? { orca: orcaBridge.runtimeStrategy() }
          : {})
      }
    })
  }
} catch { companionOpenReadiness = null }

const openCompanionCodexAfterReadiness = companionOpenReadiness?.wrapOpen('codex', openCompanionCodexTarget)
  || openCompanionCodexTarget
const companionHostRegistry = createCompanionHostRegistry?.({
  codex: {
    inspect: inspectCodexEnvironment,
    open: (target, request) => request?.cacheOnly === true
      && !companionCodexOpenEntryCurrent(target?.key, companionCodexOpenEntries.get(target?.key))
      ? openCompanionCodexTarget(target, request)
      : openCompanionCodexAfterReadiness(target, request),
    executePlan: executeCompanionCodexPlan,
    continueTask: (target, request) => continueCompanionCodexTask
      ? continueCompanionCodexTask(target, request)
      : Promise.resolve({ outcome: 'failed', errorCode: 'continue-unavailable' }),
    // `codexArchiveBridge` is constructed further below, after the Kernel --
    // a genuine bidirectional dependency (the bridge's own
    // `commitVerifiedCodexArchive` calls back into
    // `companionTaskKernel.commitArchived`). This adapter is an arrow
    // evaluated per call, so it reads the binding only once a real archive
    // request fires, by which time construction has completed. V7 owns the
    // adapter here in the Host Registry rather than inline in the Kernel.
    archive: (target, request) => codexArchiveBridge ? codexArchiveBridge.archiveCodexThread(target.actionAlias, {
      ...(target.archiveRequest || {}),
      operationId: request?.operationId,
      source: request?.source,
      requestedRevisionAt: request?.revisionAt,
      intentRecorded: request?.intentRecorded === true,
      confirmationRecorded: request?.confirmationRecorded === true
    }) : Promise.resolve({ outcome: 'failed', errorCode: 'archive-unavailable', message: '归档服务不可用，任务已保留' }),
    // Same late-binding shape as archive: the pin bridge is constructed below.
    setPin: (target, request) => codexPinBridge
      ? codexPinBridge.setCompanionPin(target.actionAlias, { pinned: request?.pinned === true, source: request?.source, taskRef: target.key })
      : Promise.resolve({ outcome: 'failed', errorCode: 'pin-unavailable', message: '置顶同步服务不可用' }),
    close: () => undefined
  },
  claude: {
    inspect: () => claudeBridge ? claudeBridge.inspect() : claudeUnavailable('environment'),
    open: companionOpenReadiness ? companionOpenReadiness.wrapOpen('claude', openCompanionClaudeTarget) : openCompanionClaudeTarget,
    archive: (target) => claudeBridge
      ? claudeBridge.archiveCodeSession(target.actionAlias)
      : Promise.resolve(claudeUnavailable('archive')),
    // No `setPin`: the manifest declares Claude pin inbound-only, so EyPc pins
    // stay local and the Host Registry rejects a write adapter here.
    close: () => undefined
  },
  cursor: {
    inspect: () => cursorBridge ? cursorBridge.inspect() : cursorUnavailable('environment'),
    open: companionOpenReadiness ? companionOpenReadiness.wrapOpen('cursor', openCompanionCursorTarget) : openCompanionCursorTarget,
    archive: (target) => cursorBridge
      ? cursorBridge.archiveTask(String(target.actionAlias
        || (typeof target.key === 'string' && target.key.startsWith('cursor:') ? target.key.slice('cursor:'.length) : '')))
      : Promise.resolve(cursorUnavailable('archive')),
    // No `setPin`: Cursor pin is inbound-only by manifest policy (see claude).
    close: () => undefined
  },
  orca: {
    inspect: () => orcaBridge ? orcaBridge.inspect() : orcaUnavailable('environment'),
    open: companionOpenReadiness ? companionOpenReadiness.wrapOpen('orca', openCompanionOrcaTarget) : openCompanionOrcaTarget,
    archive: (target) => orcaBridge
      ? orcaBridge.archiveTask(String(target.actionAlias
        || (typeof target.key === 'string' && target.key.startsWith('orca:') ? target.key.slice('orca:'.length) : '')))
      : Promise.resolve(orcaUnavailable('archive')),
    setPin: (target, request) => orcaBridge
      ? orcaBridge.setPin(String(target.actionAlias
        || (typeof target.key === 'string' && target.key.startsWith('orca:') ? target.key.slice('orca:'.length) : '')), {
        pinned: request?.pinned === true
      })
      : Promise.resolve(orcaUnavailable('pin')),
    close: () => undefined
  }
})

const companionInitialPlanPauseReceipts = readCompanionPlanPauseReceipts()
const companionBlockedPauseKeys = companionPersistedSideState.blockedPauseKeys?.()

companionTaskKernel = typeof createCompanionTaskKernel === 'function' && companionHostRegistry
  && (companionPersistedSideState.planPauseStorageReady() || Array.isArray(companionBlockedPauseKeys))
  ? createCompanionTaskKernel({
      initialConfiguration: companionTaskConfiguration(),
      initialPauseReceipts: companionInitialPlanPauseReceipts,
      initialBlockedPauseKeys: companionBlockedPauseKeys,
      refreshPauseStorage: () => {
        const receipts = readCompanionPlanPauseReceipts()
        return { receipts, ready: companionPersistedSideState.planPauseStorageReady(),
          blockedKeys: companionPersistedSideState.blockedPauseKeys?.() }
      },
      initialInteractionTombstones: readCompanionInteractionTombstones(),
      persistPlanPause: persistCompanionPlanPause,
      persistInteractionTombstones: persistCompanionInteractionTombstones,
      migrateHiddenPlan: migrateHiddenCompanionPlan,
      applyPreference: persistCompanionPreference,
      refreshProviders: (providers) => Promise.all(providers.map((provider) => queueCompanionHostReconciliation(provider, false))),
      onCodexPinMembershipChanged: () => queueMicrotask(() => requestCodexPinReconciliation('kernel-membership', { fence: false })),
      preparePendingEvidence: preparePendingCodexEvidence,
      hostRegistry: companionHostRegistry,
      getPairedCycleTarget: (source, operationId) => codexDesktopOpenObservation?.selectBenchmarkTarget(source, operationId),
      diagnosticTaskRef: companionDiagnosticTaskRef,
      diagnosticTaskPublish: (task, packageRevision) => codexRuntimeDiagnostics?.syncStage?.(
        companionDiagnosticTaskRef('codex', task.key), 'package-published', {
          outcome: task.unread === true ? 'unread' : 'published', phase: task.phase,
          turnStartedAt: task.turnStartedAt, packageRevision
        }
      ),
      notify: (message) => {
        try { globalThis.utools?.showNotification?.(String(message || '')) } catch {}
      },
      record: (event) => recordCompanionDiagnosticEvent(event)
    })
  : null; try { if (process.type === 'renderer' && globalThis.utools && companionTaskKernel) require('./companion/appearance-preview-bridge.cjs').start(companionTaskKernel) } catch {}
if (process.type === 'renderer' && globalThis.utools && companionTaskKernel) {
  try {
    companionTaskStateBridge = require('./companion/task-state-bridge.cjs').startCompanionTaskStateBridge({
      kernel: companionTaskKernel,
      artifact: runtimeIdentityArtifact,
      sessionId: runtimeDiagnostics.snapshot().sessionId,
      taskRef: companionDiagnosticTaskRef,
      codexHome: () => codexNativeStatePaths().codexHome,
      onCodexCompletion: ({ threadId, turnId }, receivedAt) => {
        if (!queueCodexTargetedInventoryRead(threadId, undefined, receivedAt)) return false
        const parent = codexSideParentThreadId(threadId) || threadId
        if (codexActivityInventory.has(parent)) recordCodexHotUpdateEvidence('notify-wake', parent, threadId,
          codexDesktopRequestCorrelation({ id: turnId }), undefined, receivedAt)
        return true
      },
      report: (outcome, code) => runtimeDiagnostics.record({
        level: code ? 'error' : 'info', scope: 'task-state-bridge', event: 'local-endpoint', outcome, ...(code ? { code } : {})
      })
    })
    companionTaskKernel.onPackage((published) => {
      for (const [tracker, observation] of codexDeferredRolloutObservations) {
        codexFinishRolloutObservation(tracker, observation, published, true)
      }
    })
  } catch {
    runtimeDiagnostics.record({ level: 'error', scope: 'task-state-bridge', event: 'local-endpoint', outcome: 'unavailable' })
  }
}
if (!companionPersistedSideState.planPauseStorageReady()) {
  runtimeDiagnostics.record({
    level: 'error',
    scope: 'companion-storage',
    event: 'v7-plan-pause-migration',
    outcome: Array.isArray(companionBlockedPauseKeys) ? 'degraded' : 'blocked',
    details: { namespace: 'v7', legacyPreserved: true }
  })
}

// route-3 (RAW-169) closure rewrite. Constructed here, right after
// `companionTaskKernel`, because of a genuine bidirectional dependency: the
// kernel's own `adapters.codex.archive` (above) calls into this bridge, and
// this bridge's `commitVerifiedCodexArchive` calls back into
// `companionTaskKernel.commitArchived`. `codexArchivedActivityKey`,
// `codexThreadActions`/`codexProjectActions`/`codexActivityInventory`/
// `codexLocalArchiveRecoverySuppressions` stay in the entry and are injected
// by reference -- they are genuinely shared with Desktop Bridge, the App
// Server message router, inventory reconciliation and session-lifecycle
// code, not archive-private. A failed load degrades every method to the
// shape documented at the `window.eypcPlatform.codex.archiveThread`/
// `archiveProject` wiring and the two `observeNativeAck` call sites below.
let codexArchiveBridge = null
try {
  let archiveBridgeModule = null
  try {
    archiveBridgeModule = require('./codex/archive-bridge.cjs')
  } catch {}
  if (!archiveBridgeModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        archiveBridgeModule = require(path.join(base, 'codex', 'archive-bridge.cjs'))
        break
      } catch {}
    }
  }
  if (typeof archiveBridgeModule?.createCodexArchiveBridge === 'function') {
    codexArchiveBridge = archiveBridgeModule.createCodexArchiveBridge({
      utools: globalThis.utools,
      record: codexRecord,
      timestampMs: codexTimestampMs,
      error: codexError,
      threadKey: codexThreadKey,
      validThreadId: validCodexThreadId,
      crypto,
      runtimeDiagnostics,
      requestCodexRpc,
      readCodexNativeRegistry,
      codexDesktopIsRunning,
      sanitizeCodexTurnStatusPage,
      codexIsConfirmedTurnEvidence,
      codexThreadNativeProject,
      codexNormalizeNativeRoot,
      codexThreadAlias,
      listAllCodexThreads: (archived, options) => listAllCodexThreads(archived, {
        ...options, fresh: true, scope: { ...currentCodexInventoryScope(), listVersion: undefined }
      }),
      codexEnsureDesktopBridge,
      desktopBridgeClientId: () => codexDesktopBridge?.clientId,
      companionDiagnosticTaskRef,
      emitCodexActivityDelta,
      threadTurnStatusTimeoutMs: CODEX_THREAD_TURN_STATUS_TIMEOUT_MS,
      threadActions: codexThreadActions,
      projectActions: codexProjectActions,
      activityInventory: () => codexActivityInventory,
      localArchiveRecoverySuppressions: codexLocalArchiveRecoverySuppressions,
      activityKeyForArchivedThread: codexArchivedActivityKey,
      codexhostDiscovery: () => codexhostDiscovery,
      companionTaskKernel,
      codexDesktopHostManaged: () => {
        try {
          return codexDesktopLaunch?.hostRuntimeState?.() === 'running'
        } catch {
          return false
        }
      }
    })
  }
} catch { codexArchiveBridge = null }

// The native read-back and the independent section observer share the V7 commit.
let codexPinBridge = null
try {
  if (codexPinBridgeModule && typeof codexPinBridgeModule.createCodexPinBridge === 'function') {
    if (typeof codexPinBridgeModule.createCodexNativePinObserver === 'function' && companionTaskKernel) {
      codexPinObserver = codexPinBridgeModule.createCodexNativePinObserver({
        getScope: codexPinScope,
        isScopeCurrent: (scope) => Boolean(codexPinScope() && codexSnapshotScopeCurrent(scope)),
        getCoverage: companionTaskKernel.getCodexPinCoverage,
        isCurrentMember: companionTaskKernel.isCurrentCodexPinMember,
        threadKey: codexThreadKey,
        readSection: readCodexPinnedSection,
        confirmSection: (isCurrent, deadlineAt) => codexPinBridgeModule.confirmCodexPinnedSection(requestCodexRpc, isCurrent, deadlineAt),
        readMirror: readCodexPinMirror,
        commit: companionTaskKernel.commitCodexPinEvidence,
        report: ({ outcome, reason, generation, revision, count, durationMs, packageRevision }) => runtimeDiagnostics.record({
          level: outcome === 'verified' ? 'debug' : 'info', scope: 'codex-native-pin', event: 'pin-section-read',
          outcome, provider: 'codex', durationMs, count, packageRevision, observationGeneration: generation, details: { reason, revision }
        })
      })
      if (typeof fs.watch === 'function') codexPinStateWatcher = codexPinBridgeModule.createCodexPinStateWatcher({
        watch: fs.watch.bind(fs),
        watchFile: fs.watchFile?.bind(fs),
        unwatchFile: fs.unwatchFile?.bind(fs),
        statInterval: CODEX_NATIVE_STATE_RECOVERY_INTERVAL_MS,
        readDirectory: fs.readdirSync.bind(fs),
        onChange: () => requestCodexPinReconciliation('state-file', { fence: false }),
        onWake: () => {
          codexWakeWatchedRolloutCandidates()
          codexWakeNativeInventory()
        }
      })
    }
    codexPinBridge = codexPinBridgeModule.createCodexPinBridge({
      requestCodexRpc,
      record: (entry) => recordCompanionDiagnosticEvent(entry),
      codexhostDiscovery,
      threadActions: codexThreadActions,
      captureNativeTarget: (threadId) => {
        const target = !codexRetiredThreadIds.has(threadId) && codexPinObserver?.captureTarget(threadId)
        if (!target) return null
        const isCurrent = () => !codexRetiredThreadIds.has(threadId) && target.isCurrent()
        return { isCurrent, commit: pinned => isCurrent() && target.commit(pinned), refresh: () => isCurrent() && target.refresh() }
      },
      onCodexHostPinVerified: (threadId, pinned) => {
        const cached = companionCodexVerifiedSnapshotCacheV7?.result?.value?.threads
        if (!Array.isArray(cached)) return
        for (const thread of cached) {
          const row = codexRecord(thread)
          if (codexThreadActions.get(row.actionAlias)?.threadId !== threadId) continue
          row.nativePinned = pinned
          row.nativePinLane = 'codexhost'
          if (!pinned) delete row.nativePinnedOrder
          const activity = codexActivityInventory.get(threadId)
          if (activity) {
            activity.nativePinned = pinned
            activity.nativePinLane = 'codexhost'
            if (!pinned) delete activity.nativePinnedOrder
          }
        }
      }
    })
  }
} catch { codexPinBridge = null }


// route-3 (RAW-169) closure rewrite: the entire Float subsystem lives behind
// this one factory now, constructed here (not in the early module-handle
// region) because it needs the already-built `companionTaskKernel` instance
// -- the same "already-built instance as dependency" composition
// `preload/claude/index.cjs` uses for `archive`. A failed load degrades
// every public method to the shape documented at the `window.eypcPlatform.float`
// wiring below; the plugin-lifecycle handlers null-check `codexFloatBridge`
// directly.
let codexFloatBridge = null
try {
  let floatBridgeModule = null
  try {
    floatBridgeModule = require('./codex/float-bridge.cjs')
  } catch {}
  if (!floatBridgeModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        floatBridgeModule = require(path.join(base, 'codex', 'float-bridge.cjs'))
        break
      } catch {}
    }
  }
  if (typeof floatBridgeModule?.createCodexFloatBridge === 'function') {
    codexFloatBridge = floatBridgeModule.createCodexFloatBridge({
      utools: globalThis.utools,
      record: codexRecord,
      runtimeDiagnostics,
      process,
      electronIpcRenderer,
      requireElectron: () => { try { return require('electron') } catch { return null } },
      createCodexThread,
      openCodexBlank,
      copyText,
      openCodexThread,
      companionTaskKernel,
      runtimeBuild: runtimeIdentityArtifact,
      recordTaskPresentation: recordCompanionDiagnosticEvent,
      displayForPoint: floatDisplayForPoint,
      displayForPosition: floatDisplayForPosition,
      validResizeCorner: validCodexResizeCorner
    })
  }
} catch { codexFloatBridge = null }

let companionHostDraftSequence = 0
const companionHostReconcileInFlight = new Map()
const companionHostReconcilePendingProviders = new Set()
let companionClaudeStateDispose = null
let companionClaudeInventoryDispose = null
let companionClaudeUnreadDispose = null
let companionCursorEventDispose = null
let companionCursorInventoryDispose = null
let companionOrcaInventoryDispose = null
let companionClaudeUnreadSnapshot = { ids: new Set(), generation: 0, readAt: 0, available: false }

/**
 * Single rule for lane units. Activity, interaction, unread and Plan artifact are monotonic provider
 * counters; `membership` is an observation timestamp that is only ever compared
 * against itself. Mixing them is not a rounding error but a permanent failure:
 * a counter can never overtake a wall-clock value, so any lane that inherits a
 * timestamp rejects every later real generation as stale. The aggregate
 * therefore spans counters only, and no lane may seed another across units.
 */
function companionCounterAggregate(lanes) {
  return Math.max(
    Number(lanes?.activity) || Number(lanes?.phase) || 0,
    Number(lanes?.interaction) || 0,
    Number(lanes?.unread) || 0,
    Number(lanes?.planArtifact) || 0
  )
}

function companionActivityEvidenceKind(task) {
  const source = codexRecord(task)
  if (source.phase === 'running') return 'turn-running'
  // Waiting is an interaction lane, never an activity phase. Provider adapters
  // that already know the underlying activity may pass it explicitly; otherwise
  // a blocked Turn is treated as settled until a newer Turn-start proves running.
  if (source.phase === 'waiting-input' || source.phase === 'waiting-approval') {
    return source.activityPhase === 'running' ? 'turn-running' : 'turn-completed'
  }
  if (source.phase === 'completed') return 'turn-completed'
  if (source.phase === 'stopped') return 'turn-interrupted'
  return 'unknown'
}

/** Converts one provider-specific observation into the only Host -> Kernel
 * evidence shape. It deliberately does not emit canonical phase/groups/views. */
function companionTaskEvidenceNodeV3(task) {
  const source = codexRecord(task)
  const capabilities = codexRecord(source.capabilities)
  const planLifecycleState = source.planLifecycleState === 'cleared'
    ? 'cleared'
    : source.planReady === true || source.planImplementation === true ? 'ready' : 'unknown'
  const planClearReason = ['cancel', 'execution-start', 'archive', 'removal'].includes(source.planClearReason)
    ? source.planClearReason
    : ''
  const planArtifactState = ['unknown', 'available', 'executing', 'consumed', 'cancelled', 'removed'].includes(source.planArtifactState)
    ? source.planArtifactState
    : planLifecycleState === 'ready'
      ? 'available'
      : planClearReason === 'execution-start'
        ? 'executing'
        : planClearReason === 'cancel'
          ? 'cancelled'
          : planClearReason === 'archive' || planClearReason === 'removal'
            ? 'removed'
            : planLifecycleState === 'cleared' ? 'consumed' : 'unknown'
  const activitySequence = Math.max(
    Number(source.phaseRevision) || 0,
    Number(source.statusEnteredAt) || 0,
    Number(source.turnStartedAt) || 0,
    Number(source.terminalAt) || 0,
    Number(source.revisionAt) || 0
  )
  return {
    key: source.key,
    provider: source.provider,
    family: source.family || `${source.provider}:${source.key}`,
    role: source.role === 'child' ? 'child' : 'root',
    membership: 'present',
    activity: {
      kind: companionActivityEvidenceKind(source),
      causalKey: typeof source.causalKey === 'string' ? source.causalKey : '',
      sequence: activitySequence,
      exact: source.causalReliable === true || source.freshness === 'fresh',
      observedAt: Number(source.observedAt) || 0,
      statusEnteredAt: Number(source.statusEnteredAt) || 0,
      turnStartedAt: Number(source.turnStartedAt) || 0,
      terminalAt: Number(source.terminalAt) || 0
    },
    unread: {
      known: source.unreadKnown === true,
      value: source.unread === true,
      sequence: Number(source.unreadRevision) || 0
    },
    planArtifact: {
      revision: companionV7Revisions.planArtifact,
      state: planArtifactState,
      sequence: Number(source.planLifecycleRevision) || 0,
      actionable: planArtifactState === 'available' && source.planArtifactActionable !== false,
      reason: planClearReason
    },
    metadata: {
      partial: !Object.prototype.hasOwnProperty.call(source, 'actionAlias'),
      kind: source.kind,
      actionAlias: source.actionAlias,
      revisionAt: Number(source.revisionAt) || activitySequence || 1,
      membershipRevision: Number(source.membershipRevision) || Number(source.revisionAt) || 1,
      visibilityRevision: Number(source.visibilityRevision) || Number(source.revisionAt) || 1,
      metadataRevision: Number(source.metadataRevision) || Number(source.revisionAt) || 1,
      capabilityToken: source.capabilityToken,
      lastQuestionAt: Number(source.lastQuestionAt) || 0,
      createdAt: Number(source.createdAt) || 0,
      displayOrder: Number(source.displayOrder) || 0,
      cycleOrder: Number(source.cycleOrder) || 0,
      attentionOrder: Number(source.attentionOrder) || 0,
      hidden: source.hidden === true,
      paused: source.paused === true,
      turnMode: source.turnMode,
      idleConfirmed: source.idleConfirmed === true,
      localPin: source.localPin === true,
      dynamicEligible: source.dynamicEligible === true,
      displayName: source.displayName,
      originalTitle: source.originalTitle,
      alias: source.alias,
      projectKey: source.projectKey,
      projectName: source.projectName,
      projectKind: source.projectKind,
      archiveRequest: source.archiveRequest
    },
    capabilities: Object.entries(capabilities)
      .filter(([, enabled]) => enabled === true)
      .map(([name]) => name === 'executePlan' ? 'execute-plan' : name === 'continueTask' ? 'continue-task' : name),
    standaloneEligible: source.standaloneEligible !== false,
    error: source.error === true
  }
}

function companionInteractionEvidenceV1(task, authority = 'provider-live') {
  const source = codexRecord(task)
  if (source.phase !== 'waiting-input' && source.phase !== 'waiting-approval') return []
  const kind = source.phase === 'waiting-approval'
    ? 'approval'
    : source.planImplementation === true ? 'plan-implementation' : 'user-input'
  const sequence = Math.max(
    Number(source.phaseRevision) || 0,
    Number(source.statusEnteredAt) || 0,
    Number(source.turnStartedAt) || 0,
    Number(source.revisionAt) || 0
  )
  if (!sequence || typeof source.key !== 'string' || typeof source.provider !== 'string') return []
  const interactionRef = crypto.createHash('sha256')
    .update('companion-interaction-v1')
    .update('\0')
    .update(source.provider)
    .update('\0')
    .update(source.key)
    .update('\0')
    .update(kind)
    .update('\0')
    .update(typeof source.causalKey === 'string' ? source.causalKey : '')
    .update('\0')
    .update(String(sequence))
    .digest('hex')
    .slice(0, 32)
  return [{
    revision: companionV7Revisions.interaction,
    provider: source.provider,
    taskKey: source.key,
    branchRef: source.role === 'child' ? 'child' : 'root',
    interactionRef,
    kind,
    state: 'opened',
    sequence,
    turnEpoch: Number(source.turnStartedAt) || 0,
    requestSetRevision: sequence,
    authority,
    exact: source.causalReliable === true || source.freshness === 'fresh'
  }]
}

function publishCompanionEvidenceBatchesV3(input = {}) {
  const current = companionTaskKernel?.getPackage?.()
  if (!current?.enabled || !companionTaskKernel?.publishEvidence) return false
  const providers = companionProviderOrder
  const requestedBatches = codexRecord(input.evidenceBatches)
  const requestedLanes = codexRecord(input.sourceLaneGenerations)
  if (requestedBatches.codex && input.codexGeneration) {
    codexEvidenceScopes.set(requestedBatches.codex, { bridge: codexDesktopBridge, stream: codexDesktopBridge?.streamGeneration,
      session: codexInventoryMembershipGeneration, domain: codexCausalDomain,
      fingerprint: codexActivitySourceFingerprint, generation: input.codexGeneration })
  }
  const sourceLaneGenerations = Object.fromEntries(providers.map((provider) => {
    const currentProvider = codexRecord(current.sourceLaneGenerations?.[provider])
    const requestedProvider = codexRecord(requestedLanes[provider])
    const explicitBatch = codexRecord(requestedBatches[provider])
    return [provider, Object.fromEntries(companionEvidenceChannelsV7.map((lane) => {
      const explicitChannel = codexRecord(explicitBatch.channels?.[lane])
      const hasRequested = Object.prototype.hasOwnProperty.call(requestedProvider, lane)
      const hasBatchGeneration = Number.isSafeInteger(explicitChannel.generation)
      return [lane, hasRequested
        ? companionEvidenceSequenceV7(requestedProvider[lane])
        : hasBatchGeneration
          ? Math.max(0, explicitChannel.generation)
          : companionEvidenceSequenceV7(currentProvider[lane])]
    }))]
  }))
  const providerHealth = {
    ...current.providerHealth,
    ...(input.providerHealth && typeof input.providerHealth === 'object' ? input.providerHealth : {})
  }
  const evidenceBatches = Object.fromEntries(providers.map((provider) => {
    const explicit = requestedBatches[provider]
    if (explicit?.revision === companionV7Revisions.providerEvidenceBatch && explicit.provider === provider) {
      return [provider, explicit]
    }
    return [provider, createCompanionEvidenceBatchV7({
      provider,
      laneGenerations: sourceLaneGenerations[provider],
      health: providerHealth[provider]?.status
    })]
  }))
  const result = companionTaskKernel.publishEvidence({
    schema: companionV7Revisions.draft,
    producer: 'host-evidence',
    sourceTaskStateRevision: `${companionV7Revisions.taskState}:provider-evidence-v7`,
    draftRevision: ++companionHostDraftSequence,
    acceptedAt: companionEvidenceSequenceV7(input.acceptedAt, Date.now()),
    enabled: current.enabled,
    providers: current.providers,
    complete: current.complete,
    focusedKey: current.focusedKey,
    sourceGenerations: Object.fromEntries(providers.map((provider) => [
      provider,
      Math.max(
        companionEvidenceSequenceV7(current.sourceGenerations?.[provider]),
        companionCounterAggregate(sourceLaneGenerations[provider])
      )
    ])),
    sourceLaneGenerations,
    providerHealth,
    evidenceBatches
  }, { sourceProviders: [...new Set([...Object.keys(requestedBatches), ...Object.keys(input.providerHealth || {})])] })
  return Boolean(result)
}

function applyCodexActivityToCompanionKernel(delta, removedMemberKeys = [], options = {}) {
  const startedAt = Date.now()
  const source = codexRecord(delta)
  const current = companionTaskKernel?.getPackage?.()
  const generation = companionEvidenceSequenceV7(source.generation)
  const entries = Array.isArray(source.entries) ? source.entries.map(codexRecord) : []
  let archivedKeys = [...new Set((Array.isArray(source.archivedKeys) ? source.archivedKeys : [])
    .filter((key) => typeof key === 'string' && key))]
  if (!current || !generation || (current.enabled ? !current.providers?.codex : !companionTaskConfiguration().providers.codex)) {
    recordCompanionProbeGate('codex-activity-v7-gate', 'prerequisite-missing', {
      packageComplete: current?.complete === true,
      providerEnabled: current?.providers?.codex === true,
      generation
    })
    return false
  }
  const currentLanes = codexRecord(current.sourceLaneGenerations?.codex)
  const targetedMembership = options.targetedMembership
  if (targetedMembership && (source.sourceFingerprint !== codexActivitySourceFingerprint
    || generation < companionEvidenceSequenceV7(currentLanes.topology))) return false
  if (source.inventoryChanged === true && options.scheduleInventory !== false
    && codexInventoryMembershipEnabled()) {
    scheduleCodexNativeInventoryCoverage()
  }
  const persisted = companionPersistedTaskState()
  const dynamicCutoff = Date.now() - companionTaskConfiguration().dynamicTaskWindowHours * 60 * 60 * 1_000
  const nodesByKey = new Map()
  const relationsByKey = new Map()
  const memberInteractions = []
  const memberInteractionSets = []
  let order = 0
  for (const entry of entries) {
    const evidence = companionCodexEvidenceV7(entry, {
      sample: options.samples?.get(entry.key),
      persisted,
      dynamicCutoff,
      order,
      sourceFingerprint: String(source.sourceFingerprint || codexActivitySourceFingerprint || '').slice(0, 80),
      topologyGeneration: generation,
      relationCoverage: options.relationCoverage?.get(entry.key),
      unreadSequence: generation,
      authority: 'provider-live',
      unreadOnly: options.unreadOnly === true || entry.readStateOnly === true
    })
    memberInteractions.push(...evidence.interactions)
    memberInteractionSets.push(...evidence.interactionSets)
    for (const node of evidence.nodes) {
      const previous = nodesByKey.get(node.key)
      nodesByKey.set(node.key, node.metadata.partial && previous ? { ...previous, unread: node.unread } : node)
    }
    for (const relation of evidence.relations) {
      relationsByKey.set(`${relation.provider}\0${relation.childKey}\0${relation.authority}\0${relation.relation}`, relation)
    }
    order += evidence.nodes.length
  }
  // A semantic activity delta may omit an unchanged open request. Keep the
  // member's current request evidence in the same batch so activity replay
  // cannot implicitly resolve that instance. No additional provider reads.
  const explicitInteractions = Array.isArray(source.interactions) ? source.interactions : []
  const explicitInteractionSets = Array.isArray(source.interactionSets) ? source.interactionSets : []
  const interactions = [...new Map([...memberInteractions, ...explicitInteractions]
    .map(createCompanionInteractionEvidenceV7).filter(Boolean)
    .map(value => [`${value.taskKey}\0${value.interactionRef}\0${value.state}\0${value.sequence}`, value])).values()]
  const interactionSets = [...new Map([...memberInteractionSets, ...explicitInteractionSets]
    .map(createCompanionInteractionSetV7).filter(Boolean)
    .map(value => [`${value.taskKey}\0${value.requestSetRevision}`, value])).values()]
  const inventoryVerified = companionTaskKernel.isProviderCached('codex')
  const checkpoint = key => Boolean(companionTaskKernel.getActivityCheckpoint(key))
  const confirmedTargets = new Set()
  const targetRelations = new Set()
  if (targetedMembership) {
    const { parents, replacements } = targetedMembership
    for (const node of nodesByKey.values()) {
      if (node.role === 'root' && !node.metadata.partial && parents.get(node.key) === '') confirmedTargets.add(node.key)
    }
    for (const edge of relationsByKey.values()) {
      const child = nodesByKey.get(edge.childKey)
      if (edge.exact === true && parents.get(edge.childKey) === edge.parentKey
        && child?.role === 'child' && !child.metadata.partial
        && (confirmedTargets.has(edge.parentKey) || checkpoint(edge.parentKey))) {
        confirmedTargets.add(edge.childKey)
        targetRelations.add(edge)
      }
    }
    const replaced = key => key !== replacements.get(key) && confirmedTargets.has(replacements.get(key))
    archivedKeys = archivedKeys.filter(replaced)
    removedMemberKeys = removedMemberKeys.filter(replaced)
  }
  const removed = new Set([...archivedKeys, ...removedMemberKeys])
  const providerHealth = codexDesktopBridge?.streamProviderHealth(current.providerHealth?.codex) || current.providerHealth?.codex
  const healthChanged = providerHealth !== current.providerHealth?.codex
  const hasActivity = options.unreadOnly !== true && entries.some((entry) => entry.readStateOnly !== true)
  const hasUnread = [...nodesByKey.values()].some((node) => node.unread?.known === true)
  const hasInteraction = interactions.length > 0 || interactionSets.length > 0
  const hasPlanArtifact = [...nodesByKey.values()].some((node) => node.planArtifact?.sequence > 0)
  const hasTopology = (hasActivity && nodesByKey.size > 0) || removedMemberKeys.length > 0
  const membershipGeneration = removed.size
    ? Math.max(companionEvidenceSequenceV7(currentLanes.membership) + 1, companionEvidenceSequenceV7(source.receivedAt, Date.now()))
    : companionEvidenceSequenceV7(currentLanes.membership)
  const laneGenerations = {
    membership: membershipGeneration,
    activity: hasActivity ? generation : companionEvidenceSequenceV7(currentLanes.activity),
    interaction: hasInteraction ? generation : companionEvidenceSequenceV7(currentLanes.interaction),
    unread: hasUnread ? generation : companionEvidenceSequenceV7(currentLanes.unread),
    planArtifact: hasPlanArtifact ? generation : companionEvidenceSequenceV7(currentLanes.planArtifact),
    metadata: companionEvidenceSequenceV7(currentLanes.metadata),
    topology: hasTopology ? generation : companionEvidenceSequenceV7(currentLanes.topology)
  }
  const evidence = createCompanionEvidenceBatchV7({
    provider: 'codex',
    nodes: [...nodesByKey.values()],
    interactions,
    interactionSets,
    relations: [...relationsByKey.values()],
    laneGenerations,
    removedKeys: { membership: [...removed] },
    removedRelationChildKeys: removedMemberKeys,
    health: providerHealth?.status
  })
  const batch = evidence && targetedMembership && removed.size
    ? selectCodexEvidenceMembers(evidence, key => !removed.has(key), true)
    : evidence
  if (!batch || (!entries.length && !archivedKeys.length && !removedMemberKeys.length && !hasInteraction && !healthChanged)) {
    recordCompanionProbeGate('codex-activity-v7-gate', 'empty-delta', {
      generation,
      inventoryChanged: source.inventoryChanged === true
    })
    return source.inventoryChanged === true
  }
  const beforeRevision = current.packageRevision
  const input = {
    acceptedAt: source.receivedAt, codexGeneration: generation,
    sourceLaneGenerations: { codex: laneGenerations },
    evidenceBatches: { codex: batch },
    providerHealth: { codex: providerHealth }
  }
  if (!targetedMembership) retirePendingCodexMembers([...removed])
  const checkMembership = !inventoryVerified || Boolean(targetedMembership)
  const present = new Set(checkMembership ? [] : batch.nodes.filter(node => !node.metadata.partial).map(node => node.key))
  const memberKnown = key => present.has(key) || confirmedTargets.has(key) || checkpoint(key)
  const deferRemovals = !inventoryVerified && !targetedMembership
  const deferred = selectCodexEvidenceMembers(batch, key => !memberKnown(key), deferRemovals)
  const edgeKnown = edge => targetRelations.has(edge) || checkpoint(edge.childKey) && memberKnown(edge.parentKey)
  if (checkMembership) deferred.relations = batch.relations.filter(edge => !edgeKnown(edge))
  if (hasCodexMemberEvidence(deferred)) {
    retainCodexActivity(deferred, generation, source.sourceFingerprint)
    const admitted = selectCodexEvidenceMembers(batch, memberKnown, !deferRemovals)
    if (checkMembership) {
      admitted.relations = batch.relations.filter(edgeKnown)
    }
    if (deferRemovals) {
      const membership = companionEvidenceSequenceV7(currentLanes.membership)
      admitted.channels.membership.generation = membership
      input.sourceLaneGenerations.codex = { ...laneGenerations, membership }
    }
    input.evidenceBatches.codex = admitted
    if (!hasCodexMemberEvidence(input.evidenceBatches.codex) && !healthChanged) return 'buffered'
  }
  const published = publishCompanionEvidenceBatchesV3(input)
  if (published) {
    if (targetedMembership) retirePendingCodexMembers([...removed])
  } else {
    if (!targetedMembership) retainCodexActivity(input.evidenceBatches.codex, generation, source.sourceFingerprint)
    scheduleCodexNativeInventoryCoverage()
  }
  const canonical = companionTaskKernel?.getPackage?.()
  const changed = Boolean(published && canonical?.packageRevision !== beforeRevision)
  runtimeDiagnostics.record({
    level: changed ? 'info' : 'debug',
    scope: 'task-push',
    event: 'codex-evidence-v7',
    outcome: published ? changed ? 'accepted' : 'semantic-noop' : 'rejected',
    durationMs: Date.now() - startedAt,
    slowMs: 50,
    count: nodesByKey.size,
    cache: 'provider-direct',
    details: {
      generation,
      entryCount: entries.length,
      interactionCount: interactions.length,
      archivedCount: archivedKeys.length,
      removedMemberCount: removedMemberKeys.length,
      packageRevision: canonical?.packageRevision || beforeRevision
    }
  })
  if (!published && targetedMembership) return false
  return published && !hasCodexMemberEvidence(deferred) ? true : 'buffered'
}

function applyClaudeStateToCompanionKernel() {
  const startedAt = Date.now()
  const current = companionTaskKernel?.getPackage?.()
  if (!current?.enabled || !companionTaskKernel.isProviderCached('claude') || !claudeBridge?.readCodeStateSnapshot) {
    recordCompanionProbeGate('claude-state-v7-gate', 'prerequisite-missing', {
      packageComplete: current?.complete === true,
      providerEnabled: current?.providers?.claude === true,
      readerAvailable: Boolean(claudeBridge?.readCodeStateSnapshot)
    })
    return false
  }
  let snapshot
  try { snapshot = claudeBridge.readCodeStateSnapshot({ now: Date.now() }) } catch {
    runtimeDiagnostics.record({
      level: 'error',
      scope: 'task-push',
      event: 'claude-evidence-v7',
      outcome: 'failed',
      code: 'provider-read-failed',
      durationMs: Date.now() - startedAt,
      slowMs: 50,
      cache: 'provider-direct'
    })
    return false
  }
  const source = codexRecord(snapshot)
  const generation = companionEvidenceSequenceV7(source.generation, source.stateGeneration)
  const currentLanes = codexRecord(current.sourceLaneGenerations?.claude)
  if (!generation || generation <= companionEvidenceSequenceV7(currentLanes.activity) || !Array.isArray(source.sessions)) {
    recordCompanionProbeGate('claude-state-v7-gate', 'stale-or-invalid', {
      generation,
      currentGeneration: companionEvidenceSequenceV7(currentLanes.activity),
      sessionsAvailable: Array.isArray(source.sessions)
    })
    return false
  }
  const persisted = companionPersistedTaskState()
  const dynamicCutoff = Date.now() - companionTaskConfiguration().dynamicTaskWindowHours * 60 * 60 * 1_000
  const nodes = []
  const interactions = []
  const interactionSets = []
  const relations = []
  const topologyGeneration = Math.max(
    companionEvidenceSequenceV7(currentLanes.topology) + 1,
    generation
  )
  let order = 0
  const hostSuppressedKeys = []
  for (const session of source.sessions) {
    const sessionId = typeof session?.sessionId === 'string' ? session.sessionId : ''
    // A session running as a CodexHost harness child is the same conversation
    // as its Host thread. While the Host roster carries that thread, the Host
    // status is the sole authority: retire the native row instead of letting
    // two lanes publish contradictory phases. Roster gone → native row returns.
    if (codexhostDiscovery?.isExternalThreadId?.(session?.codexhostThreadId) === true) {
      hostSuppressedKeys.push(`claude:${sessionId}`)
      continue
    }
    const unreadKnown = companionClaudeUnreadSnapshot.available === true
    const unread = unreadKnown && companionClaudeUnreadSnapshot.ids.has(sessionId)
    const evidence = companionClaudeEvidenceV7(session, unread, {
      persisted,
      dynamicCutoff,
      order,
      acceptedAt: source.readAt,
      topologyGeneration,
      unreadKnown,
      unreadSequence: companionEvidenceSequenceV7(
        companionClaudeUnreadSnapshot.generation,
        companionClaudeUnreadSnapshot.readAt
      ),
      authority: 'provider-live'
    })
    nodes.push(...evidence.nodes)
    interactions.push(...evidence.interactions)
    interactionSets.push(...evidence.interactionSets)
    relations.push(...evidence.relations)
    order += evidence.nodes.length
  }
  // A retirement only lands on an advancing membership lane; bump it exactly
  // when a Host-suppressed session still has a live native task to retire.
  const hostRemovalKeys = hostSuppressedKeys.filter((key) =>
    (Array.isArray(current.tasks) ? current.tasks : []).some((task) => task?.key === key && task?.provider === 'claude'))
  const laneGenerations = {
    membership: hostRemovalKeys.length
      ? Math.max(companionEvidenceSequenceV7(currentLanes.membership) + 1, generation)
      : companionEvidenceSequenceV7(currentLanes.membership),
    activity: generation,
    interaction: generation,
    unread: companionEvidenceSequenceV7(currentLanes.unread),
    planArtifact: companionEvidenceSequenceV7(currentLanes.planArtifact),
    metadata: companionEvidenceSequenceV7(currentLanes.metadata),
    topology: topologyGeneration
  }
  const batch = createCompanionEvidenceBatchV7({
    provider: 'claude',
    nodes,
    interactions,
    interactionSets,
    relations,
    laneGenerations,
    ...(hostRemovalKeys.length ? { removedKeys: { membership: hostRemovalKeys } } : {}),
    health: current.providerHealth?.claude?.status
  })
  const beforeRevision = current.packageRevision
  const published = publishCompanionEvidenceBatchesV3({
    acceptedAt: source.readAt,
    sourceLaneGenerations: { claude: laneGenerations },
    evidenceBatches: { claude: batch }
  })
  const canonical = companionTaskKernel?.getPackage?.()
  const changed = Boolean(published && canonical?.packageRevision !== beforeRevision)
  runtimeDiagnostics.record({
    level: changed ? 'info' : 'debug',
    scope: 'task-push',
    event: 'claude-evidence-v7',
    outcome: published ? changed ? 'accepted' : 'semantic-noop' : 'rejected',
    durationMs: Date.now() - startedAt,
    slowMs: 50,
    count: nodes.length,
    cache: 'provider-direct',
    details: {
      generation,
      topologyGeneration,
      sessionCount: source.sessions.length,
      packageRevision: canonical?.packageRevision || beforeRevision
    }
  })
  return changed
}

async function applyClaudeUnreadToCompanionKernel() {
  const startedAt = Date.now()
  let current = companionTaskKernel?.getPackage?.()
  if (!current?.enabled || !companionTaskKernel.isProviderCached('claude') || !claudeBridge?.readCodeUnread) {
    recordCompanionProbeGate('claude-unread-v7-gate', 'prerequisite-missing', {
      packageComplete: current?.complete === true,
      providerEnabled: current?.providers?.claude === true,
      readerAvailable: Boolean(claudeBridge?.readCodeUnread)
    })
    return false
  }
  const epoch = companionTaskKernel.providerEpoch('claude')
  let snapshot
  try { snapshot = await Promise.resolve(claudeBridge.readCodeUnread()) } catch {
    runtimeDiagnostics.record({
      level: 'error',
      scope: 'task-push',
      event: 'claude-unread-v7',
      outcome: 'failed',
      code: 'provider-read-failed',
      durationMs: Date.now() - startedAt,
      slowMs: 50,
      cache: 'provider-direct'
    })
    return false
  }
  if (epoch !== companionTaskKernel.providerEpoch('claude')) return false
  current = companionTaskKernel.getPackage()
  const source = codexRecord(snapshot)
  if (!Array.isArray(source.ids)) return false
  const generation = companionEvidenceSequenceV7(source.generation, source.readAt)
  const currentLanes = codexRecord(current.sourceLaneGenerations?.claude)
  if (!generation || generation <= companionEvidenceSequenceV7(currentLanes.unread)) return false
  const previousIds = companionClaudeUnreadSnapshot.available
    ? new Set(companionClaudeUnreadSnapshot.ids)
    : new Set()
  const ids = new Set(source.ids.filter((value) => typeof value === 'string'))
  // The unread file is a complete set. Canonical membership supplies only the
  // identities that must receive an explicit false; no phase or UI state is
  // read back into Provider evidence.
  const canonicalSessionIds = (Array.isArray(current.tasks) ? current.tasks : [])
    .filter((task) => task?.provider === 'claude' && task?.role !== 'child' && typeof task.key === 'string' && task.key.startsWith('claude:'))
    .map((task) => task.key.slice('claude:'.length))
  const affected = new Set([...previousIds, ...ids, ...canonicalSessionIds])
  companionClaudeUnreadSnapshot = {
    ids,
    generation: Number(source.generation) || 0,
    readAt: companionEvidenceSequenceV7(source.readAt, Date.now()),
    available: true
  }
  const nodes = [...affected].map((sessionId) => createCompanionEvidenceNodeV7({
    provider: 'claude',
    key: `claude:${sessionId}`,
    family: `claude:${sessionId}`,
    role: 'root',
    observation: companionUnknownObservationV7({
      unreadKnown: true,
      unread: ids.has(sessionId),
      unreadSequence: generation
    }),
    metadata: companionProviderMetadataV7({
      kind: 'claude-session',
      actionAlias: sessionId,
      revisionAt: 1,
      membershipRevision: 1,
      visibilityRevision: 1,
      metadataRevision: 1
    }),
    metadataPartial: true,
    capabilities: [],
    standaloneEligible: true
  })).filter(Boolean)
  const laneGenerations = {
    membership: companionEvidenceSequenceV7(currentLanes.membership),
    activity: companionEvidenceSequenceV7(currentLanes.activity),
    interaction: companionEvidenceSequenceV7(currentLanes.interaction),
    unread: generation,
    planArtifact: companionEvidenceSequenceV7(currentLanes.planArtifact),
    metadata: companionEvidenceSequenceV7(currentLanes.metadata),
    topology: companionEvidenceSequenceV7(currentLanes.topology)
  }
  const batch = createCompanionEvidenceBatchV7({
    provider: 'claude',
    nodes,
    laneGenerations,
    health: current.providerHealth?.claude?.status
  })
  const beforeRevision = current.packageRevision
  const published = publishCompanionEvidenceBatchesV3({
    acceptedAt: source.readAt,
    sourceLaneGenerations: { claude: laneGenerations },
    evidenceBatches: { claude: batch }
  })
  const canonical = companionTaskKernel?.getPackage?.()
  const changed = Boolean(published && canonical?.packageRevision !== beforeRevision)
  runtimeDiagnostics.record({
    level: changed ? 'info' : 'debug',
    scope: 'task-push',
    event: 'claude-unread-v7',
    outcome: published ? changed ? 'accepted' : 'semantic-noop' : 'rejected',
    durationMs: Date.now() - startedAt,
    slowMs: 50,
    count: ids.size,
    cache: 'provider-direct',
    details: { generation, affectedCount: affected.size, packageRevision: canonical?.packageRevision || beforeRevision }
  })
  return changed
}

function applyClaudeInventoryDeltaToCompanionKernel(delta) {
  const startedAt = Date.now()
  const source = codexRecord(delta)
  const current = companionTaskKernel?.getPackage?.()
  if (!current?.enabled || !companionTaskKernel.isProviderCached('claude') || !Array.isArray(source.mutations)) {
    queueCompanionHostReconciliation('claude')
    return false
  }
  const currentLanes = codexRecord(current.sourceLaneGenerations?.claude)
  const membershipGeneration = Math.max(
    companionEvidenceSequenceV7(currentLanes.membership) + 1,
    companionEvidenceSequenceV7(source.acceptedAt, Date.now())
  )
  const topologyGeneration = companionEvidenceSequenceV7(currentLanes.topology)
  const persisted = companionPersistedTaskState()
  const dynamicCutoff = Date.now() - companionTaskConfiguration().dynamicTaskWindowHours * 60 * 60 * 1_000
  const nodes = []
  const interactions = []
  const interactionSets = []
  const relations = []
  const removedKeys = []
  let exact = true
  let order = 0
  for (const value of source.mutations) {
    const mutation = codexRecord(value)
    const key = typeof mutation.key === 'string' ? mutation.key : ''
    if (!key.startsWith('claude:')) { exact = false; continue }
    if (mutation.mutation === 'remove' || mutation.mutation === 'archived') {
      removedKeys.push(key)
      continue
    }
    if (mutation.mutation !== 'upsert' || !mutation.session) { exact = false; continue }
    // Host-suppressed conversation: the CodexHost lane owns this row while the
    // Host roster carries its thread; a metadata upsert must not resurrect it.
    if (codexhostDiscovery?.isExternalThreadId?.(mutation.session?.codexhostThreadId) === true) {
      removedKeys.push(key)
      continue
    }
    const sessionId = typeof mutation.session.sessionId === 'string' ? mutation.session.sessionId : key.slice('claude:'.length)
    const unreadKnown = companionClaudeUnreadSnapshot.available === true
    const unread = unreadKnown && companionClaudeUnreadSnapshot.ids.has(sessionId)
    const existingTask = (Array.isArray(current.tasks) ? current.tasks : [])
      .find((task) => task?.key === key && task?.provider === 'claude')
    const evidence = companionClaudeEvidenceV7(mutation.session, unread, {
      persisted,
      dynamicCutoff,
      order,
      acceptedAt: membershipGeneration,
      topologyGeneration,
      unreadKnown,
      unreadSequence: companionEvidenceSequenceV7(
        companionClaudeUnreadSnapshot.generation,
        companionClaudeUnreadSnapshot.readAt
      ),
      metadataOnly: true,
      capabilities: [
        'open',
        ...(existingTask?.providerCapabilities?.archive === true || existingTask?.capabilities?.archive === true
          ? ['archive']
          : [])
      ],
      authority: 'provider-live'
    })
    nodes.push(...evidence.nodes)
    interactions.push(...evidence.interactions)
    interactionSets.push(...evidence.interactionSets)
    relations.push(...evidence.relations)
    order += evidence.nodes.length
  }
  if (!exact) {
    queueCompanionHostReconciliation('claude')
    return false
  }
  const laneGenerations = {
    membership: membershipGeneration,
    // Older senders may still attach state-shaped fields to a metadata callback,
    // but this adapter treats the row as metadata-only. Its mutation generation
    // must never move activity/interaction/unread/topology waterlines: doing so
    // can make the next real state generation permanently stale.
    activity: companionEvidenceSequenceV7(currentLanes.activity),
    interaction: companionEvidenceSequenceV7(currentLanes.interaction),
    unread: companionEvidenceSequenceV7(currentLanes.unread),
    planArtifact: companionEvidenceSequenceV7(currentLanes.planArtifact),
    metadata: membershipGeneration,
    topology: companionEvidenceSequenceV7(currentLanes.topology)
  }
  const batch = createCompanionEvidenceBatchV7({
    provider: 'claude',
    nodes,
    interactions,
    interactionSets,
    relations,
    laneGenerations,
    removedKeys: { membership: removedKeys },
    health: current.providerHealth?.claude?.status
  })
  const beforeRevision = current.packageRevision
  const published = publishCompanionEvidenceBatchesV3({
    acceptedAt: source.acceptedAt,
    sourceLaneGenerations: { claude: laneGenerations },
    evidenceBatches: { claude: batch }
  })
  const canonical = companionTaskKernel?.getPackage?.()
  const changed = Boolean(published && canonical?.packageRevision !== beforeRevision)
  runtimeDiagnostics.record({
    level: changed ? 'info' : 'debug',
    scope: 'task-push',
    event: 'claude-inventory-v7',
    outcome: published ? changed ? 'accepted' : 'semantic-noop' : 'rejected',
    durationMs: Date.now() - startedAt,
    slowMs: 50,
    count: source.mutations.length,
    cache: 'provider-direct',
    details: {
      mutationGeneration: companionEvidenceSequenceV7(source.generation),
      membershipGeneration,
      topologyGeneration: laneGenerations.topology,
      activityGeneration: laneGenerations.activity,
      interactionGeneration: laneGenerations.interaction,
      unreadGeneration: laneGenerations.unread,
      removedCount: removedKeys.length,
      packageRevision: canonical?.packageRevision || beforeRevision
    }
  })
  return changed
}

function queueCompanionHostReconciliation(provider, retryIfBusy = true) {
  const base = companionTaskKernel?.getPackage()
  if (!base?.enabled || base.providers[provider] !== true) return Promise.resolve(null)
  const epoch = companionTaskKernel.providerEpoch(provider)
  if (epoch === undefined) return Promise.resolve(null)
  const inFlight = companionHostReconcileInFlight.get(provider)
  if (inFlight) {
    if (inFlight.epoch === epoch) {
      if (retryIfBusy) companionHostReconcilePendingProviders.add(provider)
      return inFlight.operation
    }
    if (provider !== 'codex') {
      return inFlight.operation.then(() => queueCompanionHostReconciliation(provider, false))
    }
    companionHostReconcilePendingProviders.delete(provider)
  }
  const startedAt = Date.now()
  const isCurrent = () => epoch === companionTaskKernel.providerEpoch(provider)
  const operation = Promise.resolve()
    .then(() => isCurrent()
      ? preflightCompanionTaskPackageV7({ providers: { [provider]: true }, isCurrent })
      : null)
    .then((draft) => {
      if (!draft) return null
      const current = companionTaskKernel.getPackage()
      const batch = draft.evidenceBatches[provider]
      const result = companionTaskKernel.publishEvidence?.({
        ...draft,
        providers: current.providers,
        complete: current.complete,
        focusedKey: current.focusedKey,
        sourceGenerations: { ...current.sourceGenerations, [provider]: draft.sourceGenerations[provider] },
        sourceLaneGenerations: { ...current.sourceLaneGenerations, [provider]: draft.sourceLaneGenerations[provider] },
        providerHealth: { ...current.providerHealth, [provider]: draft.providerHealth[provider] },
        evidenceBatches: Object.fromEntries(companionProviderOrder.map(id => [id, id === provider
          ? batch
          : createCompanionEvidenceBatchV7({
            provider: id, laneGenerations: current.sourceLaneGenerations[id], health: current.providerHealth[id]?.status
          })]))
      }, { provider, epoch })
      if (result && provider === 'codex' && batch.channels.membership.complete) {
        const roots = new Set(result.tasks.filter((task) => task.provider === 'codex').map((task) => task.key))
        for (const key of companionCodexOpenEntries.keys()) if (!roots.has(key)) companionCodexOpenEntries.delete(key)
      }
      runtimeDiagnostics.record({
        level: result ? 'info' : 'error',
        scope: 'task-recovery',
        event: 'provider-cache-publication',
        outcome: result ? 'accepted' : 'rejected',
        provider,
        durationMs: Date.now() - startedAt,
        slowMs: 500,
        count: batch?.nodes.length || 0,
        cache: 'cold-read',
        packageRevision: result?.packageRevision,
        details: {
          cached: companionTaskKernel.isProviderCached(provider),
          complete: result?.complete === true,
          cycleCount: result?.views.cycleKeys.length || 0,
          taskCount: result?.tasks.length || 0
        }
      })
      return result
    })
    .catch(() => {
      runtimeDiagnostics.record({
        scope: 'task-recovery',
        event: 'reconciliation',
        outcome: 'failed',
        code: 'provider-read-failed',
        durationMs: Date.now() - startedAt,
        slowMs: 500,
        level: 'error',
        cache: 'cold-read'
      })
      return undefined
    })
    .finally(() => {
      if (companionHostReconcileInFlight.get(provider)?.operation !== operation) return
      companionHostReconcileInFlight.delete(provider)
      if (companionHostReconcilePendingProviders.delete(provider)) {
        queueMicrotask(() => queueCompanionHostReconciliation(provider, false))
      }
    })
  companionHostReconcileInFlight.set(provider, { epoch, operation })
  return operation
}

if (companionTaskKernel) {
  codexActivityListeners.add(applyCodexActivityToCompanionKernel)
  try { companionClaudeStateDispose = claudeBridge?.watchCodeState?.(() => applyClaudeStateToCompanionKernel()) || null } catch {}
  try {
    companionClaudeInventoryDispose = claudeBridge?.watchCodeSessions?.((delta) => {
      applyClaudeInventoryDeltaToCompanionKernel(delta)
      // Membership publishes synchronously above. A separate microtask lets
      // the state lane correlate the newly indexed member without coupling the
      // mutation result or its generation to phase/interaction/topology.
      queueMicrotask(() => applyClaudeStateToCompanionKernel())
    }) || null
  } catch {}
  try { companionClaudeUnreadDispose = claudeBridge?.watchCodeUnread?.(() => { void applyClaudeUnreadToCompanionKernel() }) || null } catch {}
  try { companionCursorEventDispose = cursorBridge?.watchEvents?.(() => queueCompanionHostReconciliation('cursor')) || null } catch {}
  try { companionCursorInventoryDispose = cursorBridge?.watchInventory?.(() => queueCompanionHostReconciliation('cursor')) || null } catch {}
  try { companionOrcaInventoryDispose = orcaBridge?.watchInventory?.(() => queueCompanionHostReconciliation('orca'), { isEnabled: () => companionTaskConfiguration().providers.orca }) || null } catch {}
  if (process.type === 'renderer' && globalThis.utools) {
    companionTaskKernel.warmPendingProviders()
  }
}

function runtimeIdentityHandshake(input = {}) {
  const expected = input && typeof input === 'object' ? input : {}
  const actual = {
    hostAssetId: typeof runtimeIdentityArtifact?.hostAssetId === 'string' ? runtimeIdentityArtifact.hostAssetId : '',
    rendererAssetId: typeof runtimeIdentityArtifact?.rendererAssetId === 'string' ? runtimeIdentityArtifact.rendererAssetId : '',
    kernelRevision: companionTaskKernel?.revision || '',
    registryRevision: companionTaskKernel?.registryRevision || '',
    topologyRevision: companionTaskKernel?.topologyRevision || '',
    taskPackageRevision: companionTaskKernel?.packageRevision || '',
    commandRevision: companionTaskKernel?.commandRevision || '',
    subscribeRevision: companionTaskKernel?.subscribeRevision || '',
    ackRevision: companionTaskKernel?.ackRevision || ''
  }
  const expectation = {
    hostAssetId: typeof expected.hostAssetId === 'string' ? expected.hostAssetId : '',
    rendererAssetId: typeof expected.rendererAssetId === 'string' ? expected.rendererAssetId : '',
    kernelRevision: typeof expected.kernelRevision === 'string' ? expected.kernelRevision : '',
    registryRevision: typeof expected.registryRevision === 'string' ? expected.registryRevision : '',
    topologyRevision: typeof expected.topologyRevision === 'string' ? expected.topologyRevision : '',
    taskPackageRevision: typeof expected.taskPackageRevision === 'string' ? expected.taskPackageRevision : '',
    commandRevision: typeof expected.commandRevision === 'string' ? expected.commandRevision : '',
    subscribeRevision: typeof expected.subscribeRevision === 'string' ? expected.subscribeRevision : '',
    ackRevision: typeof expected.ackRevision === 'string' ? expected.ackRevision : ''
  }
  const wasCompatible = runtimeIdentityCompatible
  runtimeIdentityCompatible = runtimeIdentityArtifact?.revision === RUNTIME_IDENTITY_REVISION
    && runtimeIdentityArtifact?.artifactState === 'artifact-ready'
    && Object.keys(actual).every((key) => actual[key] && actual[key] === expectation[key])
    && typeof companionTaskKernel?.dispatchCommand === 'function'
    && typeof companionTaskKernel?.subscribe === 'function'
    && typeof companionTaskKernel?.acknowledge === 'function'
  if (runtimeIdentityCompatible && !wasCompatible) mainRuntimeWindowGeneration += 1
  const result = {
    revision: RUNTIME_IDENTITY_REVISION,
    status: runtimeIdentityCompatible ? 'host-loaded' : 'reload-required',
    expected: expectation,
    actual, artifactState: runtimeIdentityArtifact?.artifactState === 'artifact-ready' ? 'artifact-ready' : 'missing', builtAt: typeof runtimeIdentityArtifact?.builtAt === 'string' ? runtimeIdentityArtifact.builtAt : '', builtAtLocal: typeof runtimeIdentityArtifact?.builtAtLocal === 'string' ? runtimeIdentityArtifact.builtAtLocal : '', packageVersion: typeof runtimeIdentityArtifact?.packageVersion === 'string' ? runtimeIdentityArtifact.packageVersion : '',
    kernelRevision: actual.kernelRevision,
    taskPackageRevision: actual.taskPackageRevision,
    message: runtimeIdentityCompatible
      ? 'uTools 主机已加载当前构建'
      : `Preload ${actual.hostAssetId || 'unknown'} / UI ${expectation.hostAssetId || 'unknown'}，需要重新接入或重载`,
    ...(runtimeIdentityLoadError ? { errorCode: 'identity-missing' } : {})
  }
  const diagnosticFingerprint = JSON.stringify({
    status: result.status,
    builtAt: result.builtAt,
    actual,
    expectation,
    artifactState: runtimeIdentityArtifact?.artifactState || 'missing'
  })
  if (diagnosticFingerprint !== runtimeIdentityDiagnosticFingerprint) {
    runtimeIdentityDiagnosticFingerprint = diagnosticFingerprint
    companionTaskStateBridge?.acknowledgeHost(result.status, mainRuntimeWindowGeneration)
    recordCompanionDiagnosticEvent({
      level: 'info',
      scope: 'runtime-identity',
      event: 'runtime-identity-handshake',
      outcome: result.status,
      details: {
        actualHostAssetId: actual.hostAssetId,
        actualRendererAssetId: actual.rendererAssetId,
        expectedHostAssetId: expectation.hostAssetId,
        expectedRendererAssetId: expectation.rendererAssetId,
        actualKernelRevision: actual.kernelRevision,
        expectedKernelRevision: expectation.kernelRevision,
        actualRegistryRevision: actual.registryRevision,
        expectedRegistryRevision: expectation.registryRevision,
        actualTopologyRevision: actual.topologyRevision,
        expectedTopologyRevision: expectation.topologyRevision,
        actualTaskPackageRevision: actual.taskPackageRevision,
        expectedTaskPackageRevision: expectation.taskPackageRevision,
        actualCommandRevision: actual.commandRevision,
        expectedCommandRevision: expectation.commandRevision,
        actualSubscribeRevision: actual.subscribeRevision,
        expectedSubscribeRevision: expectation.subscribeRevision,
        actualAckRevision: actual.ackRevision,
        expectedAckRevision: expectation.ackRevision,
        windowGeneration: mainRuntimeWindowGeneration,
        builtAt: result.builtAt,
        coreVersion: runtimeIdentityArtifact?.coreVersion,
        artifactState: runtimeIdentityArtifact?.artifactState || 'missing'
      }
    })
  }
  return result
}

function runtimeIdentityTaskFailure(outcome = 'failed') {
  return {
    outcome,
    errorCode: 'reload-required',
    message: 'Preload 与 UI 运行身份不一致，需要重新接入或重载'
  }
}

if (globalThis.utools && typeof globalThis.utools.onPluginEnter === 'function') {
  globalThis.utools.onPluginEnter((action) => {
    const freezeSpan = freezeTrace.begin('main.plugin-enter')
    try {
    codexFloatBridge?.handlePluginEnter?.(action)
    // 快速任务查看的载体是宿主自己拥有的悬浮子窗口，不依赖 Renderer 挂载。
    // 冷启动直接激活，避免"全局快捷键第一次按没反应、第二次才生效"。
    const quickEntryConsumed = (action && action.code === 'eypc-companion-quick')
      ? Boolean(codexFloatBridge?.activate({ command: 'quick' }))
      : false
    const consumedByKernel = quickEntryConsumed || Boolean(companionTaskKernel?.handleEnter(action))
    runtimeDiagnostics.record({
      level: 'info',
      scope: 'plugin-lifecycle',
      event: 'plugin-enter',
      outcome: consumedByKernel ? 'kernel-consumed' : 'renderer-dispatched',
      details: {
        consumedByKernel,
        quickEntryConsumed,
        hasAction: Boolean(action),
        // Plugin feature code only (a fixed identifier from plugin.json), so a
        // log reader can tell which silent entry was pressed.
        featureCode: typeof action?.code === 'string' ? action.code.slice(0, 80) : ''
      }
    })
    if (consumedByKernel) {
      // Task intents are consumed by the process-owned Kernel even while its
      // shared preflight is still in flight. A later Alt+Tab mount therefore
      // cannot replay the same silent shortcut.
      lastEnterPayload = null
      return
    }
    ensureCodexInventoryMembershipWatchers({ reconcile: false })
    lastEnterPayload = action || null
    for (const listener of enterPayloadListeners) {
      try {
        listener(lastEnterPayload)
      } catch {}
    }

    } finally { freezeTrace.end(freezeSpan) }
  })
}

if (globalThis.utools && typeof globalThis.utools.onPluginOut === 'function') {
  globalThis.utools.onPluginOut((isKill) => {
    runtimeDiagnostics.record({
      level: 'info',
      scope: 'plugin-lifecycle',
      event: 'plugin-out',
      outcome: isKill ? 'process-exit' : 'background-hidden',
      details: { isKill: Boolean(isKill), floatPersistent: Boolean(codexFloatBridge?.diagnostics()?.health?.persistent) }
    })
    // Float's own kill-vs-hide decision (health timer, desired-visibility flag,
    // window teardown) lives behind `handleHostVisibility` now -- this handler
    // forwards the raw host signal rather than reaching into Float internals.
    codexFloatBridge?.handleHostVisibility(isKill)
    if (isKill) {
      codexActivityListeners.delete(applyCodexActivityToCompanionKernel)
      try { companionClaudeStateDispose?.() } catch {}
      try { companionClaudeInventoryDispose?.() } catch {}
      try { companionClaudeUnreadDispose?.() } catch {}
      try { companionCursorEventDispose?.() } catch {}
      try { companionCursorInventoryDispose?.() } catch {}
      try { companionOrcaInventoryDispose?.() } catch {}
      companionClaudeStateDispose = null
      companionClaudeInventoryDispose = null
      companionClaudeUnreadDispose = null
      companionCursorEventDispose = null
      companionCursorInventoryDispose = null
      companionOrcaInventoryDispose = null
      closeCodexInventoryMembershipWatchers()
      companionTaskStateBridge?.close()
      try { require('./companion/appearance-preview-bridge.cjs').stop(companionTaskKernel) } catch {}; companionTaskKernel?.close()
      codexEnvironmentBridge?.shutdownCodexEnvironmentActions()
      closeCodexActionRunner()
      closeCodexConnections({ force: true })
      return
    }
    // mainHide/background exit is a visibility transition, not a process
    // boundary. Keep the App Server session, aliases and latest-Turn cache hot
    // for the next global shortcut. Feature disable and onPluginOut(true) still
    // own session teardown; Renderer disposal only detaches its navigation lease.
  })
}

const CODEX_ACTION_HOST_RUNTIME_REVISION = 'action-host-v2-exact-argv-target'
const codexEnvironmentActionSessions = new Map()
let codexActionDeferredServerClose = false
let codexEnvironmentShuttingDown = false

// route-3 (RAW-169) closure rewrite. Constructed here, right after its own
// session/lifecycle state, because construction has no cross-domain ordering
// requirement (unlike archive/float, this domain never touches
// `companionTaskKernel`). `codexEnvironmentActionSessions` (Map) is injected
// by reference -- the entry's own `shouldDeferCodexActionServerClose` and
// `codexActionRunnerCatalogProjection` (Action Runner panel domain) read it
// directly too. `codexEnvironmentShuttingDown` (primitive `let`) needs both
// read and write across the boundary, so it is injected as a getter/setter
// pair instead. `resolveCodexEnvironmentTargetCwd` and
// `codexEnvironmentSessionKey` stay in the entry (both used directly by
// `codexActionRunnerCatalogProjection`) and are injected as function
// dependencies, same as `pushCodexActionRunnerSnapshot` and
// `flushCodexActionDeferredServerClose`. A failed load degrades every public
// method to the shape documented at the `window.eypcPlatform.codex` wiring
// below and the `onPluginOut` call site.
let codexEnvironmentBridge = null
try {
  let environmentBridgeModule = null
  try {
    environmentBridgeModule = require('./codex/environment-bridge.cjs')
  } catch {}
  if (!environmentBridgeModule) {
    const bases = [
      typeof __dirname === 'string' ? __dirname : '',
      typeof process !== 'undefined' && process.cwd ? process.cwd() : ''
    ].filter(Boolean)
    for (const base of Array.from(new Set(bases))) {
      try {
        environmentBridgeModule = require(path.join(base, 'codex', 'environment-bridge.cjs'))
        break
      } catch {}
    }
  }
  if (typeof environmentBridgeModule?.createCodexEnvironmentBridge === 'function') {
    codexEnvironmentBridge = environmentBridgeModule.createCodexEnvironmentBridge({
      fs,
      path,
      os,
      process,
      crypto,
      spawn,
      run,
      codexEnvironmentToml,
      codexCommandValidation,
      codexActionAuthorization,
      codexRunDatabase,
      ensureCodexActionRunDatabase,
      persistCodexActionRun,
      codexActionRunMemorySnapshot,
      codexActionLogStream,
      codexActionConsumeDecodedLog,
      codexActionFlushLog,
      codexActionUsableFile,
      codexActionPackageManagerEntry,
      codexActionRuntimeProjection,
      pushCodexActionRunnerSnapshot,
      flushCodexActionDeferredServerClose,
      isShuttingDown: () => codexEnvironmentShuttingDown,
      setShuttingDown: (value) => { codexEnvironmentShuttingDown = value },
      codexEnvironmentActionSessions,
      actionHostRuntimeRevision: CODEX_ACTION_HOST_RUNTIME_REVISION,
      resolveCodexEnvironmentTargetCwd,
      codexEnvironmentSessionKey
    })
  }
} catch { codexEnvironmentBridge = null }

function codexEnvironmentTargetId(input) {
  const projectKey = String(input?.projectKey || '')
  if (!projectKey) return ''
  if (input?.kind === 'project') return projectKey
  const executionCwd = path.resolve(String(input?.executionCwd || ''))
  return `cat_${crypto.createHash('sha256').update(`codex-action-target\0${projectKey}\0${executionCwd}`).digest('hex').slice(0, 32)}`
}

function resolveCodexEnvironmentTargetCwd(targetAlias) {
  const now = Date.now()
  if (typeof targetAlias !== 'string') return { errorCode: 'invalid-request', message: '目标别名无效' }
  if (/^ct_[A-Za-z0-9_-]{16,80}$/.test(targetAlias)) {
    const entry = codexThreadActions.get(targetAlias)
    if (!entry || entry.expiresAt <= now) return { errorCode: 'stale-alias', message: '会话动作已失效，请刷新后重试' }
    try {
      const registry = readCodexNativeRegistry()
      if (!entry.sourceFingerprint || entry.sourceFingerprint !== registry.fingerprint) {
        return { errorCode: 'stale-alias', message: '会话动作已失效，请刷新后重试' }
      }
      const byKey = entry.projectKey && entry.projectKey !== 'chats'
        ? registry.projects.find((item) => item.key === entry.projectKey)
        : null
      const byAssignment = registry.projectById.get(registry.assignments.get(entry.threadId)) || null
      const project = byKey || byAssignment
      const roots = (project?.roots || []).filter((root) => {
        try { return fs.statSync(path.join(root, '.codex', 'environments')).isDirectory() } catch { return false }
      })
      if (roots.length !== 1) {
        return roots.length > 1
          ? { errorCode: 'ambiguous-root', message: '项目存在多个 Environment 根目录，请先消除歧义' }
          : { errorCode: 'cwd-missing', message: '项目未配置 Environment 根目录' }
      }
      const executionCwd = codexNormalizeNativeRoot(entry.cwd)
      if (!executionCwd) return { errorCode: 'cwd-missing', message: '会话缺少精确工作目录，请刷新后重试' }
      try {
        if (!fs.statSync(executionCwd).isDirectory()) return { errorCode: 'cwd-missing', message: '会话工作目录已失效，请刷新后重试' }
      } catch {
        return { errorCode: 'cwd-missing', message: '会话工作目录已失效，请刷新后重试' }
      }
      const target = { configRoot: roots[0], executionCwd, projectKey: project.key, kind: 'task' }
      return { ...target, targetId: codexEnvironmentTargetId(target) }
    } catch {}
    return { errorCode: 'cwd-missing', message: '无法解析会话工作目录' }
  }
  if (/^cp_[A-Za-z0-9_-]{16,80}$/.test(targetAlias)) {
    const entry = codexProjectActions.get(targetAlias)
    if (!entry || entry.expiresAt <= now) return { errorCode: 'stale-alias', message: '项目动作已失效，请刷新后重试' }
    if (entry.kind === 'chats' || entry.projectKey === 'chats') return { errorCode: 'unsupported-target', message: 'Chats 分组没有项目根目录' }
    try {
      const registry = readCodexNativeRegistry()
      if (!entry.sourceFingerprint || entry.sourceFingerprint !== registry.fingerprint) {
        return { errorCode: 'stale-alias', message: '项目动作已失效，请刷新后重试' }
      }
      const project = registry.projectById.get(entry.projectId) || registry.projects.find((item) => item.key === entry.projectKey)
      const roots = (project?.roots || []).filter((root) => {
        try { return fs.statSync(path.join(root, '.codex', 'environments')).isDirectory() } catch { return false }
      })
      if (roots.length === 1) {
        const target = { configRoot: roots[0], executionCwd: roots[0], projectKey: project.key, kind: 'project' }
        return { ...target, targetId: codexEnvironmentTargetId(target) }
      }
      if (roots.length > 1) return { errorCode: 'ambiguous-root', message: '项目存在多个 Environment 根目录，请先消除歧义' }
    } catch {}
    return { errorCode: 'cwd-missing', message: '无法解析项目根目录' }
  }
  return { errorCode: 'invalid-request', message: '目标别名无效' }
}

function codexEnvironmentSessionKey(targetId, environmentId, actionId) {
  return `${targetId}\0${environmentId}\0${actionId}`
}

function shouldDeferCodexActionServerClose() {
  if (codexEnvironmentShuttingDown) return false
  if (codexActionRunnerVisible) return true
  if (codexActionRunnerCatalog?.loading === true) return true
  return [...codexEnvironmentActionSessions.values()].some((session) => session?.state === 'running' || session?.state === 'stopping')
}

function flushCodexActionDeferredServerClose() {
  if (!codexActionDeferredServerClose || shouldDeferCodexActionServerClose()) return false
  codexActionDeferredServerClose = false
  closeCodexServer()
  return true
}

function codexActionRunnerPreferences() {
  const stored = globalThis.utools?.dbStorage?.getItem?.(CODEX_ACTION_RUNNER_STORAGE_KEY)
  const source = codexRecord(stored)
  const runtimeByProject = {}
  for (const [projectKey, value] of Object.entries(codexRecord(source.runtimeByProject)).slice(0, 100)) {
    const preference = codexRecord(value)
    if (!projectKey || projectKey.length > 160 || preference.mode !== 'manual' || typeof preference.candidateId !== 'string' || !preference.candidateId) continue
    runtimeByProject[projectKey] = { mode: 'manual', candidateId: preference.candidateId.slice(0, 120) }
  }
  return {
    pinned: source.pinned === true,
    view: source.view === 'archived' ? 'archived' : 'records',
    selectedLaneId: typeof source.selectedLaneId === 'string' ? source.selectedLaneId.slice(0, 300) : '',
    bounds: codexRecord(source.bounds),
    runtimeByProject
  }
}

function ensureCodexActionRunnerPreferencesLoaded() {
  if (codexActionRunnerPreferenceLoaded) return
  codexActionRunnerPreference = { ...codexActionRunnerPreference, ...codexActionRunnerPreferences() }
  codexActionRunnerPreferenceLoaded = true
}

function writeCodexActionRunnerPreferences() {
  const payload = { version: 1, ...codexActionRunnerPreference }
  try {
    if (codexActionRunnerAlive() && typeof codexActionRunnerWindow.getBounds === 'function') payload.bounds = codexActionRunnerWindow.getBounds()
    return globalThis.utools?.dbStorage?.setItem?.(CODEX_ACTION_RUNNER_STORAGE_KEY, payload) !== false
  } catch { return false }
}

function codexActionRunnerAlive() {
  if (!codexActionRunnerWindow) return false
  try { return typeof codexActionRunnerWindow.isDestroyed !== 'function' || !codexActionRunnerWindow.isDestroyed() } catch { return false }
}

function codexActionRunDatabasePath() {
  return codexRunDatabase ? codexRunDatabase.codexActionRunDatabasePath() : ''
}

function enforceCodexActionRunRetention(database) {
  if (codexRunDatabase) codexRunDatabase.enforceCodexActionRunRetention(database)
}

function ensureCodexActionRunDatabase() {
  return codexRunDatabase ? codexRunDatabase.ensureCodexActionRunDatabase() : null
}

function persistCodexActionRun(run) {
  if (codexRunDatabase) codexRunDatabase.persistCodexActionRun(run)
}

function codexActionRunMemorySnapshot() {
  return codexRunDatabase ? codexRunDatabase.codexActionRunMemorySnapshot() : []
}

function sanitizeCodexActionLogText(text, privatePaths = []) {
  return codexLogRedaction ? codexLogRedaction.sanitizeCodexActionLogText(text, privatePaths) : ''
}

function codexActionFlushLog(run) {
  if (codexLogStream) codexLogStream.codexActionFlushLog(run)
}

function codexActionQueueSafeLog(run, stream, text) {
  if (codexLogStream) codexLogStream.codexActionQueueSafeLog(run, stream, text)
}

function codexActionLogStream(run, stream, privatePaths) {
  return codexLogStream ? codexLogStream.codexActionLogStream(run, stream, privatePaths) : null
}

function codexActionConsumeDecodedLog(run, stream, state, decoded, final = false) {
  if (codexLogStream) codexLogStream.codexActionConsumeDecodedLog(run, stream, state, decoded, final)
}

function codexActionUsableFile(candidate) {
  return codexNodeRuntimeHelpers ? codexNodeRuntimeHelpers.usableFile(candidate) : ''
}

function codexActionProbeNodeVersion(candidate) {
  return codexNodeRuntimeHelpers ? codexNodeRuntimeHelpers.probeNodeVersion(candidate) : ''
}

function codexActionSemverParts(version) {
  return codexNodeRuntimeHelpers ? codexNodeRuntimeHelpers.semverParts(version) : [0, 0, 0]
}

function codexActionCompareNodeCandidates(left, right) {
  return codexNodeRuntimeHelpers ? codexNodeRuntimeHelpers.compareNodeCandidates(left, right) : 0
}

function codexActionNvmRoots() {
  return codexNodeRuntimeHelpers ? codexNodeRuntimeHelpers.nvmRoots() : []
}

function codexActionNodeRuntimeCandidates(force = false) {
  return codexNodeRuntimeHelpers ? codexNodeRuntimeHelpers.nodeRuntimeCandidates(force) : []
}

function codexActionReadVersionToken(filePath, nvmrc = false) {
  return codexNodeRuntimeHelpers ? codexNodeRuntimeHelpers.readVersionToken(filePath, nvmrc) : { present: false, token: '' }
}

function codexActionProjectNodeHint(projectRoot) {
  return codexNodeRuntimeHelpers ? codexNodeRuntimeHelpers.projectNodeHint(projectRoot) : { present: false, token: '', source: '' }
}

function codexActionReadNvmAlias(root, token) {
  return codexNodeRuntimeHelpers ? codexNodeRuntimeHelpers.readNvmAlias(root, token) : ''
}

function codexActionResolveNodeToken(token, candidates, roots, depth = 0) {
  return codexNodeRuntimeHelpers ? codexNodeRuntimeHelpers.resolveNodeToken(token, candidates, roots, depth) : null
}

function codexActionRuntimePreference(projectKey) {
  ensureCodexActionRunnerPreferencesLoaded()
  const source = codexRecord(codexActionRunnerPreference.runtimeByProject)[projectKey]
  const preference = codexRecord(source)
  return preference.mode === 'manual' && typeof preference.candidateId === 'string' && preference.candidateId
    ? { mode: 'manual', candidateId: preference.candidateId.slice(0, 120) }
    : { mode: 'auto', candidateId: '' }
}

function codexActionRuntimeProjection(projectKey, projectRoot, force = false) {
  if (codexActionRuntimeProjectionModule) {
    return codexActionRuntimeProjectionModule.codexActionRuntimeProjection(projectKey, projectRoot, force)
  }
  const preference = codexActionRuntimePreference(projectKey)
  return {
    preference,
    resolved: null,
    public: {
      mode: preference.mode,
      state: 'unavailable',
      selectedCandidateId: preference.candidateId || undefined,
      candidates: [],
      message: '未检测到可用的 NVM 或系统 Node'
    }
  }
}

function codexActionPackageManagerEntry(runtime, name) {
  return codexNodeRuntimeHelpers ? codexNodeRuntimeHelpers.packageManagerEntry(runtime, name) : ''
}

function codexActionRunnerCatalogProjection() {
  return {
    ...codexActionRunnerCatalog,
    capabilities: ['node-runtime-selection-v1', 'log-cursor-v1', 'explicit-window-geometry-v1'],
    projects: (codexActionRunnerCatalog.projects || []).map((project) => {
      const { targetAlias, targetId, ...publicProject } = project
      const resolved = typeof targetAlias === 'string' && targetAlias ? resolveCodexEnvironmentTargetCwd(targetAlias) : null
      const nodeRuntime = resolved && !resolved.errorCode
        ? codexActionRuntimeProjection(project.key, resolved.executionCwd).public
        : { mode: codexActionRuntimePreference(project.key).mode, state: 'unavailable', candidates: codexActionNodeRuntimeCandidates().map((candidate) => ({ id: candidate.id, label: candidate.label, version: candidate.version, source: candidate.source })), message: '项目工作目录不可用' }
      return {
        ...publicProject,
        nodeRuntime,
        environments: (project.environments || []).map((environment) => ({
          ...environment,
          actions: (environment.actions || []).map((action) => {
            const session = codexEnvironmentActionSessions.get(codexEnvironmentSessionKey(targetId || project.key, environment.id, action.id))
            const state = session?.state === 'running' || session?.state === 'stopping' ? session.state : action.state === 'confirm-required' ? 'confirm-required' : 'idle'
            return { ...action, state }
          })
        }))
      }
    })
  }
}

function pushCodexActionRunnerSnapshot(message = '') {
  ensureCodexActionRunDatabase()
  if (!codexActionRunnerAlive()) return false
  const catalog = codexActionRunnerCatalogProjection()
  const selectedLaneId = typeof catalog.selectedLaneId === 'string' ? catalog.selectedLaneId : ''
  const snapshot = {
    version: 1,
    catalog,
    ...(codexActionRunnerQuickJumpBindings === undefined ? {} : { quickJumpBindings: codexActionRunnerQuickJumpBindings }),
    capabilities: ['node-runtime-selection-v1', 'log-cursor-v1', 'explicit-window-geometry-v1'],
    runs: codexActionRunMemorySnapshot().map((run) => ({
      version: 1,
      runId: run.runId,
      laneId: run.laneId,
      projectKey: run.projectKey,
      projectName: run.projectName,
      environmentId: run.environmentId,
      environmentName: run.environmentName,
      actionId: run.actionId,
      actionName: run.actionName,
      risk: run.risk,
      status: run.status,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      exitCode: run.exitCode,
      archivedAt: run.archivedAt,
      // Logs are cursor-hydrated through the dedicated log channel. Repeated
      // state/catalog snapshots must stay bounded and never resend full output.
      logText: '',
      logBytes: run.logBytes,
      logLines: run.logLines,
      message: run.message,
      cursor: run.cursor || 0,
      runtimeMode: run.runtimeMode,
      runtimeSource: run.runtimeSource,
      runtimeVersion: run.runtimeVersion,
      runtimeLabel: run.runtimeLabel
    })),
    selectedLaneId,
    view: codexActionRunnerPreference.view,
    pinned: codexActionRunnerPreference.pinned,
    loading: catalog.loading === true,
    message: message || catalog.message || '',
    generatedAt: Date.now()
  }
  try { codexActionRunnerWindow.webContents.send(CODEX_ACTION_RUNNER_CHANNELS.snapshot, snapshot); return true } catch { return false }
}

function syncCodexActionRunnerQuickJumpBindings(value) {
  let bindings
  if (value !== undefined) {
    if (!Array.isArray(value) || value.length > 32) return
    bindings = value.map(codexRecord).map(({ actionId, shortcutId, when, weight }) => ({ actionId, shortcutId, when, weight }))
    if (!bindings.every(({ actionId, shortcutId, when, weight }) => (
      (actionId === 'quickJump.openForward' || actionId === 'quickJump.openBackward')
      && typeof shortcutId === 'string' && shortcutId.trim() && shortcutId !== '*' && shortcutId.length <= 80
      && typeof when === 'string' && when.length <= 1024 && Number.isFinite(weight)
    ))) return
  }
  if (JSON.stringify(bindings) === JSON.stringify(codexActionRunnerQuickJumpBindings)) return
  codexActionRunnerQuickJumpBindings = bindings
  if (codexActionRunnerAlive()) pushCodexActionRunnerSnapshot()
}

function codexActionRunnerDevelopmentEntry() {
  const href = typeof globalThis.location?.href === 'string' ? globalThis.location.href : ''
  return /^http:\/\/127\.0\.0\.1:8092(?:\/|$)/.test(href) ? 'http://127.0.0.1:8092/action.html' : ''
}

// Shared with the Float bridge (injected into it as a dependency): resolving
// "which display is this point/position on" and validating a resize-corner
// token are generic window-geometry concerns, not Action Runner- or
// Float-specific, so they stay here rather than living inside either domain.
function floatDisplayForPoint(point) {
  const utools = globalThis.utools
  try {
    if (utools && typeof utools.getDisplayNearestPoint === 'function') {
      const display = utools.getDisplayNearestPoint(point)
      if (display) return display
    }
  } catch {}
  return { id: 'primary', workArea: { x: 0, y: 0, width: 1440, height: 900 }, bounds: { x: 0, y: 0, width: 1440, height: 900 } }
}

function floatDisplayForPosition(position) {
  const utools = globalThis.utools
  if (position && position.displayId && utools && typeof utools.getAllDisplays === 'function') {
    try {
      const match = utools.getAllDisplays().find((display) => String(display.id) === String(position.displayId))
      if (match) return match
    } catch {}
  }
  let point = { x: 720, y: 450 }
  try {
    if (utools && typeof utools.getCursorScreenPoint === 'function') point = utools.getCursorScreenPoint()
  } catch {}
  return floatDisplayForPoint(point)
}

function validCodexResizeCorner(value) {
  return value === 'top-left' || value === 'top-right' || value === 'bottom-left' || value === 'bottom-right'
}

function clampCodexActionRunnerBounds(bounds, display) {
  return codexRunnerBounds ? codexRunnerBounds.clampCodexActionRunnerBounds(bounds, display) : { x: 0, y: 0, width: 980, height: 640 }
}

function resizeCodexActionRunnerBounds(start, screenX, screenY) {
  return codexRunnerBounds ? codexRunnerBounds.resizeCodexActionRunnerBounds(start, screenX, screenY) : start.bounds
}

function createCodexActionRunner() {
  const utools = globalThis.utools
  if (!utools || typeof utools.createBrowserWindow !== 'function') return false
  ensureCodexActionRunnerPreferencesLoaded()
  const bounds = codexRecord(codexActionRunnerPreference.bounds)
  const validBounds = Number.isFinite(bounds.x) && Number.isFinite(bounds.y) && Number.isFinite(bounds.width) && Number.isFinite(bounds.height)
  const initialDisplay = validBounds ? floatDisplayForPoint({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }) : floatDisplayForPosition(null)
  const initialBounds = clampCodexActionRunnerBounds(validBounds ? bounds : { width: 980, height: 640 }, initialDisplay)
  const developmentEntry = codexActionRunnerDevelopmentEntry()
  let redirected = false
  const ready = () => {
    try {
      codexActionRunnerWindow.setAlwaysOnTop(codexActionRunnerPreference.pinned === true, 'floating')
      codexActionRunnerWindow.show()
      codexActionRunnerWindow.focus?.()
      codexActionRunnerVisible = true
    } catch {}
    pushCodexActionRunnerSnapshot()
  }
  try {
    codexActionRunnerWindow = utools.createBrowserWindow('action.html', {
      show: false,
      title: 'EyPc Action Runner',
      ...initialBounds,
      minWidth: CODEX_ACTION_RUNNER_MIN_WIDTH,
      minHeight: CODEX_ACTION_RUNNER_MIN_HEIGHT,
      backgroundColor: '#080d19',
      frame: false,
      transparent: false,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      closable: false,
      alwaysOnTop: codexActionRunnerPreference.pinned === true,
      skipTaskbar: false,
      autoHideMenuBar: true,
      webPreferences: { preload: 'action-preload.js' }
    }, () => {
      if (developmentEntry && !redirected && typeof codexActionRunnerWindow?.loadURL === 'function') {
        redirected = true
        try {
          const loading = codexActionRunnerWindow.loadURL(developmentEntry)
          if (loading && typeof loading.then === 'function') loading.then(ready).catch(ready)
          return
        } catch {}
      }
      ready()
    })
    return true
  } catch {
    codexActionRunnerWindow = null
    return false
  }
}

function activateCodexActionRunner(payload) {
  const source = codexRecord(payload)
  if (typeof source.laneId === 'string' && source.laneId) codexActionRunnerCatalog = { ...codexActionRunnerCatalog, selectedLaneId: source.laneId }
  if (!codexActionRunnerAlive() && !createCodexActionRunner()) return false
  try {
    codexActionRunnerWindow.show()
    codexActionRunnerWindow.focus?.()
    codexActionRunnerWindow.restore?.()
    codexActionRunnerVisible = true
  } catch { return false }
  pushCodexActionRunnerSnapshot()
  return true
}

function syncCodexActionRunnerCatalog(catalog) {
  const source = codexRecord(catalog)
  if (source.version !== 1 || !Array.isArray(source.projects)) return false
  codexActionRunnerCatalog = { ...source, version: 1, projects: source.projects.slice(0, 100) }
  pushCodexActionRunnerSnapshot()
  flushCodexActionDeferredServerClose()
  return true
}

function readCodexActionRunnerPreference() {
  ensureCodexActionRunnerPreferencesLoaded()
  return {
    selectedLaneId: typeof codexActionRunnerPreference.selectedLaneId === 'string'
      ? codexActionRunnerPreference.selectedLaneId.slice(0, 300)
      : ''
  }
}

function updateCodexActionRunnerPreference(payload) {
  const source = codexRecord(payload)
  if (typeof source.pinned === 'boolean') codexActionRunnerPreference.pinned = source.pinned
  if (source.view === 'records' || source.view === 'archived') codexActionRunnerPreference.view = source.view
  if (typeof source.selectedLaneId === 'string' && source.selectedLaneId) {
    codexActionRunnerPreference.selectedLaneId = source.selectedLaneId.slice(0, 300)
    codexActionRunnerCatalog = { ...codexActionRunnerCatalog, selectedLaneId: codexActionRunnerPreference.selectedLaneId }
  }
  const runtime = codexRecord(source.runtime)
  if (typeof runtime.projectKey === 'string' && runtime.projectKey && (codexActionRunnerCatalog.projects || []).some((project) => project.key === runtime.projectKey)) {
    const runtimeByProject = { ...codexRecord(codexActionRunnerPreference.runtimeByProject) }
    if (runtime.mode === 'auto') {
      delete runtimeByProject[runtime.projectKey]
    } else if (runtime.mode === 'manual' && typeof runtime.candidateId === 'string') {
      const candidate = codexActionNodeRuntimeCandidates(true).find((item) => item.id === runtime.candidateId)
      if (!candidate) return false
      runtimeByProject[runtime.projectKey] = { mode: 'manual', candidateId: candidate.id }
    }
    codexActionRunnerPreference.runtimeByProject = runtimeByProject
  }
  try { codexActionRunnerWindow?.setAlwaysOnTop?.(codexActionRunnerPreference.pinned, 'floating') } catch {}
  writeCodexActionRunnerPreferences()
  pushCodexActionRunnerSnapshot()
  return true
}

function setCodexActionRunArchived(input) {
  ensureCodexActionRunDatabase()
  const runId = typeof input?.runId === 'string' ? input.runId : ''
  const run = codexRunDatabase ? codexRunDatabase.findCodexActionRun(runId) : undefined
  if (!run) return Promise.resolve({ ok: false, message: '未找到执行记录' })
  if (!['completed', 'failed', 'stopped', 'interrupted'].includes(run.status)) return Promise.resolve({ ok: false, message: '仅已结束记录可归档' })
  run.archivedAt = input?.archived === true ? Date.now() : undefined
  persistCodexActionRun(run)
  pushCodexActionRunnerSnapshot(run.archivedAt ? '已归档' : '已恢复')
  return Promise.resolve({ ok: true })
}

function closeCodexActionRunner() {
  writeCodexActionRunnerPreferences()
  codexActionRunnerDrag = null
  codexActionRunnerResize = null
  if (codexActionRunnerAlive()) {
    codexActionRunnerForceClose = true
    try { codexActionRunnerWindow.close() } catch {}
  }
  codexActionRunnerWindow = null
  codexActionRunnerVisible = false
  codexActionRunnerForceClose = false
  flushCodexActionDeferredServerClose()
}

function validCodexActionRunnerSender(event) {
  if (!codexActionRunnerAlive()) return false
  const expected = codexActionRunnerWindow?.webContents?.id
  const actual = event && Number.isFinite(event.senderId) ? event.senderId : event?.sender?.id
  return Number.isFinite(expected) && Number.isFinite(actual) && expected === actual
}

function installCodexActionRunnerIpc() {
  const ipc = electronIpcRenderer()
  if (!ipc || typeof ipc.on !== 'function') return
  const allowed = new Set([
    'codex.actionRunner.run',
    'codex.actionRunner.stop',
    'codex.actionRunner.run.archive',
    'codex.actionRunner.run.restore',
    'codex.actionRunner.preference.update',
    'codex.actionRunner.runtime.update',
    'codex.actionRunner.project.reorder',
    'codex.actionRunner.hotkey.configure'
  ])
  ipc.on(CODEX_ACTION_RUNNER_CHANNELS.action, (event, payload) => {
    if (!validCodexActionRunnerSender(event)) return
    const source = codexRecord(payload)
    const actionId = typeof source.actionId === 'string' ? source.actionId : ''
    if (!allowed.has(actionId)) return
    const args = codexRecord(source.args)
    for (const listener of codexActionRunnerActionListeners) {
      try { listener({ actionId, args }) } catch {}
    }
  })
  ipc.on(CODEX_ACTION_RUNNER_CHANNELS.snapshotRequest, (event) => {
    if (validCodexActionRunnerSender(event)) pushCodexActionRunnerSnapshot()
  })
  ipc.on(CODEX_ACTION_RUNNER_CHANNELS.logRequest, (event, payload) => {
    if (!validCodexActionRunnerSender(event) || !codexActionRunnerAlive()) return
    const requestEnvelope = normalizeHostChildEnvelopeV7(payload, 'action', CODEX_ACTION_RUNNER_CHANNELS.logRequest)
    if (!requestEnvelope) return
    const source = codexRecord(requestEnvelope.payload)
    const runId = typeof source.runId === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(source.runId)
      ? source.runId
      : ''
    const requestedCursor = Number.isSafeInteger(source.cursor) && source.cursor >= 0 ? source.cursor : 0
    if (!runId) return
    const run = codexActionRunMemorySnapshot().find((candidate) => candidate.runId === runId)
    if (!run || requestedCursor === Number(run.cursor || 0)) return
    const logPayload = {
        version: 1,
        runId,
        cursor: Number(run.cursor || 0),
        baseCursor: requestedCursor,
        reset: true,
        stream: 'system',
        text: String(run.logText || ''),
        receivedAt: Date.now()
    }
    const responseEnvelope = createHostChildEnvelopeV7('action', CODEX_ACTION_RUNNER_CHANNELS.log, logPayload, {
      requestId: requestEnvelope.requestId,
      payloadRevision: Number(run.cursor || 0),
      logCursor: Number(run.cursor || 0)
    })
    if (!responseEnvelope) return
    try { codexActionRunnerWindow.webContents.send(CODEX_ACTION_RUNNER_CHANNELS.log, responseEnvelope) } catch {}
  })
  ipc.on(CODEX_ACTION_RUNNER_CHANNELS.hide, (event) => {
    if (!validCodexActionRunnerSender(event) || !codexActionRunnerAlive()) return
    codexActionRunnerDrag = null
    codexActionRunnerResize = null
    writeCodexActionRunnerPreferences()
    try { codexActionRunnerWindow.hide() } catch {}
    codexActionRunnerVisible = false
    flushCodexActionDeferredServerClose()
  })
  ipc.on(CODEX_ACTION_RUNNER_CHANNELS.dragStart, (event, payload) => {
    if (!validCodexActionRunnerSender(event) || codexActionRunnerResize || !codexActionRunnerAlive() || typeof codexActionRunnerWindow.getBounds !== 'function') return
    const point = codexRecord(payload)
    if (!Number.isFinite(point.screenX) || !Number.isFinite(point.screenY)) return
    codexActionRunnerDrag = { pointerX: point.screenX, pointerY: point.screenY, bounds: codexActionRunnerWindow.getBounds() }
  })
  ipc.on(CODEX_ACTION_RUNNER_CHANNELS.dragMove, (event, payload) => {
    if (!validCodexActionRunnerSender(event) || !codexActionRunnerDrag || !codexActionRunnerAlive()) return
    const point = codexRecord(payload)
    if (!Number.isFinite(point.screenX) || !Number.isFinite(point.screenY)) return
    const candidate = {
      ...codexActionRunnerDrag.bounds,
      x: codexActionRunnerDrag.bounds.x + point.screenX - codexActionRunnerDrag.pointerX,
      y: codexActionRunnerDrag.bounds.y + point.screenY - codexActionRunnerDrag.pointerY
    }
    const display = floatDisplayForPoint({ x: candidate.x + candidate.width / 2, y: candidate.y + candidate.height / 2 })
    try { codexActionRunnerWindow.setBounds(clampCodexActionRunnerBounds(candidate, display)) } catch {}
  })
  ipc.on(CODEX_ACTION_RUNNER_CHANNELS.dragEnd, (event) => {
    if (!validCodexActionRunnerSender(event) || !codexActionRunnerDrag) return
    codexActionRunnerDrag = null
    writeCodexActionRunnerPreferences()
  })
  ipc.on(CODEX_ACTION_RUNNER_CHANNELS.resizeStart, (event, payload) => {
    if (!validCodexActionRunnerSender(event) || codexActionRunnerDrag || codexActionRunnerResize || !codexActionRunnerAlive() || typeof codexActionRunnerWindow.getBounds !== 'function') return
    const point = codexRecord(payload)
    if (!Number.isFinite(point.screenX) || !Number.isFinite(point.screenY) || !validCodexResizeCorner(point.corner)) return
    const bounds = codexActionRunnerWindow.getBounds()
    const display = floatDisplayForPoint({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 })
    codexActionRunnerResize = { pointerX: point.screenX, pointerY: point.screenY, bounds: { ...bounds }, display, corner: point.corner }
  })
  ipc.on(CODEX_ACTION_RUNNER_CHANNELS.resizeMove, (event, payload) => {
    if (!validCodexActionRunnerSender(event) || !codexActionRunnerResize || !codexActionRunnerAlive()) return
    const point = codexRecord(payload)
    if (!Number.isFinite(point.screenX) || !Number.isFinite(point.screenY)) return
    try { codexActionRunnerWindow.setBounds(resizeCodexActionRunnerBounds(codexActionRunnerResize, point.screenX, point.screenY)) } catch {}
  })
  ipc.on(CODEX_ACTION_RUNNER_CHANNELS.resizeEnd, (event) => {
    if (!validCodexActionRunnerSender(event) || !codexActionRunnerResize) return
    codexActionRunnerResize = null
    writeCodexActionRunnerPreferences()
  })
  ipc.on(CODEX_ACTION_RUNNER_CHANNELS.resizeCancel, (event) => {
    if (!validCodexActionRunnerSender(event) || !codexActionRunnerResize || !codexActionRunnerAlive()) return
    const bounds = codexActionRunnerResize.bounds
    codexActionRunnerResize = null
    try { codexActionRunnerWindow.setBounds(bounds) } catch {}
  })
}

installCodexActionRunnerIpc()

function publicClaudeTaskSnapshot(value) {
  if (!value || typeof value !== 'object') return value
  const { topologyComplete: _topologyComplete, ...snapshot } = value
  return {
    ...snapshot,
    sessions: (Array.isArray(value.sessions) ? value.sessions : []).map((session) => {
      if (!session || typeof session !== 'object') return session
      const { subagents: _subagents, topologyComplete: _sessionTopologyComplete, ...publicSession } = session
      return publicSession
    })
  }
}

function publicClaudeMutationDelta(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.mutations)) return value
  return {
    ...value,
    mutations: value.mutations.map((mutation) => mutation && typeof mutation === 'object' && mutation.session
      ? { ...mutation, session: publicClaudeTaskSnapshot({ sessions: [mutation.session] })?.sessions?.[0] }
      : mutation)
  }
}

function publicCursorTaskSnapshot(value) {
  if (!value || typeof value !== 'object') return value
  const { topologyComplete: _topologyComplete, ...snapshot } = value
  return {
    ...snapshot,
    sessions: (Array.isArray(value.sessions) ? value.sessions : []).map((session) => {
      if (!session || typeof session !== 'object') return session
      const { subagents: _subagents, ...publicSession } = session
      return publicSession
    })
  }
}

window.eypcPlatform = {
  diagnostics: {
    revision: runtimeDiagnostics.revision,
    snapshot: () => runtimeDiagnostics.snapshot(),
    record: (event) => recordCompanionDiagnosticEvent(event),
    configure: (settings) => runtimeDiagnostics.configure(settings),
    codexOpenBenchmark: (input) => codexDesktopOpenObservation?.controlBenchmark(codexRecord(input))
      || { outcome: 'unavailable', errorCode: 'benchmark-disabled' },
    openDirectory: () => openRuntimeDiagnosticsDirectory(),
    openFile: () => openRuntimeDiagnosticsFile(),
    clear: () => clearRuntimeDiagnosticsFiles()
  },
  runtimeIdentity: {
    revision: RUNTIME_IDENTITY_REVISION,
    get: () => ({
      revision: RUNTIME_IDENTITY_REVISION,
      status: 'artifact-ready',
      hostAssetId: runtimeIdentityArtifact?.hostAssetId || '',
      rendererAssetId: runtimeIdentityArtifact?.rendererAssetId || '', artifactState: runtimeIdentityArtifact?.artifactState === 'artifact-ready' ? 'artifact-ready' : 'missing', builtAt: typeof runtimeIdentityArtifact?.builtAt === 'string' ? runtimeIdentityArtifact.builtAt : '', builtAtLocal: typeof runtimeIdentityArtifact?.builtAtLocal === 'string' ? runtimeIdentityArtifact.builtAtLocal : '', packageVersion: typeof runtimeIdentityArtifact?.packageVersion === 'string' ? runtimeIdentityArtifact.packageVersion : '',
      kernelRevision: companionTaskKernel?.revision || '',
      registryRevision: companionTaskKernel?.registryRevision || '',
      topologyRevision: companionTaskKernel?.topologyRevision || '',
      taskPackageRevision: companionTaskKernel?.packageRevision || '',
      commandRevision: companionTaskKernel?.commandRevision || '',
      subscribeRevision: companionTaskKernel?.subscribeRevision || '',
      ackRevision: companionTaskKernel?.ackRevision || '',
      loadError: runtimeIdentityLoadError
    }),
    handshake: runtimeIdentityHandshake
  },
  storage: {
    getState: readState,
    setState: writeState,
    getMqttArchive: readMqttArchive,
    setMqttArchive: writeMqttArchive,
    mutateMqttArchive,
    getMqttStorageStatus,
    getMqttSecrets: readMqttSecrets,
    setMqttSecrets: writeMqttSecrets
  },
  ports: {
    scan: scanPorts,
    kill: killProcess
  },
  windows: {
    capabilities: (...args) => windowSubsystem
      ? windowSubsystem.capabilities(...args)
      : Promise.resolve(unavailableWindowCapability(`窗口子系统未加载：${windowSubsystemLoadError || 'unknown error'}`)),
    list: (...args) => windowSubsystem
      ? windowSubsystem.list(...args)
      : Promise.resolve({ capability: unavailableWindowCapability('窗口子系统未加载'), windows: [], completeness: 'partial' }),
    probeInstance: (...args) => windowSubsystem
      ? windowSubsystem.probeInstance(...args)
      : Promise.resolve({ status: 'indeterminate', instanceId: String(args[0] && args[0].instanceId || ''), liveness: 'indeterminate', reason: 'unsupported' }),
    activate: (...args) => windowSubsystem ? windowSubsystem.activate(...args) : Promise.resolve({ outcome: 'unsupported', message: '窗口桥接实现不可用' }),
    alwaysOnTop: (...args) => windowSubsystem ? windowSubsystem.alwaysOnTop(...args) : Promise.resolve({ outcome: 'unsupported', message: '窗口桥接实现不可用' }),
    close: (...args) => windowSubsystem ? windowSubsystem.close(...args) : Promise.resolve({ outcome: 'unsupported', message: '窗口桥接实现不可用' }),
    terminate: (...args) => windowSubsystem ? windowSubsystem.terminate(...args) : Promise.resolve({ outcome: 'unsupported', message: '窗口桥接实现不可用' }),
    openPermissionSettings: (...args) => windowSubsystem ? windowSubsystem.openPermissionSettings(...args) : Promise.resolve(false)
  },
  claude: {
    inspect: () => claudeBridge ? claudeBridge.inspect() : claudeUnavailable('environment'),
    readSnapshot: (...args) => claudeBridge ? claudeBridge.readSnapshot(...args) : claudeUnavailable('snapshot'),
    // Explicitly authorized App quota authority. The Controller feature-detects
    // this method so an older preload degrades the quota lane alone.
    readQuotaFallback: (...args) => claudeBridge ? claudeBridge.readQuotaFallback(...args) : Promise.resolve(null),
    // Exact App Code-mode inventory. Older mixed Desktop/CLI ports are not
    // exposed: a long-lived stale preload degrades this lane instead of
    // reintroducing Cowork or CLI-only cards.
    readCodeSnapshot: (...args) => claudeBridge
      ? Promise.resolve(claudeBridge.readCodeSnapshot(...args)).then(publicClaudeTaskSnapshot)
      : { version: 2, revision: '', sessions: [], truncated: false, readAt: Date.now() },
    readCodeStateSnapshot: (...args) => claudeBridge
      ? Promise.resolve(claudeBridge.readCodeStateSnapshot(...args)).then(publicClaudeTaskSnapshot)
      : {
          version: 2,
          revision: '',
          sessions: [],
          truncated: false,
          readAt: Date.now(),
          generation: 0,
          source: 'none',
          freshness: { readAt: Date.now(), newestEvidenceAt: 0 },
          compatibility: 'unsupported',
          stateGeneration: 0,
          stateCompatibility: 'unsupported'
        },
    // Null when the app has never written a usage sample, which the Controller
    // treats as "no freshness source", not as an error.
    readPlanUsage: (...args) => claudeBridge ? claudeBridge.readPlanUsage(...args) : null,
    readCodeUnread: (...args) => claudeBridge ? claudeBridge.readCodeUnread(...args) : Promise.resolve(null),
    watchCodeSessions: (listener) => claudeBridge
      ? claudeBridge.watchCodeSessions((delta) => listener?.(publicClaudeMutationDelta(delta)))
      : (() => {}),
    watchCodeState: (...args) => claudeBridge ? claudeBridge.watchCodeState(...args) : (() => {}),
    watchCodeUnread: (...args) => claudeBridge ? claudeBridge.watchCodeUnread(...args) : (() => {}),
    // Push lane for hook-queue appends. Returns a disposer in every case, so a
    // caller never has to branch on whether the bridge loaded.
    watchEvents: (...args) => claudeBridge ? claudeBridge.watchEvents(...args) : (() => {}),
    readAppPresence: () => claudeBridge
      ? claudeBridge.readAppPresence()
      : Promise.resolve({ status: 'unknown', pid: 0, appId: '', instanceId: '', startToken: '', verifiedAt: 0 }),
    install: (...args) => claudeBridge ? claudeBridge.install(...args) : claudeUnavailable('result'),
    uninstall: (...args) => claudeBridge ? claudeBridge.uninstall(...args) : claudeUnavailable('result'),
    openTask: (...args) => runtimeIdentityCompatible
      ? claudeBridge ? claudeBridge.openTask(...args) : Promise.resolve(claudeUnavailable('open'))
      : Promise.resolve({ ...runtimeIdentityTaskFailure(), confirmsRead: false }),
    archiveCodeSession: (...args) => runtimeIdentityCompatible
      ? claudeBridge ? claudeBridge.archiveCodeSession(...args) : Promise.resolve(claudeUnavailable('archive'))
      : Promise.resolve(runtimeIdentityTaskFailure()),
    diagnostics: () => ({
      ...(claudeBridge && typeof claudeBridge.diagnostics === 'function' ? claudeBridge.diagnostics() : {}),
      revision: claudeBridge ? claudeBridge.revision : '',
      loaded: Boolean(claudeBridge),
      loadError: claudeBridgeLoadError
    }),
    close: () => { if (claudeBridge) claudeBridge.close() }
  },
  cursor: {
    inspect: () => cursorBridge ? cursorBridge.inspect() : cursorUnavailable('environment'),
    readInventory: () => cursorBridge
      ? Promise.resolve(cursorBridge.readInventory()).then(publicCursorTaskSnapshot)
      : cursorUnavailable('inventory'),
    readHookState: () => cursorBridge && typeof cursorBridge.readHookState === 'function'
      ? cursorBridge.readHookState().map((value) => ({
          sessionId: typeof value?.sessionId === 'string' ? value.sessionId : '',
          phase: typeof value?.phase === 'string' ? value.phase : '',
          turnOpen: value?.turnOpen === true,
          lastEventAt: Number(value?.lastEventAt) || 0
        })).filter((value) => value.sessionId)
      : [],
    watchEvents: (...args) => cursorBridge && typeof cursorBridge.watchEvents === 'function'
      ? cursorBridge.watchEvents(...args)
      : () => {},
    watchInventory: (...args) => cursorBridge && typeof cursorBridge.watchInventory === 'function'
      ? cursorBridge.watchInventory(...args)
      : () => {},
    install: (...args) => cursorBridge && typeof cursorBridge.install === 'function'
      ? cursorBridge.install(...args)
      : cursorUnavailable('register'),
    uninstall: (...args) => cursorBridge && typeof cursorBridge.uninstall === 'function'
      ? cursorBridge.uninstall(...args)
      : cursorUnavailable('register'),
    openTask: (...args) => cursorBridge
      ? cursorBridge.openTask(...args)
      : Promise.resolve(cursorUnavailable('open')),
    archiveTask: (...args) => cursorBridge
      ? cursorBridge.archiveTask(...args)
      : Promise.resolve(cursorUnavailable('archive')),
    diagnostics: () => ({
      ...(cursorBridge && typeof cursorBridge.diagnostics === 'function' ? cursorBridge.diagnostics() : {}),
      revision: cursorBridge ? cursorBridge.revision : '',
      loaded: Boolean(cursorBridge),
      loadError: cursorBridgeLoadError
    }),
    close: () => { if (cursorBridge) cursorBridge.close() }
  },
  orca: {
    inspect: () => orcaBridge ? orcaBridge.inspect() : orcaUnavailable('environment'),
    readInventory: () => orcaBridge
      ? Promise.resolve(orcaBridge.readInventory())
      : orcaUnavailable('inventory'),
    watchInventory: (...args) => orcaBridge && typeof orcaBridge.watchInventory === 'function'
      ? orcaBridge.watchInventory(...args)
      : () => {},
    openTask: (...args) => orcaBridge
      ? orcaBridge.openTask(...args)
      : Promise.resolve(orcaUnavailable('open')),
    archiveTask: (...args) => orcaBridge
      ? orcaBridge.archiveTask(...args)
      : Promise.resolve(orcaUnavailable('archive')),
    diagnostics: () => ({
      ...(orcaBridge && typeof orcaBridge.diagnostics === 'function' ? orcaBridge.diagnostics() : {}),
      revision: orcaBridge ? orcaBridge.revision : '',
      loaded: Boolean(orcaBridge),
      loadError: orcaBridgeLoadError
    }),
    close: () => { if (orcaBridge) orcaBridge.close() }
  },
  companionKernel: companionTaskKernel
      ? {
        revision: companionTaskKernel.revision,
        packageRevision: companionTaskKernel.packageRevision,
        registryRevision: companionTaskKernel.registryRevision,
        topologyRevision: companionTaskKernel.topologyRevision,
        commandRevision: companionTaskKernel.commandRevision,
        subscribeRevision: companionTaskKernel.subscribeRevision,
        ackRevision: companionTaskKernel.ackRevision,
        attach: (...args) => runtimeIdentityCompatible
          ? companionTaskKernel.attach(...args)
          : {
              revision: companionTaskKernel.revision,
              packageRevision: companionTaskKernel.packageRevision,
              registryRevision: companionTaskKernel.registryRevision,
              topologyRevision: companionTaskKernel.topologyRevision,
              commandRevision: companionTaskKernel.commandRevision,
              subscribeRevision: companionTaskKernel.subscribeRevision,
              ackRevision: companionTaskKernel.ackRevision,
              lease: 0,
              retained: false,
              ready: false,
              package: companionTaskKernel.getLatest(),
              errorCode: 'reload-required'
            },
        configure: (...args) => runtimeIdentityCompatible ? companionTaskKernel.configure(...args) : null,
        detach: (...args) => runtimeIdentityCompatible && companionTaskKernel.detach(...args),
        dispatchCommand: (...args) => runtimeIdentityCompatible
          ? companionTaskKernel.dispatchCommand(...args)
          : Promise.resolve(runtimeIdentityTaskFailure('unavailable')),
        getLatest: companionTaskKernel.getLatest,
        subscribe: (...args) => runtimeIdentityCompatible ? companionTaskKernel.subscribe(...args) : (() => {}),
        acknowledge: (...args) => runtimeIdentityCompatible && companionTaskKernel.acknowledge(...args),
        diagnostics: companionTaskKernel.diagnostics
      }
    : undefined,
  files: {
    capabilities: favoriteFileCapabilities(),
    open: openFavoritePath,
    reveal: revealFavoritePath,
    copyPath: copyFavoritePath,
    copyItems: copyFavoriteItems,
    inspectPaths: inspectFavoritePaths,
    run: runFavorite,
    listRuns: listFavoriteRuns,
    watchRuns: watchFavoriteRuns,
    pickFavorite: pickFavoritePath,
    pickFavorites: pickFavoritePaths,
    listDirectory: listFavoriteDirectory,
    saveTextFile
  },
  clipboard: {
    copyText
  },
  codex: {
    taskStateRevision: CODEX_TASK_STATE_REVISION,
    actionRuntimeRevision: CODEX_ACTION_HOST_RUNTIME_REVISION,
    inspectEnvironment: inspectCodexEnvironment,
    setLaunchPath: setCodexLaunchPath,
    clearLaunchPath: clearCodexLaunchPath,
    setCodexhostPath,
    clearCodexhostPath,
    readSnapshot: readCodexSnapshot,
    readActivitySnapshot: readCodexActivitySnapshot,
    onActivityChanged(listener) {
      if (typeof listener !== 'function') return () => {}
      codexActivityListeners.add(listener)
      return () => codexActivityListeners.delete(listener)
    },
    openThread: (actionAlias) => runtimeIdentityCompatible ? openCodexThread(actionAlias) : Promise.resolve(runtimeIdentityTaskFailure()),
    createThread: (...args) => runtimeIdentityCompatible ? createCodexThread(...args) : Promise.resolve(runtimeIdentityTaskFailure()),
    openBlank: (...args) => runtimeIdentityCompatible ? openCodexBlank(...args) : Promise.resolve(runtimeIdentityTaskFailure()),
    archiveThread: (...args) => runtimeIdentityCompatible
      ? (codexArchiveBridge ? codexArchiveBridge.archiveCodexThread(...args) : Promise.resolve({ outcome: 'failed', errorCode: 'archive-unavailable', message: '归档服务不可用，任务已保留' }))
      : Promise.resolve(runtimeIdentityTaskFailure()),
    archiveProject: (...args) => runtimeIdentityCompatible
      ? (codexArchiveBridge ? codexArchiveBridge.archiveCodexProject(...args) : Promise.resolve({ outcome: 'failed', archivedKeys: [], skippedActiveKeys: [], failed: [], desktopSyncedKeys: [], desktopSyncFailedKeys: [], errorCode: 'archive-unavailable', message: '归档服务不可用，请稍后重试' }))
      : Promise.resolve(runtimeIdentityTaskFailure()),
    removeProject: (...args) => runtimeIdentityCompatible ? removeCodexProject(...args) : Promise.resolve(runtimeIdentityTaskFailure()),
    listProjectEnvironments: (...args) => codexEnvironmentBridge
      ? codexEnvironmentBridge.listCodexProjectEnvironments(...args)
      : { outcome: 'failed', runtimeRevision: CODEX_ACTION_HOST_RUNTIME_REVISION, errorCode: 'environment-unavailable', message: 'Environment 服务不可用', environments: [] },
    runProjectAction: (...args) => codexEnvironmentBridge
      ? codexEnvironmentBridge.runCodexProjectEnvironmentAction(...args)
      : Promise.resolve({ outcome: 'failed', errorCode: 'environment-unavailable', message: 'Environment 服务不可用' }),
    listActionSessions: (...args) => codexEnvironmentBridge ? codexEnvironmentBridge.listCodexEnvironmentActionSessions(...args) : [],
    stopActionSession: (...args) => codexEnvironmentBridge
      ? codexEnvironmentBridge.stopCodexEnvironmentActionSession(...args)
      : { outcome: 'failed', errorCode: 'environment-unavailable', message: 'Environment 服务不可用' },
    setActionRunArchived: setCodexActionRunArchived,
    close: closeCodexConnections
  },
  float: {
    // A failed load degrades to the same "not yet created" shape the real
    // bridge already produces before its first window exists -- sync/activate
    // read as `false` (matches the real early-return branches),
    // resetGeometry reads as `true` (the real function already treats "no
    // window" as vacuously reset), diagnostics reads the static not-checked
    // shape, and onAction hands back an inert unsubscribe. No caller learns
    // a new case.
    sync: (payload) => {
      syncCodexActionRunnerQuickJumpBindings(payload?.quickJumpBindings)
      return codexFloatBridge ? codexFloatBridge.sync(payload) : false
    },
    activate: (payload) => codexFloatBridge ? codexFloatBridge.activate(payload) : false,
    setCrossDesktopPin: (enabled) => codexFloatBridge?.setCrossDesktopPin?.(enabled) ?? false,
    diagnostics: () => codexFloatBridge ? codexFloatBridge.diagnostics() : {
      supported: process.platform === 'darwin',
      alwaysOnTop: false,
      allWorkspaces: false,
      visibleOnFullScreen: false,
      checkedAt: 0,
      errorCode: process.platform === 'darwin' ? 'not-checked' : 'unsupported',
      health: { alive: false, persistent: false, lastHeartbeatAt: 0, lastRecreateAt: 0, recoveryDeadline: 0, interaction: 'idle' }
    },
    resetGeometry: (payload) => codexFloatBridge ? codexFloatBridge.resetGeometry(payload) : true,
    close() {
      codexFloatBridge?.close()
    },
    onAction(listener) {
      return codexFloatBridge ? codexFloatBridge.onAction(listener) : () => {}
    }
  },
  actionRunner: {
    syncCatalog: syncCodexActionRunnerCatalog,
    activate: activateCodexActionRunner,
    readPreference: readCodexActionRunnerPreference,
    updatePreference: updateCodexActionRunnerPreference,
    close: closeCodexActionRunner,
    onAction(listener) {
      if (typeof listener !== 'function') return () => {}
      codexActionRunnerActionListeners.add(listener)
      return () => codexActionRunnerActionListeners.delete(listener)
    }
  },
  app: {
    show() {
      try {
        if (globalThis.utools && typeof globalThis.utools.showMainWindow === 'function') {
          globalThis.utools.showMainWindow()
          return true
        }
      } catch {}
      return false
    },
    hide: async () => {
      try {
        if (globalThis.utools && typeof globalThis.utools.hideMainWindow === 'function') {
          return Boolean(globalThis.utools.hideMainWindow(true))
        }
      } catch {}
      return false
    },
    configureHotkey(commandLabel) {
      try {
        if (globalThis.utools && typeof globalThis.utools.redirectHotKeySetting === 'function') {
          globalThis.utools.redirectHotKeySetting(String(commandLabel || '').slice(0, 80))
          return true
        }
      } catch {}
      return false
    }
  },
  getEnterPayload() {
    return lastEnterPayload
  },
  clearEnterPayload() {
    lastEnterPayload = null
  },
  onEnterPayload(listener) {
    if (typeof listener !== 'function') return () => {}
    enterPayloadListeners.add(listener)
    return () => {
      enterPayloadListeners.delete(listener)
    }
  }
}

freezeTrace.end(preloadFreezeSpan)
