// @vitest-environment happy-dom
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from '../../src/App.vue'
import { formatShortcutLabel } from '../../src/domain/shortcuts'
import { createInitialState } from '../../src/domain/state'
import { createAppRuntime } from '../../src/runtime/appRuntime'
import { SHORTCUT_HINT_DELAY_MS } from '../../src/runtime/shortcutHintTiming'

const { hide } = vi.hoisted(() => ({ hide: vi.fn(async () => true) }))

vi.mock('../../src/platform/eypcPlatform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/platform/eypcPlatform')>()
  return {
    ...actual,
    getPlatform() {
      const platform = actual.getPlatform()
      return {
        ...platform,
        storage: { ...platform.storage, getState: () => createInitialState(100), setState: () => true },
        ports: { ...platform.ports, scan: async () => [{ id: 'test-port', port: 4310, pid: 23, command: 'demo', address: '127.0.0.1', protocol: 'tcp', state: 'LISTEN' }] },
        app: { ...platform.app, hide }
      }
    }
  }
})

vi.mock('../../src/runtime/appRuntime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/runtime/appRuntime')>()
  return {
    ...actual,
    createAppRuntime: vi.fn((...args: Parameters<typeof actual.createAppRuntime>) => {
      const runtime = actual.createAppRuntime(...args)
      vi.spyOn(runtime, 'dispatch')
      vi.spyOn(runtime, 'focusPort')
      vi.spyOn(runtime, 'startCodex').mockImplementation(() => {})
      return runtime
    })
  }
})

const originalHitTest = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')
let app: VueWrapper | undefined

async function mountMain() {
  app = mount(App, { attachTo: document.body })
  await flushPromises()
  const runtime = vi.mocked(createAppRuntime).mock.results.at(-1)?.value
  if (!runtime) throw new Error('Expected the main runtime')
  return { app, runtime }
}

function visible(element: HTMLElement, left = 10) {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({
    x: left, y: 10, left, top: 10, right: left + 40, bottom: 34, width: 40, height: 24, toJSON: () => ({})
  })
  Object.defineProperty(document, 'elementsFromPoint', {
    configurable: true,
    value: (x: number) => x >= left && x <= left + 40 ? [element] : []
  })
}

async function press(element: EventTarget, key: string, modifiers: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers })
  element.dispatchEvent(event)
  await nextTick()
  return event
}

afterEach(() => {
  app?.unmount()
  app = undefined
  if (originalHitTest) Object.defineProperty(document, 'elementsFromPoint', originalHitTest)
  else Reflect.deleteProperty(document, 'elementsFromPoint')
  vi.clearAllMocks()
  vi.restoreAllMocks()
})

describe('main window Quick Jump', () => {
  it('leaves Option+A and Option+Space to other apps in default and Quick Jump contexts', async () => {
    const { app } = await mountMain()
    visible(app.get<HTMLElement>('.tab-button').element)
    const listener = vi.fn()
    app.element.addEventListener('keydown', listener)
    app.element.addEventListener('keyup', listener)
    for (const markers of [false, true]) {
      if (markers) await press(app.element, 'f')
      listener.mockClear()
      for (const [key, code] of [['Alt', 'AltLeft'], ['å', 'KeyA'], ['a', 'KeyA'], [' ', 'Space'], ['\u00a0', 'Space']]) {
        const event = await press(app.element, key, { code, altKey: true })
        expect(event.defaultPrevented, code).toBe(false)
        expect(listener).toHaveBeenLastCalledWith(event)
        const up = new KeyboardEvent('keyup', { key, code, altKey: key !== 'Alt', bubbles: true, cancelable: true })
        app.element.dispatchEvent(up)
        expect(up.defaultPrevented, code).toBe(false)
        expect(listener).toHaveBeenLastCalledWith(up)
      }
      expect(listener).toHaveBeenCalledTimes(10)
      expect(app.find('.quick-jump-top-layer').exists()).toBe(markers)
    }
  })

  it('shows hints for a lone held prefix and releases them passively on chord, keyup or blur', async () => {
    const { app } = await mountMain()
    const up = vi.fn()
    app.element.addEventListener('keyup', up)
    vi.useFakeTimers()
    try {
      for (const key of ['Meta', 'Control']) {
        const prefix = key === 'Meta' ? { metaKey: true } : { ctrlKey: true }
        expect((await press(app.element, key, prefix)).defaultPrevented).toBe(false)
        await vi.advanceTimersByTimeAsync(SHORTCUT_HINT_DELAY_MS)
        expect(app.find('.tab-shortcut-hint').exists()).toBe(true)
        if (key === 'Meta') {
          expect((await press(app.element, 'Alt', { ...prefix, altKey: true })).defaultPrevented).toBe(false)
          expect(app.find('.tab-shortcut-hint').exists()).toBe(false)
        }
        const release = new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true })
        app.element.dispatchEvent(release)
        expect(release.defaultPrevented).toBe(false)
        await nextTick()
        expect(app.find('.tab-shortcut-hint').exists()).toBe(false)
      }
      expect(up).toHaveBeenCalledTimes(2)
      await press(app.element, 'Meta', { metaKey: true })
      window.dispatchEvent(new Event('blur'))
      await vi.advanceTimersByTimeAsync(SHORTCUT_HINT_DELAY_MS)
      expect(app.find('.tab-shortcut-hint').exists()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('observes a held prefix without claiming it and resolves each terminal key independently', async () => {
    const { app, runtime } = await mountMain()
    const handle = vi.spyOn(runtime, 'handleShortcut')
    const down = vi.fn()
    const up = vi.fn()
    app.element.addEventListener('keydown', down)
    app.element.addEventListener('keyup', up)
    const chord = { metaKey: true, altKey: true }
    runtime.updateKeybinding({ commandId: 'app.hide', shortcutIds: ['Ctrl+Alt+J', 'Ctrl+Alt+K'] })
    expect((await press(app.element, 'Meta', { metaKey: true })).defaultPrevented).toBe(false)
    expect((await press(app.element, 'Alt', chord)).defaultPrevented).toBe(false)
    expect(handle).not.toHaveBeenCalled()
    for (const [key, matched] of [['j', true], ['x', false], ['k', true]] as const) {
      expect((await press(app.element, key, chord)).defaultPrevented).toBe(matched)
      const release = new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true, ...chord })
      app.element.dispatchEvent(release)
      expect(release.defaultPrevented).toBe(false)
    }
    expect(down).toHaveBeenCalledTimes(3)
    expect(up).toHaveBeenCalledTimes(3)
    expect(hide).toHaveBeenCalledTimes(2)
    expect(handle).toHaveBeenCalledTimes(3)
  })

  it('lets modifiers, foreign chords and IME through while markers own the page commands', async () => {
    const { app, runtime } = await mountMain()
    visible(app.get<HTMLElement>('.tab-button').element)
    await press(app.element, 'f')
    const down = vi.fn()
    const handle = vi.spyOn(runtime, 'handleShortcut')
    app.element.addEventListener('keydown', down)
    const events = [
      { key: 'Shift', shiftKey: true }, { key: 'Meta', metaKey: true }, { key: 'Alt', altKey: true },
      { key: 's', ctrlKey: true, altKey: true }, { key: 'Escape', altKey: true },
      { key: 'Enter', isComposing: true }, { key: 'Dead', code: 'KeyA' }
    ]
    for (const event of events) expect((await press(app.element, event.key, event)).defaultPrevented).toBe(false)
    expect(down).toHaveBeenCalledTimes(events.length)
    expect(handle).not.toHaveBeenCalled()
    expect(app.find('.quick-jump-top-layer').exists()).toBe(true)
    expect((await press(app.element, 'Escape')).defaultPrevented).toBe(true)
    expect(app.find('.quick-jump-top-layer').exists()).toBe(false)
  })

  it('leaves a nested editor and already handled events alone, including window-targeted input', async () => {
    const { app, runtime } = await mountMain()
    const editor = document.createElement('div')
    editor.setAttribute('role', 'searchbox')
    editor.tabIndex = 0
    const text = editor.appendChild(document.createElement('span'))
    app.element.appendChild(editor)
    editor.focus()
    const handle = vi.spyOn(runtime, 'handleShortcut')
    visible(app.get<HTMLElement>('.tab-button').element)
    for (const target of [window, text]) expect((await press(target, 'f')).defaultPrevented).toBe(false)
    expect(app.find('.quick-jump-top-layer').exists()).toBe(false)
    handle.mockClear()
    const prevented = new KeyboardEvent('keydown', { key: 'Escape', shiftKey: true, bubbles: true, cancelable: true })
    prevented.preventDefault()
    app.element.dispatchEvent(prevented)
    await press(app.element, 'Escape', { shiftKey: true, isComposing: true })
    expect(handle).not.toHaveBeenCalled()
    expect(hide).not.toHaveBeenCalled()
  })

  it('prioritizes the default hide command over the marker layer', async () => {
    const { app } = await mountMain()
    visible(app.get<HTMLElement>('.tab-button').element)
    await press(app.element, 'f')
    expect(app.find('.quick-jump-top-layer').exists()).toBe(true)

    const event = await press(app.element, 'Escape', { shiftKey: true })
    expect(event.defaultPrevented).toBe(true)
    expect(hide).toHaveBeenCalledOnce()
    expect(app.find('.quick-jump-top-layer').exists()).toBe(false)
  })

  it('lets the editor and IME own text, respects rebinding and keeps plain Enter for inline rename', async () => {
    const { app, runtime } = await mountMain()
    runtime.setTab('mqtt')
    runtime.dispatch('mqtt.connectionGroup.create')
    runtime.updateMqttConnectionGroupDraft({ name: 'group' })
    runtime.dispatch('mqtt.connectionGroup.save')
    runtime.dispatch('mqtt.connectionGroup.rename')
    await vi.waitFor(() => expect(app.find('.mqtt-connection-group-inline-rename').exists()).toBe(true))
    const input = app.get<HTMLInputElement>('.mqtt-connection-group-inline-rename')
    const down = vi.fn()
    app.element.addEventListener('keydown', down)
    const groupId = runtime.snapshot().mqttConnectionGroupDraft.targetId
    runtime.updateKeybinding({ commandId: 'mqtt.connectionGroup.save', shortcutIds: ['Ctrl+L'] })
    for (const event of [
      { key: 'Alt', altKey: true }, { key: 'Shift', shiftKey: true }, { key: 'Meta', metaKey: true },
      { key: 'c', metaKey: true }, { key: 'Backspace' }, { key: ' ' }, { key: 'ArrowLeft' },
      { key: 'Tab', ctrlKey: true }, { key: 'Enter', isComposing: true },
      { key: 'Enter', shiftKey: true }, { key: 's', ctrlKey: true }, { key: 's', metaKey: true, shiftKey: true }
    ]) {
      expect((await press(input.element, event.key, event)).defaultPrevented, event.key).toBe(false)
      expect(runtime.snapshot().mqttConnectionGroupDraft?.targetId).toBe(groupId)
    }
    expect(down).toHaveBeenCalledTimes(12)
    expect((await press(input.element, 'l', { metaKey: true })).defaultPrevented).toBe(true)
    expect(runtime.snapshot().mqttConnectionGroupDraft).toBeNull()
    runtime.dispatch('mqtt.connectionGroup.rename')
    await nextTick()
    const rename = app.get<HTMLInputElement>('.mqtt-connection-group-inline-rename')
    expect((await press(rename.element, 'Enter')).defaultPrevented).toBe(true)
    expect(runtime.snapshot().mqttConnectionGroupDraft).toBeNull()
  })

  it('uses the current rebound hide key even when it overrides the marker Escape gesture', async () => {
    const { app, runtime } = await mountMain()
    const tab = app.get<HTMLElement>('.tab-button').element
    visible(tab)
    await press(app.element, 'f')
    await press(app.element, 'z')
    runtime.updateKeybinding({ commandId: 'app.hide', shortcutIds: ['Escape'], when: "tab == 'settings'" })

    await press(app.element, 'Escape', { shiftKey: true })
    expect(hide).not.toHaveBeenCalled()
    expect(app.find('.quick-jump-top-layer').exists()).toBe(true)

    await press(app.element, 'Escape')
    expect(hide).not.toHaveBeenCalled()
    expect(tab.dataset.quickJumpActive).toBe('true')
    runtime.updateKeybinding({ commandId: 'app.hide', shortcutIds: ['Escape'], when: "tab == 'ports'" })

    await press(app.element, 'Escape')
    expect(hide).toHaveBeenCalledOnce()
    expect(app.find('.quick-jump-top-layer').exists()).toBe(false)
  })

  it('keeps two-step Escape and blocks lower listeners when hide is disabled', async () => {
    const { app, runtime } = await mountMain()
    const element = app.get<HTMLElement>('.tab-button').element
    visible(element)
    runtime.updateKeybinding({ commandId: 'app.hide', enabled: false })
    await press(app.element, 'F', { shiftKey: true })
    await press(app.element, 'z')
    expect(element.dataset.quickJumpActive).toBeUndefined()

    await press(app.element, 'Escape', { shiftKey: true })
    expect(hide).not.toHaveBeenCalled()
    expect(app.find('.quick-jump-top-layer').exists()).toBe(true)

    const listener = vi.fn()
    app.element.addEventListener('keydown', listener)
    expect((await press(app.element, 'Escape')).defaultPrevented).toBe(true)
    expect(element.dataset.quickJumpActive).toBe('true')
    expect(app.find('.quick-jump-top-layer').exists()).toBe(true)

    await press(app.element, 'Escape')
    expect(app.find('.quick-jump-top-layer').exists()).toBe(false)
    expect(listener).not.toHaveBeenCalled()
  })

  it('activates a registered port through the page focus command with a stable target', async () => {
    const { app, runtime } = await mountMain()
    await vi.waitFor(() => expect(app.find('.port-row').exists()).toBe(true))
    const port = app.get<HTMLElement>('.port-row').element
    visible(port)
    const click = vi.fn()
    port.addEventListener('click', click)

    await press(app.element, 'f')
    await press(app.element, 'Enter')

    expect(runtime.focusPort).toHaveBeenCalledExactlyOnceWith('23:4310:tcp')
    expect(runtime.dispatch).toHaveBeenCalledWith('codex.quickJump.activate', {
      source: 'manual-quick-jump',
      navigationIntent: {
        revision: 'navigation-intent-v7', commandId: 'ports.port.focus', source: 'quick-jump', disposition: 'focus',
        target: { featureId: 'ports', surfaceId: 'main', kind: 'port', key: '23:4310:tcp' }
      }
    })
    expect(click).not.toHaveBeenCalled()
  })

  it('drops a business target that becomes unavailable while its marker is open', async () => {
    const { app, runtime } = await mountMain()
    await vi.waitFor(() => expect(app.find('.port-row').exists()).toBe(true))
    const port = app.get<HTMLElement>('.port-row').element
    visible(port)
    await press(app.element, 'f')

    port.style.pointerEvents = 'none'
    await press(app.element, 'Enter')

    expect(runtime.focusPort).not.toHaveBeenCalled()
    expect(app.find('.quick-jump-top-layer').exists()).toBe(false)
  })

  it('selects the Settings tab by marker and lets the recorder capture tab shortcuts', async () => {
    const { app, runtime } = await mountMain()
    const settingsTab = app.findAll<HTMLElement>('.top-tabs .tab-button').find((tab) => tab.get('span').text() === '设置')!
    visible(settingsTab.element)
    await press(app.element, 'f')
    await press(app.element, 'Enter')
    expect(runtime.dispatch).toHaveBeenCalledWith('tab.select.settings', expect.objectContaining({ source: 'manual-quick-jump' }))
    expect(runtime.snapshot().state.activeTab).toBe('settings')

    await flushPromises()
    await vi.waitFor(() => expect(app.find('[data-command-id="app.hide"]').exists()).toBe(true))
    await app.get('[data-command-id="app.hide"] button[aria-label="录制"]').trigger('click')
    const recorder = app.get<HTMLElement>('.shortcut-recorder')
    const down = vi.fn()
    app.element.addEventListener('keydown', down)
    for (const event of [
      { key: 'Meta', metaKey: true }, { key: 'Shift', shiftKey: true }, { key: 'Alt', altKey: true },
      { key: 'Process', code: 'KeyF' }, { key: 'Enter', isComposing: true },
      { key: 'Escape', isComposing: true }
    ]) expect((await press(recorder.element, event.key, event)).defaultPrevented).toBe(false)
    expect(recorder.find('kbd').exists()).toBe(false)
    expect((await press(recorder.element, '!', { code: 'Digit1', ctrlKey: true, shiftKey: true })).defaultPrevented).toBe(true)
    expect(recorder.get('kbd').text()).toBe(formatShortcutLabel('Ctrl+Shift+1'))
    expect((await press(recorder.element, 'S', { metaKey: true, shiftKey: true })).defaultPrevented).toBe(true)
    expect(recorder.get('kbd').text()).toBe(formatShortcutLabel('Ctrl+Shift+S'))
    expect(down).toHaveBeenCalledTimes(6)
    const input = app.get<HTMLInputElement>('.shortcut-record-direct-input-row input')
    expect((await press(input.element, 'c', { metaKey: true })).defaultPrevented).toBe(false)
    expect((await press(input.element, 'Enter', { isComposing: true })).defaultPrevented).toBe(false)
    expect(down).toHaveBeenCalledTimes(8)
    expect(runtime.snapshot().state.activeTab).toBe('settings')
  })

  it('dispatches the existing drawer selection with its port identity and command arguments', async () => {
    const { app, runtime } = await mountMain()
    await vi.waitFor(() => expect(app.find('.port-row').exists()).toBe(true))
    runtime.dispatch('ports.drawer.open', { portId: '23:4310:tcp' })
    await nextTick()
    const action = app.get<HTMLElement>('.port-context-panel button.drawer-action').element
    visible(action)

    await press(app.element, 'f')
    await press(app.element, 'Enter')

    expect(runtime.dispatch).toHaveBeenCalledWith('ports.drawer.select.1', {
      portId: '23:4310:tcp',
      source: 'manual-quick-jump',
      navigationIntent: expect.objectContaining({
        commandId: 'ports.kill.confirm',
        source: 'quick-jump',
        target: { featureId: 'ports', surfaceId: 'main', kind: 'port', key: '23:4310:tcp' }
      })
    })
    expect(runtime.snapshot().portDrawer.open).toBe(false)
    expect(runtime.snapshot().confirm).toBeTruthy()
    runtime.updateKeybinding({ commandId: 'confirm.cancel', shortcutIds: ['Alt+Escape'] })
    const dialog = app.get<HTMLElement>('.confirm-layer')
    expect((await press(dialog.element, 'Escape')).defaultPrevented).toBe(false)
    expect((await press(dialog.element, 'Enter', { isComposing: true })).defaultPrevented).toBe(false)
    expect((await press(dialog.element, 'Tab', { metaKey: true })).defaultPrevented).toBe(false)
    expect(runtime.snapshot().confirm).toBeTruthy()
    expect((await press(dialog.element, 'Escape', { altKey: true })).defaultPrevented).toBe(true)
    expect(runtime.snapshot().confirm).toBeFalsy()
  })

  it('retains DOM activation for an ordinary control', async () => {
    const { app } = await mountMain()
    const help = app.get<HTMLElement>('.tab-help-trigger').element
    visible(help)
    const click = vi.fn()
    help.addEventListener('click', click)

    await press(app.element, 'f')
    await press(app.element, 'a')

    expect(click).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(help)
    expect(app.find('.quick-jump-top-layer').exists()).toBe(false)
  })
})
