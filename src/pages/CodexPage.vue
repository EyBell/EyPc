<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  BellRing,
  Check,
  Eye,
  EyeOff,
  Activity,
  HeartPulse,
  Keyboard,
  LoaderCircle,
  Network,
  Package,
  Pin,
  RefreshCw,
  Wifi,
  SlidersHorizontal
} from '@lucide/vue'
import CodexStyleSwitch from '../components/CodexStyleSwitch.vue'
import CodexAppearanceStudio from '../components/CodexAppearanceStudio.vue'
import CodexWaterBall from '../components/CodexWaterBall.vue'
import CompanionQuotaResetRow from '../components/CompanionQuotaResetRow.vue'
import DialogShell from '../components/DialogShell.vue'
import { CodexAppearanceSession } from '../domain/codexAppearanceSession'
import { blockHandledShortcutEvent, consumeLocalShortcut } from '../runtime/keyboardEvent'
import {
  CODEX_THEME_PRESETS,
  codexThemeCssVars,
  matchCodexThemePreset,
  quotaStatusColor,
  resolveCodexExpandedCardTheme
} from '../domain/codexAppearance'
import { buildCodexCompactPresentation, codexBadgeText } from '../domain/codexPresentation'
import { codexConnectionStatusLabel } from '../domain/codexEnvironmentPresentation'
import { buildCompanionPresentationSlice, companionResetButtons, resolveCompanionQuotaSurface } from '../domain/companionPresentation'
import {
  CODEX_MAX_DYNAMIC_TASK_WINDOW_HOURS,
  CODEX_MAX_QUOTA_REFRESH_SECONDS,
  CODEX_MIN_DYNAMIC_TASK_WINDOW_HOURS,
  CODEX_MIN_QUOTA_REFRESH_SECONDS
} from '../domain/codex'
import type {
  CodexColorSettings,
  CodexCompactField,
  CodexDisplayStyle,
  CodexExpandedCardAppearanceSettings,
  CodexSettings,
  CodexSavedThemePreset,
  CodexWaterAppearanceSettings } from '../domain/codex'
import type { RuntimeDiagnosticsLevel } from '../domain/types'
import { formatShortcutLabel } from '../domain/shortcuts'
import type { CodexRuntimeView } from '../runtime/codexController'

const props = defineProps<{ snapshot: CodexRuntimeView }>()
const emit = defineEmits<{ dispatch: [actionId: string, args?: Record<string, unknown>] }>()
const codexPageRoot = ref<HTMLElement | null>(null)
let renderedTaskRevision = 0

type MainTaskPresentation = 'visible' | 'hidden' | 'not-in-viewport' | 'not-displayed' | 'empty'
type MainBadgeKey = 'active' | 'input' | 'unread'
type MainBadgeCounts = Partial<Record<MainBadgeKey, number>>
type MainTaskObservation = { presentation: MainTaskPresentation; activeCount?: number; countStatus?: 'mismatch'; counts?: MainBadgeCounts }
const MAIN_BADGE_KEYS = ['active', 'input', 'unread'] as const
let visibleReceipt = ''
let visibleFrame = 0
function intersectsViewport(rect: DOMRect, boundary?: DOMRect) {
  const viewport = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
  return rect.width > 0 && rect.height > 0
    && rect.bottom > viewport.top && rect.top < viewport.bottom
    && rect.right > viewport.left && rect.left < viewport.right
    && (!boundary || rect.bottom > boundary.top && rect.top < boundary.bottom && rect.right > boundary.left && rect.left < boundary.right)
}
function mainTaskObservation(measureViewport: boolean): MainTaskObservation | null {
  const element = codexPageRoot.value
  const revision = props.snapshot.taskSnapshot.packageRevision
  if (!element?.isConnected || !revision || props.snapshot.runtimeIdentity?.status !== 'host-loaded'
    || Number(element.dataset.companionPackageRevision) !== revision) return null
  if (!props.snapshot.taskSnapshot.tasks.length) return { presentation: 'empty' }
  if (document.visibilityState === 'hidden') return { presentation: 'hidden' }
  const tasksDisplayed = props.snapshot.settings.conversationInboxEnabled
    && props.snapshot.settings.compactFields.includes('tasks')
    && activeConfigTab.value === 'water'
    && appearanceMode.value === 'water'
  if (!tasksDisplayed) return { presentation: 'not-displayed' }
  if (!measureViewport) return null
  const preview = element.querySelector<HTMLElement>('.appearance-studio .appearance-complete')
  const previewRect = preview?.getBoundingClientRect()
  if (!preview || !previewRect || !intersectsViewport(previewRect, element.getBoundingClientRect())) return { presentation: 'not-in-viewport' }
  const counts: MainBadgeCounts = {}
  let invalid = false
  for (const key of MAIN_BADGE_KEYS) {
    const counter = element.querySelector<HTMLElement>(`.appearance-studio .appearance-counter.${key}`)
    if (!counter) {
      counts[key] = 0
      continue
    }
    if (!intersectsViewport(counter.getBoundingClientRect(), previewRect)) {
      if (key === 'active') return { presentation: 'not-in-viewport' }
      continue
    }
    const text = counter.textContent?.trim() || ''
    if (!/^\d+$/.test(text)) {
      invalid = true
      continue
    }
    counts[key] = Number(text)
  }
  const activeCount = counts.active
  return {
    presentation: 'visible',
    ...(invalid ? { countStatus: 'mismatch' as const } : {}),
    ...(activeCount === undefined ? {} : { activeCount }),
    ...(Object.keys(counts).length ? { counts } : {})
  }
}
function acknowledgeTaskPresentation(observed: MainTaskObservation | null) {
  if (!observed) return
  const revision = props.snapshot.taskSnapshot.packageRevision
  const countMark = MAIN_BADGE_KEYS.map((key) => observed.counts?.[key] ?? '').join(',')
  const receipt = `${revision}:${observed.presentation}:${observed.countStatus ?? ''}:${observed.activeCount ?? ''}:${countMark}`
  if (receipt === visibleReceipt) return
  const accepted = window.eypcPlatform?.companionKernel?.acknowledge({
    consumer: 'main-visible',
    revision,
    sampledAt: Date.now(),
    presentation: observed.presentation,
    ...(observed.countStatus ? { countStatus: observed.countStatus } : {}),
    ...(observed.activeCount === undefined ? {} : { activeCount: observed.activeCount }),
    ...(observed.counts ? { counts: observed.counts } : {})
  })
  if (accepted) visibleReceipt = receipt
}
function scheduleVisibleTaskPackage() {
  cancelAnimationFrame(visibleFrame)
  const presentation = mainTaskObservation(false)
  if (presentation) {
    acknowledgeTaskPresentation(presentation)
    return
  }
  visibleFrame = requestAnimationFrame(() => {
    visibleFrame = requestAnimationFrame(() => acknowledgeTaskPresentation(mainTaskObservation(true)))
  })
}
function acknowledgeRenderedTaskPackage() {
  const revision = props.snapshot.taskSnapshot.packageRevision
  const element = codexPageRoot.value
  if (revision <= renderedTaskRevision || props.snapshot.runtimeIdentity?.status !== 'host-loaded'
    || document.visibilityState === 'hidden' || !element?.isConnected
    || Number(element.dataset.companionPackageRevision) !== revision) return
  if (window.eypcPlatform?.companionKernel?.acknowledge({ consumer: 'main-render', revision, sampledAt: Date.now() })) {
    renderedTaskRevision = revision
  }
}

watch([codexPageRoot, () => props.snapshot.taskSnapshot.packageRevision], acknowledgeRenderedTaskPackage, { flush: 'post' })
onMounted(() => {
  document.addEventListener('visibilitychange', acknowledgeRenderedTaskPackage)
  document.addEventListener('visibilitychange', scheduleVisibleTaskPackage)
  window.addEventListener('resize', scheduleVisibleTaskPackage)
  window.addEventListener('scroll', scheduleVisibleTaskPackage, true)
})
onBeforeUnmount(() => {
  cancelAnimationFrame(visibleFrame)
  document.removeEventListener('visibilitychange', acknowledgeRenderedTaskPackage)
  document.removeEventListener('visibilitychange', scheduleVisibleTaskPackage)
  window.removeEventListener('resize', scheduleVisibleTaskPackage)
  window.removeEventListener('scroll', scheduleVisibleTaskPackage, true)
})
const themePresetError = ref('')
const THEME_PRESET_BUILTIN_PREFIX = 'builtin:'
const THEME_PRESET_SAVED_PREFIX = 'saved:'
const THEME_PRESET_CUSTOM = 'custom'
const MAX_SAVED_THEME_PRESETS = 20
const THEME_PRESET_CURRENT = 'preference'
const visibleThemePresets = CODEX_THEME_PRESETS.filter(preset => ['graphite', 'amber-mist', 'jade-pulse', 'ice-prism'].includes(preset.id))
function captureCurrentPreference() {
  const settings = props.snapshot.settings
  return { colors: { ...settings.colors }, waterAppearance: cloneWaterAppearance(settings.waterAppearance), expandedCardAppearance: cloneExpandedCardAppearance(settings.expandedCardAppearance), counterColors: { ...settings.counterColors }, magpieQuotaGridCursorPrimaryLabel: settings.magpieQuotaGridCursorPrimaryLabel, magpieQuotaGridCursorSecondaryLabel: settings.magpieQuotaGridCursorSecondaryLabel }
}
const currentPreference = ref(captureCurrentPreference())
const editingThemeId = ref<string | null>(null)
const themeChoiceLocked = ref(false)

type CodexConfigTabId = 'shortcuts' | 'tasks' | 'water' | 'card' | 'runtime'

const configTabs: Array<{ id: CodexConfigTabId; label: string }> = [
  { id: 'shortcuts', label: '快捷方式' },
  { id: 'tasks', label: '任务' },
  { id: 'water', label: '外观' },
  { id: 'runtime', label: '运行' }
]
const activeConfigTab = ref<CodexConfigTabId>('shortcuts')
const appearanceMode = ref<'water' | 'card'>('water')
watch([
  codexPageRoot,
  activeConfigTab,
  appearanceMode,
  () => props.snapshot.taskSnapshot.packageRevision,
  () => props.snapshot.taskSnapshot.tasks.length,
  () => props.snapshot.taskState.dynamic.compactCounts.active,
  () => props.snapshot.settings.conversationInboxEnabled,
  () => props.snapshot.settings.compactFields.join(',')
], scheduleVisibleTaskPackage, { flush: 'post' })
const APPEARANCE_ADVANCED_STORAGE_KEY = 'eypc.codex.appearance-advanced-open'
function readAppearanceAdvancedOpen() {
  try { return localStorage.getItem(APPEARANCE_ADVANCED_STORAGE_KEY) === '1' } catch { return false }
}
const appearanceAdvancedOpen = ref(readAppearanceAdvancedOpen())
const themeNamingAction = ref<'save' | 'saveAs' | 'rename' | null>(null)
const themeNamingInitial = ref('')
const themeMenuOpen = ref(false)
const themeMenuPinned = ref(false)
const themeNameInput = ref<HTMLInputElement | null>(null)
const themeActionTrigger = ref<HTMLButtonElement | null>(null)
const themeActionRoot = ref<HTMLElement | null>(null)
const themeSelect = ref<HTMLSelectElement | null>(null)
const appearanceStudio = ref<{ clearSelection: () => void } | null>(null)
const selectedAppearancePart = ref('')
const appearanceSession = new CodexAppearanceSession()
const appearanceDirty = ref(false)
const appearanceGuard = ref<'name' | 'exit' | 'switch' | null>(null)
const pendingThemeOption = ref<string | null>(null)
const afterThemeSave = ref<'exit' | 'switch' | null>(null)
let themeMenuCloseTimer: ReturnType<typeof setTimeout> | null = null
watch(activeConfigTab, (current, previous) => {
  if (current === 'water' && previous !== 'water' && !appearanceDirty.value) currentPreference.value = captureCurrentPreference()
})
watch(appearanceAdvancedOpen, (open) => {
  try { localStorage.setItem(APPEARANCE_ADVANCED_STORAGE_KEY, open ? '1' : '0') } catch {}
})

interface CodexHotkeyRow {
  title: string
  summary: string
  configureAction: string
  bindLabel: string
  runAction?: string
  runLabel?: string
  runShortcutLabel?: string
}

const hotkeyRows: CodexHotkeyRow[] = [
  { title: '悬浮球开关', summary: '显示或隐藏悬浮球', configureAction: 'codex.float.toggle.hotkey.configure', bindLabel: '切换 Codex 悬浮球' },
  { title: '直接展开卡片', summary: '展开并聚焦会话列表', configureAction: 'codex.hotkey.configure', bindLabel: '直接展开 Codex 卡片', runAction: 'codex.float.activate', runLabel: '立即展开', runShortcutLabel: formatShortcutLabel('Ctrl+Alt+Enter') },
  { title: '快速任务查看', summary: '展开动态列表并编号筛选', configureAction: 'codex.quick.hotkey.configure', bindLabel: '快速任务查看', runAction: 'codex.quick.activate', runLabel: '立即进入', runShortcutLabel: formatShortcutLabel('Ctrl+Alt+K') },
  { title: '待输入任务', summary: '最新优先，循环打开；新增待输入后重新开始', configureAction: 'codex.input.hotkey.configure', bindLabel: '打开 Codex 待输入任务' },
  { title: '已完成未读任务', summary: '最新优先，连续打开已完成未读', configureAction: 'codex.completed-unread.hotkey.configure', bindLabel: '依次打开 Codex 已完成未读任务' },
  { title: '上一个 Codex 任务', summary: '循环到上一个可切换任务', configureAction: 'codex.task.previous.hotkey.configure', bindLabel: '上一个 Codex 任务' },
  { title: '下一个 Codex 任务', summary: '循环到下一个可切换任务', configureAction: 'codex.task.next.hotkey.configure', bindLabel: '下一个 Codex 任务' },
  { title: '归档当前任务', summary: '对当前任务走归档确认', configureAction: 'codex.archive.hotkey.configure', bindLabel: '归档当前 Companion 任务' },
  { title: 'Action 执行工作台', summary: '打开独立 Action 工作台', configureAction: 'codex.actionRunner.hotkey.configure', bindLabel: '打开 Action 执行工作台' },
  ...Array.from({ length: 5 }, (_, index) => {
    const slot = index + 1
    return {
      title: `Action 槽 ${slot}`,
      summary: 'EyPc 等价执行，优先默认项目',
      configureAction: `codex.action.run.${slot}.hotkey.configure`,
      bindLabel: `Codex Action 槽 ${slot}`
    }
  })
]

function configureRuntimeDiagnostics(input: { enabled?: boolean; level?: RuntimeDiagnosticsLevel }) {
  const settings = props.snapshot.runtimeDiagnostics?.settings
  if (!settings) return
  emit('dispatch', 'runtime.logs.configure', {
    enabled: input.enabled ?? settings.enabled,
    level: input.level ?? settings.level
  })
}

function configTabButtonId(id: CodexConfigTabId): string {
  return `codex-config-tab-${id}`
}

function configPanelId(id: CodexConfigTabId): string {
  return `codex-config-panel-${id}`
}

function onConfigTabKeydown(event: KeyboardEvent, currentIndex: number) {
  if (!consumeLocalShortcut(event, 'ArrowRight', 'ArrowLeft', 'Home', 'End')) return
  let nextIndex = currentIndex
  if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % configTabs.length
  else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + configTabs.length) % configTabs.length
  else if (event.key === 'Home') nextIndex = 0
  else if (event.key === 'End') nextIndex = configTabs.length - 1
  else return

  activeConfigTab.value = configTabs[nextIndex].id
  const tabButtons = (event.currentTarget as HTMLButtonElement)
    .closest('[role="tablist"]')
    ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
  tabButtons?.[nextIndex]?.focus()
}

function cloneWaterAppearance(value: CodexWaterAppearanceSettings): CodexWaterAppearanceSettings {
  return { inner: { ...value.inner }, outer: { ...value.outer } }
}

function cloneExpandedCardAppearance(value: CodexExpandedCardAppearanceSettings): CodexExpandedCardAppearanceSettings {
  return { ...value }
}

const waterDraft = ref<CodexWaterAppearanceSettings>(cloneWaterAppearance(props.snapshot.settings.waterAppearance))
const savedThemeName = ref('')
const savedThemeOption = ref(THEME_PRESET_CUSTOM)
const displayedThemePresets = computed(() => {
  const selectedId = savedThemeOption.value.startsWith(THEME_PRESET_BUILTIN_PREFIX)
    ? savedThemeOption.value.slice(THEME_PRESET_BUILTIN_PREFIX.length) : ''
  return CODEX_THEME_PRESETS.filter(preset => visibleThemePresets.includes(preset) || preset.id === selectedId)
})
const taskState = computed(() => props.snapshot.taskState)
const waterPreviewProjection = computed(() => taskState.value.dynamic)

const waterPreview = computed(() => buildCodexCompactPresentation({
  quota: props.snapshot.quota,
  compactFields: props.snapshot.settings.compactFields,
  conversationInboxEnabled: props.snapshot.settings.conversationInboxEnabled,
  taskCounts: waterPreviewProjection.value.compactCounts
}))

/**
 * The configuration preview and the desktop float must render one component off
 * one projection. Without feeding the same companion slice in, the float would
 * show a centre reading the preview never shows, and the preview would drift
 * from runtime.
 */
const previewQuotaSurface = computed(() => resolveCompanionQuotaSurface(buildCompanionPresentationSlice(props.snapshot), {
  primary: waterPreview.value.primary,
  secondary: waterPreview.value.secondary,
  quota: props.snapshot.quota,
  quotaAccount: props.snapshot.quotaAccount
}))
const companionPreview = computed(() => previewQuotaSurface.value.presentation)
const previewResetItems = computed(() => companionResetButtons(previewQuotaSurface.value.result.resets))
const emptyHint = ''

const waterPreviewStyle = computed<Record<string, string>>(() => {
  const { inner, outer } = waterDraft.value
  const colors = props.snapshot.settings.colors
  const ringPercent = companionPreview.value.ringVisible
    ? companionPreview.value.ringPercent ?? 0
    : 0
  return {
    '--appearance-water-base': colors.water,
    '--appearance-water-fill-color-a': inner.fillColorA,
    '--appearance-ring-progress': outer.colorMode === 'custom' ? outer.progressColor : quotaStatusColor(ringPercent, colors),
    '--appearance-water-reading': inner.percentColor,
    '--codex-counter-input': props.snapshot.settings.counterColors.input,
    '--codex-counter-active': props.snapshot.settings.counterColors.active,
    '--codex-counter-unread': props.snapshot.settings.counterColors.unread
  }
})

const waterPreviewCounters = computed(() => waterPreview.value.taskCounts)

const cardPreviewStyle = computed<Record<string, string>>(() => {
  const primaryPercent = waterPreview.value.primary?.bucket.remainingPercent ?? 100
  return codexThemeCssVars(resolveCodexExpandedCardTheme(props.snapshot.settings.colors, props.snapshot.settings.expandedCardAppearance, primaryPercent))
})

const compactOptions: Array<{ id: CodexCompactField; label: string }> = [
  { id: 'tasks', label: '任务数字' }
]
function matchesThemePreset(
  theme: Pick<CodexSavedThemePreset, 'colors' | 'waterAppearance' | 'expandedCardAppearance'> & Partial<Pick<CodexSavedThemePreset, 'counterColors' | 'magpieQuotaGridCursorPrimaryLabel' | 'magpieQuotaGridCursorSecondaryLabel'>>,
  colors: CodexColorSettings,
  waterAppearance: CodexWaterAppearanceSettings,
  expandedCardAppearance: CodexExpandedCardAppearanceSettings,
  counterColors: CodexSettings['counterColors'],
  labels: Pick<CodexSettings, 'magpieQuotaGridCursorPrimaryLabel' | 'magpieQuotaGridCursorSecondaryLabel'>
) {
  return (!theme.counterColors || JSON.stringify(theme.counterColors) === JSON.stringify(counterColors))
    && (!theme.magpieQuotaGridCursorPrimaryLabel || theme.magpieQuotaGridCursorPrimaryLabel === labels.magpieQuotaGridCursorPrimaryLabel)
    && (!theme.magpieQuotaGridCursorSecondaryLabel || theme.magpieQuotaGridCursorSecondaryLabel === labels.magpieQuotaGridCursorSecondaryLabel)
    && JSON.stringify(theme.colors) === JSON.stringify(colors)
    && JSON.stringify(theme.waterAppearance) === JSON.stringify(waterAppearance)
    && JSON.stringify(theme.expandedCardAppearance) === JSON.stringify(expandedCardAppearance)
}

const activeThemeOption = computed(() => {
  const colors = props.snapshot.settings.colors
  const waterAppearance = props.snapshot.settings.waterAppearance
  const expandedCardAppearance = props.snapshot.settings.expandedCardAppearance
  const savedId = props.snapshot.settings.savedThemePresets.find((item) => matchesThemePreset(item, colors, waterAppearance, expandedCardAppearance, props.snapshot.settings.counterColors, props.snapshot.settings))?.id
  if (savedId) return `${THEME_PRESET_SAVED_PREFIX}${savedId}`
  const builtinId = matchCodexThemePreset(colors, waterAppearance, expandedCardAppearance)
  return builtinId ? `${THEME_PRESET_BUILTIN_PREFIX}${builtinId}` : THEME_PRESET_CUSTOM
})
watch(() => props.snapshot.settings.waterAppearance, (value) => {
  waterDraft.value = cloneWaterAppearance(value)
}, { deep: true })
watch([() => props.snapshot.settings.colors, () => props.snapshot.settings.counterColors, () => props.snapshot.settings.waterAppearance, () => props.snapshot.settings.expandedCardAppearance, () => props.snapshot.settings.magpieQuotaGridCursorPrimaryLabel, () => props.snapshot.settings.magpieQuotaGridCursorSecondaryLabel, () => props.snapshot.settings.savedThemePresets], () => {
  const previousOption = savedThemeOption.value
  savedThemeOption.value = activeThemeOption.value
  const activeSavedId = activeThemeOption.value.startsWith(THEME_PRESET_SAVED_PREFIX)
    ? activeThemeOption.value.slice(THEME_PRESET_SAVED_PREFIX.length)
    : null
  if (!themeChoiceLocked.value) editingThemeId.value = activeSavedId
  const match = editingThemeId.value ? props.snapshot.settings.savedThemePresets.find((entry) => entry.id === editingThemeId.value) : null
  if (match) savedThemeOption.value = `${THEME_PRESET_SAVED_PREFIX}${match.id}`
  else if (themeChoiceLocked.value) savedThemeOption.value = previousOption
  else savedThemeOption.value = activeThemeOption.value
  if (!themeNamingAction.value && (!savedThemeName.value || match)) savedThemeName.value = match?.name || ''
}, { deep: true, immediate: true })
const selectedThemeModified = computed(() => {
  const value = savedThemeOption.value
  const reference = value.startsWith(THEME_PRESET_SAVED_PREFIX)
    ? props.snapshot.settings.savedThemePresets.find(item => item.id === value.slice(THEME_PRESET_SAVED_PREFIX.length))
    : value.startsWith(THEME_PRESET_BUILTIN_PREFIX)
      ? CODEX_THEME_PRESETS.find(item => item.id === value.slice(THEME_PRESET_BUILTIN_PREFIX.length))
      : currentPreference.value
  if (!reference) return appearanceDirty.value
  const settings = props.snapshot.settings
  return appearanceDirty.value || !matchesThemePreset(reference, settings.colors, settings.waterAppearance, settings.expandedCardAppearance, settings.counterColors, settings)
})
const themeNameDirty = computed(() => themeNamingAction.value !== null && savedThemeName.value !== themeNamingInitial.value)
const canEditTheme = computed(() => props.snapshot.settings.savedThemePresets.some(item => item.id === editingThemeId.value))
function themeOptionLabel(label: string, value: string) {
  return savedThemeOption.value === value && selectedThemeModified.value ? `${label} · 已修改` : label
}
const selectedThemeTitle = computed(() => {
  const value = savedThemeOption.value
  let label = '当前配置'
  if (value === THEME_PRESET_CURRENT) label = '当前偏好'
  else if (value.startsWith(THEME_PRESET_BUILTIN_PREFIX)) label = CODEX_THEME_PRESETS.find(item => item.id === value.slice(THEME_PRESET_BUILTIN_PREFIX.length))?.label || label
  else if (value.startsWith(THEME_PRESET_SAVED_PREFIX)) {
    const preset = props.snapshot.settings.savedThemePresets.find(item => item.id === value.slice(THEME_PRESET_SAVED_PREFIX.length))
    if (preset) label = `${preset.alternate ? '备选 · ' : ''}${preset.name}`
  }
  return themeOptionLabel(label, value)
})
const statusLabel = computed(() => codexConnectionStatusLabel({
  refreshing: props.snapshot.refreshing,
  quotaStatus: props.snapshot.quota.status,
  quotaErrorMessage: props.snapshot.quota.errorMessage,
  desktopBridgeState: props.snapshot.environment.desktopBridgeState,
  statusFeedMode: props.snapshot.environment.statusFeedMode || 'unavailable'
}))

const runtimeBuildPresentation = computed(() => {
  const identity = props.snapshot.runtimeIdentity
  const builtAtLocal = identity?.builtAtLocal?.trim() || '等待构建信息'
  const packageVersion = identity?.packageVersion?.trim()
  const loaded = identity?.status === 'host-loaded'
  return {
    builtAt: identity?.builtAt || '',
    builtAtLocal,
    summary: `${packageVersion ? `v${packageVersion} · ` : ''}${loaded ? '宿主已加载此构建' : '运行身份不一致，需要重载'}`,
    detail: '时间直接来自当前宿主产物的 runtime-identity.cjs。每次打包前执行 npm run build，并以 build/runtime-identity.cjs 的 builtAt、builtAtLocal 与 Host/Renderer 指纹作为最新产物凭据。'
  }
})

type StatusIconItem = {
  id: string
  icon: typeof Wifi
  tone: string
  label: string
  title: string
  toggle?: 'pin' | 'log'
  pressed?: boolean
}

const statusIconBarLeft = computed((): StatusIconItem[] => {
  const env = props.snapshot.environment
  const ws = props.snapshot.floatHost.workspaceVisibility
  const health = ws?.health
  const identity = props.snapshot.runtimeIdentity
  const connectionTone = props.snapshot.refreshing || env.checking
    ? 'checking'
    : props.snapshot.quota.status === 'error' || env.connectionState === 'failed'
      ? 'error'
      : props.snapshot.quota.status === 'stale' || env.connectionState !== 'connected'
        ? 'warning'
        : 'ready'
  return [
    { id: 'connection', icon: Wifi, tone: connectionTone, label: '连接', title: statusLabel.value },
    {
      id: 'build',
      icon: Package,
      tone: identity?.status === 'host-loaded' ? 'ready' : identity ? 'warning' : 'muted',
      label: '产物',
      title: `${runtimeBuildPresentation.value.summary}\n${runtimeBuildPresentation.value.builtAtLocal}${runtimeBuildPresentation.value.builtAt ? ` · ${runtimeBuildPresentation.value.builtAt}` : ''}`
    },
    {
      id: 'health',
      icon: HeartPulse,
      tone: health?.alive ? 'ready' : health?.persistent ? 'warning' : 'muted',
      label: '健康',
      title: health?.alive ? '悬浮球心跳正常' : health?.persistent ? '悬浮球等待恢复' : '悬浮球未启用'
    }
  ]
})

const statusIconBarRight = computed((): StatusIconItem[] => {
  const ws = props.snapshot.floatHost.workspaceVisibility
  const log = props.snapshot.runtimeDiagnostics
  const pinOn = props.snapshot.settings.floatCrossDesktopPin
  const pinLive = pinOn && ws?.allWorkspaces && ws?.visibleOnFullScreen
  return [
    {
      id: 'pin',
      icon: Pin,
      tone: pinLive ? 'ready' : pinOn && ws?.supported ? 'warning' : 'muted',
      label: '置顶',
      title: pinLive ? '跨桌面置顶已开启，点击关闭' : pinOn ? '跨桌面置顶待生效，点击关闭' : '跨桌面置顶已关闭，点击开启',
      toggle: 'pin',
      pressed: pinOn
    },
    {
      id: 'log',
      icon: Activity,
      tone: log?.settings.enabled ? (log.status === 'ok' ? 'ready' : 'warning') : 'muted',
      label: '日志',
      title: log?.settings.enabled ? `诊断日志已开启（${log.settings.level}），点击关闭` : '诊断日志已关闭，点击开启',
      toggle: 'log',
      pressed: log?.settings.enabled === true
    }
  ]
})

const enabledProviderCount = computed(() => {
  const providers = props.snapshot.settings.providers
  return [providers.claude, providers.cursor, providers.orca].filter(Boolean).length
})

const runtimeDiagnosticsSummary = computed(() => {
  const diagnostics = props.snapshot.runtimeDiagnostics
  if (!diagnostics) return null
  return {
    events: diagnostics.totals.events,
    slow: diagnostics.totals.slow,
    files: diagnostics.storage.fileCount,
    level: diagnostics.settings.enabled ? diagnostics.settings.level : '关'
  }
})

function onStatusIconClick(item: StatusIconItem) {
  if (item.toggle === 'pin') {
    update({ floatCrossDesktopPin: !props.snapshot.settings.floatCrossDesktopPin })
    return
  }
  if (item.toggle === 'log') {
    const settings = props.snapshot.runtimeDiagnostics?.settings
    if (!settings) return
    configureRuntimeDiagnostics({ enabled: !settings.enabled })
  }
}

function formatDiagnosticBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 KB'
  if (value < 1024 * 1024) return `${Math.max(1, Math.round(value / 1024))} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}

function formatDiagnosticTime(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '等待事件'
  return new Date(value).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function update(patch: Partial<CodexSettings>) {
  if (activeConfigTab.value === 'water') {
    appearanceSession.record(props.snapshot.settings, patch)
    appearanceDirty.value = appearanceSession.dirty
    if (appearanceDirty.value) themeChoiceLocked.value = true
  }
  emit('dispatch', 'codex.settings.update', { settings: patch })
}

function dispatchAppearance(actionId: string, args?: Record<string, unknown>) {
  if (actionId === 'codex.settings.update' && args?.settings && typeof args.settings === 'object') {
    update(args.settings as Partial<CodexSettings>)
    return
  }
  emit('dispatch', actionId, args)
}

function toggleClaude(enabled: boolean) {
  update({ providers: { ...props.snapshot.settings.providers, claude: enabled } })
}

function toggleCursor(enabled: boolean) {
  update({ providers: { ...props.snapshot.settings.providers, cursor: enabled } })
}

function toggleOrca(enabled: boolean) {
  update({ providers: { ...props.snapshot.settings.providers, orca: enabled } })
}

function changeStyle(style: CodexDisplayStyle) {
  if (style !== props.snapshot.settings.displayStyle) update({ displayStyle: style })
}

function toggleField<T extends string>(fields: T[], field: T, checked: boolean, key: 'compactFields' | 'expandedFields') {
  const next = checked ? [...new Set([...fields, field])] : fields.filter((item) => item !== field)
  update({ [key]: next } as Partial<CodexSettings>)
}

function applyThemePreset(preset: { colors: CodexColorSettings, waterAppearance: CodexWaterAppearanceSettings, expandedCardAppearance: CodexExpandedCardAppearanceSettings, counterColors?: CodexSettings['counterColors'], magpieQuotaGridCursorPrimaryLabel?: string, magpieQuotaGridCursorSecondaryLabel?: string }, source: string) {
  waterDraft.value = cloneWaterAppearance(preset.waterAppearance)
  emit('dispatch', 'codex.settings.update', { settings: {
    colors: { ...preset.colors },
    waterAppearance: cloneWaterAppearance(preset.waterAppearance),
    expandedCardAppearance: cloneExpandedCardAppearance(preset.expandedCardAppearance),
    ...(preset.counterColors ? { counterColors: { ...preset.counterColors } } : {}),
    ...(preset.magpieQuotaGridCursorPrimaryLabel ? { magpieQuotaGridCursorPrimaryLabel: preset.magpieQuotaGridCursorPrimaryLabel } : {}),
    ...(preset.magpieQuotaGridCursorSecondaryLabel ? { magpieQuotaGridCursorSecondaryLabel: preset.magpieQuotaGridCursorSecondaryLabel } : {})
  } })
  savedThemeOption.value = source
}

function applyThemeOption(value: string) {
  const preset = value === THEME_PRESET_CURRENT ? currentPreference.value
    : value.startsWith(THEME_PRESET_BUILTIN_PREFIX) ? CODEX_THEME_PRESETS.find(item => item.id === value.slice(THEME_PRESET_BUILTIN_PREFIX.length))
      : value.startsWith(THEME_PRESET_SAVED_PREFIX) ? props.snapshot.settings.savedThemePresets.find(item => item.id === value.slice(THEME_PRESET_SAVED_PREFIX.length))
        : undefined
  if (!preset) { themePresetError.value = '主题已不存在，请重新选择'; return false }
  themePresetError.value = ''
  themeNamingAction.value = null
  appearanceSession.clear()
  appearanceDirty.value = false
  savedThemeOption.value = value
  themeChoiceLocked.value = true
  editingThemeId.value = value.startsWith(THEME_PRESET_SAVED_PREFIX) ? value.slice(THEME_PRESET_SAVED_PREFIX.length) : null
  savedThemeName.value = props.snapshot.settings.savedThemePresets.find(item => item.id === editingThemeId.value)?.name || ''
  applyThemePreset(preset, value)
  return true
}

function continueThemeSwitch(value: string) {
  if (appearanceDirty.value) {
    pendingThemeOption.value = value
    appearanceGuard.value = 'switch'
  } else {
    pendingThemeOption.value = null
    applyThemeOption(value)
  }
}

function applyThemePresetBySelect(event: Event) {
  const select = event.target as HTMLSelectElement
  const value = select.value
  select.value = savedThemeOption.value
  if (!value || value === THEME_PRESET_CUSTOM || value === savedThemeOption.value) return
  if (themeNameDirty.value) {
    pendingThemeOption.value = value
    appearanceGuard.value = 'name'
    return
  }
  if (themeNamingAction.value) cancelThemeNaming()
  continueThemeSwitch(value)
}

function sanitizeThemeName(value: string) {
  return value.trim().slice(0, 40)
}

function generateThemePresetId() {
  return `theme-${Date.now().toString(36)}-${Math.floor(Math.random() * 100000).toString(16)}`
}

function saveThemePreset(action: 'save' | 'saveAs' | 'rename') {
  const name = sanitizeThemeName(savedThemeName.value)
  const next = [...props.snapshot.settings.savedThemePresets]
  const index = editingThemeId.value ? next.findIndex(item => item.id === editingThemeId.value) : -1
  if (action === 'rename') {
    if (index < 0) { themePresetError.value = '请先选择已保存的方案'; return false }
    if (!name) { themePresetError.value = '请填写新名称'; return false }
    if (next.some((item, i) => i !== index && item.name === name)) { themePresetError.value = '方案名称已存在'; return false }
    next[index] = { ...next[index], name, updatedAt: Date.now() }
    update({ savedThemePresets: next }); themePresetError.value = ''; return true
  }
  if (action !== 'save' || index < 0) {
    if (!name) { themePresetError.value = '请填写主题名称'; return false }
    if (next.some(item => item.name === name)) { themePresetError.value = '方案名称已存在，请使用其他名称'; return false }
    if (next.length >= MAX_SAVED_THEME_PRESETS) { themePresetError.value = '最多保存 20 个方案'; return false }
  }
  const now = Date.now()
  const values = captureCurrentPreference()
  if (action === 'save' && index >= 0) next[index] = { ...next[index], ...values, updatedAt: now }
  else {
    const entry: CodexSavedThemePreset = { id: generateThemePresetId(), name, ...values, createdAt: now, updatedAt: now }
    next.unshift(entry)
    editingThemeId.value = entry.id; themeChoiceLocked.value = true; savedThemeOption.value = `${THEME_PRESET_SAVED_PREFIX}${entry.id}`
  }
  update({ savedThemePresets: next }); themePresetError.value = ''
  appearanceSession.clear()
  appearanceDirty.value = false
  return true
}

function completeAfterThemeSave() {
  const intent = afterThemeSave.value
  afterThemeSave.value = null
  if (intent === 'switch' && pendingThemeOption.value) {
    const value = pendingThemeOption.value
    pendingThemeOption.value = null
    applyThemeOption(value)
  } else if (intent === 'exit') {
    appearanceStudio.value?.clearSelection()
    selectedAppearancePart.value = ''
  }
}

function beginThemeNaming(action: 'save' | 'saveAs' | 'rename', focus: boolean) {
  if (themeNamingAction.value === action) {
    if (focus) void nextTick(() => themeNameInput.value?.focus())
    return
  }
  if (themeNameDirty.value) { themePresetError.value = '请先保存或放弃当前名称'; return }
  themeNamingAction.value = action
  savedThemeName.value = action === 'rename'
    ? props.snapshot.settings.savedThemePresets.find(item => item.id === editingThemeId.value)?.name || '' : ''
  themeNamingInitial.value = savedThemeName.value
  if (focus) void nextTick(() => themeNameInput.value?.focus())
}

function requestThemeAction(action: 'save' | 'saveAs' | 'rename', intent: 'exit' | 'switch' | null = null, focus = true) {
  themePresetError.value = ''
  const selectedSaved = props.snapshot.settings.savedThemePresets.some(item => item.id === editingThemeId.value)
  if (action === 'rename' && !selectedSaved) {
    themePresetError.value = '请先选择已保存的方案'
    return
  }
  if (themeNameDirty.value) { themePresetError.value = '请先保存或放弃当前名称'; return }
  afterThemeSave.value = intent
  if (action === 'save' && selectedSaved) {
    themeNamingAction.value = null
    if (saveThemePreset('save')) { completeAfterThemeSave(); closeThemeMenu() }
    return
  }
  themeMenuOpen.value = true
  if (focus) themeMenuPinned.value = true
  beginThemeNaming(action, focus)
}

function openThemeMenu() {
  if (themeMenuCloseTimer) clearTimeout(themeMenuCloseTimer)
  themeMenuCloseTimer = null
  themeMenuOpen.value = true
}

function closeThemeMenu() {
  if (themeMenuCloseTimer) clearTimeout(themeMenuCloseTimer)
  themeMenuCloseTimer = null
  themeMenuOpen.value = false
  themeMenuPinned.value = false
}

function toggleThemeMenu() {
  if (themeMenuOpen.value && themeMenuPinned.value && !themeNamingAction.value) closeThemeMenu()
  else { openThemeMenu(); themeMenuPinned.value = true }
}

function scheduleThemeMenuClose() {
  if (themeMenuPinned.value || themeNameDirty.value) return
  if (themeMenuCloseTimer) clearTimeout(themeMenuCloseTimer)
  themeMenuCloseTimer = setTimeout(() => {
    if (themeMenuPinned.value || themeNameDirty.value || themeNameInput.value === document.activeElement) return
    cancelThemeNaming()
    closeThemeMenu()
  }, 180)
}

function confirmThemeNaming() {
  if (!themeNamingAction.value) return false
  const action = themeNamingAction.value
  if (!saveThemePreset(action)) return false
  themeNamingAction.value = null
  themeNamingInitial.value = ''
  if (action !== 'rename') completeAfterThemeSave()
  closeThemeMenu()
  return true
}

function onThemeNameEnter(event: KeyboardEvent) {
  if (consumeLocalShortcut(event, 'Enter')) confirmThemeNaming()
}

function cancelThemeNaming() {
  if (afterThemeSave.value === 'switch') pendingThemeOption.value = null
  savedThemeName.value = themeNamingInitial.value
  themeNamingAction.value = null
  themeNamingInitial.value = ''
  afterThemeSave.value = null
  themePresetError.value = ''
}

function requestCancelThemeNaming() {
  if (themeNameDirty.value) appearanceGuard.value = 'name'
  else cancelThemeNaming()
}

function restoreAppearanceChanges() {
  const result = appearanceSession.restore(props.snapshot.settings)
  if (Object.keys(result.patch).length) emit('dispatch', 'codex.settings.update', { settings: result.patch })
  appearanceSession.clear()
  appearanceDirty.value = false
  if (result.conflicts.length) themePresetError.value = '部分配置已由其他入口修改，已保留这些外部值。'
  return result.conflicts.length === 0
}

function cancelAppearanceGuard() {
  const previous = appearanceGuard.value
  appearanceGuard.value = null
  if (previous === 'switch' || (previous === 'name' && pendingThemeOption.value && afterThemeSave.value !== 'switch')) pendingThemeOption.value = null
  if (previous === 'name') void nextTick(() => themeNameInput.value?.focus())
}

function saveAppearanceGuard() {
  const guard = appearanceGuard.value
  appearanceGuard.value = null
  if (guard === 'name') {
    if (!confirmThemeNaming()) { void nextTick(() => themeNameInput.value?.focus()); return }
    if (pendingThemeOption.value) continueThemeSwitch(pendingThemeOption.value)
  } else if (guard === 'exit' || guard === 'switch') requestThemeAction('save', guard)
}

function discardAppearanceGuard() {
  const guard = appearanceGuard.value
  appearanceGuard.value = null
  if (guard === 'name') {
    cancelThemeNaming()
    if (pendingThemeOption.value) continueThemeSwitch(pendingThemeOption.value)
    return
  }
  const restored = restoreAppearanceChanges()
  if (guard === 'switch' && pendingThemeOption.value) {
    const value = pendingThemeOption.value
    pendingThemeOption.value = null
    if (restored) applyThemeOption(value)
  } else if (guard === 'exit') {
    appearanceStudio.value?.clearSelection()
    selectedAppearancePart.value = ''
  }
}

function handleAppearanceEscape(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.key !== 'Escape' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || activeConfigTab.value !== 'water') return
  if (document.querySelector('.quick-jump-top-layer')) return
  if (appearanceGuard.value) cancelAppearanceGuard()
  else if (themeNamingAction.value) {
    if (themeNameDirty.value) appearanceGuard.value = 'name'
    else { cancelThemeNaming(); void nextTick(() => themeActionTrigger.value?.focus()) }
  } else if (themeMenuOpen.value) {
    closeThemeMenu()
    void nextTick(() => themeActionTrigger.value?.focus())
  } else if (appearanceDirty.value) appearanceGuard.value = 'exit'
  else if (selectedAppearancePart.value) {
    appearanceStudio.value?.clearSelection()
    selectedAppearancePart.value = ''
  } else return
  blockHandledShortcutEvent(event)
}

function handleThemeOutsidePointer(event: PointerEvent) {
  if (!themeMenuOpen.value || appearanceGuard.value || themeNameDirty.value || themeActionRoot.value?.contains(event.target as Node)) return
  cancelThemeNaming()
  closeThemeMenu()
}

function moveThemeActionFocus(event: KeyboardEvent, direction: 1 | -1) {
  const menu = (event.currentTarget as HTMLElement)
  const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'))
  if (!items.length || !consumeLocalShortcut(event, 'ArrowDown', 'ArrowUp')) return
  const current = items.indexOf(document.activeElement as HTMLButtonElement)
  const next = current < 0 ? (direction > 0 ? 0 : items.length - 1) : (current + direction + items.length) % items.length
  items[next]?.focus()
}

onMounted(() => {
  window.addEventListener('keydown', handleAppearanceEscape, true)
  document.addEventListener('pointerdown', handleThemeOutsidePointer, true)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleAppearanceEscape, true)
  document.removeEventListener('pointerdown', handleThemeOutsidePointer, true)
  if (themeMenuCloseTimer) clearTimeout(themeMenuCloseTimer)
})

function onAppearanceAdvancedToggle(event: Event) {
  appearanceAdvancedOpen.value = (event.target as HTMLDetailsElement).open
}

function updateColor(key: keyof CodexColorSettings, value: string) {
  const candidate = { ...props.snapshot.settings.colors, [key]: value.toUpperCase() }
  update({ colors: candidate })
}

function updateExpandedCardAppearance(key: keyof CodexExpandedCardAppearanceSettings, value: string) {
  update({ expandedCardAppearance: { ...props.snapshot.settings.expandedCardAppearance, [key]: value.toUpperCase() } })
}

function updateWaterDraft(section: 'inner' | 'outer', key: string, value: string | number | boolean) {
  const candidate = {
    ...waterDraft.value,
    [section]: { ...waterDraft.value[section], [key]: value }
  }
  waterDraft.value = candidate
  update({ waterAppearance: cloneWaterAppearance(candidate) })
}
</script>

<template>
  <section
    ref="codexPageRoot"
    class="codex-config-page"
    aria-label="Codex Companion 配置"
    :data-companion-package-revision="snapshot.taskSnapshot.packageRevision || undefined"
  >
  <header class="codex-config-hero" aria-label="额度任务悬浮球配置总览">
    <div class="codex-hero-toolbar" aria-label="运行状态与控制">
      <div class="codex-hero-status-strip" aria-label="运行状态">
        <button
          v-for="item in statusIconBarLeft"
          :key="item.id"
          type="button"
          class="codex-status-pill codex-status-pill--metric"
          :class="[`tone-${item.tone}`, { 'is-toggle': item.toggle, 'is-on': item.pressed }]"
          :title="item.title"
          :aria-label="`${item.label}：${item.title}`"
          :aria-pressed="item.toggle ? item.pressed : undefined"
          @click="item.toggle ? onStatusIconClick(item) : undefined"
        >
          <component :is="item.icon" :size="12" aria-hidden="true" />
          <span>{{ item.label }}</span>
        </button>
        <button
          v-for="item in statusIconBarRight"
          :key="item.id"
          type="button"
          class="codex-status-pill codex-status-pill--metric"
          :class="[`tone-${item.tone}`, { 'is-toggle': item.toggle, 'is-on': item.pressed }]"
          :title="item.title"
          :aria-label="`${item.label}：${item.title}`"
          :aria-pressed="item.pressed"
          @click="onStatusIconClick(item)"
        >
          <component :is="item.icon" :size="12" aria-hidden="true" />
          <span>{{ item.label }}</span>
        </button>
      </div>
      <div class="codex-hero-actions">
        <button
          type="button"
          class="codex-float-toggle"
          :class="{ active: snapshot.settings.floatEnabled }"
          :aria-pressed="snapshot.settings.floatEnabled"
          :title="snapshot.settings.floatEnabled ? '关闭悬浮面板：关闭后将仅保留主界面入口。' : '显示悬浮面板：打开后可快速触发常用操作。'"
          :aria-label="snapshot.settings.floatEnabled ? '关闭悬浮面板' : '显示悬浮面板'"
          :data-operation-tooltip="snapshot.settings.floatEnabled ? '关闭桌面悬浮' : '显示桌面悬浮'"
          data-operation-description="显示或隐藏 Codex 浮窗主入口；隐藏后仅保留主界面入口。"
          @click="update({ floatEnabled: !snapshot.settings.floatEnabled })"
        >
          <EyeOff v-if="snapshot.settings.floatEnabled" :size="12" aria-hidden="true" />
          <Eye v-else :size="12" aria-hidden="true" />
          <span class="codex-float-toggle-label">{{ snapshot.settings.floatEnabled ? '隐藏' : '显示' }}</span>
        </button>
      </div>
    </div>
  </header>

    <nav class="codex-config-tabs" role="tablist" aria-label="Codex 配置分类">
      <button
        v-for="(tab, index) in configTabs"
        :id="configTabButtonId(tab.id)"
        :key="tab.id"
        type="button"
        role="tab"
        :aria-selected="activeConfigTab === tab.id"
        :aria-controls="configPanelId(tab.id)"
        :tabindex="activeConfigTab === tab.id ? 0 : -1"
        :class="{ active: activeConfigTab === tab.id }"
        @click="activeConfigTab = tab.id"
        @keydown="onConfigTabKeydown($event, index)"
      >{{ tab.label }}</button>
    </nav>

    <section
      :id="configPanelId(activeConfigTab)"
      class="codex-config-tab-panel"
      role="tabpanel"
      :aria-labelledby="configTabButtonId(activeConfigTab)"
    >
    <div class="codex-workbench">
      <article v-if="activeConfigTab === 'shortcuts'" class="codex-panel codex-settings-section codex-shortcuts-panel">
        <div class="codex-shortcut-stack">
          <div
            v-for="row in hotkeyRows"
            :key="row.configureAction"
            class="codex-hotkey-row"
            :title="row.summary"
          >
            <Keyboard :size="12" aria-hidden="true" />
            <span>
              <strong>{{ row.title }}</strong>
              <small>{{ row.summary }}</small>
            </span>
            <button
              type="button"
              class="secondary codex-hotkey-cta"
              data-operation-tooltip="去绑定"
              :data-operation-description="row.bindLabel"
              @click="$emit('dispatch', row.configureAction)"
            >去设置</button>
            <button
              v-if="row.runAction && row.runLabel"
              type="button"
              class="secondary codex-hotkey-cta"
              :data-operation-tooltip="row.runLabel"
              :data-operation-shortcut="row.runShortcutLabel"
              @click="$emit('dispatch', row.runAction)"
            >{{ row.runLabel }}</button>
          </div>
        </div>
      </article>

      <article v-if="activeConfigTab === 'tasks'" class="codex-panel codex-settings-section">
        <div class="codex-panel-title">
          <div><SlidersHorizontal :size="13" /><strong>内容</strong></div>
          <button
            type="button"
            class="codex-tip"
            aria-label="内容区域说明"
            data-operation-tooltip="内容区域说明"
            data-operation-description="仅控制卡片可视内容，不涉及任务正文或会话记录持久化。"
            data-tip="仅控制卡片可视内容，不涉及任务正文或会话记录持久化。"
          >i</button>
        </div>
        <fieldset class="codex-fieldset">
          <legend>水球补充读数</legend>
          <div class="codex-check-grid">
            <label v-for="item in compactOptions" :key="item.id">
              <input type="checkbox" :checked="snapshot.settings.compactFields.includes(item.id)" @change="toggleField(snapshot.settings.compactFields, item.id, ($event.target as HTMLInputElement).checked, 'compactFields')" />
              {{ item.label }}
            </label>
          </div>
        </fieldset>
      </article>

      <article v-if="activeConfigTab === 'tasks'" class="codex-panel codex-settings-section">
        <div class="codex-panel-title">
          <div><BellRing :size="13" /><strong>任务</strong></div>
          <button
            type="button"
            class="codex-tip"
            aria-label="任务区域说明"
            data-operation-tooltip="任务区域说明"
            data-operation-description="任务先按状态分组，组内统一按最近提问时间倒序；仅展示可见会话摘要，不显示正文。"
            data-tip="任务先按状态分组，组内统一按最近提问时间倒序；仅展示可见会话摘要，不显示正文。"
          >i</button>
        </div>
        <label class="codex-switch-row">
          <span><strong>显示任务状态</strong></span>
          <input type="checkbox" :checked="snapshot.settings.conversationInboxEnabled" @change="update({ conversationInboxEnabled: ($event.target as HTMLInputElement).checked })" />
          <i />
        </label>
        <div class="codex-form-grid">
          <label>
            <span class="codex-label-row">
              <span>时间窗口（天）</span>
            </span>
            <input
              class="codex-number"
              type="number"
              min="1"
              max="365"
              :value="snapshot.settings.timeWindowDays"
              @change="update({ timeWindowDays: Number(($event.target as HTMLInputElement).value) })"
              data-operation-tooltip="时间窗口（天）"
              data-operation-description="按最新 Turn 活动时间过滤完整任务库存；悬浮卡片动态页另用下方小时数筛选。"
            />
          </label>
          <label>
            <span class="codex-label-row">
              <span>动态时间筛选（小时）</span>
            </span>
            <input
              class="codex-number"
              type="number"
              :min="CODEX_MIN_DYNAMIC_TASK_WINDOW_HOURS"
              :max="CODEX_MAX_DYNAMIC_TASK_WINDOW_HOURS"
              step="1"
              :value="snapshot.settings.dynamicTaskWindowHours"
              @change="update({ dynamicTaskWindowHours: Number(($event.target as HTMLInputElement).value) })"
              data-operation-tooltip="动态时间筛选（小时）"
              data-operation-description="控制悬浮卡片「动态」Tab、进行中角标和前后任务循环使用的最近活动范围；默认一周；已保存的小时配置保持不变。"
            />
          </label>
          <label>
            <span class="codex-label-row">
              <span>Action 默认项目</span>
            </span>
            <select
              class="codex-select"
              :value="snapshot.settings.actionDefaultProjectKey || ''"
              @change="update({ actionDefaultProjectKey: ($event.target as HTMLSelectElement).value })"
              title="Environment Action 默认项目"
              data-operation-tooltip="Action 默认项目"
              data-operation-description="可选。配置后，无选中任务时优先用该项目执行 Action；不配置则回退到悬浮卡「项目」Tab 最近焦点项目。"
            >
              <option value="">不配置（使用项目 Tab）</option>
              <option
                v-for="project in taskState.conversations.projects.filter((item) => item.kind === 'project')"
                :key="project.key"
                :value="project.key"
              >{{ project.name }}</option>
            </select>
          </label>
          <div class="codex-readonly-field"><span>真实预检</span><strong>{{ taskState.conversations.status === 'error' ? taskState.conversations.errorMessage || '任务状态读取失败' : taskState.conversations.completeness === 'verified' ? `${taskState.conversations.rawSourceCount} 原始 · ${taskState.conversations.eligibleSourceCount} 已注册` : '尚未获得完整快照' }}</strong></div>
        </div>
        <div
          class="codex-retention-readonly"
          data-operation-tooltip="待确认持久化"
          data-operation-description="打开、刷新或重启都不会清除待确认状态；会话正文不在此页展示。"
        >
          <Check :size="13" />
          <strong>待确认持久化</strong>
        </div>
      </article>

      <article v-if="activeConfigTab === 'water'" class="codex-panel codex-settings-section codex-appearance-panel">
        <CodexAppearanceStudio ref="appearanceStudio" :snapshot="snapshot" :mode="appearanceMode" @update:mode="appearanceMode = $event" @update:selected-part="selectedAppearancePart = $event" @dispatch="dispatchAppearance">
          <template #theme-controls>
            <label class="appearance-theme-select">
              <select ref="themeSelect" class="codex-select" aria-label="选择主题" :data-operation-tooltip="selectedThemeTitle" :value="savedThemeOption" @change="applyThemePresetBySelect">
                <option :value="THEME_PRESET_CUSTOM">{{ themeOptionLabel('当前配置', THEME_PRESET_CUSTOM) }}</option>
                <optgroup label="默认主题"><option :value="THEME_PRESET_CURRENT">{{ themeOptionLabel('当前偏好', THEME_PRESET_CURRENT) }}</option><option v-for="preset in displayedThemePresets" :key="preset.id" :value="`${THEME_PRESET_BUILTIN_PREFIX}${preset.id}`">{{ themeOptionLabel(preset.label, `${THEME_PRESET_BUILTIN_PREFIX}${preset.id}`) }}</option></optgroup>
                <optgroup v-if="snapshot.settings.savedThemePresets.length" label="已保存"><option v-for="preset in snapshot.settings.savedThemePresets" :key="preset.id" :value="`${THEME_PRESET_SAVED_PREFIX}${preset.id}`">{{ themeOptionLabel(`${preset.alternate ? '备选 · ' : ''}${preset.name}`, `${THEME_PRESET_SAVED_PREFIX}${preset.id}`) }}</option></optgroup>
              </select>
            </label>
            <div ref="themeActionRoot" class="appearance-theme-actions" @pointerenter="openThemeMenu" @pointerleave="scheduleThemeMenuClose">
              <button ref="themeActionTrigger" type="button" class="appearance-theme-action-trigger" aria-label="主题操作" aria-haspopup="menu" :aria-expanded="themeMenuOpen" @click="toggleThemeMenu">操作</button>
              <div v-if="themeMenuOpen" class="appearance-theme-menu" role="menu" aria-label="主题操作选项" @keydown.down="moveThemeActionFocus($event, 1)" @keydown.up="moveThemeActionFocus($event, -1)">
                <button type="button" role="menuitem" data-theme-action="rename" :disabled="!canEditTheme" @click="requestThemeAction('rename')" @keydown.enter="consumeLocalShortcut($event, 'Enter') && requestThemeAction('rename')">编辑</button>
                <button type="button" role="menuitem" data-theme-action="save" @click="requestThemeAction('save')" @keydown.enter="consumeLocalShortcut($event, 'Enter') && requestThemeAction('save')">保存</button>
                <button type="button" role="menuitem" data-theme-action="saveAs" @pointerenter="requestThemeAction('saveAs', null, false)" @click="requestThemeAction('saveAs')" @keydown.enter="consumeLocalShortcut($event, 'Enter') && requestThemeAction('saveAs')">另存</button>
              </div>
              <form v-if="themeNamingAction" class="appearance-theme-naming" role="group" :aria-label="themeNamingAction === 'rename' ? '编辑主题名称' : '保存主题'" @submit.prevent="confirmThemeNaming">
                <label class="codex-theme-name">
                  <span>{{ themeNamingAction === 'rename' ? '新名称' : '主题名称' }}</span>
                  <input ref="themeNameInput" v-model="savedThemeName" type="text" class="codex-input" maxlength="40" :placeholder="themeNamingAction === 'rename' ? '输入新名称' : '输入主题名称'" @keydown.enter="onThemeNameEnter" />
                </label>
                <div class="appearance-theme-naming-actions">
                  <button type="submit" class="secondary">{{ themeNamingAction === 'rename' ? '保存名称' : themeNamingAction === 'save' ? '保存' : '另存' }}</button>
                  <button type="button" class="ghost" @click="requestCancelThemeNaming">取消</button>
                </div>
              </form>
            </div>
          </template>
          <template #theme-error>
            <p v-if="themePresetError" class="codex-color-error" role="alert">{{ themePresetError }}</p>
          </template>
        </CodexAppearanceStudio>
        <details class="codex-appearance-advanced" :open="appearanceAdvancedOpen" @toggle="onAppearanceAdvancedToggle">
          <summary>
            <span class="codex-appearance-advanced-title"><span>更多选择</span><button type="button" class="codex-tip" aria-label="外观配置说明" data-operation-tooltip="外观配置说明" data-operation-description="更多选择展开后可调高级参数；右侧水球 / 卡片 / 贴边线只切换悬浮展示形态，不改左侧编辑对象。" data-tip="更多选择展开后可调高级参数；右侧水球 / 卡片 / 贴边线只切换悬浮展示形态，不改左侧编辑对象。" @click.stop>i</button></span>
            <div class="codex-appearance-advanced-actions" @click.stop>
              <CodexStyleSwitch :model-value="snapshot.settings.displayStyle" @update:model-value="changeStyle" />
            </div>
          </summary>
        <div class="codex-appearance-zones" :class="{ 'card-only': appearanceMode === 'card' }">
          <section v-if="appearanceMode === 'water'" class="codex-appearance-zone codex-appearance-zone--water" aria-labelledby="water-appearance-title">
            <div class="codex-appearance-zone-head"><div><span>01 · 悬浮水球</span><h3 id="water-appearance-title">水球外观</h3></div><button type="button" class="codex-tip" aria-label="水球外观说明" data-operation-tooltip="水球外观说明" data-operation-description="预览与桌面水球共用渲染；可分别控制球体背景、液体、Weekly 进度环、百分比读数和三类数字角标。" data-tip="预览与桌面水球共用渲染；可分别控制球体背景、液体、Weekly 进度环、百分比读数和三类数字角标。">i</button></div>
            <div class="codex-water-appearance-preview" :style="waterPreviewStyle" role="img" :aria-label="`与真实悬浮水球一致的颜色部位预览${companionPreview.ariaSuffix}${companionPreview.quotaGrid.ariaSuffix}`">
              <CodexWaterBall
                :primary="waterPreview.primary"
                :secondary="waterPreview.secondary"
                :state-label="waterPreview.stateLabel"
                :label="`${waterPreview.ariaLabel}${companionPreview.ariaSuffix}${companionPreview.quotaGrid.ariaSuffix}`"
                :percent-override="companionPreview.percentOverride"
                :scoped-percent="companionPreview.scopedPercent"
                :percent-provider-label="companionPreview.percentProviderLabel"
                :liquid-percent="companionPreview.liquidPercent"
                :ring-percent="companionPreview.ringPercent"
                :ring-visible="companionPreview.ringVisible"
                :quota-stale="companionPreview.quotaStale"
                :quota-grid="companionPreview.quotaGrid.enabled ? companionPreview.quotaGrid.cells : null"
                :quota-hint="emptyHint"
                :appearance="waterDraft"
                :colors="snapshot.settings.colors"
                decorative
              />
              <b v-if="waterPreviewCounters.input" class="water-preview-counter companion-counter-geometry water-preview-counter--input">{{ codexBadgeText(waterPreviewCounters.input) }}</b>
              <b v-if="waterPreviewCounters.active" class="water-preview-counter companion-counter-geometry water-preview-counter--active">{{ codexBadgeText(waterPreviewCounters.active) }}</b>
              <b v-if="waterPreviewCounters.unread" class="water-preview-counter companion-counter-geometry water-preview-counter--unread">{{ codexBadgeText(waterPreviewCounters.unread) }}</b>
            </div>
            <div class="codex-appearance-controls">
              <label class="codex-color-control"><input type="color" :value="snapshot.settings.colors.water" @input="updateColor('water', ($event.target as HTMLInputElement).value)" /><span><strong>球体底色</strong><small>只影响球体背景，不影响液体</small></span></label>
              <label class="water-range"><span>球体底色透明度 <strong>{{ waterDraft.inner.baseOpacity }}%</strong></span><input type="range" min="0" max="100" step="1" :value="waterDraft.inner.baseOpacity" @input="updateWaterDraft('inner', 'baseOpacity', Number(($event.target as HTMLInputElement).value))" /></label>
              <label class="codex-color-control"><input type="color" :value="waterDraft.inner.fillColorA" @input="updateWaterDraft('inner', 'fillColorA', ($event.target as HTMLInputElement).value.toUpperCase())" /><span><strong>液体填充 A</strong><small>渐变起始色</small></span></label>
              <label class="codex-color-control"><input type="color" :value="waterDraft.inner.fillColorB" @input="updateWaterDraft('inner', 'fillColorB', ($event.target as HTMLInputElement).value.toUpperCase())" /><span><strong>液体填充 B</strong><small>渐变结束色</small></span></label>
              <label><span>液体配色</span><select class="codex-select" :value="waterDraft.inner.palette" @change="updateWaterDraft('inner', 'palette', ($event.target as HTMLSelectElement).value)"><option value="solid">纯色（单一液面）</option><option value="gradient">渐变（A → B）</option><option value="aurora">高级炫彩（三段流光）</option></select></label>
              <label><span>水波速度</span><select class="codex-select" :value="waterDraft.inner.motion" @change="updateWaterDraft('inner', 'motion', ($event.target as HTMLSelectElement).value)"><option value="static">静止</option><option value="slow">缓慢</option><option value="normal">正常</option><option value="fast">快速</option></select></label>
              <label class="water-range"><span>透明度 <strong>{{ waterDraft.inner.opacity }}%</strong></span><input type="range" min="40" max="95" step="1" :value="waterDraft.inner.opacity" @input="updateWaterDraft('inner', 'opacity', Number(($event.target as HTMLInputElement).value))" /></label>
              <label class="water-range"><span>波幅 <strong>{{ waterDraft.inner.amplitude }}px</strong></span><input type="range" min="4" max="12" step="1" :value="waterDraft.inner.amplitude" @input="updateWaterDraft('inner', 'amplitude', Number(($event.target as HTMLInputElement).value))" /></label>
              <label><span>环样式</span><select class="codex-select" :value="waterDraft.outer.style" @change="updateWaterDraft('outer', 'style', ($event.target as HTMLSelectElement).value)"><option value="segmented">固定分段</option><option value="solid">圆环</option></select></label>
              <label><span>进度颜色</span><select class="codex-select" :value="waterDraft.outer.colorMode" @change="updateWaterDraft('outer', 'colorMode', ($event.target as HTMLSelectElement).value)"><option value="quota">跟随额度状态</option><option value="custom">自定义</option></select></label>
              <label class="codex-color-control"><input type="color" :value="waterDraft.outer.progressColor" @input="updateWaterDraft('outer', 'colorMode', 'custom'); updateWaterDraft('outer', 'progressColor', ($event.target as HTMLInputElement).value.toUpperCase())" /><span><strong>Weekly 进度色</strong><small>选择即改为自定义</small></span></label>
              <label class="codex-color-control"><input type="color" :value="waterDraft.outer.trackColor" @input="updateWaterDraft('outer', 'trackColor', ($event.target as HTMLInputElement).value.toUpperCase())" /><span><strong>Weekly 轨道色</strong><small>未完成部分</small></span></label>
            </div>
            <div class="codex-water-reading-controls" aria-label="球心读数配置">
              <header><strong>球心读数</strong><button type="button" class="codex-tip" aria-label="球心读数说明" data-operation-tooltip="球心读数说明" data-operation-description="同时作用于单百分比读数与 Magpie 四方格：位置、字号、字形、颜色共用同一套设置。" data-tip="同时作用于单百分比读数与 Magpie 四方格：位置、字号、字形、颜色共用同一套设置。">i</button></header>
              <label><span>显示位置</span><select class="codex-select" :value="waterDraft.inner.percentPosition" @change="updateWaterDraft('inner', 'percentPosition', ($event.target as HTMLSelectElement).value)"><option value="auto">自动（居中）</option><option value="center">居中</option><option value="bottom-left">左下</option><option value="bottom-right">右下</option></select></label>
              <label class="water-reading-range"><span>文字大小 <strong>{{ waterDraft.inner.percentSize }}px</strong></span><input type="range" min="12" max="32" step="1" :value="waterDraft.inner.percentSize" @input="updateWaterDraft('inner', 'percentSize', Number(($event.target as HTMLInputElement).value))" /></label>
              <label><span>文字样式</span><select class="codex-select" :value="waterDraft.inner.percentTextStyle" @change="updateWaterDraft('inner', 'percentTextStyle', ($event.target as HTMLSelectElement).value)"><option value="regular">常规</option><option value="bold">加粗</option><option value="italic">斜体</option><option value="bold-italic">粗斜体</option></select></label>
              <label class="codex-color-control"><input type="color" :value="waterDraft.inner.percentColor" @input="updateWaterDraft('inner', 'percentColor', ($event.target as HTMLInputElement).value.toUpperCase())" /><span><strong>文字颜色</strong><small>影响百分比与 Magpie 四方格</small></span></label>
            </div>
            <div class="codex-counter-colors"><label class="codex-color-control"><input type="color" :value="snapshot.settings.counterColors.input" @input="update({ counterColors: { ...snapshot.settings.counterColors, input: ($event.target as HTMLInputElement).value.toUpperCase() } })" /><span><strong>待输入角标</strong><small>左下数字</small></span></label><label class="codex-color-control"><input type="color" :value="snapshot.settings.counterColors.active" @input="update({ counterColors: { ...snapshot.settings.counterColors, active: ($event.target as HTMLInputElement).value.toUpperCase() } })" /><span><strong>进行中角标</strong><small>右下上方数字</small></span></label><label class="codex-color-control"><input type="color" :value="snapshot.settings.counterColors.unread" @input="update({ counterColors: { ...snapshot.settings.counterColors, unread: ($event.target as HTMLInputElement).value.toUpperCase() } })" /><span><strong>已未读角标</strong><small>右下角数字</small></span></label></div>
          </section>

          <section v-if="appearanceMode === 'card'" class="codex-appearance-zone codex-appearance-zone--card" aria-labelledby="card-appearance-title">
            <div class="codex-appearance-zone-head"><div><span>02 · 悬浮展开卡片</span><h3 id="card-appearance-title">展开卡片主题</h3></div><button type="button" class="codex-tip" aria-label="展开卡片主题说明" data-operation-tooltip="展开卡片主题说明" data-operation-description="单独控制展开面板、文字、交互与任务状态；不会读取水球配色。" data-tip="单独控制展开面板、文字、交互与任务状态；不会读取水球配色。">i</button></div>
            <div class="codex-expanded-card-preview" :style="cardPreviewStyle" aria-label="悬浮展开卡片颜色部位预览">
              <div class="expanded-card-preview-tabs"><b><i>3</i>动态</b><span>已完成</span><span>已隐藏</span><span>项目</span></div>
              <div class="expanded-card-preview-search"><i /><span>别名|任务|项目</span><small>最近 30 天的 42 条</small></div>
              <CompanionQuotaResetRow class="expanded-card-preview-quota" :items="previewResetItems" @refresh="emit('dispatch', 'codex.quota.refresh', { source: 'settings-preview' })" />
              <div class="expanded-card-preview-task"><i /><span>进行中的 Codex 会话</span><small>2 分钟前</small></div>
              <div class="expanded-card-preview-map"><span><b>层次</b>主背景、内层块与边框</span><span><b>内容</b>主/次文字、选中和焦点</span><span><b>状态</b>进行中与完成未读</span></div>
            </div>
            <div class="codex-card-appearance-controls" aria-label="展开卡片主题配置">
              <div class="codex-card-config-group">
                <strong>面板层次</strong>
                <label class="codex-color-control"><input type="color" :value="snapshot.settings.expandedCardAppearance.surface" @input="updateExpandedCardAppearance('surface', ($event.target as HTMLInputElement).value)" /><span><strong>主面板底色</strong><small>展开外框与整体背景</small></span></label>
                <label class="codex-color-control"><input type="color" :value="snapshot.settings.expandedCardAppearance.surfaceRaised" @input="updateExpandedCardAppearance('surfaceRaised', ($event.target as HTMLInputElement).value)" /><span><strong>内层块底色</strong><small>页签、搜索、额度与任务行</small></span></label>
                <label class="codex-color-control"><input type="color" :value="snapshot.settings.expandedCardAppearance.border" @input="updateExpandedCardAppearance('border', ($event.target as HTMLInputElement).value)" /><span><strong>面板边框</strong><small>外框、分区和控件描边</small></span></label>
              </div>
              <div class="codex-card-config-group">
                <strong>文字层级</strong>
                <label class="codex-color-control"><input type="color" :value="snapshot.settings.expandedCardAppearance.foreground" @input="updateExpandedCardAppearance('foreground', ($event.target as HTMLInputElement).value)" /><span><strong>主文字 / 图标</strong><small>标题、数字与当前页签</small></span></label>
                <label class="codex-color-control"><input type="color" :value="snapshot.settings.expandedCardAppearance.secondary" @input="updateExpandedCardAppearance('secondary', ($event.target as HTMLInputElement).value)" /><span><strong>次文字</strong><small>搜索提示、时间和辅助标签</small></span></label>
              </div>
              <div class="codex-card-config-group">
                <strong>交互强调</strong>
                <label class="codex-color-control"><input type="color" :value="snapshot.settings.expandedCardAppearance.accent" @input="updateExpandedCardAppearance('accent', ($event.target as HTMLInputElement).value)" /><span><strong>选中 / 进度强调</strong><small>当前页签、进度与完成状态</small></span></label>
                <label class="codex-color-control"><input type="color" :value="snapshot.settings.expandedCardAppearance.focus" @input="updateExpandedCardAppearance('focus', ($event.target as HTMLInputElement).value)" /><span><strong>键盘焦点</strong><small>页签和按钮的焦点框</small></span></label>
              </div>
              <div class="codex-card-config-group">
                <strong>任务状态</strong>
                <label class="codex-color-control"><input type="color" :value="snapshot.settings.expandedCardAppearance.running" @input="updateExpandedCardAppearance('running', ($event.target as HTMLInputElement).value)" /><span><strong>进行中</strong><small>运行状态点、边框和标签</small></span></label>
                <label class="codex-color-control"><input type="color" :value="snapshot.settings.expandedCardAppearance.pending" @input="updateExpandedCardAppearance('pending', ($event.target as HTMLInputElement).value)" /><span><strong>完成未读</strong><small>未读徽标和待处理状态</small></span></label>
              </div>
            </div>
          </section>

          <section v-if="appearanceMode === 'water'" class="codex-appearance-zone codex-appearance-zone--signals" aria-labelledby="signal-appearance-title">
            <div class="codex-appearance-zone-head"><div><span>02 · 状态信号</span><h3 id="signal-appearance-title">额度状态色</h3></div><button type="button" class="codex-tip" aria-label="额度状态颜色说明" data-operation-tooltip="额度状态颜色说明" data-operation-description="用于跟随额度状态的 Weekly 进度和状态强调：充足、提醒、紧张。" data-tip="用于跟随额度状态的 Weekly 进度和状态强调：充足、提醒、紧张。">i</button></div>
            <div class="codex-signal-controls"><label class="codex-color-control"><input type="color" :value="snapshot.settings.colors.healthy" @input="updateColor('healthy', ($event.target as HTMLInputElement).value)" /><span><strong>充足</strong><small>高额度状态</small></span></label><label class="codex-color-control"><input type="color" :value="snapshot.settings.colors.warning" @input="updateColor('warning', ($event.target as HTMLInputElement).value)" /><span><strong>提醒</strong><small>中额度状态</small></span></label><label class="codex-color-control"><input type="color" :value="snapshot.settings.colors.critical" @input="updateColor('critical', ($event.target as HTMLInputElement).value)" /><span><strong>紧张</strong><small>低额度状态</small></span></label></div>
          </section>
        </div>
        </details>
      </article>

      <div v-if="activeConfigTab === 'runtime'" class="codex-runtime-layout">
        <article class="codex-panel codex-settings-section codex-runtime-panel codex-runtime-panel--sources">
          <div class="codex-panel-title codex-runtime-panel-head">
            <div class="codex-runtime-panel-title">
              <span class="codex-runtime-panel-icon" aria-hidden="true"><Network :size="14" /></span>
              <div>
                <strong>接入来源</strong>
                <small>已启用 {{ enabledProviderCount }} / 3</small>
              </div>
            </div>
            <div class="codex-runtime-panel-actions">
              <label
                class="codex-switch-row codex-switch-row--runtime codex-switch-row--runtime-compact"
                :class="{ 'is-active': snapshot.settings.openLaunchesTarget }"
                title="跳转前启动目标应用：打开任务前先启动对应应用"
                data-operation-tooltip="跳转前确认启动"
                data-operation-description="跳转前启动目标应用。打开任务前先启动对应应用；关闭后只发深链，不再先确认目标应用已打开。"
              >
                <span><strong>跳转前确认启动</strong></span>
                <input type="checkbox" :checked="snapshot.settings.openLaunchesTarget" @change="update({ openLaunchesTarget: ($event.target as HTMLInputElement).checked })" />
                <i />
              </label>
              <button type="button" class="codex-tip" aria-label="接入来源说明" data-operation-tooltip="接入来源" data-operation-description="各来源独立开关。开启 Claude / Cursor 时会自动注册事件钩子，关闭时自动移除。" data-tip="各来源独立开关。开启 Claude / Cursor 时会自动注册事件钩子，关闭时自动移除。">i</button>
            </div>
          </div>
          <div class="codex-runtime-switch-grid">
            <label class="codex-switch-row codex-switch-row--runtime" :class="{ 'is-active': snapshot.settings.providers.claude }">
              <span><strong>Claude Code</strong><small>{{ snapshot.settings.providers.claude ? '已启用 · 自动注册钩子' : '未启用' }}</small></span>
              <input type="checkbox" :checked="snapshot.settings.providers.claude" @change="toggleClaude(($event.target as HTMLInputElement).checked)" />
              <i />
            </label>
            <label class="codex-switch-row codex-switch-row--runtime" :class="{ 'is-active': snapshot.settings.providers.cursor }">
              <span><strong>Cursor Agent</strong><small>{{ snapshot.settings.providers.cursor ? '已启用 · 自动注册钩子' : '未启用' }}</small></span>
              <input type="checkbox" :checked="snapshot.settings.providers.cursor" @change="toggleCursor(($event.target as HTMLInputElement).checked)" />
              <i />
            </label>
            <label class="codex-switch-row codex-switch-row--runtime" :class="{ 'is-active': snapshot.settings.providers.orca }">
              <span><strong>Orca</strong><small>{{ snapshot.settings.providers.orca ? '已启用' : '未启用' }}</small></span>
              <input type="checkbox" :checked="snapshot.settings.providers.orca" @change="toggleOrca(($event.target as HTMLInputElement).checked)" />
              <i />
            </label>
            <label v-if="snapshot.settings.providers.claude" class="codex-switch-row codex-switch-row--runtime" :class="{ 'is-active': snapshot.settings.claudeAppQuotaAccess }">
              <span><strong>Claude App 额度</strong><small>读取 Claude App 侧额度</small></span>
              <input type="checkbox" :checked="snapshot.settings.claudeAppQuotaAccess" @change="update({ claudeAppQuotaAccess: ($event.target as HTMLInputElement).checked, claudeQuotaFallback: false })" />
              <i />
            </label>
          </div>
        </article>

        <article class="codex-panel codex-settings-section codex-runtime-panel codex-runtime-panel--quota">
          <div class="codex-panel-title codex-runtime-panel-head">
            <div class="codex-runtime-panel-title">
              <span class="codex-runtime-panel-icon" aria-hidden="true"><RefreshCw :size="14" /></span>
              <div>
                <strong>额度刷新</strong>
                <small>自动轮询与 Magpie 接入</small>
              </div>
            </div>
          </div>
          <div class="codex-runtime-quota-card">
            <label class="codex-runtime-metric">
              <span>刷新间隔</span>
              <div class="codex-runtime-metric-input">
                <input class="codex-number codex-number--compact" type="number" :min="CODEX_MIN_QUOTA_REFRESH_SECONDS" :max="CODEX_MAX_QUOTA_REFRESH_SECONDS" step="1" :value="snapshot.settings.quotaRefreshSeconds" @change="update({ quotaRefreshSeconds: Number(($event.target as HTMLInputElement).value) })" />
                <em>秒</em>
              </div>
            </label>
            <label class="codex-switch-row codex-switch-row--runtime codex-switch-row--runtime-inline" :class="{ 'is-active': snapshot.settings.magpieQuotaAccess }" title="开启后接入 Magpie 读数；关闭后仅保留本地额度。Cursor 格标签请到外观主题中编辑。">
              <span><strong>Magpie 额度</strong><small>{{ snapshot.settings.magpieQuotaAccess ? '已接入 Magpie 读数' : '关闭后仅保留本地额度' }}</small></span>
              <input type="checkbox" :checked="snapshot.settings.magpieQuotaAccess" @change="update({ magpieQuotaAccess: ($event.target as HTMLInputElement).checked })" />
              <i />
            </label>
          </div>
        </article>

        <article v-if="snapshot.runtimeDiagnostics" class="codex-panel codex-settings-section codex-runtime-panel codex-runtime-log-panel">
          <div class="codex-panel-title codex-runtime-panel-head">
            <div class="codex-runtime-panel-title">
              <span class="codex-runtime-panel-icon" aria-hidden="true"><Activity :size="14" /></span>
              <div>
                <strong>诊断日志</strong>
                <small v-if="runtimeDiagnosticsSummary">事件 {{ runtimeDiagnosticsSummary.events }} · 慢 {{ runtimeDiagnosticsSummary.slow }} · 落盘 {{ runtimeDiagnosticsSummary.files }} 文件</small>
              </div>
            </div>
            <span :class="`codex-log-badge is-${snapshot.runtimeDiagnostics.status}`">{{ runtimeDiagnosticsSummary?.level }}</span>
          </div>
          <div class="codex-runtime-log-controls codex-runtime-log-controls--compact" role="group" aria-label="诊断日志">
            <label class="codex-runtime-log-toggle">
              <input type="checkbox" aria-label="启用诊断日志" :checked="snapshot.runtimeDiagnostics.settings.enabled" @change="configureRuntimeDiagnostics({ enabled: ($event.target as HTMLInputElement).checked })" />
              <span><strong>{{ snapshot.runtimeDiagnostics.settings.enabled ? '已开启' : '已关闭' }}</strong><small>记录运行 ID、Provider 状态与耗时</small></span>
            </label>
            <label class="codex-runtime-log-level" for="codex-runtime-diagnostics-level">
              <span>级别</span>
              <select id="codex-runtime-diagnostics-level" :value="snapshot.runtimeDiagnostics.settings.level" @change="configureRuntimeDiagnostics({ level: ($event.target as HTMLSelectElement).value as RuntimeDiagnosticsLevel })">
                <option value="error">error</option>
                <option value="info">info</option>
                <option value="debug">debug</option>
              </select>
            </label>
            <div class="codex-runtime-log-actions codex-runtime-log-actions--compact">
              <button type="button" :disabled="!snapshot.runtimeDiagnostics.activeFile" @click="emit('dispatch', 'runtime.logs.openFile')">打开文件</button>
              <button type="button" @click="emit('dispatch', 'runtime.logs.openDirectory')">目录</button>
              <button type="button" class="danger" :disabled="snapshot.runtimeDiagnostics.storage.fileCount === 0" @click="emit('dispatch', 'runtime.logs.clear')">清空</button>
            </div>
          </div>
        </article>
      </div>
    </div>
    </section>
    <DialogShell v-if="appearanceGuard" panel-class="confirm-layer appearance-unsaved-dialog" data-role="appearance-unsaved-confirm" label="外观修改确认" @close="cancelAppearanceGuard">
      <h2>{{ appearanceGuard === 'name' ? '主题名称有未保存修改' : appearanceGuard === 'switch' ? '切换前处理当前外观' : '本次外观有修改' }}</h2>
      <p>{{ appearanceGuard === 'name' ? '可以保存名称、放弃本次名称修改，或继续编辑。' : '外观已即时生效；可以保存到主题、恢复本次修改，或继续编辑。' }}</p>
      <div class="confirm-actions appearance-unsaved-actions">
        <button type="button" @click="cancelAppearanceGuard">继续编辑</button>
        <button type="button" @click="discardAppearanceGuard">{{ appearanceGuard === 'name' ? '放弃名称' : appearanceGuard === 'switch' ? '放弃并切换' : '恢复修改' }}</button>
        <button type="button" class="primary" @click="saveAppearanceGuard">保存</button>
      </div>
    </DialogShell>
  </section>
</template>
