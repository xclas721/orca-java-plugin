// A debug target typed by the user. Shared by the run panel (to check the input) and the worker.

/** A `host:port` (or just a port; `[::1]:5005` for IPv6). */
export function parseHostPort(text: string): { hostName: string; port: number } | null {
  const m = /^\s*(?:(?:\[([^\]]+)\]|([^\s:[\]]+))\s*:\s*)?(\d{1,5})\s*$/.exec(text)
  if (!m) return null
  const port = Number(m[3])
  if (port < 1 || port > 65535) return null
  return { hostName: m[1] ?? m[2] ?? 'localhost', port }
}
