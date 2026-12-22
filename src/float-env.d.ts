import type { CodexFloatSnapshotV1 } from './runtime/codexController'
import type { CodexNewThreadRequest, CodexNewThreadResult, CodexThreadOpenResult } from './domain/codex'
import type { RuntimeIdentityBridgeV1 } from './platform/eypcPlatform'

export {}

export type CodexFloatResizeCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
export type CodexFloatTaskTab = 'dynamic' | 'completed' | 'hidden' | 'projects'
export interface FloatRect { x: number; y: number; width: number; height: number }
export interface CodexFloatWindowState {
  presentationId?: number
  windowGeneration?: number
  /** Native window visibility from the host state channel; false blocks visible receipts. */
  nativeVisible?: boolean
  nativeOpacity?: number | null
  latestTaskRevision?: number
  expansionId?: number
  style?: 'water' | 'card' | 'edge'
  dragging?: boolean
  edge?: 'left' | 'right' | 'top' | 'bottom'
  corner?: CodexFloatResizeCorner
  placement?: { bounds: FloatRect; rail: FloatRect; slot: FloatRect; panel: FloatRect | null }
  compactOffset?: { x: number; y: number }
  panel?: FloatRect
  parked?: boolean
  viewportSize?: { width: number; height: number }
  transition?: {
    id: number
    windowGeneration: number
    phase: 'expanding' | 'collapsing' | 'expanded' | 'collapsed'
    layout?: { anchor: FloatRect; expandedBounds: FloatRect; workArea: FloatRect; compactOffset: { x: number; y: number }; displayId: string; constrained: boolean; corner: CodexFloatResizeCorner | null }
  }
  expanded: boolean
  pinned: boolean
  resizing: boolean
  resizeCorner: CodexFloatResizeCorner | null
  expandedSize: { displayId: string; width: number; height: number; manual: boolean } | null
}

declare global {
  interface Window {
    eypcFloat?: {
      runtimeIdentity?: RuntimeIdentityBridgeV1
      getSnapshot(): CodexFloatSnapshotV1 | null
      getState(): CodexFloatWindowState
      getHealth?(): { heartbeatSequence: number; lastHeartbeatAckAt: number }
      ackTaskSnapshot?(stage: 'applied' | 'rejected', revision: number, reason?: 'older-revision' | 'identity-mismatch' | 'invalid-payload'): boolean
      ackTaskSnapshot?(stage: 'visible', revision: number, details: {
        keys: string[]
        rows?: Array<{ key: string; phase?: string; semanticRevision?: number | null; group?: string; pinSource?: 'none' | 'local' | 'native'; pinned?: boolean; continueTask?: boolean; pendingReply?: boolean }>
        sampledAt: number
        expansionId: number
        firstFrame: boolean
        tab: CodexFloatTaskTab
      }): boolean
      ackTaskSnapshot?(stage: 'badges', revision: number, details: {
        sampledAt: number
        outcome: 'visible' | 'mismatch' | 'unconfirmed' | 'hidden'
        counts: { active: number | null; input: number | null; unread: number | null }
        layout: 'ball' | 'card' | 'rail'
        expansionId?: number
      }): boolean
      ackTaskSnapshot?(stage: 'frame', revision: number, details: {
        sampledAt: number
        outcome: 'visible' | 'mismatch' | 'unconfirmed' | 'hidden'
        expansionId: number
        firstFrame: boolean
        completeRoster: boolean
        renderedRevision: number
        tab: CodexFloatTaskTab
        rows: Array<{ key: string; semanticRevision: number | null; phase: string; group: string }>
      }): boolean
      onSnapshot(listener: (snapshot: CodexFloatSnapshotV1) => void): () => void
      onState(listener: (state: CodexFloatWindowState) => void): () => void
      onActivate?(listener: (payload: { requestedAt?: number; command?: 'new-thread' | 'quick' }) => void): () => void
      setExpansion(expanded: boolean, pinned?: boolean): boolean
      transitionReady?(id: number, windowGeneration: number, packageRevision?: number): boolean
      presentationReady?(id: number, windowGeneration: number, packageRevision?: number): boolean
      setMousePassthrough?(enabled: boolean): boolean
      observeInteraction?(event: 'compact-hover' | 'expansion-intent' | 'hover-leave', details: {
        blocked?: boolean; reason?: string; expanded?: boolean; hostExpanded?: boolean; nextExpanded?: boolean; upperZone?: boolean
      }): boolean
      returnFocus(): boolean
      requestRecreate?(code?: string): boolean
      action(actionId: string, args?: Record<string, unknown>): boolean
      createThread(request: CodexNewThreadRequest): Promise<CodexNewThreadResult>
      reopenThread(actionAlias: string): Promise<CodexThreadOpenResult>
      openBlank(): Promise<CodexThreadOpenResult>
      copyText(text: string): Promise<boolean>
      dragStart(screenX: number, screenY: number): boolean
      dragMove(screenX: number, screenY: number): boolean
      dragEnd(): boolean
      resizeStart(screenX: number, screenY: number, corner: CodexFloatResizeCorner): boolean
      resizeMove(screenX: number, screenY: number): boolean
      resizeEnd(): boolean
      resizeCancel(): boolean
      cancelInteraction?(): boolean
    }
  }
}
