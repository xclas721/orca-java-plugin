// Copying text from the editor frame. The async clipboard needs the frame to be allowed to write
// it; the old `copy` command needs a click or key press to come from. When neither works, the
// worker writes the system clipboard.

declare const orca: import('orca/frame').OrcaFrameApi

function copyCommand(text: string): boolean {
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0'
  const focused = document.activeElement as HTMLElement | null
  document.body.append(area)
  area.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  area.remove()
  focused?.focus?.()
  return ok
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Not allowed here.
  }
  if (copyCommand(text)) return true
  try {
    return ((await orca.plugin.request('clipboard', { text } as any, { timeoutMs: 10_000 })) as { ok?: boolean }).ok === true
  } catch {
    return false
  }
}
