// The system clipboard, for when the editor frame may not write it (Orca's frames are not always
// allowed to). Text goes in on stdin, never on a command line.

import { spawn } from 'node:child_process'

type Writer = { command: string; args: string[]; input: (text: string) => Buffer }

const utf8 = (text: string) => Buffer.from(text, 'utf8')

function writers(platform: NodeJS.Platform): Writer[] {
  if (platform === 'win32') {
    // Not clip.exe: it keeps a byte order mark in the text, and without one it reads the ANSI code page.
    const script = '[Console]::InputEncoding=[Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())'
    return [{ command: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', script], input: utf8 }]
  }
  if (platform === 'darwin') return [{ command: 'pbcopy', args: [], input: utf8 }]
  return [
    { command: 'wl-copy', args: [], input: utf8 },
    { command: 'xclip', args: ['-selection', 'clipboard'], input: utf8 },
    { command: 'xsel', args: ['--clipboard', '--input'], input: utf8 },
  ]
}

function run(writer: Writer, text: string): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false
    const finish = (ok: boolean) => {
      if (!done) resolve(ok)
      done = true
    }
    try {
      const child = spawn(writer.command, writer.args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true })
      child.on('error', () => finish(false))
      child.on('exit', (code) => finish(code === 0))
      child.stdin.on('error', () => finish(false))
      child.stdin.end(writer.input(text))
      setTimeout(() => {
        child.kill()
        finish(false)
      }, 5000).unref()
    } catch {
      finish(false)
    }
  })
}

export async function writeClipboard(text: string, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  for (const writer of writers(platform)) if (await run(writer, text)) return true
  return false
}
