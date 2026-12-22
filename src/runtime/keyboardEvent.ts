import type { AppTabId } from '../domain/types'
import { isComposingKey, shortcutFromEvent as shortcutFromKeyboardEvent } from '../domain/shortcuts'
import type { KeybindingContext } from './keybinding/keybindingRuntime'

export type KeyboardInputRole = NonNullable<KeybindingContext['activeInputRole']>

// The capture listener already resolved this layer's configurable commands.
// Let native listeners see a miss without re-running a component's old default.
const unresolvedShortcuts = new WeakSet<KeyboardEvent>()

export function markUnmatchedShortcut(event: KeyboardEvent) {
  unresolvedShortcuts.add(event)
}

export function canUseShortcutFallback(event: KeyboardEvent) {
  return !unresolvedShortcuts.has(event)
}

export function shortcutFromEvent(event: KeyboardEvent): string {
  return shortcutFromKeyboardEvent(event)
}

export function shouldEnableShiftPreview(event: KeyboardEvent): boolean {
  return event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && !isComposingKey(event)
}

export function isEditableTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null
  if (!element) return false
  const tagName = typeof element.tagName === 'string' ? element.tagName.toUpperCase() : ''
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tagName) || element.isContentEditable) return true
  const role = element.getAttribute?.('role')
  if (role === 'textbox' || role === 'searchbox' || element.closest?.('[role="textbox"], [role="searchbox"]')) return true
  const editable = element.closest?.('[contenteditable]')?.getAttribute('contenteditable')
  return editable != null && editable.toLowerCase() !== 'false'
}

export function activeInputRoleFromTarget(target: EventTarget | null, activeTab: AppTabId): KeyboardInputRole | undefined {
  const element = target as HTMLElement | null
  const role = element && typeof element.closest === 'function'
    ? element.closest<HTMLElement>('[data-role]')?.dataset.role
    : undefined
  if (role === 'mqtt-connections') return 'mqtt-connections'
  if (role === 'mqtt-subscriptions') return 'mqtt-subscriptions'
  if (role === 'mqtt-topic-filter') return 'mqtt-topic-filter'
  if (role === 'mqtt-publish-options') return 'mqtt-publish-options'
  if (role === 'mqtt-publish-draft') return 'mqtt-publish-draft'
  if (role === 'mqtt-publish-draft-editor') return 'mqtt-publish-draft-editor'
  if (role === 'mqtt-config-subscription-editor') return 'mqtt-config-subscription-editor'
  if (role === 'mqtt-config-publish-editor') return 'mqtt-config-publish-editor'
  if (role === 'mqtt-connection-group-editor') return 'mqtt-connection-group-editor'
  if (role === 'mqtt-editor') return 'mqtt-editor'
  if (role === 'mqtt-record-editor') return 'mqtt-record-editor'
  if (role === 'mqtt-subscription-editor') return 'mqtt-subscription-editor'
  if (role === 'mqtt-favorite-editor') return 'mqtt-favorite-editor'
  if (role === 'favorite-containers') return 'favorite-containers'
  if (role === 'favorite-items') return 'favorite-items'
  if (role === 'favorite-directory') return 'favorite-directory'
  if (role === 'window-actions') return 'window-actions'
  if (role === 'window-list') return 'window-list'
  if (!element || !isEditableTarget(element)) return undefined
  if (role === 'port-group-search') return 'port-group-search'
  if (role === 'port-group-editor') return 'port-group-editor'
  if (role === 'port-search') return 'port-search'
  if (role === 'mqtt-search' || role === 'mqtt-record-search' || role === 'mqtt-template-search' || role === 'mqtt-history-search') return 'mqtt-search'
  if (role === 'mqtt-publish-editor') return 'mqtt-publish-editor'
  if (role === 'favorite-search') return 'favorite-search'
  if (role === 'favorite-group-search') return 'favorite-group-search'
  if (role === 'favorite-editor') return 'favorite-editor'
  if (role === 'favorite-pick-review') return 'favorite-pick-review'
  if (role === 'window-search') return 'window-search'
  if (role === 'window-editor') return 'window-editor'
  if (role === 'primary-search') return activeTab === 'ports' ? 'port-search' : activeTab === 'mqtt' ? 'mqtt-search' : activeTab === 'windows' ? 'window-search' : 'favorite-search'
  if (activeTab === 'settings') return 'settings'
  return 'other'
}

export function blockHandledShortcutEvent(event: KeyboardEvent) {
  if (!shortcutFromEvent(event)) return
  event.preventDefault()
  event.stopPropagation()
  event.stopImmediatePropagation()
}

/** Vue's key modifiers also match extra modifiers and IME confirmation. */
export function consumeLocalShortcut(event: KeyboardEvent, ...shortcuts: string[]): boolean {
  const shortcut = shortcutFromEvent(event)
  if (!shortcut || !shortcuts.includes(shortcut)) return false
  event.preventDefault()
  event.stopPropagation()
  return true
}
