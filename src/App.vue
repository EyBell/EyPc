<script setup lang="ts">
import { computed, onMounted, onUnmounted, provide, ref, watch } from 'vue'
import { FEATURE_MODULE_IDS, type AppTabId } from './domain/types'
import { normalizeAppState } from './domain/state'
import { isComposingKey } from './domain/shortcuts'
import { getPlatform } from './platform/eypcPlatform'
import ConfirmLayer from './components/ConfirmLayer.vue'
import FavoriteRunPromptLayer from './components/FavoriteRunPromptLayer.vue'
import OperationTooltipLayer from './components/OperationTooltipLayer.vue'
import QuickJumpLayer from './components/QuickJumpLayer.vue'
import TabShell from './components/TabShell.vue'
import { moveQuickJumpActive, resolveQuickJumpQuery } from './domain/quickJump'
import { createAppRuntime } from './runtime/appRuntime'
import type { FeaturePageBindingV7, FeaturePageHostV7 } from './runtime/feature/featureModule'
import { FEATURE_MODULES_V7, featureModuleV7 } from './runtime/feature/featureModules'
import { routePluginFeature } from './runtime/feature/featureRouting'
import { selectTabShellRuntimeSliceV7 } from './runtime/feature/featureRuntimeSlices'
import { createRuntimeSliceV7, type RuntimeSliceOwnerV7 } from './runtime/runtimeSlice'
import { activeInputRoleFromTarget, blockHandledShortcutEvent, isEditableTarget, markUnmatchedShortcut, shortcutFromEvent, shouldEnableShiftPreview } from './runtime/keyboardEvent'
import { createShortcutHintTiming } from './runtime/shortcutHintTiming'
import { createQuickJumpRegistryV7, defaultQuickJumpTargetVisibleV7, quickJumpRegistryKeyV7, type QuickJumpDomTargetV7 } from './ui/quickJumpRegistry'
import { dispatchKeyboardContextMenuV7 } from './ui/contextMenuKeyboard'

const platform = getPlatform()
const runtime = createAppRuntime(normalizeAppState(platform.storage.getState()))
const companionVersion = ref(0)
const shiftPreview = ref(false)
const shortcutHints = ref(false)
const initialMaintenanceSection = ref<'features' | null>(null)
const appRoot = ref<HTMLElement | null>(null)
const operationTooltipLayer = ref<InstanceType<typeof OperationTooltipLayer> | null>(null)
let disposeCompanionRuntime: (() => void) | null = null
let disposeEnterPayload: (() => void) | null = null
let disposeFloatAction: (() => void) | null = null
let disposeActionRunnerAction: (() => void) | null = null
const shortcutHintTiming = createShortcutHintTiming({
  show: () => { shortcutHints.value = true },
  hide: () => { shortcutHints.value = false }
})

const featureSliceSource = {
  readSnapshot: runtime.snapshot,
  subscribeDomain: runtime.subscribeDomain
}

const shellSlice = createRuntimeSliceV7({
  id: 'shell',
  readSource: runtime.snapshot,
  select: selectTabShellRuntimeSliceV7,
  subscribeSource: (listener) => runtime.subscribeDomain('shell', listener)
})
const featureSlices = Object.fromEntries(
  FEATURE_MODULES_V7.map((module) => [module.id, module.createSlice(featureSliceSource)])
) as Record<AppTabId, RuntimeSliceOwnerV7<unknown>>
const runtimeSlices = [shellSlice, ...FEATURE_MODULE_IDS.map((id) => featureSlices[id])] as const
const connectedOnlySliceIds = new Set(
  FEATURE_MODULES_V7
    .filter((module) => module.lifecycle.backgroundPolicy === 'connected-only')
    .map((module) => `feature:${module.id}`)
)
let synchronizingFeatureSlices = false

function featureEnabled(id: AppTabId): boolean {
  const module = featureModuleV7(id)
  if (module.alwaysEnabled) return true
  return shellSlice.snapshot().state.settings.featureConfigs.find((item) => item.id === id)?.enabled !== false
}

function shouldSubscribeFeatureSlice(id: AppTabId): boolean {
  const module = featureModuleV7(id)
  return module.shouldSubscribe({
    activeTab: shellSlice.snapshot().state.activeTab,
    enabled: featureEnabled(id),
    view: featureSlices[id].snapshot()
  })
}

function synchronizeFeatureSliceSubscriptions(): void {
  if (synchronizingFeatureSlices) return
  synchronizingFeatureSlices = true
  try {
    for (const id of FEATURE_MODULE_IDS) {
      if (shouldSubscribeFeatureSlice(id)) featureSlices[id].start()
      else featureSlices[id].stop()
    }
  } finally {
    synchronizingFeatureSlices = false
  }
}

synchronizeFeatureSliceSubscriptions()
const runtimeSliceVersions = ref<Record<string, number>>(Object.fromEntries(runtimeSlices.map((slice) => [slice.id, slice.revision])))
const disposeRuntimeSliceListeners = runtimeSlices.map((slice) => slice.subscribe((revision) => {
  runtimeSliceVersions.value = { ...runtimeSliceVersions.value, [slice.id]: revision }
  if (slice.id === 'shell' || connectedOnlySliceIds.has(slice.id)) synchronizeFeatureSliceSubscriptions()
}))

const snapshot = computed(() => {
  runtimeSliceVersions.value.shell
  return shellSlice.snapshot()
})
const tabShellSnapshot = snapshot
const activePageBinding = computed((): FeaturePageBindingV7 => {
  const tab = snapshot.value.state.activeTab
  runtimeSliceVersions.value[`feature:${tab}`]
  shortcutHints.value
  shiftPreview.value
  initialMaintenanceSection.value
  return featureModuleV7(tab).bindPage({
    runtime: runtime as FeaturePageHostV7,
    slice: featureSlices[tab],
    shell: {
      shortcutHints: shortcutHints.value,
      shiftPreview: shiftPreview.value,
      initialMaintenanceSection: initialMaintenanceSection.value,
      favoriteQuickMode: snapshot.value.favoriteQuickMode
    }
  })
})
const companionPresentation = computed(() => {
  companionVersion.value
  return runtime.companionPresentationSnapshot()
})
const runtimeReloadRequired = computed(() => platform.runtimeIdentityStatus?.status === 'reload-required')
const runtimeReloadMessage = computed(() => platform.runtimeIdentityStatus?.message || 'Preload 与 UI 版本不一致，需要重新接入或重载')
const confirmRestoreFocusSelectors = computed(() => {
  return featureModuleV7(snapshot.value.state.activeTab).confirmRestoreFocusSelectors?.(snapshot.value) ?? []
})

type QuickJumpDirection = 'forward' | 'backward'

type QuickJumpDomTarget = QuickJumpDomTargetV7

interface QuickJumpState {
  open: boolean
  direction: QuickJumpDirection
  query: string
  sourceTargets: QuickJumpDomTarget[]
  targets: QuickJumpDomTarget[]
  activeTargetId: string | null
}

const QUICK_JUMP_TARGET_SELECTOR = [
  '[data-quick-jump-target]',
  '[data-mqtt-shortcut-hint]',
  'button:not(:disabled)',
  'a[href]',
  'input:not([type="hidden"]):not(:disabled)',
  'textarea:not(:disabled)',
  'select:not(:disabled)',
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="treeitem"]',
  '[role="textbox"]',
  '[role="searchbox"]'
].join(',')
const SETTINGS_SHORTCUT_RECORD_SELECTOR = '[data-role="settings-shortcut-record"], [data-role="settings-when-edit"]'
const QUICK_JUMP_EDITING_SELECTOR = [
  '[data-role$="-editor"]',
  '[data-role="favorite-pick-review"]',
  SETTINGS_SHORTCUT_RECORD_SELECTOR
].join(',')
const quickJumpRegistry = createQuickJumpRegistryV7({ surfaceId: 'main', root: () => appRoot.value, fallbackSelector: QUICK_JUMP_TARGET_SELECTOR })
provide(quickJumpRegistryKeyV7, quickJumpRegistry)

const quickJump = ref<QuickJumpState>({
  open: false,
  direction: 'forward',
  query: '',
  sourceTargets: [],
  targets: [],
  activeTargetId: null
})

function isQuickJumpCommandTarget(element: HTMLElement) {
  return element.hasAttribute('data-quick-jump-target')
    || element.hasAttribute('data-mqtt-shortcut-hint')
    || element.matches('a[href], [role="button"], [role="menuitem"]')
    || element.matches('button:not(:disabled)')
}

function isQuickJumpFocusableTarget(element: HTMLElement) {
  return element.matches('input:not([type="hidden"]):not(:disabled), textarea:not(:disabled), select:not(:disabled), [contenteditable="true"], [role="textbox"], [role="searchbox"]')
}

function isQuickJumpEditingSurfaceTarget(element: HTMLElement) {
  return isQuickJumpCommandTarget(element) || isQuickJumpFocusableTarget(element)
}

function isVisibleQuickJumpTarget(element: HTMLElement) {
  if (element.closest('[data-quick-jump-ignore]') && !element.hasAttribute('data-quick-jump-target')) return false
  if (element.closest(QUICK_JUMP_EDITING_SELECTOR) && !isQuickJumpEditingSurfaceTarget(element)) return false
  if (isEditableTarget(element) && !isQuickJumpFocusableTarget(element)) return false
  return defaultQuickJumpTargetVisibleV7(element)
}

function collectQuickJumpTargets(direction: QuickJumpDirection): QuickJumpDomTarget[] {
  return quickJumpRegistry.collect({ backward: direction === 'backward', domOrder: true, accept: isVisibleQuickJumpTarget })
}

function clearQuickJumpActiveTarget() {
  appRoot.value?.querySelectorAll<HTMLElement>('[data-quick-jump-active="true"]').forEach((element) => {
    delete element.dataset.quickJumpActive
  })
}

function syncQuickJumpActiveTarget(scroll = false) {
  clearQuickJumpActiveTarget()
  if (!quickJump.value.open || !quickJump.value.activeTargetId) return
  const target = quickJump.value.targets.find((item) => item.id === quickJump.value.activeTargetId)
  if (!target) return
  target.element.dataset.quickJumpActive = 'true'
  if (scroll) target.element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

function closeQuickJump() {
  quickJump.value = {
    open: false,
    direction: 'forward',
    query: '',
    sourceTargets: [],
    targets: [],
    activeTargetId: null
  }
  clearQuickJumpActiveTarget()
}

function openQuickJump(direction: QuickJumpDirection) {
  const targets = collectQuickJumpTargets(direction)
  if (!targets.length) return false
  quickJump.value = {
    open: true,
    direction,
    query: '',
    sourceTargets: targets,
    targets,
    activeTargetId: targets[0]?.id || null
  }
  syncQuickJumpActiveTarget(true)
  return true
}

function activateQuickJumpTarget(targetId = quickJump.value.activeTargetId) {
  const target = targetId
    ? quickJump.value.sourceTargets.find((item) => item.id === targetId) || quickJump.value.targets.find((item) => item.id === targetId)
    : null
  if (!target) return false
  closeQuickJump()
  if (!appRoot.value?.contains(target.element) || !isVisibleQuickJumpTarget(target.element)) return false
  const registration = quickJumpRegistry.registrationFor(target.element)
  const invocation = registration?.invocation
  if ((target.invocation || invocation) && (registration?.id !== target.id || !invocation)) return false

  const featureId = invocation?.intent.target.featureId
  const selectsTab = invocation?.intent.commandId === `tab.select.${featureId}`
  if (invocation && !selectsTab && featureId !== snapshot.value.state.activeTab) return false

  const source = 'manual-quick-jump'
  runtime.dispatch('codex.quickJump.activate', { source, ...(invocation ? { navigationIntent: invocation.intent } : {}) })
  target.element.focus({ preventScroll: true })
  if (invocation) {
    const { commandId } = invocation.intent
    const args = { ...invocation.args, source, navigationIntent: invocation.intent }
    if (invocation.dispatch) invocation.dispatch(commandId, args)
    else if (selectsTab) runtime.dispatch(commandId, args)
    else activePageBinding.value.on.dispatch(commandId, args)
  } else {
    target.element.click()
  }
  return true
}

function applyQuickJumpQuery(query: string) {
  const result = resolveQuickJumpQuery(quickJump.value.sourceTargets, query)
  quickJump.value = {
    ...quickJump.value,
    query: result.query,
    targets: result.targets,
    activeTargetId: result.activeTargetId
  }
  syncQuickJumpActiveTarget(true)
  if (result.exactTargetId) activateQuickJumpTarget(result.exactTargetId)
}

function quickJumpLetter(shortcutId: string) {
  return /^[A-Z]$/.test(shortcutId) ? shortcutId.toLocaleLowerCase() : null
}

function handleQuickJumpShortcut(shortcutId: string): boolean {
  if (shortcutId === 'Escape') {
    if (quickJump.value.query) applyQuickJumpQuery('')
    else closeQuickJump()
    return true
  }
  if (shortcutId === 'Enter') {
    return activateQuickJumpTarget()
  }
  if (shortcutId === 'ArrowDown' || shortcutId === 'Ctrl+J') {
    if (!quickJump.value.targets.length) return false
    quickJump.value.activeTargetId = moveQuickJumpActive(quickJump.value.targets, quickJump.value.activeTargetId, 1)
    syncQuickJumpActiveTarget(true)
    return true
  }
  if (shortcutId === 'ArrowUp' || shortcutId === 'Ctrl+K') {
    if (!quickJump.value.targets.length) return false
    quickJump.value.activeTargetId = moveQuickJumpActive(quickJump.value.targets, quickJump.value.activeTargetId, -1)
    syncQuickJumpActiveTarget(true)
    return true
  }
  if (shortcutId === 'Backspace' && quickJump.value.query) {
    applyQuickJumpQuery(quickJump.value.query.slice(0, -1))
    return true
  }
  const letter = quickJumpLetter(shortcutId)
  if (!letter) return false
  applyQuickJumpQuery(`${quickJump.value.query}${letter}`)
  return true
}

function onKeydown(event: KeyboardEvent) {
  const target = event.target instanceof Element ? event.target : document.activeElement
  if (event.defaultPrevented || isComposingKey(event) || target?.closest(SETTINGS_SHORTCUT_RECORD_SELECTOR)) {
    clearShiftPreview()
    return
  }
  if (!quickJump.value.open) {
    shiftPreview.value = shouldEnableShiftPreview(event) && !isEditableTarget(target)
    shortcutHintTiming.keydown(event)
  }
  const shortcutId = shortcutFromEvent(event)
  if (!shortcutId) return
  operationTooltipLayer.value?.handleSurfaceKeydown(shortcutId)
  const shortcutInput = {
    textInputFocused: isEditableTarget(target),
    activeInputRole: activeInputRoleFromTarget(target, snapshot.value.state.activeTab)
  }
  if (quickJump.value.open) {
    if (runtime.tryHandleAppHideShortcut?.(shortcutId, shortcutInput)) {
      closeQuickJump()
      blockHandledShortcutEvent(event)
    } else if ((!shortcutInput.textInputFocused || shortcutId === 'Escape') && handleQuickJumpShortcut(shortcutId)) {
      blockHandledShortcutEvent(event)
    } else markUnmatchedShortcut(event)
    return
  }
  if (dispatchKeyboardContextMenuV7(event, appRoot.value || document)) return
  const handled = runtime.handleShortcut(shortcutId, shortcutInput)
  if (handled && typeof handled === 'object') {
    if (handled.consumed) blockHandledShortcutEvent(event)
    else markUnmatchedShortcut(event)
    return
  }
  if (handled === 'quickJump.openForward') {
    if (openQuickJump('forward')) blockHandledShortcutEvent(event)
    return
  }
  if (handled === 'quickJump.openBackward') {
    if (openQuickJump('backward')) blockHandledShortcutEvent(event)
    return
  }
  if (handled) blockHandledShortcutEvent(event)
  else if (shortcutInput.activeInputRole) markUnmatchedShortcut(event)
}

function onKeyup(event: KeyboardEvent) {
  if (!shouldEnableShiftPreview(event)) shiftPreview.value = false
  shortcutHintTiming.keyup(event)
}

function clearShiftPreview() {
  shiftPreview.value = false
  shortcutHintTiming.clear()
}

function applyPluginRoute(payload: { code?: string } | null) {
  const route = routePluginFeature(payload, snapshot.value.state.settings.featureConfigs, snapshot.value.state.activeTab)
  const isWindowSlot = /^eypc-window-slot-(?:[1-9]|10)$/.test(payload?.code || '')
  const isFavoriteSlot = /^eypc-favorite-slot-(?:[1-9]|10)$/.test(payload?.code || '')
  const restoreEntry = !payload?.code || payload.code === 'eypc-main' || payload.code === 'eypc-codex-toggle' || (!isWindowSlot && !isFavoriteSlot && !['eypc-ports', 'eypc-mqtt', 'eypc-favorites', 'eypc-favorites-quick', 'eypc-windows', 'eypc-codex', 'eypc-settings'].includes(payload.code))
  initialMaintenanceSection.value = route.settingsMaintenanceSection || null
  if (typeof route.favoriteQuick === 'boolean') runtime.setFavoriteQuickMode(route.favoriteQuick)
  else if (!restoreEntry) runtime.setFavoriteQuickMode(false)
  if (!route.hideAfterAction && !route.preserveCurrentTab) runtime.setTab(route.tab)
  if (route.actionId) {
    runtime.dispatch(route.actionId, { source: 'utools-feature', ...(route.actionArgs || {}) })
    if (route.hideAfterAction && route.visibilityOwner !== 'mainHide' && !isWindowSlot) requestAnimationFrame(() => { void platform.app.hide() })
    else if (payload?.code === 'eypc-codex-toggle' && route.visibilityOwner !== 'mainHide') requestAnimationFrame(() => { platform.app.show?.() })
  }
  if (route.focusSearch) {
    runtime.dispatch(route.tab === 'favorites' ? 'favorites.search.focus' : route.tab === 'mqtt' ? 'mqtt.search.focus' : route.tab === 'windows' ? 'windows.search.focus' : 'search.focus')
  }
}

watch(() => snapshot.value.searchFocusRequestId, () => {
  requestAnimationFrame(() => {
    const target = snapshot.value.searchFocusTarget === 'port-groups'
      ? 'port-group-search'
      : snapshot.value.searchFocusTarget === 'favorite-groups'
        ? 'favorite-group-search'
        : snapshot.value.searchFocusTarget === 'mqtt'
          ? 'mqtt-record-search'
        : snapshot.value.searchFocusTarget === 'mqtt-templates'
          ? 'mqtt-template-search'
        : snapshot.value.searchFocusTarget === 'mqtt-history'
          ? 'mqtt-history-search'
        : snapshot.value.searchFocusTarget === 'favorites'
          ? 'favorite-search'
          : snapshot.value.searchFocusTarget === 'windows'
            ? 'window-search'
          : 'port-search'
    const input = document.querySelector<HTMLInputElement>(`[data-role="${target}"]`)
    input?.focus()
    if (input) input.setSelectionRange(input.value.length, input.value.length)
  })
})

watch(() => snapshot.value.searchBlurRequestId, () => {
  requestAnimationFrame(() => {
    const active = document.activeElement as HTMLElement | null
    const role = active?.closest<HTMLElement>('[data-role]')?.dataset.role
    if (role === 'port-search' || role === 'mqtt-search' || role === 'mqtt-record-search' || role === 'mqtt-template-search' || role === 'mqtt-history-search' || role === 'favorite-search' || role === 'favorite-group-search' || role === 'window-search' || role === 'port-group-search' || role === 'primary-search') active?.blur()
  })
})

for (const module of FEATURE_MODULES_V7) {
  for (const spec of module.shellDomFocusWatches ?? []) {
    watch(() => spec.requestId(snapshot.value), () => {
      requestAnimationFrame(() => spec.apply(snapshot.value))
    })
  }
}

watch(companionPresentation, (payload) => {
  platform.float.sync(payload)
}, { deep: true, immediate: true })

onMounted(() => {
  disposeCompanionRuntime = runtime.subscribeDomain('companion', () => {
    companionVersion.value += 1
  })
  window.addEventListener('keydown', onKeydown, true)
  window.addEventListener('keyup', onKeyup, { capture: true, passive: true })
  window.addEventListener('blur', clearShiftPreview)
  runtime.startCodex()
  applyPluginRoute(platform.getEnterPayload())
  disposeEnterPayload = platform.onEnterPayload?.((payload) => {
    applyPluginRoute(payload)
  }) || null
  disposeFloatAction = platform.float.onAction(({ actionId, args }) => {
    runtime.dispatch(actionId, args)
  })
  disposeActionRunnerAction = platform.actionRunner?.onAction(({ actionId, args }) => {
    runtime.dispatch(actionId, args)
  }) || null
  platform.clearEnterPayload()
  void runtime.scanPorts()
  void runtime.ensureWindowsInventory()
})

onUnmounted(() => {
  disposeCompanionRuntime?.()
  disposeRuntimeSliceListeners.forEach((dispose) => dispose())
  runtimeSlices.forEach((slice) => slice.dispose())
  disposeEnterPayload?.()
  disposeFloatAction?.()
  disposeActionRunnerAction?.()
  runtime.dispose()
  // Do not float.close() here. mainHide global shortcuts remount the main
  // renderer while the companion float must stay; sync({ visible:false }),
  // feature disable, and onPluginOut(true) own teardown.
  shortcutHintTiming.dispose()
  window.removeEventListener('keydown', onKeydown, true)
  window.removeEventListener('keyup', onKeyup, true)
  window.removeEventListener('blur', clearShiftPreview)
})
</script>

<template>
  <main ref="appRoot" class="app-shell" :class="{ 'shift-preview': shiftPreview }">
    <div v-if="runtimeReloadRequired" class="runtime-reload-banner" role="alert">
      <strong>任务操作已暂停：</strong>{{ runtimeReloadMessage }}
    </div>
    <TabShell
      :active-tab="snapshot.state.activeTab"
      :command-shortcut-labels="snapshot.commandShortcutLabels"
      :show-shortcut-hints="shortcutHints"
      :snapshot="tabShellSnapshot"
      @select="(tab) => runtime.dispatch(`tab.select.${tab}`)"
    >
      <component
        :is="activePageBinding.page"
        v-bind="activePageBinding.props"
        v-on="activePageBinding.on"
      />
    </TabShell>
    <ConfirmLayer
      v-if="snapshot.confirm"
      :title="snapshot.confirm.title"
      :detail="snapshot.confirm.detail"
      :restore-focus-selectors="confirmRestoreFocusSelectors"
      @cancel="runtime.cancelConfirm"
      @confirm="runtime.confirmNow"
    />
    <FavoriteRunPromptLayer
      v-if="snapshot.favoriteRunPrompt"
      :prompt="snapshot.favoriteRunPrompt"
      @update="runtime.updateFavoriteRunPrompt"
      @submit="runtime.submitFavoriteRunPrompt"
      @cancel="runtime.cancelFavoriteRunPrompt"
    />
    <OperationTooltipLayer ref="operationTooltipLayer" :suspended="quickJump.open" />
    <QuickJumpLayer
      v-if="quickJump.open"
      :targets="quickJump.targets"
      :active-target-id="quickJump.activeTargetId"
    />
  </main>
</template>
