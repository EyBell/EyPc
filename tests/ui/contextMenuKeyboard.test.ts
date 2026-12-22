// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dispatchKeyboardContextMenuV7, isContextMenuShortcutV7 } from '../../src/ui/contextMenuKeyboard'

afterEach(() => { document.body.innerHTML = '' })

describe('keyboard context-menu parity', () => {
  it('recognizes native Menu and unmodified Shift+F10 only', () => {
    expect(isContextMenuShortcutV7(new KeyboardEvent('keydown', { key: 'ContextMenu' }))).toBe(true)
    expect(isContextMenuShortcutV7(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true }))).toBe(true)
    expect(isContextMenuShortcutV7(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, ctrlKey: true }))).toBe(false)
    expect(isContextMenuShortcutV7(new KeyboardEvent('keydown', { key: 'ContextMenu', altKey: true }))).toBe(false)
    expect(isContextMenuShortcutV7(new KeyboardEvent('keydown', { key: 'ContextMenu', isComposing: true }))).toBe(false)
  })

  it('does not claim native menus in fields or on a row without a menu handler', () => {
    document.body.innerHTML = '<div tabindex="0" data-context-menu-target><input></div>'
    const row = document.querySelector('div')!
    row.focus()
    const menu = () => new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, cancelable: true })
    const unowned = menu()
    expect(dispatchKeyboardContextMenuV7(unowned)).toBe(false)
    expect(unowned.defaultPrevented).toBe(false)
    const listener = vi.fn((event: Event) => event.preventDefault())
    row.addEventListener('contextmenu', listener)
    document.querySelector('input')!.focus()
    expect(dispatchKeyboardContextMenuV7(menu())).toBe(false)
    expect(listener).not.toHaveBeenCalled()
  })

  it('opens the aria-active row and leaves unrelated controls untouched', () => {
    document.body.innerHTML = '<div id="list" tabindex="0" aria-activedescendant="row-2"><div id="row-2" data-context-menu-target></div></div><button id="plain">plain</button>'
    const row = document.getElementById('row-2') as HTMLElement
    const listener = vi.fn((event: Event) => event.preventDefault())
    row.addEventListener('contextmenu', listener)
    ;(document.getElementById('list') as HTMLElement).focus()
    const event = new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, cancelable: true })
    expect(dispatchKeyboardContextMenuV7(event)).toBe(true)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(true)

    ;(document.getElementById('plain') as HTMLElement).focus()
    expect(dispatchKeyboardContextMenuV7(new KeyboardEvent('keydown', { key: 'ContextMenu', cancelable: true }))).toBe(false)
  })
})
