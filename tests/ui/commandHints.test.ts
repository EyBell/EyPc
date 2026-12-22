// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import TabShell from '../../src/components/TabShell.vue'
import OperationTooltipLayer from '../../src/components/OperationTooltipLayer.vue'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

describe('command help hints', () => {
  it('renders shortcut hints from the top-right help trigger instead of a fixed footer', async () => {
    const app = readFileSync(resolve(process.cwd(), 'src/App.vue'), 'utf8')
    const component = readFileSync(resolve(process.cwd(), 'src/components/CommandHints.vue'), 'utf8')
    const tabShell = readFileSync(resolve(process.cwd(), 'src/components/TabShell.vue'), 'utf8')
    const css = readFileSync(resolve(process.cwd(), 'src/styles/app.css'), 'utf8')

    expect(app).not.toContain('<CommandHints')
    expect(tabShell).toContain('tab-help-trigger')
    expect(tabShell).toContain('CommandHints')
    expect(component).toContain('DEFAULT_KEYBINDINGS')
    expect(component).toContain('buildShortcutCommandRows')
    expect(component).toContain('defaultLabel')
    expect(component).toContain('modifierHint')
    expect(component).toContain('Mac|iPhone|iPad|iPod')
    expect(component).toContain('commandHints?.({')
    expect(component).toContain('SETTINGS_COMMAND_HINTS')
    expect(component).not.toContain("snapshot.state.activeTab === 'ports'")
    expect(component).not.toContain("snapshot.state.activeTab === 'favorites'")
    expect(readFileSync(resolve(process.cwd(), 'src/runtime/feature/ports/commandHints.ts'), 'utf8')).toContain('端口默认')
    expect(readFileSync(resolve(process.cwd(), 'src/runtime/feature/mqtt/commandHints.ts'), 'utf8')).toContain('MQTT 默认')
    expect(readFileSync(resolve(process.cwd(), 'src/runtime/feature/favorites/commandHints.ts'), 'utf8')).toContain('快速收藏')
    expect(component).not.toContain('snapshot.commandShortcutLabels')
    expect(component).not.toContain('snapshot.message')
    expect(component).not.toContain('snapshot.confirm')
    expect(component).not.toContain('snapshot.portDrawer.active')
    expect(component).not.toContain('snapshot.selectedPortIds.length')
    expect(component).not.toContain('<footer')
    expect(css).toContain('--mouse-tooltip-delay: 100ms')
    expect(css).not.toContain('.tab-help-popover')
    expect(tabShell).not.toContain('tab-help-popover')
    expect(css).not.toMatch(/\.command-hints \{[^}]*position:\s*fixed;/s)
    expect(component).not.toContain("defaultLabel('ports.groups.togglePanel'")
    expect(component).not.toContain('c-1..9')

    vi.useFakeTimers()
    const host = document.createElement('main')
    host.className = 'app-shell'
    document.body.appendChild(host)
    const tabs = mount(TabShell, { attachTo: host, props: {
      activeTab: 'settings', commandShortcutLabels: {}, showShortcutHints: false,
      snapshot: {
        state: { activeTab: 'settings', settings: { featureConfigs: [] } },
        visibleFeatures: [], favoriteQuickMode: false, commandShortcutLabels: {}, confirm: null, favoriteRunPrompt: null,
        groupPanelFocusRequestId: 0, groupSidePanelOpen: false, listFocusRequestId: 0, listFocusTarget: null,
        searchBlurRequestId: 0, searchFocusRequestId: 0, searchFocusTarget: 'ports', windowActionsFocusRequestId: 0,
        windowActionsOpen: false, windowDraft: null, windowFocusRequestId: 0, focusedWindowId: null,
        activeFavoritePane: 'items', activePortPane: 'results'
      }
    } })
    const layer = mount(OperationTooltipLayer, { attachTo: host })
    const trigger = tabs.get('.top-tabs .tab-help-trigger')
    const hit = vi.spyOn(document, 'elementFromPoint').mockReturnValue(trigger.element)
    const tooltip = () => document.querySelector('[role="tooltip"]')
    const checkHelp = () => {
      expect(document.querySelectorAll('[role="tooltip"]')).toHaveLength(1)
      expect(tooltip()?.querySelector('.operation-tooltip-label')?.textContent).toBe('快捷键帮助')
      const detail = tooltip()?.querySelector('.operation-tooltip-detail')?.textContent
      expect(detail).toContain('设置默认 · c-f 搜索命令')
      expect(detail).toContain('c-s/c-cr 保存草稿或弹窗')
      expect(trigger.attributes('aria-describedby')).toBe(tooltip()?.id)
    }
    try {
      expect(tooltip()).toBeNull()
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 60, clientY: 20 }))
      await vi.advanceTimersByTimeAsync(99)
      expect(tooltip()).toBeNull()
      await vi.advanceTimersByTimeAsync(1)
      checkHelp()
      document.dispatchEvent(new PointerEvent('pointerleave'))
      await layer.vm.$nextTick()
      expect(tooltip()).toBeNull()
      await trigger.trigger('focusin')
      checkHelp()
      await trigger.trigger('focusout')
      expect(tooltip()).toBeNull()
      expect(trigger.attributes('aria-describedby')).toBeUndefined()
    } finally {
      hit.mockRestore()
      layer.unmount()
      tabs.unmount()
      host.remove()
      vi.useRealTimers()
    }
  })
})
