<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch, type CSSProperties } from 'vue'
import {
  Archive,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  CirclePlay,
  CircleHelp,
  CircleStop,
  Clipboard,
  Ellipsis,
  Eye,
  EyeOff,
  Folder,
  FolderOpen,
  LoaderCircle,
  MessageSquareText,
  Pin,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  X
} from '@lucide/vue'
import CodexWaterBall from './components/CodexWaterBall.vue'
import CompanionEdgeRail from './components/CompanionEdgeRail.vue'
import CompanionQuotaResetRow from './components/CompanionQuotaResetRow.vue'
import FloatSurface from './components/FloatSurface.vue'
import FloatTaskSectionHeading from './components/FloatTaskSectionHeading.vue'
import OperationTooltipLayer from './components/OperationTooltipLayer.vue'
import {
  buildCompanionTaskMetaLine,
  codexNativeMemberStatusText,
  claudeRealtimeGapNote,
  companionQuotaChipAriaLabel,
  companionSearchAlertText,
  companionSearchHintOverlaps,
  companionSearchIconHint,
  companionSearchMetaText,
  companionSearchPlaceholder,
  resolveCompanionProjectMarker,
  resolveCompanionRowMarker,
  companionResetButtons,
  resolveCompanionQuotaSurface,
  companionQuotaRefreshReceiptText
} from './domain/companionPresentation'
import type { CompanionProjectMarker, CompanionQuotaChip, CompanionRowMarker } from './domain/companionPresentation'
import QuickJumpLayer from './components/QuickJumpLayer.vue'
import {
  CODEX_THEME_PRESETS,
  codexThemeCssVars,
  codexWaterAppearanceCssVars,
  resolveCodexExpandedCardTheme,
  resolveCodexSurfaceTheme
} from './domain/codexAppearance'
import { buildCodexCompactPresentation, codexBadgeText, codexWeeklyReading } from './domain/codexPresentation'
import { CLAUDE_QUOTA_WINDOW_LABELS } from './domain/generated/claudeQuotaVocabulary'
import { companionTaskShowsPendingReply, emptyCompanionTaskPackage, projectCompanionTaskSnapshot } from './domain/companionTaskPackage'
import { moveQuickJumpActive, resolveQuickJumpQuery } from './domain/quickJump'
import { createQuickJumpRegistryV7, defaultQuickJumpTargetVisibleV7, type QuickJumpDomTargetV7 } from './ui/quickJumpRegistry'
import { dispatchKeyboardContextMenuV7 } from './ui/contextMenuKeyboard'
import { isComposingKey } from './domain/shortcuts'
import { blockHandledShortcutEvent, isEditableTarget, shortcutFromEvent } from './runtime/keyboardEvent'
import { codexModelReasonLabel, resolveCodexNewThreadModel, resolveManualCodexModel } from './domain/codexNewThread'
import { projectFloatKeybindings } from './runtime/keybinding/companionKeybindings'
import { DEFAULT_KEYBINDINGS, evaluateWhenExpression, LAYER_PRIORITY, resolveKeybindingContextV7, type KeybindingContext, type KeybindingLayerId } from './runtime/keybinding/keybindingRuntime'
import type {
  CodexModelCatalogSnapshotV1,
  CodexTaskTab,
  CodexNewThreadSelectionContext,
  CodexNewThreadTarget,
  CodexProjectCard,
  CodexProjectSection,
  CodexQuotaBucket,
  CodexManualPhaseValue,
  CodexResolvedNewThreadModel,
  CodexTaskCard
} from './domain/codex'
import { normalizeCodexQuota, orderCodexAttentionTasks, orderCodexTasksForDisplay } from './domain/codex'
import { companionPinAppLabel, companionPinNativeLabel, companionTaskProvider, COMPANION_PROVIDER_IDS, COMPANION_PROVIDER_LABELS, DEFAULT_COMPANION_ENABLEMENT, isCompanionProviderEnabled, type CompanionProviderId } from './domain/companionProvider'
import { COMMAND_MODIFIER_LABEL, hasCommandModifier } from './ui/commandModifier'
import type { CodexFloatResizeCorner, CodexFloatTaskTab, CodexFloatWindowState } from './float-env'
import type { CodexFloatSnapshotV1, CodexTaskActionReceipt } from './runtime/codexController'
import type { RuntimeIdentityHandshakeV1 } from './platform/eypcPlatform'

type RenderRow =
  | { kind: 'section'; key: string; section: CodexProjectSection }
  | { kind: 'hidden-project-section'; key: string; groupKey?: string; title: string; collapsible?: boolean; collapsed?: boolean }
  | { kind: 'status-section'; key: string; groupKey?: string; title: string; count: number; tone: 'pinned' | 'input' | 'active' | 'unknown' | 'stopped' | 'unread' | 'completed'; collapsible?: boolean; collapsed?: boolean }
  | { kind: 'project'; key: string; project: CodexProjectCard; marker: CompanionProjectMarker; sectionId: string; hiddenProject?: boolean }
  | { kind: 'task'; key: string; task: CodexTaskCard; marker: CompanionRowMarker; sectionId?: string; parentProjectKey?: string; nested?: boolean; dynamicGroup?: string }
  | { kind: 'empty-project'; key: string; projectKey: string }

type SectionRow = Extract<RenderRow, { kind: 'section' | 'status-section' | 'hidden-project-section' }>
type FocusItem = Extract<RenderRow, { kind: 'project' | 'task' }>
type QuickIndexRow = Extract<RenderRow, { kind: 'task' | 'status-section' | 'hidden-project-section' }>
type QuickIndexEntry = { row: QuickIndexRow; slot: number; shortcutId: string }
type PanelState = { mode: 'detail' | 'drawer'; item: FocusItem; returnActionId: string } | null
type AliasEditor = { kind: 'task' | 'project'; key: string; value: string; originalName: string } | null
type DrawerAction = { id: string; label: string; danger?: boolean; disabled?: boolean; disabledReason?: string; run: () => void }
type UiConversationTab = CodexFloatTaskTab
type CompanionProjectFilter = 'all' | CompanionProviderId
type ComposerProjectPickerOption = {
  key: string
  label: string
  target: CodexNewThreadTarget
  disabled: boolean
  disabledReason?: string
}
type ComposerImageAttachment = {
  file: File
  previewUrl: string
}
type ComposerState = {
  target: CodexNewThreadTarget
  context: CodexNewThreadSelectionContext
  model: CodexResolvedNewThreadModel
  selectionKind: 'auto' | 'manual'
  prompt: string
  image: ComposerImageAttachment | null
  submitting: boolean
  error: string
  errorCode: string
  retryAllowed: boolean
  staleConfirmation: boolean
  manualOnly: boolean
  reopenAlias: string
  projectPickerOpen: boolean
  projectPickerIndex: number
  projectPickerOptions: ComposerProjectPickerOption[]
}
type ShiftPreview = { task: CodexTaskCard; left: number; top: number } | null
type QuickJumpDomTarget = QuickJumpDomTargetV7
type FloatQuickTarget = QuickJumpDomTarget & { markedTaskKey?: string }

const COMPOSER_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const COMPOSER_IMAGE_MAX_BYTES = 20 * 1024 * 1024
const FLOAT_COLLAPSE_DELAY_MS = 220

const defaultFloatKeybindings = projectFloatKeybindings(DEFAULT_KEYBINDINGS)
const snapshot = ref<CodexFloatSnapshotV1 | null>(null)
const floatKeybindings = computed(() => snapshot.value?.keybindings ?? defaultFloatKeybindings)
const floatRuntimeIdentity = ref<RuntimeIdentityHandshakeV1 | null>(null)
const rootElement = ref<HTMLElement | null>(null)
const keyboardFocus = ref<HTMLElement | null>(null)
const quickJumpRegistry = createQuickJumpRegistryV7({ surfaceId: 'float', root: () => rootElement.value })
const expanded = ref(false)
const presentationPending = ref(true)
const floatState = ref<CodexFloatWindowState>({ expanded: false, pinned: false, resizing: false, resizeCorner: null, expandedSize: null })
const searchText = ref('')
const searchInput = ref<HTMLInputElement | null>(null)
const searchField = ref<HTMLElement | null>(null)
const searchMeasure = ref<HTMLElement | null>(null)
const searchMetaEl = ref<HTMLElement | null>(null)
const searchPlaceholderHidden = ref(false)
const searchMetaPad = ref(0)
const taskScroll = ref<HTMLElement | null>(null)
const selectedKeys = ref<Set<string>>(new Set())
const focusedKey = ref('')
const rangeAnchorKey = ref('')
const COLLAPSIBLE_DYNAMIC_STATUS_GROUPS = new Set(['pinned', 'active', 'stopped', 'completed'])
const collapsedStatusGroups = ref<Record<string, true>>({})
const quickMode = ref(false)
const batchPlacement = ref<'top' | 'bottom'>('bottom')
const panel = ref<PanelState>(null)
const panelLayer = ref<HTMLElement | null>(null)
const aliasEditor = ref<AliasEditor>(null)
const aliasInput = ref<HTMLInputElement | null>(null)
const composer = ref<ComposerState | null>(null)
const composerDialog = ref<HTMLElement | null>(null)
const composerTextarea = ref<HTMLTextAreaElement | null>(null)
const composerModelSelect = ref<HTMLSelectElement | null>(null)
const composerImageInput = ref<HTMLInputElement | null>(null)
const pendingConfirm = ref<{
  id: string
  label: string
  until: number
  operationId: string
  source: 'archive-button' | 'batch-archive' | 'project-archive' | 'manual-row-open'
} | null>(null)
const liveMessage = ref('')
const pendingTaskActions = new Map<string, {
  key: string
  label: string
  status: string
  timer: ReturnType<typeof setTimeout> | null
}>()
let taskActionSequence = 0
let taskActionFeedbackTimer: ReturnType<typeof setTimeout> | null = null
const drawerActiveIndex = ref(0)
const highlightOwner = ref<'mouse' | 'keyboard'>('mouse')
const hoveredTaskKey = ref('')
const previewKeyboardKey = ref('')
const shiftPreview = ref<ShiftPreview>(null)
const shiftHeld = ref(false)
const shiftPreviewSuppressed = ref(false)
const tooltipLayer = ref<InstanceType<typeof OperationTooltipLayer> | null>(null)
const optimisticProjectCollapsed = ref<Record<string, boolean>>({})

const runtimeReloadRequired = computed(() => (
  floatRuntimeIdentity.value?.status !== 'host-loaded'
  || snapshot.value?.runtimeIdentity?.status !== 'host-loaded'
  || snapshot.value?.runtimeIdentity?.actual.hostAssetId !== __EYPC_HOST_ASSET_ID__
  || snapshot.value?.runtimeIdentity?.actual.rendererAssetId !== __EYPC_RENDERER_ASSET_ID__
))
// The first host snapshot arrives asynchronously. Keep actions gated while
// waiting, but absence is not evidence that recreating the window will help.
const runtimeIdentityMismatch = computed(() => (
  (floatRuntimeIdentity.value !== null && floatRuntimeIdentity.value.status !== 'host-loaded')
  || (snapshot.value !== null && (
    snapshot.value.runtimeIdentity?.status !== 'host-loaded'
    || snapshot.value.runtimeIdentity?.actual.hostAssetId !== __EYPC_HOST_ASSET_ID__
    || snapshot.value.runtimeIdentity?.actual.rendererAssetId !== __EYPC_RENDERER_ASSET_ID__
  ))
))
const runtimeReloadMessage = computed(() => (
  !runtimeIdentityMismatch.value
    ? '正在等待主插件完成连接'
    : floatRuntimeIdentity.value?.status === 'reload-required'
    ? floatRuntimeIdentity.value.message
    : snapshot.value?.runtimeIdentity?.message || 'Float 与主插件运行版本不一致，请重新接入并重新打开 Float'
))
// `mode: 'tasks'` 是专项跳转：标记只落在展示出来的会话行上，激活等同于点击标题（直接打开），
// 而不是普通模式的「把高亮移过去」。两种模式共用同一套标记/筛选/Escape 逻辑。
const quickJump = ref<{ open: boolean; mode: 'all' | 'tasks'; query: string; sourceTargets: FloatQuickTarget[]; targets: FloatQuickTarget[]; activeTargetId: string | null }>({
  open: false,
  mode: 'all',
  query: '',
  sourceTargets: [],
  targets: [],
  activeTargetId: null
})

let stopSnapshot: (() => void) | null = null
let stopState: (() => void) | null = null
let stopActivate: (() => void) | null = null
let drag: { x: number; y: number; moved: boolean; pointerId: number } | null = null
let resize: { pointerId: number; corner: CodexFloatResizeCorner; captureTarget: HTMLElement } | null = null
let railHoverTimer: ReturnType<typeof setTimeout> | null = null
let suppressRailHover = false
let collapseTimer: ReturnType<typeof setTimeout> | null = null
let transitionReadyFrame: number | null = null
let transitionReadyKey = ''
let presentationReadyFrame: number | null = null
let presentationReadyKey = ''
let presentationScheduledKey = ''
let confirmTimer: ReturnType<typeof setTimeout> | null = null
let lastHintAnchor: HTMLElement | null = null
let taskScrollResizeObserver: ResizeObserver | null = null
let searchLayoutObserver: ResizeObserver | null = null
let hoverInside = false
let focusWithin = false
let ignoreCompactClick = false
let restoreCompactFocus = false
let lastMousePoint = { x: Number.NaN, y: Number.NaN }
let keyboardMouseOrigin = { x: Number.NaN, y: Number.NaN }
let composerTrigger: HTMLElement | null = null
let panelTrigger: HTMLElement | null = null
let aliasTrigger: HTMLElement | null = null
let quickJumpTrigger: HTMLElement | null = null
let pendingTaskFocusSource: 'manual-quick-jump' | null = null
let archiveConfirmationSequence = 0

const fallbackColors = CODEX_THEME_PRESETS[0].colors
const fallbackWaterAppearance = CODEX_THEME_PRESETS[0].waterAppearance
const fallbackExpandedCardAppearance = CODEX_THEME_PRESETS[0].expandedCardAppearance
// Native style and geometry travel in one state message, independently of
// quota snapshot revisions, so a drop can display the rail immediately.
const settings = computed(() => snapshot.value ? { ...snapshot.value, style: floatState.value.style || snapshot.value.style } : null)
const quota = computed(() => snapshot.value?.quota)
const emptyTaskSnapshot = emptyCompanionTaskPackage()
const taskState = computed(() => {
  const taskSnapshot = snapshot.value?.taskSnapshot
  return taskSnapshot
    ? projectCompanionTaskSnapshot(taskSnapshot, snapshot.value?.taskInventory)
    : projectCompanionTaskSnapshot(emptyTaskSnapshot)
})
const conversations = computed(() => taskState.value.conversations)
const dynamicStatus = computed(() => taskState.value.dynamic)
const compact = computed(() => buildCodexCompactPresentation({
  quota: quota.value || { version: 1, status: 'idle', plan: '', short: null, weekly: null, updatedAt: 0 },
  compactFields: snapshot.value?.compactFields || [],
  conversationInboxEnabled: snapshot.value?.conversationInboxEnabled === true,
  taskCounts: dynamicStatus.value.compactCounts
}))
const compactCounts = computed(() => compact.value.taskCounts)
const companionSlice = computed(() => snapshot.value?.companion || null)
const quotaResetClock = ref(Date.now())
const companionQuotaSurface = computed(() => resolveCompanionQuotaSurface(companionSlice.value, {
  primary: compact.value.primary,
  secondary: compact.value.secondary,
  quota: quota.value,
  quotaAccount: snapshot.value?.quotaAccount,
  now: quotaResetClock.value
}))
const companionWaterBall = computed(() => companionQuotaSurface.value.presentation)
const companionResetItems = computed(() => companionResetButtons(companionQuotaSurface.value.result.resets))
let quotaResetTimer: ReturnType<typeof setInterval> | null = null
function taskFocusItem(task: CodexTaskCard): Extract<FocusItem, { kind: 'task' }> {
  return { kind: 'task', key: `task:${task.key}`, task, marker: resolveCompanionRowMarker(task)! }
}
function taskProvider(task: CodexTaskCard): CompanionProviderId {
  return companionTaskProvider(task)
}

function projectMarker(project: CodexProjectCard): CompanionProjectMarker {
  return resolveCompanionProjectMarker(project)!
}

const enabledProjectProviders = computed(() => {
  const enablement = snapshot.value?.companion?.providers ?? DEFAULT_COMPANION_ENABLEMENT
  return COMPANION_PROVIDER_IDS.filter((provider) => isCompanionProviderEnabled(enablement, provider))
})

function providerEnabled(provider: CompanionProviderId) {
  return enabledProjectProviders.value.includes(provider)
}

function taskMatchesProjectFilter(task: CodexTaskCard) {
  const provider = taskProvider(task)
  return providerEnabled(provider) && (projectProviderFilter.value === 'all' || provider === projectProviderFilter.value)
}

function projectVisibleProviders(project: CodexProjectCard) {
  const declared = project.providers?.length
    ? project.providers
    : [...new Set(project.tasks.map((task) => taskProvider(task)))]
  const providers = declared.length ? declared : ['codex' as CompanionProviderId]
  return providers.filter((provider) => providerEnabled(provider) && (projectProviderFilter.value === 'all' || provider === projectProviderFilter.value))
}

function projectMatchesProvider(project: CodexProjectCard) {
  return projectVisibleProviders(project).length > 0
}
const primaryPercent = computed(() => compact.value.primary?.bucket.remainingPercent ?? 0)
const selectedWeekly = computed(() => codexWeeklyReading(compact.value.primary, compact.value.secondary))
const edgeStyle = computed(() => settings.value?.style === 'edge')
const parkedDragStyle = computed(() => {
  if (!floatState.value.parked || edgeStyle.value) return undefined
  const card = settings.value?.style === 'card'
  const offset = floatState.value.compactOffset
  if (!offset) return undefined
  const height = card ? 82 : 94
  return {
    left: `${offset.x}px`,
    top: `${offset.y + height / 2}px`,
    width: `${card ? 156 : 94}px`,
    height: `${height / 2}px`
  }
})
const edgePanelStyle = computed(() => rectStyle(floatState.value.placement?.panel))
const edgeSlotStyle = computed(() => rectStyle(floatState.value.placement?.slot))
function rectStyle(rect?: { x: number; y: number; width: number; height: number } | null) {
  return rect ? { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px` } : undefined
}
function clearRailHover() {
  if (railHoverTimer) clearTimeout(railHoverTimer)
  railHoverTimer = null
}
function onRailHover(event: PointerEvent) {
  clearRailHover()
  if (event.pointerType === 'touch' || suppressRailHover || drag || floatState.value.dragging || expanded.value) return
  railHoverTimer = setTimeout(() => {
    railHoverTimer = null
    if (!drag && !floatState.value.dragging && !suppressRailHover) requestExpansion(true)
  }, 200)
}
function onRailLeave() { clearRailHover(); if (!drag && !floatState.value.dragging) suppressRailHover = false }
function togglePreviewPin() {
  if (drag || floatState.value.dragging) return
  window.eypcFloat?.setExpansion(true, !floatState.value.pinned)
}

/** Window family short labels come from the shared vocabulary; the card must not author `5h` on its own. */
const windowShortLabels = { short: CLAUDE_QUOTA_WINDOW_LABELS.short.short, weekly: CLAUDE_QUOTA_WINDOW_LABELS.weekly.short }
const compactSurfaceTheme = computed(() => resolveCodexSurfaceTheme(settings.value?.style || 'water', settings.value?.colors || fallbackColors, primaryPercent.value))
const expandedSurfaceTheme = computed(() => resolveCodexExpandedCardTheme(
  settings.value?.colors || fallbackColors,
  settings.value?.expandedCardAppearance || fallbackExpandedCardAppearance,
  primaryPercent.value
))
const surfaceTheme = computed(() => expanded.value ? expandedSurfaceTheme.value : compactSurfaceTheme.value)
const rootStyle = computed<Record<string, string | number>>(() => ({
  ...codexThemeCssVars(surfaceTheme.value),
  ...codexWaterAppearanceCssVars(settings.value?.waterAppearance || fallbackWaterAppearance, settings.value?.colors || fallbackColors),
  '--edge-codex': expandedSurfaceTheme.value.quotaCodex,
  '--edge-claude': expandedSurfaceTheme.value.quotaClaude,
  '--water-level': `${primaryPercent.value}%`,
  '--codex-counter-input': settings.value?.counterColors?.input || '#E5486F',
  '--codex-counter-active': settings.value?.counterColors?.active || '#258BC7',
  '--codex-counter-unread': settings.value?.counterColors?.unread || '#B84D91'
}))

watch(rootStyle, (tokens) => {
  if (typeof document === 'undefined') return
  for (const [name, value] of Object.entries(tokens)) document.documentElement.style.setProperty(name, String(value))
}, { immediate: true })

/** A reading is also its own refresh trigger: one click forces both providers' quota lanes. */
function refreshQuotaFromChip(chip: Pick<CompanionQuotaChip, 'provider'>) {
  if (!action('codex.quota.refresh', { source: 'float-quota-chip', provider: chip.provider })) return
  liveMessage.value = '正在刷新额度读数'
  quotaFeedback.value = '正在刷新额度读数…'
  quotaFeedbackPending = true
}
/**
 * Visible outcome of the last manual refresh (RAW-203). The receipt arrives
 * with the next snapshot; the line stays a few seconds, long enough to read
 * why the App lane did or did not answer, then yields the row back.
 */
const quotaFeedback = ref('')
let quotaFeedbackPending = false
let quotaFeedbackTimer: ReturnType<typeof setTimeout> | null = null
watch(() => companionSlice.value?.quotaRefreshReceipt?.at ?? 0, (at) => {
  if (!at) return
  const receipt = companionSlice.value?.quotaRefreshReceipt
  if (!receipt || !quotaFeedbackPending && Date.now() - at > 15_000) return
  quotaFeedbackPending = false
  const text = companionQuotaRefreshReceiptText(receipt)
  quotaFeedback.value = text
  liveMessage.value = text
  if (quotaFeedbackTimer) clearTimeout(quotaFeedbackTimer)
  quotaFeedbackTimer = setTimeout(() => { quotaFeedback.value = '' }, 8_000)
})
const searchPlaceholder = computed(() => {
  if (!quickMode.value) return companionSearchPlaceholder(false)
  return searchQuickIndex.value.length ? '筛选任务，按行内提示跳转' : '筛选任务'
})
const searchAlertText = computed(() => companionSearchAlertText({
  compatibility: taskState.value.compatibility,
  compatibilityMessage: taskState.value.compatibilityMessage,
  conversationStatus: conversations.value?.status,
  conversationErrorMessage: conversations.value?.errorMessage,
  claudeGapNote: claudeRealtimeGapNote(companionSlice.value)
}))
const searchResultCount = computed(() => {
  if (!normalizedSearch()) return tabs.value.find((tab) => tab.id === selectedUiTab.value)?.count || 0
  if (selectedUiTab.value === 'dynamic') return dynamicStatus.value.tasks.filter((task) => taskMatches(task)).length
  if (selectedUiTab.value === 'completed') return [...(conversations.value?.completed || []), ...(conversations.value?.completedUnread || [])].filter((task) => taskMatches(task)).length
  if (selectedUiTab.value === 'hidden') return conversations.value?.hidden.filter((task) => taskMatches(task)).length || 0
  return new Set(renderRows.value.filter((row) => row.kind === 'project').map((row) => row.project.key)).size
})
const searchMetaText = computed(() => companionSearchMetaText({
  tab: selectedUiTab.value,
  dynamicTaskWindowHours: settings.value && 'dynamicTaskWindowHours' in settings.value
    && typeof settings.value.dynamicTaskWindowHours === 'number' ? settings.value.dynamicTaskWindowHours : undefined,
  count: searchResultCount.value,
  filtered: Boolean(normalizedSearch()),
  hasInventory: conversations.value?.completeness === 'verified' || conversations.value?.status === 'stale'
}))
const searchMetaHint = computed(() => selectedUiTab.value === 'dynamic'
  ? `${searchMetaText.value}；时间范围用于普通近期任务，待继续不受时间限制；置顶、待输入和已完成未读也不受限。已隐藏和已暂停任务不计入；折叠分组不减少条数。`
  : `${searchMetaText.value}；数量对应当前页签及搜索筛选，折叠分组不减少条数。`)
const searchIconHint = computed(() => companionSearchIconHint(
  searchAlertText.value,
  searchPlaceholderHidden.value,
  searchPlaceholder.value
))
const searchLiveText = computed(() => {
  const parts = [searchAlertText.value, searchMetaText.value].filter(Boolean)
  if (parts.length) return parts.join(' · ')
  return snapshot.value ? '' : '等待真实会话预检'
})
const statusText = computed(() => searchLiveText.value || '等待真实会话预检')
const compactAriaLabel = computed(() => {
  const label = settings.value?.style === 'card'
    ? compact.value.ariaLabel
    : `${compact.value.ariaLabel}${companionWaterBall.value.ariaSuffix}${companionWaterBall.value.quotaGrid.ariaSuffix}`
  if (snapshot.value && (taskState.value.compatibility === 'degraded' || quota.value?.status === 'stale' || quota.value?.status === 'error' || conversations.value?.status === 'stale' || conversations.value?.status === 'error')) return `${label}，${statusText.value}`
  return label
})
const composerHasContent = computed(() => Boolean(composer.value?.image || composer.value?.prompt.trim()))

function normalizedSearch() {
  return searchText.value.trim().toLocaleLowerCase()
}

function taskMatches(task: CodexTaskCard, query = normalizedSearch()) {
  if (!query) return true
  return [task.displayName, task.name, task.originalName, task.alias, task.projectName, task.originalProjectName]
    .some((value) => value?.toLocaleLowerCase().includes(query))
}

function taskDisplayLabel(task: CodexTaskCard) {
  return task.alias || task.originalName || task.displayName || task.name || '未命名任务'
}

function taskTooltip(task: CodexTaskCard) {
  return task.originalName || task.name || '未命名任务'
}

function taskMetaLine(task: CodexTaskCard) {
  return buildCompanionTaskMetaLine({
    task,
    statusLabel: taskStateLabel(task),
    now: Date.now(),
    elapsedDetail: formatTaskTime(task.lastQuestionAt),
    timestampDetail: formatTaskDateTime(task.lastQuestionAt)
  })
}

function displayOrderedTasks(tasks: CodexTaskCard[]) {
  const pinnedSection = conversations.value?.projectSections.find((section) => section.id === 'pinned')
  const pinnedTaskKeys = (pinnedSection?.entries || [])
    .filter((entry) => entry.kind === 'task')
    .map((entry) => entry.task.key)
  return orderCodexTasksForDisplay(tasks, pinnedTaskKeys)
}

function displayPinnedTasks(tasks: CodexTaskCard[]) {
  const pinnedSection = conversations.value?.projectSections.find((section) => section.id === 'pinned')
  const ranks = new Map((pinnedSection?.entries || [])
    .filter((entry) => entry.kind === 'task')
    .map((entry, index) => [entry.task.key, index]))
  return displayOrderedTasks(tasks).sort((left, right) => (
    (ranks.get(left.key) ?? Number.MAX_SAFE_INTEGER) - (ranks.get(right.key) ?? Number.MAX_SAFE_INTEGER)
  ))
}

function toggleStatusGroup(groupKey: string) {
  const next = { ...collapsedStatusGroups.value }
  if (next[groupKey]) delete next[groupKey]
  else next[groupKey] = true
  collapsedStatusGroups.value = next
}

function expandStatusGroup(groupKey: string) {
  if (!collapsedStatusGroups.value[groupKey]) return
  const next = { ...collapsedStatusGroups.value }
  delete next[groupKey]
  collapsedStatusGroups.value = next
}

const renderRows = computed<RenderRow[]>(() => {
  const value = conversations.value
  if (!value) return []
  const searchQuery = normalizedSearch()
  const usedProjectRows = new Set<string>()

  function addTaskRow(task: CodexTaskCard, sectionId?: string, parentProjectKey?: string, nested = false): RenderRow {
    return { ...taskFocusItem(task), sectionId, parentProjectKey, nested }
  }

  function addProjectRow(project: CodexProjectCard, hiddenProject = false): RenderRow {
    return {
      kind: 'project',
      key: hiddenProject ? `hidden-project:${project.key}` : `project:${project.key}`,
      project,
      marker: projectMarker(project),
      sectionId: hiddenProject ? 'hidden-projects' : 'projects',
      hiddenProject
    }
  }

  function taskMatched(task: CodexTaskCard) {
    return taskMatches(task, searchQuery)
  }

  function projectMatched(project: CodexProjectCard) {
    if (!searchQuery) return true
    return [project.name, project.originalName, project.alias]
      .filter(Boolean)
      .some((candidate) => candidate!.toLocaleLowerCase().includes(searchQuery))
  }

  if (selectedUiTab.value === 'dynamic') {
    const statusGroups = dynamicStatus.value.groups
    const groups = [
      // Parked work sits above live work: it is there to be found again, not to
      // compete for attention, and it is the one group the activity window
      // cannot retire.
      { key: 'pinned', title: '置顶', tone: 'pinned' as const, tasks: statusGroups.pinned },
      { key: 'input', title: '待输入', tone: 'input' as const, tasks: statusGroups.input },
      { key: 'active', title: '正在进行中', tone: 'active' as const, tasks: statusGroups.active },
      { key: 'unknown', title: '状态未知', tone: 'unknown' as const, tasks: statusGroups.unknown || [] },
      { key: 'stopped', title: '待继续', tone: 'stopped' as const, tasks: statusGroups.stopped },
      { key: 'unread', title: '已完成未读', tone: 'unread' as const, tasks: statusGroups.unread },
      { key: 'completed', title: '已完成', tone: 'completed' as const, tasks: statusGroups.completed }
    ]
    return groups.flatMap((group): RenderRow[] => {
      const matched = group.tasks.filter((task) => taskMatched(task))
      const tasks = group.key === 'pinned'
        ? displayPinnedTasks(matched)
        : group.key === 'input' || group.key === 'unread'
        ? orderCodexAttentionTasks(matched)
        : displayOrderedTasks(matched)
      if (!tasks.length) return []
      const collapsible = COLLAPSIBLE_DYNAMIC_STATUS_GROUPS.has(group.key)
      const collapsed = collapsible && collapsedStatusGroups.value[group.key] === true
      return [
        { kind: 'status-section', key: `status:${group.key}`, groupKey: group.key, title: group.title, count: tasks.length, tone: group.tone, collapsible, collapsed },
        ...(collapsed ? [] : tasks.map((task): RenderRow => ({ ...taskFocusItem(task), dynamicGroup: group.key })))
      ]
    })
  }

  if (selectedUiTab.value === 'completed') {
    const unread = orderCodexAttentionTasks(value.completedUnread.filter((task) => taskMatched(task)))
    const tasks = [...unread, ...displayOrderedTasks(value.completed.filter((task) => taskMatched(task)))]
    return tasks.map((task) => addTaskRow(task))
  }

  if (selectedUiTab.value === 'hidden') {
    const matched = value.hidden.filter((task) => taskMatched(task))
    const paused = displayOrderedTasks(matched.filter((task) => task.planPaused))
    const ordinary = displayOrderedTasks(matched.filter((task) => !task.planPaused))
    return [
      ...(paused.length ? [
        { kind: 'status-section' as const, key: 'hidden:paused', title: '已暂停', count: paused.length, tone: 'stopped' as const },
        ...paused.map((task) => addTaskRow(task))
      ] : []),
      ...(ordinary.length ? [
        { kind: 'status-section' as const, key: 'hidden:ordinary', title: '普通隐藏', count: ordinary.length, tone: 'unknown' as const },
        ...ordinary.map((task) => addTaskRow(task))
      ] : [])
    ]
  }

  const rows: RenderRow[] = []
  const addSectionTasks = (target: RenderRow[], tasks: CodexTaskCard[], sectionId: string, parentProjectKey?: string, forceOpen = false) => {
    const visibleTasks = displayOrderedTasks(tasks.filter((task) => taskMatched(task)))
    if (!visibleTasks.length) return
    for (const task of visibleTasks) target.push(addTaskRow(task, sectionId, parentProjectKey, forceOpen))
  }

  for (const section of value.projectSections) {
    const sectionRows: RenderRow[] = []
    for (const entry of section.entries) {
      if (entry.kind === 'project') {
        if (!projectMatchesProvider(entry.project)) continue
        const filteredProject = {
          ...entry.project,
          providers: projectVisibleProviders(entry.project),
          tasks: entry.project.tasks.filter((task) => taskMatchesProjectFilter(task))
        }
        const shouldShowAllTasks = projectMatched(filteredProject)
        const projectTasks = displayOrderedTasks(shouldShowAllTasks || !searchQuery ? filteredProject.tasks : filteredProject.tasks.filter((task) => taskMatched(task)))
        if (projectTasks.length || shouldShowAllTasks) {
          const row = addProjectRow(filteredProject)
          usedProjectRows.add(row.key)
          sectionRows.push(row)
          const openChildren = !isProjectCollapsed(filteredProject) || Boolean(searchQuery)
          if (openChildren) {
            const children = shouldShowAllTasks || !searchQuery ? filteredProject.tasks : filteredProject.tasks.filter((task) => taskMatched(task))
            addSectionTasks(sectionRows, children, section.id, filteredProject.key, openChildren)
          }
        }
      } else {
        if (taskMatchesProjectFilter(entry.task) && taskMatched(entry.task)) sectionRows.push(addTaskRow(entry.task, section.id))
      }
    }
    if (sectionRows.length) {
      const groupKey = `project-section:${section.id}`
      const collapsed = !searchQuery && collapsedStatusGroups.value[groupKey] === true
      rows.push({
        kind: 'status-section',
        key: `section:${section.id}`,
        groupKey,
        title: section.title,
        count: sectionRows.length,
        tone: section.id === 'pinned' ? 'pinned' : 'active',
        collapsible: true,
        collapsed
      })
      if (!collapsed) rows.push(...sectionRows)
    }
  }

  if (value.hiddenProjects.length) {
    const hiddenGroupKey = 'project-section:hidden-projects'
    const hiddenCollapsed = !searchQuery && collapsedStatusGroups.value[hiddenGroupKey] === true
    rows.push({
      kind: 'hidden-project-section',
      key: 'hidden-projects',
      groupKey: hiddenGroupKey,
      title: '已隐藏项目',
      collapsible: true,
      collapsed: hiddenCollapsed
    })
    const hiddenProjects = (hiddenCollapsed ? [] : value.hiddenProjects)
      .filter((project) => projectMatchesProvider(project))
      .map((project) => ({
        ...project,
        providers: projectVisibleProviders(project),
        tasks: project.tasks.filter((task) => taskMatchesProjectFilter(task))
      }))
      .filter((project) => !searchQuery || projectMatched(project))
    for (const project of hiddenProjects) {
      const row = addProjectRow(project, true)
      if (usedProjectRows.has(row.key)) continue
      usedProjectRows.add(row.key)
      rows.push(row)
    }
  }

  return rows
})
function isSectionRow(row: RenderRow | undefined): row is SectionRow {
  return row?.kind === 'section' || row?.kind === 'status-section' || row?.kind === 'hidden-project-section'
}

const leadingSectionRow = computed(() => {
  const firstRow = renderRows.value[0]
  return settings.value?.conversationInboxEnabled && isSectionRow(firstRow) ? firstRow : null
})
const listRenderRows = computed(() => leadingSectionRow.value ? renderRows.value.slice(1) : renderRows.value)

function sectionHeadingProps(row: SectionRow) {
  if (row.kind === 'section') return { title: row.section.title, variant: 'project' as const }
  return {
    title: row.title,
    ...(row.kind === 'status-section' ? { tone: row.tone, count: row.count } : { variant: 'hidden-project' as const }),
    collapsible: row.collapsible,
    collapsed: row.collapsed,
    quickDigit: quickIndexLabel(row.key),
    quickHint: quickIndexHint(row.key, '展开')
  }
}

function toggleSectionRow(row: SectionRow) {
  if (row.kind !== 'section' && row.groupKey) toggleStatusGroup(row.groupKey)
}

const focusItems = computed<FocusItem[]>(() => renderRows.value.filter((row): row is FocusItem => row.kind === 'task' || row.kind === 'project'))
const focusedItem = computed(() => focusItems.value.find((item) => item.key === focusedKey.value) || null)

const QUICK_INDEX_LIMIT = 10
/** 编号落在可执行的可见项上；折叠的状态分组只占一个“展开”编号。 */
const projectSectionGroupKeys = computed(() => renderRows.value.flatMap((row) => {
  if ((row.kind === 'status-section' || row.kind === 'hidden-project-section') && row.groupKey?.startsWith('project-section:')) return [row.groupKey]
  return []
}))
const projectSectionsAllCollapsed = computed(() => {
  const keys = projectSectionGroupKeys.value
  return keys.length > 0 && keys.every((key) => collapsedStatusGroups.value[key] === true)
})

function toggleAllProjectSections() {
  const keys = projectSectionGroupKeys.value
  if (!keys.length) return
  const collapse = !projectSectionsAllCollapsed.value
  const next = { ...collapsedStatusGroups.value }
  for (const key of keys) {
    if (collapse) next[key] = true
    else delete next[key]
  }
  collapsedStatusGroups.value = next
}

function taskQuickOpenEligible(task: CodexTaskCard) {
  return task.companionCapabilities?.open !== false
}

const quickIndexRows = computed(() => renderRows.value
  .filter((row): row is QuickIndexRow => (
    row.kind === 'task' && taskQuickOpenEligible(row.task)
    || (row.kind === 'status-section' || row.kind === 'hidden-project-section') && Boolean(row.groupKey) && row.collapsible === true && row.collapsed === true
  ))
  .slice(0, QUICK_INDEX_LIMIT))
const listQuickIndex = computed(() => buildQuickIndex(false))
const searchQuickIndex = computed(() => buildQuickIndex(true))
const quickIndexByRowKey = computed(() => {
  const byRow = new Map<string, QuickIndexEntry[]>()
  for (const entry of quickIndexForTarget(keyboardFocus.value)) {
    const previous = byRow.get(entry.row.key) || []
    previous.push(entry)
    byRow.set(entry.row.key, previous)
  }
  return byRow
})

function quickIndexLabel(rowKey: string) {
  const entries = quickIndexByRowKey.value.get(rowKey)
  if (!entries?.length) return ''
  const digit = String(entries[0].slot % QUICK_INDEX_LIMIT)
  const shortcuts = entries.map((entry) => entry.shortcutId)
  const defaults = quickMode.value ? [`Ctrl+${digit}`, `Alt+${digit}`] : [`Alt+${digit}`]
  return shortcuts.length === defaults.length && defaults.every((shortcut) => shortcuts.includes(shortcut))
    ? digit : shortcuts.join(' / ')
}

function quickIndexHint(rowKey: string, action = '打开') {
  const entries = quickIndexByRowKey.value.get(rowKey)
  return entries?.length ? `，快捷键 ${entries.map((entry) => entry.shortcutId).join(' 或 ')} ${action}` : ''
}

const visibleTaskKeys = computed(() => new Set(renderRows.value.filter((row): row is Extract<RenderRow, { kind: 'task' }> => row.kind === 'task').map((row) => row.task.key)))
const selectedTasks = computed(() => (conversations.value?.all || []).filter((task) => selectedKeys.value.has(task.key) && visibleTaskKeys.value.has(task.key)))
const archivingTaskKeys = computed(() => new Set(snapshot.value?.archivingTaskKeys || []))
const showBatchToolbar = computed(() => selectedTasks.value.length >= 2)
const drawerIsBatch = computed(() => selectedTasks.value.length >= 2)
const drawerItem = computed<FocusItem | null>(() => {
  if (drawerIsBatch.value) return panel.value?.item || focusedItem.value
  const selected = selectedTasks.value[0]
  if (selected) return taskFocusItem(selected)
  return panel.value?.item || focusedItem.value
})

const composerModels = computed(() => composer.value?.context.modelCatalog.models || [])
const selectedUiTab = ref<UiConversationTab>('dynamic')
const projectProviderFilter = ref<CompanionProjectFilter>('all')
const acceptedTaskRevision = ref(0)
const renderedTaskRevision = ref(0)
const appliedBaseRevision = ref(0)

watch(() => {
  const taskSnapshot = snapshot.value?.taskSnapshot
  // Reading the shared projection here makes the post-flush callback depend on
  // the exact task presentation that the template just consumed.
  return {
    revision: taskSnapshot?.packageRevision || 0,
    generatedAt: taskState.value.generatedAt,
    taskCount: taskState.value.conversations.all.length
  }
}, (rendered) => {
  if (rendered.revision <= renderedTaskRevision.value
    || floatRuntimeIdentity.value?.status !== 'host-loaded') return
  renderedTaskRevision.value = rendered.revision
  window.eypcFloat?.ackTaskSnapshot?.('applied', rendered.revision)
}, { flush: 'post' })
const projectFilters = computed(() => [
  { id: 'all' as const, label: '全部' },
  ...enabledProjectProviders.value.map((provider) => ({
    id: provider,
    label: `只显示 ${COMPANION_PROVIDER_LABELS[provider]}`
  }))
])

watch(enabledProjectProviders, (providers) => {
  const current = projectProviderFilter.value
  if (current !== 'all' && !providers.includes(current)) projectProviderFilter.value = 'all'
})

const projectCount = computed(() => {
  const value = conversations.value
  if (!value) return 0
  return value.projects.filter((project) => projectMatchesProvider(project)).length
})
const projectTaskCount = computed(() => {
  const tasks = new Set<string>()
  for (const project of conversations.value?.projects || []) {
    if (!projectMatchesProvider(project)) continue
    for (const task of project.tasks) if (taskMatchesProjectFilter(task)) tasks.add(task.key)
  }
  return tasks.size
})
const tabs = computed(() => {
  const value = conversations.value
  if (!value) return []
  return [
    { id: 'dynamic', label: '动态', count: dynamicStatus.value.tasks.length },
    { id: 'completed', label: '已完成', count: value.completed.length + value.completedUnread.length },
    { id: 'hidden', label: '已隐藏', count: value.hiddenCount },
    { id: 'projects', label: '项目', count: projectCount.value }
  ] satisfies Array<{ id: UiConversationTab; label: string; count: number }>
})
const tabLabelToBackend: Record<UiConversationTab, CodexTaskTab> = {
  dynamic: 'ongoing',
  completed: 'completed',
  hidden: 'hidden',
  projects: 'projects'
}

function switchComposerTab(tab: UiConversationTab) {
  clearConfirm()
  selectedUiTab.value = tab
  action('codex.tab.set', { tab: tabLabelToBackend[tab] })
}

function setProjectProviderFilter(filter: CompanionProjectFilter) {
  projectProviderFilter.value = filter
}

function onProjectFilterKeydown(event: KeyboardEvent, index: number) {
  if (hasKeyboardLayer() || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(shortcutFromEvent(event))) return
  blockHandledShortcutEvent(event)
  const nextIndex = event.key === 'Home'
    ? 0
    : event.key === 'End'
      ? projectFilters.value.length - 1
      : (index + (event.key === 'ArrowRight' ? 1 : -1) + projectFilters.value.length) % projectFilters.value.length
  setProjectProviderFilter(projectFilters.value[nextIndex].id)
  void nextTick(() => rootElement.value?.querySelectorAll<HTMLElement>('.float-project-provider-tabs [role="tab"]')[nextIndex]?.focus())
}

function focusSelectedComposerTab() {
  void nextTick(() => {
    rootElement.value?.querySelector<HTMLElement>('.float-task-tabs [role="tab"][aria-selected="true"]')?.focus({ preventScroll: true })
  })
}

function composerPickerOptionForChats(context: CodexNewThreadSelectionContext): ComposerProjectPickerOption {
  const project = conversations.value?.projects.find((candidate) => candidate.key === 'chats')
  return {
    key: 'project:chats:none',
    label: '不选择项目（默认 Chats）',
    target: project ? {
      projectKey: project.key,
      projectAlias: project.actionAlias || 'chats',
      projectName: project.name,
      projectKind: 'chats',
      projectFingerprint: context.projectFingerprint
    } : {
      projectKey: 'chats',
      projectAlias: 'chats',
      projectName: 'Chats',
      projectKind: 'chats',
      projectFingerprint: context.projectFingerprint
    },
    disabled: false
  }
}

function projectToComposerTarget(project: CodexProjectCard, projectFingerprint: string): CodexNewThreadTarget {
  return {
    projectKey: project.key,
    projectAlias: project.actionAlias || project.key,
    projectName: project.name,
    projectKind: project.kind,
    projectFingerprint
  }
}

function composerProjectOptions(context: CodexNewThreadSelectionContext): ComposerProjectPickerOption[] {
  const options: ComposerProjectPickerOption[] = [composerPickerOptionForChats(context)]
  const knownProjects = conversations.value?.projects || []
  for (const project of knownProjects) {
    if (project.key === 'chats') continue
    options.push({
      key: `project:${project.key}`,
      label: `${project.name}（${project.kind === 'chats' ? 'Chats' : '项目'}）`,
      target: projectToComposerTarget(project, context.projectFingerprint),
      disabled: !project.actionAlias,
      disabledReason: project.actionAlias ? undefined : '项目动作已失效'
    })
  }
  return options
}

function mapUiTab(input?: CodexTaskTab) {
  if (input === 'completed') return 'completed'
  if (input === 'hidden') return 'hidden'
  if (input === 'projects') return 'projects'
  return 'dynamic'
}

watch(() => conversations.value?.activeTab, (value) => {
  selectedUiTab.value = mapUiTab(value)
}, { immediate: true })

function fallbackFocus() {
  void nextTick(() => {
    const preferred = rootElement.value?.querySelector<HTMLElement>(`[data-focus-key="${focusedKey.value}"]`)
      || rootElement.value?.querySelector<HTMLElement>('[data-focus-key]')
      || taskScroll.value
    preferred?.focus({ preventScroll: true })
  })
}

function restoreTrigger(trigger: HTMLElement | null) {
  if (trigger?.isConnected && window.getComputedStyle(trigger).display !== 'none' && window.getComputedStyle(trigger).visibility !== 'hidden') {
    void nextTick(() => trigger.focus({ preventScroll: true }))
    return
  }
  fallbackFocus()
}

function projectForNewThread(explicit?: CodexProjectCard): CodexProjectCard | null {
  if (explicit) return explicit
  const item = focusedItem.value
  const projectKey = item?.kind === 'project' ? item.project.key : item?.kind === 'task' ? item.task.projectKey : ''
  const project = conversations.value?.projects.find((candidate) => candidate.key === projectKey)
  return project || conversations.value?.projects.find((candidate) => candidate.key === 'chats') || null
}

function selectionContext(): CodexNewThreadSelectionContext {
  const modelCatalog: CodexModelCatalogSnapshotV1 = snapshot.value?.modelCatalog || {
    version: 1,
    status: 'idle',
    models: [],
    fingerprint: '',
    updatedAt: 0
  }
  return {
    quota: quota.value || { version: 1, status: 'idle', plan: '', short: null, weekly: null, updatedAt: 0 },
    modelCatalog,
    contextFingerprint: snapshot.value?.newThreadContextFingerprint || '',
    projectFingerprint: conversations.value?.sourceFingerprint || '',
    receivedAt: snapshot.value?.generatedAt || Date.now()
  }
}

function resolveComposerModel(context: CodexNewThreadSelectionContext) {
  return resolveCodexNewThreadModel({
    quota: context.quota,
    modelCatalog: context.modelCatalog,
    preferredModelId: snapshot.value?.newThreadPreferredModel || ''
  })
}

function closeShiftPreview(suppressUntilRelease = false) {
  shiftPreview.value = null
  previewKeyboardKey.value = ''
  if (suppressUntilRelease && shiftHeld.value) shiftPreviewSuppressed.value = true
}

function openComposer(project?: CodexProjectCard, focusModel = false) {
  if (project && projectMarker(project).claudeOnly) {
    liveMessage.value = projectMutationBlockedReason(project, '新建会话')
    return
  }
  const targetProject = projectForNewThread(project)
  if (!targetProject) {
    liveMessage.value = '当前没有可用的项目上下文'
    return
  }
  composerTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
  closeQuickJump()
  closeShiftPreview(true)
  clearConfirm()
  aliasEditor.value = null
  panel.value = null
  const context = selectionContext()
  const projectOptions = composerProjectOptions(context)
  const targetAlias = targetProject.key === 'chats' ? 'chats' : (targetProject.actionAlias || '')
  const targetIndex = projectOptions.findIndex((item) => item.target.projectKey === targetProject.key && item.target.projectAlias === targetAlias)
  const model = resolveComposerModel(context)
  const targetAliasMissing = !targetAlias
  composer.value = {
    target: {
      projectKey: targetProject.key,
      projectAlias: targetAlias,
      projectName: targetProject.name,
      projectKind: targetProject.kind,
      projectFingerprint: context.projectFingerprint
    },
    context,
    model,
    selectionKind: 'auto',
    prompt: '',
    image: null,
    submitting: false,
    error: targetAliasMissing ? '项目动作已过期，请刷新后重试' : '',
    errorCode: targetAliasMissing ? 'project-alias-missing' : '',
    retryAllowed: true,
    staleConfirmation: false,
    manualOnly: false,
    reopenAlias: '',
    projectPickerOpen: false,
    projectPickerIndex: targetIndex >= 0 ? targetIndex : 0,
    projectPickerOptions: projectOptions
  }
  void nextTick(() => {
    const state = composer.value
    if (!state) return
    const option = state.projectPickerOptions[state.projectPickerIndex]
    if (option?.disabled) state.projectPickerIndex = firstEnabledProjectPickerIndex(state.projectPickerOptions)
    if (focusModel) composerModelSelect.value?.focus({ preventScroll: true })
    else composerTextarea.value?.focus({ preventScroll: true })
  })
}

function clearComposerImage(state = composer.value) {
  if (!state?.image) return
  URL.revokeObjectURL(state.image.previewUrl)
  state.image = null
  if (composerImageInput.value) composerImageInput.value.value = ''
}

function addComposerImage(file: File | null) {
  const state = composer.value
  if (!state || !file) return
  if (!COMPOSER_IMAGE_TYPES.has(file.type)) {
    state.error = '仅支持 PNG、JPEG 或 WebP 图片'
    state.errorCode = 'image-type-unsupported'
    return
  }
  if (file.size <= 0 || file.size > COMPOSER_IMAGE_MAX_BYTES) {
    state.error = '图片需小于 20MB'
    state.errorCode = 'image-too-large'
    return
  }
  clearComposerImage(state)
  state.image = { file, previewUrl: URL.createObjectURL(file) }
  state.error = ''
  state.errorCode = ''
}

function onComposerImageChange(event: Event) {
  const input = event.target as HTMLInputElement
  addComposerImage(input.files?.[0] || null)
}

function onComposerImageDrop(event: DragEvent) {
  event.preventDefault()
  addComposerImage([...Array.from(event.dataTransfer?.files || [])].find((file) => COMPOSER_IMAGE_TYPES.has(file.type)) || null)
}

function onComposerPaste(event: ClipboardEvent) {
  const image = [...Array.from(event.clipboardData?.items || [])]
    .find((item) => item.kind === 'file' && COMPOSER_IMAGE_TYPES.has(item.type))
    ?.getAsFile() || null
  if (!image) return
  event.preventDefault()
  addComposerImage(image)
}

function firstEnabledProjectPickerIndex(options: ComposerProjectPickerOption[]) {
  const enabled = options.findIndex((item) => !item.disabled)
  return enabled >= 0 ? enabled : 0
}

function nextProjectPickerIndex(current: number, direction: -1 | 1, options: ComposerProjectPickerOption[]) {
  if (!options.length) return current
  const len = options.length
  let next = current
  for (let step = 0; step < len; step += 1) {
    next = (next + direction + len) % len
    if (!options[next].disabled) return next
  }
  return current
}

function closeProjectPicker(preserve = false) {
  if (!composer.value) return
  composer.value.projectPickerOpen = false
  if (!preserve) composer.value.projectPickerIndex = Math.max(0, composer.value.projectPickerIndex)
}

function selectComposerProject(index: number) {
  const state = composer.value
  if (!state) return
  const option = state.projectPickerOptions[index]
  if (!option || option.disabled) {
    if (option?.disabled) {
      state.error = option.disabledReason || '当前项目不可用'
      state.errorCode = 'project-unavailable'
    } else {
      state.error = '项目选择异常，请重试'
      state.errorCode = 'project-selection-invalid'
    }
    return
  }
  state.target = option.target
  state.projectPickerOpen = false
  const missingAlias = option.target.projectAlias !== 'chats' && !option.target.projectAlias
  state.error = missingAlias ? '项目动作已过期，请刷新后重试' : ''
  state.errorCode = missingAlias ? 'project-alias-missing' : ''
  state.retryAllowed = true
  void nextTick(() => {
    const optionIndex = state.projectPickerOptions.findIndex((candidate) => candidate.target.projectKey === option.target.projectKey && candidate.target.projectAlias === option.target.projectAlias)
    state.projectPickerIndex = optionIndex >= 0 ? optionIndex : state.projectPickerIndex
  })
}

function openComposerProjectPicker() {
  if (!composer.value) return
  if (composer.value.projectPickerOpen) return
  composer.value.projectPickerOpen = true
  const index = composer.value.projectPickerOptions.findIndex(
    (option) => option.target.projectKey === composer.value!.target.projectKey && option.target.projectAlias === composer.value!.target.projectAlias
  )
  const nextIndex = index >= 0 ? index : firstEnabledProjectPickerIndex(composer.value.projectPickerOptions)
  composer.value.projectPickerIndex = Math.max(0, nextIndex)
  if (composer.value.projectPickerOptions[composer.value.projectPickerIndex]?.disabled) {
    composer.value.projectPickerIndex = nextProjectPickerIndex(
      composer.value.projectPickerIndex,
      1,
      composer.value.projectPickerOptions
    )
  }
  if (composer.value.projectPickerOptions[composer.value.projectPickerIndex]?.disabled) {
    composer.value.projectPickerIndex = firstEnabledProjectPickerIndex(composer.value.projectPickerOptions)
  }
  void nextTick(() => {
    const selected = composerDialog.value?.querySelector<HTMLElement>(`[data-composer-project-index="${composer.value?.projectPickerIndex}"]`)
    selected?.focus()
    selected?.scrollIntoView({ block: 'nearest' })
  })
}

function cancelComposer() {
  if (!composer.value) return
  composer.value.prompt = ''
  clearComposerImage(composer.value)
  composer.value.projectPickerOpen = false
  composer.value.projectPickerIndex = Math.max(0, firstEnabledProjectPickerIndex(composer.value.projectPickerOptions))
  composer.value = null
  const trigger = composerTrigger
  composerTrigger = null
  restoreTrigger(trigger)
}

function selectComposerModel(modelId: string) {
  const state = composer.value
  if (!state) return
  const resolved = resolveManualCodexModel({ modelId, quota: state.context.quota, modelCatalog: state.context.modelCatalog })
  if (!resolved) {
    state.error = '所选模型已不可用'
    state.errorCode = 'model-unavailable'
    return
  }
  state.model = resolved
  state.selectionKind = 'manual'
  state.error = ''
  state.errorCode = ''
  state.staleConfirmation = false
}

function onComposerModelChange(event: Event) {
  selectComposerModel((event.target as HTMLSelectElement).value)
}

async function submitComposer(mode: 'send-and-open' | 'create-empty') {
  const state = composer.value
  if (!state || state.submitting) return
  if (mode === 'create-empty' && (state.image || state.prompt.trim())) {
    state.error = '已有首轮内容，请使用“发送并打开”'
    state.errorCode = 'content-requires-send'
    return
  }
  if (state.image) {
    await openImageFallback(state)
    return
  }
  if (state.model.status !== 'ready' || !state.model.modelId) {
    state.error = '当前策略无法确定可用模型，请先手动选择'
    state.errorCode = 'model-required'
    composerModelSelect.value?.focus()
    return
  }
  if (mode === 'send-and-open' && !state.prompt.trim()) {
    state.error = '请输入首轮提示词；Enter 换行，Ctrl/Cmd+Enter 发送'
    state.errorCode = 'prompt-required'
    composerTextarea.value?.focus()
    return
  }
  if (!state.target.projectAlias || !state.context.contextFingerprint) {
    state.error = '项目或额度上下文尚未就绪，请刷新后重试'
    state.errorCode = 'context-unavailable'
    return
  }
  state.submitting = true
  state.error = ''
  state.errorCode = ''
  try {
    const result = await window.eypcFloat?.createThread({
      target: {
        projectKey: state.target.projectKey,
        projectAlias: state.target.projectAlias,
        projectFingerprint: state.target.projectFingerprint
      },
      modelId: state.model.modelId,
      contextFingerprint: state.context.contextFingerprint,
      mode,
      selectionKind: state.selectionKind,
      ...(mode === 'send-and-open' ? { prompt: state.prompt } : {})
    })
    if (!result) throw new Error('bridge unavailable')
    if (result.outcome === 'stale-selection' && result.context) {
      const previousModelId = state.model.modelId
      state.context = result.context
      if (result.target) state.target = result.target
      const manual = state.selectionKind === 'manual'
        ? resolveManualCodexModel({ modelId: previousModelId, quota: result.context.quota, modelCatalog: result.context.modelCatalog })
        : null
      state.model = manual || resolveComposerModel(result.context)
      state.selectionKind = manual ? 'manual' : 'auto'
      state.error = result.message || '额度、模型目录或项目已更新，请再次确认'
      state.errorCode = result.errorCode || 'selection-stale'
      state.retryAllowed = true
      state.staleConfirmation = true
      state.manualOnly = false
      return
    }
    if (result.outcome === 'opened' || result.outcome === 'created') {
      state.prompt = ''
      liveMessage.value = result.outcome === 'opened'
        ? `已使用 ${state.model.modelName} 创建并确认打开会话`
        : `已使用 ${state.model.modelName} 创建会话；打开请求已发送，等待 Codex 确认`
      composer.value = null
      composerTrigger = null
      fallbackFocus()
      return
    }
    if (result.outcome === 'reopen-available') {
      state.prompt = ''
      state.reopenAlias = result.reopenAlias || ''
      state.error = result.message || '会话已启动，但页面未打开'
      state.errorCode = result.errorCode || 'open-failed'
      state.retryAllowed = true
      state.manualOnly = false
      return
    }
    state.error = result.message || '新会话创建失败'
    state.errorCode = result.errorCode || 'create-failed'
    state.retryAllowed = result.retryAllowed !== false
    state.manualOnly = result.outcome === 'manual-only'
  } catch {
    state.error = '新会话桥接暂不可用，提示词仍保留在当前编辑器内存中'
    state.errorCode = 'bridge-unavailable'
    state.retryAllowed = true
  } finally {
    if (composer.value === state) state.submitting = false
  }
}

async function openImageFallback(state: ComposerState) {
  const prompt = state.prompt.trim()
  if (!prompt) {
    state.error = '请同时填写首轮提示词；图片将由你在 Codex 中手动粘贴'
    state.errorCode = 'prompt-required'
    composerTextarea.value?.focus()
    return
  }
  state.submitting = true
  state.error = ''
  state.errorCode = ''
  try {
    const copied = await window.eypcFloat?.copyText(prompt)
    if (!copied) {
      state.error = '无法复制首轮文字，未打开 Codex 空白会话'
      state.errorCode = 'clipboard-unavailable'
      return
    }
    const result = await window.eypcFloat?.openBlank()
    if (result?.outcome === 'opened' || result?.outcome === 'dispatched') {
      liveMessage.value = result.outcome === 'opened'
        ? '已确认打开 Codex 空白会话并复制首轮文字；请粘贴图片并手动选择模型'
        : 'Codex 空白会话打开请求已发送，首轮文字已复制；请等待原生界面显示后粘贴图片并手动选择模型'
      cancelComposer()
      return
    }
    state.error = result?.message || 'Codex 空白页打开失败；首轮文字仍在剪贴板'
    state.errorCode = result?.errorCode || 'blank-open-failed'
  } finally {
    if (composer.value === state) state.submitting = false
  }
}

async function retryOpenComposerThread() {
  const state = composer.value
  if (!state?.reopenAlias || state.submitting) return
  state.submitting = true
  const result = await window.eypcFloat?.reopenThread(state.reopenAlias)
  state.submitting = false
  if (result?.outcome === 'opened' || result?.outcome === 'dispatched') {
    liveMessage.value = result.outcome === 'opened'
      ? '已确认重新打开新会话'
      : '重新打开请求已发送，等待 Codex 原生确认'
    cancelComposer()
  } else state.error = result?.message || '重试打开失败'
}

async function openBlankFromComposer() {
  const state = composer.value
  if (!state || state.submitting) return
  state.submitting = true
  const result = await window.eypcFloat?.openBlank()
  state.submitting = false
  if (result?.outcome === 'opened' || result?.outcome === 'dispatched') {
    state.prompt = ''
    liveMessage.value = result.outcome === 'opened'
      ? '已确认打开 Codex 空白页；请在 Codex 中手动选择模型'
      : 'Codex 空白页打开请求已发送；等待原生界面显示后请手动选择模型'
    cancelComposer()
  } else state.error = result?.message || 'Codex 空白页打开失败'
}

function onComposerKeydown(event: KeyboardEvent, shortcut: string, target: HTMLElement) {
  if (!composer.value || composer.value.submitting) return
  if (composer.value.projectPickerOpen) {
    if (shortcut === 'ArrowUp' || shortcut === 'ArrowDown') {
      const options = composer.value.projectPickerOptions
      if (!options.length) return
      blockHandledShortcutEvent(event)
      const direction = shortcut === 'ArrowUp' ? -1 : 1
      const next = nextProjectPickerIndex(composer.value.projectPickerIndex, direction, options)
      composer.value.projectPickerIndex = next
      void nextTick(() => {
        const nextOption = composerDialog.value?.querySelector<HTMLElement>(`[data-composer-project-index="${composer.value?.projectPickerIndex}"]`)
        nextOption?.focus()
        nextOption?.scrollIntoView({ block: 'nearest' })
      })
      return
    }
    if (shortcut === 'Enter') {
      blockHandledShortcutEvent(event)
      selectComposerProject(composer.value.projectPickerIndex)
      return
    }
    if (shortcut === 'F' && !isEditableTarget(target)) {
      blockHandledShortcutEvent(event)
      closeProjectPicker()
      return
    }
  } else if (shortcut === 'F' && !isEditableTarget(target)) {
    blockHandledShortcutEvent(event)
    openComposerProjectPicker()
    return
  } else if (shortcut === 'Ctrl+Enter') {
    blockHandledShortcutEvent(event)
    void submitComposer('send-and-open')
    return
  }
  if (shortcut !== 'Tab' && shortcut !== 'Shift+Tab') return
  const focusable = Array.from(composerDialog.value?.querySelectorAll<HTMLElement>('button:not(:disabled), textarea:not(:disabled), select:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])') || [])
    .filter((element) => element.isConnected && window.getComputedStyle(element).display !== 'none' && window.getComputedStyle(element).visibility !== 'hidden')
  if (!focusable.length) return
  const current = focusable.indexOf(document.activeElement as HTMLElement)
  const next = event.shiftKey ? (current <= 0 ? focusable.length - 1 : current - 1) : (current < 0 || current === focusable.length - 1 ? 0 : current + 1)
  blockHandledShortcutEvent(event)
  focusable[next].focus({ preventScroll: true })
}

const drawerActions = computed<DrawerAction[]>(() => {
  if (drawerIsBatch.value) {
    const tasks = selectedTasks.value
    const archivable = tasks.filter((task) => task.canArchive)
    const hidden = tasks.filter((task) => !task.planReady && task.isHidden && task.hiddenKind)
    const visible = tasks.filter((task) => !task.planReady && !task.isHidden)
    const pausablePlans = tasks.filter((task) => task.companionCapabilities?.pause === true)
    const resumablePlans = tasks.filter((task) => task.companionCapabilities?.resume === true)
    const unpinned = tasks.filter((task) => task.pinSource !== 'local')
    const pinned = tasks.filter((task) => task.pinSource === 'local')
    return [
      { id: 'batch-archive', label: `归档可归档项（${archivable.length}/${tasks.length}）`, danger: true, disabled: !archivable.length, disabledReason: '选中项没有当前可归档的任务', run: requestTaskArchive },
      { id: 'batch-hide', label: `移到已隐藏（${visible.length}）`, disabled: !visible.length, disabledReason: '选中项均已隐藏或属于 Plan', run: () => visible.forEach(hideTask) },
      { id: 'batch-restore', label: `恢复显示（${hidden.length}）`, disabled: !hidden.length, disabledReason: '选中项没有可恢复的普通隐藏任务', run: () => hidden.forEach(restoreTask) },
      { id: 'batch-pause-plan', label: `暂停 Plan（${pausablePlans.length}）`, disabled: !pausablePlans.length, disabledReason: '选中项没有可暂停的 Plan', run: () => action('codex.tasks.pausePlan', { items: pausablePlans.map((task) => ({ key: task.key, revisionAt: task.revisionAt })) }) },
      { id: 'batch-resume-plan', label: `恢复 Plan（${resumablePlans.length}）`, disabled: !resumablePlans.length, disabledReason: '选中项没有可恢复的 Plan', run: () => action('codex.tasks.resumePlan', { items: resumablePlans.map((task) => ({ key: task.key, revisionAt: task.revisionAt })) }) },
      { id: 'batch-pin', label: `本地置顶（${unpinned.length}）`, disabled: !unpinned.length, disabledReason: '选中项均已置顶', run: () => unpinned.forEach((task) => togglePin(taskFocusItem(task))) },
      { id: 'batch-unpin', label: `取消本地置顶（${pinned.length}）`, disabled: !pinned.length, disabledReason: '选中项没有本地置顶', run: () => pinned.forEach((task) => togglePin(taskFocusItem(task))) },
      { id: 'batch-clear', label: '清空选择', run: clearSelection }
    ]
  }
  const item = drawerItem.value
  if (!item) return []
  if (item.kind === 'task') {
    const project = conversations.value?.projects.find((candidate) => candidate.key === item.task.projectKey)
    const canCreateInProject = taskCanCreateInProject(item.task, project)
    const planActions: DrawerAction[] = item.task.planReady
      ? [
          {
            id: item.task.planPaused ? 'task-resume-plan' : 'task-pause-plan',
            label: item.task.planPaused ? '恢复 Plan' : '暂停 Plan',
            disabled: item.task.planPaused
              ? item.task.companionCapabilities?.resume !== true
              : item.task.companionCapabilities?.pause !== true,
            disabledReason: planActionBlockedReason(item.task, item.task.planPaused ? '恢复' : '暂停'),
            run: () => togglePlanPause(item.task)
          },
          {
            id: 'task-execute-plan',
            label: '实施计划',
            disabled: item.task.companionCapabilities?.executePlan !== true,
            disabledReason: planActionBlockedReason(item.task, '执行'),
            run: () => requestPlanExecute(item.task)
          }
        ]
      : [{ id: 'task-hide', label: item.task.isHidden ? '恢复显示' : '移到已隐藏', disabled: item.task.isHidden && !item.task.hiddenKind, run: () => item.task.isHidden ? restoreTask(item.task) : hideTask(item.task) }]
    // The stand-in only exists to answer an `unknown` phase, so the options
    // appear on exactly the rows that have a gap to fill. Putting them in the
    // shared drawer rather than a second overlay keeps one menu, one keyboard
    // model, and makes them reachable by right-click as well as the shortcut.
    const manualPhaseActions: DrawerAction[] = item.task.companionPhase === 'unknown'
      ? MANUAL_PHASE_OPTIONS.map((option) => ({
          id: `task-manual-phase-${option.phase}`,
          label: `标记为「${option.label}」`,
          run: () => setManualPhase(item.task, option.phase)
        }))
      : item.task.manualPhase
        ? [{ id: 'task-manual-phase-clear', label: '取消手动指定的状态', run: () => setManualPhase(item.task, '') }]
        : []
    return [
      { id: 'task-open', label: '打开', disabled: item.task.companionCapabilities?.open === false, disabledReason: '任务打开能力不可用', run: () => openTask(item.task) },
      { id: 'task-new-thread', label: '在当前项目新建会话', disabled: !canCreateInProject, disabledReason: taskProjectActionBlockedReason(item.task, project), run: () => openComposer(project) },
      { id: 'task-new-thread-model', label: '选择模型新建会话', disabled: !canCreateInProject, disabledReason: taskProjectActionBlockedReason(item.task, project), run: () => openComposer(project, true) },
      { id: 'task-detail', label: '查看详情', run: () => openDetailPanel(item) },
      { id: 'task-alias', label: '编辑别名', run: () => editAlias(item) },
      { id: 'task-pin', label: pinMenuLabel(item), disabled: pinIsReadOnly(item), disabledReason: pinSourceHint(item), run: () => togglePin(item) },
      ...manualPhaseActions,
      ...planActions,
      ...(item.task.companionCapabilities?.continueTask === true
        ? [{ id: 'task-continue', label: '继续任务', run: () => requestTaskContinue(item.task) }]
        : []),
      { id: 'task-archive', label: '真实归档', danger: true, disabled: !item.task.canArchive, disabledReason: taskArchiveBlockedReason(item.task), run: requestTaskArchive }
    ]
  }
  return [
    { id: 'project-new-thread', label: '新建会话', disabled: !item.project.actionAlias || item.marker.claudeOnly, disabledReason: projectActionBlockedReason(item.marker, '新建会话'), run: () => openComposer(item.project) },
    { id: 'project-new-thread-model', label: '选择模型新建会话', disabled: !item.project.actionAlias || item.marker.claudeOnly, disabledReason: projectActionBlockedReason(item.marker, '新建会话'), run: () => openComposer(item.project, true) },
    { id: 'project-toggle', label: isProjectCollapsed(item.project) ? '展开项目' : '折叠项目', run: () => toggleProject(item.project) },
    { id: 'project-detail', label: '查看项目详情', run: () => openDetailPanel(item) },
    { id: 'project-alias', label: '编辑项目别名', run: () => editAlias(item) },
    { id: 'project-pin', label: item.project.pinSource === 'native' ? 'Codex 原生置顶（只读）' : item.project.pinSource === 'local' ? '取消本地置顶' : '本地置顶', disabled: item.project.kind === 'chats' || item.project.pinSource === 'native' || item.marker.claudeOnly, disabledReason: item.project.kind === 'chats' ? 'Chats 分组不可置顶' : item.marker.claudeOnly ? projectActionBlockedReason(item.marker, '项目置顶') : '原生置顶顺序由 Codex 管理', run: () => togglePin(item) },
    { id: 'project-hide', label: isProjectHidden(item.project) ? '恢复项目分组' : '隐藏项目分组', disabled: item.project.kind === 'chats' || item.marker.claudeOnly, disabledReason: item.project.kind === 'chats' ? 'Chats 分组不可隐藏' : projectActionBlockedReason(item.marker, '项目隐藏'), run: () => toggleProjectHidden(item.project) },
    { id: 'project-archive', label: '归档已完成任务', danger: true, disabled: !item.project.actionAlias || item.marker.claudeOnly, disabledReason: projectActionBlockedReason(item.marker, '归档'), run: () => requestProjectArchive(item.project) },
    { id: 'project-remove', label: '从 Codex 侧栏移除', danger: true, disabled: item.project.kind === 'chats' || item.marker.claudeOnly || !item.project.actionAlias || !conversations.value?.sourceFingerprint, disabledReason: item.project.kind === 'chats' ? 'Chats 分组不可移除' : projectActionBlockedReason(item.marker, '从 Codex 移除'), run: () => requestProjectRemove(item.project) }
  ]
})

function action(actionId: string, args: Record<string, unknown> = {}) {
  if (floatState.value.resizing || resize || drag || floatState.value.dragging) return false
  const dispatched = window.eypcFloat?.action(actionId, args) === true
  if (!dispatched) liveMessage.value = '浮窗操作未送达，请重新打开 EyPc 后重试'
  return dispatched
}

function requestExpansion(nextExpanded: boolean) {
  const blocked = Boolean(floatState.value.resizing || resize || drag || floatState.value.dragging)
  window.eypcFloat?.observeInteraction?.('expansion-intent', {
    blocked, nextExpanded, expanded: expanded.value, hostExpanded: floatState.value.expanded,
    reason: floatState.value.resizing || resize ? 'resizing' : drag || floatState.value.dragging ? 'dragging' : 'ready'
  })
  if (blocked) return
  if (collapseTimer) clearTimeout(collapseTimer)
  window.eypcFloat?.setExpansion(nextExpanded, nextExpanded && floatState.value.pinned)
}

function compactSurfaceVerticalRatio(event: MouseEvent | PointerEvent, surface: HTMLElement) {
  const bounds = surface.getBoundingClientRect()
  if (bounds.width <= 0 || bounds.height <= 0) return null
  const insideSurface = event.clientX >= bounds.left
    && event.clientX <= bounds.right
    && event.clientY >= bounds.top
    && event.clientY <= bounds.bottom
  if (!insideSurface) return null
  return (event.clientY - bounds.top) / bounds.height
}

function isCompactExpansionZone(event: MouseEvent | PointerEvent, surface: HTMLElement) {
  const ratio = compactSurfaceVerticalRatio(event, surface)
  return ratio !== null && ratio <= 1 / 3
}

function isCompactDragZone(event: PointerEvent, surface: HTMLElement) {
  const ratio = compactSurfaceVerticalRatio(event, surface)
  return ratio !== null && ratio >= 1 / 2
}

function onCompactClick(event: MouseEvent) {
  if (ignoreCompactClick) {
    ignoreCompactClick = false
    return
  }
  const surface = event.currentTarget as HTMLElement | null
  if (event.detail !== 0 && (!surface || !isCompactExpansionZone(event, surface))) return
  requestExpansion(true)
}

function compactCounterHint(kind: 'input' | 'active' | 'unread') {
  const count = compactCounts.value[kind]
  if (kind === 'input') return `待输入 ${count} · 最新优先，循环打开；新增待输入后重新开始`
  if (kind === 'active') return `进行中 ${count}`
  return `未读 ${count} · 最新优先，连续触发依次打开`
}

function queueCompactCounterHint(event: Event, kind: 'input' | 'active' | 'unread') {
  if (event instanceof PointerEvent && event.pointerType === 'touch') return
  clearCompactCounterHint()
  const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  if (!target) return
  tooltipLayer.value?.showManual(target, compactCounterHint(kind), { kind: 'compact', boundary: target.closest('.float-compact-shell'), delay: 200 })
}

function clearCompactCounterHint() {
  tooltipLayer.value?.hideManual(false, 'compact')
}

function openCompactStatus(kind: 'input' | 'active' | 'unread') {
  if (kind === 'active') {
    requestExpansion(true)
    return
  }
  if (kind === 'unread') {
    action('codex.completed-unread.openFirst')
    return
  }
  action('codex.input.open')
}

function openTask(task: CodexTaskCard, source: 'card-click' | 'manual-quick-jump' | 'local-shortcut' = quickMode.value ? 'manual-quick-jump' : 'card-click') {
  action('codex.task.open', { key: task.key, source })
}

function openFocusedTask(task: CodexTaskCard) {
  openTask(task, quickMode.value ? 'manual-quick-jump' : 'local-shortcut')
}

function taskProject(task: CodexTaskCard) {
  return conversations.value?.projects.find((project) => project.key === task.projectKey)
}

/**
 * Selectable stand-in phases, in the order the status vocabulary reads them.
 * Labels match `taskStateLabel` so the menu and the icon never name the same
 * state two different ways.
 */
const MANUAL_PHASE_OPTIONS: readonly { phase: CodexManualPhaseValue; label: string }[] = [
  { phase: 'running', label: '进行中' },
  { phase: 'waiting-input', label: '等待输入' },
  { phase: 'waiting-approval', label: '等待审批' },
  { phase: 'completed', label: '已完成' },
  { phase: 'stopped', label: '待继续' }
]

/**
 * The status icon keeps its selection gesture; the command modifier is what adds
 * the state menu, and only on a row that actually has an `unknown` gap. Every
 * other row and every unmodified click behave exactly as before, so the
 * additive-selection habit the rest of the row uses is not redefined here.
 */
function onTaskStateClick(row: FocusItem, event: MouseEvent) {
  focusedKey.value = row.key
  if (row.kind === 'task' && hasCommandModifier(event) && row.task.companionPhase === 'unknown') {
    openContextDrawer(row, event)
    return
  }
  if (row.kind === 'task') activateTaskSelection(row.task, event)
}

function taskStateHint(task: CodexTaskCard) {
  const base = `${taskStateLabel(task)}；点击切换选择`
  return task.companionPhase === 'unknown' ? `${base}，${COMMAND_MODIFIER_LABEL}+点击手动指定状态` : base
}

function setManualPhase(task: CodexTaskCard, phase: CodexManualPhaseValue | '') {
  action('codex.task.manualPhase', { key: task.key, phase, revisionAt: task.revisionAt })
}

function hideTask(task: CodexTaskCard) {
  action('codex.task.hide', { key: task.key, revisionAt: task.revisionAt })
}

function restoreTask(task: CodexTaskCard) {
  if (task.hiddenKind) action('codex.task.restore', { key: task.key, revisionAt: task.revisionAt, kind: task.hiddenKind })
}

function planActionBlockedReason(task: CodexTaskCard, actionName: '暂停' | '恢复' | '执行') {
  if (!task.planReady) return '当前任务没有可继续的已完成 Plan'
  if (actionName === '暂停' && task.companionCapabilities?.pause !== true) return '当前 Plan 状态不可暂停'
  if (actionName === '恢复' && task.companionCapabilities?.resume !== true) return '当前 Plan 状态不可恢复'
  if (actionName === '执行' && task.companionCapabilities?.executePlan !== true) return '当前 Plan 尚未完成，或任务已有其它待决状态'
  return actionName === '执行' ? '实施计划' : `${actionName} Plan`
}

function togglePlanPause(task: CodexTaskCard) {
  const actionName = task.planPaused ? '恢复' : '暂停'
  const capability = task.planPaused ? task.companionCapabilities?.resume : task.companionCapabilities?.pause
  if (capability !== true) {
    liveMessage.value = planActionBlockedReason(task, actionName)
    return
  }
  action(task.planPaused ? 'codex.task.resumePlan' : 'codex.task.pausePlan', {
    key: task.key,
    revisionAt: task.revisionAt
  })
}

function requestTaskContinue(task: CodexTaskCard) {
  if (task.companionCapabilities?.continueTask !== true) return
  requestTaskAction(task, 'continue-task')
}

function requestPlanExecute(task: CodexTaskCard) {
  if (task.companionCapabilities?.executePlan !== true) {
    liveMessage.value = planActionBlockedReason(task, '执行')
    return
  }
  requestTaskAction(task, 'execute-plan')
}

function showTaskActionFeedback(key: string, message: string) {
  liveMessage.value = message
  if (taskActionFeedbackTimer) clearTimeout(taskActionFeedbackTimer)
  taskActionFeedbackTimer = null
  void nextTick(() => {
    if (!rootElement.value?.isConnected || !expanded.value || pendingConfirm.value || liveMessage.value !== message) return
    const row = rootElement.value?.querySelector<HTMLElement>(`[data-focus-key="task:${CSS.escape(key)}"]`)
    const anchor = row?.querySelector<HTMLElement>('.action-continue, .action-create')
      || rootElement.value?.querySelector<HTMLElement>('.float-expanded-card') || null
    showActionHint(anchor, message, { sticky: true })
    taskActionFeedbackTimer = setTimeout(() => {
      taskActionFeedbackTimer = null
      if (liveMessage.value === message && !pendingConfirm.value && tooltipLayer.value?.hasStickyHint()) clearActionHint(true)
    }, 10_000)
  })
}

function requestTaskAction(task: CodexTaskCard, command: CodexTaskActionReceipt['command']) {
  const label = taskDisplayLabel(task)
  if ([...pendingTaskActions.values()].some((item) => item.key === task.key)) {
    showTaskActionFeedback(task.key, `${label}：请求仍在处理中，请勿重复发送`)
    return
  }
  taskActionSequence += 1
  const operationId = `float-${command}-${Date.now().toString(36)}-${taskActionSequence.toString(36)}`
  const pending = { key: task.key, label, status: '', timer: null as ReturnType<typeof setTimeout> | null }
  pendingTaskActions.set(operationId, pending)
  let dispatched = false
  try {
    dispatched = action(command === 'execute-plan' ? 'codex.task.executePlan' : 'codex.task.continueTask', {
      key: task.key, revisionAt: task.revisionAt, operationId
    })
  } catch {
    liveMessage.value = '浮窗操作结果未确认，请核对原任务；未自动重发'
  }
  if (!dispatched) {
    pendingTaskActions.delete(operationId)
    showTaskActionFeedback(task.key, liveMessage.value)
    return
  }
  showTaskActionFeedback(task.key, `${label}：正在等待主插件核对任务`)
  pending.timer = setTimeout(() => {
    pending.timer = null
    showTaskActionFeedback(task.key, `${label}：尚未收到最终结果，请核对原任务；未自动重发`)
  }, 90_000)
}

function taskActionHint(task: CodexTaskCard, command: CodexTaskActionReceipt['command']) {
  const receipt = [...(snapshot.value?.taskActionReceipts || [])].reverse().find((item) => (
    item.key === task.key && item.command === command && item.revisionAt === task.revisionAt
  ))
  return receipt?.message || (command === 'execute-plan' ? planActionBlockedReason(task, '执行') : '继续任务')
}

function taskSecondaryActionHint(task: CodexTaskCard) {
  if (task.planReady) return planActionBlockedReason(task, task.planPaused ? '恢复' : '暂停')
  return task.isHidden ? '恢复会话显示' : '移到 Companion 已隐藏区'
}

function taskSecondaryActionDisabled(task: CodexTaskCard) {
  if (task.planReady) return task.planPaused
    ? task.companionCapabilities?.resume !== true
    : task.companionCapabilities?.pause !== true
  return task.isHidden && !task.hiddenKind
}

function runTaskSecondaryAction(task: CodexTaskCard) {
  if (task.planReady) togglePlanPause(task)
  else if (task.isHidden) restoreTask(task)
  else hideTask(task)
}

function toggleProject(project: CodexProjectCard) {
  const collapsed = !isProjectCollapsed(project)
  optimisticProjectCollapsed.value = { ...optimisticProjectCollapsed.value, [project.key]: collapsed }
  action('codex.project.collapse', { key: project.key, collapsed })
}

function isProjectHidden(project: CodexProjectCard) {
  return conversations.value?.hiddenProjects.some((item) => item.key === project.key) === true
}

function toggleProjectHidden(project: CodexProjectCard) {
  if (project.kind === 'chats') return
  if (projectMarker(project).claudeOnly) {
    liveMessage.value = projectMutationBlockedReason(project, '项目隐藏')
    return
  }
  action(isProjectHidden(project) ? 'codex.project.show' : 'codex.project.hide', { key: project.key })
}

function isProjectCollapsed(project: CodexProjectCard) {
  return Object.prototype.hasOwnProperty.call(optimisticProjectCollapsed.value, project.key)
    ? optimisticProjectCollapsed.value[project.key]
    : project.collapsed
}

/** Task rows whose provider accepts the EyPc pin write. */
function pinProviderWritable(item: FocusItem) {
  return item.kind === 'task' && item.task.companionCapabilities?.pin === true
}

/** Provider of the row; project rows are Codex-only surfaces. */
function pinProviderOf(item: FocusItem) {
  return item.kind === 'task' ? companionTaskProvider(item.task) : 'codex'
}

/** "Codex 置顶" / "Claude App 星标" / "Cursor 置顶" from the manifest pin policy. */
function pinProviderLabel(item: FocusItem) {
  return companionPinNativeLabel(pinProviderOf(item))
}

function pinProviderSyncName(item: FocusItem) {
  return companionPinAppLabel(pinProviderOf(item))
}

/** The app's own pin is set on this row, whether or not a local pin layers on it. */
function pinProviderPinned(item: FocusItem) {
  return item.kind === 'task' ? item.task.providerPinned === true : item.project.pinSource === 'native'
}

function pinSourceHint(item: FocusItem) {
  if (item.kind === 'project' && item.project.kind === 'chats') return 'Chats 分组不可置顶'
  if (item.kind === 'project' && item.marker.claudeOnly) return projectActionBlockedReason(item.marker, '项目置顶')
  const source = item.kind === 'task' ? item.task.pinSource : item.project.pinSource
  const nativeLabel = pinProviderLabel(item)
  if (item.kind === 'task' && item.task.providerPinFreshness === 'verifying') {
    const prefix = source === 'local' ? 'EyPc 本地置顶 · ' : ''
    return `${prefix}${nativeLabel}核验中`
  }
  if (source === 'native') {
    if (pinProviderWritable(item)) return `来源：${nativeLabel} · 点击取消并同步`
    // The plugin cannot write this app's pin: a click layers a local pin so
    // the row survives an in-app unpin, and the app-side pin stays as is.
    return item.kind === 'task'
      ? `来源：${nativeLabel} · 点击叠加 EyPc 本地置顶；应用内取消请在应用中操作`
      : '来源：Codex 原生置顶 · 顺序只读'
  }
  if (source === 'local') {
    if (pinProviderWritable(item)) return `来源：EyPc 本地置顶（${pinProviderSyncName(item)} 未同步） · 点击取消`
    return pinProviderPinned(item)
      ? `来源：${nativeLabel} + EyPc 本地置顶 · 点击取消本地置顶；应用内${pinProviderOf(item) === 'claude' ? '星标' : '置顶'}请在应用中取消`
      : '来源：EyPc 本地置顶 · 点击取消'
  }
  return pinProviderWritable(item) ? `未置顶 · 点击后同步置顶到 ${pinProviderSyncName(item)}` : '未置顶 · 点击后由 EyPc 本地置顶'
}

function pinMenuLabel(item: FocusItem) {
  const source = item.kind === 'task' ? item.task.pinSource : item.project.pinSource
  if (pinProviderWritable(item)) {
    const name = pinProviderSyncName(item)
    return source ? `取消置顶（同步 ${name}）` : `置顶（同步 ${name}）`
  }
  if (source === 'native') return item.kind === 'task' ? `叠加本地置顶（${pinProviderLabel(item)}保留）` : `${pinProviderLabel(item)}（只读）`
  return source === 'local' ? '取消本地置顶' : '本地置顶'
}

function pinSourceValue(item: FocusItem) {
  if (item.kind === 'project' && (item.project.kind === 'chats' || item.marker.claudeOnly)) return 'blocked'
  return (item.kind === 'task' ? item.task.pinSource : item.project.pinSource) || 'none'
}

function pinGlyphPinned(item: FocusItem) {
  const source = pinSourceValue(item)
  return source === 'local' || source === 'native'
}

function pinGlyphStyle(item: FocusItem) {
  return pinGlyphPinned(item) ? { transform: 'rotate(-45deg)' } : undefined
}

/** Toggle gate: only blocked projects and native project pins are untouchable; a native task pin accepts a local layer. */
function pinIsReadOnly(item: FocusItem) {
  const source = pinSourceValue(item)
  if (source === 'native') return item.kind !== 'task' && !pinProviderWritable(item)
  return source === 'blocked'
}

/** Reorder gate: only an EyPc local pin has a local order to move. */
function pinMoveIsReadOnly(item: FocusItem) {
  return pinIsReadOnly(item) || pinSourceValue(item) !== 'local'
}

function togglePin(item: FocusItem) {
  if (pinIsReadOnly(item)) {
    liveMessage.value = pinSourceHint(item)
    return false
  }
  action('codex.pin.toggle', { kind: item.kind, key: item.kind === 'task' ? item.task.key : item.project.key })
  return true
}

function movePin(item: FocusItem, direction: -1 | 1) {
  if (pinMoveIsReadOnly(item)) {
    liveMessage.value = pinSourceHint(item)
    return false
  }
  action('codex.pin.move', { kind: item.kind, key: item.kind === 'task' ? item.task.key : item.project.key, direction })
  return true
}

function editAlias(item: FocusItem) {
  aliasTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const target = item.kind === 'task' ? item.task : item.project
  aliasEditor.value = { kind: item.kind, key: target.key, value: target.alias || '', originalName: target.originalName }
  panel.value = null
  clearConfirm()
  void nextTick(() => {
    aliasInput.value?.focus()
    aliasInput.value?.select()
  })
}

function saveAlias() {
  const editor = aliasEditor.value
  if (!editor) return
  action('codex.alias.set', { kind: editor.kind, key: editor.key, alias: editor.value })
  aliasEditor.value = null
  const trigger = aliasTrigger
  aliasTrigger = null
  restoreTrigger(trigger)
}

function cancelAlias() {
  if (!aliasEditor.value) return
  aliasEditor.value = null
  const trigger = aliasTrigger
  aliasTrigger = null
  restoreTrigger(trigger)
}

function clearConfirm(reason: 'cleared' | 'confirmed' | 'expired' = 'cleared') {
  if (confirmTimer) clearTimeout(confirmTimer)
  confirmTimer = null
  const current = pendingConfirm.value
  pendingConfirm.value = null
  clearActionHint(true)
  if (current && reason === 'expired' && current.id.startsWith('archive')) {
    action('codex.archive.confirmation', {
      operationId: current.operationId,
      source: current.source,
      stage: 'expired'
    })
  }
}

function requestConfirmation(
  id: string,
  label: string,
  run: (operationId: string) => void,
  source: 'archive-button' | 'batch-archive' | 'project-archive' | 'manual-row-open' = 'manual-row-open'
) {
  const current = pendingConfirm.value
  if (current?.id === id && current.until >= Date.now()) {
    if (id.startsWith('archive')) {
      action('codex.archive.confirmation', {
        operationId: current.operationId,
        source: current.source,
        stage: 'confirmed'
      })
    }
    clearConfirm('confirmed')
    run(current.operationId)
    return
  }
  clearConfirm()
  archiveConfirmationSequence += 1
  const operationId = `archive-ui-${Date.now().toString(36)}-${archiveConfirmationSequence.toString(36)}`
  pendingConfirm.value = { id, label, until: Date.now() + 5_000, operationId, source }
  if (id.startsWith('archive')) {
    action('codex.archive.confirmation', { operationId, source, stage: 'created' })
  }
  liveMessage.value = `${label}：请在 5 秒内再次执行相同操作确认`
  confirmTimer = setTimeout(() => clearConfirm('expired'), 5_000)
  showActionHint(resolveHintAnchor(), `${label} · 再次操作确认`, { sticky: true })
}

function archiveCandidates() {
  const selected = selectedTasks.value.filter((task) => task.canArchive && !archivingTaskKeys.value.has(task.key))
  if (selected.length) return selected
  return focusedItem.value?.kind === 'task'
    && focusedItem.value.task.canArchive
    && !archivingTaskKeys.value.has(focusedItem.value.task.key)
    ? [focusedItem.value.task]
    : []
}

function taskArchiving(task: CodexTaskCard) {
  return archivingTaskKeys.value.has(task.key)
}

function taskArchiveConfirming(task: CodexTaskCard) {
  const id = pendingConfirm.value?.id || ''
  if (!id.startsWith('archive:')) return false
  return id.slice('archive:'.length).split('|').includes(taskArchiveIdentity(task))
}

function taskArchiveIdentity(task: CodexTaskCard) {
  const terminalEpoch = task.companionPhase === 'completed'
    ? task.completionRevision || task.lastTurnCompletedAt || task.lastTurnStartedAt || task.statusEnteredAt || 0
    : task.companionPhase === 'stopped'
      ? task.lastTurnStartedAt || task.statusEnteredAt || 0
      : 0
  return `${taskProvider(task)}:${task.key}:${terminalEpoch}`
}

function confirmationMatchesCurrentState() {
  const id = pendingConfirm.value?.id || ''
  if (!id) return true
  if (id.startsWith('archive:')) {
    const identities = new Set((conversations.value?.all || [])
      .filter((task) => task.canArchive && !taskArchiving(task))
      .map(taskArchiveIdentity))
    return id.slice('archive:'.length).split('|').every((identity) => identities.has(identity))
  }
  if (id.startsWith('archive-project:') || id.startsWith('remove-project:')) {
    const key = id.slice(id.indexOf(':') + 1)
    return Boolean(conversations.value?.projects.some((project) => project.key === key && project.actionAlias))
  }
  return false
}

function taskArchiveBlockedReason(task: CodexTaskCard) {
  if (task.companionPhase === 'unknown') return '状态证据不足，暂不能归档'
  return task.archiveCapability === 'blocked-stopped'
    ? '任务状态证据不足，暂不能归档'
    : '任务仍在进行中，暂不能归档'
}

function projectActionBlockedReason(marker: CompanionProjectMarker, actionName: string) {
  return marker.claudeOnly
    ? `Claude 虚拟项目不支持${actionName}；可打开、折叠，或对任务执行本地置顶与隐藏`
    : '项目动作已失效'
}

function projectMutationBlockedReason(project: CodexProjectCard, actionName: string) {
  return projectActionBlockedReason(projectMarker(project), actionName)
}

function taskProjectActionBlockedReason(task: CodexTaskCard, project?: CodexProjectCard) {
  if (taskProvider(task) === 'claude') return 'Claude 任务只支持打开、本地置顶和本地隐藏；不会转发 Codex 新建动作'
  return project ? projectMutationBlockedReason(project, '新建会话') : '项目动作已失效'
}

function taskCanCreateInProject(task: CodexTaskCard, project?: CodexProjectCard) {
  return taskProvider(task) === 'codex' && Boolean(project?.actionAlias)
}

function requestTaskArchive(task?: CodexTaskCard | CodexTaskCard[], event?: Event) {
  captureHintAnchor(event)
  const targetTasks = task
    ? Array.isArray(task) ? task : [task]
    : archiveCandidates()
  const normalized = targetTasks.filter((candidate) => candidate.canArchive && !taskArchiving(candidate))
  const tasks = targetTasks.length ? normalized : archiveCandidates()
  if (!tasks.length) {
    liveMessage.value = '当前没有可归档的任务'
    return
  }
  const identity = tasks.map(taskArchiveIdentity).sort().join('|')
  const source = tasks.length > 1 ? 'batch-archive' : 'archive-button'
  requestConfirmation(`archive:${identity}`, `归档 ${tasks.length} 个任务`, (operationId) => {
    action('codex.tasks.archive', {
      items: tasks.map((task) => ({ key: task.key, revisionAt: task.revisionAt })),
      operationId,
      source,
      confirmationRecorded: true
    })
    selectedKeys.value = new Set()
  }, source)
}

function requestProjectArchive(project: CodexProjectCard, event?: Event) {
  captureHintAnchor(event)
  if (projectMarker(project).claudeOnly) {
    liveMessage.value = projectMutationBlockedReason(project, '归档')
    return
  }
  if (!project.actionAlias) return
  requestConfirmation(`archive-project:${project.key}`, `归档 ${project.name} 的全部已完成任务`, (operationId) => {
    action('codex.project.archive', {
      key: project.key,
      actionAlias: project.actionAlias,
      operationId,
      source: 'project-archive',
      confirmationRecorded: true
    })
  }, 'project-archive')
}

function requestProjectRemove(project: CodexProjectCard, event?: Event) {
  captureHintAnchor(event)
  const sourceFingerprint = conversations.value?.sourceFingerprint || ''
  if (projectMarker(project).claudeOnly) {
    liveMessage.value = projectMutationBlockedReason(project, '从 Codex 移除')
    return
  }
  if (!project.actionAlias || !sourceFingerprint || project.kind === 'chats') {
    liveMessage.value = '项目动作或状态指纹已失效，请刷新后重试'
    return
  }
  requestConfirmation(`remove-project:${project.key}`, `从 Codex 侧栏移除 ${project.name}`, () => action('codex.project.remove', {
    key: project.key,
    actionAlias: project.actionAlias,
    sourceFingerprint
  }))
}

function projectRemoveConfirming(project: CodexProjectCard) {
  return pendingConfirm.value?.id === `remove-project:${project.key}`
}

function setSelection(next: Set<string>, anchor?: string) {
  selectedKeys.value = new Set(next)
  if (anchor) rangeAnchorKey.value = anchor
}

function clearSelection() {
  selectedKeys.value = new Set()
  rangeAnchorKey.value = ''
  clearConfirm()
}

function selectTask(task: CodexTaskCard, event?: MouseEvent) {
  focusedKey.value = `task:${task.key}`
  const current = new Set(selectedKeys.value)
  if (event?.shiftKey && rangeAnchorKey.value) {
    const taskItems = focusItems.value.filter((item): item is Extract<FocusItem, { kind: 'task' }> => item.kind === 'task')
    const from = taskItems.findIndex((item) => item.task.key === rangeAnchorKey.value)
    const to = taskItems.findIndex((item) => item.task.key === task.key)
    if (from >= 0 && to >= 0) {
      for (const item of taskItems.slice(Math.min(from, to), Math.max(from, to) + 1)) current.add(item.task.key)
      setSelection(current)
      return
    }
  }
  if (event?.ctrlKey || event?.metaKey) {
    if (current.has(task.key)) current.delete(task.key)
    else current.add(task.key)
    setSelection(current, task.key)
    return
  }
  setSelection(new Set([task.key]), task.key)
}

function toggleTaskSelection(task: CodexTaskCard) {
  const next = new Set(selectedKeys.value)
  const added = !next.has(task.key)
  if (!added) next.delete(task.key)
  else next.add(task.key)
  setSelection(next, task.key)
  return added
}

function activateTaskSelection(task: CodexTaskCard, event?: MouseEvent) {
  if (selectedKeys.value.size) {
    toggleTaskSelection(task)
    return
  }
  selectTask(task, event)
}

function activateTaskCore(task: CodexTaskCard, event?: MouseEvent) {
  if (selectedKeys.value.size || event?.ctrlKey || event?.metaKey) {
    toggleTaskSelection(task)
    return
  }
  openTask(task)
}

function activateTaskTitle(task: CodexTaskCard, event: MouseEvent) {
  focusedKey.value = `task:${task.key}`
  if (event.ctrlKey || event.metaKey) {
    toggleTaskSelection(task)
    return
  }
  openTask(task)
}

function focusTaskMetadata(task: CodexTaskCard) {
  focusedKey.value = `task:${task.key}`
  focusCurrent()
}

function selectProjectChildren(project: CodexProjectCard) {
  const next = new Set(selectedKeys.value)
  const visible = project.tasks.filter((task) => visibleTaskKeys.value.has(task.key))
  const allSelected = visible.length > 0 && visible.every((task) => next.has(task.key))
  for (const task of visible) {
    if (allSelected) next.delete(task.key)
    else next.add(task.key)
  }
  setSelection(next)
  return !allSelected && visible.length > 0
}

function updateBatchPlacement() {
  const scroll = taskScroll.value
  if (!showBatchToolbar.value || !scroll) {
    batchPlacement.value = 'bottom'
    return
  }
  const focusRows = Array.from(scroll.querySelectorAll<HTMLElement>('[data-focus-key]'))
  const selected = selectedKeys.value
  const anchor = focusRows.find((row) => row.dataset.focusKey === focusedKey.value)
    || [...focusRows].reverse().find((row) => {
      const key = row.dataset.focusKey || ''
      return key.startsWith('task:') && selected.has(key.slice(5))
    })
  if (!anchor) {
    batchPlacement.value = 'bottom'
    return
  }
  const scrollRect = scroll.getBoundingClientRect()
  const anchorRect = anchor.getBoundingClientRect()
  const scrollMiddle = scrollRect.top + scrollRect.height / 2
  const anchorMiddle = anchorRect.top + anchorRect.height / 2
  batchPlacement.value = anchorMiddle > scrollMiddle ? 'top' : 'bottom'
}

function scheduleBatchPlacement() {
  void nextTick(updateBatchPlacement)
}

function openBatchDrawer() {
  openPanel('drawer')
}

const FOCUS_RETRY_FRAMES = 3

function scheduleFocusRetry(callback: () => void) {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(callback)
  else setTimeout(callback, 16)
}

/**
 * 展开是跨进程往返（子窗口请求父 preload 改 bounds，父再回推 state），一个 nextTick 经常
 * 抢在列表渲染之前。以前 querySelector 拿不到元素就无声放弃，焦点留在 document.body，
 * 于是根派发器收不到任何键。这里改成有界重试，超过帧数才放弃。
 */
function focusFocusKey(key: string, remainingFrames = FOCUS_RETRY_FRAMES) {
  const element = document.querySelector<HTMLElement>(`[data-focus-key="${key}"]`)
  if (element) {
    element.focus({ preventScroll: true })
    element.scrollIntoView({ block: 'nearest' })
    return
  }
  if (remainingFrames <= 0) return
  scheduleFocusRetry(() => focusFocusKey(key, remainingFrames - 1))
}

function focusCurrent() {
  const item = focusedItem.value
  if (!item) return
  focusedKey.value = item.key
  void nextTick(() => focusFocusKey(item.key))
}

function moveFocus(direction: -1 | 1) {
  if (!focusItems.value.length) return null
  const currentIndex = focusItems.value.findIndex((item) => item.key === focusedKey.value)
  // 没有游标（findIndex 为 -1）时，↓ 落到第一项、↑ 落到最后一项。
  // 以前这里用 Math.max(0, -1) 把"无游标"折叠成"游标在第 0 项"，导致首次 ↓ 直接跳到第 2 项。
  const nextIndex = currentIndex < 0
    ? (direction === 1 ? 0 : focusItems.value.length - 1)
    : Math.max(0, Math.min(focusItems.value.length - 1, currentIndex + direction))
  const target = focusItems.value[nextIndex]
  highlightOwner.value = 'keyboard'
  keyboardMouseOrigin = { ...lastMousePoint }
  focusedKey.value = target.key
  focusCurrent()
  return target
}

function moveAfterCurrent() {
  const currentIndex = focusItems.value.findIndex((item) => item.key === focusedKey.value)
  if (currentIndex < 0 || currentIndex >= focusItems.value.length - 1) return
  moveFocus(1)
}

function focusQuickSearch(remainingFrames = FOCUS_RETRY_FRAMES) {
  const input = searchInput.value
  if (input) {
    input.focus({ preventScroll: true })
    return
  }
  if (remainingFrames <= 0) return
  scheduleFocusRetry(() => focusQuickSearch(remainingFrames - 1))
}

function enterQuickMode() {
  quickMode.value = true
  requestExpansion(true)
  if (panel.value) closePanel()
  if (composer.value) cancelComposer()
  if (aliasEditor.value) cancelAlias()
  if (selectedKeys.value.size) clearSelection()
  closeQuickJump()
  closeShiftPreview(true)
  searchText.value = ''
  if (selectedUiTab.value !== 'dynamic') switchComposerTab('dynamic')
  void nextTick(() => focusQuickSearch())
}

function exitQuickMode() {
  quickMode.value = false
}

function openQuickIndex(row: QuickIndexRow) {
  if (row.kind === 'status-section' || row.kind === 'hidden-project-section') {
    if (row.groupKey) expandStatusGroup(row.groupKey)
    return
  }
  focusedKey.value = row.key
  openTask(row.task, quickMode.value ? 'manual-quick-jump' : 'local-shortcut')
  exitQuickMode()
}

function onRowPointerMove(event: PointerEvent, key: string) {
  const point = { x: event.clientX, y: event.clientY }
  lastMousePoint = point
  if (highlightOwner.value === 'keyboard') {
    const moved = !Number.isFinite(keyboardMouseOrigin.x)
      || Math.hypot(point.x - keyboardMouseOrigin.x, point.y - keyboardMouseOrigin.y) >= 3
    if (!moved) return
  }
  highlightOwner.value = 'mouse'
  focusedKey.value = key
  previewKeyboardKey.value = ''
  updateShiftPreview()
}

function detailActionId(item: FocusItem) {
  return item.kind === 'task' ? 'task-detail' : 'project-detail'
}

function capturePanelTrigger(explicit?: EventTarget | null) {
  if (panel.value) return
  panelTrigger = explicit instanceof HTMLElement
    ? explicit
    : document.activeElement instanceof HTMLElement ? document.activeElement : null
}

function openContextDrawer(item: FocusItem, event?: Event) {
  capturePanelTrigger(event?.currentTarget)
  focusedKey.value = item.key
  if (item.kind === 'project') clearSelection()
  else if (!selectedKeys.value.has(item.task.key)) setSelection(new Set([item.task.key]), item.task.key)
  panel.value = { mode: 'drawer', item, returnActionId: drawerIsBatch.value ? '' : detailActionId(item) }
  drawerActiveIndex.value = 0
  clearConfirm()
  focusPanelLayer()
}

function openPanel(mode: 'detail' | 'drawer', focusReturnAction = false) {
  if (mode === 'detail' && drawerIsBatch.value) return
  const previous = panel.value
  const item = previous?.item || (mode === 'drawer' ? drawerItem.value : focusedItem.value)
  if (!item) return
  capturePanelTrigger()
  const returnActionId = previous?.returnActionId || detailActionId(item)
  panel.value = { mode, item, returnActionId }
  drawerActiveIndex.value = mode === 'drawer'
    ? Math.max(0, drawerActions.value.findIndex((actionItem) => actionItem.id === returnActionId))
    : 0
  clearConfirm()
  if (mode === 'drawer' && focusReturnAction) focusDrawerAction(returnActionId)
  else focusPanelLayer()
}

function openDetailPanel(item: FocusItem) {
  if (drawerIsBatch.value) return
  capturePanelTrigger()
  panel.value = { mode: 'detail', item, returnActionId: detailActionId(item) }
  clearConfirm()
  focusPanelLayer()
}

function focusDrawerAction(actionId: string) {
  void nextTick(() => {
    const index = drawerActions.value.findIndex((item) => item.id === actionId)
    drawerActiveIndex.value = index >= 0 ? index : 0
    const actionButton = panelLayer.value?.querySelector<HTMLElement>(`[data-drawer-action-id="${actionId}"]`)
      || panelLayer.value?.querySelector<HTMLElement>('[data-drawer-index]')
    actionButton?.focus({ preventScroll: true })
  })
}

function returnToDrawer() {
  if (panel.value?.mode !== 'detail') return
  openPanel('drawer', true)
}

function focusPanelLayer() {
  void nextTick(() => panelLayer.value?.focus({ preventScroll: true }))
}

function closePanel() {
  if (!panel.value) return
  panelLayer.value?.blur()
  panel.value = null
  clearConfirm()
  const trigger = panelTrigger
  panelTrigger = null
  restoreTrigger(trigger)
}

function executeDrawerAction(index: number, event?: Event, source: 'keyboard' | 'pointer' = 'pointer') {
  const item = drawerActions.value[index]
  if (!item || item.disabled) {
    if (item?.disabledReason) liveMessage.value = item.disabledReason
    return
  }
  captureHintAnchor(event)
  if (source === 'keyboard' && item.id === 'task-open' && drawerItem.value?.kind === 'task') {
    openFocusedTask(drawerItem.value.task)
    return
  }
  item.run()
}

function moveDrawer(direction: -1 | 1) {
  const actions = drawerActions.value
  if (!actions.length) return
  let index = drawerActiveIndex.value
  for (let step = 0; step < actions.length; step += 1) {
    index = (index + direction + actions.length) % actions.length
    if (!actions[index].disabled) break
  }
  drawerActiveIndex.value = index
  void nextTick(() => document.querySelector<HTMLElement>(`[data-drawer-index="${index}"]`)?.focus({ preventScroll: true }))
}

function previewBlocked() {
  const active = document.activeElement as HTMLElement | null
  if (hasKeyboardLayer() || active?.closest('.float-resize-handle')) return true
  // 筛选模式下搜索框恒有焦点。若继续把"任意输入有焦点"当作阻断条件，Shift 预览就永远出不来。
  // 只放行会话搜索框；composer、别名编辑器和其它输入继续阻断。
  return isEditableTarget(active) && active !== searchInput.value
}

function shiftPreviewTask() {
  if (previewKeyboardKey.value) {
    const item = focusItems.value.find((candidate) => candidate.key === previewKeyboardKey.value)
    if (item?.kind === 'task') return item.task
  }
  if (hoveredTaskKey.value) return (conversations.value?.all || []).find((task) => task.key === hoveredTaskKey.value) || null
  return focusedItem.value?.kind === 'task' ? focusedItem.value.task : null
}

function updateShiftPreview() {
  if (!shiftHeld.value || shiftPreviewSuppressed.value || previewBlocked()) {
    shiftPreview.value = null
    return
  }
  const task = shiftPreviewTask()
  const anchor = task ? rootElement.value?.querySelector<HTMLElement>(`[data-focus-key="task:${task.key}"]`) : null
  if (!task || !anchor) {
    shiftPreview.value = null
    return
  }
  const rect = anchor.getBoundingClientRect()
  const width = Math.min(304, Math.max(230, window.innerWidth - 16))
  const estimatedHeight = Math.min(330, Math.max(220, window.innerHeight - 16))
  const placeRight = rect.right + width + 8 <= window.innerWidth
  const left = Math.max(8, Math.min(window.innerWidth - width - 8, placeRight ? rect.right + 6 : rect.left - width - 6))
  const top = Math.max(8, Math.min(window.innerHeight - estimatedHeight - 8, rect.top - 8))
  shiftPreview.value = { task, left, top }
}

function onTaskPointerEnter(task: CodexTaskCard) {
  hoveredTaskKey.value = task.key
  if (!previewKeyboardKey.value) updateShiftPreview()
}

function onTaskPointerLeave(task: CodexTaskCard) {
  if (hoveredTaskKey.value === task.key) hoveredTaskKey.value = ''
  if (!previewKeyboardKey.value) updateShiftPreview()
}

function formatTaskDuration(value: number | undefined) {
  if (!value) return '未提供'
  const seconds = Math.max(1, Math.round(value / 1000))
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  return minutes < 60 ? `${minutes} 分 ${seconds % 60} 秒` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`
}

function taskSourceLabel(task: CodexTaskCard) {
  if (task.source === 'current') return '当前 App Server'
  if (task.source === 'history') return '历史任务'
  if (task.source === 'archived') return '归档恢复证据'
  if (task.source === 'unresolved') return '待核验来源'
  return '来源未提供'
}

function taskActiveFlagsLabel(task: CodexTaskCard) {
  const flags = task.activeFlags || []
  if (!flags.length) return task.hasCurrentActivity ? '存在当前活动' : '无活动标记'
  return flags.map((flag) => flag === 'waitingOnApproval' ? '等待审批' : '等待用户输入').join('、')
}

function quickJumpTargetVisible(element: HTMLElement) {
  if (composer.value || shiftPreview.value) return false
  if (panel.value && !element.closest('.float-side-panel')) return false
  return defaultQuickJumpTargetVisibleV7(element, { allowAriaDisabled: element.matches('.action-pin') })
}

function quickJumpTaskKeyFor(element: HTMLElement) {
  const focusKey = element.dataset.focusKey || ''
  return focusKey.startsWith('task:') ? focusKey : ''
}

function collectQuickJumpTargets(backward = false, mode: 'all' | 'tasks' = 'all'): FloatQuickTarget[] {
  const openableTaskKeys = mode === 'tasks' ? new Set(focusItems.value.flatMap((item) =>
    item.kind === 'task' && taskQuickOpenEligible(item.task) ? [item.key] : []
  )) : null
  const targets = quickJumpRegistry.collect({
    backward,
    accept: (element) => (!openableTaskKeys || openableTaskKeys.has(quickJumpTaskKeyFor(element))) && quickJumpTargetVisible(element)
  })
  return openableTaskKeys ? targets.map((target) => ({ ...target, markedTaskKey: quickJumpTaskKeyFor(target.element) })) : targets
}

function syncQuickJumpActive(scroll = false) {
  rootElement.value?.querySelectorAll<HTMLElement>('[data-quick-jump-active="true"]').forEach((element) => delete element.dataset.quickJumpActive)
  const target = quickJump.value.targets.find((item) => item.id === quickJump.value.activeTargetId)
  if (!target) return
  target.element.dataset.quickJumpActive = 'true'
  if (scroll) target.element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

function closeQuickJump(restore = false) {
  rootElement.value?.querySelectorAll<HTMLElement>('[data-quick-jump-active="true"]').forEach((element) => delete element.dataset.quickJumpActive)
  quickJump.value = { open: false, mode: 'all', query: '', sourceTargets: [], targets: [], activeTargetId: null }
  const trigger = quickJumpTrigger
  quickJumpTrigger = null
  if (restore) restoreTrigger(trigger)
}

function openQuickJump(backward = false, mode: 'all' | 'tasks' = 'all') {
  if (composer.value || pendingConfirm.value || aliasEditor.value) return false
  closeShiftPreview(true)
  const targets = collectQuickJumpTargets(backward, mode)
  if (!targets.length) return false
  quickJumpTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
  quickJump.value = { open: true, mode, query: '', sourceTargets: targets, targets, activeTargetId: targets[0]?.id || null }
  syncQuickJumpActive(true)
  return true
}

function activateQuickJumpTarget() {
  const target = quickJump.value.sourceTargets.find((item) => item.id === quickJump.value.activeTargetId)
  if (!target) return
  // 专项模式：一个按键直接跳到那条会话，等同于点击它的标题。普通模式仍然只转移高亮。
  if (quickJump.value.mode === 'tasks') {
    const { element, markedTaskKey } = target
    closeQuickJump()
    if (!markedTaskKey || !element.isConnected || !rootElement.value?.contains(element)
      || quickJumpTaskKeyFor(element) !== markedTaskKey || !quickJumpTargetVisible(element)) return
    const matched = focusItems.value.find((item) => item.key === markedTaskKey)
    if (matched?.kind !== 'task' || !taskQuickOpenEligible(matched.task)) return
    window.eypcFloat?.action('codex.quickJump.activate', { source: 'manual-quick-jump' })
    focusedKey.value = matched.key
    openTask(matched.task, 'manual-quick-jump')
    return
  }
  window.eypcFloat?.action('codex.quickJump.activate', { source: 'manual-quick-jump' })
  closeQuickJump()
  target.element.focus({ preventScroll: true })
  const focusKey = target.element.dataset.focusKey
  if (focusKey) {
    const matchedItem = focusItems.value.find((item) => item.key === focusKey)
    const taskItem = matchedItem?.kind === 'task' ? matchedItem : null
    if (taskItem) {
      if (focusedKey.value === focusKey) {
        window.eypcFloat?.action('codex.task.focus', { key: taskItem.task.key, source: 'manual-quick-jump' })
      } else {
        pendingTaskFocusSource = 'manual-quick-jump'
      }
    } else pendingTaskFocusSource = null
    focusedKey.value = focusKey
    return
  }
  target.element.click()
}

function handleQuickJumpKey(shortcut: string) {
  if (shortcut === 'Enter') {
    if (!quickJump.value.activeTargetId) return false
    activateQuickJumpTarget()
  } else if (['ArrowDown', 'Ctrl+J', 'ArrowUp', 'Ctrl+K'].includes(shortcut)) {
    if (!quickJump.value.targets.length) return false
    const direction = shortcut === 'ArrowDown' || shortcut === 'Ctrl+J' ? 1 : -1
    quickJump.value.activeTargetId = moveQuickJumpActive(quickJump.value.targets, quickJump.value.activeTargetId, direction)
    syncQuickJumpActive(true)
  } else {
    const nextQuery = shortcut === 'Backspace' && quickJump.value.query
      ? quickJump.value.query.slice(0, -1)
      : /^[A-Z]$/.test(shortcut) ? `${quickJump.value.query}${shortcut.toLocaleLowerCase()}` : null
    if (nextQuery === null) return false
    const result = resolveQuickJumpQuery(quickJump.value.sourceTargets, nextQuery)
    quickJump.value = { ...quickJump.value, query: result.query, targets: result.targets, activeTargetId: result.activeTargetId }
    syncQuickJumpActive(true)
    if (result.exactTargetId) activateQuickJumpTarget()
  }
  return true
}

function floatInputRole(target: HTMLElement | null, editing: boolean): KeybindingContext['activeInputRole'] {
  if (!editing) return undefined
  if (target?.closest('[data-input-role="codex-composer"]')) return 'codex-composer'
  if (target?.closest('[data-input-role="codex-search"]')) return 'codex-search'
  return 'other'
}

function floatKeybindingContext(target: HTMLElement | null, editing: boolean) {
  const layers: KeybindingLayerId[] = []
  if (composer.value) layers.push('codex-composer')
  if (composer.value && target?.closest('.composer-model-field')) layers.push('codex-model')
  if (quickJump.value.open) layers.push('codex-quick-jump')
  if (shiftPreview.value) layers.push('codex-preview')
  if (aliasEditor.value) layers.push('codex-inline-editor')
  if (panel.value?.mode === 'drawer') layers.push('codex-drawer')
  if (panel.value?.mode === 'detail') layers.push('codex-detail')
  return resolveKeybindingContextV7({
    tab: 'codex',
    confirmOpen: Boolean(pendingConfirm.value),
    textInputFocused: editing,
    activeInputRole: floatInputRole(target, editing),
    codexQuickMode: quickMode.value,
    codexDrawerActive: panel.value?.mode === 'drawer',
    activeLayers: layers
  })
}

function quickIndexSlot(commandId: string) {
  return Number(/^(?:codex\.quick\.open|codex\.task\.openIndex)\.(10|[1-9])$/.exec(commandId)?.[1] || 0)
}

function resolveFloatBinding(shortcutId: string, context: ReturnType<typeof floatKeybindingContext>, indexSize = 0) {
  return floatKeybindings.value
    .filter((binding) => binding.shortcutId === shortcutId)
    .filter((binding) => context.activeLayers.includes(binding.layer as KeybindingLayerId))
    .filter((binding) => quickIndexSlot(binding.actionId) <= indexSize)
    .filter((binding) => {
      try { return evaluateWhenExpression(binding.when || 'true', context) } catch { return false }
    })
    .sort((left, right) => LAYER_PRIORITY[right.layer as KeybindingLayerId] - LAYER_PRIORITY[left.layer as KeybindingLayerId]
      || right.weight - left.weight)[0]
}

function buildQuickIndex(searching: boolean): QuickIndexEntry[] {
  if (!expanded.value || !settings.value?.conversationInboxEnabled || panel.value || composer.value
    || aliasEditor.value || pendingConfirm.value || quickJump.value.open) return []
  const rows = quickIndexRows.value
  const context = floatKeybindingContext(searching ? searchInput.value : null, searching)
  const shortcutIds = new Set(floatKeybindings.value
    .filter((binding) => quickIndexSlot(binding.actionId) > 0)
    .map((binding) => binding.shortcutId))
  return [...shortcutIds].flatMap((shortcutId) => {
    if (shortcutId === 'Shift+Escape' || (shortcutId === 'Escape' && (quickMode.value || searchText.value || selectedKeys.value.size || shiftPreview.value))) return []
    const command = resolveFloatBinding(shortcutId, context, rows.length)
    const slot = command ? quickIndexSlot(command.actionId) : 0
    const row = rows[slot - 1]
    return row ? [{ row, slot, shortcutId }] : []
  })
}

function quickIndexForTarget(target: HTMLElement | null) {
  if (isEditableTarget(target)) return target === searchInput.value ? searchQuickIndex.value : []
  return target?.closest('button')
    ? listQuickIndex.value.filter((entry) => entry.shortcutId !== 'Enter' && entry.shortcutId !== 'Space')
    : listQuickIndex.value
}

function hasKeyboardLayer() {
  return Boolean(drag || resize || composer.value || pendingConfirm.value || panel.value || quickJump.value.open || aliasEditor.value)
}

function cancelTopLayer() {
  if (pendingConfirm.value) {
    clearConfirm()
    return
  }
  if (composer.value) {
    if (composer.value.projectPickerOpen) closeProjectPicker()
    else cancelComposer()
    return
  }
  if (quickJump.value.open) {
    if (quickJump.value.query) {
      const result = resolveQuickJumpQuery(quickJump.value.sourceTargets, '')
      quickJump.value = { ...quickJump.value, query: result.query, targets: result.targets, activeTargetId: result.activeTargetId }
      syncQuickJumpActive(true)
      return
    }
    closeQuickJump(true)
    return
  }
  if (shiftPreview.value) {
    closeShiftPreview(true)
    return
  }
  if (aliasEditor.value) {
    cancelAlias()
    return
  }
  if (panel.value?.mode === 'detail') {
    closePanel()
    return
  }
  if (panel.value?.mode === 'drawer') {
    closePanel()
    return
  }
  if (selectedKeys.value.size) {
    clearSelection()
    return
  }
  if (searchText.value) {
    searchText.value = ''
    return
  }
  if (quickMode.value) {
    exitQuickMode()
    return
  }
  if (expanded.value && !resize) {
    restoreCompactFocus = true
    requestExpansion(false)
    return
  }
}

function returnToPreviousFocus() {
  window.eypcFloat?.returnFocus()
}

function handleShiftPreviewArrow(event: KeyboardEvent) {
  if (!shiftHeld.value || !event.shiftKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return false
  if (event.ctrlKey || event.metaKey || event.altKey || previewBlocked() || shiftPreviewSuppressed.value || !focusItems.value.length) return false
  event.preventDefault()
  event.stopPropagation()
  const target = moveFocus(event.key === 'ArrowUp' ? -1 : 1)
  hoveredTaskKey.value = ''
  previewKeyboardKey.value = target?.kind === 'task' ? target.key : ''
  updateShiftPreview()
  return true
}

/**
 * 会话搜索框允许边打字边导航，和 ports/favorites/mqtt/windows 的搜索框同构。
 * 只对搜索框放行：composer、别名编辑器和其它输入保持原有的完全隔离。
 */
function searchNavigationAllowed(target: HTMLElement, command: string) {
  if (!command || target !== searchInput.value) return false
  return command === 'codex.list.up'
    || command === 'codex.list.down'
    || command === 'codex.task.openFocused'
}

/**
 * 事件可能直接派发在 window 上（DOM 焦点还没进入子窗口时），此时 target 是 Window 而不是元素。
 * 归一成一个真实元素，让下游的 closest / blur 判定不必各自防御。
 */
function resolveKeyEventTarget(event: KeyboardEvent): HTMLElement {
  if (event.target instanceof HTMLElement && event.target !== document.body) return event.target
  if (document.activeElement instanceof HTMLElement) return document.activeElement
  return document.body
}

function onRootKeydown(event: KeyboardEvent) {
  const shortcut = shortcutFromEvent(event)
  if (!shortcut || drag || resize || pendingConfirm.value || quickJump.value.open || aliasEditor.value) return
  const target = resolveKeyEventTarget(event)
  // An inactive layer must not resolve a missed key, even when focus is still
  // on a row or the host sends the key directly to window.
  if (composer.value) {
    if (composerDialog.value?.contains(target)) onComposerKeydown(event, shortcut, target)
    return
  }
  if (panel.value) {
    if (panelLayer.value?.contains(target) || target === rootElement.value || target === document.body) {
      onPanelLayerKeydown(event, shortcut, target)
    }
    return
  }
  if (target.closest('.float-resize-handle')) {
    if (floatState.value.resizeCorner) onResizeHandleKeydown(event, shortcut, floatState.value.resizeCorner)
    return
  }
  if ((shortcut === 'Space' || shortcut === 'Enter') && target.closest('button')) return
  const editing = isEditableTarget(target)
  const indexed = quickIndexForTarget(target).find((entry) => entry.shortcutId === shortcut)
  if (indexed) {
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) openQuickIndex(indexed.row)
    return
  }
  const binding = resolveFloatBinding(shortcut, floatKeybindingContext(target, editing))
  if (!binding || (binding.executionOwner !== 'float-local' && binding.executionOwner !== 'runtime-action')) return
  const command = binding.actionId
  if (editing && !searchNavigationAllowed(target, command)) {
    if (target !== searchInput.value) return
    if (command === 'codex.layer.cancel') {
      blockHandledShortcutEvent(event)
      if (searchText.value) searchText.value = ''
      else target.blur()
    } else if (command === 'codex.search.focus') {
      blockHandledShortcutEvent(event)
      target.focus()
    }
    return
  }
  if (event.repeat && (command === 'codex.task.openFocused' || /^codex\.action\.run\.[1-5]$/.test(command))) {
    blockHandledShortcutEvent(event)
    return
  }
  const item = focusedItem.value
  if (binding.executionOwner === 'runtime-action') {
    action(command, command === 'codex.float.toggle' ? { source: 'in-app-shortcut' } : { source: 'float-shortcut' })
    if (command === 'codex.tab.prev' || command === 'codex.tab.next') focusSelectedComposerTab()
  } else if (command === 'codex.float.activate') {
    requestExpansion(true)
    focusCurrent()
  }
  else if (['quickJump.openForward', 'codex.quickJump.openForward', 'quickJump.openBackward', 'codex.quickJump.openTasks'].includes(command)) {
    if (!openQuickJump(command === 'quickJump.openBackward', command === 'codex.quickJump.openTasks' ? 'tasks' : 'all')) return
  }
  else if (command === 'codex.list.up' && focusItems.value.length) moveFocus(-1)
  else if (command === 'codex.list.down' && focusItems.value.length) moveFocus(1)
  else if (command === 'codex.selection.toggle' && item?.kind === 'task') {
    if (toggleTaskSelection(item.task)) moveAfterCurrent()
  }
  else if (command === 'codex.selection.toggle' && item?.kind === 'project') {
    if (selectProjectChildren(item.project)) moveAfterCurrent()
  }
  else if (command === 'codex.task.openFocused' && item?.kind === 'task') openFocusedTask(item.task)
  else if (command === 'codex.task.openFocused' && item?.kind === 'project') toggleProject(item.project)
  else if (command === 'codex.detail.open' && item && !drawerIsBatch.value) openPanel('detail')
  else if (command === 'codex.drawer.open' && drawerItem.value) openPanel('drawer')
  else if (command === 'codex.task.archiveFocused') requestTaskArchive()
  else if (command === 'codex.alias.edit' && item) editAlias(item)
  else if (command === 'codex.pin.toggleFocused' && item) togglePin(item)
  else if (command === 'codex.pin.moveUp' && item) movePin(item, -1)
  else if (command === 'codex.pin.moveDown' && item) movePin(item, 1)
  else if (command === 'codex.search.focus' && searchInput.value) searchInput.value.focus()
  else if (command === 'codex.thread.createFocused') openComposer()
  else if (command === 'codex.quick.activate') enterQuickMode()
  else if (command === 'codex.layer.cancel' && expanded.value) cancelTopLayer()
  else return
  blockHandledShortcutEvent(event)
}

function eventInsideRoot(event: Event) {
  const target = event.target
  return target instanceof Node && Boolean(rootElement.value?.contains(target))
}

function onWindowKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || isComposingKey(event)) return
  const inside = eventInsideRoot(event)
  if (!inside && event.target instanceof Element && event.target !== document.body) return
  const target = resolveKeyEventTarget(event)
  const resizing = target.closest('.float-resize-handle')
  if (event.key === 'Shift') {
    if (resizing || hasKeyboardLayer()) return
    shiftHeld.value = true
    if (event.ctrlKey || event.metaKey || event.altKey) shiftPreviewSuppressed.value = true
    updateShiftPreview()
    return
  }
  if (shiftHeld.value && event.shiftKey && (event.ctrlKey || event.metaKey || event.altKey)) {
    shiftPreviewSuppressed.value = true
    closeShiftPreview()
  }
  const shortcut = shortcutFromEvent(event)
  if (!shortcut) return
  if (shortcut === 'Shift+Escape') {
    blockHandledShortcutEvent(event)
    returnToPreviousFocus()
    return
  }
  if (shortcut === 'Escape' && (hasKeyboardLayer() || shiftPreview.value || selectedKeys.value.size || searchText.value || quickMode.value)) {
    blockHandledShortcutEvent(event)
    if (resize) {
      clearResizeState()
      window.eypcFloat?.resizeCancel()
    } else if (drag) {
      drag = null
      window.eypcFloat?.cancelInteraction?.()
    } else cancelTopLayer()
    return
  }
  if (quickJump.value.open) {
    if (handleQuickJumpKey(shortcut)) blockHandledShortcutEvent(event)
    return
  }
  if (!hasKeyboardLayer() && !resizing) {
    if (dispatchKeyboardContextMenuV7(event, rootElement.value || document)) return
    if (handleShiftPreviewArrow(event)) return
  }
  // The host can dispatch directly to window before a row receives focus.
  if (!inside) onRootKeydown(event)
}

function onWindowKeyup(event: KeyboardEvent) {
  if (event.key !== 'Shift') return
  shiftHeld.value = false
  shiftPreviewSuppressed.value = false
  closeShiftPreview()
}

function onPanelLayerKeydown(event: KeyboardEvent, shortcut: string, target: HTMLElement) {
  if (isEditableTarget(target)) return
  const binding = resolveFloatBinding(shortcut, floatKeybindingContext(target, false))
  if (binding?.executionOwner !== 'float-local') return
  const command = binding.actionId
  if (command === 'codex.layer.cancel') cancelTopLayer()
  else if (command === 'codex.detail.open' && !drawerIsBatch.value) openPanel('detail')
  else if (command === 'codex.drawer.open') openPanel('drawer', panel.value?.mode === 'detail')
  else if (command === 'codex.list.up' && panel.value?.mode === 'drawer') moveDrawer(-1)
  else if (command === 'codex.list.down' && panel.value?.mode === 'drawer') moveDrawer(1)
  else if (panel.value?.mode === 'drawer' && (command === 'codex.task.openFocused' || command.startsWith('codex.drawer.select.'))) {
    if (shortcut === 'Enter' && target.closest('button')) return
    const index = command === 'codex.task.openFocused' ? drawerActiveIndex.value : Number(command.split('.').at(-1)) - 1
    if (!drawerActions.value[index] || drawerActions.value[index].disabled) return
    if (!event.repeat) executeDrawerAction(index, undefined, 'keyboard')
  } else return
  blockHandledShortcutEvent(event)
}

function taskCanRestore(task: CodexTaskCard) {
  return task.isHidden && Boolean(task.hiddenKind)
}

function onWindowBlur() {
  clearRailHover()
  drag = null
  clearResizeState()
  window.eypcFloat?.cancelInteraction?.()
  hoverInside = false
  focusWithin = false
  keyboardFocus.value = null
  shiftHeld.value = false
  shiftPreviewSuppressed.value = false
  clearConfirm()
  clearActionHint()
  clearCompactCounterHint()
  closeShiftPreview()
  scheduleCollapse()
}

function onWindowResize() {
  queueFloatPresentationReady()
  scheduleVisibleTasks()
  scheduleBadgePresentation()
  scheduleBatchPlacement()
  if (shiftPreview.value) updateShiftPreview()
  if (quickJump.value.open) closeQuickJump(true)
}

let parkedPointerOver: boolean | null = null
function syncParkedPointer(event: MouseEvent) {
  if (!floatState.value.parked || edgeStyle.value || floatState.value.dragging || floatState.value.resizing) return
  const shell = rootElement.value?.querySelector(expanded.value ? '.float-expanded-card' : '.float-compact-shell')
  if (!(shell instanceof HTMLElement)) return
  const bounds = shell.getBoundingClientRect()
  const over = event.clientX >= bounds.left && event.clientX < bounds.right && event.clientY >= bounds.top && event.clientY < bounds.bottom
  if (parkedPointerOver === over) return
  parkedPointerOver = over
  window.eypcFloat?.setMousePassthrough?.(!over)
}

function settleFloatPresentation() {
  const state = floatState.value
  const size = state.viewportSize
  const preparing = state.transition?.phase === 'expanding' || state.transition?.phase === 'collapsing'
  const latestTaskRevision = Math.max(state.latestTaskRevision || 0, acceptedTaskRevision.value)
  const taskReady = !latestTaskRevision || (snapshot.value?.taskSnapshot?.packageRevision === latestTaskRevision
    && renderedTaskRevision.value === latestTaskRevision)
  const ready = Boolean(snapshot.value && state.presentationId && state.windowGeneration && snapshot.value.style === state.style
    && size && window.innerWidth === size.width && window.innerHeight === size.height
    && (!state.expanded || taskReady))
  presentationPending.value = !ready || (preparing && !edgeStyle.value && !state.parked)
}

function queueFloatPresentationReady() {
  settleFloatPresentation()
  const state = floatState.value
  const id = state.presentationId
  const generation = state.windowGeneration
  const preparing = state.transition?.phase === 'expanding' || state.transition?.phase === 'collapsing'
  const revision = state.expanded ? renderedTaskRevision.value : 0
  const key = !presentationPending.value && !preparing && id && generation ? `${generation}:${id}:${revision}` : ''
  if (key && presentationScheduledKey === key) return
  if (presentationReadyFrame !== null) cancelAnimationFrame(presentationReadyFrame)
  presentationReadyFrame = null
  presentationScheduledKey = ''
  if (!key || !id || !generation) return
  if (presentationReadyKey === key) return
  presentationScheduledKey = key
  presentationReadyFrame = requestAnimationFrame(() => {
    presentationReadyFrame = requestAnimationFrame(() => {
      presentationReadyFrame = null
      presentationScheduledKey = ''
      settleFloatPresentation()
      if (presentationPending.value || floatState.value.presentationId !== id || floatState.value.windowGeneration !== generation
        || (floatState.value.expanded && renderedTaskRevision.value !== revision)) return
      const sent = floatState.value.expanded
        ? window.eypcFloat?.presentationReady?.(id, generation, revision)
        : window.eypcFloat?.presentationReady?.(id, generation)
      if (sent) presentationReadyKey = key
    })
  })
}

function queueFloatTransitionReady() {
  const state = floatState.value
  const transition = state.transition
  const preparing = transition?.phase === 'expanding' || transition?.phase === 'collapsing'
  if (!transition || !preparing) {
    transitionReadyKey = ''
    if (transitionReadyFrame !== null) cancelAnimationFrame(transitionReadyFrame)
    transitionReadyFrame = null
    return
  }
  const latestRevision = Math.max(state.latestTaskRevision || 0, acceptedTaskRevision.value)
  const revision = renderedTaskRevision.value
  const size = state.viewportSize
  const ready = transition.phase !== 'expanding' || Boolean(state.presentationId && state.windowGeneration === transition.windowGeneration
    && snapshot.value && snapshot.value.style === state.style && size
    && window.innerWidth === size.width && window.innerHeight === size.height
    && (!latestRevision || snapshot.value.taskSnapshot?.packageRevision === latestRevision && revision === latestRevision))
  if (!ready) {
    transitionReadyKey = ''
    if (transitionReadyFrame !== null) cancelAnimationFrame(transitionReadyFrame)
    transitionReadyFrame = null
    return
  }
  const key = `${transition.windowGeneration}:${transition.id}:${transition.phase}:${state.presentationId || 0}:${revision}`
  if (transitionReadyKey === key) return
  transitionReadyKey = key
  if (transitionReadyFrame !== null) cancelAnimationFrame(transitionReadyFrame)
  void nextTick(() => {
    if (transitionReadyKey !== key) return
    transitionReadyFrame = requestAnimationFrame(() => {
      if (transitionReadyKey !== key) return
      transitionReadyFrame = requestAnimationFrame(() => {
        transitionReadyFrame = null
        if (transitionReadyKey !== key) return
        if (transition.phase === 'expanding') {
          const latest = Math.max(floatState.value.latestTaskRevision || 0, acceptedTaskRevision.value)
          const root = rootElement.value
          if (!root?.querySelector('.float-expanded-card')
            || (latest && (renderedTaskRevision.value !== latest
              || Number(root.dataset.companionRevision) !== latest))) {
            transitionReadyKey = ''
            return
          }
          window.eypcFloat?.transitionReady?.(transition.id, transition.windowGeneration, revision)
        } else window.eypcFloat?.transitionReady?.(transition.id, transition.windowGeneration)
      })
    })
  })
}

watch([snapshot, floatState, presentationPending, renderedTaskRevision], () => {
  queueFloatPresentationReady()
  queueFloatTransitionReady()
}, { flush: 'post' })

function onPointerDown(event: PointerEvent) {
  const target = event.target as HTMLElement
  if (event.button !== 0 || drag || target.closest('button, input, textarea, select, [contenteditable="true"]') && !target.closest('.float-compact')) return
  if (expanded.value && !target.closest('input, textarea, select, [contenteditable="true"]')) {
    rootElement.value?.focus({ preventScroll: true })
  }
  if (pendingConfirm.value && !target.closest('[data-confirm-slot]')) clearConfirm()
  if (resize || target.closest('.float-resize-handle')) return
  const compactTarget = target.closest<HTMLElement>('.float-compact')
  if (!compactTarget && !target.closest('.float-drag-handle, .float-compact-drag-zone')) return
  if (compactTarget && !isCompactDragZone(event, compactTarget)) return
  event.preventDefault()
  clearRailHover()
  if (collapseTimer) clearTimeout(collapseTimer)
  suppressRailHover = edgeStyle.value
  focusWithin = false
  drag = { x: event.screenX, y: event.screenY, moved: false, pointerId: event.pointerId }
  try { rootElement.value?.setPointerCapture?.(event.pointerId) } catch { /* Window listeners retain the gesture if capture is unavailable. */ }
  if (window.eypcFloat?.dragStart(event.screenX, event.screenY) !== true) drag = null
}

function onPointerMove(event: PointerEvent) {
  if (resize?.pointerId === event.pointerId) return onResizePointerMove(event)
  if (!drag || drag.pointerId !== event.pointerId) return
  if (Math.hypot(event.screenX - drag.x, event.screenY - drag.y) >= 5) drag.moved = true
  if (drag.moved) window.eypcFloat?.dragMove(event.screenX, event.screenY)
}

function onPointerUp(event: PointerEvent) {
  if (resize?.pointerId === event.pointerId) return onResizePointerUp(event)
  if (!drag || drag.pointerId !== event.pointerId) return
  ignoreCompactClick = drag.moved
  drag = null
  const captureTarget = rootElement.value
  if (captureTarget?.hasPointerCapture?.(event.pointerId)) captureTarget.releasePointerCapture(event.pointerId)
  window.eypcFloat?.dragEnd()
}

function onPointerCancel(event: PointerEvent) {
  if (resize?.pointerId === event.pointerId) return onResizePointerCancel(event)
  if (!drag || drag.pointerId !== event.pointerId) return
  ignoreCompactClick = true
  drag = null
  window.eypcFloat?.cancelInteraction?.()
}

function onLostPointerCapture(event: PointerEvent) {
  if (resize?.pointerId === event.pointerId) {
    const captureTarget = rootElement.value || resize.captureTarget
    if (captureTarget.hasPointerCapture?.(event.pointerId)) return
    try {
      captureTarget.setPointerCapture?.(event.pointerId)
      resize.captureTarget = captureTarget
    } catch {}
    return
  }
  if (!drag || drag.pointerId !== event.pointerId) return
  if (rootElement.value?.hasPointerCapture?.(event.pointerId)) return
  // Capture can transfer from a child or be released by a native bounds update.
  // A loss notification alone is not a user cancellation.
  try { rootElement.value?.setPointerCapture?.(event.pointerId) } catch { /* window fallback */ }
}
function onWindowPointerMove(event: PointerEvent) { if (!eventInsideRoot(event)) onPointerMove(event) }
function onWindowPointerUp(event: PointerEvent) { if (!eventInsideRoot(event)) onPointerUp(event) }
function onWindowPointerCancel(event: PointerEvent) { if (!eventInsideRoot(event)) onPointerCancel(event) }

function onMouseEnter() {
  hoverInside = true
  if (collapseTimer) clearTimeout(collapseTimer)
}

function onCompactSurfacePointer(event: PointerEvent) {
  const surface = event.currentTarget as HTMLElement | null
  const upperZone = Boolean(surface && isCompactExpansionZone(event, surface))
  const reason = event.pointerType === 'touch' ? 'touch'
    : drag ? 'dragging' : resize ? 'resizing'
      : expanded.value ? 'renderer-expanded' : floatState.value.expanded ? 'host-expanded'
        : !surface ? 'missing-surface' : !upperZone ? 'outside-zone' : 'ready'
  window.eypcFloat?.observeInteraction?.('compact-hover', {
    blocked: reason !== 'ready', reason, upperZone, expanded: expanded.value, hostExpanded: floatState.value.expanded
  })
  if (reason === 'ready') requestExpansion(true)
}

function scheduleCollapse() {
  if (collapseTimer) clearTimeout(collapseTimer)
  if (drag || floatState.value.dragging || floatState.value.pinned || pendingConfirm.value || focusWithin || resize || composer.value || panel.value || aliasEditor.value || quickJump.value.open || shiftPreview.value) return
  collapseTimer = setTimeout(() => {
    if (!hoverInside && !drag && !floatState.value.dragging && !floatState.value.pinned && !pendingConfirm.value && !focusWithin && !resize && !composer.value && !panel.value && !aliasEditor.value && !quickJump.value.open && !shiftPreview.value) requestExpansion(false)
  }, FLOAT_COLLAPSE_DELAY_MS)
}

function onMouseLeave() {
  parkedPointerOver = null
  if (floatState.value.parked) window.eypcFloat?.setMousePassthrough?.(true)
  window.eypcFloat?.observeInteraction?.('hover-leave', { expanded: expanded.value, hostExpanded: floatState.value.expanded })
  const preparing = floatState.value.transition?.phase === 'expanding' || floatState.value.transition?.phase === 'collapsing'
  clearRailHover()
  if (!drag && !floatState.value.dragging) suppressRailHover = false
  hoverInside = false
  hoveredTaskKey.value = ''
  clearActionHint()
  clearCompactCounterHint()
  updateShiftPreview()
  if (!preparing) scheduleCollapse()
}

function onFocusIn(event: FocusEvent) {
  keyboardFocus.value = event.target instanceof HTMLElement ? event.target : null
  focusWithin = true
  if (collapseTimer) clearTimeout(collapseTimer)
}

function onFocusOut(event: FocusEvent) {
  const root = event.currentTarget as HTMLElement
  keyboardFocus.value = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null
  if (event.relatedTarget instanceof Node && root.contains(event.relatedTarget)) return
  focusWithin = false
  if (!hoverInside) scheduleCollapse()
}

function onResizePointerDown(event: PointerEvent, corner: CodexFloatResizeCorner) {
  if (!expanded.value || resize || drag) return
  event.preventDefault()
  if (!window.eypcFloat?.resizeStart(event.screenX, event.screenY, corner)) return
  const captureTarget = rootElement.value || event.currentTarget as HTMLElement
  resize = { pointerId: event.pointerId, corner, captureTarget }
  try { captureTarget.setPointerCapture?.(event.pointerId) } catch {}
}

function clearResizeState() {
  const interaction = resize
  resize = null
  if (!interaction) return
  try {
    if (interaction.captureTarget.hasPointerCapture?.(interaction.pointerId)) {
      interaction.captureTarget.releasePointerCapture(interaction.pointerId)
    }
  } catch {}
}

function onResizePointerMove(event: PointerEvent) {
  if (resize?.pointerId !== event.pointerId) return
  event.stopPropagation()
  window.eypcFloat?.resizeMove(event.screenX, event.screenY)
}

function onResizePointerUp(event: PointerEvent) {
  if (resize?.pointerId !== event.pointerId) return
  event.stopPropagation()
  clearResizeState()
  window.eypcFloat?.resizeEnd()
}

function onResizePointerCancel(event: PointerEvent) {
  if (resize?.pointerId !== event.pointerId) return
  event.stopPropagation()
  clearResizeState()
  window.eypcFloat?.resizeCancel()
}

function onResizeHandleKeydown(event: KeyboardEvent, shortcut: string, corner: CodexFloatResizeCorner) {
  if (!/^(?:Shift\+)?Arrow(?:Left|Right|Up|Down)$/.test(shortcut)) return
  const step = event.shiftKey ? 32 : 8
  const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
  const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
  if (!window.eypcFloat?.resizeStart(0, 0, corner)) return
  blockHandledShortcutEvent(event)
  window.eypcFloat.resizeMove(dx, dy)
  window.eypcFloat.resizeEnd()
}

function formatReset(value: number | null | undefined) {
  if (!value) return '重置时间未提供'
  const minutes = Math.max(0, Math.round((value - Date.now()) / 60_000))
  if (minutes < 60) return `${minutes} 分钟后重置`
  if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时后重置`
  return `${Math.floor(minutes / 1440)} 天后重置`
}

function formatTaskTime(value: number | undefined) {
  if (!value) return '时间缺失'
  const minutes = Math.max(0, Math.round((Date.now() - value) / 60_000))
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时前`
  return `${Math.floor(minutes / 1440)} 天前`
}

function formatTaskDateTime(value: number | undefined) {
  if (!value) return '时间缺失'
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(new Date(value))
}

function measureSearchLayout() {
  const field = searchField.value
  if (!field) {
    searchPlaceholderHidden.value = false
    searchMetaPad.value = 0
    return
  }
  const metaWidth = searchMetaEl.value?.offsetWidth || 0
  searchMetaPad.value = metaWidth > 0 ? metaWidth + 8 : 0
  if (searchText.value.trim()) {
    searchPlaceholderHidden.value = false
    return
  }
  searchPlaceholderHidden.value = companionSearchHintOverlaps(
    field.clientWidth,
    searchMeasure.value?.offsetWidth || 0,
    metaWidth
  )
}

function captureHintAnchor(event?: Event) {
  if (event?.currentTarget instanceof HTMLElement) lastHintAnchor = event.currentTarget
}

function resolveHintAnchor(): HTMLElement | null {
  if (lastHintAnchor?.isConnected) return lastHintAnchor
  const root = rootElement.value
  if (!root) return null
  const active = document.activeElement
  if (active instanceof HTMLElement && root.contains(active) && active.matches('button, [role="button"]')) {
    return active
  }
  const focusKey = focusedKey.value
  if (focusKey) {
    const focusedArchive = root.querySelector<HTMLElement>(`[data-focus-key="${focusKey}"] .action-archive`)
    if (focusedArchive) return focusedArchive
  }
  return root.querySelector<HTMLElement>(
    '.action-archive.confirming, .action-remove.confirming, .float-batch-toolbar button.confirming, [data-drawer-action-id="task-archive"], [data-drawer-action-id="project-archive"], [data-drawer-action-id="batch-archive"], [data-drawer-action-id="project-remove"], .float-expanded-card'
  )
}

function showActionHint(target: HTMLElement | null, label: string, options?: { delay?: number; sticky?: boolean; followDescription?: boolean }) {
  const anchor = target?.isConnected ? target : resolveHintAnchor()
  tooltipLayer.value?.showManual(anchor, label, {
    kind: 'float',
    boundary: rootElement.value?.querySelector('.float-expanded-card') || rootElement.value,
    ...options
  })
}

function clearActionHint(force: boolean | Event = false) {
  tooltipLayer.value?.hideManual(force === true, 'float')
}

function queueActionHint(event: Event, label: string, followDescription = false) {
  const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  if (!target || !label) return
  if (tooltipLayer.value?.hasStickyHint()) return
  showActionHint(target, label, { delay: 200, followDescription })
}

watch(() => snapshot.value?.taskActionReceipts, (receipts) => {
  for (const receipt of receipts || []) {
    const pending = pendingTaskActions.get(receipt.operationId)
    if (!pending || pending.key !== receipt.key) continue
    if (pending.status !== receipt.status) {
      pending.status = receipt.status
      showTaskActionFeedback(receipt.key, `${pending.label}：${receipt.message}`)
    }
    if (receipt.status === 'pending') continue
    if (pending.timer) clearTimeout(pending.timer)
    pendingTaskActions.delete(receipt.operationId)
  }
})

function taskPendingReplyHint(task: CodexTaskCard) {
  return task.pendingReply === true ? '，待回复' : ''
}

function taskStateLabel(task: CodexTaskCard) {
  const label = task.companionPhase === 'waiting-input'
    ? '等待输入'
    : task.companionPhase === 'waiting-approval'
      ? '等待审批'
      : task.companionPhase === 'unknown'
        ? '状态未知'
        : task.companionPhase === 'stopped'
          ? '待继续'
          : task.companionPhase === 'completed' && task.unreadState === 'unread'
            ? '已完成 · 未读'
            : task.companionPhase === 'completed'
              ? '已完成'
              : '进行中'
  const details = task.codexStatus ? codexNativeMemberStatusText(task.codexStatus) : ''
  return [label, details, task.canonicalFreshness === 'verifying' && !details.includes('核验中') ? '核验中' : '']
    .filter(Boolean).join(' · ')
}

function taskIcon(task: CodexTaskCard) {
  if (task.isHidden) return EyeOff
  if (task.companionPhase === 'unknown') return CircleHelp
  if (task.companionPhase === 'stopped') return CircleStop
  if (task.companionPhase === 'completed') return Eye
  if (task.companionPhase === 'waiting-input') return MessageSquareText
  if (task.companionPhase === 'waiting-approval') return ShieldCheck
  return CirclePlay
}

watch(() => conversations.value?.projects.map((project) => `${project.key}:${project.collapsed}`).join('|'), () => {
  const next = { ...optimisticProjectCollapsed.value }
  let changed = false
  for (const project of conversations.value?.projects || []) {
    if (Object.prototype.hasOwnProperty.call(next, project.key) && next[project.key] === project.collapsed) {
      delete next[project.key]
      changed = true
    }
  }
  if (changed) optimisticProjectCollapsed.value = next
})

watch(searchText, () => {
  clearConfirm()
  closeQuickJump()
  closeShiftPreview(true)
}, { flush: 'post' })

watch([searchField, searchMetaText, searchPlaceholder, searchText], () => {
  searchLayoutObserver?.disconnect()
  searchLayoutObserver = null
  const field = searchField.value
  if (field && typeof ResizeObserver !== 'undefined') {
    searchLayoutObserver = new ResizeObserver(() => measureSearchLayout())
    searchLayoutObserver.observe(field)
  }
  void nextTick(measureSearchLayout)
}, { flush: 'post' })

// 列表非空即有键盘游标。以前 focusedItem 用 `|| focusItems[0]` 做隐式回退，于是"看到的高亮"
// 和"键盘游标"是两个东西：focusedKey 为空时界面照样高亮首行，但 moveFocus 从 -1 起算。
// 这里把两者合成同一个真相，immediate 保证首次挂载就成立。
// 必须注册在 renderRows watcher 之前，否则同一轮里面板刷新会读到还没补种的游标。
watch(() => snapshot.value?.taskSnapshot?.focusedKey, (key) => {
  if (key) focusedKey.value = `task:${key}`
})

watch(focusItems, (items) => {
  const packageKey = snapshot.value?.taskSnapshot?.focusedKey
  const preferred = packageKey ? `task:${packageKey}` : focusedKey.value
  if (items.some((item) => item.key === preferred)) {
    focusedKey.value = preferred
    return
  }
  if (packageKey) {
    focusedKey.value = preferred
    return
  }
  if (!items.some((item) => item.key === focusedKey.value)) focusedKey.value = items[0]?.key || ''
}, { immediate: true, flush: 'post' })

watch(renderRows, () => {
  const visible = visibleTaskKeys.value
  selectedKeys.value = new Set([...selectedKeys.value].filter((key) => visible.has(key)))
  // 游标补种由上方 focusItems 的专用 watcher 单独拥有，这里不再重复。
  if (panel.value) {
    const currentPanel = panel.value
    const refreshedItem = focusItems.value.find((item) => item.key === currentPanel.item.key)
    if (refreshedItem) panel.value = { ...currentPanel, item: refreshedItem }
    else closePanel()
  }
  if (!confirmationMatchesCurrentState()) clearConfirm('expired')
  closeQuickJump()
  closeShiftPreview(true)
}, { flush: 'post' })

watch(() => `${selectedTasks.value.map((task) => task.key).join('|')}::${focusedKey.value}`, scheduleBatchPlacement, { flush: 'post' })

watch(() => {
  const item = focusedItem.value
  return item?.kind === 'task' ? `${item.task.provider || 'codex'}:${item.task.key}` : ''
}, () => {
  const item = focusedItem.value
  const source = pendingTaskFocusSource || 'automatic-focus'
  pendingTaskFocusSource = null
  window.eypcFloat?.action('codex.task.focus', item?.kind === 'task'
    ? { key: item.task.key, source }
    : { key: '', source })
}, { flush: 'post', immediate: true })

let visibleTaskReceipt = ''
let visibleTaskFrame = 0
let visibleTaskScroller: HTMLElement | null = null
let visibleTaskScrollTimer: ReturnType<typeof setTimeout> | null = null
let firstFrameAttemptedKey = ''
let frameReceipt = ''
let badgeReceipt = ''
let badgeFrame = 0
type FloatBadgeKind = 'active' | 'input' | 'unread'
type FloatPresentationOutcome = 'visible' | 'mismatch' | 'unconfirmed' | 'hidden'
const FLOAT_BADGE_KINDS: FloatBadgeKind[] = ['active', 'input', 'unread']
const floatTasksByKey = computed(() => new Map((snapshot.value?.taskSnapshot?.tasks || []).map((task) => [task.key, task])))
const floatDynamicTaskKeys = computed(() => {
  const groups = snapshot.value?.taskSnapshot?.views.groups
  return groups ? [groups.pinned, groups.input, groups.active, groups.unknown || [], groups.stopped, groups.unread, groups.completed].flat() : []
})
const floatTabTaskKeys = computed(() => {
  const taskPackage = snapshot.value?.taskSnapshot
  if (!taskPackage) return null
  if (selectedUiTab.value === 'dynamic') return floatDynamicTaskKeys.value
  if (selectedUiTab.value === 'completed') return taskPackage.tasks
    .filter((task) => !task.hidden && !task.paused && task.phase === 'completed').map((task) => task.key)
  if (selectedUiTab.value === 'hidden') return taskPackage.tasks
    .filter((task) => task.hidden || task.paused).map((task) => task.key)
  return null
})

function elementPresentation(element: Element): 'visible' | 'partial' | 'hidden' {
  const rect = element.getBoundingClientRect()
  if (!element.isConnected || rect.width <= 0 || rect.height <= 0) return 'hidden'
  let left = 0
  let top = 0
  let right = window.innerWidth
  let bottom = window.innerHeight
  let current: Element | null = element
  while (current) {
    const style = window.getComputedStyle(current)
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse'
      || Number.parseFloat(style.opacity) === 0) return 'hidden'
    if (current !== element && /(auto|scroll|hidden|clip)/.test(`${style.overflowX} ${style.overflowY}`)) {
      const boundary = current.getBoundingClientRect()
      if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) {
        left = Math.max(left, boundary.left)
        right = Math.min(right, boundary.right)
      }
      if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
        top = Math.max(top, boundary.top)
        bottom = Math.min(bottom, boundary.bottom)
      }
    }
    current = current.parentElement
  }
  if (rect.right <= left || rect.left >= right || rect.bottom <= top || rect.top >= bottom) return 'hidden'
  return rect.left >= left - 0.5 && rect.right <= right + 0.5 && rect.top >= top - 0.5 && rect.bottom <= bottom + 0.5
    ? 'visible' : 'partial'
}

function elementUnobscured(element: Element, hitTarget: Element = element) {
  const rect = element.getBoundingClientRect()
  const left = Math.max(0, rect.left)
  const top = Math.max(0, rect.top)
  const right = Math.min(window.innerWidth, rect.right)
  const bottom = Math.min(window.innerHeight, rect.bottom)
  if (right <= left || bottom <= top) return false
  for (const overlay of document.querySelectorAll<HTMLElement>('.operation-tooltip, .float-selection-mode-bar, .float-batch-toolbar, .float-side-panel, .float-shift-preview, .archive-confirm-copy')) {
    if (element.contains(overlay) || overlay.contains(element)) continue
    const bounds = overlay.getBoundingClientRect()
    if (bounds.right > left && bounds.left < right && bounds.bottom > top && bounds.top < bottom
      && elementPresentation(overlay) !== 'hidden') return false
  }
  const insetX = Math.min(8, (right - left) / 4)
  const insetY = Math.min(4, (bottom - top) / 4)
  return [
    [left + insetX, top + insetY],
    [right - insetX, top + insetY],
    [(left + right) / 2, (top + bottom) / 2],
    [left + insetX, bottom - insetY],
    [right - insetX, bottom - insetY]
  ].every(([x, y]) => {
    const hit = document.elementFromPoint(x, y)
    return Boolean(hit && (hit === hitTarget || hitTarget.contains(hit)))
  })
}

function floatWindowHidden() {
  return document.visibilityState === 'hidden' || floatState.value.nativeVisible === false || floatState.value.nativeOpacity === 0
}

function floatWindowUnconfirmed() {
  return floatState.value.nativeVisible !== true || floatState.value.nativeOpacity == null
}

function sampleBadgePresentation() {
  const taskPackage = snapshot.value?.taskSnapshot
  const revision = taskPackage?.packageRevision || 0
  const generation = floatState.value.windowGeneration
  if (!taskPackage || !revision || !generation || expanded.value || runtimeReloadRequired.value) return
  const layout = edgeStyle.value ? 'rail' : settings.value?.style === 'card' ? 'card' : 'ball'
  const counts: Record<FloatBadgeKind, number | null> = { active: null, input: null, unread: null }
  const surface = rootElement.value?.querySelector<HTMLElement>(layout === 'rail' ? '.companion-edge-rail' : '.float-compact-shell')
  let outcome: FloatPresentationOutcome = 'unconfirmed'
  if (floatWindowHidden() || !compact.value.showTasks) outcome = 'hidden'
  else if (surface && elementPresentation(surface) === 'visible') {
    outcome = floatWindowUnconfirmed() ? 'unconfirmed' : 'visible'
    for (const kind of FLOAT_BADGE_KINDS) {
      const counters = surface.querySelectorAll<HTMLElement>(layout === 'rail' ? `.edge-counters button.${kind}` : `.float-counter.${kind}`)
      if (counters.length === 0) {
        counts[kind] = 0
        continue
      }
      const counter = counters[0]
      if (counters.length !== 1 || elementPresentation(counter) !== 'visible' || !elementUnobscured(counter)
        || counter.scrollWidth > counter.clientWidth || counter.scrollHeight > counter.clientHeight) {
        outcome = 'unconfirmed'
        continue
      }
      const text = counter.textContent?.trim() || ''
      if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) {
        outcome = 'unconfirmed'
        continue
      }
      counts[kind] = Number(text)
    }
    if (outcome === 'visible' && FLOAT_BADGE_KINDS.some((kind) => counts[kind] !== taskPackage.views.counts[kind])) outcome = 'mismatch'
  } else if (surface && elementPresentation(surface) === 'hidden') outcome = 'hidden'
  const receipt = JSON.stringify([generation, revision, layout, outcome, counts])
  if (receipt === badgeReceipt) return
  if (window.eypcFloat?.ackTaskSnapshot?.('badges', revision, {
    sampledAt: Date.now(), outcome, counts, layout
  })) badgeReceipt = receipt
}

function scheduleBadgePresentation() {
  cancelAnimationFrame(badgeFrame)
  if (expanded.value) {
    badgeReceipt = ''
    return
  }
  if (floatWindowHidden()) {
    sampleBadgePresentation()
    return
  }
  badgeFrame = requestAnimationFrame(sampleBadgePresentation)
}

function sampleVisiblePin(row: HTMLElement, viewport: { left: number; top: number; right: number; bottom: number }) {
  const button = row.querySelector<HTMLButtonElement>('button.action-pin')
  const glyph = button?.querySelector<HTMLElement>('.action-pin-glyph')
  const rect = glyph?.getBoundingClientRect()
  if (!button || !glyph || !rect || rect.width <= 0 || rect.height <= 0 || rect.bottom <= viewport.top
    || rect.top >= viewport.bottom || rect.right <= viewport.left || rect.left >= viewport.right
    || elementPresentation(glyph) !== 'visible') return {}
  const raw = button.dataset.pinSource || ''
  const pinSource: 'local' | 'native' | 'none' = raw === 'local' ? 'local' : raw === 'native' ? 'native' : 'none'
  return { pinSource, pinned: glyph.classList.contains('is-pinned') }
}
function sampleVisibleContinue(row: HTMLElement, viewport: { left: number; top: number; right: number; bottom: number }) {
  const button = row.querySelector<HTMLButtonElement>('button.action-continue')
  if (!button) return { continueTask: false }
  const bounds = button.getBoundingClientRect()
  if (bounds.width <= 0 || bounds.height <= 0 || bounds.bottom <= viewport.top
    || bounds.top >= viewport.bottom || bounds.right <= viewport.left || bounds.left >= viewport.right
    || elementPresentation(button) !== 'visible') return {}
  return { continueTask: !button.disabled && button.getAttribute('aria-disabled') !== 'true' }
}
function visibleViewportTaskRows() {
  if (!expanded.value || runtimeReloadRequired.value || floatWindowHidden() || floatWindowUnconfirmed()) return null
  if (floatState.value.transition?.phase === 'expanding' || floatState.value.transition?.phase === 'collapsing') return null
  const scroller = taskScroll.value
  if (!scroller?.isConnected || elementPresentation(scroller) === 'hidden') return null
  const bounds = scroller.getBoundingClientRect()
  if (bounds.width <= 0 || bounds.height <= 0) return null
  const viewport = { left: Math.max(0, bounds.left), top: Math.max(0, bounds.top), right: Math.min(window.innerWidth, bounds.right), bottom: Math.min(window.innerHeight, bounds.bottom) }
  if (viewport.right <= viewport.left || viewport.bottom <= viewport.top) return null
  const rows: Array<{
    key: string
    phase: string
    semanticRevision: number | null
    group: string | undefined
    pinSource?: 'local' | 'native' | 'none'
    pinned?: boolean
    continueTask?: boolean
    pendingReply?: boolean
  }> = []
  for (const row of scroller.querySelectorAll<HTMLElement>('.float-task-row')) {
    const key = row.dataset.focusKey?.startsWith('task:') ? row.dataset.focusKey.slice(5) : ''
    const semanticRevision = Number(row.dataset.semanticRevision)
    const rect = row.getBoundingClientRect()
    const shown = key && rect.width > 0 && rect.height > 0
      && rect.bottom > viewport.top && rect.top < viewport.bottom
      && rect.right > viewport.left && rect.left < viewport.right
    const content = row.querySelector<HTMLElement>('.task-copy')
    const status = row.querySelector('.task-state-icon')
    const statusButton = row.querySelector('.task-state-button')
    if (!shown || elementPresentation(row) === 'hidden' || !content || !status || !statusButton
      || elementPresentation(content) !== 'visible' || !elementUnobscured(content)
      || elementPresentation(status) !== 'visible' || !elementUnobscured(status, statusButton)) continue
    const marker = row.querySelector<HTMLElement>('.task-pending-reply')
    const pendingReply = !marker ? false
      : elementPresentation(marker) === 'visible' && elementUnobscured(marker) ? true : undefined
    rows.push({
      key,
      phase: row.dataset.companionPhase || '',
      semanticRevision: Number.isInteger(semanticRevision) ? semanticRevision : null,
      group: row.dataset.companionGroup,
      pendingReply,
      ...sampleVisiblePin(row, viewport),
      ...sampleVisibleContinue(row, viewport)
    })
    if (rows.length >= 40) break
  }
  return rows
}

function acknowledgeVisibleTasks(revision: number, expansionId: number, firstFrame: boolean, sampledAt: number, rows: NonNullable<ReturnType<typeof visibleViewportTaskRows>>) {
  if (!rows.length) return
  const tab = selectedUiTab.value
  const receipt = `${floatState.value.windowGeneration || 0}:${expansionId}:${revision}:${firstFrame}:${tab}:${rows.map((row) => `${row.key}:${row.phase}:${row.semanticRevision}:${row.group}:${row.pinSource}:${row.pinned}:${row.continueTask}:${row.pendingReply}`).join('|')}`
  if (receipt === visibleTaskReceipt) return
  if (window.eypcFloat?.ackTaskSnapshot?.('visible', revision, { keys: rows.map((row) => row.key), rows, sampledAt, expansionId, firstFrame, tab })) visibleTaskReceipt = receipt
}

function sampleFloatFrame(firstFrame: boolean) {
  const taskPackage = snapshot.value?.taskSnapshot
  const revision = taskPackage?.packageRevision || 0
  const expansionId = floatState.value.expansionId || 0
  const generation = floatState.value.windowGeneration || 0
  const phase = floatState.value.transition?.phase
  if (!taskPackage || !expanded.value || !revision || !expansionId || !generation || runtimeReloadRequired.value || presentationPending.value
    || phase === 'expanding' || phase === 'collapsing') return false
  const panelElement = rootElement.value?.querySelector<HTMLElement>('.float-expanded-card')
  const scroller = taskScroll.value
  const sampledAt = Date.now()
  const renderedRevision = Number(rootElement.value?.dataset.companionRevision || 0)
  const tab = selectedUiTab.value
  let outcome: FloatPresentationOutcome = 'unconfirmed'
  let completeRoster = false
  let rows: NonNullable<ReturnType<typeof visibleViewportTaskRows>> = []
  let visibleRows: NonNullable<ReturnType<typeof visibleViewportTaskRows>> = []
  if (floatWindowHidden()) outcome = 'hidden'
  else if (panelElement && elementPresentation(panelElement) !== 'hidden' && !floatWindowUnconfirmed()
    && scroller && elementPresentation(scroller) !== 'hidden') {
    visibleRows = visibleViewportTaskRows() || []
    const domRows = [...scroller.querySelectorAll<HTMLElement>('.float-task-row')]
    rows = visibleRows
    const expectedKeys = floatTabTaskKeys.value
    const expandedGroups = !Object.keys(collapsedStatusGroups.value).some((key) => COLLAPSIBLE_DYNAMIC_STATUS_GROUPS.has(key))
    const fullListInView = expectedKeys !== null && !searchText.value.trim() && (tab !== 'dynamic' || expandedGroups)
      && !panel.value && !composer.value && !quickJump.value.open && !shiftPreview.value && !selectedKeys.value.size
      && elementPresentation(scroller) === 'visible' && elementUnobscured(scroller)
      && scroller.scrollHeight <= scroller.clientHeight + 1 && domRows.length <= 40
      && rows.length === domRows.length
    const rowKeys = new Set(rows.map((row) => row.key))
    const allExpectedRowsPresent = expectedKeys !== null && expectedKeys.length === rows.length
      && expectedKeys.every((key) => rowKeys.has(key))
    completeRoster = fullListInView
    const incorrectRow = rows.some((row) => {
      const task = floatTasksByKey.value.get(row.key)
      return !task || row.semanticRevision !== task.semanticRevision || row.phase !== task.phase
        || row.pendingReply !== undefined && row.pendingReply !== companionTaskShowsPendingReply(task)
        || (tab === 'dynamic' ? !row.group || row.group !== task.dynamicGroup : Boolean(row.group))
        || (tab === 'completed' && (task.hidden || task.paused || task.phase !== 'completed'))
        || (tab === 'hidden' && !task.hidden && !task.paused)
        || (tab === 'projects' && (task.hidden || task.paused))
    })
    outcome = renderedRevision !== revision || incorrectRow || fullListInView && !allExpectedRowsPresent
      ? 'mismatch' : rows.length || completeRoster ? 'visible' : 'unconfirmed'
    if (firstFrame && outcome === 'visible') outcome = 'unconfirmed'
  }
  const sampledRows = rows.map((row) => ({
    key: row.key, semanticRevision: row.semanticRevision, phase: row.phase, group: row.group || ''
  }))
  const receipt = JSON.stringify([generation, expansionId, revision, firstFrame, tab, outcome, renderedRevision, completeRoster, sampledRows])
  if (receipt === frameReceipt) {
    acknowledgeVisibleTasks(revision, expansionId, firstFrame, sampledAt, visibleRows)
    return true
  }
  if (!window.eypcFloat?.ackTaskSnapshot?.('frame', revision, {
    sampledAt, outcome, expansionId, firstFrame, tab, completeRoster, renderedRevision, rows: sampledRows
  })) return false
  frameReceipt = receipt
  acknowledgeVisibleTasks(revision, expansionId, firstFrame, sampledAt, visibleRows)
  return true
}

function scheduleVisibleTasks() {
  cancelAnimationFrame(visibleTaskFrame)
  const phase = floatState.value.transition?.phase
  if (!expanded.value || phase === 'expanding' || phase === 'collapsing' || floatWindowHidden()) {
    visibleTaskReceipt = ''
    return
  }
  const expansionId = floatState.value.expansionId || 0
  const expansionKey = `${floatState.value.windowGeneration || 0}:${expansionId}`
  if (expansionId && firstFrameAttemptedKey !== expansionKey && !presentationPending.value) {
    void nextTick(() => {
      if (`${floatState.value.windowGeneration || 0}:${floatState.value.expansionId || 0}` === expansionKey
        && firstFrameAttemptedKey !== expansionKey && sampleFloatFrame(true)) firstFrameAttemptedKey = expansionKey
    })
  }
  visibleTaskFrame = requestAnimationFrame(() => {
    visibleTaskFrame = requestAnimationFrame(() => {
      if (floatState.value.expansionId === expansionId) sampleFloatFrame(false)
    })
  })
}
watch([expanded, renderedTaskRevision, renderRows, presentationPending, () => floatState.value.nativeVisible,
  () => floatState.value.nativeOpacity, () => floatState.value.windowGeneration, () => floatState.value.expansionId,
  () => floatState.value.transition?.phase], scheduleVisibleTasks, { flush: 'post' })
watch([expanded, renderedTaskRevision, compactCounts, presentationPending, () => floatState.value.style,
  () => floatState.value.nativeVisible, () => floatState.value.nativeOpacity, () => floatState.value.windowGeneration,
  () => floatState.value.transition?.phase], scheduleBadgePresentation, { flush: 'post' })

function onVisibleTaskScroll() {
  if (visibleTaskScrollTimer) clearTimeout(visibleTaskScrollTimer)
  visibleTaskScrollTimer = setTimeout(() => {
    visibleTaskScrollTimer = null
    scheduleVisibleTasks()
  }, 100)
}

watch(taskScroll, (element) => {
  taskScrollResizeObserver?.disconnect()
  taskScrollResizeObserver = null
  if (element && typeof ResizeObserver !== 'undefined') {
    taskScrollResizeObserver = new ResizeObserver(() => { updateBatchPlacement(); scheduleVisibleTasks() })
    taskScrollResizeObserver.observe(element)
  }
  scheduleBatchPlacement()
  visibleTaskScroller?.removeEventListener('scroll', onVisibleTaskScroll)
  visibleTaskScroller = element
  element?.addEventListener('scroll', onVisibleTaskScroll, { passive: true })
})

onMounted(() => {
  quotaResetTimer = setInterval(() => { quotaResetClock.value = Date.now() }, 30_000)
  const expectation = {
    hostAssetId: __EYPC_HOST_ASSET_ID__,
    rendererAssetId: __EYPC_RENDERER_ASSET_ID__,
    kernelRevision: __EYPC_COMPANION_KERNEL_REVISION__,
    registryRevision: __EYPC_COMPANION_PROVIDER_REGISTRY_REVISION__,
    topologyRevision: __EYPC_COMPANION_TASK_TOPOLOGY_REVISION__,
    taskPackageRevision: __EYPC_COMPANION_TASK_PACKAGE_REVISION__,
    commandRevision: __EYPC_COMPANION_TASK_COMMAND_REVISION__,
    subscribeRevision: __EYPC_COMPANION_TASK_SUBSCRIBE_REVISION__,
    ackRevision: __EYPC_COMPANION_TASK_ACK_REVISION__
  }
  try {
    floatRuntimeIdentity.value = window.eypcFloat?.runtimeIdentity?.revision === __EYPC_RUNTIME_IDENTITY_REVISION__
      ? window.eypcFloat.runtimeIdentity.handshake(expectation)
      : {
          revision: 'runtime-identity-v2',
          status: 'reload-required',
          expected: expectation,
          actual: {
            hostAssetId: '', rendererAssetId: '', kernelRevision: '', registryRevision: '',
            topologyRevision: '', taskPackageRevision: '', commandRevision: '', subscribeRevision: '', ackRevision: ''
          },
          kernelRevision: '',
          taskPackageRevision: '',
          message: 'Float Preload 版本过旧，请重新打开悬浮卡片',
          errorCode: 'identity-missing'
        }
  } catch {
    floatRuntimeIdentity.value = {
      revision: 'runtime-identity-v2',
      status: 'reload-required',
      expected: expectation,
      actual: {
        hostAssetId: '', rendererAssetId: '', kernelRevision: '', registryRevision: '',
        topologyRevision: '', taskPackageRevision: '', commandRevision: '', subscribeRevision: '', ackRevision: ''
      },
      kernelRevision: '',
      taskPackageRevision: '',
      message: 'Float 运行身份握手失败，请重新打开悬浮卡片',
      errorCode: 'identity-handshake-failed'
    }
  }
  const applySnapshot = (value: CodexFloatSnapshotV1 | null) => {
    if (!value) return false
    const baseRevision = value.baseRevision || 0
    const taskRevision = value.taskSnapshot?.packageRevision || 0
    if (taskRevision > 0 && floatRuntimeIdentity.value?.status !== 'host-loaded') {
      window.eypcFloat?.ackTaskSnapshot?.('rejected', taskRevision, 'identity-mismatch')
      return false
    }
    const baseOlder = appliedBaseRevision.value > 0
      && (baseRevision === 0 || baseRevision < appliedBaseRevision.value)
    const taskOlder = taskRevision > 0 && taskRevision < acceptedTaskRevision.value
    if (taskOlder) {
      window.eypcFloat?.ackTaskSnapshot?.('rejected', taskRevision, 'older-revision')
    }
    const baseChanged = !baseOlder && (baseRevision === 0
      ? appliedBaseRevision.value === 0
      : baseRevision > appliedBaseRevision.value)
    const taskChanged = !taskOlder && taskRevision > acceptedTaskRevision.value
    if (!baseChanged && !taskChanged) {
      if (taskRevision > 0 && taskRevision === renderedTaskRevision.value) {
        window.eypcFloat?.ackTaskSnapshot?.('applied', taskRevision)
      }
      return false
    }
    let nextValue = value
    if (!baseChanged && snapshot.value) {
      nextValue = taskChanged && value.taskSnapshot
        ? { ...snapshot.value, taskSnapshot: value.taskSnapshot }
        : snapshot.value
    } else if ((taskOlder || taskRevision === 0) && snapshot.value?.taskSnapshot) {
      nextValue = { ...value, taskSnapshot: snapshot.value.taskSnapshot }
    }
    if (baseRevision > 0 && baseChanged) appliedBaseRevision.value = baseRevision
    if (taskChanged) acceptedTaskRevision.value = taskRevision
    snapshot.value = nextValue
    return true
  }
  applySnapshot(window.eypcFloat?.getSnapshot() || null)
  floatState.value = window.eypcFloat?.getState() || floatState.value
  expanded.value = floatState.value.expanded
  stopSnapshot = window.eypcFloat?.onSnapshot((value) => { applySnapshot(value) }) || null
  stopState = window.eypcFloat?.onState((value) => {
    const wasExpanded = expanded.value
    const wasPreparing = floatState.value.transition?.phase === 'expanding' || floatState.value.transition?.phase === 'collapsing'
    if (value.style === 'edge' && !edgeStyle.value) {
      clearRailHover()
      suppressRailHover = true
    }
    if (floatState.value.dragging && !value.dragging && drag) {
      const pointerId = drag.pointerId
      drag = null
      if (rootElement.value?.hasPointerCapture?.(pointerId)) rootElement.value.releasePointerCapture(pointerId)
    }
    if (floatState.value.resizing && !value.resizing) clearResizeState()
    floatState.value = value
    const transition = value.transition
    const preparing = transition?.phase === 'expanding' || transition?.phase === 'collapsing'
    expanded.value = value.expanded
    settleFloatPresentation()
    if (!value.parked || value.expanded || edgeStyle.value) parkedPointerOver = null
    if (preparing && transition) {
      queueFloatTransitionReady()
    } else {
      transitionReadyKey = ''
      if (wasPreparing && value.expanded && !hoverInside) scheduleCollapse()
    }
    if (!floatState.value.expanded) {
      if (wasExpanded) {
        clearActionHint(true)
        clearCompactCounterHint()
      }
      closeShiftPreview(true)
      closeQuickJump()
      // 快速筛选是展开列表上的模式；卡片收起后它没有载体，编号也不应留在紧凑面上。
      exitQuickMode()
    }
    if (!floatState.value.expanded && restoreCompactFocus) {
      restoreCompactFocus = false
      void nextTick(() => document.querySelector<HTMLElement>('.float-compact')?.focus())
    }
  }) || null
  stopActivate = window.eypcFloat?.onActivate?.((payload) => {
    if (payload.command === 'quick') {
      enterQuickMode()
      return
    }
    requestExpansion(true)
    void nextTick(() => payload.command === 'new-thread' ? openComposer() : focusCurrent())
  }) || null
  watch(runtimeIdentityMismatch, (needed) => {
    if (needed) window.eypcFloat?.requestRecreate?.('identity-mismatch')
  }, { immediate: true })
  window.addEventListener('keydown', onWindowKeydown, true)
  window.addEventListener('keyup', onWindowKeyup, { capture: true, passive: true })
  window.addEventListener('pointermove', onWindowPointerMove)
  window.addEventListener('pointerup', onWindowPointerUp)
  window.addEventListener('pointercancel', onWindowPointerCancel)
  window.addEventListener('blur', onWindowBlur)
  window.addEventListener('resize', onWindowResize)
  window.addEventListener('mousemove', syncParkedPointer, true)
  document.addEventListener('visibilitychange', scheduleVisibleTasks)
  document.addEventListener('visibilitychange', scheduleBadgePresentation)
})

onUnmounted(() => {
  cancelAnimationFrame(visibleTaskFrame)
  cancelAnimationFrame(badgeFrame)
  if (visibleTaskScrollTimer) clearTimeout(visibleTaskScrollTimer)
  visibleTaskScroller?.removeEventListener('scroll', onVisibleTaskScroll)
  visibleTaskScroller = null
  if (taskActionFeedbackTimer) clearTimeout(taskActionFeedbackTimer)
  for (const pending of pendingTaskActions.values()) {
    if (pending.timer) clearTimeout(pending.timer)
  }
  pendingTaskActions.clear()
  transitionReadyKey = ''
  if (transitionReadyFrame !== null) cancelAnimationFrame(transitionReadyFrame)
  if (presentationReadyFrame !== null) cancelAnimationFrame(presentationReadyFrame)
  if (quotaResetTimer) clearInterval(quotaResetTimer)
  clearRailHover()
  clearResizeState()
  window.eypcFloat?.cancelInteraction?.()
  if (collapseTimer) clearTimeout(collapseTimer)
  clearActionHint()
  clearCompactCounterHint()
  closeShiftPreview()
  if (composer.value) {
    composer.value.prompt = ''
    clearComposerImage(composer.value)
  }
  composer.value = null
  closeQuickJump()
  clearConfirm()
  taskScrollResizeObserver?.disconnect()
  searchLayoutObserver?.disconnect()
  window.removeEventListener('keydown', onWindowKeydown, true)
  window.removeEventListener('keyup', onWindowKeyup, true)
  window.removeEventListener('pointermove', onWindowPointerMove)
  window.removeEventListener('pointerup', onWindowPointerUp)
  window.removeEventListener('pointercancel', onWindowPointerCancel)
  window.removeEventListener('blur', onWindowBlur)
  window.removeEventListener('resize', onWindowResize)
  window.removeEventListener('mousemove', syncParkedPointer, true)
  document.removeEventListener('visibilitychange', scheduleVisibleTasks)
  document.removeEventListener('visibilitychange', scheduleBadgePresentation)
  stopSnapshot?.()
  stopState?.()
  stopActivate?.()
})
</script>

<template>
  <main
    ref="rootElement"
    class="codex-float-root"
    :class="[{ expanded, parked: floatState.parked && !edgeStyle, 'presentation-pending': presentationPending, resizing: floatState.resizing, card: settings?.style === 'card', water: settings?.style === 'water', edge: edgeStyle, dragging: floatState.dragging }, floatState.resizeCorner ? `resize-${floatState.resizeCorner}` : '']"
    :aria-busy="presentationPending || undefined"
    :style="rootStyle"
    :data-companion-revision="renderedTaskRevision || undefined"
    tabindex="-1"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerCancel"
    @lostpointercapture="onLostPointerCapture"
    @pointerenter="onMouseEnter"
    @pointerleave="onMouseLeave"
    @focusin="onFocusIn"
    @focusout="onFocusOut"
    @keydown="onRootKeydown"
  >
    <div
      v-if="runtimeReloadRequired"
      class="float-runtime-reload"
      role="alert"
      @pointerenter="queueActionHint($event, runtimeReloadMessage)"
      @pointerleave="clearActionHint"
      @pointerdown.stop
      @click.stop
    >
      <strong>{{ runtimeIdentityMismatch ? '需要重载' : '正在连接' }}</strong>
      <span v-if="expanded">{{ runtimeReloadMessage }}</span>
    </div>
    <CompanionEdgeRail v-if="edgeStyle" class="float-edge-anchor" :style="edgeSlotStyle"
      :edge="floatState.edge || 'right'" :codex-percent="companionSlice?.providers.codex === false ? null : selectedWeekly?.bucket.remainingPercent ?? null"
      :claude-percent="companionSlice?.providers.claude ? companionSlice.claudeQuota.weekly?.remainingPercent ?? null : null"
      :counts="compactCounts" @action="openCompactStatus" @hover="onRailHover" @leave="onRailLeave" @pointerenter="onMouseEnter" @pointerleave="onMouseLeave" />
    <div v-if="!expanded && !edgeStyle" class="float-compact-drag-zone" :class="{ 'park-limited': floatState.parked }" :style="parkedDragStyle" aria-hidden="true" @click.stop />
    <FloatSurface v-if="!edgeStyle" v-show="!expanded" kind="compact" :card="settings?.style === 'card'" :offset="floatState.compactOffset">
      <button
        type="button"
        class="float-compact"
        :class="settings?.style === 'card' ? 'card-surface' : 'water-surface'"
        aria-expanded="false"
        :aria-label="compactAriaLabel"
        @pointerenter="onCompactSurfacePointer"
        @pointermove="onCompactSurfacePointer"
        @click="onCompactClick"
      >
        <CodexWaterBall
          v-if="settings?.style !== 'card'"
          :primary="compact.primary"
          :secondary="compact.secondary"
          :state-label="compact.stateLabel"
          :label="`${compact.ariaLabel}${companionWaterBall.ariaSuffix}`"
          :appearance="settings?.waterAppearance || fallbackWaterAppearance"
          :colors="settings?.colors || fallbackColors"
          :percent-override="companionWaterBall.percentOverride"
          :scoped-percent="companionWaterBall.scopedPercent"
          :percent-provider-label="companionWaterBall.percentProviderLabel"
          :liquid-percent="companionWaterBall.liquidPercent"
          :ring-percent="companionWaterBall.ringPercent"
          :ring-visible="companionWaterBall.ringVisible"
          :quota-stale="companionWaterBall.quotaStale"
          :quota-grid="companionWaterBall.quotaGrid.enabled ? companionWaterBall.quotaGrid.cells : null"
          :quota-hint="''"
          decorative
        />
        <template v-else>
          <div class="float-card-primary" :class="{ empty: !compact.primary }">
            <span>{{ compact.primary?.longLabel || 'Codex' }}</span>
            <b v-if="compact.primary?.family === 'spark'" class="float-card-spark" aria-label="Spark 额度">S</b>
            <strong>{{ compact.primary ? `${compact.primary.bucket.remainingPercent}%` : compact.stateLabel }}</strong>
            <small v-if="compact.primary?.kind === 'short'">{{ windowShortLabels.short }}</small>
          </div>
          <div v-if="selectedWeekly" class="float-card-detail">
            <div class="card-weekly-head"><span>{{ selectedWeekly.longLabel }}</span><strong>{{ selectedWeekly.bucket.remainingPercent }}%</strong></div>
            <div class="card-weekly-track"><i :style="{ width: `${selectedWeekly.bucket.remainingPercent}%` }" /></div>
          </div>
        </template>
        <span v-if="quota?.status === 'stale' || quota?.status === 'error'" class="float-status-dot" :class="quota.status" aria-hidden="true" />
      </button>
      <button
        v-if="compactCounts.input"
        type="button"
        class="float-counter companion-counter-geometry input"
        :aria-label="compactCounterHint('input')"
        @pointerenter.stop="queueCompactCounterHint($event, 'input')"
        @pointermove.stop
        @pointerleave.stop="clearCompactCounterHint"
        @focus="queueCompactCounterHint($event, 'input')"
        @blur="clearCompactCounterHint"
        @click.stop="openCompactStatus('input')"
      >{{ codexBadgeText(compactCounts.input) }}</button>
      <button v-if="compactCounts.active" type="button" class="float-counter companion-counter-geometry active" :aria-label="compactCounterHint('active')" @pointerenter.stop="queueCompactCounterHint($event, 'active')" @pointermove.stop @pointerleave.stop="clearCompactCounterHint" @focus="queueCompactCounterHint($event, 'active')" @blur="clearCompactCounterHint" @click.stop="openCompactStatus('active')">{{ codexBadgeText(compactCounts.active) }}</button>
      <button v-if="compactCounts.unread" type="button" class="float-counter companion-counter-geometry unread" :aria-label="compactCounterHint('unread')" @pointerenter.stop="queueCompactCounterHint($event, 'unread')" @pointermove.stop @pointerleave.stop="clearCompactCounterHint" @focus="queueCompactCounterHint($event, 'unread')" @blur="clearCompactCounterHint" @click.stop="openCompactStatus('unread')">{{ codexBadgeText(compactCounts.unread) }}</button>
    </FloatSurface>

    <FloatSurface v-if="expanded || (floatState.parked && !edgeStyle) || floatState.transition?.phase === 'expanding'" v-show="expanded || floatState.parked || floatState.transition?.phase === 'expanding'" kind="expanded" :class="{ 'is-preloaded': !expanded }" :inert="!expanded ? true : undefined" :aria-hidden="!expanded ? 'true' : undefined" :style="edgeStyle ? edgePanelStyle : floatState.parked ? rectStyle(floatState.panel) : undefined" aria-label="Codex Companion" @pointerenter="onMouseEnter" @pointerleave="onMouseLeave">
      <header class="float-tab-bar">
        <div class="float-task-tabs" role="tablist" aria-label="会话分组">
          <button
            v-for="tab in tabs"
            :key="tab.id"
            type="button"
            role="tab"
            :aria-selected="selectedUiTab === tab.id"
            :class="{ active: selectedUiTab === tab.id }"
            :data-quick-jump-target="tab.label"
            @click="switchComposerTab(tab.id)"
          >
            <span>{{ tab.count }}</span>
            <span>{{ tab.label }}</span>
          </button>
        </div>
        <div class="float-drag-handle" aria-hidden="true" />
        <button
          v-if="edgeStyle"
          type="button"
          class="float-tab-pin"
          :aria-pressed="floatState.pinned"
          :aria-label="floatState.pinned ? '取消固定预览' : '固定预览'"
          @pointerdown.stop
          @click.stop="togglePreviewPin"
        ><Pin :size="13" aria-hidden="true" /></button>
      </header>

      <div
        v-if="selectedUiTab === 'projects'"
        class="float-project-provider-tabs"
        role="tablist"
        aria-label="按项目归属筛选"
      >
        <button
          v-for="(filter, index) in projectFilters"
          :key="filter.id"
          type="button"
          role="tab"
          :aria-selected="projectProviderFilter === filter.id"
          aria-controls="project-task-list"
          :tabindex="projectProviderFilter === filter.id ? 0 : -1"
          :class="{ active: projectProviderFilter === filter.id }"
          @click="setProjectProviderFilter(filter.id)"
          @keydown="onProjectFilterKeydown($event, index)"
        >{{ filter.label }}</button>
        <span aria-live="polite">{{ projectCount }} 项目 · {{ projectTaskCount }} 任务</span>
        <button
          type="button"
          class="project-collapse-all"
          :aria-pressed="projectSectionsAllCollapsed"
          :disabled="projectSectionGroupKeys.length === 0"
          :aria-label="projectSectionsAllCollapsed ? '展开全部项目分组' : '折叠全部项目分组'"
          @click="toggleAllProjectSections"
        >{{ projectSectionsAllCollapsed ? '全部展开' : '全部折叠' }}</button>
      </div>

      <label class="float-search">
        <button
          v-if="searchIconHint"
          type="button"
          class="float-search-glyph"
          :class="{ alert: Boolean(searchAlertText) }"
          :aria-label="searchIconHint"
          @click.stop
          @pointerenter="queueActionHint($event, searchIconHint)"
          @pointerleave="clearActionHint"
          @focus="queueActionHint($event, searchIconHint)"
          @blur="clearActionHint"
        >
          <template v-if="searchAlertText">!</template>
          <Search v-else :size="14" aria-hidden="true" />
        </button>
        <span v-else class="float-search-glyph" aria-hidden="true"><Search :size="14" /></span>
        <span ref="searchField" class="float-search-field" @pointerenter="queueActionHint($event, searchMetaHint)" @pointerleave="clearActionHint" @focusin="queueActionHint($event, searchMetaHint)" @focusout="clearActionHint">
          <span ref="searchMeasure" class="float-search-measure" aria-hidden="true">{{ searchPlaceholder }}</span>
          <input
            ref="searchInput"
            v-model="searchText"
            type="search"
            data-input-role="codex-search"
            :placeholder="searchPlaceholderHidden ? '' : searchPlaceholder"
            :style="searchMetaPad ? { paddingRight: `${searchMetaPad}px` } : undefined"
            aria-label="搜索当前 Codex 页签"
            data-quick-jump-target
            data-quick-jump-label="搜索当前 Codex 页签"
          />
          <span v-if="searchMetaText" ref="searchMetaEl" class="float-search-meta" :aria-label="searchMetaHint">{{ searchMetaText }}</span>
        </span>
        <button v-if="searchText" type="button" class="float-search-clear" aria-label="清空搜索" data-quick-jump-target @click.stop="searchText = ''"><X :size="13" /></button>
        <span class="sr-only" role="status" aria-live="polite">{{ searchLiveText }}</span>
      </label>

      <div v-if="leadingSectionRow || companionResetItems.length || quotaFeedback" class="float-leading-row">
        <FloatTaskSectionHeading
          v-if="leadingSectionRow"
          :key="leadingSectionRow.key"
          v-bind="sectionHeadingProps(leadingSectionRow)"
          @toggle="toggleSectionRow(leadingSectionRow)"
        />
        <section v-if="companionResetItems.length || quotaFeedback" class="float-leading-quota" aria-label="额度重置">
          <CompanionQuotaResetRow
            compact
            :items="companionResetItems"
            @hint="(event, text) => queueActionHint(event, text, true)"
            @clear="clearActionHint"
            @refresh="refreshQuotaFromChip({ provider: 'codex' })"
          />
          <p v-if="quotaFeedback" class="float-quota-feedback" role="status">{{ quotaFeedback }}</p>
        </section>
      </div>

      <form v-if="aliasEditor" class="float-inline-editor" @submit.prevent="saveAlias">
        <label><span>本地别名</span><input ref="aliasInput" v-model="aliasEditor.value" maxlength="120" :placeholder="aliasEditor.originalName" /></label>
        <button type="submit">保存</button><button type="button" @click="cancelAlias">取消</button>
      </form>

      <section v-if="settings?.conversationInboxEnabled" class="float-task-inbox">
        <div class="float-task-list-stage" :class="{ 'selection-mode': selectedKeys.size > 0 }">
          <div
            ref="taskScroll"
            id="project-task-list"
            class="float-task-scroll"
            :class="{
              'batch-toolbar-top': showBatchToolbar && batchPlacement === 'top',
              'batch-toolbar-bottom': showBatchToolbar && batchPlacement === 'bottom',
              'selection-mode': selectedKeys.size > 0
            }"
            role="listbox"
            :aria-multiselectable="true"
            aria-label="动态会话"
            @scroll.passive="updateBatchPlacement"
          >
          <template v-for="row in listRenderRows" :key="row.key">
            <FloatTaskSectionHeading
              v-if="isSectionRow(row)"
              v-bind="sectionHeadingProps(row)"
              @toggle="toggleSectionRow(row)"
            />

            <div
              v-else-if="row.kind === 'project'"
              class="float-project-row"
              :class="[row.marker.className, ...(row.marker.providers.length > 1 ? row.marker.providers.map((provider) => `with-${provider}`) : []), { highlighted: focusedKey === row.key, 'hidden-project': row.hiddenProject }]"
              role="treeitem"
              :aria-expanded="row.hiddenProject ? undefined : !isProjectCollapsed(row.project)"
              :aria-label="`${row.project.name}，${row.marker.label}，${row.project.tasks.length} 个窗口内任务${row.hiddenProject ? '，项目分组已隐藏' : ''}`"
              :data-pin-source="row.project.pinSource"
              :tabindex="focusedKey === row.key ? 0 : -1"
              :data-focus-key="row.key"
              data-context-menu-target
              data-quick-jump-target
              :data-quick-jump-label="row.hiddenProject ? `聚焦已隐藏项目 ${row.project.name}` : `${isProjectCollapsed(row.project) ? '展开' : '折叠'}项目 ${row.project.name}`"
              @focus="focusedKey = row.key"
              @pointermove="onRowPointerMove($event, row.key)"
              @contextmenu.prevent.stop="openContextDrawer(row, $event)"
            >
              <button type="button" class="project-main" data-quick-jump-target :data-quick-jump-label="row.hiddenProject ? `查看已隐藏项目 ${row.project.name}` : `${isProjectCollapsed(row.project) ? '展开' : '折叠'}项目 ${row.project.name}`" @click.stop="focusedKey = row.key; row.hiddenProject ? openContextDrawer(row) : toggleProject(row.project)">
                <template v-if="row.hiddenProject"><EyeOff :size="14" /><Folder :size="15" /></template>
                <template v-else><ChevronRight v-if="isProjectCollapsed(row.project)" :size="14" /><ChevronDown v-else :size="14" /><Folder v-if="isProjectCollapsed(row.project)" :size="15" /><FolderOpen v-else :size="15" /></template>
                <span><strong>{{ row.project.name }}</strong><i class="project-provider-marker" :class="row.marker.className">{{ row.marker.label }}</i><small v-if="row.hiddenProject">项目分组已隐藏 · 任务仍在其他页签</small><small v-else>{{ row.project.tasks.length ? `${row.project.tasks.length} 个最近任务` : `最近 ${settings?.timeWindowDays || 30} 天无会话` }}</small></span>
              </button>
              <div class="project-inline-actions" role="toolbar" :aria-label="`${row.project.name} 项目操作`">
                <button type="button" class="inline-icon-button action-pin" :data-pin-source="pinSourceValue(row)" :aria-disabled="pinIsReadOnly(row)" :aria-pressed="Boolean(row.project.pinSource)" :aria-label="`${row.project.name}，${pinSourceHint(row)}`" data-quick-jump-target :data-quick-jump-label="pinSourceHint(row)" @pointerenter="queueActionHint($event, pinSourceHint(row))" @pointerleave="clearActionHint" @focus="queueActionHint($event, pinSourceHint(row))" @blur="clearActionHint" @click.stop="focusedKey = row.key; togglePin(row)"><span class="action-pin-glyph" :class="{ 'is-pinned': pinGlyphPinned(row) }" :style="pinGlyphStyle(row)" aria-hidden="true"><Pin :size="13" /></span></button>
                <button type="button" class="inline-icon-button action-remove" :class="{ confirming: projectRemoveConfirming(row.project) }" :disabled="row.project.kind === 'chats' || row.marker.claudeOnly || !row.project.actionAlias || !conversations?.sourceFingerprint" :aria-label="row.marker.claudeOnly ? projectActionBlockedReason(row.marker, '从 Codex 移除') : projectRemoveConfirming(row.project) ? `确认从 Codex 侧栏移除 ${row.project.name}` : `从 Codex 侧栏移除 ${row.project.name}`" data-confirm-slot data-quick-jump-target :data-quick-jump-label="row.marker.claudeOnly ? projectActionBlockedReason(row.marker, '从 Codex 移除') : `从 Codex 移除 ${row.project.name}`" @pointerenter="queueActionHint($event, row.marker.claudeOnly ? projectActionBlockedReason(row.marker, '从 Codex 移除') : projectRemoveConfirming(row.project) ? '再次点击确认真实移除' : '从 Codex 侧栏移除；需先完全退出 Codex')" @pointerleave="clearActionHint" @focus="queueActionHint($event, row.marker.claudeOnly ? projectActionBlockedReason(row.marker, '从 Codex 移除') : projectRemoveConfirming(row.project) ? '再次点击确认真实移除' : '从 Codex 侧栏移除；需先完全退出 Codex')" @blur="clearActionHint" @click.stop="focusedKey = row.key; requestProjectRemove(row.project, $event)"><Check v-if="projectRemoveConfirming(row.project)" :size="13" aria-hidden="true" /><Trash2 v-else :size="13" aria-hidden="true" /></button>
                <button type="button" class="inline-icon-button action-hide" :disabled="row.project.kind === 'chats' || row.marker.claudeOnly" :aria-pressed="isProjectHidden(row.project)" :aria-label="isProjectHidden(row.project) ? `恢复项目分组 ${row.project.name}` : `隐藏项目分组 ${row.project.name}`" data-quick-jump-target :data-quick-jump-label="isProjectHidden(row.project) ? `恢复项目 ${row.project.name}` : `隐藏项目 ${row.project.name}`" @pointerenter="queueActionHint($event, row.marker.claudeOnly ? projectActionBlockedReason(row.marker, '项目隐藏') : isProjectHidden(row.project) ? '恢复项目页分组' : '仅隐藏项目页分组；任务仍保留')" @pointerleave="clearActionHint" @focus="queueActionHint($event, row.marker.claudeOnly ? projectActionBlockedReason(row.marker, '项目隐藏') : isProjectHidden(row.project) ? '恢复项目页分组' : '仅隐藏项目页分组；任务仍保留')" @blur="clearActionHint" @click.stop="focusedKey = row.key; toggleProjectHidden(row.project)"><Eye v-if="isProjectHidden(row.project)" :size="13" aria-hidden="true" /><EyeOff v-else :size="13" aria-hidden="true" /></button>
                <button type="button" class="inline-icon-button action-create" :disabled="row.marker.claudeOnly || !row.project.actionAlias" :aria-label="row.marker.claudeOnly ? projectActionBlockedReason(row.marker, '新建会话') : row.project.actionAlias ? `在 ${row.project.name} 新建会话` : '项目动作已失效'" data-quick-jump-target :data-quick-jump-label="row.marker.claudeOnly ? projectActionBlockedReason(row.marker, '新建会话') : `在 ${row.project.name} 新建会话`" @pointerenter="queueActionHint($event, row.marker.claudeOnly ? projectActionBlockedReason(row.marker, '新建会话') : '在该项目新建会话')" @pointerleave="clearActionHint" @focus="queueActionHint($event, row.marker.claudeOnly ? projectActionBlockedReason(row.marker, '新建会话') : '在该项目新建会话')" @blur="clearActionHint" @click.stop="focusedKey = row.key; openComposer(row.project)"><Plus :size="14" aria-hidden="true" /></button>
              </div>
            </div>

            <div
              v-else-if="row.kind === 'task'"
              class="float-task-row"
              :class="[`phase-${row.task.companionPhase || 'unknown'}`, `unread-${row.task.unreadState || 'unknown'}`, `provider-${row.marker.provider}`, { nested: row.nested, selected: selectedKeys.has(row.task.key), hidden: row.task.isHidden, highlighted: focusedKey === row.key, archiving: taskArchiving(row.task) }]"
              role="option"
              :aria-selected="selectedKeys.has(row.task.key)"
              :aria-label="`${taskDisplayLabel(row.task)}，${row.marker.tooltip}，${row.task.projectName}，${taskStateLabel(row.task)}${taskPendingReplyHint(row.task)}${quickIndexHint(row.key)}`"
              :data-pin-source="row.task.pinSource"
              :tabindex="focusedKey === row.key ? 0 : -1"
              :data-focus-key="row.key"
              :data-companion-phase="row.task.companionPhase || undefined"
              :data-companion-group="row.dynamicGroup"
              :data-semantic-revision="row.task.semanticRevision"
              data-context-menu-target
              data-quick-jump-target
              :data-quick-jump-label="`聚焦任务 ${taskDisplayLabel(row.task)}`"
              @focus="focusedKey = row.key"
              @pointermove="onRowPointerMove($event, row.key)"
              @pointerenter="onTaskPointerEnter(row.task)"
              @pointerleave="onTaskPointerLeave(row.task)"
              @click="activateTaskCore(row.task, $event)"
              @contextmenu.prevent.stop="openContextDrawer(row, $event)"
            >
              <button
                type="button"
                class="task-state-button"
                :class="{ clickable: taskCanRestore(row.task) }"
                :aria-pressed="selectedKeys.has(row.task.key)"
                :aria-label="`左侧区域：${selectedKeys.has(row.task.key) ? '移出选择' : '加入选择'} ${taskDisplayLabel(row.task)}`"
                @pointerenter="queueActionHint($event, taskStateHint(row.task))"
                @pointerleave="clearActionHint"
                @focus="queueActionHint($event, taskStateHint(row.task))"
                @blur="clearActionHint"
                @click.stop="onTaskStateClick(row, $event)"
                data-quick-jump-target
                :data-quick-jump-label="`切换选择 ${taskDisplayLabel(row.task)}`"
              >
                <component :is="taskIcon(row.task)" :size="14" class="task-state-icon" aria-hidden="true" />
              </button>
              <div
                class="task-open"
                @click.stop="activateTaskCore(row.task, $event)"
              >
                <div class="task-copy">
                  <div class="task-title-line">
                    <span v-if="quickIndexLabel(row.key)" class="task-quick-index" aria-hidden="true">{{ quickIndexLabel(row.key) }}</span>
                    <button
                      type="button"
                      class="task-title-button"
                      :aria-label="`打开会话 ${taskDisplayLabel(row.task)}`"
                      @click.stop="activateTaskTitle(row.task, $event)"
                    >{{ taskDisplayLabel(row.task) }}</button>
                    <span v-if="row.task.pendingReply === true" class="task-pending-reply">待回复</span>
                  </div>
                  <div
                    class="task-meta-line"
                    @pointerenter="queueActionHint($event, taskMetaLine(row.task).detail)"
                    @pointerleave="clearActionHint"
                    @focusin="queueActionHint($event, taskMetaLine(row.task).detail)"
                    @focusout="clearActionHint"
                  >
                    <span class="task-provider-marker" :class="`provider-${row.marker.provider}`">{{ row.marker.label }}</span>
                    <button
                      type="button"
                      class="task-meta-button"
                      :aria-label="`聚焦会话 ${taskDisplayLabel(row.task)}，以接收会话快捷键`"
                      @click.stop="focusTaskMetadata(row.task)"
                    >{{ taskMetaLine(row.task).rest }}</button>
                  </div>
                </div>
                <div class="task-inline-actions" role="toolbar" :aria-label="`${taskDisplayLabel(row.task)} 会话操作`">
                <button
                  type="button"
                  class="inline-icon-button action-pin"
                    :data-pin-source="pinSourceValue(row)"
                    :aria-disabled="pinIsReadOnly(row)"
                    :aria-pressed="Boolean(row.task.pinSource)"
                    :aria-label="`${taskDisplayLabel(row.task)}，${pinSourceHint(row)}`"
                    data-quick-jump-target
                    :data-quick-jump-label="pinSourceHint(row)"
                    @pointerenter="queueActionHint($event, pinSourceHint(row))"
                  @pointerleave="clearActionHint"
                  @focus="queueActionHint($event, pinSourceHint(row))"
                  @blur="clearActionHint"
                  @click.stop="focusedKey = row.key; togglePin(row)"
                ><span class="action-pin-glyph" :class="{ 'is-pinned': pinGlyphPinned(row) }" :style="pinGlyphStyle(row)" aria-hidden="true"><Pin :size="13" /></span></button>
                <button
                  type="button"
                  class="inline-icon-button action-hide"
                    :aria-label="`${taskSecondaryActionHint(row.task)} ${taskDisplayLabel(row.task)}`"
                    data-quick-jump-target
                    :data-quick-jump-label="`${taskSecondaryActionHint(row.task)} ${taskDisplayLabel(row.task)}`"
                    :disabled="taskSecondaryActionDisabled(row.task)"
                    @pointerenter="queueActionHint($event, taskSecondaryActionHint(row.task))"
                  @pointerleave="clearActionHint"
                  @focus="queueActionHint($event, taskSecondaryActionHint(row.task))"
                  @blur="clearActionHint"
                  @click.stop="focusedKey = row.key; runTaskSecondaryAction(row.task)"
                >
                    <CirclePlay v-if="row.task.planReady && row.task.planPaused" :size="13" aria-hidden="true" />
                    <CircleStop v-else-if="row.task.planReady" :size="13" aria-hidden="true" />
                    <Eye v-else-if="row.task.isHidden" :size="13" aria-hidden="true" />
                    <EyeOff v-else :size="13" aria-hidden="true" />
                  </button>
                <button
                  type="button"
                  class="inline-icon-button action-archive"
                    :class="{ confirming: taskArchiveConfirming(row.task), archiving: taskArchiving(row.task) }"
                    :aria-label="taskArchiving(row.task) ? `正在归档 ${taskDisplayLabel(row.task)}` : taskArchiveConfirming(row.task) ? `确认归档 ${taskDisplayLabel(row.task)}` : `归档 ${taskDisplayLabel(row.task)}`"
                    data-confirm-slot
                    data-quick-jump-target
                    :data-quick-jump-label="`归档 ${taskDisplayLabel(row.task)}`"
                    :disabled="taskArchiving(row.task)"
                    :aria-disabled="!row.task.canArchive || taskArchiving(row.task)"
                    @pointerenter="queueActionHint($event, taskArchiving(row.task) ? '正在归档' : taskArchiveConfirming(row.task) ? '再次点击确认真实归档' : row.task.canArchive ? '真实归档会话' : taskArchiveBlockedReason(row.task))"
                  @pointerleave="clearActionHint"
                  @focus="queueActionHint($event, taskArchiving(row.task) ? '正在归档' : taskArchiveConfirming(row.task) ? '再次点击确认真实归档' : row.task.canArchive ? '真实归档会话' : taskArchiveBlockedReason(row.task))"
                  @blur="clearActionHint"
                  @click.stop="focusedKey = row.key; requestTaskArchive(row.task, $event)"
                >
                    <LoaderCircle v-if="taskArchiving(row.task)" :size="13" aria-hidden="true" />
                    <Check v-else-if="taskArchiveConfirming(row.task)" :size="13" aria-hidden="true" />
                    <Archive v-else :size="13" aria-hidden="true" />
                  </button>
                <button
                  v-if="row.task.companionCapabilities?.continueTask === true"
                  type="button"
                  class="inline-icon-button action-continue"
                  :aria-label="`继续任务 ${taskDisplayLabel(row.task)}`"
                  data-quick-jump-target
                  data-quick-jump-label="继续任务"
                  @pointerenter="queueActionHint($event, taskActionHint(row.task, 'continue-task'))"
                  @pointerleave="clearActionHint"
                  @focus="queueActionHint($event, taskActionHint(row.task, 'continue-task'))"
                  @blur="clearActionHint"
                  @click.stop="focusedKey = row.key; requestTaskContinue(row.task)"
                ><CirclePlay :size="13" aria-hidden="true" /></button>
                <button
                  type="button"
                  class="inline-icon-button action-create"
                    :aria-label="row.task.planReady ? `实施计划 ${taskDisplayLabel(row.task)}` : taskCanCreateInProject(row.task, taskProject(row.task)) ? `在 ${row.task.projectName} 新建会话` : taskProjectActionBlockedReason(row.task, taskProject(row.task))"
                    data-quick-jump-target
                    :data-quick-jump-label="row.task.planReady ? planActionBlockedReason(row.task, '执行') : taskCanCreateInProject(row.task, taskProject(row.task)) ? `在 ${row.task.projectName} 新建会话` : taskProjectActionBlockedReason(row.task, taskProject(row.task))"
                    :disabled="row.task.planReady ? row.task.companionCapabilities?.executePlan !== true : !taskCanCreateInProject(row.task, taskProject(row.task))"
                    @pointerenter="queueActionHint($event, row.task.planReady ? taskActionHint(row.task, 'execute-plan') : taskCanCreateInProject(row.task, taskProject(row.task)) ? '在所属项目新建会话' : taskProjectActionBlockedReason(row.task, taskProject(row.task)))"
                  @pointerleave="clearActionHint"
                  @focus="queueActionHint($event, row.task.planReady ? taskActionHint(row.task, 'execute-plan') : taskCanCreateInProject(row.task, taskProject(row.task)) ? '在所属项目新建会话' : taskProjectActionBlockedReason(row.task, taskProject(row.task)))"
                  @blur="clearActionHint"
                  @click.stop="focusedKey = row.key; row.task.planReady ? requestPlanExecute(row.task) : taskProject(row.task) && openComposer(taskProject(row.task)!)"
                ><CirclePlay v-if="row.task.planReady" :size="13" aria-hidden="true" /><Plus v-else :size="14" aria-hidden="true" /></button>
              </div>
            </div>
            </div>

            <div v-else-if="row.kind === 'empty-project'" class="float-project-empty">最近 {{ settings?.timeWindowDays || 30 }} 天无会话</div>
          </template>

            <div v-if="!renderRows.length" class="float-empty">
              <template v-if="conversations?.status === 'loading'">正在执行真实会话预检</template>
              <template v-else-if="conversations?.status === 'error'">预检失败 · {{ conversations.errorMessage || '请刷新后重试' }}</template>
              <template v-else-if="searchText">当前页签没有匹配结果</template>
              <template v-else>当前页签没有未归档会话</template>
            </div>
          </div>

          <div v-if="selectedKeys.size" class="float-selection-mode-bar" role="status" aria-live="polite">
            <strong>选择模式</strong>
            <span>已选 {{ selectedKeys.size }} 项</span>
            <kbd>Esc 退出</kbd>
          </div>

          <div v-if="showBatchToolbar" class="float-batch-toolbar" :class="batchPlacement" role="toolbar" :aria-label="`已选择 ${selectedTasks.length} 个任务的批量操作`">
            <strong>已选 {{ selectedTasks.length }}</strong>
            <button type="button" class="danger" :class="{ confirming: pendingConfirm?.id?.startsWith('archive:') }" aria-label="归档当前多选任务；仅归档通过真实状态核验的任务" data-confirm-slot data-quick-jump-target @click.stop="requestTaskArchive(undefined, $event)"><Check v-if="pendingConfirm?.id?.startsWith('archive:')" :size="15" aria-hidden="true" /><Archive v-else :size="15" aria-hidden="true" /></button>
            <button type="button" aria-label="打开当前多选的完整操作；快捷键 Ctrl+右箭头" data-quick-jump-target @click.stop="openBatchDrawer"><Ellipsis :size="16" aria-hidden="true" /></button>
            <button type="button" aria-label="清空当前多选" data-quick-jump-target @click.stop="clearSelection"><X :size="15" aria-hidden="true" /></button>
          </div>
        </div>

      </section>

      <aside
        v-if="panel"
        ref="panelLayer"
        tabindex="-1"
        class="float-side-panel"
        :class="panel.mode"
        :aria-label="panel.mode === 'detail' ? '当前项详情' : '批量与完整操作'"
      >
        <header>
          <strong>{{ panel.mode === 'detail' ? '详情' : drawerIsBatch ? `多选操作 · ${selectedTasks.length} 项` : '单项完整操作' }}</strong>
          <button v-if="panel.mode === 'detail'" type="button" aria-label="返回更多操作" data-quick-jump-target @click="returnToDrawer"><ArrowLeft :size="14" aria-hidden="true" /><span>返回更多操作</span></button>
          <button v-else type="button" aria-label="关闭" data-quick-jump-target @click="closePanel"><X :size="14" aria-hidden="true" /></button>
        </header>
        <template v-if="panel.mode === 'detail'">
          <dl v-if="panel.item.kind === 'task'">
            <div>
              <dt>标题</dt>
              <dd>
                {{ taskDisplayLabel(panel.item.task) }}
                <span
                  v-if="taskTooltip(panel.item.task) !== taskDisplayLabel(panel.item.task)"
                  class="codex-tip"
                  role="button"
                  tabindex="0"
                  aria-label="查看完整标题"
                  @pointerenter="queueActionHint($event, taskTooltip(panel.item.task))"
                  @pointerleave="clearActionHint"
                  @focus="queueActionHint($event, taskTooltip(panel.item.task))"
                  @blur="clearActionHint"
                >i</span>
              </dd>
            </div>
            <div v-if="panel.item.task.alias"><dt>原名</dt><dd>{{ taskTooltip(panel.item.task) }}</dd></div>
            <div><dt>项目</dt><dd>{{ panel.item.task.projectName }}</dd></div><div><dt>状态</dt><dd>{{ taskStateLabel(panel.item.task) }}</dd></div>
            <div><dt>最后提问</dt><dd>{{ formatTaskDateTime(panel.item.task.lastQuestionAt) }}（{{ formatTaskTime(panel.item.task.lastQuestionAt) }}）</dd></div>
          </dl>
          <dl v-else><div><dt>项目</dt><dd>{{ panel.item.project.name }}</dd></div><div v-if="panel.item.project.alias"><dt>原名</dt><dd>{{ panel.item.project.originalName }}</dd></div><div><dt>窗口内任务</dt><dd>{{ panel.item.project.tasks.length }}</dd></div><div><dt>顺序</dt><dd>{{ panel.item.project.nativePinned ? 'Codex 原生置顶' : 'Codex 原生项目顺序' }}</dd></div></dl>
        </template>
        <div v-else class="float-drawer-actions">
          <button
            v-for="(item, index) in drawerActions"
            :key="item.id"
            type="button"
            :class="{ danger: item.danger, active: drawerActiveIndex === index }"
            :disabled="item.disabled"
            :aria-label="item.disabled && item.disabledReason ? `${item.label}，${item.disabledReason}` : item.label"
            :data-drawer-index="index"
            :data-drawer-action-id="item.id"
            data-quick-jump-target
            @focus="drawerActiveIndex = index"
            @click="executeDrawerAction(index, $event)"
          ><kbd>c-{{ index + 1 }}</kbd><span>{{ item.label }}</span><small v-if="item.disabledReason && item.disabled">{{ item.disabledReason }}</small></button>
        </div>
      </aside>

      <aside
        v-if="shiftPreview"
        class="float-shift-preview"
        :style="{ left: `${shiftPreview.left}px`, top: `${shiftPreview.top}px` }"
        role="status"
        aria-live="polite"
        aria-label="会话详情预览"
        @wheel.stop
      >
        <header><kbd>Shift</kbd><strong>{{ taskDisplayLabel(shiftPreview.task) }}</strong></header>
        <dl>
          <div v-if="shiftPreview.task.alias"><dt>原名</dt><dd>{{ shiftPreview.task.originalName }}</dd></div>
          <div><dt>项目</dt><dd>{{ shiftPreview.task.projectName }}</dd></div>
          <div><dt>状态</dt><dd>{{ taskStateLabel(shiftPreview.task) }}</dd></div>
          <div><dt>活动标记</dt><dd>{{ taskActiveFlagsLabel(shiftPreview.task) }}</dd></div>
          <div><dt>创建时间</dt><dd>{{ formatTaskDateTime(shiftPreview.task.createdAt) }}</dd></div>
          <div><dt>首次提问</dt><dd>{{ formatTaskDateTime(shiftPreview.task.firstPromptAt) }}</dd></div>
          <div><dt>最近提问</dt><dd>{{ formatTaskDateTime(shiftPreview.task.lastQuestionAt) }}</dd></div>
          <div><dt>完成时间</dt><dd>{{ formatTaskDateTime(shiftPreview.task.lastTurnCompletedAt) }}</dd></div>
          <div><dt>耗时</dt><dd>{{ formatTaskDuration(shiftPreview.task.lastTurnDurationMs) }}</dd></div>
          <div><dt>来源</dt><dd>{{ taskSourceLabel(shiftPreview.task) }}</dd></div>
          <div><dt>本地状态</dt><dd>{{ [shiftPreview.task.isHidden ? '隐藏' : '', shiftPreview.task.pinSource ? '置顶' : ''].filter(Boolean).join('、') || '普通' }}</dd></div>
          <div><dt>归档</dt><dd>{{ shiftPreview.task.canArchive ? '当前可归档' : '当前不可归档' }}</dd></div>
        </dl>
      </aside>

      <div v-if="composer" class="float-composer-layer" @pointerdown.stop @click.stop>
        <section
          ref="composerDialog"
          class="float-composer-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="codex-composer-title"
          aria-describedby="codex-composer-model-reason"
        >
          <header>
            <span class="composer-project-info">
              <small>目标项目</small>
              <strong id="codex-composer-title">{{ composer.target.projectName }}</strong>
              <small class="composer-project-switch-hint">按 F 重新选择项目</small>
            </span>
            <button type="button" class="composer-project-switch" :disabled="composer.submitting" @click="openComposerProjectPicker">重选项目</button>
            <button type="button" aria-label="取消新建会话" :disabled="composer.submitting" @click="cancelComposer"><X :size="16" aria-hidden="true" /></button>
          </header>

          <div v-if="composer.projectPickerOpen" class="composer-project-picker" role="listbox" aria-label="新建会话目标项目">
            <button
              v-for="(option, index) in composer.projectPickerOptions"
              :key="option.key"
              type="button"
              role="option"
              :aria-selected="composer.projectPickerIndex === index"
              :aria-disabled="option.disabled"
              :disabled="option.disabled"
              :class="{ active: composer.projectPickerIndex === index }"
              :data-composer-project-index="index"
              @pointerenter="queueActionHint($event, option.disabledReason || option.label)"
              @pointerleave="clearActionHint"
              @focus="queueActionHint($event, option.disabledReason || option.label)"
              @blur="clearActionHint"
              @click.stop="selectComposerProject(index)"
            >
              <span>{{ option.label }}</span>
              <small v-if="option.disabledReason">{{ option.disabledReason }}</small>
            </button>
          </div>

          <label class="composer-model-field">
            <span>本次模型</span>
            <select ref="composerModelSelect" :value="composer.model.modelId" data-input-role="codex-composer" :disabled="composer.submitting" @change="onComposerModelChange">
              <option v-if="composer.model.status !== 'ready'" value="">请选择可用模型</option>
              <option v-for="model in composerModels" :key="model.id" :value="model.id">{{ model.displayName }} · {{ model.id }}</option>
            </select>
          </label>
          <div class="composer-model-card" :class="composer.model.family">
            <b v-if="composer.model.family === 'spark'" aria-hidden="true">S</b>
            <span>
              <strong>{{ composer.model.modelName || '尚未选择模型' }}</strong>
              <code>{{ composer.model.modelId || 'model-required' }}</code>
            </span>
            <em v-if="composer.model.quota">{{ composer.model.quotaLabel }} · {{ composer.model.quota.remainingPercent }}%</em>
            <em v-else>{{ composer.model.quotaLabel }}</em>
          </div>
          <p id="codex-composer-model-reason" class="composer-model-reason">{{ codexModelReasonLabel(composer.model) }}</p>
          <p v-if="composer.staleConfirmation" class="composer-stale">额度、目录或项目指纹已变化；模型说明已刷新，请核对后再次提交。</p>

          <label class="composer-prompt-field">
            <span>首轮提示词 <small>支持系统听写；Enter 换行，Ctrl/Cmd+Enter 发送</small></span>
            <textarea
              ref="composerTextarea"
              v-model="composer.prompt"
              data-input-role="codex-composer"
              rows="5"
              maxlength="32000"
              spellcheck="true"
              placeholder="说出或输入你希望 Codex 开始处理的内容…"
              :disabled="composer.submitting"
              @paste="onComposerPaste"
            />
          </label>

          <section
            class="composer-image-field"
            :class="{ attached: composer.image }"
            aria-label="参考图片"
            @dragenter.prevent
            @dragover.prevent
            @drop="onComposerImageDrop"
          >
            <input ref="composerImageInput" type="file" accept="image/png,image/jpeg,image/webp" :disabled="composer.submitting" @change="onComposerImageChange" />
            <template v-if="composer.image">
              <img :src="composer.image.previewUrl" alt="待手动粘贴到 Codex 的参考图片预览" />
              <span><strong>{{ composer.image.file.name || '剪贴板图片' }}</strong><small>将打开空白 Codex 会话；文字会复制到剪贴板，请手动粘贴此图并选择模型。</small></span>
              <button type="button" :disabled="composer.submitting" aria-label="移除参考图片" @click="clearComposerImage()"><Trash2 :size="14" aria-hidden="true" /></button>
            </template>
            <template v-else>
              <Upload :size="15" aria-hidden="true" />
              <span><strong>添加参考图片</strong><small>选择、拖放或在提示词框粘贴 PNG / JPEG / WebP（最大 20MB）</small></span>
            </template>
          </section>
          <p v-if="composer.image" class="composer-stale"><Clipboard :size="12" aria-hidden="true" /> 当前 App Server 未声明图片输入能力：不会创建空线程；将复制文字并打开 Codex 空白会话。</p>

          <div v-if="composer.error" class="composer-error" role="alert" aria-live="assertive">
            <strong>{{ composer.error }}</strong>
            <small v-if="composer.errorCode">错误代码：{{ composer.errorCode }}</small>
          </div>

          <footer>
            <button type="button" class="composer-secondary" :disabled="composer.submitting" @click="cancelComposer">取消</button>
            <button v-if="composer.manualOnly" type="button" class="composer-secondary" :disabled="composer.submitting" @click="openBlankFromComposer">打开 Codex 空白页</button>
            <button v-if="composer.reopenAlias" type="button" class="composer-primary" :disabled="composer.submitting" @click="retryOpenComposerThread">重试打开</button>
            <button v-if="!composerHasContent" type="button" class="composer-secondary" :disabled="composer.submitting || !composer.retryAllowed" @click="submitComposer('create-empty')">仅创建空会话</button>
            <button type="button" class="composer-primary" :disabled="composer.submitting || !composer.retryAllowed || !composerHasContent" @click="submitComposer('send-and-open')">{{ composer.submitting ? '正在创建…' : composer.image ? '打开 Codex 并复制文字' : '发送并打开' }}</button>
          </footer>
        </section>
      </div>

      <QuickJumpLayer v-if="quickJump.open" :targets="quickJump.targets" :active-target-id="quickJump.activeTargetId" />

      <span class="sr-only" role="status" aria-live="polite">{{ liveMessage }}</span>
      <button
        v-if="floatState.resizeCorner"
        type="button"
        class="float-resize-handle"
        :class="`corner-${floatState.resizeCorner}`"
        aria-label="调整展开面板尺寸"
        @pointerdown.stop="onResizePointerDown($event, floatState.resizeCorner)"
        @pointermove.stop="onResizePointerMove"
        @pointerup.stop="onResizePointerUp"
        @pointercancel.stop="onResizePointerCancel"
      />
    </FloatSurface>

    <OperationTooltipLayer ref="tooltipLayer" :automatic="false" scope-selector=".codex-float-root" />
  </main>
</template>

<style scoped>
.task-quick-index,
:deep(.status-quick-index) {
  width: auto;
  padding-inline: 2px;
  white-space: nowrap;
}

.float-runtime-reload {
  position: absolute;
  inset: 0;
  z-index: 200;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 12px;
  color: #fff4e8;
  background: color-mix(in srgb, #7f1d1d 92%, transparent);
  border: 1px solid #fb923c;
  border-radius: inherit;
  text-align: center;
  font-size: 12px;
  line-height: 1.35;
}

.float-runtime-reload strong {
  font-size: 13px;
}
</style>
