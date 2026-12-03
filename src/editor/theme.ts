// The editor follows Orca's theme, whichever theme plugin provides it. Orca gives a frame its
// palette as `--orca-*` variables and a `light` / `dark` class on <html>; Monaco wants a theme
// object with plain hex colours, so the palette is mapped onto the editor and every widget Monaco
// draws (menus, hovers, completion, quick input, peek, find box).
//
// Orca does not hand syntax colours to a plugin frame, so tokens use Monaco's light or dark
// defaults, which read well on any background of the same kind.
import * as monaco from './monaco'

let probe: CanvasRenderingContext2D | null = null

/** Any CSS colour (hex, rgb, hsl, oklch…) as #rrggbbaa; null when it is not a colour. */
function toHex(value: string): string | null {
  const text = value.trim()
  if (!text) return null
  if (/^#[0-9a-f]{6}$/i.test(text)) return text.toLowerCase()
  try {
    probe ??= Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })
    if (!probe || !CSS.supports('color', text)) return null
    probe.clearRect(0, 0, 1, 1)
    probe.fillStyle = text
    probe.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data
    if (a === 0) return null
    // The canvas stores premultiplied colour; this is close enough for a translucent one.
    const hex = (n: number) => n.toString(16).padStart(2, '0')
    return `#${hex(r)}${hex(g)}${hex(b)}${a === 255 ? '' : hex(a)}`
  } catch {
    return null
  }
}

/** `color` (#rrggbb) at `opacity` (0–1). */
function alpha(color: string | null, opacity: number): string | null {
  return color ? `${color.slice(0, 7)}${Math.round(opacity * 255).toString(16).padStart(2, '0')}` : null
}

export function applyTheme(): void {
  const root = document.documentElement
  // Monaco puts its colour variables on this class. On <html> they reach everything it draws,
  // including the context menu, which lives in a shadow root outside the editor element.
  root.classList.add('monaco-component')
  const dark = root.classList.contains('dark')
  const style = getComputedStyle(root)
  const v = (name: string) => toHex(style.getPropertyValue(`--orca-${name}`))

  const background = v('background')
  const foreground = v('foreground')
  const popover = v('popover') ?? v('card')
  const popoverForeground = v('popover-foreground') ?? foreground
  const card = v('card') ?? background
  const muted = v('muted')
  const mutedForeground = v('muted-foreground')
  const accent = v('accent')
  const accentForeground = v('accent-foreground') ?? foreground
  const primary = v('primary')
  const primaryForeground = v('primary-foreground')
  const destructive = v('destructive')
  const ring = v('ring') ?? primary
  // Many themes make `border` the background colour; `input` is the outline they do show.
  const outline = v('input') ?? v('border')

  const wanted: Record<string, string | null> = {
    foreground,
    descriptionForeground: mutedForeground,
    focusBorder: ring,
    'icon.foreground': foreground,
    'widget.shadow': dark ? '#00000066' : '#00000029',
    'textLink.foreground': primary,
    'textLink.activeForeground': primary,
    'progressBar.background': primary,
    'badge.background': primary,
    'badge.foreground': primaryForeground,

    'editor.background': background,
    'editor.foreground': foreground,
    'editorGutter.background': background,
    'editorCursor.foreground': primary ?? foreground,
    'editorLineNumber.foreground': alpha(mutedForeground ?? foreground, 0.6),
    'editorLineNumber.activeForeground': foreground,
    'editor.selectionBackground': alpha(primary, dark ? 0.3 : 0.25),
    'editor.inactiveSelectionBackground': alpha(primary, 0.15),
    'editor.selectionHighlightBackground': alpha(primary, 0.15),
    'editor.lineHighlightBackground': alpha(foreground, 0.04),
    'editor.lineHighlightBorder': '#00000000',
    'editor.wordHighlightBackground': alpha(foreground, 0.1),
    'editor.wordHighlightStrongBackground': alpha(foreground, 0.16),
    'editor.findMatchBackground': alpha(primary, 0.45),
    'editor.findMatchHighlightBackground': alpha(primary, 0.2),
    'editorBracketMatch.background': alpha(primary, 0.15),
    'editorBracketMatch.border': alpha(primary, 0.6),
    'editorIndentGuide.background1': alpha(foreground, 0.08),
    'editorIndentGuide.activeBackground1': alpha(foreground, 0.22),
    'editorWhitespace.foreground': alpha(foreground, 0.16),
    'editorCodeLens.foreground': mutedForeground,
    'editorInlayHint.foreground': mutedForeground,
    'editorInlayHint.background': alpha(muted ?? foreground, muted ? 0.7 : 0.08),
    'editorError.foreground': destructive,
    'editorStickyScroll.background': background,
    'editorStickyScrollHover.background': muted,
    'scrollbar.shadow': '#00000000',
    'scrollbarSlider.background': alpha(foreground, 0.14),
    'scrollbarSlider.hoverBackground': alpha(foreground, 0.24),
    'scrollbarSlider.activeBackground': alpha(foreground, 0.34),

    'editorWidget.background': popover,
    'editorWidget.foreground': popoverForeground,
    'editorWidget.border': outline,
    'editorHoverWidget.background': popover,
    'editorHoverWidget.foreground': popoverForeground,
    'editorHoverWidget.border': outline,
    'editorHoverWidget.statusBarBackground': muted,
    'editorSuggestWidget.background': popover,
    'editorSuggestWidget.foreground': popoverForeground,
    'editorSuggestWidget.border': outline,
    'editorSuggestWidget.selectedBackground': accent,
    'editorSuggestWidget.selectedForeground': accentForeground,
    'editorSuggestWidget.highlightForeground': primary,
    'editorSuggestWidget.focusHighlightForeground': primary,

    'menu.background': popover,
    'menu.foreground': popoverForeground,
    'menu.selectionBackground': accent,
    'menu.selectionForeground': accentForeground,
    'menu.separatorBackground': outline,
    'menu.border': outline,

    'quickInput.background': popover,
    'quickInput.foreground': popoverForeground,
    'quickInputTitle.background': muted,
    'quickInputList.focusBackground': accent,
    'quickInputList.focusForeground': accentForeground,
    'pickerGroup.border': outline,
    'pickerGroup.foreground': primary,

    'list.hoverBackground': alpha(accent, 0.55),
    'list.focusBackground': accent,
    'list.focusForeground': accentForeground,
    'list.activeSelectionBackground': accent,
    'list.activeSelectionForeground': accentForeground,
    'list.inactiveSelectionBackground': alpha(accent, 0.7),
    'list.highlightForeground': primary,
    'list.focusHighlightForeground': primary,

    'input.background': background,
    'input.foreground': foreground,
    'input.border': outline,
    'input.placeholderForeground': alpha(mutedForeground ?? foreground, 0.8),
    'inputOption.activeBorder': ring,
    'inputOption.activeBackground': alpha(primary, 0.3),
    'inputOption.activeForeground': foreground,
    'button.background': primary,
    'button.foreground': primaryForeground,
    'button.hoverBackground': alpha(primary, 0.85),
    'dropdown.background': popover,
    'dropdown.foreground': popoverForeground,
    'dropdown.border': outline,

    'peekView.border': ring,
    'peekViewEditor.background': card,
    'peekViewEditorGutter.background': card,
    'peekViewResult.background': popover,
    'peekViewResult.lineForeground': popoverForeground,
    'peekViewResult.fileForeground': popoverForeground,
    'peekViewResult.selectionBackground': accent,
    'peekViewResult.selectionForeground': accentForeground,
    'peekViewTitle.background': muted ?? popover,
    'peekViewTitleLabel.foreground': foreground,
    'peekViewTitleDescription.foreground': mutedForeground,
  }
  const colors: Record<string, string> = {}
  for (const [key, value] of Object.entries(wanted)) if (value) colors[key] = value

  monaco.editor.defineTheme('orca', { base: dark ? 'vs-dark' : 'vs', inherit: true, rules: [], colors })
  monaco.editor.setTheme('orca')
}
