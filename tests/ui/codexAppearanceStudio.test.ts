// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick, reactive } from 'vue'
import CodexAppearanceStudio from '../../src/components/CodexAppearanceStudio.vue'
import CodexCardColorDialog from '../../src/components/CodexCardColorDialog.vue'
import OperationTooltipLayer from '../../src/components/OperationTooltipLayer.vue'
import { defaultCodexSettings, emptyCodexConfig, emptyCodexEnvironment, emptyCodexModelCatalog, emptyCodexQuota } from '../../src/domain/codex'
import { emptyClaudeEnvironment, emptyClaudeQuota } from '../../src/domain/claude'
import { emptyCompanionTaskPackage } from '../../src/domain/companionTaskPackage'
import type { CodexRuntimeView } from '../../src/runtime/codexController'

function snapshot(): CodexRuntimeView {
  const settings = defaultCodexSettings()
  settings.providers.cursor = true
  return { settings, quota: emptyCodexQuota(), claudeQuota: emptyClaudeQuota(), claudeEnvironment: emptyClaudeEnvironment(), taskState: { dynamic: { compactCounts: { input: 1, active: 2, unread: 0 } } } } as unknown as CodexRuntimeView
}

function remoteLimitSnapshot(source = snapshot()): CodexRuntimeView {
  source.settings.providers = { codex: true, claude: false, cursor: false, orca: false }
  source.settings.magpieQuotaAccess = true
  source.quota = { ...emptyCodexQuota('ok'), plan: ' Free ' }
  source.companion = {
    providers: source.settings.providers,
    claudeQuota: source.claudeQuota,
    claudeEnvironment: source.claudeEnvironment,
    magpieQuota: {
      status: 'ok', updatedAt: 1, providers: [{
        provider: 'office/~keys', kind: 'plan',
        windows: [{ name: 'Spend this week', amount: 6.3, limit: 10, unit: 'USD' }]
      }]
    }
  }
  return source
}

const mountedHarnesses: Array<{ unmount: () => void }> = []
afterEach(() => {
  for (const wrapper of mountedHarnesses.splice(0)) wrapper.unmount()
  vi.useRealTimers()
})

function configurationSnapshot(): CodexRuntimeView {
  const initial = snapshot()
  return {
    ...initial,
    environment: emptyCodexEnvironment(),
    floatHost: {},
    taskSnapshot: emptyCompanionTaskPackage(initial.settings.providers),
    config: emptyCodexConfig(),
    modelCatalog: emptyCodexModelCatalog(),
    refreshing: false
  } as CodexRuntimeView
}

function appearancePreview(source: CodexRuntimeView, mode: 'water' | 'card') {
  vi.useFakeTimers()
  const wrapper = mount(CodexAppearanceStudio, { attachTo: document.body, props: { snapshot: source, mode } })
  const tooltip = mount(OperationTooltipLayer, { attachTo: document.body, props: { scopeSelector: '.appearance-studio' } })
  mountedHarnesses.push(wrapper, tooltip)
  return wrapper
}

function tooltipText() {
  return document.querySelector('[role="tooltip"]')?.textContent?.trim()
}

async function pointAtPart(target: { element: Element; trigger: (event: 'pointermove') => Promise<void> }) {
  const hit = vi.spyOn(document, 'elementFromPoint').mockReturnValue(target.element)
  try {
    await target.trigger('pointermove')
    await vi.advanceTimersByTimeAsync(200)
  } finally {
    hit.mockRestore()
  }
}

async function leavePreview() {
  document.dispatchEvent(new Event('pointerleave'))
  await nextTick()
}

async function appearancePage() {
  const { default: CodexPage } = await import('../../src/pages/CodexPage.vue')
  const source = reactive(configurationSnapshot())
  const wrapper = mount(CodexPage, { attachTo: document.body, props: {
    snapshot: source,
    onDispatch: (action: string, args?: { settings?: Partial<typeof source.settings> }) => {
      if (action === 'codex.settings.update' && args?.settings) Object.assign(source.settings, args.settings)
    }
  } })
  mountedHarnesses.push(wrapper)
  await wrapper.get('#codex-config-tab-water').trigger('click')
  return { source, wrapper }
}

async function escapeAppearance(options: KeyboardEventInit = {}) {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, ...options }))
  await nextTick()
}

function selectedText(select: HTMLSelectElement) {
  return select.selectedOptions[0]?.textContent?.trim() || ''
}

describe('unified appearance editor', () => {
  it('leaves modified and composing theme commands alone and still supports plain menu keys', async () => {
    const { wrapper, source } = await appearancePage()
    const tab = wrapper.get('#codex-config-tab-water')
    await tab.trigger('keydown', { key: 'ArrowRight', metaKey: true })
    expect(tab.attributes('aria-selected')).toBe('true')
    await wrapper.get('[aria-label="主题操作"]').trigger('click')
    const item = wrapper.get<HTMLButtonElement>('[data-theme-action="saveAs"]')
    item.element.focus()
    const listener = vi.fn()
    wrapper.element.addEventListener('keydown', listener)
    for (const init of [
      { key: 'ArrowDown', altKey: true }, { key: 'ArrowUp', metaKey: true },
      { key: 'Enter', shiftKey: true }, { key: 'Enter', isComposing: true }
    ]) {
      const event = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true })
      item.element.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
    }
    expect(listener).toHaveBeenCalledTimes(4)
    expect(document.activeElement).toBe(item.element)
    expect(wrapper.find('.appearance-theme-naming').exists()).toBe(false)
    await item.trigger('keydown', { key: 'ArrowUp' })
    expect(document.activeElement).toBe(wrapper.get('[data-theme-action="save"]').element)
    await item.trigger('keydown', { key: 'Enter' })
    const input = wrapper.get('.appearance-theme-naming input')
    await input.setValue('Test')
    await input.trigger('keydown', { key: 'Enter', altKey: true })
    expect(source.settings.savedThemePresets).toHaveLength(0)
  })

  it('limits color dialog handling to exact shortcuts, unwinding swatches before the dialog', async () => {
    const wrapper = mount(CodexCardColorDialog, { attachTo: document.body, props: { colors: defaultCodexSettings().colors } })
    mountedHarnesses.push(wrapper)
    await nextTick()
    const board = wrapper.get('.codex-color-board')
    const listener = vi.fn()
    wrapper.element.addEventListener('keydown', listener)
    for (const init of [
      { key: 'Escape', altKey: true }, { key: 'Escape', shiftKey: true }, { key: 'Escape', isComposing: true },
      { key: 'Tab', ctrlKey: true }, { key: 'ArrowUp', metaKey: true }
    ]) {
      const event = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true })
      board.element.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
    }
    expect(listener).toHaveBeenCalledTimes(5)
    await board.trigger('keydown', { key: 'Home' })
    await board.trigger('keydown', { key: 'ArrowRight', shiftKey: true })
    expect(board.attributes('aria-valuenow')).toBe('5')
    await wrapper.get('.codex-card-color-swatch').trigger('click')
    const option = wrapper.get('[role="option"]')
    await option.trigger('keydown', { key: 'Escape', metaKey: true })
    expect(wrapper.find('[role="listbox"]').exists()).toBe(true)
    await option.trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('[role="listbox"]').exists()).toBe(false)
    expect(wrapper.emitted('cancel')).toBeUndefined()
    await board.trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('cancel')).toHaveLength(1)
  })

  it('passes through tab keys, modifiers and modified arrows while keeping preview rotation local', async () => {
    const wrapper = appearancePreview(snapshot(), 'water')
    const stage = wrapper.get('.appearance-studio-stage')
    const button = stage.get('.appearance-studio-tabs button')
    const listener = vi.fn()
    wrapper.element.addEventListener('keydown', listener)
    for (const [target, init] of [
      [button, { key: 'Shift', shiftKey: true }], [button, { key: 'ArrowLeft' }],
      [stage, { key: 'ArrowRight', altKey: true }], [stage, { key: 'Home', metaKey: true }],
      [stage, { key: 'ArrowUp', isComposing: true }]
    ] as const) {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
      target.element.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
    }
    expect(listener).toHaveBeenCalledTimes(5)
    const rotate = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
    stage.element.dispatchEvent(rotate)
    expect(rotate.defaultPrevented).toBe(true)
    expect(listener).toHaveBeenCalledTimes(5)
  })

  it('shares the remote Magpie limit reading and restores the normal display when another provider is enabled', async () => {
    const source = reactive(remoteLimitSnapshot())
    const wrapper = mount(CodexAppearanceStudio, { props: { snapshot: source, mode: 'water' } })
    mountedHarnesses.push(wrapper)
    const ball = wrapper.get('.appearance-complete .codex-water-ball')
    expect(ball.get('.codex-water-ball__value strong').text()).toBe('37%')
    expect(ball.attributes('style')).toContain('--weekly-ring: 37')
    expect(wrapper.get('.appearance-studio-stage').attributes('aria-label')).toContain('上限 10 USD')
    expect(ball.find('.codex-water-ball__liquid').exists()).toBe(false)
    source.settings.providers.cursor = true
    await nextTick()
    expect(ball.get('.codex-water-ball__value').text()).not.toContain('37%')
    expect(wrapper.find('.codex-water-ball__ring').exists()).toBe(false)
    expect(wrapper.get('.appearance-studio-stage').attributes('aria-label')).not.toContain('上限 10 USD')
  })

  it('feeds the remote limit into the configuration page preview and preserves explicit zero agent quota', async () => {
    const { source, wrapper } = await appearancePage()
    remoteLimitSnapshot(source)
    await nextTick()
    expect(wrapper.get('.appearance-complete .codex-water-ball__value strong').text()).toBe('37%')
    expect(wrapper.get('.appearance-studio-stage').attributes('aria-label')).toContain('上限 10 USD')
    const preview = wrapper.get('.codex-water-appearance-preview')
    expect(preview.attributes('role')).toBe('img')
    expect(preview.attributes('aria-label')).toContain('上限 10 USD')
    source.companion!.magpieQuota!.providers.push({
      provider: 'remote-magpie/grok', windows: [{ name: '7 days', remaining: 0 }]
    })
    await nextTick()
    expect(wrapper.get('.appearance-complete .codex-water-ball__value').text()).not.toContain('37%')
    expect(wrapper.find('.codex-water-ball__ring').exists()).toBe(false)
    expect(preview.attributes('role')).toBe('img')
    expect(preview.attributes('aria-label')).not.toContain('上限 10 USD')
  })

  it('shows only the pointed part name and keeps selection after hover ends', async () => {
    const wrapper = appearancePreview(snapshot(), 'water')
    const select = wrapper.get('[aria-label="选择配置部件"]')
    expect((select.element as HTMLSelectElement).value).toBe('')
    expect(wrapper.get('.appearance-complete').classes()).toEqual(['appearance-complete'])
    await wrapper.get('.appearance-assembly').trigger('click')
    expect(wrapper.findAll('.appearance-layer.selected')).toHaveLength(0)
    expect(tooltipText()).toBeUndefined()
    await pointAtPart(wrapper.get('.layer-track .codex-water-ball__ring .track'))
    expect(tooltipText()).toBe('环形轨道 · 示例')
    expect(wrapper.get('.layer-track .appearance-part-key').attributes('aria-label')).toBe('环形轨道，示例')
    expect((select.element as HTMLSelectElement).value).toBe('')
    await leavePreview()
    expect(tooltipText()).toBeUndefined()
    await select.setValue('ring')
    expect(wrapper.get('.layer-ring').classes()).toContain('selected')
    expect(wrapper.findAll('.appearance-layer.selected')).toHaveLength(1)
    await wrapper.get('.layer-liquid .codex-water-ball__liquid').trigger('click')
    expect((select.element as HTMLSelectElement).value).toBe('liquid')
    expect(wrapper.get('.layer-liquid').classes()).toContain('selected')
    expect(wrapper.get('.layer-ring').classes()).not.toContain('selected')
  })
  it('does not select a part after rotating the model', async () => {
    const wrapper = mount(CodexAppearanceStudio, { props: { snapshot: snapshot(), mode: 'water' } })
    const surface = wrapper.get('.appearance-complete .codex-water-ball__surface')
    await surface.trigger('pointerdown', { button: 0, clientX: 10, clientY: 10 })
    await surface.trigger('pointermove', { buttons: 1, clientX: 40, clientY: 10 })
    await surface.trigger('pointerup')
    await surface.trigger('click')
    expect((wrapper.get('[aria-label="选择配置部件"]').element as HTMLSelectElement).value).toBe('')
    wrapper.unmount()
  })
  it('reveals the focused water part name and keeps its selection after blur', async () => {
    const wrapper = appearancePreview(snapshot(), 'water')
    expect(tooltipText()).toBeUndefined()
    const reading = wrapper.get('.appearance-complete .appearance-part-key[data-part="reading"]')
    expect(reading.attributes('aria-label')).toBe('读数文字')
    await reading.trigger('focusin')
    expect(tooltipText()).toBe('读数文字')
    await reading.trigger('click')
    expect((wrapper.get('[aria-label="选择配置部件"]').element as HTMLSelectElement).value).toBe('reading')
    await reading.trigger('focusout')
    expect(tooltipText()).toBeUndefined()
    expect(wrapper.get('.appearance-complete').classes()).toContain('selected-reading')
  })
  it('shows the pointed name on an assembled model and hides it on leave', async () => {
    const wrapper = appearancePreview(snapshot(), 'water')
    const surface = wrapper.get('.appearance-complete .codex-water-ball__surface')
    await pointAtPart(surface)
    expect(tooltipText()).toBe('球体底色')
    await leavePreview()
    expect(tooltipText()).toBeUndefined()
  })
  it('does not replace a real zero reading with a sample when parts are exploded', async () => {
    const source = snapshot()
    const short = { remainingPercent: 0, resetAt: null, windowMinutes: 300 }
    const weekly = { remainingPercent: 0, resetAt: null, windowMinutes: 10080 }
    const quota = emptyCodexQuota('ok')
    source.quota = { ...quota, short, weekly, normal: { ...quota.normal, short, weekly } }
    const wrapper = appearancePreview(source, 'water')
    await wrapper.get('.appearance-assembly').trigger('click')
    expect(wrapper.get('.layer-liquid .codex-water-ball').attributes('style')).toContain('--water-level: 0%')
    expect(wrapper.get('.layer-ring .codex-water-ball').attributes('style')).toContain('--weekly-ring: 0')
    await pointAtPart(wrapper.get('.layer-ring .codex-water-ball__ring .track'))
    expect(tooltipText()).toBe('额度环')
  })
  it('marks a real badge and reports parts missing from the current model', async () => {
    const wrapper = mount(CodexAppearanceStudio, { props: { snapshot: snapshot(), mode: 'water' } })
    const select = wrapper.get('[aria-label="选择配置部件"]')
    await select.setValue('active')
    expect(wrapper.get('.appearance-counter.active').classes()).toContain('selected')
    await select.setValue('unread')
    expect(wrapper.find('.appearance-counter.unread').exists()).toBe(false)
    expect(wrapper.get('.appearance-unrepresented').text()).toContain('当前未显示')
    expect(wrapper.findAll('.appearance-counter.selected')).toHaveLength(0)
    wrapper.unmount()
  })
  it('keeps card hover and dropdown selection on the matching part', async () => {
    const source = snapshot()
    const quota = emptyCodexQuota('ok')
    const weekly = { remainingPercent: 65, resetAt: Date.now() + 60_000, windowMinutes: 10080 }
    source.quota = { ...quota, weekly, normal: { ...quota.normal, weekly } }
    const wrapper = appearancePreview(source, 'card')
    const select = wrapper.get('[aria-label="选择配置部件"]')
    expect(wrapper.findAll('.appearance-card .selected')).toHaveLength(0)
    await pointAtPart(wrapper.get('.appearance-card-search'))
    expect(tooltipText()).toBe('次文字')
    await leavePreview()
    expect(tooltipText()).toBeUndefined()
    await select.setValue('codexQuota')
    expect(wrapper.get('.appearance-card-quota').classes()).toContain('selected')
    expect(wrapper.findAll('.appearance-card .selected')).toHaveLength(1)
    await wrapper.get('.appearance-card-task').trigger('click')
    expect((select.element as HTMLSelectElement).value).toBe('foreground')
    expect(wrapper.get('.appearance-card-quota').classes()).not.toContain('selected')
    await select.setValue('border')
    expect(wrapper.get('.appearance-card-surface').classes()).toContain('selected')
    expect(wrapper.find('.appearance-unrepresented').exists()).toBe(false)
    await wrapper.get('.appearance-border-hit.top').trigger('click')
    expect((select.element as HTMLSelectElement).value).toBe('border')
    await select.setValue('surfaceRaised')
    expect(wrapper.get('.appearance-card').classes()).toContain('selected-raised')
    await select.setValue('focus')
    expect(wrapper.findAll('.appearance-card .selected')).toHaveLength(0)
    expect(wrapper.get('.appearance-unrepresented').text()).toContain('当前未显示')
    await select.setValue('')
    expect(wrapper.find('.appearance-unrepresented').exists()).toBe(false)
    expect(wrapper.findAll('.appearance-card .selected')).toHaveLength(0)
  })
  it('uses the actual water component and edits a selected color through the settings action', async () => {
    const source = snapshot(), wrapper = mount(CodexAppearanceStudio, { props: { snapshot: source, mode: 'water' } })
    expect(wrapper.find('.appearance-complete .codex-water-ball').exists()).toBe(true)
    expect(wrapper.get('.appearance-counter.active').text()).toBe('2')
    await wrapper.get('.appearance-assembly').trigger('click')
    expect(wrapper.findAll('.appearance-layer')).toHaveLength(5)
    await wrapper.get('.layer-liquid .codex-water-ball__liquid').trigger('click')
    expect((wrapper.get('[aria-label="选择配置部件"]').element as HTMLSelectElement).value).toBe('liquid')
    await wrapper.get('[aria-label="选择 #3B8FD4"]').trigger('click')
    const event = wrapper.emitted('dispatch')?.at(-1)
    expect(event?.[0]).toBe('codex.settings.update')
    expect((event?.[1] as { settings: { waterAppearance: { inner: { fillColorA: string } } } }).settings.waterAppearance.inner.fillColorA).toBe('#3B8FD4')
    await wrapper.get('.appearance-part-actions button:last-child').trigger('click')
    expect(wrapper.get('.appearance-assembly').text()).toBe('聚合')
    wrapper.unmount()
  })
  it('outlines the hovered part without changing the selection', async () => {
    const wrapper = mount(CodexAppearanceStudio, { props: { snapshot: snapshot(), mode: 'water' } })
    const select = wrapper.get('[aria-label="选择配置部件"]')
    const badge = wrapper.get('.appearance-counter.active')
    await badge.trigger('pointermove')
    expect(badge.classes()).toContain('pointed')
    expect(badge.classes()).not.toContain('selected')
    expect((select.element as HTMLSelectElement).value).toBe('')
    await wrapper.get('.appearance-studio-stage').trigger('pointerleave')
    expect(wrapper.find('.appearance-counter.pointed').exists()).toBe(false)

    await wrapper.get('.appearance-assembly').trigger('click')
    await select.setValue('ring')
    await wrapper.get('.layer-liquid .codex-water-ball__liquid').trigger('pointermove')
    expect(wrapper.get('.layer-ring').classes()).toContain('selected')
    expect(wrapper.get('.layer-ring').classes()).not.toContain('pointed')
    expect(wrapper.get('.layer-liquid').classes()).toContain('pointed')
    expect((select.element as HTMLSelectElement).value).toBe('ring')
    wrapper.unmount()
  })
  it('drops the hover outline while the model is rotating', async () => {
    const wrapper = mount(CodexAppearanceStudio, { props: { snapshot: snapshot(), mode: 'water' } })
    const badge = wrapper.get('.appearance-counter.active')
    await badge.trigger('pointermove')
    expect(badge.classes()).toContain('pointed')
    await badge.trigger('pointerdown', { button: 0, clientX: 10, clientY: 10 })
    await badge.trigger('pointermove', { buttons: 1, clientX: 40, clientY: 10 })
    expect(badge.classes()).not.toContain('pointed')
    wrapper.unmount()
  })
  it('outlines a hovered card part without selecting it', async () => {
    const wrapper = mount(CodexAppearanceStudio, { props: { snapshot: snapshot(), mode: 'card' } })
    const search = wrapper.get('.appearance-card-search')
    await search.trigger('pointermove')
    expect(search.classes()).toContain('pointed')
    expect(search.classes()).not.toContain('selected')
    expect((wrapper.get('[aria-label="选择配置部件"]').element as HTMLSelectElement).value).toBe('')
    wrapper.unmount()
  })
  it('keeps Cursor theme color read-only and uses enabled sources', async () => {
    const source = snapshot(), wrapper = mount(CodexAppearanceStudio, { props: { snapshot: source, mode: 'card' } })
    const selector = wrapper.get('[aria-label="选择配置部件"]')
    expect(selector.text()).toContain('Cursor 额度（只读）')
    expect(selector.text()).not.toContain('Claude 额度')
    await selector.setValue('cursorQuota')
    expect(wrapper.get('.appearance-readonly').text()).toContain('只读')
    expect(wrapper.get('[aria-label="色相"]').attributes('disabled')).toBeDefined()
    expect(wrapper.emitted('dispatch')).toBeUndefined()
    wrapper.unmount()
  })
})

describe('appearance theme persistence in configuration', () => {
  it('normalizes saved counter colors and the backup marker without changing old presets', async () => {
    const { normalizeCodexSettings } = await import('../../src/domain/codex')
    const settings = defaultCodexSettings()
    const base = { id: 'theme-1', name: '测试', colors: settings.colors, waterAppearance: settings.waterAppearance, expandedCardAppearance: settings.expandedCardAppearance, createdAt: 1, updatedAt: 2 }
    const result = normalizeCodexSettings({ ...settings, savedThemePresets: [{ ...base, counterColors: { input: '#ABCDEF', active: '#112233', unread: '#445566' }, alternate: true }, { ...base, id: 'old', name: '旧方案' }] })
    expect(result.savedThemePresets.find(p => p.id === 'theme-1')).toMatchObject({ alternate: true, counterColors: { input: '#ABCDEF', active: '#112233', unread: '#445566' } })
    expect(result.savedThemePresets.find(p => p.id === 'old')?.counterColors).toBeUndefined()
    expect(result.savedThemePresets.find(p => p.id === 'old')?.magpieQuotaGridCursorPrimaryLabel).toBeUndefined()
  })
})

it('moves display style controls into appearance and keeps shortcuts readable', async () => {
  const { default: CodexPage } = await import('../../src/pages/CodexPage.vue')
  const source = configurationSnapshot()
  const wrapper = mount(CodexPage, { props: { snapshot: source } })
  expect(wrapper.find('.codex-hero-actions .codex-style-switch').exists()).toBe(false)
  expect(wrapper.find('.codex-shortcut-stack').exists()).toBe(true)
  expect(wrapper.get('.codex-hotkey-row small').classes()).not.toContain('codex-sr-only')
  await wrapper.get('#codex-config-tab-water').trigger('click')
  expect(wrapper.find('.codex-appearance-title-actions .codex-style-switch').exists()).toBe(false)
  expect(wrapper.find('.codex-appearance-advanced-actions .codex-style-switch').exists()).toBe(true)
  expect(wrapper.find('.codex-theme-toolbar').exists()).toBe(false)
  expect(wrapper.find('[aria-label="选择主题"]').exists()).toBe(true)
  expect(wrapper.find('[aria-label="主题操作"]').exists()).toBe(true)
  expect(wrapper.get('.codex-appearance-advanced summary').text()).toContain('更多选择')
  expect(wrapper.find('.appearance-studio').exists()).toBe(true)
  wrapper.unmount()
})

it('saves and renames a theme while retaining existing backup data', async () => {
  const { default: CodexPage } = await import('../../src/pages/CodexPage.vue')
  const source = reactive(configurationSnapshot())
  const oldBackup = { id: 'legacy-backup', name: '旧备选', colors: { ...source.settings.colors, water: '#010203' }, waterAppearance: source.settings.waterAppearance, expandedCardAppearance: source.settings.expandedCardAppearance, alternate: true, createdAt: 1, updatedAt: 1 }
  source.settings.savedThemePresets = [oldBackup]
  const wrapper = mount(CodexPage, { props: { snapshot: source } })
  await wrapper.get('#codex-config-tab-water').trigger('click')
  expect(wrapper.find('.appearance-studio').exists()).toBe(true)
  const themeSelect = wrapper.get('[aria-label="选择主题"]')
  const actionTrigger = wrapper.get('[aria-label="主题操作"]')
  await actionTrigger.trigger('click')
  expect(wrapper.find('[data-theme-action="backup"]').exists()).toBe(false)
  await wrapper.get('[data-theme-action="saveAs"]').trigger('click')
  const input = wrapper.get('.codex-theme-name input')
  await input.setValue('方案 A')
  await input.trigger('keydown', { key: 'Enter' })
  let last = wrapper.emitted('dispatch')?.at(-1) as [string, { settings: Partial<typeof source.settings> }]
  expect(last[0]).toBe('codex.settings.update')
  expect(last[1].settings.savedThemePresets?.[0]).toMatchObject({ name: '方案 A', counterColors: source.settings.counterColors })
  expect(last[1].settings.savedThemePresets?.find(item => item.id === 'legacy-backup')).toMatchObject({ name: '旧备选', alternate: true })
  Object.assign(source.settings, last[1].settings); await nextTick()
  const activeBefore = (themeSelect.element as HTMLSelectElement).value
  await actionTrigger.trigger('click')
  await wrapper.get('[data-theme-action="rename"]').trigger('click')
  await wrapper.get('.codex-theme-name input').setValue('新名称')
  await wrapper.get('.codex-theme-name input').trigger('keydown', { key: 'Enter' })
  last = wrapper.emitted('dispatch')?.at(-1) as [string, { settings: Partial<typeof source.settings> }]
  expect(last[1].settings.savedThemePresets?.find(x => x.id === activeBefore.slice('saved:'.length))?.name).toBe('新名称')
  expect(last[1].settings.savedThemePresets?.find(item => item.id === 'legacy-backup')).toMatchObject({ name: '旧备选', alternate: true })
  wrapper.unmount()
})

it('remembers more-selection open state across remounts', async () => {
  const { default: CodexPage } = await import('../../src/pages/CodexPage.vue')
  localStorage.removeItem('eypc.codex.appearance-advanced-open')
  const source = configurationSnapshot()
  const first = mount(CodexPage, { props: { snapshot: source } })
  await first.get('#codex-config-tab-water').trigger('click')
  expect(first.get('.codex-appearance-advanced').attributes('open')).toBeUndefined()
  const details = first.get('.codex-appearance-advanced')
  ;(details.element as HTMLDetailsElement).open = true
  await details.trigger('toggle')
  expect(localStorage.getItem('eypc.codex.appearance-advanced-open')).toBe('1')
  first.unmount()
  const second = mount(CodexPage, { props: { snapshot: source } })
  await second.get('#codex-config-tab-water').trigger('click')
  expect(second.get('.codex-appearance-advanced').attributes('open')).toBeDefined()
  second.unmount()
  localStorage.removeItem('eypc.codex.appearance-advanced-open')
})

describe('appearance toolbar and edit-session behavior', () => {
  it('shows the active built-in theme name even when it is outside the four common presets', async () => {
    const { source, wrapper } = await appearancePage()
    const { CODEX_THEME_PRESETS } = await import('../../src/domain/codexAppearance')
    const seaSalt = CODEX_THEME_PRESETS.find(item => item.id === 'sea-salt')!
    Object.assign(source.settings, { colors: seaSalt.colors, waterAppearance: seaSalt.waterAppearance, expandedCardAppearance: seaSalt.expandedCardAppearance })
    await nextTick()
    expect(selectedText(wrapper.get('[aria-label="选择主题"]').element as HTMLSelectElement)).toBe('海盐')
  })

  it('retains the complete selected theme name in the selector hint', async () => {
    const { source, wrapper } = await appearancePage()
    const name = '外观主题完整名称'.repeat(4)
    source.settings.savedThemePresets = [{ id: 'long-theme', name, colors: source.settings.colors, waterAppearance: source.settings.waterAppearance, expandedCardAppearance: source.settings.expandedCardAppearance, createdAt: 1, updatedAt: 1 }]
    await nextTick()
    const select = wrapper.get('[aria-label="选择主题"]')
    await select.setValue('saved:long-theme')
    expect(select.attributes('data-operation-tooltip')).toBe(name)
    expect(selectedText(select.element as HTMLSelectElement)).toBe(name)
  })

  it('places controls in the preview and keeps part names in the selector only', async () => {
    const { wrapper } = await appearancePage()
    expect(wrapper.get('.appearance-studio-stage .appearance-studio-tabs').text()).toContain('水球')
    const selector = wrapper.get('[aria-label="选择配置部件"]')
    expect(selectedText(selector.element as HTMLSelectElement)).toBe('选择')
    await selector.setValue('liquid')
    expect(selectedText(selector.element as HTMLSelectElement)).toBe('液体')
    expect(wrapper.get('.appearance-studio-editor').text()).toContain('液体配色')
    expect(wrapper.find('.appearance-color-heading').exists()).toBe(false)
    await wrapper.get('.appearance-assembly').trigger('click')
    await wrapper.get('.layer-ring .codex-water-ball__ring .value').trigger('click')
    expect(selectedText(selector.element as HTMLSelectElement)).toBe('额度环')
    expect(wrapper.get('.layer-ring').classes()).toContain('selected')
    expect(wrapper.find('.codex-appearance-advanced-title [aria-label="外观配置说明"]').exists()).toBe(true)
    const styleSwitch = wrapper.get('.codex-appearance-advanced-actions .codex-style-switch')
    expect(styleSwitch.text()).toContain('水球')
    expect(styleSwitch.text()).toContain('卡片')
    expect(styleSwitch.text()).toContain('贴边线')
  })

  it('opens on hover, keeps a typed name after leaving, and respects composition Enter', async () => {
    const { source, wrapper } = await appearancePage()
    await wrapper.get('.appearance-theme-actions').trigger('pointerenter')
    expect(wrapper.find('[role="menu"]').exists()).toBe(true)
    await wrapper.get('[data-theme-action="saveAs"]').trigger('pointerenter')
    const input = wrapper.get('.appearance-theme-naming input')
    await input.setValue('悬停主题')
    await wrapper.get('.appearance-theme-actions').trigger('pointerleave')
    await new Promise(resolve => setTimeout(resolve, 220))
    expect((input.element as HTMLInputElement).value).toBe('悬停主题')
    await input.trigger('keydown', { key: 'Enter', isComposing: true })
    expect(source.settings.savedThemePresets).toHaveLength(0)
    await escapeAppearance({ isComposing: true })
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    await input.trigger('keydown', { key: 'Enter' })
    expect(source.settings.savedThemePresets[0].name).toBe('悬停主题')
    expect(wrapper.find('.appearance-theme-naming').exists()).toBe(false)
  })

  it('uses Enter only for the focused action and updates a selected saved theme directly', async () => {
    const { source, wrapper } = await appearancePage()
    await wrapper.get('[aria-label="选择配置部件"]').setValue('base')
    await wrapper.get('[aria-label="选择 #3B8FD4"]').trigger('click')
    const selector = wrapper.get('[aria-label="选择主题"]')
    expect(selectedText(selector.element as HTMLSelectElement)).toContain('已修改')
    await wrapper.get('[aria-label="十六进制颜色"]').trigger('keydown', { key: 'Enter' })
    expect(source.settings.savedThemePresets).toHaveLength(0)
    await wrapper.get('[aria-label="主题操作"]').trigger('click')
    await wrapper.get('[data-theme-action="saveAs"]').trigger('keydown', { key: 'Enter' })
    await wrapper.get('.appearance-theme-naming input').setValue('我的主题')
    await wrapper.get('.appearance-theme-naming input').trigger('keydown', { key: 'Enter' })
    expect(selectedText(selector.element as HTMLSelectElement)).toBe('我的主题')
    const id = source.settings.savedThemePresets[0].id
    await wrapper.get('[aria-label="选择 #E85A4F"]').trigger('click')
    expect(selectedText(selector.element as HTMLSelectElement)).toBe('我的主题 · 已修改')
    await wrapper.get('[aria-label="主题操作"]').trigger('click')
    await wrapper.get('[data-theme-action="save"]').trigger('keydown', { key: 'Enter' })
    expect(source.settings.savedThemePresets).toHaveLength(1)
    expect(source.settings.savedThemePresets[0]).toMatchObject({ id, name: '我的主题', colors: { water: '#E85A4F' } })
    expect(selectedText(selector.element as HTMLSelectElement)).toBe('我的主题')
  })

  it('unwinds name, menu and edit session with Escape and preserves unrelated external changes', async () => {
    const { source, wrapper } = await appearancePage()
    const originalWater = source.settings.colors.water
    await wrapper.get('[aria-label="选择配置部件"]').setValue('base')
    await wrapper.get('[aria-label="选择 #3B8FD4"]').trigger('click')
    source.settings.colors = { ...source.settings.colors, warning: '#654321' }
    await nextTick()
    await wrapper.get('[aria-label="主题操作"]').trigger('click')
    await wrapper.get('[data-theme-action="saveAs"]').trigger('click')
    await wrapper.get('.appearance-theme-naming input').setValue('尚未保存')
    await escapeAppearance()
    expect(wrapper.get('[role="dialog"]').text()).toContain('主题名称有未保存修改')
    await wrapper.findAll('[role="dialog"] button').find(button => button.text() === '继续编辑')!.trigger('click')
    expect((wrapper.get('.appearance-theme-naming input').element as HTMLInputElement).value).toBe('尚未保存')
    await escapeAppearance()
    await wrapper.findAll('[role="dialog"] button').find(button => button.text() === '放弃名称')!.trigger('click')
    expect(wrapper.find('.appearance-theme-naming').exists()).toBe(false)
    expect(wrapper.find('[role="menu"]').exists()).toBe(true)
    await escapeAppearance()
    expect(wrapper.find('[role="menu"]').exists()).toBe(false)
    await escapeAppearance()
    expect(wrapper.get('[role="dialog"]').text()).toContain('本次外观有修改')
    await wrapper.findAll('[role="dialog"] button').find(button => button.text() === '恢复修改')!.trigger('click')
    expect(source.settings.colors.water).toBe(originalWater)
    expect(source.settings.colors.warning).toBe('#654321')
    expect((wrapper.get('[aria-label="选择配置部件"]').element as HTMLSelectElement).value).toBe('')
  })

  it('asks before switching and can save the current edits under a name first', async () => {
    const { source, wrapper } = await appearancePage()
    await wrapper.get('[aria-label="选择配置部件"]').setValue('base')
    await wrapper.get('[aria-label="选择 #3B8FD4"]').trigger('click')
    const selector = wrapper.get('[aria-label="选择主题"]')
    const before = (selector.element as HTMLSelectElement).value
    await selector.setValue('builtin:graphite')
    expect(wrapper.get('[role="dialog"]').text()).toContain('切换前处理当前外观')
    await wrapper.findAll('[role="dialog"] button').find(button => button.text() === '继续编辑')!.trigger('click')
    expect((selector.element as HTMLSelectElement).value).toBe(before)
    expect(source.settings.colors.water).toBe('#3B8FD4')
    await selector.setValue('builtin:graphite')
    await wrapper.findAll('[role="dialog"] button').find(button => button.text() === '保存')!.trigger('click')
    await wrapper.get('.appearance-theme-naming input').setValue('切换前')
    await wrapper.get('.appearance-theme-naming input').trigger('keydown', { key: 'Enter' })
    expect(source.settings.savedThemePresets[0]).toMatchObject({ name: '切换前', colors: { water: '#3B8FD4' } })
    expect((selector.element as HTMLSelectElement).value).toBe('builtin:graphite')
    expect(selectedText(selector.element as HTMLSelectElement)).toBe('石墨')
    expect(source.settings.colors.water).toBe('#18212B')
  })

  it('does not switch themes or overwrite a conflicting external value during restore', async () => {
    const { source, wrapper } = await appearancePage()
    await wrapper.get('[aria-label="选择配置部件"]').setValue('base')
    await wrapper.get('[aria-label="选择 #3B8FD4"]').trigger('click')
    const selector = wrapper.get('[aria-label="选择主题"]')
    const before = (selector.element as HTMLSelectElement).value
    source.settings.colors = { ...source.settings.colors, water: '#ABCDEF' }
    await nextTick()
    await selector.setValue('builtin:graphite')
    await wrapper.findAll('[role="dialog"] button').find(button => button.text() === '放弃并切换')!.trigger('click')
    expect(source.settings.colors.water).toBe('#ABCDEF')
    expect((selector.element as HTMLSelectElement).value).toBe(before)
    expect(wrapper.get('[role="alert"]').text()).toContain('已保留这些外部值')
  })

  it('can discard part edits and apply the requested theme', async () => {
    const { source, wrapper } = await appearancePage()
    await wrapper.get('[aria-label="选择配置部件"]').setValue('base')
    await wrapper.get('[aria-label="选择 #3B8FD4"]').trigger('click')
    await wrapper.get('[aria-label="选择主题"]').setValue('builtin:graphite')
    await wrapper.findAll('[role="dialog"] button').find(button => button.text() === '放弃并切换')!.trigger('click')
    expect(source.settings.colors.water).toBe('#18212B')
    expect(selectedText(wrapper.get('[aria-label="选择主题"]').element as HTMLSelectElement)).toBe('石墨')
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    await escapeAppearance()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  })

  it('uses the selected theme as the new baseline for subsequent changes', async () => {
    const { source, wrapper } = await appearancePage()
    await wrapper.get('[aria-label="选择主题"]').setValue('builtin:graphite')
    await wrapper.get('[aria-label="选择配置部件"]').setValue('base')
    await wrapper.get('[aria-label="选择 #E85A4F"]').trigger('click')
    await escapeAppearance()
    await wrapper.findAll('[role="dialog"] button').find(button => button.text() === '恢复修改')!.trigger('click')
    expect(source.settings.colors.water).toBe('#18212B')
    expect(selectedText(wrapper.get('[aria-label="选择主题"]').element as HTMLSelectElement)).toBe('石墨')
  })

  it('saves Magpie grid labels with newly saved themes and keeps old presets compatible', async () => {
    const { source, wrapper } = await appearancePage()
    source.settings.magpieQuotaAccess = true
    await nextTick()
    await wrapper.get('[aria-label="选择配置部件"]').setValue('cursorGrid')
    await wrapper.get('.appearance-studio-editor input[maxlength="4"]').setValue('Q')
    await wrapper.get('.appearance-studio-editor input[maxlength="4"]').trigger('change')
    await wrapper.get('[aria-label="主题操作"]').trigger('click')
    await wrapper.get('[data-theme-action="saveAs"]').trigger('click')
    await wrapper.get('.appearance-theme-naming input').setValue('标签主题')
    await wrapper.get('.appearance-theme-naming input').trigger('keydown', { key: 'Enter' })
    const { normalizeCodexSettings } = await import('../../src/domain/codex')
    const normalized = normalizeCodexSettings(source.settings)
    expect(normalized.savedThemePresets[0].magpieQuotaGridCursorPrimaryLabel).toBe('Q')
    expect(normalized.savedThemePresets[0].magpieQuotaGridCursorSecondaryLabel).toBe(source.settings.magpieQuotaGridCursorSecondaryLabel)
    source.settings.magpieQuotaGridCursorPrimaryLabel = 'Z'
    await nextTick()
    await wrapper.get('[aria-label="选择主题"]').setValue('builtin:graphite')
    await wrapper.get('[aria-label="选择主题"]').setValue(`saved:${normalized.savedThemePresets[0].id}`)
    expect(source.settings.magpieQuotaGridCursorPrimaryLabel).toBe('Q')
  })
})
