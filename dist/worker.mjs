// src/worker/main.ts
import { readFile as readFile4, realpath as realpath4, rm as rm5, stat as stat3 } from "node:fs/promises";
import path23 from "node:path";
import { fileURLToPath as fileURLToPath5, pathToFileURL as pathToFileURL4 } from "node:url";

// src/agentText.ts
var ORDER = { error: 0, warning: 1, info: 2, hint: 3 };
var plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
function counts(problems) {
  const errors = problems.filter((p) => p.severity === "error").length;
  const warnings = problems.filter((p) => p.severity === "warning").length;
  return [plural(errors, "error"), plural(warnings, "warning")].join(", ");
}
function problemsText(files, options = {}) {
  const max = options.max ?? 200;
  const wanted = (p) => options.includeWarnings !== false || p.severity === "error";
  const all = files.flatMap((file) => file.problems.filter(wanted).map((problem) => ({ path: file.path, problem })));
  if (!all.length) return `No Java problems in ${options.scope ?? "these files"}.`;
  all.sort((a, b) => ORDER[a.problem.severity] - ORDER[b.problem.severity] || a.path.localeCompare(b.path) || a.problem.line - b.problem.line || a.problem.column - b.problem.column);
  const shown = all.slice(0, max);
  const lines2 = [`Java problems in ${options.scope ?? "these files"} (${counts(all.map((a) => a.problem))}):`];
  for (const { path: path24, problem } of shown) {
    const code = problem.code ? ` [${problem.code}]` : "";
    lines2.push(`${path24}:${problem.line}:${problem.column}: ${problem.severity}: ${problem.message.split("\n")[0]}${code}`);
    if (problem.text?.trim()) lines2.push(`    ${problem.text.trim()}`);
  }
  if (all.length > shown.length) lines2.push(`\u2026 and ${all.length - shown.length} more`);
  return lines2.join("\n");
}
function agentInstructionsText(command, usage) {
  const quoted = command.includes('"') || !/\s/.test(command) ? command : `"${command}"`;
  return [
    "## Java language server",
    "",
    `The Java language server in Orca answers questions about this code. Run \`${quoted} <command>\`:`,
    "",
    usage.split("\n").slice(2).map((line) => line.replace(/^  orca-java /, `  ${quoted} `)).join("\n"),
    "",
    "Use it instead of grep to find where something is declared, every place that uses or calls it, what type a name has,",
    "and whether the code compiles right now.",
    "- Before changing, renaming or deleting a method, field or type, list its uses with `references` (or `callers`).",
    "- After editing Java files, run `problems --errors` before building or running tests.",
    "Agents that Orca starts also have the same queries as MCP tools (java_definition, java_references, java_problems, ...)."
  ].join("\n");
}

// src/protocol.ts
var STATUS = "orca-java/status";
var REVEAL = "orca-java/reveal";
var APPLY_EDITS = "orca-java/applyEdits";
var FILES_CHANGED = "orca-java/filesChanged";
var PROBLEMS = "orca-java/problems";
var RUN = "orca-java/run";
var RUN_OUTPUT = "orca-java/runOutput";
var BREAKPOINTS = "orca-java/breakpoints";
var SAVE_ACTIONS = "orca-java/saveActions";
var DEBUG = "orca-java/debug";

// src/worker/files.ts
import { existsSync } from "node:fs";
import { readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
var SKIP = /* @__PURE__ */ new Set([".git", ".hg", ".svn", "node_modules", "target", "build", "out", "dist", "bin", ".gradle", ".idea", ".vscode", ".settings", ".metadata"]);
var MAX_FILES = 2e5;
var INDEX_TTL_MS = 6e4;
var indexes = /* @__PURE__ */ new Map();
async function walk(root) {
  const files = [];
  const stack = [root];
  while (stack.length && files.length < MAX_FILES) {
    const dir = stack.pop();
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIP.has(entry.name)) stack.push(path.join(dir, entry.name));
      } else if (entry.isFile() && entry.name.endsWith(".java")) {
        files.push(path.join(dir, entry.name));
      }
    }
  }
  return files;
}
async function javaFiles(root, fresh) {
  const cached = indexes.get(root);
  if (!fresh && cached && Date.now() - cached.at < INDEX_TTL_MS) return cached.files;
  const files = await walk(root);
  indexes.set(root, { files, at: Date.now() });
  return files;
}
function sourceIdentity(text) {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\r\n]*/g, "");
  const packageName = /^\s*package\s+([\w.]+)\s*;/m.exec(clean)?.[1] ?? "";
  const names = [
    ...clean.matchAll(
      /^\s*(?:@[\w.]+(?:\([^)]*\))?\s*)*(?:(?:public|protected|private|abstract|final|sealed|non-sealed|static|strictfp)\s+)*(?:class|interface|enum|record|@interface)\s+([\w$]+)/gm
    )
  ].map((match) => match[1]);
  return { packageName, names };
}
var normalize = (text) => text.replace(/\r\n/g, "\n");
async function identify(root, text) {
  const { packageName, names } = sourceIdentity(text);
  if (!names.length) return [];
  const packagePath = packageName ? packageName.split(".").join("/") + "/" : "";
  const suffixes = names.map((name) => `/${packagePath}${name}.java`.toLowerCase());
  const pick = (files) => files.filter((file) => {
    const posix = file.split(path.sep).join("/").toLowerCase();
    return suffixes.some((suffix) => posix.endsWith(suffix));
  });
  let matches = pick(await javaFiles(root, false));
  if (!matches.length) matches = pick(await javaFiles(root, true));
  if (matches.length <= 1) return Promise.all(matches.map((file) => realpath(file)));
  const wanted = normalize(text);
  const exact = [];
  const others = [];
  for (const file of matches) {
    const content = await readFile(file, "utf8").catch(() => null);
    (content !== null && normalize(content) === wanted ? exact : others).push(await realpath(file));
  }
  return [...exact, ...others];
}
var fold = (p) => process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p);
function samePath(a, b) {
  return fold(a) === fold(b);
}
function inside(root, file) {
  const relative = path.relative(fold(root), fold(file));
  return !!relative && !relative.startsWith("..") && !path.isAbsolute(relative);
}
var BUILD_FILES = ["pom.xml", "build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"];
function projectRoot(file, workspaceRoot) {
  let current2 = path.dirname(file);
  let result = null;
  for (; ; ) {
    if (BUILD_FILES.some((name) => existsSync(path.join(current2, name)))) result = current2;
    if (samePath(current2, workspaceRoot) || !inside(workspaceRoot, current2)) break;
    const parent = path.dirname(current2);
    if (parent === current2) break;
    current2 = parent;
  }
  return result ?? workspaceRoot;
}

// src/worker/jdks.ts
import { existsSync as existsSync6, readdirSync as readdirSync2, readFileSync, realpathSync } from "node:fs";
import os3 from "node:os";
import path6 from "node:path";

// src/worker/hostEnv.ts
import { spawnSync } from "node:child_process";
import { existsSync as existsSync2 } from "node:fs";
import os from "node:os";
import path2 from "node:path";
var WINDOWS = process.platform === "win32";
var TIMEOUT_MS = 4e3;
function run(command, args) {
  try {
    const result = spawnSync(command, args, { encoding: "utf8", timeout: TIMEOUT_MS, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    return result.status === 0 ? result.stdout : "";
  } catch {
    return "";
  }
}
var regExe = () => path2.join(process.env.SystemRoot || process.env.windir || "C:\\Windows", "System32", "reg.exe");
function parseReg(output) {
  const out = [];
  let key2 = "";
  for (const line of output.split(/\r?\n/)) {
    if (/^HKEY_/.test(line)) key2 = line.trim();
    const m = /^\s+(.+?)\s+(REG_SZ|REG_EXPAND_SZ|REG_DWORD)\s+(.*)$/.exec(line);
    if (m) out.push({ key: key2, name: m[1], value: m[2] === "REG_EXPAND_SZ" ? expand(m[3].trim()) : m[3].trim() });
  }
  return out;
}
function expand(value) {
  return value.replace(/%([^%]+)%/g, (whole, name) => process.env[name] ?? windowsDefaults()[name.toLowerCase()] ?? whole);
}
function windowsDefaults() {
  const drive = process.env.SystemDrive || "C:";
  return {
    systemdrive: drive,
    programfiles: `${drive}\\Program Files`,
    "programfiles(x86)": `${drive}\\Program Files (x86)`,
    programw6432: `${drive}\\Program Files`,
    userprofile: os.homedir(),
    localappdata: path2.join(os.homedir(), "AppData", "Local"),
    systemroot: `${drive}\\Windows`
  };
}
var windowsEnv = null;
function windowsEnvironment() {
  if (windowsEnv) return windowsEnv;
  const env = {};
  for (const key2 of ["HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment", "HKCU\\Environment"]) {
    for (const v of parseReg(run(regExe(), ["query", key2]))) env[v.name.toLowerCase()] = v.value;
  }
  return windowsEnv = env;
}
var shellEnv = null;
function loginShellEnvironment() {
  if (shellEnv) return shellEnv;
  const shell = [process.env.SHELL, process.platform === "darwin" ? "/bin/zsh" : "/bin/bash", "/bin/sh"].find((s) => s && existsSync2(s));
  const env = {};
  if (shell) {
    const marker = "__ORCA_JAVA_ENV__";
    const output = run(shell, ["-ilc", `printf '${marker}'; env; printf '${marker}'`]);
    const body = output.split(marker)[1] ?? "";
    for (const line of body.split("\n")) {
      const eq = line.indexOf("=");
      if (eq > 0) env[line.slice(0, eq)] = line.slice(eq + 1);
    }
  }
  return shellEnv = env;
}
function userEnv(name) {
  const own2 = process.env[name] ?? process.env[name.toUpperCase()] ?? process.env[name.toLowerCase()];
  if (own2) return own2;
  if (WINDOWS) return windowsEnvironment()[name.toLowerCase()] ?? windowsDefaults()[name.toLowerCase()] ?? "";
  const shell = loginShellEnvironment();
  return shell[name] ?? shell[name.toUpperCase()] ?? shell[name.toLowerCase()] ?? "";
}
function registryJdks() {
  if (!WINDOWS) return [];
  const homes = /* @__PURE__ */ new Set();
  const roots = [
    "HKLM\\SOFTWARE\\JavaSoft\\JDK",
    "HKLM\\SOFTWARE\\JavaSoft\\Java Development Kit",
    "HKLM\\SOFTWARE\\Eclipse Adoptium\\JDK",
    "HKLM\\SOFTWARE\\Eclipse Foundation\\JDK",
    "HKLM\\SOFTWARE\\AdoptOpenJDK\\JDK",
    "HKLM\\SOFTWARE\\Azul Systems\\Zulu",
    "HKLM\\SOFTWARE\\Microsoft\\JDK",
    "HKLM\\SOFTWARE\\Amazon Corretto",
    "HKLM\\SOFTWARE\\BellSoft\\Liberica",
    "HKLM\\SOFTWARE\\Semeru",
    "HKCU\\SOFTWARE\\Eclipse Adoptium\\JDK"
  ];
  for (const root of roots) {
    for (const v of parseReg(run(regExe(), ["query", root, "/s"]))) {
      if (/^(JavaHome|Path|InstallationPath)$/i.test(v.name) && v.value) homes.add(v.value.replace(/[\\/]+$/, ""));
    }
  }
  return [...homes];
}
function pathJdks() {
  const out = [];
  for (const dir of userEnv("PATH").split(path2.delimiter)) {
    if (!dir) continue;
    const java = path2.join(dir, WINDOWS ? "java.exe" : "java");
    if (existsSync2(java)) out.push(path2.dirname(path2.dirname(java)));
  }
  return out;
}
function systemProxy() {
  for (const name of ["HTTPS_PROXY", "ALL_PROXY", "HTTP_PROXY"]) {
    const value = userEnv(name);
    if (value) return value;
  }
  if (!WINDOWS) return null;
  const settings = parseReg(run(regExe(), ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"]));
  const enabled = settings.find((v) => v.name === "ProxyEnable")?.value;
  const server = settings.find((v) => v.name === "ProxyServer")?.value;
  if (!server || !enabled || parseInt(enabled, 16) === 0) return null;
  const https2 = /(?:^|;)https=([^;]+)/.exec(server)?.[1] ?? (server.includes("=") ? /(?:^|;)http=([^;]+)/.exec(server)?.[1] : server);
  return https2 ?? null;
}
function noProxy() {
  const value = userEnv("NO_PROXY");
  if (value) return value.split(/[,\s]+/).filter(Boolean);
  if (!WINDOWS) return [];
  const override = parseReg(run(regExe(), ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings", "/v", "ProxyOverride"]))[0]?.value ?? "";
  return override.split(";").map((s) => s.trim().replace(/^\*\./, ".")).filter((s) => s && s !== "<local>");
}

// src/worker/jdkDownload.ts
import { existsSync as existsSync5, readdirSync } from "node:fs";
import path5 from "node:path";

// src/worker/provision.ts
import { createHash, randomBytes } from "node:crypto";
import { createWriteStream, existsSync as existsSync4 } from "node:fs";
import { mkdir as mkdir2, readdir as readdir2, rename, rm, stat, utimes, writeFile as writeFile2 } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import os2 from "node:os";
import path4 from "node:path";
import tls from "node:tls";

// src/worker/archive.ts
import { createReadStream, existsSync as existsSync3 } from "node:fs";
import { chmod, copyFile, link, mkdir, open, realpath as realpath2, symlink, writeFile } from "node:fs/promises";
import path3 from "node:path";
import { pipeline } from "node:stream/promises";
import { Writable } from "node:stream";
import { createGunzip, inflateRawSync } from "node:zlib";
var WINDOWS2 = process.platform === "win32";
function inside2(dest, name) {
  const clean = name.replace(/\\/g, "/").replace(/^\.\/+/, "");
  if (!clean || clean.startsWith("/") || /^[a-zA-Z]:/.test(clean) || clean.split("/").includes("..")) {
    throw new Error(`unsafe path in archive: ${name}`);
  }
  const target = path3.resolve(dest, clean);
  const root = path3.resolve(dest);
  if (target !== root && !target.startsWith(root + path3.sep)) throw new Error(`unsafe path in archive: ${name}`);
  return target;
}
async function reallyInside(dest, file, name) {
  let existing = file;
  while (!existsSync3(existing) && path3.dirname(existing) !== existing) existing = path3.dirname(existing);
  const [real2, root] = await Promise.all([realpath2(existing), realpath2(dest)]);
  if (real2 !== root && !real2.startsWith(root + path3.sep)) throw new Error(`unsafe link in archive: ${name}`);
}
async function makeLinks(dest, links) {
  for (const l of links) {
    const at = inside2(dest, l.target);
    await reallyInside(dest, path3.dirname(at), l.target);
    await mkdir(path3.dirname(at), { recursive: true });
    if (l.hard) {
      const from = inside2(dest, l.linkName);
      await reallyInside(dest, from, l.linkName);
      await link(from, at).catch(() => copyFile(from, at));
      continue;
    }
    const resolved = path3.resolve(path3.dirname(at), l.linkName);
    inside2(dest, path3.relative(dest, resolved).split(path3.sep).join("/"));
    try {
      await symlink(l.linkName, at);
    } catch (error) {
      if (!WINDOWS2) throw error;
      await copyFile(resolved, at).catch(() => {
      });
    }
  }
}
async function extractTarGz(archive, dest) {
  const links = [];
  let buffer = Buffer.alloc(0);
  let file = null;
  let skip = 0;
  let longName = null;
  let longLink = null;
  let pax = {};
  let globalPax = {};
  let meta = null;
  let ended = false;
  const field = (header, start, length) => {
    const raw = header.subarray(start, start + length);
    const zero = raw.indexOf(0);
    return raw.subarray(0, zero < 0 ? length : zero).toString("utf8");
  };
  const octal = (header, start, length) => {
    if (header[start] & 128) throw new Error("tar entry too large");
    const text = field(header, start, length).trim();
    return text ? parseInt(text, 8) : 0;
  };
  const parsePax = (data) => {
    const out = {};
    let at = 0;
    while (at < data.length) {
      const space = data.indexOf(32, at);
      if (space < 0) break;
      const length = parseInt(data.subarray(at, space).toString("ascii"), 10);
      if (!length) break;
      const record = data.subarray(space + 1, at + length - 1).toString("utf8");
      const eq = record.indexOf("=");
      if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
      at += length;
    }
    return out;
  };
  async function onHeader(header) {
    if (header.every((byte) => byte === 0)) {
      ended = true;
      return;
    }
    let name = field(header, 0, 100);
    const prefix = header.subarray(257, 263).toString("ascii").startsWith("ustar") ? field(header, 345, 155) : "";
    if (prefix) name = `${prefix}/${name}`;
    const size = octal(header, 124, 12);
    const mode = octal(header, 100, 8);
    const type = String.fromCharCode(header[156] || 48);
    if (type === "L" || type === "K" || type === "x" || type === "g") {
      meta = { kind: type, size, chunks: [] };
      skip = 0;
      return;
    }
    const fullName = longName ?? pax.path ?? globalPax.path ?? name;
    const linkName = longLink ?? pax.linkpath ?? field(header, 157, 100);
    longName = longLink = null;
    pax = {};
    const pad = (512 - size % 512) % 512;
    if (type === "5") {
      await mkdir(inside2(dest, fullName), { recursive: true });
      skip = size + pad;
    } else if (type === "2" || type === "1") {
      links.push({ target: fullName, linkName, hard: type === "1", mode });
      skip = size + pad;
    } else if (type === "0" || type === "7") {
      const target = inside2(dest, fullName);
      await mkdir(path3.dirname(target), { recursive: true });
      const handle = await open(target, "w");
      file = { handle, left: size, pad, target, mode };
      if (!size) await finishFile();
    } else {
      skip = size + pad;
    }
  }
  async function finishFile() {
    const done = file;
    file = null;
    await done.handle.close();
    if (!WINDOWS2 && done.mode) await chmod(done.target, done.mode & 4095);
    skip = done.pad;
  }
  async function consume() {
    for (; ; ) {
      if (ended) {
        buffer = Buffer.alloc(0);
        return;
      }
      if (skip) {
        const n = Math.min(skip, buffer.length);
        buffer = buffer.subarray(n);
        skip -= n;
        if (skip) return;
      }
      if (meta) {
        const need = meta.size - meta.chunks.reduce((sum, c) => sum + c.length, 0);
        const n = Math.min(need, buffer.length);
        meta.chunks.push(buffer.subarray(0, n));
        buffer = buffer.subarray(n);
        if (n < need) return;
        const data = Buffer.concat(meta.chunks);
        const kind = meta.kind;
        meta = null;
        if (kind === "L") longName = field(data, 0, data.length);
        else if (kind === "K") longLink = field(data, 0, data.length);
        else if (kind === "x") pax = parsePax(data);
        else globalPax = { ...globalPax, ...parsePax(data) };
        skip = (512 - data.length % 512) % 512;
        continue;
      }
      if (file) {
        const n = Math.min(file.left, buffer.length);
        if (n) await file.handle.write(buffer.subarray(0, n));
        buffer = buffer.subarray(n);
        file.left -= n;
        if (file.left) return;
        await finishFile();
        continue;
      }
      if (buffer.length < 512) return;
      const header = buffer.subarray(0, 512);
      buffer = buffer.subarray(512);
      await onHeader(header);
    }
  }
  await mkdir(dest, { recursive: true });
  try {
    await pipeline(
      createReadStream(archive),
      createGunzip(),
      new Writable({
        write(chunk, _encoding, callback) {
          buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
          consume().then(() => callback(), callback);
        }
      })
    );
  } finally {
    await file?.handle.close().catch(() => {
    });
  }
  if (!ended && (file || meta || buffer.length)) throw new Error("truncated tar archive");
  await makeLinks(dest, links);
}
async function extractZip(archive, dest) {
  const handle = await open(archive, "r");
  try {
    const { size } = await handle.stat();
    const read = async (position, length) => {
      const out = Buffer.alloc(length);
      const { bytesRead } = await handle.read(out, 0, length, position);
      if (bytesRead !== length) throw new Error("truncated zip archive");
      return out;
    };
    const tailLength = Math.min(size, 22 + 65535);
    const tail = await read(size - tailLength, tailLength);
    const eocd = tail.lastIndexOf(Buffer.from([80, 75, 5, 6]));
    if (eocd < 0) throw new Error("not a zip archive");
    let entries = tail.readUInt16LE(eocd + 10);
    let cdSize = tail.readUInt32LE(eocd + 12);
    let cdOffset = tail.readUInt32LE(eocd + 16);
    if (entries === 65535 || cdOffset === 4294967295) {
      const locator = tail.lastIndexOf(Buffer.from([80, 75, 6, 7]), eocd);
      if (locator < 0) throw new Error("broken zip64 archive");
      const record = await read(Number(tail.readBigUInt64LE(locator + 8)), 56);
      entries = Number(record.readBigUInt64LE(32));
      cdSize = Number(record.readBigUInt64LE(40));
      cdOffset = Number(record.readBigUInt64LE(48));
    }
    const cd = await read(cdOffset, cdSize);
    const links = [];
    await mkdir(dest, { recursive: true });
    let at = 0;
    for (let i = 0; i < entries; i++) {
      if (cd.readUInt32LE(at) !== 33639248) throw new Error("broken zip central directory");
      const method = cd.readUInt16LE(at + 10);
      let compressed = cd.readUInt32LE(at + 20);
      let uncompressed = cd.readUInt32LE(at + 24);
      const nameLength = cd.readUInt16LE(at + 28);
      const extraLength = cd.readUInt16LE(at + 30);
      const commentLength = cd.readUInt16LE(at + 32);
      const madeBy = cd.readUInt16LE(at + 4) >> 8;
      const external = cd.readUInt32LE(at + 38);
      let local = cd.readUInt32LE(at + 42);
      const name = cd.subarray(at + 46, at + 46 + nameLength).toString("utf8");
      const extra = cd.subarray(at + 46 + nameLength, at + 46 + nameLength + extraLength);
      for (let e = 0; e + 4 <= extra.length; ) {
        const id = extra.readUInt16LE(e);
        const length = extra.readUInt16LE(e + 2);
        if (id === 1) {
          let p = e + 4;
          if (uncompressed === 4294967295) uncompressed = Number(extra.readBigUInt64LE(p)), p += 8;
          if (compressed === 4294967295) compressed = Number(extra.readBigUInt64LE(p)), p += 8;
          if (local === 4294967295) local = Number(extra.readBigUInt64LE(p));
        }
        e += 4 + length;
      }
      at += 46 + nameLength + extraLength + commentLength;
      const unixMode = madeBy === 3 ? external >>> 16 : 0;
      const target = inside2(dest, name);
      if (name.endsWith("/")) {
        await mkdir(target, { recursive: true });
        continue;
      }
      const header = await read(local, 30);
      if (header.readUInt32LE(0) !== 67324752) throw new Error("broken zip entry");
      const start = local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
      const raw = compressed ? await read(start, compressed) : Buffer.alloc(0);
      const data = method === 0 ? raw : method === 8 ? inflateRawSync(raw) : null;
      if (!data) throw new Error(`unsupported zip compression ${method} for ${name}`);
      if (data.length !== uncompressed) throw new Error(`corrupt zip entry ${name}`);
      if ((unixMode & 61440) === 40960) {
        links.push({ target: name, linkName: data.toString("utf8"), hard: false, mode: unixMode });
        continue;
      }
      await mkdir(path3.dirname(target), { recursive: true });
      await writeFile(target, data);
      if (!WINDOWS2 && unixMode & 511) await chmod(target, unixMode & 4095);
    }
    await makeLinks(dest, links);
  } finally {
    await handle.close();
  }
}

// src/i18n.ts
var current = "en";
function languageOf(tag) {
  return /^zh(?:[-_]|$)/i.test((tag ?? "").trim()) ? "zh" : "en";
}
function setLocale(tag) {
  current = languageOf(tag);
}
var language = () => current;
function messages(group) {
  return group;
}
function t(message, ...args) {
  return message[current].replace(/\{(\d+)\}/g, (placeholder, index) => {
    const value = args[Number(index)];
    return value === void 0 ? placeholder : String(value);
  });
}

// src/worker/provision.ts
var M = messages({
  installing: { en: "Installing {0}\u2026", zh: "\u6B63\u5728\u5B89\u88DD {0}\u2026" },
  waiting: { en: "Waiting for another Orca window to install {0}\u2026", zh: "\u7B49\u5F85\u53E6\u4E00\u500B Orca \u8996\u7A97\u5B89\u88DD {0}\u2026" },
  retrying: { en: "Download of {0} failed, retrying\u2026", zh: "{0} \u4E0B\u8F09\u5931\u6557\uFF0C\u91CD\u8A66\u4E2D\u2026" },
  downloading: { en: "Downloading {0}\u2026 {1}% of {2} MB", zh: "\u6B63\u5728\u4E0B\u8F09 {0}\u2026 {1}%\uFF08\u5171 {2} MB\uFF09" },
  downloadFailed: { en: "Could not download {0} ({1}): {2}", zh: "\u7121\u6CD5\u4E0B\u8F09 {0}\uFF08{1}\uFF09\uFF1A{2}" },
  notInstalled: { en: "{0} did not install correctly", zh: "{0} \u6C92\u6709\u6B63\u78BA\u5B89\u88DD" },
  unexpectedLayout: { en: "unexpected archive layout", zh: "\u58D3\u7E2E\u6A94\u7684\u5167\u5BB9\u4E0D\u7B26\u9810\u671F" },
  tooManyRedirects: { en: "too many redirects", zh: "\u91CD\u65B0\u5C0E\u5411\u6B21\u6578\u904E\u591A" },
  stalled: { en: "the download stalled", zh: "\u4E0B\u8F09\u505C\u4F4F\u4E86" },
  tooLarge: { en: "larger than the expected {0} bytes", zh: "\u8D85\u904E\u9810\u671F\u7684 {0} \u4F4D\u5143\u7D44" },
  incomplete: { en: "got {0} of {1} bytes", zh: "\u53EA\u6536\u5230 {1} \u4F4D\u5143\u7D44\u4E2D\u7684 {0}" },
  // Both must say "SHA-256": download() does not retry a message that does.
  checksumMismatch: { en: "SHA-256 mismatch (expected {0}, got {1})", zh: "SHA-256 \u4E0D\u7B26\uFF08\u9810\u671F {0}\uFF0C\u5BE6\u969B {1}\uFF09" },
  notHttps: { en: "refusing non-HTTPS URL {0}", zh: "\u62D2\u7D55\u975E HTTPS \u7684\u7DB2\u5740 {0}" },
  connectionTimedOut: { en: "connection timed out", zh: "\u9023\u7DDA\u903E\u6642" },
  proxyAnswered: { en: "proxy {0} answered {1}", zh: "Proxy {0} \u56DE\u61C9 {1}" },
  proxyTimedOut: { en: "proxy {0} timed out", zh: "Proxy {0} \u903E\u6642" },
  proxyError: { en: "proxy {0}: {1}", zh: "Proxy {0}\uFF1A{1}" }
});
var MARKER = ".orca-java";
var PROJECT_JDK_PREFIX = "jdk-temurin-";
var LOCK_STALE_MS = 2 * 6e4;
var LOCK_HEARTBEAT_MS = 2e4;
var IDLE_TIMEOUT_MS = 6e4;
var ATTEMPTS = 3;
var KEEP_UNUSED_MS = 14 * 24 * 60 * 6e4;
function stateRoot() {
  if (process.platform === "win32") return path4.join(process.env.LOCALAPPDATA || path4.join(os2.homedir(), "AppData", "Local"), "orca-java");
  if (process.platform === "darwin") return path4.join(os2.homedir(), "Library", "Caches", "orca-java");
  return path4.join(process.env.XDG_CACHE_HOME || path4.join(os2.homedir(), ".cache"), "orca-java");
}
var managedRoot = () => path4.join(stateRoot(), "runtime");
function installed(component) {
  const dir = path4.join(managedRoot(), component.id);
  return existsSync4(path4.join(dir, MARKER)) ? payload(component, dir) : null;
}
var payload = (component, dir) => component.download.format === "jar" ? path4.join(dir, path4.basename(new URL(component.download.url).pathname)) : dir;
async function touch(component) {
  const marker = path4.join(managedRoot(), component.id, MARKER);
  const now = /* @__PURE__ */ new Date();
  await utimes(marker, now, now).catch(() => {
  });
}
var inFlight = /* @__PURE__ */ new Map();
function ensure(component, progress) {
  const done = installed(component);
  if (done) return Promise.resolve(done);
  let running = inFlight.get(component.id);
  if (!running) {
    running = install(component, progress).finally(() => inFlight.delete(component.id));
    inFlight.set(component.id, running);
  }
  return running;
}
async function install(component, progress) {
  const root = managedRoot();
  const dir = path4.join(root, component.id);
  await mkdir2(root, { recursive: true });
  const release = await lock(path4.join(root, `${component.id}.lock`), () => installed(component) !== null, progress, component);
  try {
    const already = installed(component);
    if (already) return already;
    const downloads = path4.join(root, ".downloads");
    await mkdir2(downloads, { recursive: true });
    const file = path4.join(downloads, `${component.id}-${randomBytes(4).toString("hex")}.part`);
    const temp = path4.join(root, `.tmp-${component.id}-${randomBytes(4).toString("hex")}`);
    try {
      await download(component, file, progress);
      progress(t(M.installing, t(component.title)));
      await rm(dir, { recursive: true, force: true });
      let tree;
      if (component.download.format === "jar") {
        tree = temp;
        await mkdir2(tree, { recursive: true });
        await rename(file, payload(component, tree));
      } else {
        const unpacked = path4.join(temp, "unpacked");
        if (component.download.format === "zip") await extractZip(file, unpacked);
        else await extractTarGz(file, unpacked);
        tree = await findHome(unpacked);
      }
      const marker = { id: component.id, version: component.version, sha256: component.download.sha256, url: component.download.url, installedAt: (/* @__PURE__ */ new Date()).toISOString() };
      await writeFile2(path4.join(tree, MARKER), JSON.stringify(marker, null, 2));
      await rename(tree, dir);
    } finally {
      await rm(file, { force: true }).catch(() => {
      });
      await rm(temp, { recursive: true, force: true }).catch(() => {
      });
    }
    const done = installed(component);
    if (!done) throw new Error(t(M.notInstalled, t(component.title)));
    return done;
  } finally {
    await release();
  }
}
async function findHome(unpacked) {
  const looksLikeHome = (dir) => existsSync4(path4.join(dir, "release")) || existsSync4(path4.join(dir, "plugins"));
  if (looksLikeHome(unpacked)) return unpacked;
  const server = path4.join(unpacked, "extension", "server");
  if (existsSync4(server)) return server;
  for (const name of await readdir2(unpacked)) {
    const top = path4.join(unpacked, name);
    if (looksLikeHome(top)) return top;
    const mac = path4.join(top, "Contents", "Home");
    if (looksLikeHome(mac)) return mac;
  }
  throw new Error(t(M.unexpectedLayout));
}
async function lock(lockDir, finished, progress, component) {
  let waitingSaid = false;
  for (; ; ) {
    try {
      await mkdir2(lockDir);
      await writeFile2(path4.join(lockDir, "owner"), `${process.pid} ${os2.hostname()}`).catch(() => {
      });
      const heartbeat = setInterval(() => {
        const now = /* @__PURE__ */ new Date();
        void utimes(lockDir, now, now).catch(() => {
        });
      }, LOCK_HEARTBEAT_MS);
      heartbeat.unref?.();
      return async () => {
        clearInterval(heartbeat);
        await rm(lockDir, { recursive: true, force: true }).catch(() => {
        });
      };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    if (finished()) return async () => {
    };
    const age = await stat(lockDir).then((s) => Date.now() - s.mtimeMs, () => 0);
    if (age > LOCK_STALE_MS) {
      await rm(lockDir, { recursive: true, force: true }).catch(() => {
      });
      continue;
    }
    if (!waitingSaid) progress(t(M.waiting, t(component.title)));
    waitingSaid = true;
    await new Promise((resolve) => setTimeout(resolve, 1e3));
  }
}
async function download(component, file, progress) {
  let lastError;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      await downloadOnce(component, file, progress);
      return;
    } catch (error) {
      lastError = error;
      await rm(file, { force: true }).catch(() => {
      });
      if (error.message.includes("SHA-256") || attempt === ATTEMPTS) break;
      progress(t(M.retrying, t(component.title)));
      await new Promise((resolve) => setTimeout(resolve, attempt * 2e3));
    }
  }
  throw new Error(t(M.downloadFailed, t(component.title), component.download.url, lastError?.message ?? lastError));
}
function downloadOnce(component, file, progress) {
  const { url, sha256, size } = component.download;
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const fetchUrl = (target, redirects) => {
      get(target, (error, response) => {
        if (error) return fail(error);
        const res = response;
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirects >= 8) return fail(new Error(t(M.tooManyRedirects)));
          return fetchUrl(new URL(res.headers.location, target).href, redirects + 1);
        }
        if (status !== 200) {
          res.resume();
          return fail(new Error(`HTTP ${status}`));
        }
        const hash2 = createHash("sha256");
        const out = createWriteStream(file);
        let received = 0;
        let lastPercent = -1;
        res.setTimeout(IDLE_TIMEOUT_MS, () => res.destroy(new Error(t(M.stalled))));
        res.on("data", (chunk) => {
          received += chunk.length;
          hash2.update(chunk);
          if (received > size) res.destroy(new Error(t(M.tooLarge, size)));
          const percent = Math.floor(100 * received / size);
          if (percent !== lastPercent && percent % 2 === 0) {
            lastPercent = percent;
            progress(t(M.downloading, t(component.title), Math.min(percent, 100), (size / 1048576).toFixed(0)));
          }
        });
        res.on("error", (e) => {
          out.destroy();
          fail(e);
        });
        res.pipe(out);
        out.on("error", fail);
        out.on("finish", () => {
          if (settled) return;
          if (received !== size) return fail(new Error(t(M.incomplete, received, size)));
          const actual = hash2.digest("hex");
          if (actual !== sha256) return fail(new Error(t(M.checksumMismatch, sha256, actual)));
          settled = true;
          resolve();
        });
      });
    };
    fetchUrl(url, 0);
  });
}
var USER_AGENT = "orca-java-plugin";
function fetchJson(target, maxBytes = 1e6) {
  return new Promise((resolve, reject) => {
    const fetchUrl = (url, redirects) => {
      get(url, (error, response) => {
        if (error) return reject(error);
        const res = response;
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirects >= 8) return reject(new Error(t(M.tooManyRedirects)));
          return fetchUrl(new URL(res.headers.location, url).href, redirects + 1);
        }
        if (status !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${status}`));
        }
        const chunks = [];
        let received = 0;
        res.setTimeout(IDLE_TIMEOUT_MS, () => res.destroy(new Error(t(M.stalled))));
        res.on("data", (chunk) => {
          received += chunk.length;
          if (received > maxBytes) res.destroy(new Error(t(M.tooLarge, maxBytes)));
          else chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch (e) {
            reject(e);
          }
        });
      });
    };
    fetchUrl(target, 0);
  });
}
function get(target, callback) {
  const url = new URL(target);
  if (url.protocol !== "https:") return callback(new Error(t(M.notHttps, target)));
  const port = Number(url.port || 443);
  const options = {
    host: url.hostname,
    port,
    path: url.pathname + url.search,
    headers: { "User-Agent": USER_AGENT, Accept: "*/*" },
    timeout: IDLE_TIMEOUT_MS
  };
  const proxy = proxyFor(url);
  const send = (extra) => {
    const request = https.get({ ...options, ...extra }, (res) => callback(null, res));
    request.on("timeout", () => request.destroy(new Error(t(M.connectionTimedOut))));
    request.on("error", (error) => callback(error));
  };
  if (!proxy) return send({});
  const connect = (proxy.protocol === "https:" ? https : http).request({
    host: proxy.hostname,
    port: Number(proxy.port || (proxy.protocol === "https:" ? 443 : 80)),
    method: "CONNECT",
    path: `${url.hostname}:${port}`,
    headers: {
      Host: `${url.hostname}:${port}`,
      "User-Agent": USER_AGENT,
      ...proxy.username ? { "Proxy-Authorization": `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString("base64")}` } : {}
    },
    timeout: IDLE_TIMEOUT_MS
  });
  connect.on("connect", (res, socket) => {
    if (res.statusCode !== 200) {
      socket.destroy();
      return callback(new Error(t(M.proxyAnswered, proxy.host, res.statusCode)));
    }
    send({ createConnection: () => tls.connect({ socket, servername: url.hostname }), agent: false });
  });
  connect.on("timeout", () => connect.destroy(new Error(t(M.proxyTimedOut, proxy.host))));
  connect.on("error", (error) => callback(new Error(t(M.proxyError, proxy.host, error.message))));
  connect.end();
}
var proxySetting = "";
function configureDownloads(options) {
  proxySetting = options.proxy?.trim() ?? "";
}
function proxyFor(url) {
  if (proxySetting === "direct") return null;
  const host = url.hostname.toLowerCase();
  if (!proxySetting && noProxy().some((entry) => entry === "*" || host === entry.replace(/^\./, "") || host.endsWith(entry.startsWith(".") ? entry : `.${entry}`))) return null;
  const value = proxySetting || systemProxy();
  if (!value) return null;
  try {
    return new URL(value.includes("://") ? value : `http://${value}`);
  } catch {
    return null;
  }
}
async function collectGarbage(current2, log) {
  const root = managedRoot();
  const keep = new Set(current2.map((c) => c.id));
  let names;
  try {
    names = await readdir2(root);
  } catch {
    return;
  }
  for (const name of names) {
    const full = path4.join(root, name);
    try {
      if (name === ".downloads" || name.startsWith(".tmp-")) {
        const age = Date.now() - (await stat(full)).mtimeMs;
        if (age > LOCK_STALE_MS * 5 && !await anyLock(root)) await rm(full, { recursive: true, force: true });
        continue;
      }
      if (keep.has(name) || name.endsWith(".lock") || name.startsWith(PROJECT_JDK_PREFIX)) continue;
      const marker = path4.join(full, MARKER);
      const used = existsSync4(marker) ? (await stat(marker)).mtimeMs : (await stat(full)).mtimeMs;
      if (Date.now() - used > KEEP_UNUSED_MS) {
        await rm(full, { recursive: true, force: true });
        log(`[provision] removed unused ${name}`);
      }
    } catch (error) {
      log(`[provision] could not clean up ${name}: ${error.message}`);
    }
  }
}
async function anyLock(root) {
  return (await readdir2(root).catch(() => [])).some((name) => name.endsWith(".lock"));
}

// src/worker/jdkDownload.ts
function adoptiumPlatform(platform = process.platform, arch = process.arch) {
  const os9 = platform === "win32" ? "windows" : platform === "darwin" ? "mac" : platform === "linux" ? "linux" : null;
  const cpu = arch === "x64" ? "x64" : arch === "arm64" ? "aarch64" : null;
  if (!os9 || !cpu || os9 === "windows" && cpu === "aarch64") return null;
  return { os: os9, arch: cpu };
}
function adoptiumUrl(feature, where) {
  const query = new URLSearchParams({ architecture: where.arch, image_type: "jdk", os: where.os, vendor: "eclipse" });
  return `https://api.adoptium.net/v3/assets/latest/${feature}/hotspot?${query}`;
}
function componentFromAdoptium(answer2, feature) {
  const first = Array.isArray(answer2) ? answer2[0] : null;
  const pkg = first?.binary?.package;
  const release = String(first?.release_name ?? "");
  const link2 = String(pkg?.link ?? "");
  const name = String(pkg?.name ?? "");
  const sha256 = String(pkg?.checksum ?? "").toLowerCase();
  const size = Number(pkg?.size);
  if (!pkg || !release) throw new Error(`Adoptium has no Temurin ${feature} JDK for this platform`);
  if (!link2.startsWith("https://github.com/adoptium/")) throw new Error(`Adoptium answered a link outside github.com/adoptium: ${link2}`);
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("Adoptium answered without a SHA-256");
  if (!Number.isFinite(size) || size <= 0 || size > 1e9) throw new Error(`Adoptium answered an unexpected size: ${pkg.size}`);
  const format = /\.zip$/i.test(name || link2) ? "zip" : /\.tar\.gz$/i.test(name || link2) ? "tar.gz" : null;
  if (!format) throw new Error(`Adoptium answered an archive this plugin cannot unpack: ${name || link2}`);
  const id = `${PROJECT_JDK_PREFIX}${release.replace(/^jdk-?/, "").replace(/[^\w.+-]/g, "_")}`;
  const title = `Temurin ${release.replace(/^jdk-?/, "")}`;
  return { id, title: { en: title, zh: title }, version: release, download: { url: link2, sha256, size, format } };
}
function downloadedJdkHomes(root = managedRoot()) {
  try {
    return readdirSync(root).filter((name) => name.startsWith(PROJECT_JDK_PREFIX) && existsSync5(path5.join(root, name, ".orca-java"))).map((name) => path5.join(root, name));
  } catch {
    return [];
  }
}

// src/worker/jdks.ts
var WINDOWS3 = process.platform === "win32";
var exe = (name) => WINDOWS3 ? `${name}.exe` : name;
function readJdk(given) {
  const home = path6.resolve(given);
  try {
    if (!existsSync6(path6.join(home, "bin", exe("java")))) return null;
    const release = readFileSync(path6.join(home, "release"), "utf8");
    const version = /^JAVA_VERSION="?([^"\r\n]+)"?/m.exec(release)?.[1];
    if (!version) return null;
    const parts = version.split(/[.+_-]/);
    const major = parts[0] === "1" ? Number(parts[1]) : Number(parts[0]);
    if (!Number.isFinite(major) || major < 1) return null;
    const sources = existsSync6(path6.join(home, "lib", "src.zip")) || existsSync6(path6.join(home, "src.zip"));
    const compiler = existsSync6(path6.join(home, "bin", exe("javac")));
    const modules = /^MODULES="?([^"\r\n]*)"?/m.exec(release)?.[1];
    const debug = modules !== void 0 ? modules.split(/\s+/).includes("jdk.jdi") : compiler;
    return { home, version, major, name: major <= 8 ? `JavaSE-1.${major}` : `JavaSE-${major}`, sources, compiler, debugger: debug };
  } catch {
    return null;
  }
}
function children(dir) {
  try {
    return readdirSync2(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory() || entry.isSymbolicLink()).map((entry) => path6.join(dir, entry.name));
  } catch {
    return [];
  }
}
function homesIn(dir) {
  const out = [];
  for (const child of children(dir)) {
    out.push(child);
    const mac = path6.join(child, "Contents", "Home");
    if (existsSync6(mac)) out.push(mac);
  }
  return out;
}
function candidates() {
  const home = os3.homedir();
  const env = (name) => userEnv(name).trim();
  const list = [];
  for (const name of ["JAVA_HOME", "JDK_HOME"]) if (env(name)) list.push(env(name));
  for (const [name, value] of Object.entries(process.env)) if (/^JAVA_HOME_\d+/.test(name) && value) list.push(value);
  list.push(...registryJdks(), ...pathJdks());
  list.push(...downloadedJdkHomes());
  const managers = [
    path6.join(home, ".jdks"),
    // IntelliJ
    path6.join(home, ".sdkman", "candidates", "java"),
    path6.join(home, ".asdf", "installs", "java"),
    path6.join(env("XDG_DATA_HOME") || path6.join(home, ".local", "share"), "mise", "installs", "java"),
    path6.join(home, ".local", "share", "rtx", "installs", "java"),
    path6.join(home, ".jabba", "jdk"),
    path6.join(home, ".gradle", "jdks"),
    path6.join(env("GRADLE_USER_HOME") || path6.join(home, ".gradle"), "jdks"),
    path6.join(home, ".m2", "jdks"),
    path6.join(home, ".local", "share", "jdtls")
    // scripts/install-jdtls.ps1
  ];
  if (WINDOWS3) {
    const programs = [env("ProgramFiles"), env("ProgramFiles(x86)"), env("ProgramW6432"), env("LOCALAPPDATA") && path6.join(env("LOCALAPPDATA"), "Programs")].filter(Boolean);
    const vendors = ["Java", "Eclipse Adoptium", "Eclipse Foundation", "AdoptOpenJDK", "Amazon Corretto", "Microsoft", "Zulu", "Azul Systems\\Zulu", "BellSoft", "LibericaJDK", "Semeru", "IBM\\Semeru", "RedHat", "OpenJDK", "ojdkbuild", "SapMachine", "GraalVM", "Oracle\\Java"];
    for (const base of programs) for (const vendor of vendors) managers.push(path6.join(base, vendor));
    managers.push(path6.join(home, "scoop", "apps"));
  } else if (process.platform === "darwin") {
    managers.push("/Library/Java/JavaVirtualMachines", path6.join(home, "Library", "Java", "JavaVirtualMachines"));
    for (const brew of ["/opt/homebrew/opt", "/usr/local/opt"]) {
      for (const formula of children(brew)) if (/openjdk|temurin|corretto|zulu/.test(path6.basename(formula))) list.push(path6.join(formula, "libexec", "openjdk.jdk", "Contents", "Home"), formula);
    }
  } else {
    managers.push("/usr/lib/jvm", "/usr/lib64/jvm", "/usr/java", "/opt/java", "/opt/jdk", "/opt", "/usr/local/java", "/usr/local/lib/jvm");
    list.push("/usr/lib/jvm/default-java");
  }
  for (const dir of managers) {
    if (dir.endsWith(path6.join("scoop", "apps"))) {
      for (const app of children(dir)) if (/jdk|java|temurin|corretto|zulu/i.test(path6.basename(app))) list.push(...homesIn(app));
      continue;
    }
    list.push(...homesIn(dir));
    for (const child of children(dir)) if (!readJdk(child)) list.push(...homesIn(child).slice(0, 20));
  }
  return list;
}
function detectJdks() {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const candidate of candidates()) {
    let real2;
    try {
      real2 = realpathSync(candidate);
    } catch {
      continue;
    }
    const key2 = WINDOWS3 || process.platform === "darwin" ? real2.toLowerCase() : real2;
    if (seen.has(key2)) continue;
    seen.add(key2);
    const jdk = readJdk(real2);
    if (jdk) out.push({ ...jdk, home: path6.resolve(candidate) });
  }
  return out.sort((a, b) => b.major - a.major || compareVersions(b.version, a.version));
}
function compareVersions(a, b) {
  const pa = a.split(/[.+_-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.+_-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}
function buildRuntimes(configured, detected, preferred) {
  const chosen = /* @__PURE__ */ new Map();
  const score = (j) => (j.compiler ? 2 : 0) + (j.sources ? 1 : 0);
  for (const jdk of configured) if (!chosen.has(jdk.name)) chosen.set(jdk.name, jdk);
  if (preferred && !configured.some((j) => j.name === preferred.name)) chosen.set(preferred.name, preferred);
  const locked = new Set(chosen.keys());
  for (const jdk of detected) {
    if (locked.has(jdk.name)) continue;
    const current2 = chosen.get(jdk.name);
    if (!current2 || score(jdk) > score(current2) || score(jdk) === score(current2) && compareVersions(jdk.version, current2.version) > 0) chosen.set(jdk.name, jdk);
  }
  return [...chosen.values()].sort((a, b) => a.major - b.major).map((j) => ({ name: j.name, path: j.home, ...preferred && j.name === preferred.name ? { default: true } : {} }));
}

// src/worker/hub.ts
import { existsSync as existsSync11, statSync as statSync2, watch } from "node:fs";
import { mkdir as mkdir4, readdir as readdir4, readFile as readFile3, rm as rm3, writeFile as writeFile4 } from "node:fs/promises";
import path12 from "node:path";
import { fileURLToPath as fileURLToPath2, pathToFileURL as pathToFileURL2 } from "node:url";

// src/worker/edits.ts
function fileOps(edit) {
  const ops = [];
  if (!edit || typeof edit !== "object") return ops;
  if (Array.isArray(edit.documentChanges)) {
    for (const change of edit.documentChanges) {
      if (change?.textDocument?.uri) {
        ops.push({ kind: "edit", uri: change.textDocument.uri, edits: (change.edits ?? []).map(plainEdit) });
      } else if (change?.kind === "create") {
        ops.push({ kind: "create", uri: change.uri, overwrite: !!change.options?.overwrite, ignoreIfExists: !!change.options?.ignoreIfExists });
      } else if (change?.kind === "rename") {
        ops.push({ kind: "rename", oldUri: change.oldUri, newUri: change.newUri, overwrite: !!change.options?.overwrite, ignoreIfExists: !!change.options?.ignoreIfExists });
      } else if (change?.kind === "delete") {
        ops.push({ kind: "delete", uri: change.uri, recursive: !!change.options?.recursive, ignoreIfNotExists: !!change.options?.ignoreIfNotExists });
      }
    }
  } else if (edit.changes && typeof edit.changes === "object") {
    for (const [uri, edits] of Object.entries(edit.changes)) ops.push({ kind: "edit", uri, edits: (edits ?? []).map(plainEdit) });
  }
  return ops;
}
function plainEdit(edit) {
  return { range: edit.range, newText: String(edit.newText ?? edit.snippet?.value ?? "") };
}
function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13) {
      if (text.charCodeAt(i + 1) === 10) i++;
      starts.push(i + 1);
    } else if (c === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}
function offsetAt(text, starts, line, character) {
  if (line >= starts.length) return text.length;
  if (line < 0) return 0;
  const start = starts[line];
  let end = line + 1 < starts.length ? starts[line + 1] : text.length;
  if (end > start && text.charCodeAt(end - 1) === 10) end--;
  if (end > start && text.charCodeAt(end - 1) === 13) end--;
  return Math.min(start + Math.max(0, character), end);
}
function applyTextEdits(text, edits) {
  if (!edits.length) return text;
  const starts = lineStarts(text);
  const resolved = edits.map((edit, index) => ({
    start: offsetAt(text, starts, edit.range.start.line, edit.range.start.character),
    end: offsetAt(text, starts, edit.range.end.line, edit.range.end.character),
    newText: edit.newText,
    index
  }));
  resolved.sort((a, b) => a.start - b.start || a.end - b.end || a.index - b.index);
  let out = "";
  let at = 0;
  for (const edit of resolved) {
    if (edit.start < at) throw new Error("overlapping text edits");
    out += text.slice(at, edit.start) + edit.newText;
    at = Math.max(at, edit.end);
  }
  return out + text.slice(at);
}
function applyContentChanges(text, changes) {
  for (const change of changes ?? []) {
    text = change?.range ? applyTextEdits(text, [{ range: change.range, newText: String(change.text ?? "") }]) : String(change?.text ?? "");
  }
  return text;
}

// src/worker/jdtls.ts
import { spawn } from "node:child_process";
var JdtlsProcess = class {
  constructor(command, args, cwd, log) {
    this.log = log;
    this.proc = spawn(command, args, { cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.proc.stdout.on("data", (data) => this.onData(data));
    this.proc.stderr.on("data", (data) => {
      const text = String(data).trim();
      if (text && !/^WARNING:/m.test(text)) log(`[jdtls stderr] ${text.slice(0, 800)}`);
    });
    this.proc.on("error", (error) => {
      log(`[jdtls] failed to start: ${error.message}`);
      this.finish(-1);
    });
    this.proc.on("exit", (code) => this.finish(code));
  }
  log;
  proc;
  chunks = [];
  buffered = 0;
  exited = false;
  onMessage = () => {
  };
  onExit = () => {
  };
  /** After onExit: for whoever waits for the process to be gone. */
  onExitSettled = () => {
  };
  get alive() {
    return !this.exited;
  }
  get pid() {
    return this.proc.pid;
  }
  send(message) {
    if (this.exited) return;
    const body = Buffer.from(JSON.stringify(message), "utf8");
    this.proc.stdin.write(`Content-Length: ${body.length}\r
\r
`);
    this.proc.stdin.write(body);
  }
  kill() {
    if (!this.exited) this.proc.kill();
  }
  finish(code) {
    if (this.exited) return;
    this.exited = true;
    try {
      this.onExit(code);
    } finally {
      this.onExitSettled();
    }
  }
  onData(data) {
    this.chunks.push(data);
    this.buffered += data.length;
    let buffer = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks, this.buffered);
    for (; ; ) {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) break;
      const match = /Content-Length:\s*(\d+)/i.exec(buffer.subarray(0, headerEnd).toString("ascii"));
      if (!match) {
        buffer = buffer.subarray(headerEnd + 4);
        continue;
      }
      const length = Number(match[1]);
      const start = headerEnd + 4;
      if (buffer.length < start + length) break;
      const body = buffer.subarray(start, start + length).toString("utf8");
      buffer = buffer.subarray(start + length);
      try {
        this.onMessage(JSON.parse(body));
      } catch (error) {
        this.log(`[jdtls] unreadable message: ${error.message}`);
      }
    }
    this.chunks = buffer.length ? [buffer] : [];
    this.buffered = buffer.length;
  }
};

// src/worker/lombokOutline.ts
var KIND = { class: 5, method: 6, field: 8, constructor: 9, enum: 10, interface: 11, struct: 23 };
var LOGGERS = {
  Slf4j: "Logger",
  XSlf4j: "XLogger",
  Log: "Logger",
  Log4j: "Logger",
  Log4j2: "Logger",
  CommonsLog: "Log",
  JBossLog: "Logger",
  Flogger: "FluentLogger",
  CustomLog: "Logger"
};
var CORE = ["Getter", "Setter", "Data", "Value", "ToString", "EqualsAndHashCode", "NoArgsConstructor", "RequiredArgsConstructor", "AllArgsConstructor", "Builder", "With", "NonNull"];
var PACKAGES = {
  lombok: CORE,
  "lombok.experimental": ["SuperBuilder", "Accessors", "NonFinal", "With", "Wither"],
  "lombok.extern.slf4j": ["Slf4j", "XSlf4j"],
  "lombok.extern.java": ["Log"],
  "lombok.extern.log4j": ["Log4j", "Log4j2"],
  "lombok.extern.apachecommons": ["CommonsLog"],
  "lombok.extern.jbosslog": ["JBossLog"],
  "lombok.extern.flogger": ["Flogger"]
};
function blank(text, strings) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === "/" && next === "/") {
      const end = text.indexOf("\n", i);
      const stop = end < 0 ? text.length : end;
      out += " ".repeat(stop - i);
      i = stop;
    } else if (c === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
    } else if (c === '"' && text.startsWith('"""', i)) {
      const end = text.indexOf('"""', i + 3);
      const stop = end < 0 ? text.length : end + 3;
      out += strings ? '"""' + text.slice(i + 3, stop - 3).replace(/[^\n]/g, " ") + '"""' : text.slice(i, stop);
      i = stop;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
      const stop = Math.min(j + 1, text.length);
      out += strings ? c + " ".repeat(Math.max(0, stop - i - 2)) + (stop - i >= 2 ? text[stop - 1] : "") : text.slice(i, stop);
      i = stop;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}
function annotationsIn(code, plain, base) {
  const found = [];
  const re = /@\s*([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)/g;
  let m;
  while (m = re.exec(plain)) {
    if (m[1] === "interface") continue;
    let end = m.index + m[0].length;
    let args = "";
    let j = end;
    while (j < plain.length && /\s/.test(plain[j])) j++;
    if (plain[j] === "(") {
      let depth = 0;
      let k = j;
      for (; k < plain.length; k++) {
        if (plain[k] === "(") depth++;
        else if (plain[k] === ")" && --depth === 0) break;
      }
      args = code.slice(j + 1, k);
      end = k + 1;
      re.lastIndex = end;
    }
    found.push({ name: m[1].replace(/\s+/g, ""), args, start: base + m.index, end: base + end });
  }
  return found;
}
function lombokNames(text) {
  const names = /* @__PURE__ */ new Set();
  for (const m of text.matchAll(/^\s*import\s+(lombok(?:\.[\w$]+)*)\s*\.\s*(\*|[\w$]+)\s*;/gm)) {
    if (m[2] === "*") for (const name of PACKAGES[m[1]] ?? []) names.add(name);
    else names.add(m[2]);
  }
  return names;
}
var offsetsOf = (text) => {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return {
    offset: (p) => Math.min(text.length, (starts[p.line] ?? text.length) + p.character),
    position: (offset) => {
      let lo = 0;
      let hi = starts.length - 1;
      while (lo < hi) {
        const mid = lo + hi + 1 >> 1;
        if (starts[mid] <= offset) lo = mid;
        else hi = mid - 1;
      }
      return { line: lo, character: offset - starts[lo] };
    }
  };
};
var capitalize = (name) => name.charAt(0).toUpperCase() + name.slice(1);
var MODIFIERS = /* @__PURE__ */ new Set(["public", "protected", "private", "static", "final", "transient", "volatile"]);
function addLombokMembers(symbols, text) {
  if (!Array.isArray(symbols) || !/\blombok\b/.test(text)) return symbols;
  const imported = lombokNames(text);
  const code = blank(text, false);
  const plain = blank(text, true);
  const { offset, position } = offsetsOf(text);
  const isLombok = (a, simple) => a.name === simple ? imported.has(simple) : a.name.startsWith("lombok.") && a.name.endsWith(`.${simple}`);
  const find = (list, ...simple) => list.find((a) => simple.some((s) => isLombok(a, s)));
  const disabled = (a) => !!a && /\bNONE\b/.test(a.args);
  const flag = (a, key2) => !!a && new RegExp(`\\b${key2}\\s*=\\s*true\\b`).test(a.args);
  const stringArg = (a, key2) => a ? new RegExp(`\\b${key2}\\s*=\\s*"([^"]*)"`).exec(a.args)?.[1] ?? "" : "";
  const header = (s) => {
    const from = offset(s.range.start);
    const to = offset(s.selectionRange.start);
    return { from, code: code.slice(from, to), plain: plain.slice(from, to) };
  };
  function fieldOf(symbol) {
    const h = header(symbol);
    const annotations = annotationsIn(h.code, h.plain, h.from);
    let rest = h.plain;
    for (const a of [...annotations].reverse()) rest = rest.slice(0, a.start - h.from) + " ".repeat(a.end - a.start) + rest.slice(a.end - h.from);
    const words = rest.trim().split(/\s+/);
    let i = 0;
    const mods = /* @__PURE__ */ new Set();
    while (i < words.length && MODIFIERS.has(words[i])) mods.add(words[i++]);
    let type = words.slice(i).join(" ").replace(/\s*([<>,\[\]])\s*/g, "$1").replace(/,/g, ", ").trim();
    if (!type) type = /([\w$.<>\[\], ?]+?)\s+[\w$]+\s*(?:=[^,;]*)?,\s*$/.exec(plain.slice(Math.max(0, h.from - 200), h.from))?.[1]?.trim() ?? "Object";
    const after = plain.slice(offset(symbol.selectionRange.end), offset(symbol.range.end) + 1);
    return {
      symbol,
      name: symbol.name,
      type,
      isStatic: mods.has("static"),
      isFinal: mods.has("final"),
      initialized: /^\s*(?:\[\s*\]\s*)*=/.test(after),
      annotations
    };
  }
  function visit(type) {
    const children2 = type.children ?? [];
    for (const child of children2) if ([KIND.class, KIND.enum].includes(child.kind)) visit(child);
    if (type.kind !== KIND.class && type.kind !== KIND.enum) return;
    const h = header(type);
    if (/\b(record|interface)\b/.test(h.plain.replace(/@\s*interface/g, ""))) return;
    const own2 = annotationsIn(h.code, h.plain, h.from);
    const fields2 = children2.filter((c) => c.kind === KIND.field).map(fieldOf);
    const usesLombok = (list) => list.some((a) => a.name.startsWith("lombok.") || imported.has(a.name));
    if (!usesLombok(own2) && !fields2.some((f) => usesLombok(f.annotations))) return;
    const methodNames = new Set(children2.filter((c) => c.kind === KIND.method).map((c) => c.name.replace(/\(.*$/, "")));
    const hasConstructor = children2.some((c) => c.kind === KIND.constructor);
    const className = type.name.replace(/<.*$/, "");
    const at = (start, end) => ({ start: position(start), end: position(end) });
    const added = [];
    const add = (name, kind, detail, range, why) => {
      const base = name.replace(/\(.*$/, "");
      if (kind === KIND.method && methodNames.has(base)) return;
      if (kind === KIND.method) methodNames.add(base);
      if (added.some((s) => s.name === name)) return;
      added.push({ name, detail: `${detail}${detail ? "  " : ""}\xB7 @${why}`, kind, range, selectionRange: range, lombok: true });
    };
    const fieldRange = (f) => f.symbol.selectionRange;
    const annotationRange = (a) => at(a.start, a.end);
    const data = find(own2, "Data");
    const value = find(own2, "Value");
    const classGetter = find(own2, "Getter");
    const classSetter = find(own2, "Setter");
    const classWith = find(own2, "With", "Wither");
    const accessors = find(own2, "Accessors");
    const fluent = flag(accessors, "fluent");
    const instance = fields2.filter((f) => !f.isStatic && !f.name.startsWith("$"));
    const finalOf = (f) => f.isFinal || !!value && !find(f.annotations, "NonFinal");
    for (const f of fields2) {
      const fieldAccessors = find(f.annotations, "Accessors") ?? accessors;
      const fluentHere = fieldAccessors ? flag(fieldAccessors, "fluent") : fluent;
      const getter = find(f.annotations, "Getter") ?? (f.isStatic ? void 0 : classGetter ?? data ?? value);
      if (getter && !disabled(getter)) {
        const bool = f.type === "boolean";
        const name = fluentHere ? f.name : bool ? /^is[A-Z]/.test(f.name) ? f.name : `is${capitalize(f.name)}` : `get${capitalize(f.name)}`;
        add(`${name}()`, KIND.method, ` : ${f.type}`, fieldRange(f), getter.name.replace(/^.*\./, ""));
      }
      const setter = find(f.annotations, "Setter") ?? (f.isStatic || finalOf(f) ? void 0 : classSetter ?? data);
      if (setter && !disabled(setter) && !finalOf(f)) {
        const bare = f.type === "boolean" && /^is[A-Z]/.test(f.name) ? f.name.slice(2) : capitalize(f.name);
        add(`${fluentHere ? f.name : `set${bare}`}(${f.type})`, KIND.method, fluentHere ? ` : ${className}` : " : void", fieldRange(f), setter.name.replace(/^.*\./, ""));
      }
      const wither = find(f.annotations, "With", "Wither") ?? (f.isStatic ? void 0 : classWith);
      if (wither && !disabled(wither) && !(finalOf(f) && f.initialized)) {
        const bare = f.type === "boolean" && /^is[A-Z]/.test(f.name) ? f.name.slice(2) : capitalize(f.name);
        add(`with${bare}(${f.type})`, KIND.method, ` : ${className}`, fieldRange(f), wither.name.replace(/^.*\./, ""));
      }
    }
    const all = instance.filter((f) => !(finalOf(f) && f.initialized));
    const required = instance.filter((f) => !f.initialized && (finalOf(f) || !!find(f.annotations, "NonNull")));
    const explicit = find(own2, "NoArgsConstructor", "RequiredArgsConstructor", "AllArgsConstructor");
    const constructor = (a, params, why) => {
      const list = params.map((f) => f.type).join(", ");
      const staticName = stringArg(a, "staticName");
      if (staticName) add(`${staticName}(${list})`, KIND.method, ` : ${className}`, annotationRange(a), why);
      else add(`${className}(${list})`, KIND.constructor, "", annotationRange(a), why);
    };
    for (const a of own2) {
      if (isLombok(a, "NoArgsConstructor")) constructor(a, [], "NoArgsConstructor");
      else if (isLombok(a, "RequiredArgsConstructor")) constructor(a, required, "RequiredArgsConstructor");
      else if (isLombok(a, "AllArgsConstructor")) constructor(a, all, "AllArgsConstructor");
    }
    const builder = find(own2, "Builder", "SuperBuilder");
    if (!hasConstructor && !explicit) {
      if (data) constructor({ ...data, args: stringArg(data, "staticConstructor") ? `staticName = "${stringArg(data, "staticConstructor")}"` : "" }, required, "Data");
      else if (value) constructor({ ...value, args: stringArg(value, "staticConstructor") ? `staticName = "${stringArg(value, "staticConstructor")}"` : "" }, all, "Value");
      else if (builder && isLombok(builder, "Builder")) constructor({ ...builder, args: "" }, all, "Builder");
    }
    const toString = find(own2, "ToString") ?? data ?? value;
    if (toString) add("toString()", KIND.method, " : String", annotationRange(toString), toString.name.replace(/^.*\./, ""));
    const equality = find(own2, "EqualsAndHashCode") ?? data ?? value;
    if (equality) {
      add("equals(Object)", KIND.method, " : boolean", annotationRange(equality), equality.name.replace(/^.*\./, ""));
      add("hashCode()", KIND.method, " : int", annotationRange(equality), equality.name.replace(/^.*\./, ""));
    }
    if (builder) {
      const why = builder.name.replace(/^.*\./, "");
      const builderName = stringArg(builder, "builderMethodName") || "builder";
      const builderType = stringArg(builder, "builderClassName") || `${className}Builder`;
      add(`${builderName}()`, KIND.method, ` : ${builderType}`, annotationRange(builder), why);
      if (flag(builder, "toBuilder")) add("toBuilder()", KIND.method, ` : ${builderType}`, annotationRange(builder), why);
    }
    for (const a of own2) {
      const simple = a.name.replace(/^.*\./, "");
      if (LOGGERS[simple] && isLombok(a, simple) && !children2.some((c) => c.kind === KIND.field && c.name === "log")) {
        if (!added.some((s) => s.name === "log")) added.unshift({ name: "log", detail: ` : ${LOGGERS[simple]}  \xB7 @${simple}`, kind: KIND.field, range: annotationRange(a), selectionRange: annotationRange(a), lombok: true });
      }
    }
    if (added.length) type.children = [...children2, ...added];
  }
  for (const symbol of symbols) visit(symbol);
  return symbols;
}

// src/worker/runtime.ts
import { createHash as createHash2 } from "node:crypto";
import { existsSync as existsSync8, mkdirSync, readdirSync as readdirSync4 } from "node:fs";
import os5 from "node:os";
import path9 from "node:path";

// src/worker/components.ts
var SERVER_JAVA_MIN = 21;
var JDTLS = {
  id: "jdtls-1.63.0",
  title: { en: "JDT LS 1.63.0", zh: "JDT LS 1.63.0" },
  version: "1.63.0",
  download: {
    url: "https://download.eclipse.org/jdtls/milestones/1.63.0/jdt-language-server-1.63.0-202610191322.tar.gz",
    sha256: "b1f2abe0b3cccb462cf64fb4a5587c7d09df60cf8be7748b152cbd89d018bdc4",
    size: 51143565,
    format: "tar.gz"
  }
};
var LOMBOK = {
  id: "lombok-1.18.48",
  title: { en: "Lombok 1.18.48", zh: "Lombok 1.18.48" },
  version: "1.18.48",
  download: {
    url: "https://repo.maven.apache.org/maven2/org/projectlombok/lombok/1.18.48/lombok-1.18.48.jar",
    sha256: "85477a4655ebb2c074a9099cfb749be454449fee564d4282610df1b85f7c508b",
    size: 2055065,
    format: "jar"
  }
};
var JAVA_DEBUG = {
  id: "java-debug-0.53.2",
  title: { en: "Java debugger 0.53.2", zh: "Java \u5075\u932F\u5DE5\u5177 0.53.2" },
  version: "0.53.2",
  download: {
    url: "https://open-vsx.org/api/vscjava/vscode-java-debug/0.60.0/file/vscjava.vscode-java-debug-0.60.0.vsix",
    sha256: "f09ebe358a7b08b3c17b21b8d8207b0649acad120eb6f1604dc4f15379f59d66",
    size: 3461057,
    format: "zip"
  }
};
var JAVA_TEST = {
  id: "java-test-0.43.1",
  title: { en: "Java test runner 0.43.1", zh: "Java \u6E2C\u8A66\u57F7\u884C\u5668 0.43.1" },
  version: "0.43.1",
  download: {
    url: "https://open-vsx.org/api/vscjava/vscode-java-test/0.47.0/file/vscjava.vscode-java-test-0.47.0.vsix",
    sha256: "0fba1ecd2913f40185a8a91c0e5f342418b67dbe0516d813e0ae6b514c1fff99",
    size: 4914426,
    format: "zip"
  }
};
var NOT_BUNDLES = /^(com\.microsoft\.java\.test\.runner-jar-with-dependencies|jacocoagent)\.jar$/;
var JUSTJ = "https://download.eclipse.org/justj/jres/25/downloads/20261124_0953/org.eclipse.justj.openjdk.hotspot.jre.full.stripped-25.0.5.1-";
var JRE_VERSION = "25.0.5.1";
var JRE_BUILDS = {
  "win32-x64": { file: "win32-x86_64", sha256: "60a72de0ab25ba22469cc77d5bf7534cc781b6771e6be091b9c991a1be2ee6f9", size: 79855110 },
  "win32-arm64": { file: "win32-aarch64", sha256: "8b862cb0dddea396e83a1e0c7970dbe2613d6863a6316cce1fbb1f3c3ab5c140", size: 77285095 },
  "darwin-x64": { file: "macosx-x86_64", sha256: "9aa5bb5fdf84a74169466c2c4a0e0cd63b3bae2456970b441e74487451b517fe", size: 79786984 },
  "darwin-arm64": { file: "macosx-aarch64", sha256: "577c70a2c77f6bedc672e686b0a9057687b44a129734bbc06507af98844c0f97", size: 78402787 },
  "linux-x64": { file: "linux-x86_64", sha256: "623673a1c88f2c514b07ba3cc90f8bfc08be00000be5528159c31c55aace3dab", size: 83492469 },
  "linux-arm64": { file: "linux-aarch64", sha256: "91eeb04d02793def02e24cc51a92697afb55672004ed1104b41dd7b50e33e269", size: 82658157 }
};
function isMusl() {
  if (process.platform !== "linux") return false;
  const header = process.report?.getReport()?.header;
  return !header?.glibcVersionRuntime;
}
function jreComponent(platform = process.platform, arch = process.arch) {
  const key2 = `${platform}-${arch}`;
  const build = JRE_BUILDS[key2];
  if (!build || platform === "linux" && isMusl()) return null;
  return {
    id: `justj-${JRE_VERSION}-${key2}`,
    title: { en: `Java runtime ${JRE_VERSION}`, zh: `Java \u57F7\u884C\u74B0\u5883 ${JRE_VERSION}` },
    version: JRE_VERSION,
    download: { url: `${JUSTJ}${build.file}.tar.gz`, sha256: build.sha256, size: build.size, format: "tar.gz" }
  };
}

// src/worker/lombok.ts
import { existsSync as existsSync7, readdirSync as readdirSync3, readFileSync as readFileSync2, statSync } from "node:fs";
import os4 from "node:os";
import path7 from "node:path";
var M2 = messages({
  jarMissing: { en: "The Lombok jar in the plugin settings was not found: {0}", zh: "\u627E\u4E0D\u5230\u63D2\u4EF6\u8A2D\u5B9A\u7684 Lombok jar\uFF1A{0}" },
  tooOld: {
    en: "the project\u2019s Lombok {0} is older than {1}, the oldest version this JDT LS supports",
    zh: "\u5C08\u6848\u7684 Lombok {0} \u6BD4\u9019\u500B JDT LS \u652F\u63F4\u7684\u6700\u820A\u7248\u672C {1} \u9084\u820A"
  },
  notCached: {
    en: "the project\u2019s Lombok {0} is not in the local Maven / Gradle cache yet",
    zh: "\u5C08\u6848\u7684 Lombok {0} \u9084\u6C92\u4E0B\u8F09\u5230\u672C\u6A5F\u7684 Maven / Gradle \u5FEB\u53D6"
  }
});
var MIN_PROJECT_LOMBOK = "1.18.24";
var SKIP2 = /* @__PURE__ */ new Set(["node_modules", ".git", "target", "build", "out", "bin", ".gradle", ".idea", ".vscode", ".settings", "src"]);
var BUILD_FILES2 = /* @__PURE__ */ new Set(["pom.xml", "build.gradle", "build.gradle.kts", "gradle.properties", "libs.versions.toml", "settings.gradle", "settings.gradle.kts"]);
function buildFiles(root) {
  const out = [];
  const walk2 = (dir, depth) => {
    let entries;
    try {
      entries = readdirSync3(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= 300) return;
      if (entry.isFile() && BUILD_FILES2.has(entry.name)) out.push(path7.join(dir, entry.name));
      else if (entry.isDirectory() && depth < 4 && !SKIP2.has(entry.name) && !entry.name.startsWith(".")) walk2(path7.join(dir, entry.name), depth + 1);
      else if (entry.isDirectory() && entry.name === "gradle") walk2(path7.join(dir, entry.name), depth + 1);
    }
  };
  walk2(root, 0);
  return out;
}
var VERSION = /^\d+\.\d+(\.\d+)*([.-][\w.-]+)?$/;
function declaredLombokVersions(root) {
  const files = buildFiles(root).map((file) => ({ file, text: readSmall(file) }));
  const properties = /* @__PURE__ */ new Map();
  for (const { file, text } of files) {
    if (file.endsWith("pom.xml")) {
      for (const block of text.match(/<properties>[\s\S]*?<\/properties>/g) ?? []) {
        for (const m of block.matchAll(/<([\w.-]+)>\s*([^<\s]+)\s*<\/\1>/g)) properties.set(m[1], m[2]);
      }
    } else if (file.endsWith("gradle.properties")) {
      for (const m of text.matchAll(/^\s*([\w.-]+)\s*[=:]\s*(\S+)\s*$/gm)) properties.set(m[1], m[2]);
    } else if (file.endsWith(".toml")) {
      const versions = /\[versions\]([\s\S]*?)(\n\[|$)/.exec(text)?.[1] ?? "";
      for (const m of versions.matchAll(/^\s*([\w.-]+)\s*=\s*["']([^"']+)["']/gm)) properties.set(`toml:${m[1]}`, m[2]);
    } else {
      for (const m of text.matchAll(/\b(?:val|def|var)?\s*([\w.]*lombok[\w.]*)\s*=\s*["']([^"']+)["']/gi)) properties.set(m[1], m[2]);
      for (const m of text.matchAll(/(?:ext|extra)\s*\[\s*["']([\w.-]+)["']\s*\]\s*=\s*["']([^"']+)["']/g)) properties.set(m[1], m[2]);
    }
  }
  const resolve = (value) => {
    if (!value) return null;
    const ref = /^\$\{([^}]+)\}$/.exec(value.trim())?.[1] ?? /^\$([\w.]+)$/.exec(value.trim())?.[1];
    const resolved = ref ? properties.get(ref) ?? properties.get(ref.replace(/^project\./, "")) : value.trim();
    return resolved && VERSION.test(resolved) ? resolved : null;
  };
  const found = /* @__PURE__ */ new Set();
  const add = (value) => {
    const v = resolve(value);
    if (v) found.add(v);
  };
  for (const { file, text } of files) {
    if (file.endsWith("pom.xml")) {
      for (const m of text.matchAll(/<(dependency|path)>([\s\S]*?)<\/\1>/g)) {
        const body = m[2];
        if (!/<groupId>\s*org\.projectlombok\s*<\/groupId>/.test(body) || !/<artifactId>\s*lombok\s*<\/artifactId>/.test(body)) continue;
        add(/<version>\s*([^<]+?)\s*<\/version>/.exec(body)?.[1]);
      }
    } else if (file.endsWith(".toml")) {
      for (const m of text.matchAll(/["']org\.projectlombok:lombok:([^"']+)["']/g)) add(m[1]);
      for (const m of text.matchAll(/module\s*=\s*["']org\.projectlombok:lombok["'][^}\n]*version(?:\.ref)?\s*=\s*["']([^"']+)["']/g)) {
        add(properties.get(`toml:${m[1]}`) ?? m[1]);
      }
      for (const m of text.matchAll(/group\s*=\s*["']org\.projectlombok["'][^}\n]*name\s*=\s*["']lombok["'][^}\n]*version(?:\.ref)?\s*=\s*["']([^"']+)["']/g)) {
        add(properties.get(`toml:${m[1]}`) ?? m[1]);
      }
    } else if (/\.gradle(\.kts)?$/.test(file)) {
      for (const m of text.matchAll(/["']org\.projectlombok:lombok:([^"'@]+)["']/g)) add(m[1]);
      for (const m of text.matchAll(/group\s*[:=]\s*["']org\.projectlombok["']\s*,\s*name\s*[:=]\s*["']lombok["']\s*,\s*version\s*[:=]\s*["']([^"']+)["']/g)) add(m[1]);
      for (const m of text.matchAll(/lombok\s*\{[^}]*version\s*(?:=|\.set\()\s*["']([^"']+)["']/g)) add(m[1]);
    }
  }
  if (!found.size) add(properties.get("lombok.version") ?? properties.get("lombokVersion"));
  return [...found].sort(compareVersions);
}
function readSmall(file) {
  try {
    return statSync(file).size > 2 * 1024 * 1024 ? "" : readFileSync2(file, "utf8");
  } catch {
    return "";
  }
}
function mavenRepository() {
  const fromOpts = /-Dmaven\.repo\.local=("[^"]+"|\S+)/.exec(userEnv("MAVEN_OPTS"))?.[1];
  if (fromOpts) return fromOpts.replace(/^"|"$/g, "");
  for (const settings of [path7.join(os4.homedir(), ".m2", "settings.xml"), userEnv("M2_HOME") && path7.join(userEnv("M2_HOME"), "conf", "settings.xml")]) {
    if (!settings) continue;
    const local = /<localRepository>\s*([^<]+?)\s*<\/localRepository>/.exec(readSmall(settings))?.[1];
    if (local) return local.replace(/\$\{user\.home\}/g, os4.homedir());
  }
  return path7.join(os4.homedir(), ".m2", "repository");
}
function cachedLombokJar(version) {
  const maven = path7.join(mavenRepository(), "org", "projectlombok", "lombok", version, `lombok-${version}.jar`);
  if (existsSync7(maven)) return maven;
  const gradle = path7.join(userEnv("GRADLE_USER_HOME") || path7.join(os4.homedir(), ".gradle"), "caches", "modules-2", "files-2.1", "org.projectlombok", "lombok", version);
  try {
    for (const hash2 of readdirSync3(gradle)) {
      const jar = path7.join(gradle, hash2, `lombok-${version}.jar`);
      if (existsSync7(jar)) return jar;
    }
  } catch {
  }
  return null;
}
function chooseLombok(root, setting, bundled, useProject = true) {
  if (setting === "off") return { jar: null, version: null, source: "off" };
  if (setting) {
    if (!existsSync7(setting)) throw new Error(t(M2.jarMissing, setting));
    return { jar: setting, version: /lombok-([\d.]+[^/\\]*?)\.jar$/.exec(setting)?.[1] ?? null, source: "setting" };
  }
  const fallback = (note) => bundled ? { jar: bundled.jar, version: bundled.version, source: "bundled", ...note ? { note } : {} } : { jar: null, version: null, source: "off", note };
  if (!useProject) return fallback();
  const declared = declaredLombokVersions(root);
  if (!declared.length) return fallback();
  const version = declared[declared.length - 1];
  if (compareVersions(version, MIN_PROJECT_LOMBOK) < 0) return fallback(t(M2.tooOld, version, MIN_PROJECT_LOMBOK));
  const jar = cachedLombokJar(version);
  if (!jar) return fallback(t(M2.notCached, version));
  return { jar, version, source: "project" };
}

// src/worker/javaConfig.ts
import { readFileSync as readFileSync3 } from "node:fs";
import path8 from "node:path";
var M3 = messages({
  advancedEmpty: {
    en: '\u201CAdvanced Java settings (JSON)\u201D has no java.* settings (for example {"java.format.settings.url": "eclipse-formatter.xml"})',
    zh: '\u300CAdvanced Java settings\u300D\u88E1\u6C92\u6709 java.* \u8A2D\u5B9A\uFF08\u4F8B\u5982 {"java.format.settings.url": "eclipse-formatter.xml"}\uFF09'
  },
  advancedInvalid: { en: "\u201CAdvanced Java settings (JSON)\u201D is not valid JSON: {0}", zh: "\u300CAdvanced Java settings\u300D\u4E0D\u662F\u6709\u6548\u7684 JSON\uFF1A{0}" }
});
var isObject = (value) => !!value && typeof value === "object" && !Array.isArray(value);
function deepMerge(base, ...layers) {
  const out = { ...base };
  for (const layer of layers) {
    for (const [key2, value] of Object.entries(layer ?? {})) {
      out[key2] = isObject(value) && isObject(out[key2]) ? deepMerge(out[key2], value) : isObject(value) ? deepMerge({}, value) : value;
    }
  }
  return out;
}
function setPath(target, dotted, value) {
  const keys = dotted.split(".");
  let at = target;
  for (const key2 of keys.slice(0, -1)) {
    if (!isObject(at[key2])) at[key2] = {};
    at = at[key2];
  }
  const last = keys[keys.length - 1];
  at[last] = isObject(value) && isObject(at[last]) ? deepMerge(at[last], value) : value;
}
function parseJsonc(text) {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === "\\") out += text[++i] ?? "";
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
      out += " ";
    } else if (c === ",") {
      let j = i + 1;
      for (; ; ) {
        while (j < text.length && /\s/.test(text[j])) j++;
        if (text[j] === "/" && text[j + 1] === "/") {
          while (j < text.length && text[j] !== "\n") j++;
        } else if (text[j] === "/" && text[j + 1] === "*") {
          const end = text.indexOf("*/", j + 2);
          j = end < 0 ? text.length : end + 2;
        } else break;
      }
      if (text[j] !== "}" && text[j] !== "]") out += c;
    } else out += c;
  }
  return JSON.parse(out.replace(/^\uFEFF/, ""));
}
function javaTree(source, skip = () => false) {
  const tree = { java: {} };
  const skipped = [];
  let count = 0;
  const visit = (prefix, value) => {
    if (!isObject(value)) {
      if (skip(prefix, value)) return void skipped.push(prefix);
      setPath(tree, prefix, value);
      count++;
      return;
    }
    for (const [key2, item] of Object.entries(value)) visit(`${prefix}.${key2}`, item);
  };
  if (isObject(source)) {
    for (const [key2, value] of Object.entries(source)) {
      if (key2 === "java") visit("java", value);
      else if (key2.startsWith("java.")) visit(key2, value);
    }
  }
  return { tree, count, skipped };
}
var PROJECT_RESTRICTED = [
  "java.home",
  "java.jdt.ls.",
  "java.server.",
  "java.configuration.runtimes",
  "java.configuration.maven.userSettings",
  "java.configuration.maven.globalSettings",
  "java.import.gradle.home",
  "java.import.gradle.java.home",
  "java.import.gradle.user.home",
  "java.import.gradle.jvmArguments",
  "java.import.gradle.arguments",
  "java.import.gradle.wrapper.",
  "java.import.gradle.version",
  "java.import.gradle.offline"
];
var remoteUrl = (key2, value) => /url$/i.test(key2) && typeof value === "string" && /^[a-z][\w+.-]+:\/\//i.test(value.trim()) && !/^file:/i.test(value.trim());
var restricted = (key2, value) => remoteUrl(key2, value) || PROJECT_RESTRICTED.some((r) => r.endsWith(".") ? key2.startsWith(r) : key2 === r || key2.startsWith(`${r}.`));
var PROJECT_SETTINGS_FILE = path8.join(".vscode", "settings.json");
function readProjectJava(root) {
  const file = path8.join(root, PROJECT_SETTINGS_FILE);
  let text;
  try {
    text = readFileSync3(file, "utf8");
  } catch {
    return { tree: { java: {} }, count: 0, skipped: [], file: null };
  }
  try {
    return { ...javaTree(parseJsonc(text), restricted), file };
  } catch (error) {
    return { tree: { java: {} }, count: 0, skipped: [], file, error: error.message };
  }
}
function projectFormatOnSave(root) {
  let parsed;
  try {
    parsed = parseJsonc(readFileSync3(path8.join(root, PROJECT_SETTINGS_FILE), "utf8"));
  } catch {
    return null;
  }
  const java = parsed?.["[java]"];
  if (isObject(java) && typeof java["editor.formatOnSave"] === "boolean") return java["editor.formatOnSave"];
  if (typeof parsed?.["editor.formatOnSave"] === "boolean") return parsed["editor.formatOnSave"];
  return null;
}
var MODES = ["file", "modifications", "modificationsIfAvailable"];
function projectFormatOnSaveMode(root) {
  let parsed;
  try {
    parsed = parseJsonc(readFileSync3(path8.join(root, PROJECT_SETTINGS_FILE), "utf8"));
  } catch {
    return null;
  }
  const java = parsed?.["[java]"];
  const value = isObject(java) && typeof java["editor.formatOnSaveMode"] === "string" ? java["editor.formatOnSaveMode"] : parsed?.["editor.formatOnSaveMode"];
  return MODES.includes(value) ? value : null;
}
var lines = (text) => (text ?? "").split(/\r?\n|;/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
var oneOf = (value, allowed) => allowed.includes(value?.trim() ?? "") ? value.trim() : null;
function userJava(settings, defaultExclusions, warnings) {
  const tree = { java: {} };
  const url = settings.formatterUrl?.trim();
  if (url) setPath(tree, "java.format.settings.url", url);
  const profile = settings.formatterProfile?.trim();
  if (profile) setPath(tree, "java.format.settings.profile", profile);
  const nulls = oneOf(settings.nullAnalysis, ["disabled", "automatic"]);
  if (nulls) setPath(tree, "java.compile.nullAnalysis.mode", nulls);
  const exclusions = lines(settings.importExclusions);
  if (exclusions.length) setPath(tree, "java.import.exclusions", [...defaultExclusions, ...exclusions]);
  const mavenSettings = settings.mavenUserSettings?.trim();
  if (mavenSettings) setPath(tree, "java.configuration.maven.userSettings", mavenSettings);
  if (typeof settings.downloadSources === "boolean") {
    setPath(tree, "java.maven.downloadSources", settings.downloadSources);
    setPath(tree, "java.eclipse.downloadSources", settings.downloadSources);
  }
  if (typeof settings.referencesCodeLens === "boolean") setPath(tree, "java.referencesCodeLens.enabled", settings.referencesCodeLens);
  const implementations = oneOf(settings.implementationsCodeLens, ["none", "types", "methods", "all"]);
  if (implementations) {
    setPath(tree, "java.implementationCodeLens", implementations);
    setPath(tree, "java.implementationsCodeLens.enabled", implementations !== "none");
  }
  const inlay = oneOf(settings.inlayParameterNames, ["none", "literals", "all"]);
  if (inlay) setPath(tree, "java.inlayHints.parameterNames.enabled", inlay);
  if (settings.organizeImportsOnSave === true) setPath(tree, "java.saveActions.organizeImports", true);
  const advanced = settings.advancedSettings?.trim();
  if (advanced) {
    try {
      const parsed = javaTree(parseJsonc(advanced), (key2) => key2 === "java.home");
      if (!parsed.count) warnings.push(t(M3.advancedEmpty));
      return deepMerge(tree, parsed.tree);
    } catch (error) {
      warnings.push(t(M3.advancedInvalid, error.message));
    }
  }
  return tree;
}
function splitArgs(text) {
  const tokens = (text ?? "").match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
  return tokens.map((token) => token.replace(/"([^"]*)"|'([^']*)'/g, (_m, a, b) => a ?? b ?? ""));
}

// src/worker/runtime.ts
var M4 = messages({
  offlineHint: {
    en: "Company network: set \u201CDownload proxy\u201D in the plugin settings. Offline: turn off \u201CDownload JDT LS automatically\u201D and set \u201CJDT LS folder\u201D and \u201CJava for the language server\u201D.",
    zh: "\u516C\u53F8\u7DB2\u8DEF\uFF1A\u5728\u63D2\u4EF6\u8A2D\u5B9A\u586B\u300CDownload proxy\u300D\u3002\u96E2\u7DDA\uFF1A\u95DC\u6389\u300CDownload JDT LS automatically\u300D\u4E26\u8A2D\u5B9A\u300CJDT LS folder\u300D\u8207\u300CJava for the language server\u300D\u3002"
  },
  jdtlsFolderInvalid: {
    en: "The plugin setting \u201CJDT LS folder\u201D is not a JDT LS install (no plugins/org.eclipse.equinox.launcher_*.jar): {0}",
    zh: "\u63D2\u4EF6\u8A2D\u5B9A\u300CJDT LS folder\u300D\u4E0D\u662F JDT LS\uFF08\u627E\u4E0D\u5230 plugins/org.eclipse.equinox.launcher_*.jar\uFF09\uFF1A{0}"
  },
  jdtlsMissing: {
    en: "JDT LS not found: \u201CDownload JDT LS automatically\u201D is off in the plugin settings. Set \u201CJDT LS folder\u201D.",
    zh: "\u627E\u4E0D\u5230 JDT LS\uFF1A\u63D2\u4EF6\u8A2D\u5B9A\u300CDownload JDT LS automatically\u300D\u5DF2\u95DC\u9589\uFF0C\u8ACB\u8A2D\u5B9A\u300CJDT LS folder\u300D\u3002"
  },
  serverJavaInvalid: {
    en: "The plugin setting \u201CJava for the language server\u201D is not a Java install folder: {0}",
    zh: "\u63D2\u4EF6\u8A2D\u5B9A\u7684\u300CJava for the language server\u300D\u4E0D\u662F Java \u5B89\u88DD\u8CC7\u6599\u593E\uFF1A{0}"
  },
  serverJavaTooOld: {
    en: "JDT LS needs Java {0} or newer to run, but the plugin setting points at Java {1}: {2}",
    zh: "JDT LS \u9700\u8981 Java {0} \u4EE5\u4E0A\u624D\u80FD\u57F7\u884C\uFF0C\u63D2\u4EF6\u8A2D\u5B9A\u7684\u662F Java {1}\uFF1A{2}"
  },
  serverJavaMissing: {
    en: "No Java {0}+ found to run JDT LS: \u201CDownload JDT LS automatically\u201D is off in the plugin settings. Install JDK {0} or newer, or set \u201CJava for the language server\u201D.",
    zh: "\u627E\u4E0D\u5230 Java {0}+ \u4F86\u57F7\u884C JDT LS\uFF1A\u63D2\u4EF6\u8A2D\u5B9A\u300CDownload JDT LS automatically\u300D\u5DF2\u95DC\u9589\uFF0C\u8ACB\u5B89\u88DD JDK {0} \u4EE5\u4E0A\uFF0C\u6216\u6307\u5B9A\u300CJava for the language server\u300D\u3002"
  },
  noJavaForPlatform: {
    en: "There is no Java to download automatically for this platform ({0}). Install JDK {1} or newer, or set \u201CJava for the language server\u201D in the plugin settings.",
    zh: "\u9019\u500B\u5E73\u53F0\uFF08{0}\uFF09\u6C92\u6709\u53EF\u4EE5\u81EA\u52D5\u4E0B\u8F09\u7684 Java\uFF0C\u8ACB\u5B89\u88DD JDK {1} \u4EE5\u4E0A\uFF0C\u6216\u5728\u63D2\u4EF6\u8A2D\u5B9A\u6307\u5B9A\u300CJava for the language server\u300D\u3002"
  },
  noDebuggerOff: {
    en: "No debugger (run and debug): \u201CDownload JDT LS automatically\u201D is off",
    zh: "\u6C92\u6709\u5075\u932F\u5DE5\u5177\uFF08\u57F7\u884C\u8207\u5075\u932F\uFF09\uFF1A\u300CDownload JDT LS automatically\u300D\u5DF2\u95DC\u9589"
  },
  noDebuggerFailed: { en: "No debugger (run and debug): the download failed", zh: "\u6C92\u6709\u5075\u932F\u5DE5\u5177\uFF08\u57F7\u884C\u8207\u5075\u932F\uFF09\uFF1A\u4E0B\u8F09\u5931\u6557" },
  noTestRunnerOff: { en: "No test runner: \u201CDownload JDT LS automatically\u201D is off", zh: "\u6C92\u6709\u6E2C\u8A66\u57F7\u884C\u5668\uFF1A\u300CDownload JDT LS automatically\u300D\u5DF2\u95DC\u9589" },
  noTestRunnerFailed: { en: "No test runner: the download failed", zh: "\u6C92\u6709\u6E2C\u8A66\u57F7\u884C\u5668\uFF1A\u4E0B\u8F09\u5931\u6557" },
  extraJdkInvalid: { en: "{0} in \u201CMore project JDKs\u201D is not a Java install folder; skipped", zh: "\u300CMore project JDKs\u300D\u88E1\u7684 {0} \u4E0D\u662F Java \u5B89\u88DD\u8CC7\u6599\u593E\uFF0C\u5DF2\u7565\u904E" },
  defaultJdkInvalid: {
    en: "The plugin setting \u201CDefault project JDK\u201D is not a Java install folder: {0}",
    zh: "\u63D2\u4EF6\u8A2D\u5B9A\u300CDefault project JDK\u300D\u4E0D\u662F Java \u5B89\u88DD\u8CC7\u6599\u593E\uFF1A{0}"
  },
  jdtlsIncomplete: { en: "The JDT LS folder is incomplete: {0}", zh: "JDT LS \u8CC7\u6599\u593E\u4E0D\u5B8C\u6574\uFF1A{0}" },
  heapInvalid: {
    en: "\u201CLanguage server max heap\u201D {0} is not a valid size (for example 2G, 1536m); using 2G",
    zh: "\u300CLanguage server max heap\u300D{0} \u683C\u5F0F\u4E0D\u5C0D\uFF08\u4F8B\u5982 2G\u30011536m\uFF09\uFF0C\u6539\u7528 2G"
  },
  serverJavaIsJre: {
    en: "The Java running JDT LS ({0}) has no jdk.jdi module (it is a JRE, not a JDK), so running, debugging and tests are not available. Point \u201CJava for the language server\u201D at a JDK 21 or newer, or clear it to use the one the plugin downloads",
    zh: "\u57F7\u884C JDT LS \u7684 Java\uFF08{0}\uFF09\u6C92\u6709 jdk.jdi \u6A21\u7D44\uFF08\u662F JRE \u800C\u4E0D\u662F JDK\uFF09\uFF0C\u6240\u4EE5\u4E0D\u80FD\u57F7\u884C\u3001\u5075\u932F\u548C\u8DD1\u6E2C\u8A66\uFF1B\u8ACB\u628A\u300CJava for the language server\u300D\u6539\u6210 JDK 21 \u4EE5\u4E0A\uFF0C\u6216\u6E05\u7A7A\u5B83\u6539\u7528\u63D2\u4EF6\u4E0B\u8F09\u7684\u7248\u672C"
  },
  // describeRuntime
  originSetting: { en: "plugin setting", zh: "\u63D2\u4EF6\u8A2D\u5B9A" },
  originManaged: { en: "downloaded by the plugin", zh: "\u63D2\u4EF6\u4E0B\u8F09" },
  originLocal: { en: "installed on this machine", zh: "\u672C\u6A5F\u5B89\u88DD" },
  originDetected: { en: "found on this machine", zh: "\u672C\u6A5F\u5075\u6E2C" },
  lombokFromSetting: { en: "plugin setting", zh: "\u63D2\u4EF6\u8A2D\u5B9A" },
  lombokFromProject: { en: "the version the project uses", zh: "\u5C08\u6848\u4F7F\u7528\u7684\u7248\u672C" },
  lombokBundled: { en: "bundled with the plugin", zh: "\u63D2\u4EF6\u5167\u5EFA" },
  lombokOff: { en: "off", zh: "\u95DC\u9589" },
  lombokOffNote: { en: "off ({0})", zh: "\u95DC\u9589\uFF08{0}\uFF09" },
  lombokUsed: { en: "{0} ({1})  {2}", zh: "{0}\uFF08{1}\uFF09  {2}" },
  lombokUsedNote: { en: "{0} ({1}; {2})  {3}", zh: "{0}\uFF08{1}\uFF1B{2}\uFF09  {3}" },
  project: { en: "Project: {0}", zh: "\u5C08\u6848\uFF1A{0}" },
  jdtlsLine: { en: "JDT LS {0} ({1})  {2}", zh: "JDT LS {0}\uFF08{1}\uFF09  {2}" },
  serverJavaLine: { en: "Java running JDT LS: {0} ({1})  {2}", zh: "\u57F7\u884C JDT LS \u7684 Java {0}\uFF08{1}\uFF09  {2}" },
  maxHeap: { en: "Max heap {0}", zh: "\u6700\u5927\u8A18\u61B6\u9AD4 {0}" },
  lightweight: {
    en: "Lightweight mode (LightWeight): syntax-level features only, the project is not imported; no type error checking, refactoring, or run / debug / test",
    zh: "\u8F15\u91CF\u6A21\u5F0F\uFF08LightWeight\uFF09\uFF1A\u53EA\u6709\u8A9E\u6CD5\u5C64\u7D1A\u7684\u529F\u80FD\uFF0C\u4E0D\u532F\u5165\u5C08\u6848\uFF1B\u6C92\u6709\u985E\u578B\u932F\u8AA4\u6AA2\u67E5\u3001\u91CD\u69CB\u3001\u57F7\u884C\uFF0F\u5075\u932F\uFF0F\u6E2C\u8A66"
  },
  untrusted: {
    en: "The project is not trusted, so it runs in lightweight mode: its build is not imported and its own settings and Lombok are not used. Trust it from the language server menu in the status bar.",
    zh: "\u9019\u500B\u5C08\u6848\u9084\u6C92\u88AB\u4FE1\u4EFB\uFF0C\u6240\u4EE5\u7528\u8F15\u91CF\u6A21\u5F0F\uFF1A\u4E0D\u532F\u5165\u5B83\u7684\u5EFA\u7F6E\uFF0C\u4E5F\u4E0D\u7528\u5B83\u81EA\u5DF1\u7684\u8A2D\u5B9A\u548C Lombok\u3002\u53EF\u4EE5\u5F9E\u72C0\u614B\u5217\u7684\u8A9E\u8A00\u4F3A\u670D\u5668\u9078\u55AE\u4FE1\u4EFB\u5B83\u3002"
  },
  runBundlesLoaded: { en: "Run / debug / test: {0} JDT LS extension bundles loaded", zh: "\u57F7\u884C\uFF0F\u5075\u932F\uFF0F\u6E2C\u8A66\uFF1A\u5DF2\u8F09\u5165 {0} \u500B JDT LS \u64F4\u5145\u5143\u4EF6" },
  runBundlesOff: { en: "Run / debug / test: not enabled", zh: "\u57F7\u884C\uFF0F\u5075\u932F\uFF0F\u6E2C\u8A66\uFF1A\u672A\u555F\u7528" },
  workData: { en: "JDT LS workspace data: {0}", zh: "JDT LS \u5DE5\u4F5C\u8CC7\u6599\uFF1A{0}" },
  projectJdk: { en: "Project JDK {0}  {1}", zh: "\u5C08\u6848 JDK {0}  {1}" },
  projectJdkDefault: { en: "Project JDK {0} (default)  {1}", zh: "\u5C08\u6848 JDK {0}\uFF08\u9810\u8A2D\uFF09  {1}" },
  noProjectJdk: {
    en: "Project JDK: none found (set JAVA_HOME, or add a JDK in the plugin settings)",
    zh: "\u5C08\u6848 JDK\uFF1A\u6C92\u6709\u627E\u5230\uFF08\u8A2D\u5B9A JAVA_HOME\uFF0C\u6216\u5728\u63D2\u4EF6\u8A2D\u5B9A\u52A0\u5165 JDK\uFF09"
  },
  extraVmArgs: { en: "Extra JVM arguments: {0}", zh: "\u984D\u5916\u7684 JVM \u53C3\u6578\uFF1A{0}" },
  projectSettingsUnreadable: { en: "Note: the project settings {0} could not be read ({1}); skipped", zh: "\u6CE8\u610F\uFF1A\u5C08\u6848\u8A2D\u5B9A {0} \u8B80\u4E0D\u61C2\uFF08{1}\uFF09\uFF0C\u5DF2\u7565\u904E" },
  projectSettings: { en: "Project settings: {0} ({1} java.* settings)", zh: "\u5C08\u6848\u8A2D\u5B9A\uFF1A{0}\uFF08{1} \u9805 java.* \u8A2D\u5B9A\uFF09" },
  projectSettingsSkipped: {
    en: "Note: these project settings can only be set in the plugin settings; skipped: {0}",
    zh: "\u6CE8\u610F\uFF1A\u5C08\u6848\u8A2D\u5B9A\u88E1\u9019\u4E9B\u9805\u76EE\u53EA\u80FD\u5728\u63D2\u4EF6\u8A2D\u5B9A\u6307\u5B9A\uFF0C\u5DF2\u7565\u904E\uFF1A{0}"
  },
  listSeparator: { en: ", ", zh: "\u3001" },
  warning: { en: "Note: {0}", zh: "\u6CE8\u610F\uFF1A{0}" }
});
var LOCAL_ROOT = path9.join(os5.homedir(), ".local", "share", "jdtls");
function newest(dir, pattern) {
  if (!existsSync8(dir)) return null;
  const names = readdirSync4(dir).filter((name) => pattern.test(name));
  names.sort((a, b) => compareVersions(a.replace(/^\D+/, ""), b.replace(/^\D+/, "")));
  return names.length ? path9.join(dir, names[names.length - 1]) : null;
}
var javaExe = (home) => path9.join(home, "bin", process.platform === "win32" ? "java.exe" : "java");
function jdtlsAt(home) {
  const plugins = path9.join(home, "plugins");
  const launcher = newest(plugins, /^org\.eclipse\.equinox\.launcher_.*\.jar$/);
  if (!launcher) return null;
  const core = newest(plugins, /^org\.eclipse\.jdt\.ls\.core_.*\.jar$/);
  const version = core ? /_(\d+\.\d+\.\d+)/.exec(path9.basename(core))?.[1] ?? "?" : "?";
  return { launcher, version };
}
async function resolveJdtls(settings, progress) {
  const configured = settings.jdtlsHome?.trim();
  if (configured) {
    if (!jdtlsAt(configured)) throw new Error(t(M4.jdtlsFolderInvalid, configured));
    return { home: configured, origin: "setting" };
  }
  const managed = installed(JDTLS);
  if (managed) return { home: managed, origin: "managed" };
  const local = newest(LOCAL_ROOT, /^jdtls-/);
  const usableLocal = local && jdtlsAt(local) ? local : null;
  if (settings.autoDownload === false) {
    if (usableLocal) return { home: usableLocal, origin: "local" };
    throw new Error(t(M4.jdtlsMissing));
  }
  try {
    return { home: await ensure(JDTLS, progress), origin: "managed" };
  } catch (error) {
    if (usableLocal) return { home: usableLocal, origin: "local" };
    throw new Error(`${error.message}
${t(M4.offlineHint)}`);
  }
}
async function resolveServerJava(settings, detected, progress) {
  const configured = settings.serverJavaHome?.trim();
  if (configured) {
    const jdk = readJdk(configured);
    if (!jdk) throw new Error(t(M4.serverJavaInvalid, configured));
    if (jdk.major < SERVER_JAVA_MIN) throw new Error(t(M4.serverJavaTooOld, SERVER_JAVA_MIN, jdk.version, configured));
    return { jdk, origin: "setting" };
  }
  const component = jreComponent();
  const read = (home) => home ? readJdk(home) : null;
  const managed = component ? read(installed(component)) : null;
  if (managed) return { jdk: managed, origin: "managed" };
  const onMachine = () => detected().find((j) => j.major >= SERVER_JAVA_MIN && j.debugger) ?? detected().find((j) => j.major >= SERVER_JAVA_MIN) ?? null;
  if (component && settings.autoDownload !== false) {
    try {
      const jdk = read(await ensure(component, progress));
      if (jdk) return { jdk, origin: "managed" };
    } catch (error) {
      const fallback2 = onMachine();
      if (fallback2) return { jdk: fallback2, origin: "detected" };
      throw new Error(`${error.message}
${t(M4.offlineHint)}`);
    }
  }
  const fallback = onMachine();
  if (fallback) return { jdk: fallback, origin: "detected" };
  throw new Error(
    component ? t(M4.serverJavaMissing, SERVER_JAVA_MIN) : t(M4.noJavaForPlatform, `${process.platform}-${process.arch}`, SERVER_JAVA_MIN)
  );
}
async function resolveBundledLombok(settings, progress, log) {
  if (settings.lombokJar?.trim() === "off") return null;
  const managed = installed(LOMBOK);
  if (managed) return { jar: managed, version: LOMBOK.version };
  const local = newest(LOCAL_ROOT, /^lombok-.*\.jar$/);
  const fromLocal = () => local ? { jar: local, version: /lombok-(.+)\.jar$/.exec(path9.basename(local))?.[1] ?? "?" } : null;
  if (settings.autoDownload === false) return fromLocal();
  try {
    return { jar: await ensure(LOMBOK, progress), version: LOMBOK.version };
  } catch (error) {
    log(`[runtime] Lombok unavailable: ${error.message}`);
    return fromLocal();
  }
}
async function resolveBundles(settings, progress, log, warnings) {
  const bundles = [];
  let testHome = null;
  for (const component of [JAVA_DEBUG, JAVA_TEST]) {
    let home = installed(component);
    if (!home && settings.autoDownload !== false) {
      try {
        home = await ensure(component, progress);
      } catch (error) {
        log(`[runtime] ${component.title.en} unavailable: ${error.message}`);
      }
    }
    if (!home) {
      const off = settings.autoDownload === false;
      warnings.push(t(component === JAVA_DEBUG ? off ? M4.noDebuggerOff : M4.noDebuggerFailed : off ? M4.noTestRunnerOff : M4.noTestRunnerFailed));
      continue;
    }
    if (component === JAVA_TEST) testHome = home;
    for (const name of readdirSync4(home)) if (name.endsWith(".jar") && !NOT_BUNDLES.test(name)) bundles.push(path9.join(home, name));
  }
  return { bundles: bundles.sort(), testHome };
}
function resolveProjectJdks(settings, detected, warnings) {
  const configured = [];
  const lines2 = (settings.javaRuntimes ?? "").split(/\r?\n|;/).map((line) => line.trim().replace(/^"|"$/g, "")).filter((line) => line && !line.startsWith("#"));
  for (const line of lines2) {
    const jdk = readJdk(line);
    if (jdk) configured.push(jdk);
    else warnings.push(t(M4.extraJdkInvalid, line));
  }
  const defaultHome = settings.projectJavaHome?.trim();
  let preferred = null;
  if (defaultHome) {
    preferred = readJdk(defaultHome);
    if (!preferred) warnings.push(t(M4.defaultJdkInvalid, defaultHome));
  }
  const javaHome = userEnv("JAVA_HOME").trim();
  if (!preferred && javaHome) preferred = readJdk(javaHome);
  const downloaded = downloadedJdkHomes().map((home) => readJdk(home)).filter((j) => j !== null);
  return buildRuntimes(configured, settings.detectJdks === false ? downloaded : [...detected(), ...downloaded], preferred);
}
var HEAP = /^\d+[kKmMgG]?$/;
async function resolveBase(settings, progress, log) {
  const warnings = [];
  configureDownloads({ proxy: settings.downloadProxy });
  let jdks = null;
  const detected = () => jdks ??= detectJdks();
  const [jdtls, server, bundledLombok, extensions] = await Promise.all([
    resolveJdtls(settings, progress),
    resolveServerJava(settings, detected, progress),
    resolveBundledLombok(settings, progress, log),
    resolveBundles(settings, progress, log, warnings)
  ]);
  const info = jdtlsAt(jdtls.home);
  if (!info) throw new Error(t(M4.jdtlsIncomplete, jdtls.home));
  const lightweight = settings.launchMode === "LightWeight";
  const root = stateRoot();
  const dataRoot = path9.join(root, "data");
  const osgi = (syntax) => ({
    sharedConfig: path9.join(jdtls.home, `config_${syntax ? "ss_" : ""}${process.platform === "win32" ? "win" : process.platform === "darwin" ? "mac" : "linux"}`),
    configDir: path9.join(root, "config", `${path9.basename(jdtls.home)}-${hash(jdtls.home.toLowerCase()).slice(0, 8)}${syntax ? "-ss" : ""}`)
  });
  const { sharedConfig, configDir } = osgi(lightweight);
  const syntaxConfig = osgi(true);
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(configDir, { recursive: true });
  mkdirSync(syntaxConfig.configDir, { recursive: true });
  const heap = settings.maxHeap?.trim() ?? "";
  if (heap && !HEAP.test(heap)) warnings.push(t(M4.heapInvalid, heap));
  const own2 = new Set(readdirSync4(path9.join(jdtls.home, "plugins")));
  let bundles = extensions.bundles.filter((jar) => !own2.has(path9.basename(jar)));
  if (lightweight) bundles = [];
  if (bundles.length && !server.jdk.debugger) {
    warnings.push(t(M4.serverJavaIsJre, server.jdk.home));
    bundles = [];
  }
  const jre = jreComponent();
  const pinned = [JDTLS, LOMBOK, JAVA_DEBUG, JAVA_TEST, ...jre ? [jre] : []];
  for (const component of pinned) void touch(component);
  void collectGarbage(pinned, log);
  return {
    java: javaExe(server.jdk.home),
    javaHome: server.jdk.home,
    javaVersion: server.jdk.version,
    javaMajor: server.jdk.major,
    javaOrigin: server.origin,
    jdtlsHome: jdtls.home,
    jdtlsVersion: info.version,
    jdtlsOrigin: jdtls.origin,
    launcher: info.launcher,
    sharedConfig,
    configDir,
    syntaxConfig,
    dataRoot,
    bundledLombok,
    lombokSetting: settings.lombokJar?.trim() ?? "",
    maxHeap: heap && HEAP.test(heap) ? heap : "2G",
    lightweight,
    runtimes: resolveProjectJdks(settings, detected, warnings),
    bundles,
    testHome: extensions.testHome,
    vmArgs: splitArgs(settings.vmArgs),
    userJava: userJava(settings, IMPORT_EXCLUSIONS, warnings),
    useProjectSettings: settings.projectSettings !== false,
    trace: settings.trace === true,
    warnings
  };
}
function forProject(base, root, trusted = true) {
  const none = { tree: { java: {} }, count: 0, skipped: [], file: null };
  if (!trusted) {
    const syntax = base.lightweight ? base : { ...base, ...base.syntaxConfig, lightweight: true, bundles: [] };
    return { ...syntax, lombok: chooseLombok(root, base.lombokSetting, base.bundledLombok, false), project: none, untrusted: true };
  }
  const project = base.useProjectSettings ? readProjectJava(root) : none;
  return { ...base, lombok: chooseLombok(root, base.lombokSetting, base.bundledLombok), project };
}
var hash = (text) => createHash2("sha256").update(text).digest("hex");
function dataDir(runtime, root) {
  return dataDirFor(runtime.dataRoot, root, runtime.lightweight);
}
function dataDirFor(dataRoot, root, lightweight) {
  const id = hash(root.toLowerCase()).slice(0, 16);
  return path9.join(dataRoot, `${path9.basename(root).replace(/[^\w.-]/g, "_")}-${id}${lightweight ? "-ss" : ""}`);
}
function serverArgs(runtime, root) {
  return [
    // jdtls.py adds these on Java 24+, whose XML limits break reading some Maven metadata.
    ...runtime.javaMajor >= 24 ? ["-Djdk.xml.maxGeneralEntitySizeLimit=0", "-Djdk.xml.totalEntitySizeLimit=0"] : [],
    "-Declipse.application=org.eclipse.jdt.ls.core.id1",
    ...runtime.lightweight ? ["-Dsyntaxserver=true"] : [],
    "-Dosgi.bundles.defaultStartLevel=4",
    "-Declipse.product=org.eclipse.jdt.ls.core.product",
    "-Dosgi.checkConfiguration=true",
    `-Dosgi.sharedConfiguration.area=${runtime.sharedConfig}`,
    "-Dosgi.sharedConfiguration.area.readOnly=true",
    "-Dosgi.configuration.cascaded=true",
    // Jars are read rather than memory-mapped, so Windows builds can replace them.
    "-Dsun.zip.disableMemoryMapping=true",
    "-Dfile.encoding=UTF-8",
    "-Xms256m",
    `-Xmx${runtime.maxHeap}`,
    "-XX:+UseParallelGC",
    "-XX:GCTimeRatio=4",
    "-XX:AdaptiveSizePolicyWeight=90",
    "--add-modules=ALL-SYSTEM",
    "--add-opens",
    "java.base/java.util=ALL-UNNAMED",
    "--add-opens",
    "java.base/java.lang=ALL-UNNAMED",
    ...runtime.lombok.jar ? [`-javaagent:${runtime.lombok.jar}`] : [],
    // After ours, so a person's -Xmx or -XX flag wins.
    ...runtime.vmArgs,
    "-jar",
    runtime.launcher,
    "-configuration",
    runtime.configDir,
    "-data",
    dataDir(runtime, root)
  ];
}
function launchKey(runtime, root) {
  return JSON.stringify([runtime.java, serverArgs(runtime, root), runtime.bundles]);
}
function describeRuntime(runtime, root) {
  const origins = { setting: M4.originSetting, managed: M4.originManaged, local: M4.originLocal, detected: M4.originDetected };
  const sources = { setting: M4.lombokFromSetting, project: M4.lombokFromProject, bundled: M4.lombokBundled };
  const lombok = runtime.lombok;
  const lombokText = lombok.source === "off" ? lombok.note ? t(M4.lombokOffNote, lombok.note) : t(M4.lombokOff) : lombok.note ? t(M4.lombokUsedNote, lombok.version ?? "?", t(sources[lombok.source]), lombok.note, lombok.jar) : t(M4.lombokUsed, lombok.version ?? "?", t(sources[lombok.source]), lombok.jar);
  return [
    t(M4.project, root),
    t(M4.jdtlsLine, runtime.jdtlsVersion, t(origins[runtime.jdtlsOrigin]), runtime.jdtlsHome),
    t(M4.serverJavaLine, runtime.javaVersion, t(origins[runtime.javaOrigin]), runtime.javaHome),
    `Lombok ${lombokText}`,
    t(M4.maxHeap, runtime.maxHeap),
    ...runtime.lightweight ? [t(runtime.untrusted ? M4.untrusted : M4.lightweight)] : [],
    runtime.bundles.length ? t(M4.runBundlesLoaded, runtime.bundles.length) : t(M4.runBundlesOff),
    t(M4.workData, dataDir(runtime, root)),
    ...runtime.runtimes.length ? runtime.runtimes.map((r) => t(r.default ? M4.projectJdkDefault : M4.projectJdk, r.name, r.path)) : [t(M4.noProjectJdk)],
    ...runtime.vmArgs.length ? [t(M4.extraVmArgs, runtime.vmArgs.join(" "))] : [],
    ...runtime.project.file ? [
      runtime.project.error ? t(M4.projectSettingsUnreadable, runtime.project.file, runtime.project.error) : t(M4.projectSettings, runtime.project.file, runtime.project.count),
      ...runtime.project.skipped.length ? [t(M4.projectSettingsSkipped, runtime.project.skipped.join(t(M4.listSeparator)))] : []
    ] : [],
    ...runtime.warnings.map((w) => t(M4.warning, w))
  ];
}
function javaSettings(runtime) {
  const settings = deepMerge(defaultJavaSettings(runtime), runtime.userJava, runtime.project.tree);
  settings.java.home = null;
  return settings;
}
var IMPORT_EXCLUSIONS = ["**/node_modules/**", "**/.metadata/**", "**/archetype-resources/**", "**/META-INF/maven/**"];
function defaultJavaSettings(runtime) {
  return {
    java: {
      home: null,
      configuration: {
        updateBuildConfiguration: "automatic",
        runtimes: runtime.runtimes
      },
      import: {
        maven: { enabled: true },
        gradle: { enabled: true, wrapper: { enabled: true } },
        exclusions: IMPORT_EXCLUSIONS,
        generatesMetadataFilesAtProjectRoot: false
      },
      maven: { downloadSources: false, updateSnapshots: false },
      autobuild: { enabled: true },
      completion: {
        enabled: true,
        guessMethodArguments: "insertBestGuessedArguments",
        favoriteStaticMembers: [
          "org.junit.jupiter.api.Assertions.*",
          "org.mockito.Mockito.*",
          "org.mockito.ArgumentMatchers.*",
          "java.util.Objects.requireNonNull",
          "java.util.Objects.requireNonNullElse"
        ],
        importOrder: ["#", "java", "javax", "org", "com", ""],
        // Keep JDK internals out of completion and import quick fixes.
        filteredTypes: ["java.awt.*", "com.sun.*", "sun.*", "jdk.*", "org.graalvm.*", "io.micrometer.shaded.*"]
      },
      signatureHelp: { enabled: true, description: { enabled: true } },
      // The editor's insertSpaces / tabSize go here; refactorings and quick fixes use them.
      format: { enabled: true, onType: { enabled: true }, insertSpaces: true, tabSize: 4 },
      saveActions: { organizeImports: false },
      implementationsCodeLens: { enabled: false },
      implementationCodeLens: "none",
      referencesCodeLens: { enabled: false },
      // The usual annotation lists; used once null analysis is turned on.
      compile: {
        nullAnalysis: {
          mode: "disabled",
          nonnull: ["javax.annotation.Nonnull", "jakarta.annotation.Nonnull", "org.eclipse.jdt.annotation.NonNull", "org.springframework.lang.NonNull", "org.jspecify.annotations.NonNull"],
          nullable: ["javax.annotation.Nullable", "jakarta.annotation.Nullable", "org.eclipse.jdt.annotation.Nullable", "org.springframework.lang.Nullable", "org.jspecify.annotations.Nullable"],
          nonnullbydefault: ["javax.annotation.ParametersAreNonnullByDefault", "org.eclipse.jdt.annotation.NonNullByDefault", "org.springframework.lang.NonNullApi", "org.jspecify.annotations.NullMarked"]
        }
      },
      inlayHints: { parameterNames: { enabled: "literals" } },
      sources: { organizeImports: { starThreshold: 99, staticStarThreshold: 99 } },
      symbols: { includeSourceMethodDeclarations: true },
      // Recheck every open file when a dependency changes, not just the edited one.
      edit: { validateAllOpenBuffersOnChanges: true },
      errors: { incompleteClasspath: { severity: "warning" } }
    }
  };
}
function settingAt(settings, section) {
  if (!section) return settings;
  let value = settings;
  for (const key2 of section.split(".")) {
    if (value == null || typeof value !== "object") return null;
    value = value[key2];
  }
  return value ?? null;
}

// src/worker/agentQuery.ts
import { randomBytes as randomBytes2, timingSafeEqual } from "node:crypto";
import { existsSync as existsSync9, mkdirSync as mkdirSync2, realpathSync as realpathSync2, writeFileSync } from "node:fs";
import http2 from "node:http";
import path10 from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// src/worker/agentMcp.ts
var MCP_SCRIPT = `#!/usr/bin/env node
// orca-java MCP server (stdio), written by the Orca Java plugin: the Java language server's answers
// as tools. Each call goes to the plugin's endpoint on 127.0.0.1 (port and token in endpoint.json).
import { readFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const location = {
  type: 'string',
  description: 'A place in a Java file: path.java:line, then :column or :name, e.g. src/main/java/demo/Greeter.java:12:greet. Lines and columns are 1-based; the path is absolute or relative to the workspace.',
}
const at = { type: 'object', properties: { location }, required: ['location'] }
const TOOLS = [
  { name: 'java_definition', description: 'Where a Java name (class, method, field, variable) is declared.', inputSchema: at, args: (a) => ['definition', a.location] },
  { name: 'java_references', description: 'Every place that uses a Java name, across the project. Use before renaming, changing or deleting it.', inputSchema: at, args: (a) => ['references', a.location] },
  { name: 'java_callers', description: 'The methods that call a method, with where.', inputSchema: at, args: (a) => ['callers', a.location] },
  { name: 'java_implementations', description: 'The implementations of an interface, abstract class or method.', inputSchema: at, args: (a) => ['implementations', a.location] },
  { name: 'java_subtypes', description: 'The classes that directly extend or implement a type.', inputSchema: at, args: (a) => ['subtypes', a.location] },
  { name: 'java_supertypes', description: 'What a type directly extends and implements.', inputSchema: at, args: (a) => ['supertypes', a.location] },
  { name: 'java_hover', description: 'The type, signature and Javadoc of a Java name.', inputSchema: at, args: (a) => ['hover', a.location] },
  {
    name: 'java_outline',
    description: 'The types and members of a Java file, with line numbers (Lombok-generated members included).',
    inputSchema: { type: 'object', properties: { file: { type: 'string', description: 'The .java file, absolute or relative to the workspace.' } }, required: ['file'] },
    args: (a) => ['outline', a.file],
  },
  {
    name: 'java_symbols',
    description: 'Find classes, methods and fields by name across the project and its libraries.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'A name or part of one, e.g. Greeter or greet.' } }, required: ['query'] },
    args: (a) => ['symbols', a.query],
  },
  {
    name: 'java_problems',
    description: 'The compile errors (and warnings) right now, after your edits: waits for the rebuild of files just changed on disk.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Only this file or folder (absolute or relative to the workspace). Default: the whole workspace.' },
        errorsOnly: { type: 'boolean', description: 'Leave warnings out.' },
      },
    },
    args: (a) => ['problems', ...(a.errorsOnly ? ['--errors'] : []), ...(a.path ? [a.path] : [])],
  },
  { name: 'java_api_changes', description: 'Public and protected API added or removed since the last git commit, per type.', inputSchema: { type: 'object', properties: {} }, args: () => ['api-changes'] },
]

function ask(args) {
  return new Promise((resolve) => {
    let endpoint
    try {
      endpoint = JSON.parse(readFileSync(path.join(dir, 'endpoint.json'), 'utf8'))
    } catch {
      return resolve({ ok: false, text: 'The Orca Java plugin is not running: open Orca and check that Brewhale is enabled.' })
    }
    const body = JSON.stringify({ token: endpoint.token, cwd: process.cwd(), args })
    const request = http.request(
      { host: '127.0.0.1', port: endpoint.port, method: 'POST', path: '/query', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } },
      (response) => {
        let out = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => (out += chunk))
        response.on('end', () => resolve({ ok: response.statusCode === 200, text: out.replace(/^orca-java: /, '') }))
      },
    )
    request.setTimeout(150000, () => request.destroy(new Error('timed out')))
    request.on('error', (error) => resolve({ ok: false, text: 'Cannot reach the Orca Java plugin (' + error.message + '). Is Orca open?' }))
    request.end(body)
  })
}

const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n')
const VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18']

async function handle(message) {
  const { id, method, params } = message
  if (id === undefined || id === null) return // a notification
  const reply = (result) => send({ jsonrpc: '2.0', id, result })
  if (method === 'initialize') {
    const asked = params && params.protocolVersion
    return reply({
      protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[VERSIONS.length - 1],
      capabilities: { tools: {} },
      serverInfo: { name: 'orca-java', version: '1' },
      instructions: 'Answers from the Java language server in Orca. The first question about a project starts its server, which can take a minute; unsaved changes in Java editor tabs are included. Prefer these tools over grep for Java declarations, uses, callers, types and compile errors. Before changing, renaming or deleting a method, field or type, list its uses with java_references (or java_callers). After editing Java files, check java_problems with errorsOnly before building or running tests.',
    })
  }
  if (method === 'ping') return reply({})
  if (method === 'tools/list') return reply({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) })
  if (method === 'tools/call') {
    const tool = TOOLS.find((t) => t.name === (params && params.name))
    if (!tool) return send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown tool ' + (params && params.name) } })
    const args = tool.args((params && params.arguments) || {})
    if (args.some((a) => typeof a !== 'string' || !a)) return reply({ content: [{ type: 'text', text: 'Missing or empty argument.' }], isError: true })
    const { ok, text } = await ask(args)
    return reply({ content: [{ type: 'text', text }], isError: !ok })
  }
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } })
}

const lines = readline.createInterface({ input: process.stdin })
lines.on('line', (line) => {
  if (!line.trim()) return
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
  }
  handle(message).catch((error) => send({ jsonrpc: '2.0', id: message.id ?? null, error: { code: -32603, message: String(error && error.message || error) } }))
})
lines.on('close', () => process.exit(0))
`;

// src/worker/agentQuery.ts
var NEEDS_IMPORT = ["references", "callers", "implementations", "subtypes", "supertypes", "symbols", "problems"];
var USAGE = `orca-java: ask the Java language server running in Orca.

  orca-java definition <file>:<line>[:<column>|:<name>]     where a name is declared
  orca-java references <file>:<line>[:<column>|:<name>]     every use of it
  orca-java callers <file>:<line>[:<column>|:<name>]        the methods that call it
  orca-java implementations <file>:<line>[:<column>|:<name>]
  orca-java subtypes <file>:<line>[:<column>|:<name>]       the classes that extend or implement a type
  orca-java supertypes <file>:<line>[:<column>|:<name>]     what a type extends and implements
  orca-java hover <file>:<line>[:<column>|:<name>]          its type, signature and Javadoc
  orca-java outline <file>                                  the types and members of a file
  orca-java symbols <query>                                 find types and members by name
  orca-java problems [--errors] [<file or folder>]          compile errors (and warnings) now
  orca-java api-changes                                     public API changes since the last commit

Lines and columns are 1-based. <name> picks the column of that name on the line, e.g.
src/main/java/demo/Greeter.java:12:greet. Paths are relative to the current folder.
The first question about a project starts its language server in Orca (that can take a minute);
it stops after 10 minutes without questions. Unsaved changes in Orca's Java editor tabs are included.`;
var SYMBOL_KINDS = ["", "file", "module", "namespace", "package", "class", "method", "property", "field", "constructor", "enum", "interface", "function", "variable", "constant", "string", "number", "boolean", "array", "object", "key", "null", "enum constant", "struct", "event", "operator", "type parameter"];
var SEVERITY = { 1: "error", 2: "warning", 3: "info", 4: "hint" };
var KEYWORDS = /* @__PURE__ */ new Set(["public", "protected", "private", "static", "final", "abstract", "synchronized", "native", "default", "void", "return", "new", "class", "interface", "enum", "record", "extends", "implements", "throws", "this", "super", "if", "for", "while", "var", "int", "long", "boolean", "double", "float", "char", "byte", "short"]);
var QueryError = class extends Error {
};
function parseLocation(arg, cwd) {
  const m = /^(.+?\.java):(\d+)(?::(.+))?$/i.exec(arg.trim());
  if (!m) throw new QueryError(`Expected <file>.java:<line>[:<column>|:<name>], got "${arg}"`);
  const rest = m[3] ?? null;
  const column = rest && /^\d+$/.test(rest) ? Number(rest) : null;
  const file = process.platform === "win32" ? m[1].replace(/^\/([a-zA-Z])\//, "$1:/") : m[1];
  return { file: path10.resolve(cwd, file), line: Number(m[2]), column, name: rest && column === null ? rest : null };
}
function pickCharacter(text, column, name) {
  if (column !== null) return Math.max(0, column - 1);
  if (name) {
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) throw new QueryError(`"${name}" is not a Java name; use :<column> instead`);
    const at = new RegExp(`(?<![\\w$])${name.replace(/[$.]/g, "\\$&")}(?![\\w$])`).exec(text);
    if (!at) throw new QueryError(`"${name}" is not on that line: ${text.trim()}`);
    return at.index;
  }
  const ids = [...text.matchAll(/[A-Za-z_$][\w$]*/g)].filter((m) => !KEYWORDS.has(m[0]));
  const paren = text.indexOf("(");
  const beforeParen = ids.filter((m) => paren >= 0 && m.index < paren).pop();
  if (beforeParen) return beforeParen.index;
  const stop = text.search(/[=;{]/);
  const beforeStop = ids.filter((m) => stop < 0 || m.index < stop).pop();
  if (beforeStop) return beforeStop.index;
  throw new QueryError(`Nothing to ask about on that line; add :<name> or :<column>`);
}
function libraryName(uri) {
  const m = /^jdt:\/\/contents\/[^/]+\/([^/]+)\/([^?/]+?)\.(?:class|java)\?/.exec(decodeURIComponent(uri));
  return m ? `${m[1]}.${m[2]} (library)` : null;
}
var Printer = class {
  constructor(hub, cwd) {
    this.hub = hub;
    this.cwd = cwd;
  }
  hub;
  cwd;
  texts = /* @__PURE__ */ new Map();
  path(file) {
    const relative = path10.relative(this.cwd, file);
    return relative && !relative.startsWith("..") && !path10.isAbsolute(relative) ? relative.split(path10.sep).join("/") : file;
  }
  async lineOf(file, line) {
    if (!this.texts.has(file)) this.texts.set(file, (await this.hub.currentText(file))?.split(/\r?\n/) ?? null);
    return this.texts.get(file)?.[line];
  }
  /** `path:line:column  code`, or the library class. */
  async location(uri, range) {
    if (!uri.startsWith("file:")) return libraryName(uri) ?? uri;
    const file = fileURLToPath(uri);
    const start = range?.start ?? { line: 0, character: 0 };
    const code = (await this.lineOf(file, start.line))?.trim();
    return `${this.path(file)}:${start.line + 1}:${start.character + 1}${code ? `  ${code}` : ""}`;
  }
};
var asList = (result) => Array.isArray(result) ? result : result ? [result] : [];
var locationOf = (l) => ({ uri: l.targetUri ?? l.uri, range: l.targetSelectionRange ?? l.range });
async function answer(host, cwd, args) {
  const used = /* @__PURE__ */ new Set();
  const text = await answerWith(host, cwd, args, used);
  const notices = [...new Set([...used].map((hub) => hub.limits?.()).filter((n) => !!n))];
  return notices.length ? `${text}

${notices.join("\n")}` : text;
}
function real(p) {
  try {
    return realpathSync2.native(p);
  } catch {
    return p;
  }
}
async function answerWith(host, callerCwd, args, used) {
  const [command, ...rest] = args;
  if (!command || command === "help" || command === "--help" || command === "-h") return USAGE;
  const cwd = real(callerCwd);
  const roots = await host.roots?.() ?? [];
  const resolve = (relative) => {
    const here = path10.resolve(cwd, relative);
    if (existsSync9(here) || path10.isAbsolute(relative)) return real(here);
    return real(roots.map((root) => path10.resolve(root, relative)).find((p) => existsSync9(p)) ?? here);
  };
  const hubOf = async (fileOrDir) => {
    const hub = await host.hubFor(fileOrDir);
    if (!hub) throw new QueryError(`No Java project found for ${fileOrDir}: it is not inside a workspace open in Orca.`);
    const refused = hub.refuses?.(command);
    if (refused) throw new QueryError(refused);
    used.add(hub);
    return hub;
  };
  const hubsOf = async (dir) => {
    const all = await host.hubsFor?.(dir) ?? [];
    const list = all.filter((hub) => !hub.refuses?.(command));
    if (all.length && !list.length) throw new QueryError(all[0].refuses(command));
    list.forEach((hub) => used.add(hub));
    return list.length ? list : [await hubOf(dir)];
  };
  const settled = async (hub, build = false) => {
    await hub.settle?.(build);
    return hub;
  };
  if (["definition", "references", "callers", "implementations", "hover", "subtypes", "supertypes"].includes(command)) {
    if (!rest[0]) throw new QueryError(`Usage: orca-java ${command} <file>:<line>[:<column>|:<name>]`);
    const parsed = parseLocation(rest[0], cwd);
    const where = { ...parsed, file: resolve(path10.relative(cwd, parsed.file)) };
    const hub = await settled(await hubOf(where.file));
    const out = new Printer(hub, cwd);
    const text = await out.lineOf(where.file, where.line - 1);
    if (text === void 0) throw new QueryError(`${out.path(where.file)} has no line ${where.line}`);
    const position = { line: where.line - 1, character: pickCharacter(text, where.column, where.name) };
    const textDocument = { uri: pathToFileURL(where.file).href };
    const target = `${out.path(where.file)}:${position.line + 1}:${position.character + 1}`;
    if (command === "hover") {
      const result = await hub.query("textDocument/hover", { textDocument, position });
      const contents = asList(result?.contents).map((c) => typeof c === "string" ? c : c.value ?? "").join("\n\n").trim();
      return contents || `Nothing known about ${target}`;
    }
    if (command === "subtypes" || command === "supertypes") {
      const items = asList(await hub.query("textDocument/prepareTypeHierarchy", { textDocument, position }));
      if (!items.length) return `No type at ${target}`;
      const lines3 = [];
      for (const item of items) {
        const found2 = asList(await hub.query(`typeHierarchy/${command}`, { item }, 6e4));
        lines3.push(`${found2.length ? found2.length : "No"} ${command === "subtypes" ? "direct subtype(s)" : "direct supertype(s)"} of ${item.name}${item.detail ? ` (${item.detail})` : ""}:`);
        for (const t2 of found2) lines3.push(`${SYMBOL_KINDS[t2.kind] ?? "type"} ${t2.detail ? `${t2.detail}.` : ""}${t2.name}  ${await out.location(t2.uri, t2.selectionRange)}`);
      }
      return lines3.join("\n");
    }
    if (command === "callers") {
      const items = asList(await hub.query("textDocument/prepareCallHierarchy", { textDocument, position }));
      if (!items.length) return `No method at ${target}`;
      const lines3 = [];
      for (const item of items) {
        const calls = asList(await hub.query("callHierarchy/incomingCalls", { item }, 6e4));
        lines3.push(`${calls.length ? calls.length : "No"} caller(s) of ${item.name}${item.detail ? ` (${item.detail})` : ""}:`);
        for (const call of calls) {
          for (const range of call.fromRanges?.length ? call.fromRanges : [call.from.selectionRange]) lines3.push(`${await out.location(call.from.uri, range)}    in ${call.from.name}${call.from.detail ? ` (${call.from.detail})` : ""}`);
        }
      }
      return lines3.join("\n");
    }
    const method = command === "definition" ? "textDocument/definition" : command === "references" ? "textDocument/references" : "textDocument/implementation";
    const params = command === "references" ? { textDocument, position, context: { includeDeclaration: false } } : { textDocument, position };
    const found = asList(await hub.query(method, params, 6e4)).map(locationOf);
    const word = /^[\w$]+/.exec(text.slice(position.character))?.[0] ?? target;
    if (!found.length) return `No ${command} found for ${word} at ${target}`;
    const lines2 = [`${found.length} ${command === "definition" ? "definition(s)" : command === "references" ? "reference(s)" : "implementation(s)"} of ${word}:`];
    for (const l of found.slice(0, 300)) lines2.push(await out.location(l.uri, l.range));
    if (found.length > 300) lines2.push(`\u2026 and ${found.length - 300} more`);
    return lines2.join("\n");
  }
  if (command === "outline") {
    if (!rest[0]) throw new QueryError("Usage: orca-java outline <file>");
    const file = resolve(rest[0]);
    const hub = await settled(await hubOf(file));
    const out = new Printer(hub, cwd);
    const symbols = asList(await hub.query("textDocument/documentSymbol", { textDocument: { uri: pathToFileURL(file).href } }));
    const lines2 = [`Outline of ${out.path(file)}:`];
    const walk2 = (list, depth) => {
      for (const s of list) {
        const line = (s.selectionRange ?? s.location?.range)?.start?.line ?? 0;
        lines2.push(`${"  ".repeat(depth)}${line + 1}: ${SYMBOL_KINDS[s.kind] ?? "symbol"} ${s.name}${s.detail ? ` ${s.detail}` : ""}`);
        if (Array.isArray(s.children)) walk2(s.children, depth + 1);
      }
    };
    walk2(symbols, 0);
    return lines2.length > 1 ? lines2.join("\n") : `${out.path(file)} has no types`;
  }
  if (command === "symbols") {
    const query = rest.join(" ").trim();
    if (!query) throw new QueryError("Usage: orca-java symbols <query>");
    const hubs2 = await hubsOf(cwd);
    const out = new Printer(hubs2[0], cwd);
    const found = [];
    const seen = /* @__PURE__ */ new Set();
    for (const hub of hubs2) {
      await settled(hub);
      for (const s of asList(await hub.query("workspace/symbol", { query }, 6e4))) {
        const key2 = `${s.location?.uri}#${s.location?.range?.start?.line}#${s.name}`;
        if (!seen.has(key2)) found.push(s);
        seen.add(key2);
      }
    }
    found.sort((a, b) => Number(!String(a.location?.uri).startsWith("file:")) - Number(!String(b.location?.uri).startsWith("file:")));
    if (!found.length) return `No symbols match "${query}"`;
    const lines2 = [`Symbols matching "${query}":`];
    for (const s of found.slice(0, 50)) lines2.push(`${SYMBOL_KINDS[s.kind] ?? "symbol"} ${s.containerName ? `${s.containerName}.` : ""}${s.name}  ${await out.location(s.location.uri, s.location.range)}`);
    if (found.length > 50) lines2.push(`\u2026 and ${found.length - 50} more; narrow the query`);
    return lines2.join("\n");
  }
  if (command === "problems") {
    const errorsOnly = rest.includes("--errors");
    const target = rest.find((a) => a !== "--errors");
    const scope = target ? resolve(target) : cwd;
    const hubs2 = await hubsOf(scope);
    const out = new Printer(hubs2[0], cwd);
    let truncated = false;
    const files = [];
    for (const hub of hubs2) {
      await settled(hub, true);
      const some = hub.problems();
      files.push(...some.files);
      truncated ||= some.truncated;
    }
    const within = (file) => {
      const relative = path10.relative(scope, file);
      return relative === "" || !relative.startsWith("..") && !path10.isAbsolute(relative);
    };
    const list = [];
    for (const f of files) {
      let file;
      try {
        file = fileURLToPath(f.uri);
      } catch {
        continue;
      }
      if (!within(file) || !existsSync9(file)) continue;
      const problems = [];
      for (const d of f.diagnostics) {
        problems.push({
          line: d.range.start.line + 1,
          column: d.range.start.character + 1,
          severity: SEVERITY[d.severity ?? 1] ?? "info",
          message: String(d.message),
          code: d.code === void 0 || d.code === null ? void 0 : String(d.code),
          text: await out.lineOf(file, d.range.start.line)
        });
      }
      list.push({ path: out.path(file), problems });
    }
    const text = problemsText(list, { scope: target ? out.path(scope) : "this folder", includeWarnings: !errorsOnly });
    return truncated ? `${text}
(the language server listed only the first problems)` : text;
  }
  if (command === "api-changes") return (await Promise.all((await hubsOf(cwd)).map((hub) => host.apiChanges(hub)))).join("\n\n");
  throw new QueryError(`Unknown command "${command}".

${USAGE}`);
}
var CLI_SCRIPT = `#!/usr/bin/env node
// orca-java: ask the Java language server running in Orca (written by the Orca Java plugin).
import { readFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
let endpoint
try {
  endpoint = JSON.parse(readFileSync(path.join(dir, 'endpoint.json'), 'utf8'))
} catch {
  console.error('orca-java: the Orca Java plugin is not running (open Orca and check that Brewhale is enabled).')
  process.exit(2)
}
const body = JSON.stringify({ token: endpoint.token, cwd: process.cwd(), args: process.argv.slice(2) })
const request = http.request(
  { host: '127.0.0.1', port: endpoint.port, method: 'POST', path: '/query', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } },
  (response) => {
    let out = ''
    response.setEncoding('utf8')
    response.on('data', (chunk) => (out += chunk))
    response.on('end', () => {
      ;(response.statusCode === 200 ? process.stdout : process.stderr).write(out.endsWith('\\n') ? out : out + '\\n')
      process.exit(response.statusCode === 200 ? 0 : 1)
    })
  },
)
request.setTimeout(150000, () => request.destroy(new Error('timed out')))
request.on('error', (error) => {
  console.error('orca-java: cannot reach the Orca Java plugin (' + error.message + '). Is Orca open?')
  process.exit(2)
})
request.end(body)
`;
var agentDir = (state) => process.env.ORCA_JAVA_AGENT_DIR || path10.join(state, "agent");
async function startAgentQueries(dir, host, log) {
  const token = randomBytes2(24).toString("hex");
  const expected = Buffer.from(token);
  const server = http2.createServer((req, res) => {
    const reply = (status, text) => {
      res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
      res.end(text);
    };
    const port2 = server.address()?.port;
    if (req.method !== "POST" || req.url !== "/query" || req.headers.host !== `127.0.0.1:${port2}` || !String(req.headers["content-type"]).startsWith("application/json")) return reply(404, "not found");
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 65536) req.destroy();
    });
    req.on("end", async () => {
      let input;
      try {
        input = JSON.parse(body);
      } catch {
        return reply(400, "bad request");
      }
      const given = Buffer.from(String(input.token ?? ""));
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return reply(403, "forbidden");
      const args = Array.isArray(input.args) ? input.args.map(String) : [];
      const cwd = typeof input.cwd === "string" && path10.isAbsolute(input.cwd) ? input.cwd : process.cwd();
      try {
        reply(200, await answer(host, cwd, args));
      } catch (error) {
        if (!(error instanceof QueryError)) log(`[agent] ${args.join(" ")}: ${error?.message ?? error}`);
        reply(400, `orca-java: ${error?.message ?? error}`);
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = server.address().port;
  mkdirSync2(dir, { recursive: true });
  writeFileSync(path10.join(dir, "orca-java.mjs"), CLI_SCRIPT);
  writeFileSync(path10.join(dir, "mcp.mjs"), MCP_SCRIPT);
  writeFileSync(path10.join(dir, "orca-java.cmd"), '@node "%~dp0orca-java.mjs" %*\r\n');
  writeFileSync(path10.join(dir, "orca-java"), '#!/bin/sh\nexec node "$(dirname "$0")/orca-java.mjs" "$@"\n', { mode: 493 });
  writeFileSync(path10.join(dir, "endpoint.json"), JSON.stringify({ port, token, pid: process.pid }), { mode: 384 });
  log(`[agent] queries on 127.0.0.1:${port} (${path10.join(dir, "orca-java.mjs")})`);
  return () => server.close();
}

// src/worker/dataDirs.ts
import { existsSync as existsSync10 } from "node:fs";
import { mkdir as mkdir3, readdir as readdir3, readFile as readFile2, rm as rm2, stat as stat2, writeFile as writeFile3 } from "node:fs/promises";
import path11 from "node:path";
var MARKER2 = "orca-java.json";
var UNUSED_DAYS = 30;
var DAY_MS = 24 * 60 * 60 * 1e3;
async function markUsed(dir, root, now = Date.now()) {
  await mkdir3(dir, { recursive: true });
  await writeFile3(path11.join(dir, MARKER2), JSON.stringify({ root, lastUsed: now }));
}
async function touchUsed(dir, root, now = Date.now()) {
  if (existsSync10(path11.join(dir, MARKER2))) await writeFile3(path11.join(dir, MARKER2), JSON.stringify({ root, lastUsed: now }));
}
async function lastWritten(dir) {
  let newest2 = 0;
  for (const p of [dir, path11.join(dir, ".metadata"), path11.join(dir, ".metadata", ".log")]) {
    newest2 = Math.max(newest2, (await stat2(p).catch(() => null))?.mtimeMs ?? 0);
  }
  return newest2;
}
async function pruneDataDirs(dataRoot, inUse, log, now = Date.now()) {
  const entries = await readdir3(dataRoot, { withFileTypes: true }).catch(() => []);
  const deleted = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path11.join(dataRoot, entry.name);
    if (inUse(dir)) continue;
    let root = null;
    let lastUsed = null;
    try {
      const marker = JSON.parse(await readFile2(path11.join(dir, MARKER2), "utf8"));
      if (typeof marker.root === "string") root = marker.root;
      if (typeof marker.lastUsed === "number") lastUsed = marker.lastUsed;
    } catch {
    }
    const gone = root !== null && !existsSync10(root);
    const stale = now - (lastUsed ?? await lastWritten(dir)) > UNUSED_DAYS * DAY_MS;
    if (!gone && !stale || inUse(dir)) continue;
    try {
      await rm2(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      deleted.push(dir);
    } catch (error) {
      log(`[worker] could not delete the unused JDT LS workspace ${dir}: ${error?.message ?? error}`);
    }
  }
  return deleted;
}

// src/worker/hub.ts
var LIGHTWEIGHT_ANSWERS = "it answers definition, hover and outline only, with no compile errors, references, callers, implementations, type hierarchy or symbol search.";
var M5 = messages({
  lightweightLabel: { en: "Java (lightweight)", zh: "Java\uFF08\u8F15\u91CF\uFF09" },
  ready: { en: "{0} ready", zh: "{0} \u5C31\u7DD2" },
  starting: { en: "Starting Java language server\u2026", zh: "\u6B63\u5728\u555F\u52D5 Java \u8A9E\u8A00\u4F3A\u670D\u5668\u2026" },
  startingShort: { en: "Starting\u2026", zh: "\u555F\u52D5\u4E2D\u2026" },
  working: { en: "Working", zh: "\u8655\u7406\u4E2D" },
  project: { en: "Project: {0}", zh: "\u5C08\u6848\uFF1A{0}" },
  stoppedWithCode: {
    en: 'Java language server stopped (exit {0}). Use "Java: Restart Language Server" or reopen the file.',
    zh: "Java \u8A9E\u8A00\u4F3A\u670D\u5668\u5DF2\u505C\u6B62\uFF08exit {0}\uFF09\u3002\u8ACB\u7528\u300CJava: Restart Language Server\u300D\u6216\u91CD\u65B0\u958B\u555F\u6A94\u6848\u3002"
  },
  stopped: { en: "Java language server stopped", zh: "Java \u8A9E\u8A00\u4F3A\u670D\u5668\u5DF2\u505C\u6B62" },
  failedToStart: { en: "Java language server failed to start", zh: "Java \u8A9E\u8A00\u4F3A\u670D\u5668\u555F\u52D5\u5931\u6557" },
  serverError: { en: "Java language server error", zh: "Java \u8A9E\u8A00\u4F3A\u670D\u5668\u767C\u751F\u932F\u8AA4" },
  editFailed: { en: "Could not apply the edit: {0}", zh: "\u7121\u6CD5\u5957\u7528\u7DE8\u8F2F\uFF1A{0}" },
  editNotApplied: { en: "the edit was not applied", zh: "\u7DE8\u8F2F\u6C92\u6709\u5957\u7528" },
  cannotRead: { en: "cannot read {0}", zh: "\u7121\u6CD5\u8B80\u53D6 {0}" },
  timedOut: { en: "{0} timed out", zh: "{0} \u903E\u6642" },
  notAttached: { en: "This tab is not attached", zh: "\u9019\u500B\u5206\u9801\u9084\u6C92\u6709\u9023\u4E0A Java \u8A9E\u8A00\u4F3A\u670D\u5668" }
});
var POLL_HOLD_MS = 25e3;
var CLOSE_GRACE_MS = 2e4;
var WATCH_DEBOUNCE_MS = 300;
var PRIME_MAX_FILES = 2e4;
var WATCHED_NAMES = /* @__PURE__ */ new Set(["pom.xml", "build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts", "gradle.properties", ".classpath", ".project", ".factorypath"]);
var IGNORED_DIRS = /* @__PURE__ */ new Set(["target", "build", "out", "bin", "node_modules", ".git", ".gradle", ".idea", ".vscode", ".orca", ".settings"]);
function watchedPath(relative) {
  const parts = relative.split(/[\\/]/);
  if (parts.slice(0, -1).some((part) => IGNORED_DIRS.has(part))) return false;
  const name = parts[parts.length - 1];
  return name.endsWith(".java") || WATCHED_NAMES.has(name);
}
function monacoForm(uri) {
  let decoded = uri;
  try {
    decoded = decodeURIComponent(uri);
  } catch {
  }
  return decoded.replace(/^file:\/+([A-Za-z]):/, (_m, drive) => `file:///${drive.toLowerCase()}:`);
}
function uriKey(uri) {
  let decoded = uri;
  try {
    decoded = decodeURIComponent(uri);
  } catch {
  }
  return decoded.replace(/^file:\/+/i, "file:///").toLowerCase();
}
var Hub = class {
  /**
   * `prepare` resolves how to launch JDT LS for this root (downloading it on first use) and
   * reports progress for the status bar; it runs when the first tab initializes.
   */
  constructor(root, prepare, log) {
    this.root = root;
    this.prepare = prepare;
    this.log = log;
    this.rootUri = pathToFileURL2(root).href;
  }
  root;
  prepare;
  log;
  rootUri;
  proc = null;
  settings = {};
  runtime = null;
  closed = false;
  exited = null;
  nextId = 1;
  pending = /* @__PURE__ */ new Map();
  /** Code actions whose edit reaches beyond the asking tab, held back until one is chosen. */
  stashed = /* @__PURE__ */ new Map();
  stashSeq = 0;
  panels = /* @__PURE__ */ new Map();
  canonical = /* @__PURE__ */ new Map();
  /** Tabs holding each open document, in opening order; the first one owns the server copy. */
  holders = /* @__PURE__ */ new Map();
  lastDiagnostics = /* @__PURE__ */ new Map();
  /** The server's copy of each open document: its version and text. */
  docs = /* @__PURE__ */ new Map();
  revalidateTimer = null;
  problemsTimer = null;
  initResult = null;
  initError = null;
  initWaiters = [];
  preInit = [];
  initStarted = false;
  status = { text: t(M5.starting), state: "starting" };
  dead = false;
  everReady = false;
  /** What the status bar calls the server. */
  get label() {
    return this.runtime?.lightweight ? t(M5.lightweightLabel) : "Java";
  }
  /** For agents (in English): why answers from this server are limited. */
  limits() {
    if (!this.runtime?.lightweight) return this.jdkNote;
    return this.runtime.untrusted ? `Note: the person has not trusted this project in Orca, so its language server runs in lightweight mode (no build import): ${LIGHTWEIGHT_ANSWERS} They can trust it with "Java: Trust Current Workspace" in Orca's command palette.` : `Note: the language server runs in lightweight mode (the launchMode setting): no build import, so ${LIGHTWEIGHT_ANSWERS}`;
  }
  /** For agents: lightweight mode has no index, so these questions get a reason instead of an error. */
  refuses(command) {
    if (!this.runtime?.lightweight || !NEEDS_IMPORT.includes(command)) return null;
    const instead = command === "problems" ? "run the project's own build (Maven or Gradle) to see whether it compiles" : "search the sources";
    return this.runtime.untrusted ? `"${command}" needs the project's build imported, but the person has not trusted this project in Orca, so its language server runs in lightweight mode: ${LIGHTWEIGHT_ANSWERS} Until they trust it ("Java: Trust Current Workspace" in Orca's command palette), ${instead} instead.` : `"${command}" needs the project's build imported, but the language server runs in lightweight mode (the launchMode setting): ${LIGHTWEIGHT_ANSWERS} ${instead[0].toUpperCase() + instead.slice(1)} instead.`;
  }
  /** For agents: the project needs a newer JDK than the machine has (set by the worker once the server is ready). */
  jdkNote = null;
  /** The client capabilities an agent's question started this server with (no tab yet), as JSON. */
  agentCapabilities = null;
  readyWaiters = [];
  watcher = null;
  fileChanges = /* @__PURE__ */ new Map();
  fileTimer = null;
  settingsTimer = null;
  idleSince = Date.now();
  onDead = () => {
  };
  /** The hub is going away (restart, idle, plugin unload). */
  onDispose = () => {
  };
  /** The project's `.vscode/settings.json` changed on disk. */
  onProjectSettings = () => {
  };
  /** Opens a file in an Orca tab (a renamed file that was open). */
  onOpenFile = () => {
  };
  /** Java sources were saved or changed on disk (JDT LS does not compile files open in a tab by itself then). */
  onSourcesChanged = () => {
  };
  /** A tab's LSP client said what it supports (kept for servers that agents start without a tab). */
  onClientCapabilities = () => {
  };
  /** A tab's client supports other things than an agent-started server was given: restart it for the tab. */
  onCapabilitiesDiffer = () => {
  };
  /** The status text or state changed. */
  onStatus = () => {
  };
  /** How this hub launched JDT LS (null before it did). */
  get launch() {
    return this.runtime ? launchKey(this.runtime, this.root) : null;
  }
  /** Lines for the runtime info view. */
  info() {
    return this.runtime ? describeRuntime(this.runtime, this.root) : [t(M5.project, this.root), this.status.text];
  }
  /** New `java.*` settings for a running server (project JDKs and the like; no restart needed). */
  updateSettings(runtime) {
    if (!this.runtime || this.dead) return;
    const next = javaSettings(runtime);
    this.runtime = runtime;
    if (JSON.stringify(next) === JSON.stringify(this.settings)) return;
    this.settings = next;
    this.log(`[hub] settings changed for ${this.root}`);
    if (this.initResult) this.proc?.send({ jsonrpc: "2.0", method: "workspace/didChangeConfiguration", params: { settings: this.settings } });
  }
  traceCount = 0;
  trace(line) {
    if (this.runtime?.trace && this.traceCount++ < 2e4) this.log(`[trace] ${line}`);
  }
  /** JDT LS extension jars this hub's server loaded (debugger, test runner). */
  get bundles() {
    return this.runtime?.bundles ?? [];
  }
  get testHome() {
    return this.runtime?.testHome ?? null;
  }
  /** A URI as the server spells it (the tabs' form is decoded, with a lower-case drive). */
  serverUri(uri) {
    return this.canonical.get(uriKey(uri)) ?? uri;
  }
  /** A URI as the tabs spell it. */
  tabUri(uri) {
    return this.clientUri(uri);
  }
  /** The file a tab edits, as the server spells it. */
  primaryOf(panelId) {
    const panel = this.panels.get(panelId);
    return panel ? this.canonical.get(panel.primary) ?? panel.primary : null;
  }
  get alive() {
    return !this.dead;
  }
  /** JDT LS has been launched (or is being prepared), by a tab or by an agent's question. */
  get started() {
    return this.initStarted;
  }
  /** The server has finished starting (it may still be building in the background). */
  get ready() {
    return this.everReady && !this.dead;
  }
  /** Runs in lightweight mode because the person has not trusted the project. */
  get untrusted() {
    return !!this.runtime?.untrusted;
  }
  get statusText() {
    return this.status.text;
  }
  /**
   * Starts JDT LS without a tab, for an agent's question, with the capabilities of the tabs' client
   * (remembered from an earlier tab). A tab that later attaches with other capabilities restarts it.
   */
  startForAgents(capabilities) {
    this.idleSince = Date.now();
    if (this.initStarted || this.dead) return;
    this.initStarted = true;
    this.agentCapabilities = JSON.stringify(capabilities ?? {});
    void this.start(capabilities ?? {});
  }
  /** Resolves true once the server is ready, false if it stops or `timeoutMs` passes first. */
  whenReady(timeoutMs) {
    if (this.dead) return Promise.resolve(false);
    if (this.everReady) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (ready) => {
        clearTimeout(timer);
        resolve(ready);
      };
      const timer = setTimeout(() => {
        const at = this.readyWaiters.indexOf(done);
        if (at >= 0) this.readyWaiters.splice(at, 1);
        resolve(false);
      }, timeoutMs);
      this.readyWaiters.push(done);
    });
  }
  flushReady() {
    const ready = this.everReady && !this.dead;
    for (const waiter of this.readyWaiters.splice(0)) waiter(ready);
  }
  get panelCount() {
    return this.panels.size;
  }
  /** Records the on-disk spelling of a file URI so lower-cased URIs can be mapped back. */
  remember(uri) {
    this.canonical.set(uriKey(uri), uri);
  }
  attach(panelId, uri) {
    this.detach(panelId);
    this.remember(uri);
    this.panels.set(panelId, { id: panelId, primary: uriKey(uri), queue: [], waiter: null, uris: /* @__PURE__ */ new Set(), lastActive: Date.now(), closeTimer: null });
    this.enqueueStatus(this.panels.get(panelId));
    this.enqueue(this.panels.get(panelId), { jsonrpc: "2.0", method: PROBLEMS, params: this.problemTotals() });
  }
  /** When the server last published diagnostics, and when on-disk changes were last sent to it. */
  diagnosticsAt = 0;
  filesFlushedAt = 0;
  /** Errors and warnings in the whole project, as the server last published them. */
  problemTotals() {
    let errors = 0;
    let warnings = 0;
    for (const message of this.lastDiagnostics.values()) {
      for (const d of message.params?.diagnostics ?? []) {
        if ((d.severity ?? 1) === 1) errors++;
        else if (d.severity === 2) warnings++;
      }
    }
    return { errors, warnings };
  }
  /** Every file's current problems (errors, warnings, infos), files with errors first. */
  /** The text of a file as the server has it: an open tab's, else what is on disk. */
  async currentText(file) {
    return this.docs.get(uriKey(pathToFileURL2(file).href))?.text ?? await readFile3(file, "utf8").catch(() => null);
  }
  problems(limit = 2e3) {
    const files = [];
    for (const message of this.lastDiagnostics.values()) {
      const diagnostics = (message.params?.diagnostics ?? []).filter((d) => (d.severity ?? 1) <= 3).map((d) => ({ range: d.range, severity: d.severity ?? 1, message: d.message, code: d.code, source: d.source }));
      if (!diagnostics.length) continue;
      diagnostics.sort((a, b) => a.severity - b.severity || a.range.start.line - b.range.start.line);
      files.push({ uri: this.clientUri(String(message.params.uri)), diagnostics, errors: diagnostics.filter((d) => d.severity === 1).length });
    }
    files.sort((a, b) => b.errors - a.errors || a.uri.localeCompare(b.uri));
    let left = limit;
    const out = [];
    for (const file of files) {
      if (left <= 0) break;
      out.push({ uri: file.uri, diagnostics: file.diagnostics.slice(0, left) });
      left -= file.diagnostics.length;
    }
    return { files: out, truncated: left < 0 || out.length < files.length };
  }
  detach(panelId) {
    const panel = this.panels.get(panelId);
    if (!panel) return;
    if (panel.closeTimer) clearTimeout(panel.closeTimer);
    panel.waiter?.([]);
    for (const uri of panel.uris) this.closeDocument(uri, panelId);
    for (const [id, origin] of this.pending) if (origin.panel === panelId) this.pending.delete(id);
    this.panels.delete(panelId);
    if (!this.panels.size) this.idleSince = Date.now();
  }
  has(panelId) {
    return this.panels.has(panelId);
  }
  /** Tells every tab that shows `uri` to move its cursor; returns how many did. */
  reveal(uri, range) {
    const key2 = uriKey(uri);
    let count = 0;
    for (const panel of this.panels.values()) {
      if (panel.uris.has(key2)) {
        this.enqueue(panel, { jsonrpc: "2.0", method: REVEAL, params: { range } });
        count++;
      }
    }
    return count;
  }
  /** A `java.*` setting as the server has it (plugin settings and the project's merged). */
  javaSetting(section) {
    return settingAt(this.settings, section);
  }
  saveWaiters = /* @__PURE__ */ new Map();
  saveSeq = 0;
  /**
   * Save actions for a file about to be saved: the tab that has it organizes imports / cleans up /
   * formats in its own editor (so the tab and the server stay in step) and answers with the text.
   * Null when no tab has the file or it did not answer in time.
   */
  saveActions(file, actions, timeoutMs) {
    const key2 = uriKey(pathToFileURL2(file).href);
    const owner = this.panels.get(this.holders.get(key2)?.[0] ?? "");
    if (!owner || owner.primary !== key2) return Promise.resolve(null);
    const id = ++this.saveSeq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(null), timeoutMs);
      const finish = (text) => {
        clearTimeout(timer);
        this.saveWaiters.delete(id);
        resolve(text);
      };
      this.saveWaiters.set(id, finish);
      this.enqueue(owner, { jsonrpc: "2.0", method: SAVE_ACTIONS, params: { id, ...actions } });
    });
  }
  /** The tab's answer to {@link saveActions}. */
  saveActionsDone(id, text) {
    this.saveWaiters.get(id)?.(text);
  }
  broadcast(message) {
    for (const panel of this.panels.values()) this.enqueue(panel, message);
    return this.panels.size;
  }
  // ---- frame -> server ------------------------------------------------------------------------
  fromClient(panelId, messages2) {
    const panel = this.panels.get(panelId);
    if (!panel) return false;
    panel.lastActive = Date.now();
    for (const message of messages2) this.handleClient(panel, message);
    return true;
  }
  handleClient(panel, message) {
    const { method } = message;
    if (this.runtime?.trace) this.trace(`-> ${method ?? "response"} ${method === "textDocument/didChange" ? JSON.stringify(message.params?.contentChanges).slice(0, 160) : JSON.stringify(message.params?.textDocument?.uri ?? message.params?.position ?? "").slice(0, 160)}`);
    const isRequest = method !== void 0 && message.id !== void 0 && message.id !== null;
    if (isRequest) {
      if (method === "initialize") return this.onInitialize(panel, message);
      if (method === "shutdown") return this.enqueue(panel, { jsonrpc: "2.0", id: message.id, result: null });
      if (method === "textDocument/codeAction") this.restoreDiagnostics(message.params);
      const stash = message.params?.data?.orcaJavaStash;
      if (method === "codeAction/resolve" && typeof stash === "string" && this.stashed.has(stash)) {
        const action = this.stashed.get(stash);
        this.stashed.delete(stash);
        return void this.answerWithEdit(panel, message.id, method, action);
      }
      const id = this.nextId++;
      this.pending.set(id, { panel: panel.id, id: message.id, method, uri: message.params?.textDocument?.uri });
      return this.toServer({ ...message, id });
    }
    if (method !== void 0) {
      switch (method) {
        case "initialized":
        case "exit":
          return;
        case "textDocument/didOpen": {
          const clientUri = String(message.params?.textDocument?.uri ?? "");
          const key2 = uriKey(clientUri);
          if (key2 !== panel.primary) return;
          if (panel.uris.has(key2)) return;
          panel.uris.add(key2);
          const holders = this.holders.get(key2) ?? [];
          holders.push(panel.id);
          this.holders.set(key2, holders);
          if (holders.length === 1) {
            this.docs.set(key2, { version: Number(message.params?.textDocument?.version ?? 0), text: String(message.params?.textDocument?.text ?? "") });
            return this.toServer(message);
          }
          const diagnostics = this.lastDiagnostics.get(key2);
          if (diagnostics) this.enqueue(panel, structuredClone(diagnostics));
          return;
        }
        case "textDocument/didChange": {
          const key2 = uriKey(String(message.params?.textDocument?.uri ?? ""));
          if (this.holders.get(key2)?.[0] === panel.id) {
            const doc = this.docs.get(key2);
            if (doc) {
              doc.version = Number(message.params?.textDocument?.version ?? doc.version);
              try {
                doc.text = applyContentChanges(doc.text, message.params?.contentChanges);
              } catch (error) {
                this.log(`[hub] lost track of ${key2}: ${error.message}`);
              }
            }
            this.toServer(message);
          }
          return;
        }
        case "textDocument/didSave":
          this.toServer(message);
          return this.onSourcesChanged();
        case "textDocument/didClose": {
          const key2 = uriKey(String(message.params?.textDocument?.uri ?? ""));
          if (panel.uris.delete(key2)) this.closeDocument(key2, panel.id);
          return;
        }
        case "$/cancelRequest": {
          for (const [id, origin] of this.pending) {
            if (origin.panel === panel.id && origin.id === message.params?.id) return this.toServer({ ...message, params: { id } });
          }
          return;
        }
        default:
          return this.toServer(message);
      }
    }
  }
  /**
   * Monaco's client sends code action context diagnostics as range + message + severity only, but
   * JDT LS picks its quick fixes by the problem id in `code` / `data`: swap the server's own back in.
   */
  restoreDiagnostics(params) {
    const sent = params?.context?.diagnostics;
    if (!Array.isArray(sent) || !sent.length) return;
    const known = this.lastDiagnostics.get(uriKey(String(params.textDocument?.uri ?? "")))?.params?.diagnostics ?? [];
    const same = (a, b) => a.message === b.message && a.range?.start?.line === b.range?.start?.line && a.range?.start?.character === b.range?.start?.character && a.range?.end?.line === b.range?.end?.line && a.range?.end?.character === b.range?.end?.character;
    params.context.diagnostics = sent.map((d) => known.find((k) => same(k, d)) ?? d);
  }
  closeDocument(key2, panelId) {
    const holders = (this.holders.get(key2) ?? []).filter((id) => id !== panelId);
    if (holders.length) return void this.holders.set(key2, holders);
    this.holders.delete(key2);
    this.docs.delete(key2);
    this.toServer({ jsonrpc: "2.0", method: "textDocument/didClose", params: { textDocument: { uri: this.canonical.get(key2) ?? key2 } } });
  }
  toServer(message) {
    if (this.dead) return;
    this.rewriteUris(message.params, (uri) => this.canonical.get(uriKey(uri)), true);
    if (!this.initResult) {
      this.preInit.push(message);
      return;
    }
    this.proc.send(message);
  }
  /** Rewrites every file `uri` / `targetUri` in place where `map` knows a replacement. */
  rewriteUris(value, map, withJdt = false) {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) this.rewriteUris(item, map, withJdt);
      return;
    }
    for (const key2 of Object.keys(value)) {
      const item = value[key2];
      if (typeof item === "string" && (key2 === "uri" || key2 === "targetUri") && (item.startsWith("file:") || withJdt && item.startsWith("jdt:"))) {
        value[key2] = map(item) ?? item;
      } else if (key2 === "sourceUris" && Array.isArray(item)) {
        value[key2] = item.map((uri) => typeof uri === "string" ? map(uri) ?? uri : uri);
      } else if (item && typeof item === "object") {
        this.rewriteUris(item, map, withJdt);
      }
    }
  }
  onInitialize(panel, message) {
    const capabilities = message.params?.capabilities ?? {};
    this.onClientCapabilities(capabilities);
    if (this.agentCapabilities !== null && this.agentCapabilities !== JSON.stringify(capabilities)) {
      this.agentCapabilities = null;
      this.log(`[hub] a tab's client differs from the one the server for ${this.root} was started with: restarting`);
      this.onCapabilitiesDiffer();
      return;
    }
    const reply = (answer2) => this.enqueue(panel, { jsonrpc: "2.0", id: message.id, ...answer2 });
    if (this.initResult) return reply({ result: this.initResult });
    if (this.initError) return reply({ error: this.initError });
    this.initWaiters.push(reply);
    if (this.initStarted) return;
    this.initStarted = true;
    void this.start(capabilities);
  }
  async start(clientCapabilities) {
    let runtime;
    try {
      runtime = await this.prepare((text) => {
        if (!this.closed) this.setStatus({ text, state: "starting" });
      });
    } catch (error) {
      const message = String(error?.message ?? error);
      this.log(`[hub] cannot start JDT LS for ${this.root}: ${message}`);
      this.dead = true;
      this.setStatus({ text: message, state: "error" });
      this.finishInit(null, { code: -32099, message });
      this.flushReady();
      this.onDead();
      return;
    }
    if (this.closed) return;
    this.runtime = runtime;
    this.settings = javaSettings(runtime);
    const args = serverArgs(runtime, this.root);
    if (runtime.lightweight) {
      const dir = dataDir(runtime, this.root);
      await rm3(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch((error) => this.log(`[hub] could not clear ${dir}: ${error}`));
      if (this.closed) return;
    }
    await markUsed(dataDir(runtime, this.root), this.root).catch((error) => this.log(`[hub] could not mark ${this.root}'s workspace as used: ${error}`));
    if (this.closed) return;
    this.log(`[hub] starting JDT LS for ${this.root}: ${describeRuntime(runtime, this.root).slice(1, 4).join(" | ")}`);
    this.setStatus({ text: t(M5.starting), state: "starting" });
    const proc = new JdtlsProcess(runtime.java, args, this.root, this.log);
    this.proc = proc;
    this.exited = new Promise((resolve) => {
      proc.onExitSettled = resolve;
    });
    proc.onMessage = (message) => this.fromServer(message);
    proc.onExit = (code) => {
      this.log(`[hub] JDT LS for ${this.root} exited (${code})`);
      this.dead = true;
      this.watcher?.close();
      if (!this.closed) this.setStatus({ text: t(M5.stoppedWithCode, code), state: "error" });
      for (const [, origin] of this.pending) {
        const panel = origin.panel ? this.panels.get(origin.panel) : null;
        if (panel) this.enqueue(panel, { jsonrpc: "2.0", id: origin.id, error: { code: -32099, message: t(M5.stopped) } });
      }
      this.pending.clear();
      if (!this.initResult) this.finishInit(null, { code: -32099, message: t(M5.failedToStart) });
      this.flushReady();
      this.onDead();
    };
    const capabilities = withoutDynamicRegistration(clientCapabilities);
    capabilities.workspace = {
      ...capabilities.workspace,
      configuration: true,
      workspaceFolders: true,
      applyEdit: true,
      workspaceEdit: { documentChanges: true, resourceOperations: ["create", "rename", "delete"], failureHandling: "textOnlyTransactional", normalizesLineEndings: true }
    };
    capabilities.window = { ...capabilities.window, workDoneProgress: true };
    const id = this.nextId++;
    this.pending.set(id, { panel: null, id: null, method: "initialize" });
    proc.send({
      jsonrpc: "2.0",
      id,
      method: "initialize",
      params: {
        processId: process.pid,
        clientInfo: { name: "Orca Java (JDT LS)" },
        rootUri: this.rootUri,
        rootPath: this.root,
        workspaceFolders: [{ uri: this.rootUri, name: path12.basename(this.root) }],
        capabilities,
        initializationOptions: {
          bundles: runtime.bundles,
          workspaceFolders: [this.rootUri],
          settings: this.settings,
          extendedClientCapabilities: {
            progressReportProvider: true,
            classFileContentsSupport: true,
            // The tab implements these client commands (src/editor/javaCommands.ts):
            // source actions that ask which fields / methods, and refactorings that follow up.
            generateToStringPromptSupport: true,
            hashCodeEqualsPromptSupport: true,
            advancedGenerateAccessorsSupport: true,
            generateConstructorsPromptSupport: true,
            generateDelegateMethodsPromptSupport: true,
            overrideMethodsPromptSupport: true,
            advancedExtractRefactoringSupport: true,
            inferSelectionSupport: ["extractMethod", "extractVariable", "extractField"],
            moveRefactoringSupport: true,
            moveRefactoringConfirmationSupport: true,
            inlineRefactoringConfirmationSupport: true,
            advancedIntroduceParameterRefactoringSupport: true,
            extractInterfaceSupport: true
          }
        },
        trace: "off"
      }
    });
  }
  finishInit(result, error) {
    if (error) this.initError = error;
    else this.initResult = result;
    if (result) {
      if (!this.proc) return;
      this.proc.send({ jsonrpc: "2.0", method: "initialized", params: {} });
      this.proc.send({ jsonrpc: "2.0", method: "workspace/didChangeConfiguration", params: { settings: this.settings } });
      this.watchFiles();
      for (const message of this.preInit.splice(0)) this.proc.send(message);
      if (this.runtime?.lightweight) this.primed = this.primeSources();
    }
    for (const reply of this.initWaiters.splice(0)) reply(error ? { error } : { result });
  }
  /** Lightweight mode: done once the syntax server has been told about the project's sources. */
  primed = Promise.resolve();
  /**
   * The syntax server links the source folders but knows only the files it has been asked about, so a
   * name declared in another file does not resolve. Opening one file creates its project; reporting
   * every source file as created then makes the rest known.
   */
  async primeSources() {
    const files = [];
    const walk2 = async (dir) => {
      if (files.length >= PRIME_MAX_FILES) return;
      const entries = await readdir4(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (entry.isDirectory()) {
          if (!IGNORED_DIRS.has(entry.name) && !entry.name.startsWith(".")) await walk2(path12.join(dir, entry.name));
        } else if (entry.name.endsWith(".java") && files.length < PRIME_MAX_FILES) files.push(path12.join(dir, entry.name));
      }
    };
    await walk2(this.root);
    if (!files.length || this.dead) return;
    try {
      await this.request("textDocument/documentSymbol", { textDocument: { uri: pathToFileURL2(files[0]).href } }, 6e4);
    } catch {
      return;
    }
    if (this.dead) return;
    this.trace(`-> didChangeWatchedFiles ${files.length} sources (lightweight)`);
    this.proc?.send({ jsonrpc: "2.0", method: "workspace/didChangeWatchedFiles", params: { changes: files.map((f) => ({ uri: pathToFileURL2(f).href, type: 1 })) } });
    await new Promise((resolve) => setTimeout(resolve, Math.min(8e3, 800 + files.length / 2)));
  }
  /** Forwards on-disk changes of sources and build files as workspace/didChangeWatchedFiles. */
  watchFiles() {
    try {
      this.watcher = watch(this.root, { recursive: true }, (event, filename) => {
        if (filename && filename.split(/[\\/]/).join("/") === ".vscode/settings.json") {
          if (this.settingsTimer) clearTimeout(this.settingsTimer);
          this.settingsTimer = setTimeout(() => this.onProjectSettings(), 500);
          return;
        }
        if (!filename || !watchedPath(filename)) return;
        const file = path12.join(this.root, filename);
        const type = !existsSync11(file) ? 3 : event === "rename" ? 1 : 2;
        const uri = pathToFileURL2(file).href;
        const previous = this.fileChanges.get(uri);
        this.fileChanges.set(uri, previous === 1 && type === 2 ? 1 : type);
        this.fileTimer ??= setTimeout(() => this.flushFileChanges(), WATCH_DEBOUNCE_MS);
      });
      this.watcher.on("error", (error) => this.log(`[hub] file watching stopped for ${this.root}: ${error.message}`));
    } catch (error) {
      this.log(`[hub] cannot watch ${this.root}: ${error.message}`);
    }
  }
  flushFileChanges() {
    this.fileTimer = null;
    if (this.dead || !this.fileChanges.size) return;
    const changes = [...this.fileChanges].map(([uri, type]) => ({ uri, type }));
    this.fileChanges.clear();
    this.filesFlushedAt = Date.now();
    this.trace(`-> didChangeWatchedFiles ${changes.length}: ${changes.slice(0, 3).map((c) => c.type + " " + path12.basename(c.uri)).join(", ")}`);
    this.proc?.send({ jsonrpc: "2.0", method: "workspace/didChangeWatchedFiles", params: { changes } });
    if (changes.some((c) => /\.java$/i.test(c.uri))) this.onSourcesChanged();
    const uris = changes.map((c) => monacoForm(c.uri));
    for (const panel of this.panels.values()) this.enqueue(panel, { jsonrpc: "2.0", method: FILES_CHANGED, params: { uris } });
    if (this.revalidateTimer) clearTimeout(this.revalidateTimer);
    this.revalidateTimer = setTimeout(() => this.revalidateOpenDocuments(), 1500);
  }
  /**
   * For a question asked right after files changed on disk (an agent's edit): send the pending
   * changes now instead of after the debounce; with `build`, when files changed lately, also wait
   * for the incremental build and the open files' recheck, so the problems are the new ones.
   */
  async settle(build) {
    const sleep2 = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    await this.primed;
    await sleep2(build ? 150 : 80);
    if (this.fileTimer) {
      clearTimeout(this.fileTimer);
      this.flushFileChanges();
    }
    if (!build || this.dead || Date.now() - this.filesFlushedAt > 6e4) return;
    await sleep2(Math.max(0, this.filesFlushedAt + 600 - Date.now()));
    await this.request("java/buildWorkspace", false, 12e4).catch(() => {
    });
    if (this.revalidateTimer) {
      clearTimeout(this.revalidateTimer);
      this.revalidateOpenDocuments();
    }
    const until = Date.now() + 8e3;
    await sleep2(300);
    while (Date.now() < until && Date.now() - this.diagnosticsAt < 700) await sleep2(100);
  }
  /** An empty edit makes JDT LS reconcile each open document against the changed files. */
  revalidateOpenDocuments() {
    this.revalidateTimer = null;
    if (this.dead) return;
    for (const [key2, { version }] of this.docs) {
      const uri = this.canonical.get(key2);
      if (!uri) continue;
      this.proc?.send({
        jsonrpc: "2.0",
        method: "textDocument/didChange",
        params: { textDocument: { uri, version }, contentChanges: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, text: "" }] }
      });
    }
  }
  // ---- workspace edits -----------------------------------------------------------------------
  /** True when every part of `edit` is a text edit of the tab's own file. */
  onlyEditsPrimary(panel, edit) {
    return fileOps(edit).every((op) => op.kind === "edit" && uriKey(op.uri) === panel.primary);
  }
  /**
   * Code actions that come with their edit (not resolved later) and reach other files: hold the
   * edit back and let Monaco resolve the action when it is chosen, so the hub applies it then.
   */
  stashWideActions(panel, actions) {
    for (const action of actions) {
      if (!action?.edit || this.onlyEditsPrimary(panel, action.edit)) continue;
      const id = `a${++this.stashSeq}`;
      this.stashed.set(id, { ...action });
      if (this.stashed.size > 300) this.stashed.delete(this.stashed.keys().next().value);
      delete action.edit;
      action.data = { ...typeof action.data === "object" ? action.data : {}, orcaJavaStash: id };
    }
  }
  /** Applies the parts of a rename / resolved code action that Monaco cannot, then answers the tab. */
  async answerWithEdit(panel, id, method, result) {
    const edit = method === "textDocument/rename" ? result : result?.edit;
    let answer2 = result;
    if (edit && !this.onlyEditsPrimary(panel, edit)) {
      try {
        const applied = await this.applyWorkspaceEdit(edit, panel);
        if (!applied.applied) throw new Error(applied.failureReason ?? t(M5.editNotApplied));
        const primaryUri = monacoForm(this.canonical.get(panel.primary) ?? panel.primary);
        const own2 = applied.keep.length ? { changes: { [primaryUri]: applied.keep } } : { changes: {} };
        answer2 = method === "textDocument/rename" ? own2 : { ...result, edit: own2 };
      } catch (error) {
        this.log(`[hub] ${method} edit failed: ${error.message}`);
        return this.enqueue(panel, { jsonrpc: "2.0", id, error: { code: -32803, message: t(M5.editFailed, error.message) } });
      }
    }
    this.enqueue(panel, { jsonrpc: "2.0", id, result: answer2 });
  }
  /**
   * Applies a WorkspaceEdit. Text edits of `asker`'s own file are returned for that tab to apply;
   * other open files are edited in the tab that owns them (they become unsaved changes, as in any
   * editor); closed files, created, renamed and deleted files are written to disk. The file watcher
   * then tells JDT LS.
   */
  async applyWorkspaceEdit(edit, asker) {
    const ops = fileOps(edit);
    const renamed = new Set(ops.flatMap((op) => op.kind === "rename" ? [uriKey(op.oldUri)] : []));
    const disk = /* @__PURE__ */ new Map();
    const inTabs = /* @__PURE__ */ new Map();
    const keep = [];
    const reopen = [];
    const fileOf = (uri) => fileURLToPath2(this.canonical.get(uriKey(uri)) ?? uri);
    const exists = (key2, file) => disk.has(key2) ? disk.get(key2).text !== null : existsSync11(file);
    const load = async (key2, file) => disk.has(key2) ? disk.get(key2).text : this.docs.get(key2)?.text ?? await readFile3(file, "utf8").catch(() => null);
    for (const op of ops) {
      if (op.kind === "edit") {
        const key2 = uriKey(op.uri);
        if (!renamed.has(key2) && !disk.has(key2)) {
          if (asker && key2 === asker.primary) {
            keep.push(...op.edits);
            continue;
          }
          if (this.holders.get(key2)?.length) {
            inTabs.set(key2, [...inTabs.get(key2) ?? [], ...op.edits]);
            continue;
          }
        }
        const file = fileOf(op.uri);
        const text = await load(key2, file);
        if (text === null) return { applied: false, keep, failureReason: t(M5.cannotRead, file) };
        disk.set(key2, { file, text: applyTextEdits(text, op.edits) });
      } else if (op.kind === "create") {
        const key2 = uriKey(op.uri);
        const file = fileOf(op.uri);
        if (exists(key2, file) && (op.ignoreIfExists || !op.overwrite)) continue;
        disk.set(key2, { file, text: "" });
        this.remember(pathToFileURL2(file).href);
        if (asker) reopen.push(file);
      } else if (op.kind === "rename") {
        const oldKey = uriKey(op.oldUri);
        const oldFile = fileOf(op.oldUri);
        const newKey = uriKey(op.newUri);
        const newFile = fileOf(op.newUri);
        if (exists(newKey, newFile) && (op.ignoreIfExists || !op.overwrite)) continue;
        const text = await load(oldKey, oldFile);
        if (text === null) return { applied: false, keep, failureReason: t(M5.cannotRead, oldFile) };
        disk.set(newKey, { file: newFile, text });
        disk.set(oldKey, { file: oldFile, text: null });
        this.remember(pathToFileURL2(newFile).href);
        if (this.holders.get(oldKey)?.length) reopen.push(newFile);
      } else {
        const key2 = uriKey(op.uri);
        const file = fileOf(op.uri);
        if (!exists(key2, file) && op.ignoreIfNotExists) continue;
        const directory = existsSync11(file) && statSync2(file).isDirectory();
        disk.set(key2, { file, text: null, recursive: directory && op.recursive });
      }
    }
    for (const { file, text, recursive } of disk.values()) {
      if (text === null) {
        await rm3(file, { force: true, recursive: !!recursive });
      } else {
        await mkdir4(path12.dirname(file), { recursive: true });
        await writeFile4(file, text, "utf8");
      }
    }
    for (const [key2, edits] of inTabs) {
      const owner = this.panels.get(this.holders.get(key2)[0]);
      if (owner) this.enqueue(owner, { jsonrpc: "2.0", method: APPLY_EDITS, params: { uri: monacoForm(this.canonical.get(key2) ?? key2), edits } });
    }
    for (const file of reopen) this.onOpenFile(file);
    const written = [...disk.values()].map((d) => path12.basename(d.file) + (d.text === null ? " (deleted)" : ""));
    this.log(`[hub] workspace edit: ${keep.length} edit(s) in the asking tab, ${inTabs.size} open file(s), on disk: ${written.join(", ") || "none"}`);
    return { applied: true, keep: asker && renamed.has(asker.primary) ? [] : keep };
  }
  // ---- server -> frame ------------------------------------------------------------------------
  fromServer(message) {
    const hasId = message.id !== void 0 && message.id !== null;
    if (hasId && message.method === void 0) {
      const origin = this.pending.get(message.id);
      if (!origin) return;
      this.pending.delete(message.id);
      if (origin.resolve) return origin.resolve(message);
      if (origin.method === "initialize" && origin.panel === null) {
        return this.finishInit(message.result, message.error ?? null);
      }
      const panel = this.panels.get(origin.panel);
      this.trace(`<- ${origin.method} ${message.error ? "ERROR " + JSON.stringify(message.error).slice(0, 300) : JSON.stringify(message.result ?? null).length + " bytes"}${origin.method === "textDocument/codeAction" && Array.isArray(message.result) ? " " + JSON.stringify(message.result.map((a) => [a.title, a.kind, !!a.edit, a.command?.command ?? null])).slice(0, 1200) : ""}`);
      if (!panel) return;
      if (!message.error && message.result && (origin.method === "textDocument/rename" || origin.method === "codeAction/resolve")) {
        return void this.answerWithEdit(panel, origin.id, origin.method, message.result);
      }
      if (!message.error && origin.method === "textDocument/codeAction" && Array.isArray(message.result)) this.stashWideActions(panel, message.result);
      if (!message.error && origin.method === "textDocument/documentSymbol") this.withLombok(origin.uri, message.result);
      this.enqueue(panel, { ...message, id: origin.id });
      return;
    }
    if (hasId) return this.onServerRequest(message);
    this.onServerNotification(message);
  }
  reply(id, result) {
    this.proc?.send({ jsonrpc: "2.0", id, result });
  }
  onServerRequest(message) {
    switch (message.method) {
      case "workspace/configuration":
        return this.reply(message.id, (message.params?.items ?? []).map((item) => settingAt(this.settings, item.section)));
      case "workspace/applyEdit":
        return void this.applyWorkspaceEdit(message.params?.edit, null).then(
          (result) => this.reply(message.id, { applied: result.applied, ...result.failureReason ? { failureReason: result.failureReason } : {} }),
          (error) => this.reply(message.id, { applied: false, failureReason: String(error?.message ?? error) })
        );
      case "window/showMessageRequest":
        this.log(`[jdtls] ${message.params?.message ?? ""}`);
        return this.reply(message.id, null);
      default:
        return this.reply(message.id, null);
    }
  }
  onServerNotification(message) {
    const params = message.params ?? {};
    switch (message.method) {
      case "textDocument/publishDiagnostics": {
        const key2 = uriKey(String(params.uri ?? ""));
        this.lastDiagnostics.set(key2, message);
        this.diagnosticsAt = Date.now();
        this.trace(`<- diagnostics ${params.uri} (${params.diagnostics?.length ?? 0}) open=${[...this.panels.values()].some((p) => p.uris.has(key2))}`);
        for (const panel of this.panels.values()) if (panel.uris.has(key2)) this.enqueue(panel, message);
        if (this.problemsTimer) clearTimeout(this.problemsTimer);
        this.problemsTimer = setTimeout(() => {
          this.problemsTimer = null;
          this.broadcast({ jsonrpc: "2.0", method: PROBLEMS, params: this.problemTotals() });
        }, 400);
        return;
      }
      case "language/status": {
        const type = String(params.type ?? "");
        if (type === "ServiceReady" || type === "Started") {
          this.everReady = true;
          return this.setStatus({ text: t(M5.ready, this.label), state: "ready" });
        }
        if (type === "Error") return this.setStatus({ text: String(params.message ?? t(M5.serverError)), state: "error" });
        if (type === "Starting" && this.status.state !== "ready") return this.setStatus({ text: String(params.message ?? t(M5.startingShort)), state: "starting" });
        return;
      }
      case "language/progressReport": {
        const settled = this.everReady ? "ready" : "importing";
        if (params.complete) return this.setStatus({ text: this.everReady ? t(M5.ready, this.label) : this.status.text, state: settled });
        const percent = params.totalWork ? ` ${Math.round(100 * (params.workDone ?? 0) / params.totalWork)}%` : "";
        return this.setStatus({ text: `${this.everReady ? `${this.label} \xB7 ` : ""}${params.task ?? t(M5.working)}${percent}`, state: settled });
      }
      case "window/showMessage":
      case "window/logMessage":
        if (params.type === 1) this.log(`[jdtls] ${String(params.message ?? "").slice(0, 800)}`);
        return;
      default:
        return;
    }
  }
  /** A message of the worker's own (a JDK download) in every tab's status bar; `null` puts the server's state back. */
  notice(text, error = false) {
    if (text !== null) return this.setStatus({ text, state: error ? "error" : this.everReady ? "ready" : this.status.state });
    if (this.everReady) this.setStatus({ text: t(M5.ready, this.label), state: "ready" });
  }
  setStatus(status) {
    if (status.text === this.status.text && status.state === this.status.state) return;
    this.status = status;
    for (const panel of this.panels.values()) this.enqueueStatus(panel);
    if (status.state === "ready") this.flushReady();
    this.onStatus();
  }
  enqueueStatus(panel) {
    panel.queue = panel.queue.filter((message) => message.method !== STATUS);
    this.enqueue(panel, { jsonrpc: "2.0", method: STATUS, params: this.status });
  }
  enqueue(panel, message) {
    const toClient = (uri) => this.clientUri(uri);
    this.rewriteUris(message.params, toClient, true);
    this.rewriteUris(message.result, toClient, true);
    panel.queue.push(message);
    if (panel.waiter) {
      const waiter = panel.waiter;
      panel.waiter = null;
      waiter(panel.queue.splice(0));
    }
  }
  clientUri(uri) {
    if (!this.canonical.has(uriKey(uri))) this.canonical.set(uriKey(uri), uri);
    return monacoForm(this.canonical.get(uriKey(uri)) ?? uri);
  }
  /**
   * A request a tab makes outside its LSP client (symbol search, call / type hierarchy, client commands),
   * with URIs translated both ways like the client's own traffic.
   */
  async query(method, params, timeoutMs = 2e4) {
    const result = await this.request(method, params, timeoutMs);
    this.rewriteUris(result, (uri) => this.clientUri(uri), true);
    if (method === "textDocument/documentSymbol") await this.withLombok(params?.textDocument?.uri, result);
    return result;
  }
  /** Adds the members Lombok generates to a file's outline: an open tab's text, else the file on disk (src/worker/lombokOutline.ts). */
  async withLombok(uri, symbols) {
    if (typeof uri !== "string" || !Array.isArray(symbols) || !symbols.length || !("selectionRange" in symbols[0])) return;
    const text = this.docs.get(uriKey(uri))?.text ?? (uri.startsWith("file:") ? await Promise.resolve().then(() => readFile3(fileURLToPath2(uri), "utf8")).catch(() => null) : null);
    if (!text) return;
    try {
      addLombokMembers(symbols, text);
    } catch (error) {
      this.log(`[hub] lombok outline: ${error.message}`);
    }
  }
  /** Long-poll: resolves as soon as the tab has messages, or empty after POLL_HOLD_MS. */
  poll(panelId, signal) {
    const panel = this.panels.get(panelId);
    if (!panel) return Promise.resolve({ messages: [], detached: true });
    if (panel.closeTimer) clearTimeout(panel.closeTimer);
    panel.closeTimer = null;
    const settle2 = (resolve, messages2) => {
      if (this.panels.get(panelId) === panel) panel.closeTimer = setTimeout(() => this.detach(panelId), CLOSE_GRACE_MS);
      resolve(this.closed ? { messages: messages2, detached: true } : { messages: messages2 });
    };
    if (panel.queue.length) return new Promise((resolve) => settle2(resolve, panel.queue.splice(0)));
    return new Promise((resolve) => {
      const done = (messages2) => {
        clearTimeout(timer);
        settle2(resolve, messages2);
      };
      const timer = setTimeout(() => {
        if (panel.waiter === done) panel.waiter = null;
        settle2(resolve, []);
      }, POLL_HOLD_MS);
      panel.waiter = done;
      signal.addEventListener(
        "abort",
        () => {
          if (panel.waiter === done) {
            panel.waiter = null;
            done([]);
          }
        },
        { once: true }
      );
    });
  }
  /** A request of the hub's own to the server (not on behalf of a tab's client). */
  request(method, params, timeoutMs = 2e4) {
    return new Promise((resolve, reject) => {
      if (this.dead) return reject(new Error(t(M5.stopped)));
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(t(M5.timedOut, method)));
      }, timeoutMs);
      this.pending.set(id, {
        panel: null,
        id: null,
        method,
        resolve: (message) => {
          clearTimeout(timer);
          if (message.error) reject(new Error(message.error.message));
          else resolve(message.result);
        }
      });
      this.toServer({ jsonrpc: "2.0", id, method, params });
    });
  }
  /**
   * A request a tab makes for one of JDT LS's client commands, whose result (or its
   * `editField`) is a WorkspaceEdit: apply it, and return the asking tab's own part plus the rest.
   */
  async requestEdit(panelId, method, params, editField) {
    const panel = this.panels.get(panelId);
    if (!panel) throw new Error(t(M5.notAttached));
    const result = await this.request(method, params);
    const edit = editField ? result?.[editField] : result;
    let keep = [];
    if (edit) {
      const applied = await this.applyWorkspaceEdit(edit, panel);
      if (!applied.applied) throw new Error(applied.failureReason ?? t(M5.editNotApplied));
      keep = applied.keep;
    }
    const rest = editField && result && typeof result === "object" ? { ...result, [editField]: null } : null;
    return { keep, rest };
  }
  /** Source of a library class (`jdt://contents/...`): attached sources, or Fernflower's decompilation. */
  async classFileContents(uri) {
    const text = await this.request("java/classFileContents", { uri: this.canonical.get(uriKey(uri)) ?? uri });
    return typeof text === "string" ? text : null;
  }
  /** A notification to JDT LS (no answer). */
  notifyServer(method, params) {
    this.toServer({ jsonrpc: "2.0", method, params });
  }
  /** Development: run a JDT LS command (`orca plugin dev request . debugExecute`). */
  executeCommand(command, args) {
    const id = this.nextId++;
    this.pending.set(id, { panel: null, id: null, method: "workspace/executeCommand" });
    this.toServer({ jsonrpc: "2.0", id, method: "workspace/executeCommand", params: { command, arguments: args } });
  }
  /**
   * Stops the server and tells every tab to attach again (each reloads and lands on whatever hub
   * now serves its project). Resolves once the JDT LS process is gone, so its workspace folder
   * can be deleted.
   */
  async close() {
    if (!this.closed) this.onDispose();
    this.closed = true;
    const panels = [...this.panels.values()];
    this.panels.clear();
    for (const panel of panels) {
      if (panel.closeTimer) clearTimeout(panel.closeTimer);
      const waiter = panel.waiter;
      panel.waiter = null;
      waiter?.([]);
    }
    this.dispose();
    if (this.exited) await this.exited;
  }
  dispose() {
    if (!this.closed) this.onDispose();
    this.closed = true;
    this.watcher?.close();
    if (this.problemsTimer) clearTimeout(this.problemsTimer);
    if (this.revalidateTimer) clearTimeout(this.revalidateTimer);
    if (this.fileTimer) clearTimeout(this.fileTimer);
    if (this.settingsTimer) clearTimeout(this.settingsTimer);
    if (this.dead || !this.proc) {
      this.dead = true;
      this.flushReady();
      return;
    }
    this.flushReady();
    const proc = this.proc;
    const id = this.nextId++;
    this.pending.set(id, { panel: null, id: null, method: "shutdown" });
    proc.send({ jsonrpc: "2.0", id, method: "shutdown", params: null });
    setTimeout(() => proc.send({ jsonrpc: "2.0", method: "exit" }), 1e3).unref?.();
    setTimeout(() => proc.kill(), 4e3).unref?.();
  }
};
var DEFAULT_CLIENT_CAPABILITIES = {
  textDocument: {
    synchronization: { didSave: true },
    hover: { contentFormat: ["markdown", "plaintext"] },
    definition: { linkSupport: true },
    typeDefinition: { linkSupport: true },
    implementation: { linkSupport: true },
    references: {},
    documentSymbol: { hierarchicalDocumentSymbolSupport: true },
    publishDiagnostics: { relatedInformation: true, tagSupport: { valueSet: [1, 2] } },
    callHierarchy: {},
    typeHierarchy: {}
  },
  workspace: { symbol: {} }
};
function withoutDynamicRegistration(value) {
  if (Array.isArray(value)) return value.map(withoutDynamicRegistration);
  if (!value || typeof value !== "object") return value;
  const copy = {};
  for (const [key2, item] of Object.entries(value)) copy[key2] = key2 === "dynamicRegistration" ? false : withoutDynamicRegistration(item);
  return copy;
}

// src/worker/main.ts
import { createHash as createHash3 } from "node:crypto";

// src/worker/projectTree.ts
import { readdirSync as readdirSync5 } from "node:fs";
import path13 from "node:path";
var javaLevel = (version) => {
  const m = /^(?:1\.)?(\d+)/.exec(version ?? "");
  return m ? Number(m[1]) : void 0;
};
function libraryOf(file, test = false) {
  const parts = file.replace(/\\/g, "/").split("/");
  const base = parts[parts.length - 1];
  const repo = parts.lastIndexOf("repository");
  if (repo >= 0 && parts.length - repo >= 5) {
    const version = parts[parts.length - 2];
    const artifact = parts[parts.length - 3];
    if (base.startsWith(`${artifact}-${version}`)) return { file, name: artifact, group: parts.slice(repo + 1, parts.length - 3).join("."), version, test };
  }
  const files = parts.lastIndexOf("files-2.1");
  if (files >= 0 && parts.length - files === 6) return { file, name: parts[files + 2], group: parts[files + 1], version: parts[files + 3], test };
  const m = /^(.+?)-(\d[\w.+-]*)\.jar$/i.exec(base);
  return m ? { file, name: m[1], version: m[2], test } : { file, name: base.replace(/\.jar$/i, ""), test };
}
function packagesIn(folder, budget) {
  const packages = [];
  const walk2 = (dir, name, depth) => {
    if (depth > 30 || budget.files <= 0) return;
    let entries;
    try {
      entries = readdirSync5(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const files = entries.filter((e) => e.isFile() && /\.java$/i.test(e.name)).map((e) => e.name).sort((a, b) => a.localeCompare(b));
    if (files.length) {
      const kept = files.slice(0, Math.max(0, budget.files));
      budget.files -= files.length;
      packages.push({ name: name || "(default package)", files: kept });
    }
    for (const e of entries.filter((e2) => e2.isDirectory() && !e2.name.startsWith(".")).sort((a, b) => a.name.localeCompare(b.name))) {
      walk2(path13.join(dir, e.name), name ? `${name}.${e.name}` : e.name, depth + 1);
    }
  };
  walk2(folder, "", 0);
  return packages;
}
var isTestFolder = (folder) => /(^|[\\/])(test|tests|testFixtures|integrationTest|it)([\\/]|$)/i.test(folder);
function librariesOf(runtime, test) {
  const jars = (list) => list.filter((f) => /\.jar$/i.test(f));
  const main = new Set(jars(runtime).map((f) => f.toLowerCase()));
  const all = [...new Map([...jars(runtime), ...jars(test)].map((f) => [f.toLowerCase(), f])).values()];
  return all.map((f) => libraryOf(f, !main.has(f.toLowerCase()))).sort((a, b) => Number(a.test) - Number(b.test) || a.name.localeCompare(b.name));
}
var FRAMEWORKS = [
  { name: "Spring Boot", group: "org.springframework.boot", artifact: /^spring-boot$/ },
  { name: "Spring Framework", group: "org.springframework", artifact: /^spring-core$/ },
  { name: "Quarkus", group: "io.quarkus", artifact: /^quarkus-core$/ },
  { name: "Micronaut", group: "io.micronaut", artifact: /^micronaut-core$/ },
  { name: "Jakarta EE", group: "jakarta.platform", artifact: /^jakarta\.jakartaee-(web-)?api$/ },
  { name: "Hibernate ORM", group: "org.hibernate.orm", artifact: /^hibernate-core$/ },
  { name: "Hibernate ORM", group: "org.hibernate", artifact: /^hibernate-core$/ },
  { name: "MyBatis", group: "org.mybatis", artifact: /^mybatis$/ },
  { name: "Jackson", group: "com.fasterxml.jackson.core", artifact: /^jackson-databind$/ },
  { name: "Lombok", group: "org.projectlombok", artifact: /^lombok$/ },
  { name: "MapStruct", group: "org.mapstruct", artifact: /^mapstruct$/ },
  { name: "JUnit 5+", group: "org.junit.jupiter", artifact: /^junit-jupiter-api$/ },
  { name: "JUnit 4", group: "junit", artifact: /^junit$/ },
  { name: "TestNG", group: "org.testng", artifact: /^testng$/ },
  { name: "Mockito", group: "org.mockito", artifact: /^mockito-core$/ },
  { name: "AssertJ", group: "org.assertj", artifact: /^assertj-core$/ },
  { name: "Testcontainers", group: "org.testcontainers", artifact: /^testcontainers$/ },
  { name: "SLF4J", group: "org.slf4j", artifact: /^slf4j-api$/ },
  { name: "Logback", group: "ch.qos.logback", artifact: /^logback-classic$/ },
  { name: "Log4j 2", group: "org.apache.logging.log4j", artifact: /^log4j-core$/ },
  { name: "Kotlin", group: "org.jetbrains.kotlin", artifact: /^kotlin-stdlib$/ }
];
function frameworksOf(libraries) {
  const found = /* @__PURE__ */ new Map();
  for (const f of FRAMEWORKS) {
    if (found.has(f.name)) continue;
    const lib = libraries.find((l) => f.artifact.test(l.name) && (!l.group || !f.group || l.group === f.group));
    if (lib) found.set(f.name, `${f.name}${lib.version ? ` ${lib.version}` : ""}${lib.test ? " (test)" : ""}`);
  }
  return [...found.values()];
}
function whyGoals(tool, library) {
  if (tool === "maven") return `dependency:tree -Dverbose -Dincludes=${library.group ? `${library.group}:` : ""}${library.name}`;
  return `dependencyInsight --dependency ${library.group ? `${library.group}:` : ""}${library.name}`;
}

// src/worker/buildTool.ts
import { existsSync as existsSync12, readFileSync as readFileSync4 } from "node:fs";
import path14 from "node:path";
var M6 = messages({
  mvnCleanInstall: { en: "Clean, build and install to the local repository", zh: "\u6E05\u9664\u5F8C\u5EFA\u7F6E\u4E26\u5B89\u88DD\u5230\u672C\u6A5F\u5132\u5B58\u5EAB" },
  mvnCleanPackage: { en: "Clean and package", zh: "\u6E05\u9664\u5F8C\u6253\u5305" },
  compile: { en: "Compile", zh: "\u7DE8\u8B6F" },
  test: { en: "Run the tests", zh: "\u57F7\u884C\u6E2C\u8A66" },
  mvnVerify: { en: "Run the tests and integration tests", zh: "\u57F7\u884C\u6E2C\u8A66\u548C\u6574\u5408\u6E2C\u8A66" },
  mvnClean: { en: "Delete target", zh: "\u6E05\u9664 target" },
  mvnInstallSkipTests: { en: "Build and install, skipping tests", zh: "\u5EFA\u7F6E\u4E26\u5B89\u88DD\uFF0C\u7565\u904E\u6E2C\u8A66" },
  dependencyTree: { en: "Show the dependency tree", zh: "\u986F\u793A\u76F8\u4F9D\u6A39" },
  mvnDependencyUpdates: { en: "Check for newer versions of dependencies", zh: "\u6AA2\u67E5\u76F8\u4F9D\u5957\u4EF6\u7684\u65B0\u7248\u672C" },
  springBootRun: { en: "Start the Spring Boot application", zh: "\u555F\u52D5 Spring Boot \u61C9\u7528\u7A0B\u5F0F" },
  quarkusDev: { en: "Start Quarkus in dev mode", zh: "\u4EE5\u958B\u767C\u6A21\u5F0F\u555F\u52D5 Quarkus" },
  gradleBuild: { en: "Build and run the tests", zh: "\u5EFA\u7F6E\u4E26\u57F7\u884C\u6E2C\u8A66" },
  gradleCleanBuild: { en: "Clean and build", zh: "\u6E05\u9664\u5F8C\u5EFA\u7F6E" },
  gradleAssemble: { en: "Package only, without running tests", zh: "\u53EA\u6253\u5305\uFF0C\u4E0D\u8DD1\u6E2C\u8A66" },
  gradleCheck: { en: "Run all checks", zh: "\u57F7\u884C\u6240\u6709\u6AA2\u67E5" },
  gradleClean: { en: "Delete build", zh: "\u6E05\u9664 build" },
  gradleTasks: { en: "List all tasks", zh: "\u5217\u51FA\u6240\u6709 task" },
  gradleRun: { en: "Run the application (application plugin)", zh: "\u57F7\u884C\u61C9\u7528\u7A0B\u5F0F\uFF08application plugin\uFF09" }
});
var GRADLE_FILES = ["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"];
function readText(file) {
  try {
    return readFileSync4(file, "utf8");
  } catch {
    return "";
  }
}
function wrapperDir(dir, names, stop) {
  let current2 = dir;
  for (let i = 0; i < 8; i++) {
    if (names.some((name) => existsSync12(path14.join(current2, name)))) return current2;
    const parent = path14.dirname(current2);
    if (parent === current2 || path14.relative(stop, parent).startsWith("..")) return null;
    current2 = parent;
  }
  return null;
}
var SAFE_MODULE = /^[\w.:/-]{1,200}$/;
function mavenModules(root, depth = 3) {
  const pom = readText(path14.join(root, "pom.xml")).replace(/<!--[\s\S]*?-->/g, "");
  const found = [];
  for (const m of pom.matchAll(/<module>\s*([^<]+?)\s*<\/module>/g)) {
    const module = m[1].split("\\").join("/").replace(/\/pom\.xml$/, "").replace(/\/$/, "");
    if (!module || found.includes(module) || !SAFE_MODULE.test(module)) continue;
    found.push(module);
    if (depth > 1) for (const inner of mavenModules(path14.join(root, module), depth - 1)) found.push(`${module}/${inner}`);
  }
  return [...new Set(found)];
}
function gradleModules(root) {
  const settings = (readText(path14.join(root, "settings.gradle")) + "\n" + readText(path14.join(root, "settings.gradle.kts"))).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const found = [];
  for (const m of settings.matchAll(/\binclude\s*\(?([^\n)]*)/g)) {
    for (const q of m[1].matchAll(/["']([^"']+)["']/g)) {
      const id = q[1].startsWith(":") ? q[1] : `:${q[1]}`;
      if (!found.includes(id) && SAFE_MODULE.test(id)) found.push(id);
    }
  }
  return found;
}
function moduleGoals(tool, goals, module) {
  const words = goals.trim().split(/\s+/);
  if (tool === "maven") return `${words.join(" ")} -pl ${module} -am`;
  return words.map((w) => w.startsWith("-") || w.startsWith(":") ? w : `${module}:${w}`).join(" ");
}
function detectBuild(root) {
  if (existsSync12(path14.join(root, "pom.xml"))) {
    const pom = readText(path14.join(root, "pom.xml"));
    const goals = [
      { goals: "clean install", description: t(M6.mvnCleanInstall) },
      { goals: "clean package", description: t(M6.mvnCleanPackage) },
      { goals: "compile", description: t(M6.compile) },
      { goals: "test", description: t(M6.test) },
      { goals: "verify", description: t(M6.mvnVerify) },
      { goals: "clean", description: t(M6.mvnClean) },
      { goals: "clean install -DskipTests", description: t(M6.mvnInstallSkipTests) },
      { goals: "dependency:tree", description: t(M6.dependencyTree) },
      { goals: "versions:display-dependency-updates", description: t(M6.mvnDependencyUpdates) }
    ];
    if (pom.includes("spring-boot-maven-plugin")) goals.unshift({ goals: "spring-boot:run", description: t(M6.springBootRun) });
    if (pom.includes("quarkus-maven-plugin")) goals.unshift({ goals: "quarkus:dev", description: t(M6.quarkusDev) });
    return { tool: "maven", wrapper: wrapperDir(root, ["mvnw", "mvnw.cmd"], path14.parse(root).root) !== null, dir: root, goals, modules: mavenModules(root) };
  }
  if (GRADLE_FILES.some((name) => existsSync12(path14.join(root, name)))) {
    const script = readText(path14.join(root, "build.gradle")) + readText(path14.join(root, "build.gradle.kts"));
    const goals = [
      { goals: "build", description: t(M6.gradleBuild) },
      { goals: "clean build", description: t(M6.gradleCleanBuild) },
      { goals: "assemble", description: t(M6.gradleAssemble) },
      { goals: "test", description: t(M6.test) },
      { goals: "check", description: t(M6.gradleCheck) },
      { goals: "clean", description: t(M6.gradleClean) },
      { goals: "dependencies", description: t(M6.dependencyTree) },
      { goals: "tasks --all", description: t(M6.gradleTasks) }
    ];
    if (script.includes("org.springframework.boot")) goals.unshift({ goals: "bootRun", description: t(M6.springBootRun) });
    if (/\bapplication\b/.test(script)) goals.unshift({ goals: "run", description: t(M6.gradleRun) });
    return { tool: "gradle", wrapper: wrapperDir(root, ["gradlew", "gradlew.bat"], path14.parse(root).root) !== null, dir: root, goals, modules: gradleModules(root) };
  }
  return null;
}
function quote(text) {
  if (/^[\w.:\\/@=+-]+$/.test(text)) return text;
  if (/["`$%!^]/.test(text) || /[^\x20-\x7e]/.test(text)) throw new Error(`A folder name the terminal could misread: ${text}`);
  return `"${text}"`;
}
function buildCommand(info, goals, cwd, platform = process.platform) {
  const win = platform === "win32";
  const p = win ? path14.win32 : path14.posix;
  const wrapperNames = info.tool === "maven" ? win ? ["mvnw.cmd"] : ["mvnw"] : win ? ["gradlew.bat"] : ["gradlew"];
  const holder = wrapperDir(info.dir, wrapperNames, cwd);
  let program = info.tool === "maven" ? "mvn" : "gradle";
  if (holder) {
    const relative = p.relative(cwd, p.join(holder, wrapperNames[0]));
    if (!relative.startsWith("..") && !p.isAbsolute(relative) && /^[\w.\\/-]+$/.test(relative)) program = `.${p.sep}${relative}`;
  }
  const here = p.relative(cwd, info.dir);
  const target = here === "" ? [] : info.tool === "maven" ? ["-f", quote(p.join(here, "pom.xml"))] : ["-p", quote(here)];
  return [program, ...target, win ? powershellSafe(goals.trim()) : goals.trim()].join(" ");
}
function powershellSafe(goals) {
  return goals.split(/\s+/).map((arg) => arg.startsWith("-") && arg.includes(".") && !arg.includes('"') ? `"${arg}"` : arg).join(" ");
}
function validGoals(goals) {
  const text = goals.trim();
  return text.length > 0 && text.length <= 500 && !/[\r\n;&|<>`$(){}]/.test(text) && !/[^\x20-\x7e]/.test(text);
}

// src/worker/main.ts
import { existsSync as existsSync17, mkdirSync as mkdirSync6, readFileSync as readFileSync12, realpathSync as realpathSync3, rmSync as rmSync2, writeFileSync as writeFileSync5 } from "node:fs";

// src/worker/runner.ts
import { existsSync as existsSync13, mkdirSync as mkdirSync3, mkdtempSync, readFileSync as readFileSync5, rmSync, writeFileSync as writeFileSync2 } from "node:fs";
import os6 from "node:os";
import net2 from "node:net";
import path15 from "node:path";
import { fileURLToPath as fileURLToPath3, pathToFileURL as pathToFileURL3 } from "node:url";

// src/worker/dap.ts
import net from "node:net";
var M7 = messages({
  sessionEnded: { en: "The debug session ended", zh: "\u5075\u932F\u5DE5\u4F5C\u968E\u6BB5\u5DF2\u7D50\u675F" },
  timedOut: { en: "{0} timed out", zh: "{0} \u903E\u6642" },
  failed: { en: "{0} failed", zh: "{0} \u5931\u6557" }
});
var DapClient = class {
  constructor(port, log) {
    this.port = port;
    this.log = log;
  }
  port;
  log;
  socket = null;
  buffer = Buffer.alloc(0);
  seq = 1;
  pending = /* @__PURE__ */ new Map();
  closed = false;
  onEvent = () => {
  };
  /** Requests from the adapter (`runInTerminal`...); the answer is the response body. */
  onRequest = () => {
    throw new Error("not supported");
  };
  onClose = () => {
  };
  connect() {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: "127.0.0.1", port: this.port });
      this.socket = socket;
      socket.once("connect", resolve);
      socket.once("error", reject);
      socket.on("data", (chunk) => this.read(typeof chunk === "string" ? Buffer.from(chunk) : chunk));
      socket.on("error", (error) => this.log(`[dap] ${error.message}`));
      socket.on("close", () => this.finish());
    });
  }
  finish() {
    if (this.closed) return;
    this.closed = true;
    for (const [, waiting] of this.pending) {
      clearTimeout(waiting.timer);
      waiting.reject(new Error(t(M7.sessionEnded)));
    }
    this.pending.clear();
    this.onClose();
  }
  read(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (; ; ) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const length = Number(/Content-Length:\s*(\d+)/i.exec(this.buffer.subarray(0, headerEnd).toString("ascii"))?.[1]);
      if (!Number.isFinite(length)) {
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }
      const end = headerEnd + 4 + length;
      if (this.buffer.length < end) return;
      const text = this.buffer.subarray(headerEnd + 4, end).toString("utf8");
      this.buffer = this.buffer.subarray(end);
      let message;
      try {
        message = JSON.parse(text);
      } catch {
        continue;
      }
      this.dispatch(message);
    }
  }
  dispatch(message) {
    if (message.type === "response") {
      const waiting = this.pending.get(message.request_seq);
      if (!waiting) return;
      this.pending.delete(message.request_seq);
      clearTimeout(waiting.timer);
      if (message.success) waiting.resolve(message.body ?? {});
      else waiting.reject(new Error(String(message.body?.error?.format ?? message.message ?? t(M7.failed, message.command))));
    } else if (message.type === "event") {
      try {
        this.onEvent(String(message.event), message.body ?? {});
      } catch (error) {
        this.log(`[dap] event ${message.event}: ${error.message}`);
      }
    } else if (message.type === "request") {
      void Promise.resolve().then(() => this.onRequest(String(message.command), message.arguments ?? {})).then(
        (body) => this.write({ type: "response", request_seq: message.seq, command: message.command, success: true, body: body ?? {} }),
        (error) => this.write({ type: "response", request_seq: message.seq, command: message.command, success: false, message: String(error?.message ?? error) })
      );
    }
  }
  write(message) {
    if (this.closed || !this.socket) return;
    const body = Buffer.from(JSON.stringify({ seq: this.seq++, ...message }), "utf8");
    this.socket.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r
\r
`, "ascii"), body]));
  }
  request(command, args = {}, timeoutMs = 3e4) {
    return new Promise((resolve, reject) => {
      if (this.closed || !this.socket) return reject(new Error(t(M7.sessionEnded)));
      const seq = this.seq;
      const timer = setTimeout(() => {
        this.pending.delete(seq);
        reject(new Error(t(M7.timedOut, command)));
      }, timeoutMs);
      this.pending.set(seq, { resolve, reject, timer });
      this.write({ type: "request", command, arguments: args });
    });
  }
  get ended() {
    return this.closed;
  }
  close() {
    this.socket?.destroy();
    this.finish();
  }
};

// src/worker/junit.ts
var M8 = messages({
  endedDuringTest: { en: "The test process ended while this test was running", zh: "\u6E2C\u8A66\u7A0B\u5F0F\u5728\u9019\u500B\u6E2C\u8A66\u57F7\u884C\u4E2D\u7D50\u675F\u4E86" }
});
var IGNORED = "@Ignore: ";
var ASSUMPTION = "@AssumptionFailure: ";
function fields(text) {
  const out = [];
  let current2 = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\" && i + 1 < text.length) current2 += text[++i];
    else if (c === ",") {
      out.push(current2);
      current2 = "";
    } else current2 += c;
  }
  out.push(current2);
  return out;
}
var JUnitResults = class {
  nodes = /* @__PURE__ */ new Map();
  order = [];
  pending = "";
  collecting = null;
  collected = [];
  current = null;
  started = /* @__PURE__ */ new Map();
  runtimeMs = null;
  finished = false;
  onChange = () => {
  };
  /** After the run is over and every result is in. */
  onEnd = () => {
  };
  /** Raw socket text; lines may arrive split across chunks. */
  feed(text) {
    this.pending += text;
    const lines2 = this.pending.split(/\r?\n/);
    this.pending = lines2.pop() ?? "";
    for (const line of lines2) this.line(line);
    this.onChange();
  }
  /** The runner's connection closed. */
  end() {
    if (this.pending) this.line(this.pending);
    this.pending = "";
    this.finished = true;
    for (const node of this.nodes.values()) {
      if (node.state === "running") {
        node.state = "errored";
        node.message ??= t(M8.endedDuringTest);
      }
    }
    this.onChange();
    this.onEnd();
  }
  node(idAndName) {
    const comma = idAndName.indexOf(",");
    const id = (comma < 0 ? idAndName : idAndName.slice(0, comma)).trim();
    let name = comma < 0 ? "" : idAndName.slice(comma + 1).trim();
    for (const prefix of [IGNORED, ASSUMPTION]) if (name.startsWith(prefix)) name = name.slice(prefix.length);
    let node = this.nodes.get(id);
    if (!node) {
      node = this.add(id, name, false, null, name);
    }
    return node;
  }
  add(id, name, suite, parent, display) {
    const m = /^(.*?)\((.+)\)$/.exec(name);
    const node = { id, name, display: display || name, suite, parent, state: "pending", ...suite ? { className: name } : m ? { method: m[1], className: m[2] } : {} };
    this.nodes.set(id, node);
    this.order.push(id);
    return node;
  }
  line(line) {
    if (this.collecting) {
      const closing = this.collecting === "trace" ? "%TRACEE" : this.collecting === "expected" ? "%EXPECTE" : "%ACTUALE";
      if (line.startsWith(closing)) {
        const text = this.collected.join("\n");
        if (this.current) {
          if (this.collecting === "trace") {
            this.current.trace = text;
            this.current.message ??= text.split("\n")[0]?.trim();
          } else this.current[this.collecting] = text;
        }
        this.collecting = null;
        this.collected = [];
      } else this.collected.push(line);
      return;
    }
    if (line.startsWith("%TSTTREE")) {
      const [id, name, isSuite, , , parent, display] = fields(line.slice("%TSTTREE".length));
      if (id && !this.nodes.has(id.trim())) this.add(id.trim(), name ?? "", isSuite === "true", parent && parent !== "-1" ? parent : null, display ?? "");
    } else if (line.startsWith("%TESTS")) {
      const rest = line.slice("%TESTS".length);
      const node = this.node(rest);
      this.current = node;
      this.started.set(node.id, Date.now());
      node.state = rest.includes(IGNORED) ? "skipped" : "running";
    } else if (line.startsWith("%TESTE")) {
      const node = this.node(line.slice("%TESTE".length));
      const start = this.started.get(node.id);
      if (start !== void 0) node.durationMs = Date.now() - start;
      if (node.state === "running") node.state = "passed";
    } else if (line.startsWith("%FAILED") || line.startsWith("%ERROR")) {
      const failed = line.startsWith("%FAILED");
      const rest = line.slice(failed ? "%FAILED".length : "%ERROR".length);
      const node = this.node(rest);
      this.current = node;
      node.state = rest.includes(ASSUMPTION) ? "skipped" : failed ? "failed" : "errored";
    } else if (line.startsWith("%TRACES")) this.collecting = "trace";
    else if (line.startsWith("%EXPECTS")) this.collecting = "expected";
    else if (line.startsWith("%ACTUALS")) this.collecting = "actual";
    else if (line.startsWith("%RUNTIME")) this.runtimeMs = Number(line.slice("%RUNTIME".length).trim()) || null;
  }
  /** Tests only (suites are containers). */
  summary() {
    let total = 0;
    let passed = 0;
    let failed = 0;
    let skipped = 0;
    for (const node of this.nodes.values()) {
      if (node.suite) continue;
      total++;
      if (node.state === "passed") passed++;
      else if (node.state === "failed" || node.state === "errored") failed++;
      else if (node.state === "skipped") skipped++;
    }
    return { total, passed, failed, skipped, running: !this.finished, durationMs: this.runtimeMs };
  }
  list() {
    return this.order.map((id) => this.nodes.get(id));
  }
};

// src/worker/runner.ts
var M9 = messages({
  bundlesMissing: {
    en: "Run and debug support is not loaded (see \u201CJava: Show Runtime Info\u201D; the download may have failed, or automatic download is off)",
    zh: "\u57F7\u884C\u8207\u5075\u932F\u5143\u4EF6\u9084\u6C92\u8F09\u5165\uFF08\u770B\u300CJava: Show Runtime Info\u300D\uFF1B\u53EF\u80FD\u662F\u4E0B\u8F09\u5931\u6557\u6216\u81EA\u52D5\u4E0B\u8F09\u5DF2\u95DC\u9589\uFF09"
  },
  noMain: { en: "No main method found in the project", zh: "\u5C08\u6848\u88E1\u627E\u4E0D\u5230 main \u65B9\u6CD5" },
  chooseMain: { en: "Choose the class to run", zh: "\u9078\u64C7\u8981\u57F7\u884C\u7684\u985E\u5225" },
  buildErrors: { en: "The project has compile errors", zh: "\u5C08\u6848\u6709\u7DE8\u8B6F\u932F\u8AA4" },
  noTests: { en: "No tests to run", zh: "\u6C92\u6709\u53EF\u4EE5\u57F7\u884C\u7684\u6E2C\u8A66" },
  testCount: { en: "{0} tests", zh: "{0} \u500B\u6E2C\u8A66" },
  noTestLaunch: { en: "Could not get the launch arguments for the tests", zh: "\u7121\u6CD5\u53D6\u5F97\u6E2C\u8A66\u7684\u555F\u52D5\u53C3\u6578" },
  noTestNgRunner: { en: "The TestNG runner is not available", zh: "\u6C92\u6709 TestNG \u7684\u57F7\u884C\u5668" },
  debuggerNotStarted: { en: "The debugger did not start", zh: "\u5075\u932F\u5DE5\u5177\u6C92\u6709\u555F\u52D5" },
  cancelled: { en: "Cancelled", zh: "\u5DF2\u53D6\u6D88" },
  debugging: { en: "Debugging {0}", zh: "\u5075\u932F {0}" },
  running: { en: "Running {0}", zh: "\u57F7\u884C {0}" },
  hotCodeReplace: { en: "Hot code replace: {0}", zh: "\u7A0B\u5F0F\u78BC\u71B1\u66FF\u63DB\uFF1A{0}" },
  coverageDone: { en: "Coverage: {0}% of lines ({1} of {2}) in the main sources; shown beside the line numbers", zh: "\u6DB5\u84CB\u7387\uFF1A\u4E3B\u8981\u7A0B\u5F0F\u78BC\u7684 {0}% \u884C\uFF08{2} \u884C\u4E2D {1} \u884C\uFF09\uFF0C\u6A19\u5728\u884C\u865F\u65C1" },
  coverageFailed: { en: "Could not read coverage: {0}", zh: "\u7121\u6CD5\u8B80\u53D6\u6DB5\u84CB\u7387\uFF1A{0}" },
  coverageEmpty: { en: "the run produced no coverage data", zh: "\u9019\u6B21\u57F7\u884C\u6C92\u6709\u7522\u751F\u6DB5\u84CB\u7387\u8CC7\u6599" },
  coverageNoAgent: { en: "Coverage needs the Test Runner for Java download (JaCoCo agent)", zh: "\u6DB5\u84CB\u7387\u9700\u8981 Test Runner for Java \u7684\u4E0B\u8F09\uFF08JaCoCo agent\uFF09" },
  repeatDone: { en: "Ran {0} times:", zh: "\u8DD1\u4E86 {0} \u6B21\uFF1A" },
  repeatStopped: { en: "Stopped after {0} of {1} runs:", zh: "\u8DD1\u4E86 {1} \u6B21\u4E2D\u7684 {0} \u6B21\u5F8C\u505C\u6B62\uFF1A" },
  repeatFlaky: { en: "flaky: {0} failed {1} of {2} times", zh: "\u6642\u597D\u6642\u58DE\uFF1A{0} \u5728 {2} \u6B21\u4E2D\u5931\u6557 {1} \u6B21" },
  repeatBroken: { en: "failed every time: {0}", zh: "\u6BCF\u6B21\u90FD\u5931\u6557\uFF1A{0}" },
  repeatAllPassed: { en: "all {0} tests passed every time", zh: "{0} \u500B\u6E2C\u8A66\u6BCF\u6B21\u90FD\u901A\u904E" },
  repeatSummaryFlaky: { en: "{0} flaky test(s) in {1} runs (details in the console)", zh: "{1} \u6B21\u4E2D\u6709 {0} \u500B\u6E2C\u8A66\u6642\u597D\u6642\u58DE\uFF08\u8A73\u60C5\u5728\u4E3B\u63A7\u53F0\uFF09" },
  repeatSummaryBroken: { en: "{0} test(s) failed in all {1} runs", zh: "{0} \u500B\u6E2C\u8A66\u5728 {1} \u6B21\u4E2D\u5168\u90E8\u5931\u6557" },
  repeatSummaryPassed: { en: "Every test passed in all {0} runs", zh: "{0} \u6B21\u5168\u90E8\u901A\u904E" },
  hcrApplied: { en: "Applied code changes: {0}", zh: "\u5DF2\u5957\u7528\u7A0B\u5F0F\u78BC\u8B8A\u66F4\uFF1A{0}" },
  hcrNothing: { en: "No changed classes to apply (save the file first; a build error also stops it)", zh: "\u6C92\u6709\u8981\u5957\u7528\u7684\u8B8A\u66F4\uFF08\u5148\u5B58\u6A94\uFF1B\u6709\u7DE8\u8B6F\u932F\u8AA4\u4E5F\u4E0D\u6703\u5957\u7528\uFF09" },
  hcrFailed: { en: "Could not apply code changes: {0}. Changes like adding a method or field need a restart.", zh: "\u7121\u6CD5\u5957\u7528\u7A0B\u5F0F\u78BC\u8B8A\u66F4\uFF1A{0}\u3002\u65B0\u589E\u65B9\u6CD5\u3001\u6B04\u4F4D\u9019\u985E\u8B8A\u66F4\u8981\u91CD\u65B0\u555F\u52D5\u3002" },
  hcrNotDebugging: { en: "Code changes apply only to a program started with Debug", zh: "\u53EA\u6709\u7528\u300C\u5075\u932F\u300D\u555F\u52D5\u7684\u7A0B\u5F0F\u624D\u80FD\u5957\u7528\u7A0B\u5F0F\u78BC\u8B8A\u66F4" },
  ended: { en: "Program ended", zh: "\u7A0B\u5F0F\u7D50\u675F" },
  detached: { en: "Disconnected from {0}", zh: "\u5DF2\u4E2D\u65B7\u8207 {0} \u7684\u9023\u7DDA" },
  attaching: { en: "Attaching to {0}", zh: "\u9023\u7DDA\u5230 {0}" },
  withArgs: { en: "  arguments: {0}", zh: "  \u7A0B\u5F0F\u53C3\u6578\uFF1A{0}" },
  withVmArgs: { en: "  VM options: {0}", zh: "  VM \u53C3\u6578\uFF1A{0}" },
  withEnv: { en: "  environment: {0}", zh: "  \u74B0\u5883\u8B8A\u6578\uFF1A{0}" },
  withCwd: { en: "  working directory: {0}", zh: "  \u5DE5\u4F5C\u76EE\u9304\uFF1A{0}" },
  endedWithCode: { en: "Program ended (exit code {0})", zh: "\u7A0B\u5F0F\u7D50\u675F\uFF08exit code {0}\uFF09" },
  nothingRunning: { en: "No program is running", zh: "\u6C92\u6709\u57F7\u884C\u4E2D\u7684\u7A0B\u5F0F" },
  cannot: { en: "Cannot {0}", zh: "\u7121\u6CD5\u57F7\u884C {0}" }
});
var MAX_OUTPUT = 4e5;
var isTestSource = (relative) => /(^|[\\/])(test|tests|testFixtures|integrationTest|it)([\\/]|$)/i.test(relative);
var REPEAT_MAX = 200;
var KEEP_ENDED = 3;
var own = (b) => ({
  line: b.line,
  ...b.condition ? { condition: String(b.condition) } : {},
  ...b.hitCondition && /^\s*\d+\s*$/.test(String(b.hitCondition)) ? { hitCondition: String(b.hitCondition).trim() } : {},
  ...b.logMessage ? { logMessage: String(b.logMessage) } : {}
});
var TEST_KIND = { JUnit5: 0, JUnit4: 1, TestNG: 2, JUnit6: 3 };
var TEST_LEVEL_CLASS = 5;
var key = (uri) => {
  let decoded = uri;
  try {
    decoded = decodeURIComponent(uri);
  } catch {
  }
  return decoded.replace(/^file:\/+/i, "file:///").toLowerCase();
};
function joinArgs(args) {
  if (typeof args === "string") return args;
  if (!Array.isArray(args)) return "";
  return args.map((arg) => {
    const text = String(arg);
    return text === "" || /[\s"]/.test(text) ? `"${text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"` : text;
  }).join(" ");
}
var Runner = class {
  constructor(host) {
    this.host = host;
    try {
      const saved = JSON.parse(readFileSync5(host.stateFile, "utf8"));
      for (const [uri, list] of Object.entries(saved.breakpoints ?? {})) {
        if (Array.isArray(list) && list.length) this.breakpoints.set(key(uri), { uri, list: list.map(own) });
      }
      this.exceptionBreakpoints = (saved.exceptionBreakpoints ?? []).filter((f) => f === "caught" || f === "uncaught");
      for (const [mainClass, value] of Object.entries(saved.runArgs ?? {})) {
        if (value && (value.args || value.vmArgs)) this.runArgs.set(mainClass, { args: String(value.args ?? ""), vmArgs: String(value.vmArgs ?? "") });
      }
    } catch {
    }
  }
  host;
  sessions = [];
  focused = null;
  nextSession = 1;
  breakpoints = /* @__PURE__ */ new Map();
  exceptionBreakpoints = [];
  runArgs = /* @__PURE__ */ new Map();
  outputPending = [];
  outputTimer = null;
  publishTimer = null;
  saveTimer = null;
  results = null;
  testsTitle = "";
  testsVersion = 0;
  /** The hotCodeReplace mode java-debug was last told, and the one in force. */
  settingsSent = null;
  hcr = "auto";
  notice = null;
  coverage = null;
  available = false;
  // ---- what the tabs see ----------------------------------------------------------------------
  state() {
    const s = this.focused;
    return {
      available: this.available,
      session: s && { id: s.id, kind: s.kind, test: s.test, title: s.title, state: s.state, exitCode: s.exitCode, error: s.error, stopped: s.stopped, threads: s.threads, attached: s.attached },
      sessions: this.sessions.map((x) => ({ id: x.id, title: x.title, kind: x.kind, test: x.test, state: x.state, attached: x.attached, failed: x.error !== null })),
      tests: this.results && { title: this.testsTitle, summary: this.results.summary(), version: this.testsVersion },
      exceptionBreakpoints: this.exceptionBreakpoints,
      notice: this.notice,
      coverage: this.coverage && { version: this.coverage.version, title: this.coverage.title, covered: this.coverage.covered, total: this.coverage.total }
    };
  }
  /** A file's lines from the last coverage run (null: not in it). */
  coverageOf(uri) {
    return this.coverage?.files.get(key(uri)) ?? null;
  }
  clearCoverage() {
    if (!this.coverage) return;
    this.coverage = null;
    this.publish();
  }
  /** Reads JaCoCo's results through vscode-java-test's server (it maps classes back to sources). */
  async readCoverage(session, projectName, dir, title) {
    try {
      const files = await this.host.exec("vscode.java.test.jacoco.getCoverageDetail", [projectName, dir], 12e4) ?? [];
      const map = /* @__PURE__ */ new Map();
      let covered = 0;
      let total = 0;
      for (const f of files) {
        const file = { covered: [], partial: [], missed: [] };
        for (const line of f.lineCoverages ?? []) {
          if (line.hit <= 0) file.missed.push(line.lineNumber);
          else if ((line.branchCoverages ?? []).some((b) => b.hit <= 0)) file.partial.push(line.lineNumber);
          else file.covered.push(line.lineNumber);
        }
        const uri = this.host.tabUri(f.uriString);
        map.set(key(uri), file);
        let filePath = "";
        try {
          filePath = fileURLToPath3(f.uriString);
        } catch {
        }
        if (!isTestSource(path15.relative(this.host.root, filePath))) {
          covered += file.covered.length + file.partial.length;
          total += file.covered.length + file.partial.length + file.missed.length;
        }
      }
      if (!map.size) throw new Error(t(M9.coverageEmpty));
      this.coverage = { version: (this.coverage?.version ?? 0) + 1, title, covered, total, files: map };
      const percent = total ? Math.round(100 * covered / total) : 0;
      this.print(session, `
${t(M9.coverageDone, percent, covered, total)}
`, "console");
      this.tell(t(M9.coverageDone, percent, covered, total));
    } catch (error) {
      this.print(session, `
${t(M9.coverageFailed, error.message)}
`, "stderr");
      this.tell(t(M9.coverageFailed, error.message), true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  tell(text, error = false) {
    this.notice = { id: (this.notice?.id ?? 0) + 1, text, error };
    this.publish();
  }
  /** Everything a tab needs when it attaches. */
  snapshot(uri) {
    return { state: this.state(), breakpoints: this.breakpoints.get(key(uri))?.list ?? [], output: this.focused?.output ?? [] };
  }
  testResults() {
    return this.results?.list() ?? [];
  }
  publish() {
    this.publishTimer ??= setTimeout(() => {
      this.publishTimer = null;
      this.host.publish(RUN, this.state());
    }, 40);
  }
  /** Adds to a session's output; the tabs get it while that session is the focused one. */
  print(session, text, category = "console") {
    if (!text) return;
    const chunk = { category, text };
    session.output.push(chunk);
    session.outputSize += text.length;
    while (session.outputSize > MAX_OUTPUT && session.output.length > 1) session.outputSize -= session.output.shift().text.length;
    if (session !== this.focused) return;
    this.outputPending.push(chunk);
    this.outputTimer ??= setTimeout(() => {
      this.outputTimer = null;
      this.host.publish(RUN_OUTPUT, { chunks: this.outputPending.splice(0) });
    }, 50);
  }
  // ---- breakpoints ----------------------------------------------------------------------------
  async setBreakpoints(uri, list) {
    const clean = [...new Map(list.filter((b) => Number.isInteger(b.line) && b.line > 0).map((b) => [b.line, own(b)])).values()].sort((a, b) => a.line - b.line);
    const k = key(uri);
    if (clean.length) this.breakpoints.set(k, { uri: this.host.serverUri(uri), list: clean });
    else this.breakpoints.delete(k);
    this.save();
    for (const session of this.debugging()) await this.sendBreakpoints(session, k);
    const current2 = this.breakpoints.get(k)?.list ?? [];
    this.host.publish(BREAKPOINTS, { uri: this.host.tabUri(uri), breakpoints: current2 });
    return current2;
  }
  async setExceptionBreakpoints(filters) {
    this.exceptionBreakpoints = filters.filter((f) => f === "caught" || f === "uncaught");
    this.save();
    for (const s of this.debugging()) await s.dap.request("setExceptionBreakpoints", { filters: this.exceptionBreakpoints }).catch(() => {
    });
    this.publish();
  }
  /** Debug sessions still connected. */
  debugging() {
    return this.sessions.filter((s) => s.dap && s.kind === "debug" && s.state !== "ended");
  }
  /** Shows another session in the panel. */
  focus(id) {
    const session = this.sessions.find((s) => s.id === id);
    if (session) this.setFocus(session);
  }
  setFocus(session) {
    if (this.focused === session) return;
    this.focused = session;
    this.outputPending = [];
    this.host.publish(RUN_OUTPUT, { reset: true, chunks: session.output });
    this.publish();
  }
  save() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        mkdirSync3(path15.dirname(this.host.stateFile), { recursive: true });
        const breakpoints = Object.fromEntries([...this.breakpoints.values()].map((b) => [b.uri, b.list.map(own)]));
        writeFileSync2(this.host.stateFile, JSON.stringify({ breakpoints, exceptionBreakpoints: this.exceptionBreakpoints, runArgs: Object.fromEntries(this.runArgs) }));
      } catch (error) {
        this.host.log(`[run] cannot save breakpoints: ${error.message}`);
      }
    }, 500);
  }
  /** Sends one file's breakpoints (or every file's) to the adapter and records what it verified. */
  async sendBreakpoints(session, only) {
    const dap = session.dap;
    if (!dap) return;
    const targets = only ? [[only, this.breakpoints.get(only) ?? { uri: only, list: [] }]] : [...this.breakpoints];
    for (const [k, entry] of targets) {
      let file;
      try {
        file = fileURLToPath3(entry.uri);
      } catch {
        continue;
      }
      try {
        const body = await dap.request("setBreakpoints", {
          source: { name: path15.basename(file), path: file },
          breakpoints: entry.list.map(own),
          sourceModified: false
        });
        const answers = body.breakpoints ?? [];
        entry.list.forEach((b, i) => {
          b.verified = answers[i]?.verified !== false;
          b.message = answers[i]?.message;
        });
        if (this.breakpoints.has(k)) this.host.publish(BREAKPOINTS, { uri: this.host.tabUri(entry.uri), breakpoints: entry.list });
      } catch (error) {
        this.host.log(`[run] setBreakpoints ${file}: ${error.message}`);
      }
    }
  }
  // ---- launching ------------------------------------------------------------------------------
  requireBundles() {
    if (!this.available) throw new Error(t(M9.bundlesMissing));
  }
  /** Main classes in `uri` (a file), or in the whole project when it has none. */
  async mainClasses(uri) {
    this.requireBundles();
    if (uri) {
      const inFile = await this.host.exec("vscode.java.resolveMainMethod", [this.host.serverUri(uri)]).catch(() => []) ?? [];
      if (inFile.length) return inFile.map((m) => ({ mainClass: m.mainClass, projectName: m.projectName, range: m.range }));
    }
    return await this.host.exec("vscode.java.resolveMainClass", []) ?? [];
  }
  /** Compiles what changed; false when the project has errors (the caller may launch anyway). */
  async build() {
    const status = await this.host.request("java/buildWorkspace", false, 3e5).catch((error) => {
      this.host.log(`[run] build: ${error.message}`);
      return 1;
    });
    return status === 1;
  }
  /** The arguments remembered for a main class ("Run with arguments…"). */
  runArgsOf(mainClass) {
    return this.runArgs.get(mainClass) ?? { args: "", vmArgs: "" };
  }
  setRunArgs(mainClass, value) {
    const clean = { args: String(value.args ?? "").trim(), vmArgs: String(value.vmArgs ?? "").trim() };
    if (clean.args || clean.vmArgs) this.runArgs.set(mainClass, clean);
    else this.runArgs.delete(mainClass);
    this.save();
  }
  async launchMain(options) {
    this.requireBundles();
    let uri = options.uri;
    let named = options.mainClass;
    if (named?.startsWith("file:") && !named.startsWith("file://")) {
      uri = pathToFileURL3(named.slice(5)).href;
      named = void 0;
    }
    let target = named ? { mainClass: named, projectName: options.projectName ?? "" } : null;
    if (!target) {
      const found = (await this.mainClasses(uri)).filter((m) => !options.projectName || m.projectName === options.projectName);
      if (!found.length) return { ok: false, reason: t(M9.noMain) };
      if (found.length > 1) return { ok: false, reason: t(M9.chooseMain), choices: found };
      target = found[0];
    }
    if (!options.force && !await this.build()) return { ok: false, reason: t(M9.buildErrors), buildErrors: true };
    const { mainClass, projectName } = target;
    const remembered = options.remembered ? this.runArgs.get(mainClass) : void 0;
    const args = options.args ?? remembered?.args ?? "";
    const vmArgs = options.vmArgs ?? remembered?.vmArgs ?? "";
    const launch = async () => {
      const session = await this.begin(options.debug ? "debug" : "run", false, options.name ?? mainClass.split(".").pop(), launch, `main:${options.name ?? mainClass}`);
      try {
        const [modulePaths, classPaths] = await this.host.exec("vscode.java.resolveClasspath", [mainClass, projectName]) ?? [[], []];
        await this.start(session, {
          name: options.name ?? mainClass,
          mainClass,
          projectName,
          modulePaths,
          classPaths,
          cwd: options.cwd ?? this.host.root,
          args,
          vmArgs,
          env: options.env,
          stopOnEntry: options.stopOnEntry,
          shortenCommandLine: options.shortenCommandLine,
          encoding: options.encoding
        });
        return { ok: true };
      } catch (error) {
        return this.failed(session, error);
      }
    };
    return launch();
  }
  /** Attaches the debugger to a JVM started with -agentlib:jdwp=transport=dt_socket,server=y,address=<port>. */
  async attach(options) {
    this.requireBundles();
    const where = `${options.hostName}:${options.port}`;
    const timeout = options.timeout ?? 3e4;
    const launch = async () => {
      const session = await this.begin("debug", false, options.name ?? where, launch, `attach:${where}`);
      session.attached = true;
      try {
        const dap = await this.connect(session);
        this.print(session, `${t(M9.attaching, where)}
`, "console");
        await dap.request("attach", { type: "java", request: "attach", name: options.name ?? where, hostName: options.hostName, port: options.port, timeout, ...options.projectName ? { projectName: options.projectName } : {} }, timeout + 15e3);
        if (session.state === "starting") session.state = "running";
        this.publish();
        return { ok: true };
      } catch (error) {
        return this.failed(session, error);
      }
    };
    return launch();
  }
  /** Test classes and methods declared in a file. */
  async testsIn(uri) {
    if (!this.available) return [];
    return await this.host.exec("vscode.java.test.findTestTypesAndMethods", [this.host.serverUri(uri)]) ?? [];
  }
  /** The project's test roots, for "run every test". */
  async testProjects() {
    if (!this.available) return [];
    return await this.host.exec("vscode.java.test.findJavaProjects", [pathToFileURL3(this.host.root).href]) ?? [];
  }
  /** The test classes of a project or package item; a class or method item is itself. */
  async testClassesOf(item) {
    if (item.testLevel >= TEST_LEVEL_CLASS) return [item];
    const found = await this.host.exec("vscode.java.test.findTestPackagesAndTypes", [item.jdtHandler]).catch(() => []) ?? [];
    const classes = (nodes) => nodes.flatMap((node) => node.testLevel === TEST_LEVEL_CLASS ? [node] : classes(node.children ?? []));
    return classes(found);
  }
  /** Where a stack trace line (`at demo.App.main(App.java:10)`) points, as a tab URI and line. */
  async locate(traceLine) {
    const m = /\(([\w$]+\.java):(\d+)\)/.exec(traceLine);
    if (!m) return null;
    const found = await this.host.exec("java.project.resolveStackTraceLocation", [traceLine.trim().replace(/^at\s+/, "")]).catch(() => null);
    if (!found) return null;
    return { uri: this.host.tabUri(found.replace(/#L?\d+$/, "")), line: Number(m[2]) };
  }
  /**
   * `repeat`: run the same tests that many times in a row (a flaky test), then say which ones failed
   * in some runs and passed in others. Stopping the session stops the rounds.
   */
  async runTests(options) {
    this.requireBundles();
    const asked = options.items.filter((i) => i && typeof i.fullName === "string");
    const items = (await Promise.all(asked.map((item) => this.testClassesOf(item)))).flat();
    if (!items.length) return { ok: false, reason: t(M9.noTests) };
    if (!options.force && !await this.build()) return { ok: false, reason: t(M9.buildErrors), buildErrors: true };
    const first = items[0];
    const baseTitle = asked.length === 1 ? asked[0].label.replace(/\(.*$/, "") : t(M9.testCount, items.length);
    const coverage = options.coverage === true && !options.debug;
    if (coverage && !this.host.jacocoAgent) return { ok: false, reason: t(M9.coverageNoAgent) };
    const rounds = coverage ? 1 : Math.max(1, Math.min(REPEAT_MAX, Math.floor(Number(options.repeat) || 1)));
    const tally = /* @__PURE__ */ new Map();
    let round = 0;
    let latest = null;
    const launch = async () => {
      round = Math.min(round + 1, rounds);
      const title = rounds > 1 ? `${baseTitle} (${round}/${rounds})` : baseTitle;
      const restart = () => {
        round = 0;
        tally.clear();
        return launch();
      };
      const session = await this.begin(options.debug ? "debug" : "run", true, title, restart, "test");
      latest = session;
      try {
        const results = new JUnitResults();
        this.results = results;
        session.results = results;
        this.testsTitle = title;
        if (rounds > 1) {
          results.onEnd = () => {
            if (latest !== session) return;
            for (const node of results.list()) {
              if (node.suite) continue;
              const entry = tally.get(node.name) ?? { display: node.display || node.name, passed: 0, failed: 0, message: void 0 };
              if (node.state === "passed") entry.passed++;
              else if (node.state === "failed" || node.state === "errored") {
                entry.failed++;
                entry.message ??= node.message;
              }
              tally.set(node.name, entry);
            }
            if (session.ending || round >= rounds) this.reportRounds(session, round, rounds, tally);
            else void launch();
          };
        }
        results.onChange = () => {
          this.testsVersion++;
          this.publish();
        };
        const coverageDir = coverage ? mkdtempSync(path15.join(os6.tmpdir(), "orca-java-coverage-")) : null;
        if (coverageDir) results.onEnd = () => void this.readCoverage(session, first.projectName, coverageDir, baseTitle);
        const server = net2.createServer();
        session.server = server;
        await new Promise((resolve, reject) => {
          server.once("error", reject);
          server.listen(0, "127.0.0.1", resolve);
        });
        const port = server.address().port;
        const testng = first.testKind === TEST_KIND.TestNG;
        server.on("connection", (socket) => {
          socket.setEncoding("utf8");
          socket.on("data", (data) => testng ? this.feedTestNg(results, data) : results.feed(data));
          socket.on("error", () => {
          });
        });
        const classLevel = first.testLevel === TEST_LEVEL_CLASS;
        const answer2 = await this.host.exec("vscode.java.test.junit.argument", [
          JSON.stringify({
            projectName: first.projectName,
            testLevel: first.testLevel,
            testKind: first.testKind,
            testNames: testng || classLevel ? items.map((i) => i.fullName) : items.map((i) => i.jdtHandler),
            testHandles: classLevel && items.length > 1 ? items.map((i) => i.jdtHandler) : [],
            executionClassNames: items.map(() => null),
            uniqueId: items.length === 1 ? first.uniqueId : void 0
          })
        ]);
        const body = answer2?.body;
        if (!body || answer2?.errorMessage) throw new Error(answer2?.errorMessage || t(M9.noTestLaunch));
        let mainClass = body.mainClass;
        let args = [...body.programArguments ?? []];
        const classPaths = [...body.classpath ?? []];
        if (testng) {
          if (!this.host.testRunnerJar) throw new Error(t(M9.noTestNgRunner));
          mainClass = "com.microsoft.java.test.runner.Launcher";
          classPaths.push(this.host.testRunnerJar);
          args = [String(port), "testng", ...items.map((i) => i.fullName)];
        } else {
          const at = args.lastIndexOf("-port");
          if (at >= 0 && at + 1 < args.length) args[at + 1] = String(port);
          else args.push("-port", String(port));
        }
        await this.start(session, {
          name: `Test ${title}`,
          mainClass,
          projectName: body.projectName || first.projectName,
          modulePaths: body.modulepath ?? [],
          classPaths,
          cwd: body.workingDirectory || this.host.root,
          args: joinArgs(args),
          vmArgs: joinArgs([...body.vmArguments ?? [], ...coverageDir ? [`-javaagent:${this.host.jacocoAgent}=destfile=${path15.join(coverageDir, "jacoco.exec")}`] : []])
        });
        return { ok: true };
      } catch (error) {
        return this.failed(session, error);
      }
    };
    return launch();
  }
  reportRounds(session, done, rounds, tally) {
    const flaky = [...tally.values()].filter((e) => e.passed > 0 && e.failed > 0);
    const broken = [...tally.values()].filter((e) => e.passed === 0 && e.failed > 0);
    const lines2 = [t(done < rounds ? M9.repeatStopped : M9.repeatDone, done, rounds)];
    const why = (e) => e.message ? ` \u2014 ${e.message.split(/\r?\n/)[0].slice(0, 200)}` : "";
    for (const e of flaky) lines2.push(`  ${t(M9.repeatFlaky, e.display, e.failed, e.passed + e.failed)}${why(e)}`);
    for (const e of broken) lines2.push(`  ${t(M9.repeatBroken, e.display)}${why(e)}`);
    if (!flaky.length && !broken.length) lines2.push(`  ${t(M9.repeatAllPassed, tally.size)}`);
    this.print(session, `
${lines2.join("\n")}
`, flaky.length || broken.length ? "stderr" : "console");
    const summary = flaky.length ? t(M9.repeatSummaryFlaky, flaky.length, done) : broken.length ? t(M9.repeatSummaryBroken, broken.length, done) : t(M9.repeatSummaryPassed, done);
    this.tell(summary, flaky.length > 0 || broken.length > 0);
  }
  /** vscode-java-test's own runner (TestNG): `@@<TestRunner-{json}-TestRunner>` messages. */
  testNgBuffer = "";
  feedTestNg(results, data) {
    this.testNgBuffer += data;
    const pattern = /@@<TestRunner-(\{[\s\S]*?\})-TestRunner>/g;
    let match;
    let consumed = 0;
    while (match = pattern.exec(this.testNgBuffer)) {
      consumed = pattern.lastIndex;
      try {
        const message = JSON.parse(match[1]);
        const full = message.attributes?.name ?? "";
        const [className, method = ""] = full.split("#");
        const name = `${method}(${className})`;
        if (message.name === "testStarted") results.feed(`%TESTS  ${full},${name}
`);
        else if (message.name === "testFailed") results.feed(`%FAILED ${full},${name}
%TRACES 
${message.attributes?.trace ?? message.attributes?.message ?? ""}
%TRACEE 
%TESTE  ${full},${name}
`);
        else if (message.name === "testSkipped") results.feed(`%TESTS  ${full},@Ignore: ${name}
%TESTE  ${full},@Ignore: ${name}
`);
        else if (message.name === "testFinished") results.feed(`%TESTE  ${full},${name}
`);
      } catch {
      }
    }
    this.testNgBuffer = this.testNgBuffer.slice(consumed);
  }
  async begin(kind, test, title, relaunch, target) {
    for (const old of this.sessions.filter((s) => s.target === target && s.state !== "ended")) await this.end(old);
    const session = { id: this.nextSession++, kind, test, title, state: "starting", exitCode: null, error: null, stopped: null, threads: [], attached: false, dap: null, server: null, relaunch, ending: false, target, output: [], outputSize: 0, results: null };
    this.sessions.push(session);
    const ended = this.sessions.filter((s) => s.state === "ended");
    for (const old of ended.slice(0, Math.max(0, ended.length - KEEP_ENDED))) this.sessions.splice(this.sessions.indexOf(old), 1);
    this.setFocus(session);
    this.publish();
    return session;
  }
  failed(session, error) {
    const reason = String(error?.message ?? error);
    this.host.log(`[run] ${session.title}: ${reason}`);
    session.error = reason;
    this.print(session, `${reason}
`, "stderr");
    this.finish(session);
    return { ok: false, reason };
  }
  /** A fresh debug adapter for the session, initialized. */
  async connect(session) {
    this.hcr = await this.host.hotCodeReplace().catch(() => "auto");
    if (this.settingsSent !== this.hcr) {
      this.settingsSent = this.hcr;
      await this.host.exec("vscode.java.updateDebugSettings", [
        JSON.stringify({ showHex: false, showStaticVariables: false, showQualifiedNames: false, showLogicalStructure: true, showToString: true, maxStringLength: 0, numericPrecision: 0, hotCodeReplace: this.hcr, logLevel: "WARNING", exceptionFilters: { skipClasses: [], allowClasses: [] }, jdwpRequestTimeout: 3e3 })
      ]).catch(() => {
      });
    }
    const port = Number(await this.host.exec("vscode.java.startDebugSession", []));
    if (!Number.isFinite(port) || port <= 0) throw new Error(t(M9.debuggerNotStarted));
    if (session.ending || session.state === "ended") throw new Error(t(M9.cancelled));
    const dap = new DapClient(port, this.host.log);
    session.dap = dap;
    dap.onEvent = (event, body) => void this.onEvent(session, event, body);
    dap.onClose = () => this.finish(session);
    await dap.connect();
    await dap.request("initialize", { clientID: "orca", clientName: "Orca", adapterID: "java", pathFormat: "path", linesStartAt1: true, columnsStartAt1: true, supportsVariableType: true, supportsRunInTerminalRequest: false, locale: "en" });
    return dap;
  }
  /** Connects to a fresh debug adapter and launches `config` on it. */
  async start(session, config) {
    let javaExec;
    try {
      javaExec = await this.host.exec("vscode.java.resolveJavaExecutable", [config.mainClass, config.projectName]) || void 0;
    } catch {
    }
    const length = config.classPaths.join(path15.delimiter).length + config.modulePaths.join(path15.delimiter).length + config.args.length + config.vmArgs.length;
    const limit = process.platform === "win32" ? 3e4 : 2e5;
    let shortenCommandLine = config.shortenCommandLine && config.shortenCommandLine !== "auto" ? config.shortenCommandLine : "none";
    if ((!config.shortenCommandLine || config.shortenCommandLine === "auto") && length > limit) {
      const major = javaExec ? readJdk(path15.dirname(path15.dirname(javaExec)))?.major : void 0;
      shortenCommandLine = major !== void 0 && major < 9 ? "jarmanifest" : "argfile";
    }
    const dap = await this.connect(session);
    const title = t(session.kind === "debug" ? M9.debugging : M9.running, config.name);
    const env = Object.keys(config.env ?? {});
    this.print(
      session,
      [
        title,
        ...config.args ? [t(M9.withArgs, config.args)] : [],
        ...config.vmArgs ? [t(M9.withVmArgs, config.vmArgs)] : [],
        // Names only: values are often secrets.
        ...env.length ? [t(M9.withEnv, env.join(", "))] : [],
        ...path15.resolve(config.cwd) !== path15.resolve(this.host.root) ? [t(M9.withCwd, config.cwd)] : []
      ].join("\n") + "\n",
      "console"
    );
    await dap.request(
      "launch",
      {
        type: "java",
        request: "launch",
        name: config.name,
        mainClass: config.mainClass,
        projectName: config.projectName,
        modulePaths: config.modulePaths,
        classPaths: config.classPaths,
        cwd: config.cwd,
        args: config.args,
        vmArgs: config.vmArgs,
        ...config.env && env.length ? { env: config.env } : {},
        ...javaExec ? { javaExec } : {},
        encoding: config.encoding ?? "UTF-8",
        console: "internalConsole",
        shortenCommandLine,
        noDebug: session.kind !== "debug",
        stopOnEntry: config.stopOnEntry === true && session.kind === "debug"
      },
      18e4
    );
    if (session.state === "starting") session.state = "running";
    this.publish();
  }
  async onEvent(session, event, body) {
    if (event === "exited") {
      session.exitCode = typeof body.exitCode === "number" ? body.exitCode : null;
      return this.publish();
    }
    const dap = session.dap;
    if (!dap || session.state === "ended") return;
    switch (event) {
      case "initialized":
        if (session.kind === "debug") {
          await this.sendBreakpoints(session);
          await dap.request("setExceptionBreakpoints", { filters: this.exceptionBreakpoints }).catch(() => {
          });
        }
        await dap.request("configurationDone").catch((error) => this.host.log(`[run] configurationDone: ${error.message}`));
        return;
      case "output":
        if (body.category !== "telemetry" && typeof body.output === "string") this.print(session, body.output, body.category ?? "console");
        return;
      case "stopped":
        return this.onStopped(session, body);
      case "continued":
        session.state = "running";
        session.stopped = null;
        return this.publish();
      case "terminated":
        void dap.request("disconnect", { restart: false }, 3e3).catch(() => {
        });
        setTimeout(() => this.finish(session), 150);
        return;
      case "usernotification":
        if (body.message) this.print(session, `${body.message}
`, body.notificationType === "ERROR" ? "stderr" : "console");
        return;
      case "hotcodereplace": {
        const change = String(body.changeType ?? "").toUpperCase();
        if (change === "BUILD_COMPLETE" || change === "5") {
          if (this.hcr === "auto" && session.kind === "debug") await this.redefine(session, false);
          return;
        }
        if ((change === "ERROR" || change === "1" || change === "WARNING" || change === "2") && body.message) {
          const error = change === "ERROR" || change === "1";
          this.print(session, `${t(M9.hotCodeReplace, body.message)}
`, error ? "stderr" : "console");
          this.tell(t(error ? M9.hcrFailed : M9.hotCodeReplace, body.message), error);
        }
        return;
      }
      default:
        return;
    }
  }
  frameOf(frame) {
    const source = frame.source?.path ?? "";
    let uri = null;
    if (/^jdt:/.test(source)) uri = this.host.tabUri(source);
    else if (source && path15.isAbsolute(source) && existsSync13(source)) uri = this.host.tabUri(pathToFileURL3(source).href);
    return { id: frame.id, name: String(frame.name ?? ""), uri, line: Number(frame.line ?? 0), column: Number(frame.column ?? 1), file: frame.source?.name ?? "" };
  }
  async frames(session, threadId) {
    const body = await session.dap.request("stackTrace", { threadId, startFrame: 0, levels: 60 });
    return (body.stackFrames ?? []).map((f) => this.frameOf(f));
  }
  async onStopped(session, body) {
    const dap = session.dap;
    try {
      session.threads = ((await dap.request("threads")).threads ?? []).map((t2) => ({ id: t2.id, name: t2.name }));
      const threadId = typeof body.threadId === "number" ? body.threadId : session.threads[0]?.id;
      const frames = await this.frames(session, threadId);
      let text = String(body.description ?? body.text ?? "");
      if (body.reason === "exception") {
        const info = await dap.request("exceptionInfo", { threadId }).catch(() => null);
        if (info) text = [info.exceptionId, info.description].filter(Boolean).join(": ");
      }
      if (session.state === "ended") return;
      session.state = "stopped";
      session.stopped = { threadId, reason: String(body.reason ?? ""), text, frames, frameId: frames[0]?.id ?? null };
      this.setFocus(session);
      this.publish();
      const top = frames.find((f) => f.uri?.startsWith("file:"));
      if (top?.uri && top === frames[0]) this.host.reveal(top.uri, top.line);
    } catch (error) {
      this.host.log(`[run] stopped: ${error.message}`);
    }
  }
  finish(session) {
    if (session.state === "ended") return;
    session.state = "ended";
    session.stopped = null;
    session.threads = [];
    const dap = session.dap;
    session.dap = null;
    dap?.close();
    const server = session.server;
    session.server = null;
    setTimeout(() => {
      server?.close();
      if (session.test) session.results?.end();
    }, 300);
    if (session.error === null) this.print(session, `
${session.attached ? t(M9.detached, session.title) : session.exitCode !== null ? t(M9.endedWithCode, session.exitCode) : t(M9.ended)}
`, "console");
    if (!this.debugging().length) for (const entry of this.breakpoints.values()) for (const b of entry.list) delete b.verified;
    this.publish();
  }
  // ---- while it runs --------------------------------------------------------------------------
  live() {
    const session = this.focused;
    if (!session?.dap || session.state === "ended") throw new Error(t(M9.nothingRunning));
    return { session, dap: session.dap };
  }
  /**
   * Saved sources while something is being debugged: JDT LS compiles a file open in a tab only on an
   * explicit build, and hot code replace needs the new class files (java-debug then reports the
   * build, and "auto" applies it).
   */
  sourcesChanged() {
    if (!this.sessions.some((s) => s.kind === "debug" && s.state !== "ended")) return;
    if (this.sourcesTimer) clearTimeout(this.sourcesTimer);
    this.sourcesTimer = setTimeout(() => {
      this.sourcesTimer = null;
      if (this.hcr === "never") return;
      void this.build();
    }, 700);
  }
  sourcesTimer = null;
  /** Loads the classes changed since the last build into the debugged JVM. */
  async redefine(session, asked) {
    if (!session.dap || session.kind !== "debug" || session.state === "ended") {
      if (asked) throw new Error(t(M9.hcrNotDebugging));
      return;
    }
    let changed;
    try {
      const body = await session.dap.request("redefineClasses", {}, 3e4);
      changed = (body?.changedClasses ?? []).map(String);
    } catch (error) {
      const message = error.message;
      this.print(session, `${t(M9.hcrFailed, message)}
`, "stderr");
      return this.tell(t(M9.hcrFailed, message), true);
    }
    if (!changed.length) {
      if (asked) this.tell(t(M9.hcrNothing));
      return;
    }
    const names = changed.map((c) => c.split(".").pop()).join(", ");
    this.host.log(`[run] hot code replace: ${changed.join(", ")}`);
    this.print(session, `${t(M9.hcrApplied, names)}
`, "console");
    this.tell(t(M9.hcrApplied, names));
  }
  async control(action) {
    if (action === "stop") return this.stop();
    if (action === "hotReplace") return this.redefine(this.live().session, true);
    if (action === "clearCoverage") return this.clearCoverage();
    if (action === "stopAll") {
      await Promise.all(this.sessions.map((s) => this.end(s)));
      return;
    }
    if (action === "restart") {
      const relaunch = this.focused?.relaunch;
      if (relaunch) await relaunch();
      return;
    }
    const { session, dap } = this.live();
    const threadId = session.stopped?.threadId ?? session.threads[0]?.id;
    if (action === "pause") {
      const threads = ((await dap.request("threads")).threads ?? []).map((t2) => t2.id);
      await dap.request("pause", { threadId: threadId ?? threads[0] });
      return;
    }
    const command = { continue: "continue", next: "next", stepIn: "stepIn", stepOut: "stepOut" }[action];
    if (!command || threadId === void 0) throw new Error(t(M9.cannot, action));
    session.state = "running";
    session.stopped = null;
    this.publish();
    await dap.request(command, { threadId });
  }
  /** Stops the focused session. */
  async stop() {
    if (this.focused) await this.end(this.focused);
  }
  async end(session) {
    if (session.state === "ended" || session.ending) return;
    session.ending = true;
    const dap = session.dap;
    if (dap) await dap.request("disconnect", { terminateDebuggee: !session.attached, restart: false }, 4e3).catch(() => {
    });
    this.finish(session);
  }
  /** Looks at another thread's stack. */
  async selectThread(threadId) {
    const { session } = this.live();
    if (session.state !== "stopped" || !session.stopped) return;
    const frames = await this.frames(session, threadId);
    if (!frames.length && session.dap) {
      await session.dap.request("pause", { threadId });
      return;
    }
    session.stopped = { ...session.stopped, threadId, frames, frameId: frames[0]?.id ?? null };
    this.publish();
  }
  selectFrame(frameId) {
    const stopped = this.focused?.stopped;
    if (!stopped || !stopped.frames.some((f) => f.id === frameId)) return;
    stopped.frameId = frameId;
    this.publish();
  }
  async scopes(frameId) {
    const { dap } = this.live();
    return ((await dap.request("scopes", { frameId })).scopes ?? []).map((s) => ({ name: String(s.name), variablesReference: Number(s.variablesReference), expensive: !!s.expensive }));
  }
  async variables(reference) {
    const { dap } = this.live();
    const list = (await dap.request("variables", { variablesReference: reference })).variables ?? [];
    let budget = 40;
    for (const v of list) {
      if (!v.presentationHint?.lazy || !v.variablesReference || budget-- <= 0) continue;
      const real2 = ((await dap.request("variables", { variablesReference: v.variablesReference }, 5e3).catch(() => null))?.variables ?? [])[0];
      if (real2) {
        v.value = real2.value;
        v.variablesReference = real2.variablesReference ?? 0;
        v.type = real2.type ?? v.type;
      }
    }
    return list.map((v) => ({
      name: String(v.name),
      value: String(v.value ?? ""),
      type: String(v.type ?? ""),
      variablesReference: Number(v.variablesReference ?? 0),
      ...v.evaluateName ? { evaluateName: String(v.evaluateName) } : {}
    }));
  }
  async evaluate(expression, context, frameId) {
    const { session, dap } = this.live();
    const frame = frameId ?? session.stopped?.frameId ?? void 0;
    const body = await dap.request("evaluate", { expression, context, ...frame !== void 0 && frame !== null ? { frameId: frame } : {} });
    return { result: String(body.result ?? ""), type: String(body.type ?? ""), variablesReference: Number(body.variablesReference ?? 0) };
  }
  async setVariable(reference, name, value) {
    const { dap } = this.live();
    return String((await dap.request("setVariable", { variablesReference: reference, name, value })).value ?? value);
  }
  dispose() {
    if (this.publishTimer) clearTimeout(this.publishTimer);
    if (this.outputTimer) clearTimeout(this.outputTimer);
    for (const session of this.sessions) {
      if (session.state === "ended") continue;
      void session.dap?.request("disconnect", { terminateDebuggee: !session.attached, restart: false }, 2e3).catch(() => {
      });
      setTimeout(() => session.dap?.close(), 500).unref?.();
      session.server?.close();
    }
  }
};

// src/worker/clipboard.ts
import { spawn as spawn2 } from "node:child_process";
var utf8 = (text) => Buffer.from(text, "utf8");
function writers(platform) {
  if (platform === "win32") {
    const script = "[Console]::InputEncoding=[Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())";
    return [{ command: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-Command", script], input: utf8 }];
  }
  if (platform === "darwin") return [{ command: "pbcopy", args: [], input: utf8 }];
  return [
    { command: "wl-copy", args: [], input: utf8 },
    { command: "xclip", args: ["-selection", "clipboard"], input: utf8 },
    { command: "xsel", args: ["--clipboard", "--input"], input: utf8 }
  ];
}
function run2(writer, text) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (!done) resolve(ok);
      done = true;
    };
    try {
      const child = spawn2(writer.command, writer.args, { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
      child.on("error", () => finish(false));
      child.on("exit", (code) => finish(code === 0));
      child.stdin.on("error", () => finish(false));
      child.stdin.end(writer.input(text));
      setTimeout(() => {
        child.kill();
        finish(false);
      }, 5e3).unref();
    } catch {
      finish(false);
    }
  });
}
async function writeClipboard(text, platform = process.platform) {
  for (const writer of writers(platform)) if (await run2(writer, text)) return true;
  return false;
}

// src/worker/agentWatch.ts
import { readFileSync as readFileSync6 } from "node:fs";
import path16 from "node:path";
import { fileURLToPath as fileURLToPath4 } from "node:url";
var EDIT_TOOLS = /* @__PURE__ */ new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
var WAIT_IN_HOOK_MS = 1500;
var QUIET_MS = 700;
var SETTLE_LIMIT_MS = 15e3;
function editedJavaFiles(tool, input) {
  if (!EDIT_TOOLS.has(tool)) return [];
  const file = input?.file_path;
  return typeof file === "string" && /\.java$/i.test(file) ? [file] : [];
}
function errorsOf(files) {
  const out = /* @__PURE__ */ new Map();
  for (const file of files) {
    for (const d of file.diagnostics) {
      if ((d.severity ?? 1) !== 1) continue;
      const code = d.code === void 0 || d.code === null ? void 0 : String(d.code);
      const base = `${file.uri.toLowerCase()}|${code ?? ""}|${d.message}`;
      let key2 = base;
      for (let n = 2; out.has(key2); n++) key2 = `${base}#${n}`;
      out.set(key2, { uri: file.uri, line: d.range.start.line, character: d.range.start.character, message: String(d.message), code });
    }
  }
  return out;
}
function introduced(before, after) {
  return [...after].filter(([key2]) => !before.has(key2)).map(([, entry]) => entry);
}
function reportText(errors, relative, source) {
  const byFile = /* @__PURE__ */ new Map();
  for (const e of errors) {
    const file = fileURLToPath4(e.uri);
    const entry = byFile.get(file) ?? { path: relative(file), problems: [] };
    entry.problems.push({ line: e.line + 1, column: e.character + 1, severity: "error", message: e.message, code: e.code, text: source(file)?.split(/\r?\n/)[e.line] });
    byFile.set(file, entry);
  }
  return [
    "Java language server (Orca plugin): your last edit left new compile errors. This tool call was not run so that you see them first. Fix them, or make the call again to go ahead anyway.",
    "",
    problemsText([...byFile.values()], { scope: "the project", max: 30, includeWarnings: false })
  ].join("\n");
}
var sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function settle(hub, since) {
  const deadline = since + SETTLE_LIMIT_MS;
  while (Date.now() < deadline) {
    await sleep(150);
    if (hub.filesFlushedAt >= since && Date.now() - Math.max(hub.diagnosticsAt, hub.filesFlushedAt) >= QUIET_MS) return;
  }
}
function createAgentWatch(host) {
  const sessions = /* @__PURE__ */ new Map();
  const sessionOf = (event) => {
    const key2 = event.terminalId ?? `${event.agent}:${event.workspaceId ?? ""}`;
    let session = sessions.get(key2);
    if (!session) {
      session = { baselines: /* @__PURE__ */ new Map(), check: null, version: 0, report: null, editStartedAt: 0 };
      sessions.set(key2, session);
      while (sessions.size > 50) sessions.delete(sessions.keys().next().value);
    }
    return session;
  };
  const hubOf = (file) => [...host.hubs()].find((hub) => inside(hub.root, file));
  async function before(event) {
    if (!await host.enabled()) return;
    const session = sessionOf(event);
    if (session.check) await Promise.race([session.check, sleep(WAIT_IN_HOOK_MS)]);
    if (session.report) {
      const report = session.report;
      session.report = null;
      host.log(`[agent] told ${event.agent} (${event.terminalId ?? "?"}) about new compile errors, instead of running ${event.tool}`);
      return { deny: report };
    }
    const files = editedJavaFiles(event.tool, event.input);
    if (files.length) session.editStartedAt = Date.now();
    for (const file of files) {
      const hub = hubOf(path16.resolve(file));
      if (!hub) {
        host.startFor?.(path16.resolve(file));
        continue;
      }
      hub.idleSince = Date.now();
      if (hub.ready && !session.baselines.has(hub)) session.baselines.set(hub, errorsOf(hub.problems(1e5).files));
    }
  }
  function after(event) {
    const session = sessions.get(event.terminalId ?? `${event.agent}:${event.workspaceId ?? ""}`);
    if (!session) return;
    const hubs2 = new Set(editedJavaFiles(event.tool, event.input).map((file) => hubOf(path16.resolve(file))).filter((hub) => !!hub && session.baselines.has(hub)));
    if (!hubs2.size) return;
    const version = ++session.version;
    const since = session.editStartedAt || Date.now();
    const check = (async () => {
      await Promise.all([...hubs2].map((hub) => settle(hub, since)));
      if (version !== session.version) return;
      const found = [];
      for (const [hub, baseline] of session.baselines) {
        found.push(...introduced(baseline, errorsOf(hub.problems(1e5).files)));
        session.baselines.delete(hub);
      }
      host.log(`[agent] ${event.agent} edited ${[...hubs2].map((h) => path16.basename(h.root)).join(", ")}: ${found.length} new compile error(s) after ${Date.now() - since} ms`);
      if (!found.length) return;
      const sample = fileURLToPath4(found[0].uri);
      const workspace = await host.workspaceOf(sample).catch(() => null);
      const texts = /* @__PURE__ */ new Map();
      const source = (file) => {
        if (!texts.has(file)) {
          try {
            texts.set(file, readFileSync6(file, "utf8"));
          } catch {
            texts.set(file, void 0);
          }
        }
        return texts.get(file);
      };
      session.report = reportText(found, (file) => workspace && inside(workspace, file) ? path16.relative(workspace, file).split(path16.sep).join("/") : file, source);
    })().finally(() => {
      if (session.check === check) session.check = null;
    });
    session.check = check;
  }
  return { before, after };
}

// src/worker/viewStates.ts
import { mkdirSync as mkdirSync4, readFileSync as readFileSync7, writeFileSync as writeFileSync3 } from "node:fs";
import path17 from "node:path";
var MAX_FILES2 = 300;
var WRITE_DELAY_MS = 2e3;
var ViewStates = class _ViewStates {
  constructor(file) {
    this.file = file;
  }
  file;
  entries = null;
  timer = null;
  load() {
    if (this.entries) return this.entries;
    try {
      const parsed = JSON.parse(readFileSync7(this.file, "utf8"));
      this.entries = new Map(Array.isArray(parsed) ? parsed.filter((e) => Array.isArray(e) && typeof e[0] === "string") : []);
    } catch {
      this.entries = /* @__PURE__ */ new Map();
    }
    return this.entries;
  }
  static key(file) {
    return path17.resolve(file).toLowerCase();
  }
  get(file) {
    return this.load().get(_ViewStates.key(file)) ?? null;
  }
  set(file, state) {
    const entries = this.load();
    const key2 = _ViewStates.key(file);
    entries.delete(key2);
    if (state !== null && JSON.stringify(state).length < 2e5) entries.set(key2, state);
    while (entries.size > MAX_FILES2) entries.delete(entries.keys().next().value);
    this.timer ??= setTimeout(() => this.flush(), WRITE_DELAY_MS);
  }
  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.entries) return;
    try {
      mkdirSync4(path17.dirname(this.file), { recursive: true });
      writeFileSync3(this.file, JSON.stringify([...this.entries]));
    } catch {
    }
  }
};

// src/worker/changedLines.ts
import { execFile } from "node:child_process";
import { mkdtemp, realpath as realpath3, rm as rm4, writeFile as writeFile5 } from "node:fs/promises";
import os7 from "node:os";
import path18 from "node:path";
function hunkRanges(diff) {
  const out = [];
  for (const m of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]);
    const count = m[2] === void 0 ? 1 : Number(m[2]);
    if (count > 0) out.push({ start: start - 1, end: start - 1 + count - 1 });
  }
  return out;
}
function git(args, cwd, okCodes = [0], timeout = 1500) {
  return new Promise((resolve, reject) => {
    execFile("git", ["-C", cwd, ...args], { cwd: os7.tmpdir(), maxBuffer: 32 * 1024 * 1024, timeout, windowsHide: true }, (error, stdout) => {
      const code = error ? error.code ?? 1 : 0;
      if (error && !okCodes.includes(Number(code))) return reject(error);
      resolve(String(stdout));
    });
  });
}
async function changedLines(file, text) {
  let top;
  let old;
  try {
    top = (await git(["rev-parse", "--show-toplevel"], path18.dirname(file))).trim();
    top = await realpath3(top);
    const relative = path18.relative(top, await realpath3(file)).split(path18.sep).join("/");
    if (!relative || relative.startsWith("..")) return null;
    old = await git(["show", `HEAD:${relative}`], top);
  } catch {
    return null;
  }
  const dir = await mkdtemp(path18.join(os7.tmpdir(), "orca-java-diff-"));
  try {
    const before = path18.join(dir, "before.java");
    const after = path18.join(dir, "after.java");
    await writeFile5(before, old);
    await writeFile5(after, text);
    const diff = await git(["diff", "--no-index", "--no-color", "--no-ext-diff", "-U0", "--ignore-cr-at-eol", before, after], dir, [0, 1]);
    return hunkRanges(diff);
  } catch {
    return null;
  } finally {
    await rm4(dir, { recursive: true, force: true }).catch(() => {
    });
  }
}
async function changedJavaFiles(root, limit = 200) {
  let top;
  let status;
  try {
    top = (await git(["rev-parse", "--show-toplevel"], root)).trim();
    status = await git(["-c", "core.quotepath=off", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames", "--", "."], root, [0], 1e4);
  } catch {
    return null;
  }
  const entries = status.split("\0").filter((e) => e.length > 3 && e.endsWith(".java"));
  const files = [];
  for (const entry of entries.slice(0, limit)) {
    const code = entry.slice(0, 2);
    const relative = entry.slice(3);
    const before = code === "??" || code.includes("A") ? null : await git(["show", `HEAD:${relative}`], top, [0], 5e3).catch(() => null);
    files.push({ path: path18.join(top, ...relative.split("/")), relative, before, deleted: code.includes("D") });
  }
  return { files, truncated: entries.length > limit };
}

// src/worker/apiDiff.ts
var TYPE_HEADER = /(?:^|[\s;{}])((?:(?:public|protected|private|static|final|abstract|sealed|non-sealed|strictfp)\s+)*)(class|interface|enum|record|@interface)\s+([A-Za-z_$][\w$]*)/g;
function stripAnnotations(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "@" && /[A-Za-z_]/.test(text[i + 1] ?? "") && !text.startsWith("@interface", i)) {
      let j = i + 1;
      while (j < text.length && /[\w$.]/.test(text[j])) j++;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === "(") {
        let depth = 0;
        for (; j < text.length; j++) {
          if (text[j] === "(") depth++;
          else if (text[j] === ")" && --depth === 0) {
            j++;
            break;
          }
        }
      }
      out += " ";
      i = j - 1;
    } else out += text[i];
  }
  return out;
}
function outsideParens(text) {
  let out = "";
  let depth = 0;
  for (const c of text) {
    if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0) out += c;
  }
  return out;
}
function topLevelSplit(text) {
  const parts = [];
  let depth = 0;
  let current2 = "";
  let previous = "";
  for (const c of text) {
    if ("<([{".includes(c)) depth++;
    else if (">)]}".includes(c) && !(c === ">" && previous === "-")) depth--;
    previous = c;
    if (c === "," && depth === 0) {
      parts.push(current2);
      current2 = "";
    } else current2 += c;
  }
  if (current2.trim()) parts.push(current2);
  return parts;
}
var squash = (text) => text.replace(/\s+/g, " ").replace(/([<([]) /g, "$1").replace(/ ([>)\],])/g, "$1").replace(/ ?, ?/g, ", ").replace(/ ?\.\.\. ?/g, "... ").trim();
function memberSignature(raw, typeName, inInterface) {
  const text = squash(stripAnnotations(raw).replace(/\bdefault\b(?=[^(]*\()/, ""));
  if (!text || /^(static|\{)$/.test(text)) return null;
  const visible = /\b(public|protected)\b/.test(text) || inInterface && !/\bprivate\b/.test(text);
  if (!visible) return null;
  const paren = text.indexOf("(");
  const implied = inInterface ? ["public", "abstract"] : [];
  const keep = (mods2, field = false) => mods2.split(" ").filter((m) => ["public", "protected", "static", "abstract", "final"].includes(m) && !implied.includes(m) && !(field && inInterface && (m === "static" || m === "final"))).join(" ");
  if (paren >= 0 && !text.slice(0, paren).includes("=")) {
    const head = text.slice(0, paren).trim();
    const close = text.lastIndexOf(")");
    const params = topLevelSplit(text.slice(paren + 1, close)).map((p) => p.trim().replace(/\bfinal\s+/g, "")).map((p) => p.replace(/\s+[A-Za-z_$][\w$]*(\[\])*$/, (m) => m.match(/\[\]/g)?.join("") ?? ""));
    const throwsPart = /\bthrows\s+(.+)$/.exec(text.slice(close + 1))?.[1];
    const words2 = head.split(" ");
    const name2 = words2.pop();
    const mods2 = words2.filter((w) => /^(public|protected|private|static|abstract|final|synchronized|native|default)$/.test(w));
    const rest = words2.slice(mods2.length).join(" ");
    const signature = `${keep(mods2.join(" "))} ${rest} ${name2}(${params.join(", ")})${throwsPart ? ` throws ${squash(throwsPart)}` : ""}`;
    return squash(signature.replace(new RegExp(`^(\\S+ )*${typeName}\\(`), (m) => m));
  }
  const declaration = text.replace(/=.*$/, "").trim();
  const words = declaration.split(" ");
  const name = words.pop();
  if (!name || !/^[A-Za-z_$][\w$]*$/.test(name)) return null;
  const mods = words.filter((w) => /^(public|protected|private|static|final|transient|volatile)$/.test(w));
  if (words.length === mods.length) return null;
  return squash(`${keep(mods.join(" "), true)} ${words.slice(mods.length).join(" ")} ${name}`);
}
function apiSurface(source) {
  const text = blank(source, true);
  const surface = /* @__PURE__ */ new Map();
  const stack = [];
  const headers = [];
  for (const m of text.matchAll(TYPE_HEADER)) headers.push({ at: (m.index ?? 0) + m[0].length, name: m[3], kind: m[2], visible: /\b(public|protected)\b/.test(m[1]) });
  let depth = 0;
  let start = 0;
  let pendingType = null;
  let parens = 0;
  let initializer = null;
  const addConstants = (top, segment) => {
    top.constants = false;
    for (const constant of topLevelSplit(segment)) {
      const name = /^\s*([A-Za-z_$][\w$]*)/.exec(stripAnnotations(constant))?.[1];
      if (name && top.visible) surface.get(top.name)?.add(`constant ${name}`);
    }
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    while (headers.length && headers[0].at <= i) pendingType = headers.shift();
    if (c === "(") parens++;
    else if (c === ")") parens--;
    if (parens > 0) continue;
    if (initializer !== null) {
      if (c === "{") depth++;
      else if (c === "}" && --depth === initializer) initializer = null;
      continue;
    }
    const top = stack[stack.length - 1];
    const inBody = top && depth === top.depth;
    if (top?.constants && depth >= top.depth && !pendingType) {
      if (c === "{") depth++;
      else if (c === "}" && depth > top.depth) depth--;
      else if ((c === ";" || c === "}") && depth === top.depth) {
        addConstants(top, text.slice(start, i));
        if (c === "}") {
          depth--;
          stack.pop();
        }
        start = i + 1;
      }
      continue;
    }
    if (c === "{") {
      if (pendingType) {
        const outer = stack.map((s) => s.name).join(".");
        const name = outer ? `${outer}.${pendingType.name}` : pendingType.name;
        const visible = (pendingType.visible || top?.kind === "interface") && (stack.length === 0 || top.visible);
        stack.push({ name, depth: depth + 1, kind: pendingType.kind, visible, constants: pendingType.kind === "enum" });
        if (visible && !surface.has(name)) surface.set(name, /* @__PURE__ */ new Set());
        if (visible && pendingType.kind === "record") {
          const components = /^\s*(?:<[^{]*?>)?\s*\(([^{]*?)\)/.exec(text.slice(pendingType.at, i))?.[1] ?? "";
          for (const component of topLevelSplit(components)) {
            const words = squash(stripAnnotations(component)).split(" ");
            const field = words.pop();
            if (field && words.length) surface.get(name).add(`public ${words.join(" ")} ${field}()`);
          }
        }
        pendingType = null;
      } else if (inBody && outsideParens(text.slice(start, i)).includes("=")) {
        initializer = depth;
        depth++;
        continue;
      } else if (inBody) {
        const signature = memberSignature(text.slice(start, i), top.name.split(".").pop(), top.kind === "interface" || top.kind === "@interface");
        if (signature && top.visible) surface.get(top.name)?.add(signature);
      }
      depth++;
      start = i + 1;
    } else if (c === "}") {
      depth--;
      if (top && depth < top.depth) stack.pop();
      start = i + 1;
    } else if (c === ";" && inBody) {
      const segment = text.slice(start, i);
      for (const part of topLevelSplit(segment).map((p, n, all) => n === 0 ? p : `${all[0].replace(/[A-Za-z_$][\w$]*\s*(=.*)?$/, "").trim()} ${p.trim()}`)) {
        const signature = memberSignature(part, top.name.split(".").pop(), top.kind === "interface" || top.kind === "@interface");
        if (signature && top.visible) surface.get(top.name)?.add(signature);
      }
      start = i + 1;
    }
  }
  return surface;
}
function apiChanges(before, after) {
  const a = before === null ? /* @__PURE__ */ new Map() : apiSurface(before);
  const b = after === null ? /* @__PURE__ */ new Map() : apiSurface(after);
  const out = [];
  for (const [type, members] of a) {
    if (!b.has(type)) {
      out.push({ type, kind: "typeRemoved" });
      continue;
    }
    for (const m of members) if (!b.get(type).has(m)) out.push({ type, kind: "removed", member: m });
  }
  for (const [type, members] of b) {
    if (!a.has(type)) {
      out.push({ type, kind: "typeAdded" });
      continue;
    }
    for (const m of members) if (!a.get(type).has(m)) out.push({ type, kind: "added", member: m });
  }
  return out;
}
function apiChangesText(files) {
  if (!files.length) return "No changes to the public API since the last commit.";
  const lines2 = ["Public API changes since the last commit (public and protected members; parameter names, annotations and bodies not compared):"];
  for (const file of files) {
    lines2.push("", file.relative);
    for (const c of file.changes) {
      if (c.kind === "typeAdded") lines2.push(`  + type ${c.type}`);
      else if (c.kind === "typeRemoved") lines2.push(`  - type ${c.type}`);
      else lines2.push(`  ${c.kind === "added" ? "+" : "-"} ${c.type}: ${c.member}`);
    }
  }
  return lines2.join("\n");
}

// src/worker/ciConfig.ts
import { existsSync as existsSync14, readdirSync as readdirSync6, readFileSync as readFileSync8 } from "node:fs";
import path19 from "node:path";
var PROGRAM = /^(?:\.\/|\.\\)?(mvnw(?:\.cmd)?|mvn|gradlew(?:\.bat)?|gradle)(?=\s|$)/;
function buildCommandsIn(script) {
  const out = [];
  const joined2 = script.replace(/\\\r?\n\s*/g, " ");
  for (const line of joined2.split(/\r?\n/)) {
    for (const raw of line.split(/&&|;|\|\|/)) {
      const part = raw.trim().replace(/^(?:xvfb-run(?:\s+-a)?|time|sudo|env(?:\s+\w+=\S+)*)\s+/, "");
      const m = PROGRAM.exec(part);
      if (!m) continue;
      const goals = part.slice(m[0].length).trim().replace(/\s+/g, " ");
      if (goals && validGoals(goals) && !/[!%'"\\*~^]/.test(goals)) out.push({ tool: m[1].startsWith("mvn") ? "maven" : "gradle", goals });
    }
  }
  return out;
}
var unquote = (value) => value.trim().replace(/^['"]|['"]$/g, "");
var inlineList = (value) => value.trim().startsWith("[") ? value.trim().replace(/^\[|\]$/g, "").split(",").map(unquote).filter(Boolean) : [unquote(value)].filter(Boolean);
var indentOf = (line) => line.length - line.trimStart().length;
function valuesOf(lines2, key2) {
  const out = [];
  const re = new RegExp(`^(\\s*)(?:-\\s+)?${key2.replace(/[-.]/g, "\\$&")}:\\s*(.*)$`);
  for (let i = 0; i < lines2.length; i++) {
    const m = re.exec(lines2[i]);
    if (!m) continue;
    const value = m[2].replace(/\s+#.*$/, "");
    if (value.trim()) {
      out.push(...inlineList(value));
      continue;
    }
    for (let j = i + 1; j < lines2.length && (indentOf(lines2[j]) > m[1].length || !lines2[j].trim()); j++) {
      const item = /^\s*-\s+(.+)$/.exec(lines2[j]);
      if (item) out.push(unquote(item[1].replace(/\s+#.*$/, "")));
    }
  }
  return out;
}
function parseGithubWorkflow(text, readFile5 = () => null) {
  const lines2 = text.split(/\r?\n/);
  const java = /* @__PURE__ */ new Set();
  for (const value of valuesOf(lines2, "java-version")) {
    const matrix = /^\$\{\{\s*matrix\.([\w-]+)\s*\}\}$/.exec(value);
    if (matrix) for (const v of valuesOf(lines2, matrix[1])) java.add(v);
    else if (!value.includes("${{")) java.add(value);
  }
  for (const file of valuesOf(lines2, "java-version-file")) {
    const version = readFile5(file)?.trim().split(/\r?\n/)[0]?.replace(/^java\s+/, "");
    if (version) java.add(version);
  }
  const commands = [];
  for (let i = 0; i < lines2.length; i++) {
    const m = /^(\s*)(?:-\s+)?run:\s*(.*)$/.exec(lines2[i]);
    if (!m) continue;
    if (m[2].trim() && !/^[|>][-+]?\s*$/.test(m[2].trim())) {
      commands.push(...buildCommandsIn(unquote(m[2].replace(/\s+#.*$/, ""))));
      continue;
    }
    const block = [];
    for (let j = i + 1; j < lines2.length && (indentOf(lines2[j]) > m[1].length + (lines2[i].trimStart().startsWith("-") ? 2 : 0) || !lines2[j].trim()); j++) block.push(lines2[j]);
    commands.push(...buildCommandsIn(block.join("\n")));
  }
  return { java: [...java], commands };
}
function parseGitlabCi(text) {
  const lines2 = text.split(/\r?\n/);
  const java = /* @__PURE__ */ new Set();
  for (const image of [...valuesOf(lines2, "image"), ...valuesOf(lines2, "name")]) {
    const m = /(?:temurin|jdk|openjdk|corretto|zulu|java)[-:]?(\d+)/i.exec(image);
    if (m && /maven|gradle|jdk|java|temurin|corretto|zulu/i.test(image)) java.add(m[1]);
  }
  const commands = [];
  for (const key2 of ["script", "before_script"]) for (const line of valuesOf(lines2, key2)) commands.push(...buildCommandsIn(line));
  return { java: [...java], commands };
}
function repositoryRoot(start) {
  for (let dir = path19.resolve(start), depth = 0; depth < 8; depth++) {
    if (existsSync14(path19.join(dir, ".git"))) return dir;
    const up = path19.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return path19.resolve(start);
}
function readCiConfigs(projectRoot2) {
  const root = repositoryRoot(projectRoot2);
  const read = (relative) => {
    try {
      return readFileSync8(path19.join(root, relative), "utf8");
    } catch {
      return null;
    }
  };
  const out = [];
  const workflows = path19.join(root, ".github", "workflows");
  let names = [];
  try {
    names = readdirSync6(workflows).filter((n) => /\.ya?ml$/i.test(n)).sort();
  } catch {
  }
  for (const name of names.slice(0, 30)) {
    const relative = `.github/workflows/${name}`;
    const text = read(relative);
    if (!text) continue;
    const parsed = parseGithubWorkflow(text, read);
    if (parsed.java.length || parsed.commands.length) out.push({ file: relative, ...parsed });
  }
  const gitlab = read(".gitlab-ci.yml");
  if (gitlab) {
    const parsed = parseGitlabCi(gitlab);
    if (parsed.java.length || parsed.commands.length) out.push({ file: ".gitlab-ci.yml", ...parsed });
  }
  return out;
}
function majorOf(version) {
  const m = /^(\d+)(?:\.(\d+))?/.exec(version.trim());
  if (!m) return null;
  return m[1] === "1" && m[2] ? Number(m[2]) : Number(m[1]);
}

// src/worker/editorConfig.ts
import { existsSync as existsSync15, readFileSync as readFileSync9 } from "node:fs";
import path20 from "node:path";
function parseEditorConfig(text) {
  let root = false;
  const sections = [];
  let current2 = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const header = /^\[(.*)\]$/.exec(line);
    if (header) {
      current2 = { glob: header[1], props: {} };
      sections.push(current2);
      continue;
    }
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key2 = line.slice(0, eq).trim().toLowerCase();
    const value = line.slice(eq + 1).trim().toLowerCase();
    if (current2) current2.props[key2] = value;
    else if (key2 === "root") root = value === "true";
  }
  return { root, sections };
}
var MAX_GLOB_SEQUENCES = 64;
var MAX_GLOB_PATH = 4096;
function globSequences(glob) {
  let sequences = [[]];
  const add = (tokens) => sequences.forEach((s) => s.push(...tokens));
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        add([{ kind: "globstar" }]);
        i++;
      } else add([{ kind: "star" }]);
    } else if (c === "?") add([{ kind: "one" }]);
    else if (c === "{") {
      const close = glob.indexOf("}", i);
      if (close < 0) {
        add([{ kind: "char", ch: c }]);
        continue;
      }
      const body = glob.slice(i + 1, close);
      i = close;
      const range = /^(-?\d+)\.\.(-?\d+)$/.exec(body);
      if (range) {
        const [a, b] = [Number(range[1]), Number(range[2])];
        add([{ kind: "range", lo: Math.min(a, b), hi: Math.max(a, b) }]);
        continue;
      }
      const options = body.split(",").map((part) => [...part].map((ch) => ch === "*" ? { kind: "star" } : { kind: "char", ch }));
      if (sequences.length * options.length > MAX_GLOB_SEQUENCES) return null;
      sequences = sequences.flatMap((s) => options.map((option) => [...s, ...option]));
    } else if (c === "[") {
      const close = glob.indexOf("]", i);
      if (close < 0) {
        add([{ kind: "char", ch: c }]);
        continue;
      }
      try {
        add([{ kind: "class", re: new RegExp(`^[${glob.slice(i + 1, close).replace(/^!/, "^").replace(/\\/g, "\\\\")}]$`) }]);
      } catch {
        return null;
      }
      i = close;
    } else add([{ kind: "char", ch: c }]);
  }
  return sequences;
}
function matchSequence(tokens, text, starts) {
  const n = text.length;
  const seen = /* @__PURE__ */ new Set();
  const go = (t2, p) => {
    for (; ; ) {
      if (t2 === tokens.length) return p === n;
      const key2 = t2 * (n + 1) + p;
      if (seen.has(key2)) return false;
      seen.add(key2);
      const token = tokens[t2];
      switch (token.kind) {
        case "char":
          if (text[p] !== token.ch) return false;
          t2++, p++;
          continue;
        case "one":
          if (p >= n || text[p] === "/") return false;
          t2++, p++;
          continue;
        case "class":
          if (p >= n || !token.re.test(text[p])) return false;
          t2++, p++;
          continue;
        case "star":
        case "globstar":
          if (go(t2 + 1, p)) return true;
          if (p >= n || token.kind === "star" && text[p] === "/") return false;
          p++;
          continue;
        case "range": {
          const digits = /^-?\d+/.exec(text.slice(p))?.[0] ?? "";
          for (let length = digits.length; length > 0; length--) {
            const value = Number(digits.slice(0, length));
            if (value >= token.lo && value <= token.hi && go(t2 + 1, p + length)) return true;
          }
          return false;
        }
      }
    }
  };
  return starts.some((start) => go(0, start));
}
function globRegex(glob) {
  const anchored = glob.includes("/");
  const sequences = globSequences(anchored ? glob.replace(/^\//, "") : glob);
  return {
    test(relative) {
      if (!sequences || relative.length > MAX_GLOB_PATH) return false;
      const starts = [0];
      if (!anchored) {
        for (let i = 0; i < relative.length; i++) if (relative[i] === "/") starts.push(i + 1);
      }
      return sequences.some((tokens) => matchSequence(tokens, relative, starts));
    }
  };
}
function editorConfigProps(file, stopAt) {
  const props = {};
  const top = path20.resolve(stopAt).toLowerCase();
  for (let dir = path20.dirname(path20.resolve(file)); ; dir = path20.dirname(dir)) {
    const config = path20.join(dir, ".editorconfig");
    if (existsSync15(config)) {
      let parsed = null;
      try {
        parsed = parseEditorConfig(readFileSync9(config, "utf8"));
      } catch {
      }
      if (parsed) {
        const relative = path20.relative(dir, file).split(path20.sep).join("/");
        const here = {};
        for (const section of parsed.sections) if (globRegex(section.glob).test(relative)) Object.assign(here, section.props);
        for (const [key2, value] of Object.entries(here)) if (!(key2 in props)) props[key2] = value;
        if (parsed.root) break;
      }
    }
    if (dir.toLowerCase() === top || path20.dirname(dir) === dir) break;
  }
  return props;
}
function editorConfigIndentation(file, stopAt) {
  const props = editorConfigProps(file, stopAt);
  const out = {};
  if (props.indent_style === "space") out.insertSpaces = true;
  else if (props.indent_style === "tab") out.insertSpaces = false;
  const tabWidth = Number(props.tab_width);
  const indentSize = props.indent_size === "tab" ? NaN : Number(props.indent_size);
  if (Number.isInteger(indentSize) && indentSize > 0 && indentSize <= 16) out.indentSize = indentSize;
  if (Number.isInteger(tabWidth) && tabWidth > 0 && tabWidth <= 16) out.tabSize = tabWidth;
  else if (out.indentSize) out.tabSize = out.indentSize;
  if (props.indent_size === "tab" && out.tabSize) out.indentSize = out.tabSize;
  return out;
}
function trimLineEnd(line) {
  const cr = line.endsWith("\r") ? 1 : 0;
  let end = line.length - cr;
  while (end > 0 && (line[end - 1] === " " || line[end - 1] === "	")) end--;
  return end === line.length - cr ? line : line.slice(0, end) + (cr ? "\r" : "");
}
function editorConfigWhitespace(text, props) {
  let out = text;
  if (props.trim_trailing_whitespace === "true") out = out.split("\n").map(trimLineEnd).join("\n");
  if (props.insert_final_newline === "true" && out.length && !out.endsWith("\n")) out += out.includes("\r\n") ? "\r\n" : "\n";
  return out;
}
function parseIntellijCodeStyle(projectXml, configXml) {
  if (!/<option\s+name="USE_PER_PROJECT_SETTINGS"\s+value="true"/.test(configXml)) return {};
  const java = /<codeStyleSettings\s+language="JAVA"\s*>([\s\S]*?)<\/codeStyleSettings>/.exec(projectXml)?.[1] ?? "";
  const indent = /<indentOptions\s*>([\s\S]*?)<\/indentOptions>/.exec(java)?.[1] ?? "";
  const option = (name) => new RegExp(`<option\\s+name="${name}"\\s+value="([^"]*)"`).exec(indent)?.[1];
  const size = (value, fallback) => {
    const n = Number(value);
    return Number.isInteger(n) && n > 0 && n <= 16 ? n : fallback;
  };
  const indentSize = size(option("INDENT_SIZE"), 4);
  return { insertSpaces: option("USE_TAB_CHARACTER") !== "true", indentSize, tabSize: size(option("TAB_SIZE"), option("USE_TAB_CHARACTER") === "true" ? indentSize : 4) };
}
function intellijIndentation(file, stopAt) {
  const top = path20.resolve(stopAt).toLowerCase();
  for (let dir = path20.dirname(path20.resolve(file)); ; dir = path20.dirname(dir)) {
    const styles = path20.join(dir, ".idea", "codeStyles");
    if (existsSync15(path20.join(styles, "Project.xml"))) {
      try {
        return parseIntellijCodeStyle(readFileSync9(path20.join(styles, "Project.xml"), "utf8"), readFileSync9(path20.join(styles, "codeStyleConfig.xml"), "utf8"));
      } catch {
        return {};
      }
    }
    if (dir.toLowerCase() === top || path20.dirname(dir) === dir) return {};
  }
}
function projectIndentation(file, stopAt) {
  const editorConfig = editorConfigIndentation(file, stopAt);
  if (editorConfig.insertSpaces !== void 0 && editorConfig.indentSize !== void 0) return editorConfig;
  return { ...intellijIndentation(file, stopAt), ...editorConfig };
}

// src/worker/trust.ts
import { mkdirSync as mkdirSync5, readFileSync as readFileSync10, renameSync, writeFileSync as writeFileSync4 } from "node:fs";
import path21 from "node:path";
var TrustStore = class {
  constructor(file) {
    this.file = file;
  }
  file;
  // Read every time: several Orca windows (each with its own worker) share the file.
  read() {
    try {
      const parsed = JSON.parse(readFileSync10(this.file, "utf8"));
      if (!Array.isArray(parsed.folders)) return [];
      return parsed.folders.filter((d) => typeof d?.folder === "string" && path21.isAbsolute(d.folder) && typeof d?.trusted === "boolean");
    } catch {
      return [];
    }
  }
  /** The decision for `root`: that of the nearest folder at or above it that has one. */
  get(root) {
    const nearest = this.read().filter((d) => samePath(d.folder, root) || inside(d.folder, root)).sort((a, b) => b.folder.length - a.folder.length)[0];
    return nearest ? nearest.trusted ? "trusted" : "untrusted" : "unknown";
  }
  set(folder, trusted) {
    const decisions = this.read().filter((d) => !samePath(d.folder, folder));
    decisions.push({ folder: path21.resolve(folder), trusted });
    mkdirSync5(path21.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync4(temporary, JSON.stringify({ folders: decisions }, null, 2) + "\n", { mode: 384 });
    renameSync(temporary, this.file);
  }
};

// src/worker/launchConfig.ts
import { existsSync as existsSync16, readFileSync as readFileSync11, statSync as statSync3 } from "node:fs";
import os8 from "node:os";
import path22 from "node:path";
var LAUNCH_FILE = path22.join(".vscode", "launch.json");
var ASK_ARGS = "${command:SpecifyProgramArgs}";
var IGNORED2 = ["javaExec", "preLaunchTask", "postDebugTask", "console", "classPaths", "modulePaths", "sourcePaths", "vmArgsFile", "internalConsoleOptions"];
var joined = (value) => typeof value === "string" ? value : Array.isArray(value) ? value.map((v) => /\s/.test(String(v)) && !/^".*"$/.test(String(v)) ? `"${String(v)}"` : String(v)).join(" ") : void 0;
function launchFolders(root) {
  const folders = [];
  let dir = path22.resolve(root);
  for (let i = 0; i < 4; i++) {
    folders.push(dir);
    if (existsSync16(path22.join(dir, ".git"))) break;
    const parent = path22.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return folders;
}
function readLaunchConfigs(folders) {
  const configs = [];
  const errors = [];
  for (const folder of folders) {
    const file = path22.join(folder, LAUNCH_FILE);
    let text;
    try {
      if (!statSync3(file).isFile()) continue;
      text = readFileSync11(file, "utf8");
    } catch {
      continue;
    }
    let parsed;
    try {
      parsed = parseJsonc(text);
    } catch (error) {
      errors.push(`${file}: ${error.message}`);
      continue;
    }
    const list = Array.isArray(parsed?.configurations) ? parsed.configurations : [];
    for (const raw of list) {
      if (!raw || typeof raw !== "object" || raw.type !== "java" || raw.request !== "launch" && raw.request !== "attach") continue;
      const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : raw.request === "attach" ? "Attach" : String(raw.mainClass ?? "Java");
      const env = raw.env && typeof raw.env === "object" && !Array.isArray(raw.env) ? Object.fromEntries(Object.entries(raw.env).filter(([, v]) => v !== null && v !== void 0).map(([k, v]) => [k, String(v)])) : void 0;
      configs.push({
        name,
        request: raw.request,
        folder,
        file,
        ...typeof raw.mainClass === "string" && raw.mainClass.trim() ? { mainClass: raw.mainClass.trim() } : {},
        ...typeof raw.projectName === "string" && raw.projectName.trim() ? { projectName: raw.projectName.trim() } : {},
        ...joined(raw.args) !== void 0 ? { args: joined(raw.args) } : {},
        ...joined(raw.vmArgs) !== void 0 ? { vmArgs: joined(raw.vmArgs) } : {},
        ...env ? { env } : {},
        ...typeof raw.envFile === "string" ? { envFile: raw.envFile } : {},
        ...typeof raw.cwd === "string" ? { cwd: raw.cwd } : {},
        ...typeof raw.stopOnEntry === "boolean" ? { stopOnEntry: raw.stopOnEntry } : {},
        ...typeof raw.shortenCommandLine === "string" ? { shortenCommandLine: raw.shortenCommandLine } : {},
        ...typeof raw.encoding === "string" ? { encoding: raw.encoding } : {},
        ...typeof raw.hostName === "string" ? { hostName: raw.hostName } : {},
        ...raw.port !== void 0 && Number.isFinite(Number(raw.port)) ? { port: Number(raw.port) } : {},
        ...Number.isFinite(Number(raw.timeout)) && raw.timeout !== void 0 ? { timeout: Number(raw.timeout) } : {},
        ignored: IGNORED2.filter((key2) => key2 in raw && !(key2 === "console" && raw.console === "internalConsole"))
      });
    }
  }
  return { configs, errors };
}
function parseEnvFile(text) {
  const env = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trimStart().startsWith("#")) continue;
    let value = m[2];
    if (/^"[\s\S]*"$/.test(value)) value = value.slice(1, -1).replace(/\\n/g, "\n").replace(/\\"/g, '"');
    else if (/^'[\s\S]*'$/.test(value)) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, "");
    env[m[1]] = value;
  }
  return env;
}
function resolveLaunch(config, context = {}) {
  const env = context.env ?? process.env;
  const file = context.file;
  const fill = (value, what) => {
    if (value === void 0) return void 0;
    return value.replace(/\$\{([^}]+)\}/g, (whole, name) => {
      const needFile = () => {
        if (!file) throw new Error(`${config.name}: ${whole} in ${what} needs a Java file open`);
        return file;
      };
      switch (name) {
        case "workspaceFolder":
        case "workspaceRoot":
          return config.folder;
        case "workspaceFolderBasename":
          return path22.basename(config.folder);
        case "file":
          return needFile();
        case "fileBasename":
          return path22.basename(needFile());
        case "fileBasenameNoExtension":
          return path22.basename(needFile()).replace(/\.[^.]*$/, "");
        case "fileDirname":
          return path22.dirname(needFile());
        case "userHome":
          return os8.homedir();
        case "pathSeparator":
          return path22.sep;
        case "command:SpecifyProgramArgs":
          if (context.askedArgs === void 0) throw new Error(`${config.name}: ${whole} was not answered`);
          return context.askedArgs;
        default: {
          const m = /^env:(.+)$/.exec(name);
          if (m) return env[m[1]] ?? (process.platform === "win32" ? Object.entries(env).find(([k]) => k.toLowerCase() === m[1].toLowerCase())?.[1] : void 0) ?? "";
          throw new Error(`${config.name}: ${whole} in ${what} is not supported here`);
        }
      }
    });
  };
  let mainClass = fill(config.mainClass, "mainClass");
  if (mainClass && /\.java$/i.test(mainClass)) mainClass = `file:${mainClass}`;
  const fromFile = {};
  if (config.envFile) {
    const envFile = path22.resolve(config.folder, fill(config.envFile, "envFile"));
    try {
      Object.assign(fromFile, parseEnvFile((context.readFile ?? ((f) => readFileSync11(f, "utf8")))(envFile)));
    } catch (error) {
      throw new Error(`${config.name}: cannot read envFile ${envFile} (${error.message})`);
    }
  }
  const own2 = Object.fromEntries(Object.entries(config.env ?? {}).map(([k, v]) => [k, fill(v, `env.${k}`) ?? ""]));
  const cwd = fill(config.cwd, "cwd");
  return {
    ...mainClass ? { mainClass } : {},
    ...config.projectName ? { projectName: fill(config.projectName, "projectName") } : {},
    args: fill(config.args, "args") ?? "",
    vmArgs: fill(config.vmArgs, "vmArgs") ?? "",
    // The env entries win over the envFile.
    env: { ...fromFile, ...own2 },
    cwd: cwd ? path22.resolve(config.folder, cwd) : config.folder,
    stopOnEntry: config.stopOnEntry === true,
    ...config.shortenCommandLine ? { shortenCommandLine: config.shortenCommandLine } : {},
    ...config.encoding ? { encoding: config.encoding } : {},
    hostName: fill(config.hostName, "hostName") || "localhost",
    port: config.port ?? 5005,
    timeout: config.timeout ?? 3e4
  };
}
var asksForArgs = (config) => (config.args ?? "").includes(ASK_ARGS);
function newLaunchFile(mainClass, projectName) {
  const config = {
    version: "0.2.0",
    configurations: [
      { type: "java", name: mainClass.split(".").pop(), request: "launch", mainClass, projectName, args: "", vmArgs: "", env: {} },
      { type: "java", name: "Attach (port 5005)", request: "attach", hostName: "localhost", port: 5005 }
    ]
  };
  return `${JSON.stringify(config, null, 2)}
`;
}
function addToLaunchFile(text, mainClass, projectName) {
  const entry = JSON.stringify({ type: "java", name: mainClass.split(".").pop(), request: "launch", mainClass, projectName, args: "", vmArgs: "", env: {} }, null, 2).replace(/\n/g, "\n    ");
  const m = /"configurations"\s*:\s*\[/.exec(text);
  if (!m) return null;
  const at = m.index + m[0].length;
  const rest = text.slice(at);
  const empty = /^\s*\]/.test(rest);
  return `${text.slice(0, at)}
    ${entry}${empty ? `
  ${rest.trimStart()}` : `,${rest}`}`;
}

// src/worker/main.ts
var M10 = messages({
  restarting: { en: "Restarting Java language server\u2026", zh: "\u6B63\u5728\u91CD\u65B0\u555F\u52D5 Java \u8A9E\u8A00\u4F3A\u670D\u5668\u2026" },
  notInWorkspace: { en: "{0} is not inside any Orca workspace", zh: "{0} \u4E0D\u5728\u4EFB\u4F55 Orca \u5DE5\u4F5C\u5340\u5167" },
  fileExists: { en: "{0} already exists", zh: "{0} \u5DF2\u7D93\u5B58\u5728" },
  configChanged: { en: "launch.json changed; choose the configuration again", zh: "launch.json \u5DF2\u8B8A\u66F4\uFF0C\u8ACB\u91CD\u65B0\u9078\u64C7\u8A2D\u5B9A" },
  launchFileOdd: { en: 'Could not find "configurations" in {0}; add it there yourself', zh: '\u5728 {0} \u88E1\u627E\u4E0D\u5230 "configurations"\uFF0C\u8ACB\u81EA\u5DF1\u52A0\u4E0A' },
  fileInvalid: { en: "The file is too large or its content is not valid", zh: "\u6A94\u6848\u592A\u5927\u6216\u5167\u5BB9\u7121\u6548" },
  noWorkspace: { en: "No current Orca workspace found. Select a workspace on the left first", zh: "\u627E\u4E0D\u5230\u76EE\u524D\u7684 Orca \u5DE5\u4F5C\u5340\uFF0C\u8ACB\u5148\u5728\u5DE6\u5074\u9078\u64C7\u5DE5\u4F5C\u5340" },
  fileNotInWorkspace: {
    en: "This Java file was not found in the workspace {0} (save a new, unsaved file first)",
    zh: "\u5728\u5DE5\u4F5C\u5340 {0} \u627E\u4E0D\u5230\u9019\u500B Java \u6A94\uFF08\u672A\u5132\u5B58\u7684\u65B0\u6A94\u6848\u8ACB\u5148\u5B58\u6A94\uFF09"
  },
  emptyFile: {
    en: 'An empty Java file: Orca does not tell the editor which file it is, so it is recognized by its package and class. Write them with the Source editor, or create files with "New Java Class\u2026" (F1 in a Java tab)',
    zh: "\u7A7A\u7684 Java \u6A94\uFF1AOrca \u4E0D\u6703\u544A\u8A34\u7DE8\u8F2F\u5668\u9019\u662F\u54EA\u500B\u6A94\u6848\uFF0C\u8981\u9760 package \u548C\u985E\u5225\u540D\u7A31\u8FA8\u8A8D\u3002\u8ACB\u5148\u7528 Source \u7DE8\u8F2F\u5668\u5BEB\u4E0A\uFF0C\u6216\u5728 Java \u5206\u9801\u6309 F1 \u7528\u300C\u65B0\u589E Java \u985E\u5225\u2026\u300D\u5EFA\u7ACB\u6A94\u6848"
  },
  cannotOpen: { en: "Cannot open {0}", zh: "\u7121\u6CD5\u958B\u555F {0}" },
  fileNotFound: { en: "File not found: {0}", zh: "\u627E\u4E0D\u5230\u6A94\u6848 {0}" },
  notAttached: { en: "This tab is not attached", zh: "\u9019\u500B\u5206\u9801\u9084\u6C92\u6709\u9023\u4E0A Java \u8A9E\u8A00\u4F3A\u670D\u5668" },
  frameworks: { en: "Built on ({0}): {1}", zh: "\u4F7F\u7528\u7684\u6846\u67B6\uFF08{0}\uFF09\uFF1A{1}" },
  ciConfig: { en: "CI ({0}): JDK {1}; {2}", zh: "CI\uFF08{0}\uFF09\uFF1AJDK {1}\uFF1B{2}" },
  ciJdkDiffers: {
    en: "\u26A0 This machine builds with JDK {0}, but CI uses {1}: a test that passes here may fail there (settings: Default project JDK, More project JDKs)",
    zh: "\u26A0 \u9019\u53F0\u7528 JDK {0} \u5EFA\u7F6E\uFF0CCI \u7528\u7684\u662F {1}\uFF1A\u5728\u9019\u88E1\u6703\u904E\u7684\u6E2C\u8A66\uFF0C\u5230 CI \u53EF\u80FD\u4E0D\u6703\u904E\uFF08\u8A2D\u5B9A\uFF1ADefault project JDK\u3001More project JDKs\uFF09"
  },
  noProjects: { en: "No Maven or Gradle project is imported", zh: "\u6C92\u6709\u532F\u5165\u4EFB\u4F55 Maven \u6216 Gradle \u5C08\u6848" },
  jdkNoPlatform: { en: "Adoptium has no JDK for {0}", zh: "Adoptium \u6C92\u6709 {0} \u7684 JDK" },
  jdkLooking: { en: "Looking up Temurin {0}\u2026", zh: "\u6B63\u5728\u67E5\u8A62 Temurin {0}\u2026" },
  jdkInstalled: { en: "Installed {0}; the project is being rebuilt with it", zh: "\u5DF2\u5B89\u88DD {0}\uFF0C\u6B63\u5728\u7528\u5B83\u91CD\u65B0\u5EFA\u7F6E\u5C08\u6848" },
  jdkFailed: { en: "Could not install JDK {0}: {1}", zh: "\u7121\u6CD5\u5B89\u88DD JDK {0}\uFF1A{1}" },
  noBuildFile: { en: "This project has no pom.xml or Gradle build file", zh: "\u9019\u500B\u5C08\u6848\u6C92\u6709 pom.xml \u6216 Gradle \u5EFA\u7F6E\u6A94" },
  invalidGoals: {
    en: "Goals can only be Maven / Gradle arguments, without ; & | < > ` $ or brackets",
    zh: "\u76EE\u6A19\u53EA\u80FD\u662F Maven\uFF0FGradle \u7684\u53C3\u6578\uFF0C\u4E0D\u80FD\u6709 ; & | < > ` $ \u6216\u62EC\u865F"
  },
  restarted: { en: "Restarted {0} Java language server(s)", zh: "\u5DF2\u91CD\u65B0\u555F\u52D5 {0} \u500B Java \u8A9E\u8A00\u4F3A\u670D\u5668" },
  noneRunning: { en: "No Java language server is running", zh: "\u76EE\u524D\u6C92\u6709\u57F7\u884C\u4E2D\u7684 Java \u8A9E\u8A00\u4F3A\u670D\u5668" },
  noneRunningHint: {
    en: 'No Java language server is running. Agents start one when they ask about a project (it stops after 10 idle minutes). For the full Java editor, switch a .java tab to the "Java (JDT LS)" view.',
    zh: "\u76EE\u524D\u6C92\u6709\u57F7\u884C\u4E2D\u7684 Java \u8A9E\u8A00\u4F3A\u670D\u5668\u3002agent \u554F\u5230\u67D0\u500B\u5C08\u6848\u6642\u6703\u81EA\u52D5\u555F\u52D5\uFF08\u9592\u7F6E 10 \u5206\u9418\u5F8C\u95DC\u9589\uFF09\u3002\u8981\u7528\u5B8C\u6574\u7684 Java \u7DE8\u8F2F\u5668\uFF0C\u628A .java \u5206\u9801\u7684\u6AA2\u8996\u5207\u63DB\u6210\u300CJava (JDT LS)\u300D\u3002"
  },
  trusted: {
    en: "Trusted {0}: its Java projects now import their Maven / Gradle build",
    zh: "\u5DF2\u4FE1\u4EFB {0}\uFF1A\u88E1\u9762\u7684 Java \u5C08\u6848\u6703\u532F\u5165 Maven\uFF0FGradle \u5EFA\u7F6E"
  },
  untrusted: {
    en: "No longer trusted: {0}. Its Java language servers run in lightweight mode (nothing of the project runs)",
    zh: "\u5DF2\u53D6\u6D88\u4FE1\u4EFB {0}\uFF1A\u5B83\u7684 Java \u8A9E\u8A00\u4F3A\u670D\u5668\u6539\u7528\u8F15\u91CF\u6A21\u5F0F\uFF08\u4E0D\u6703\u57F7\u884C\u5C08\u6848\u88E1\u7684\u4EFB\u4F55\u6771\u897F\uFF09"
  },
  agentQueriesOff: {
    en: 'Agents cannot ask the language server: turn on the setting "Let agents ask the language server" first',
    zh: "agent \u73FE\u5728\u4E0D\u80FD\u67E5\u8A9E\u8A00\u4F3A\u670D\u5668\uFF1A\u8ACB\u5148\u6253\u958B\u8A2D\u5B9A\u300CLet agents ask the language server\u300D"
  },
  instructionsCopied: {
    en: "Copied how agents ask the Java language server: paste it into the project's CLAUDE.md or AGENTS.md",
    zh: "\u5DF2\u8907\u88FD agent \u67E5 Java \u8A9E\u8A00\u4F3A\u670D\u5668\u7684\u8AAA\u660E\uFF1A\u8CBC\u9032\u5C08\u6848\u7684 CLAUDE.md \u6216 AGENTS.md"
  },
  clipboardFailed: { en: "Could not write to the clipboard; here is the text:", zh: "\u7121\u6CD5\u5BEB\u5165\u526A\u8CBC\u7C3F\uFF0C\u5167\u5BB9\u5982\u4E0B\uFF1A" },
  barStarting: { en: "Java \xB7 starting", zh: "Java \xB7 \u555F\u52D5\u4E2D" },
  barRunning: { en: "Java \xB7 {0} running", zh: "Java \xB7 {0} \u500B\u57F7\u884C\u4E2D" },
  barIdleTip: {
    en: 'Brewhale: no Java language server is running. Agents start one when they ask about a project; it stops after 10 idle minutes. For the full Java editor, switch a .java tab to the "Java (JDT LS)" view.',
    zh: "Brewhale\uFF1A\u76EE\u524D\u6C92\u6709\u57F7\u884C\u4E2D\u7684 Java \u8A9E\u8A00\u4F3A\u670D\u5668\u3002agent \u554F\u5230\u5C08\u6848\u6642\u624D\u6703\u555F\u52D5\uFF0C\u9592\u7F6E 10 \u5206\u9418\u5F8C\u95DC\u9589\u3002\u8981\u7528\u5B8C\u6574\u7684 Java \u7DE8\u8F2F\u5668\uFF0C\u628A .java \u5206\u9801\u7684\u6AA2\u8996\u5207\u63DB\u6210\u300CJava (JDT LS)\u300D\u3002"
  },
  barForAgents: { en: " (for agents, no editor tab)", zh: "\uFF08\u7D66 agent \u7528\uFF0C\u6C92\u6709\u7DE8\u8F2F\u5668\u5206\u9801\uFF09" },
  barTrustTip: {
    en: 'A project is not trusted yet, so its server runs in lightweight mode (no build import, fewer answers). To trust it, run "Java: Trust Current Workspace" from the command palette.',
    zh: "\u6709\u5C08\u6848\u9084\u6C92\u88AB\u4FE1\u4EFB\uFF0C\u6240\u4EE5\u5B83\u7684\u4F3A\u670D\u5668\u7528\u8F15\u91CF\u6A21\u5F0F\uFF08\u4E0D\u532F\u5165\u5EFA\u7F6E\uFF0C\u80FD\u56DE\u7B54\u7684\u6BD4\u8F03\u5C11\uFF09\u3002\u8981\u4FE1\u4EFB\uFF0C\u5F9E\u547D\u4EE4\u9762\u677F\u57F7\u884C\u300CJava: Trust Current Workspace\u300D\u3002"
  },
  notifyTitle: { en: "Java", zh: "Java" },
  runtimeTitle: { en: "Java language servers", zh: "Java \u8A9E\u8A00\u4F3A\u670D\u5668" },
  runtimeMore: {
    en: "Full details (JDK, Lombok, frameworks, CI): click the status bar of a Java tab \u2192 Java: Show Runtime Info",
    zh: "\u5B8C\u6574\u8CC7\u8A0A\uFF08JDK\u3001Lombok\u3001\u6846\u67B6\u3001CI\uFF09\uFF1A\u9EDE Java \u5206\u9801\u7684\u72C0\u614B\u5217 \u2192 Java\uFF1A\u986F\u793A\u57F7\u884C\u74B0\u5883\u8CC7\u8A0A"
  },
  runtimeUntrusted: { en: " (not trusted)", zh: "\uFF08\u672A\u4FE1\u4EFB\uFF09" },
  clipboardFailedShort: {
    en: "Could not write to the clipboard: in a Java tab, run Copy Agent Instructions from its Command Palette",
    zh: "\u7121\u6CD5\u5BEB\u5165\u526A\u8CBC\u7C3F\uFF1A\u8ACB\u5728 Java \u5206\u9801\u7684\u547D\u4EE4\u9762\u677F\u57F7\u884C\u300C\u8907\u88FD\u7D66 agent \u7684\u8AAA\u660E\u300D"
  }
});
var MAX_HUBS = 3;
var HUB_IDLE_MS = 10 * 6e4;
var AGENT_WAIT_MS = 9e4;
var PENDING_OPEN_MS = 2e4;
var MAX_TEXT = 4 * 1024 * 1024;
var hubs = /* @__PURE__ */ new Map();
var stopQueries = null;
var flushViews = null;
function sessionKey(input, context) {
  const client = input?.client;
  return typeof client === "string" && client.length <= 64 ? `${context.panel.id}:${client}` : context.panel.id;
}
function activate(orca) {
  const log = (line) => orca.log(line);
  const localeFile = path23.join(stateRoot(), "state", "locale");
  try {
    setLocale(readFileSync12(localeFile, "utf8"));
  } catch {
  }
  const panelHub = /* @__PURE__ */ new Map();
  const trust = new TrustStore(path23.join(stateRoot(), "state", "trust.json"));
  const trusted = (root) => trust.get(root) === "trusted";
  const askedTrust = /* @__PURE__ */ new Set();
  const runners = /* @__PURE__ */ new Map();
  const pendingOpens = [];
  let base = null;
  const progressListeners = /* @__PURE__ */ new Set();
  let lastProgress = null;
  const closing = /* @__PURE__ */ new Map();
  function getBase() {
    if (!base) {
      lastProgress = null;
      const started = (async () => {
        const settings = await orca.settings.get();
        return resolveBase(
          settings,
          (text) => {
            lastProgress = text;
            for (const listener of progressListeners) listener(text);
          },
          log
        );
      })();
      base = started;
      started.catch(() => {
        if (base === started) base = null;
      });
    }
    return base;
  }
  const prepareFor = (root) => async (progress) => {
    const pendingClose = closing.get(root.toLowerCase());
    if (pendingClose) {
      progress(t(M10.restarting));
      await pendingClose;
    }
    progressListeners.add(progress);
    if (lastProgress) progress(lastProgress);
    try {
      return forProject(await getBase(), root, trusted(root));
    } finally {
      progressListeners.delete(progress);
    }
  };
  async function restartHub(hub, clean) {
    const key2 = hub.root.toLowerCase();
    if (hubs.get(key2) === hub) hubs.delete(key2);
    for (const [panelId, owner] of panelHub) if (owner === hub) panelHub.delete(panelId);
    log(`[worker] ${clean ? "cleaning and restarting" : "restarting"} JDT LS for ${hub.root}`);
    const done = (async () => {
      await hub.close();
      if (!clean) return;
      const dir = dataDir(await getBase(), hub.root);
      await rm5(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
      log(`[worker] deleted ${dir}`);
    })();
    closing.set(key2, done);
    try {
      await done;
    } finally {
      if (closing.get(key2) === done) closing.delete(key2);
    }
  }
  const jdkChecked = /* @__PURE__ */ new WeakSet();
  async function reloadRuntime() {
    base = null;
    for (const hub of hubs.values()) {
      jdkChecked.delete(hub);
      hub.jdkNote = null;
    }
    let next;
    try {
      next = await getBase();
    } catch (error) {
      log(`[worker] settings: ${error.message}`);
      return;
    }
    for (const hub of [...hubs.values()]) {
      if (!hub.alive || !hub.launch) continue;
      const runtime = forProject(next, hub.root, trusted(hub.root));
      if (launchKey(runtime, hub.root) !== hub.launch) void restartHub(hub, false);
      else hub.updateSettings(runtime);
    }
  }
  async function applyLanguageSetting() {
    const chosen = (await orca.settings.get()).language;
    if (chosen === "en" || chosen === "zh-TW") setLocale(chosen);
    scheduleStatusBar();
  }
  void applyLanguageSetting();
  orca.settings.onDidChange(() => {
    void applyLanguageSetting();
    void reloadRuntime();
    void scheduleAgentQueries();
  });
  async function workspaces() {
    const { workspaces: workspaces2 } = await orca.host.call("workspace.list", {});
    const local = workspaces2.filter((w) => !w.hostId || w.hostId === "local");
    return Promise.all(local.map(async (w) => ({ id: w.id, path: await realpath4(w.path).catch(() => w.path) })));
  }
  async function focusedWorkspace() {
    const context = await orca.host.call("workspace.readContext", {});
    if (!context?.workspaceId) return null;
    return (await workspaces()).find((w) => w.id === context.workspaceId) ?? null;
  }
  function hubFor(root) {
    const key2 = root.toLowerCase();
    const existing = hubs.get(key2);
    if (existing?.alive) return existing;
    if (hubs.size >= MAX_HUBS) {
      const idle = [...hubs.entries()].filter(([, hub2]) => hub2.panelCount === 0).sort((a, b) => a[1].idleSince - b[1].idleSince)[0];
      if (idle) {
        idle[1].dispose();
        hubs.delete(idle[0]);
      }
    }
    const hub = new Hub(root, prepareFor(root), log);
    hub.onSourcesChanged = () => runners.get(hub)?.sourcesChanged();
    hub.onOpenFile = (file) => {
      void openInOrca(file, null).catch((error) => log(`[worker] cannot open ${file}: ${error?.message ?? error}`));
    };
    hub.onProjectSettings = () => {
      void getBase().then(
        (current2) => {
          if (!hub.alive || !hub.launch) return;
          log(`[worker] .vscode/settings.json changed in ${root}`);
          hub.updateSettings(forProject(current2, root, trusted(root)));
        },
        () => {
        }
      );
    };
    hub.onDispose = () => {
      runners.get(hub)?.dispose();
      runners.delete(hub);
      scheduleStatusBar();
    };
    hub.onDead = () => {
      if (hubs.get(key2) === hub) hubs.delete(key2);
      scheduleStatusBar();
    };
    hub.onClientCapabilities = rememberCapabilities;
    hub.onCapabilitiesDiffer = () => void restartHub(hub, false);
    hub.onStatus = scheduleStatusBar;
    hubs.set(key2, hub);
    scheduleStatusBar();
    return hub;
  }
  const capabilitiesFile = () => path23.join(agentDir(stateRoot()), "client-capabilities.json");
  let rememberedCapabilities = null;
  function rememberCapabilities(capabilities) {
    const text = JSON.stringify(capabilities ?? {});
    if (text === rememberedCapabilities && existsSync17(capabilitiesFile())) return;
    rememberedCapabilities = text;
    try {
      mkdirSync6(path23.dirname(capabilitiesFile()), { recursive: true });
      writeFileSync5(capabilitiesFile(), text);
    } catch (error) {
      log(`[worker] cannot keep the editor's capabilities: ${error.message}`);
    }
  }
  function agentCapabilities() {
    try {
      return JSON.parse(readFileSync12(capabilitiesFile(), "utf8"));
    } catch {
      return DEFAULT_CLIENT_CAPABILITIES;
    }
  }
  async function readyFor(hub) {
    hub.idleSince = Date.now();
    if (await hub.whenReady(AGENT_WAIT_MS)) {
      if (!jdkChecked.has(hub)) {
        jdkChecked.add(hub);
        const need = await jdkNeed(hub).catch(() => null);
        hub.jdkNote = need ? `Note: this project needs JDK ${need.need}, but the newest JDK found for it on this machine is ${need.have}, so expect errors about the Java version. The person can install one from the Java editor's status bar (or set the project JDK settings).` : null;
      }
      return hub;
    }
    if (!hub.alive) throw new QueryError(`The Java language server for ${hub.root} stopped: ${hub.statusText}`);
    throw new QueryError(`The Java language server for ${hub.root} is still starting (${hub.statusText}). Ask again in a minute.`);
  }
  async function projectOf(fileOrDir) {
    const real2 = await realpath4(fileOrDir).catch(() => fileOrDir);
    const workspace = (await workspaces()).filter((w) => samePath(w.path, real2) || inside(w.path, real2)).sort((a, b) => b.path.length - a.path.length)[0];
    if (!workspace) return null;
    const isDir = await stat3(real2).then(
      (s) => s.isDirectory(),
      () => false
    );
    return projectRoot(isDir ? path23.join(real2, "_") : real2, workspace.path);
  }
  function agentHub(root) {
    const hub = hubFor(root);
    if (!hub.started) {
      log(`[worker] an agent asked about ${root}: starting its language server`);
      hub.startForAgents(agentCapabilities());
    }
    return readyFor(hub);
  }
  async function tell(title, body) {
    try {
      await orca.host.call("notifications.show", { title, body });
    } catch {
    }
    return body;
  }
  let statusBarTimer = null;
  function scheduleStatusBar() {
    statusBarTimer ??= setTimeout(() => {
      statusBarTimer = null;
      void updateStatusBar();
    }, 300);
  }
  async function updateStatusBar() {
    const live = [...hubs.values()].filter((h) => h.alive);
    const untrusted = live.some((h) => h.untrusted);
    const text = !live.length ? "Java" : live.some((h) => !h.ready) ? t(M10.barStarting) : t(M10.barRunning, live.length);
    const servers = live.map((h) => `${h.root}: ${h.statusText}${h.panelCount ? "" : t(M10.barForAgents)}`).join("\n");
    const tooltip = [live.length ? servers : t(M10.barIdleTip), untrusted ? t(M10.barTrustTip) : ""].filter(Boolean).join("\n\n");
    try {
      await orca.host.call("statusBar.update", { id: "java", text, tooltip, tone: untrusted ? "warning" : "neutral" });
    } catch {
    }
  }
  scheduleStatusBar();
  const sweep = setInterval(() => {
    for (const [key2, hub] of hubs) {
      if (hub.panelCount === 0 && Date.now() - hub.idleSince > HUB_IDLE_MS) {
        log(`[worker] stopping idle JDT LS for ${hub.root}`);
        hub.dispose();
        hubs.delete(key2);
      }
    }
  }, 6e4);
  sweep.unref?.();
  const pruneData = async () => {
    try {
      const dataRoot = path23.join(stateRoot(), "data");
      const inUse = (dir) => {
        const roots = [...[...hubs.values()].map((hub) => hub.root), ...closing.keys()];
        return roots.some((root) => [true, false].some((light) => dataDirFor(dataRoot, root, light).toLowerCase() === dir.toLowerCase()));
      };
      for (const hub of hubs.values()) {
        for (const light of [true, false]) await touchUsed(dataDirFor(dataRoot, hub.root, light), hub.root).catch(() => {
        });
      }
      const deleted = await pruneDataDirs(dataRoot, inUse, log);
      if (deleted.length) log(`[worker] deleted ${deleted.length} JDT LS workspace(s) of projects that are gone or unused for ${UNUSED_DAYS} days`);
    } catch (error) {
      log(`[worker] cleaning JDT LS workspaces failed: ${error?.message ?? error}`);
    }
  };
  const pruneFirst = setTimeout(() => void pruneData(), 3e4);
  pruneFirst.unref?.();
  const pruneDaily = setInterval(() => void pruneData(), 24 * 60 * 6e4);
  pruneDaily.unref?.();
  async function openInOrca(file, range, panel) {
    const workspace = (await workspaces()).filter((w) => inside(w.path, file)).sort((a, b) => b.path.length - a.path.length)[0];
    if (!workspace) return { ok: false, reason: t(M10.notInWorkspace, file) };
    pendingOpens.push({ path: file, range, at: Date.now(), ...panel !== void 0 ? { panel } : {} });
    await orca.host.call("editor.open", { workspaceId: workspace.id, path: path23.relative(workspace.path, file).split(path23.sep).join("/") });
    return { ok: true };
  }
  async function fromPendingOpen(text) {
    const now = Date.now();
    while (pendingOpens.length && now - pendingOpens[0].at > PENDING_OPEN_MS) pendingOpens.shift();
    const wanted = text.replace(/\r\n/g, "\n");
    for (let i = pendingOpens.length - 1; i >= 0; i--) {
      const candidate = pendingOpens[i];
      const content = await readFile4(candidate.path, "utf8").catch(() => null);
      if (content !== null && content.replace(/\r\n/g, "\n") === wanted) {
        pendingOpens.splice(i, 1);
        return candidate;
      }
    }
    return null;
  }
  orca.panels.handle("attach", async (input, context) => {
    const { text, path: chosen } = input ?? {};
    const locale = input?.locale;
    if (typeof locale === "string" && languageOf(locale) !== language()) {
      setLocale(locale);
      try {
        mkdirSync6(path23.dirname(localeFile), { recursive: true });
        writeFileSync5(localeFile, language());
      } catch {
      }
    }
    if (typeof text !== "string" || text.length > MAX_TEXT) return { ok: false, reason: t(M10.fileInvalid) };
    const panelId = sessionKey(input, context);
    panelHub.get(panelId)?.detach(panelId);
    panelHub.delete(panelId);
    let file = null;
    let reveal = null;
    let panel;
    let candidates2 = [];
    let workspace = null;
    const all = await workspaces();
    if (chosen) {
      file = await realpath4(chosen);
    } else {
      const opened = await fromPendingOpen(text);
      if (opened) {
        file = opened.path;
        reveal = opened.range;
        panel = opened.panel;
      }
    }
    if (!file) {
      workspace = await focusedWorkspace();
      if (!workspace) return { ok: false, reason: t(M10.noWorkspace) };
      candidates2 = await identify(workspace.path, text);
      if (!candidates2.length) return { ok: false, reason: text.trim() ? t(M10.fileNotInWorkspace, workspace.path) : t(M10.emptyFile) };
      file = candidates2[0];
    }
    workspace ??= all.filter((w) => samePath(w.path, file) || inside(w.path, file)).sort((a, b) => b.path.length - a.path.length)[0] ?? null;
    if (!workspace) return { ok: false, reason: t(M10.notInWorkspace, file) };
    const root = projectRoot(file, workspace.path);
    const hub = hubFor(root);
    const uri = pathToFileURL4(file).href;
    hub.attach(panelId, uri);
    panelHub.set(panelId, hub);
    log(`[worker] ${panelId} -> ${file} (project ${root})`);
    const trustState = trust.get(root);
    const trustKey = path23.resolve(workspace.path).toLowerCase();
    const askTrust = trustState === "unknown" && !askedTrust.has(trustKey);
    if (askTrust) askedTrust.add(trustKey);
    return {
      ok: true,
      uri,
      path: file,
      relative: path23.relative(workspace.path, file),
      root,
      trust: trustState,
      askTrust,
      trustFolder: workspace.path,
      reveal,
      candidates: candidates2.map((c) => path23.relative(workspace.path, c)),
      ...panel !== void 0 ? { panel } : {},
      indentation: (() => {
        try {
          return projectIndentation(file, workspace.path);
        } catch {
          return {};
        }
      })()
    };
  });
  orca.panels.handle("lsp", (input, context) => {
    const messages2 = input?.messages;
    if (!Array.isArray(messages2)) return { ok: false };
    const key2 = sessionKey(input, context);
    const hub = panelHub.get(key2);
    return { ok: !!hub && hub.fromClient(key2, messages2) };
  });
  orca.panels.handle("poll", (input, context) => {
    const key2 = sessionKey(input, context);
    const hub = panelHub.get(key2);
    if (!hub || !hub.has(key2)) return { messages: [], detached: true };
    return hub.poll(key2, context.signal);
  });
  orca.panels.handle("open", async (input, context) => {
    const { uri, range, panel } = input ?? {};
    if (typeof uri !== "string") return { ok: false, reason: "invalid uri" };
    if (!uri.startsWith("file:")) return { ok: false, reason: t(M10.cannotOpen, uri) };
    const file = await realpath4(fileURLToPath5(uri)).catch(() => null);
    if (!file) return { ok: false, reason: t(M10.fileNotFound, uri) };
    const hub = panelHub.get(sessionKey(input, context));
    hub?.remember(pathToFileURL4(file).href);
    const revealed = hub?.reveal(pathToFileURL4(file).href, range ?? null) ?? 0;
    log(`[worker] open ${file} line ${(range?.start.line ?? 0) + 1}${revealed ? ` (revealed in ${revealed} tab)` : ""}`);
    const carried = panel !== void 0 && JSON.stringify(panel).length <= 1024 * 1024 ? panel : void 0;
    return openInOrca(file, range ?? null, carried);
  });
  orca.panels.handle("clipboard", async (input) => {
    const text = input?.text;
    if (typeof text !== "string" || text.length > 4 * 1024 * 1024) return { ok: false };
    return { ok: await writeClipboard(text) };
  });
  orca.panels.handle("read", async (input) => {
    const uris = input?.uris ?? [];
    const roots = (await workspaces()).map((w) => w.path);
    const files = [];
    let total = 0;
    for (const uri of uris.slice(0, 50)) {
      if (typeof uri !== "string" || !uri.startsWith("file:")) continue;
      const file = await realpath4(fileURLToPath5(uri)).catch(() => null);
      if (!file || !roots.some((root) => inside(root, file))) continue;
      const text = await readFile4(file, "utf8").catch(() => null);
      if (text === null || (total += text.length) > 8 * 1024 * 1024) continue;
      files.push({ uri, text });
    }
    return { files };
  });
  const QUERIES = /* @__PURE__ */ new Set([
    "workspace/symbol",
    "textDocument/documentSymbol",
    "textDocument/prepareCallHierarchy",
    "callHierarchy/incomingCalls",
    "callHierarchy/outgoingCalls",
    "textDocument/prepareTypeHierarchy",
    "typeHierarchy/supertypes",
    "typeHierarchy/subtypes",
    // Save actions: the organize-imports / clean-up edits JDT LS makes on save.
    "textDocument/willSaveWaitUntil",
    // Format on save, changed lines only (formatOnSaveMode): formatting edits, applied by the tab.
    "textDocument/rangeFormatting"
  ]);
  const javaMethod = (method) => typeof method === "string" && method.startsWith("java/");
  orca.panels.handle("javaRequest", async (input, context) => {
    const { method, params } = input ?? {};
    if (!javaMethod(method) && !QUERIES.has(method)) throw new Error(`${String(method)} is not allowed`);
    const hub = panelHub.get(sessionKey(input, context));
    if (!hub) throw new Error(t(M10.notAttached));
    return { result: await hub.query(method, params ?? null, 6e4) ?? null };
  });
  orca.panels.handle("javaEdit", async (input, context) => {
    const { method, params, editField } = input ?? {};
    if (!javaMethod(method)) throw new Error("not a java/ request");
    const key2 = sessionKey(input, context);
    const hub = panelHub.get(key2);
    if (!hub) throw new Error(t(M10.notAttached));
    return hub.requestEdit(key2, method, params ?? null, typeof editField === "string" ? editField : void 0);
  });
  function runnerFor(hub) {
    let runner = runners.get(hub);
    if (!runner) {
      const id = createHash3("sha256").update(hub.root.toLowerCase()).digest("hex").slice(0, 16);
      runner = new Runner({
        root: hub.root,
        exec: (command, args, timeoutMs = 6e4) => hub.request("workspace/executeCommand", { command, arguments: args }, timeoutMs),
        request: (method, params, timeoutMs = 6e4) => hub.request(method, params, timeoutMs),
        tabUri: (uri) => hub.tabUri(uri),
        serverUri: (uri) => hub.serverUri(uri),
        publish: (method, params) => void hub.broadcast({ jsonrpc: "2.0", method, params: structuredClone(params) }),
        hotCodeReplace: async () => {
          const value = (await orca.settings.get()).hotCodeReplace;
          return value === "manual" || value === "never" ? value : "auto";
        },
        reveal: (uri, line) => {
          const range = { start: { line: line - 1, character: 0 }, end: { line: line - 1, character: 0 } };
          if (hub.reveal(uri, range)) return;
          let file;
          try {
            file = fileURLToPath5(hub.serverUri(uri));
          } catch {
            return;
          }
          void openInOrca(file, range).catch((error) => log(`[worker] cannot open ${file}: ${error?.message ?? error}`));
        },
        log,
        stateFile: path23.join(stateRoot(), "state", `${path23.basename(hub.root).replace(/[^\w.-]/g, "_")}-${id}.json`),
        get jacocoAgent() {
          return hub.testHome ? path23.join(hub.testHome, "jacocoagent.jar") : null;
        },
        get testRunnerJar() {
          return hub.testHome ? path23.join(hub.testHome, "com.microsoft.java.test.runner-jar-with-dependencies.jar") : null;
        }
      });
      runners.set(hub, runner);
    }
    runner.available = hub.bundles.length > 0;
    return runner;
  }
  orca.panels.handle("run", async (input, context) => {
    const key2 = sessionKey(input, context);
    const hub = panelHub.get(key2);
    if (!hub) throw new Error(t(M10.notAttached));
    const runner = runnerFor(hub);
    const own2 = hub.primaryOf(key2) ?? "";
    const p = input ?? {};
    switch (p.op) {
      case "state":
        return { ...runner.snapshot(own2), uri: hub.tabUri(own2) };
      case "setBreakpoints":
        return { breakpoints: await runner.setBreakpoints(own2, Array.isArray(p.breakpoints) ? p.breakpoints : []) };
      case "exceptionBreakpoints":
        await runner.setExceptionBreakpoints(Array.isArray(p.filters) ? p.filters.map(String) : []);
        return { ok: true };
      case "mains":
        return { mains: await runner.mainClasses(p.project ? void 0 : own2).catch(() => []) };
      case "launch":
        return runner.launchMain({ debug: p.debug === true, uri: own2, mainClass: typeof p.mainClass === "string" ? p.mainClass : void 0, projectName: typeof p.projectName === "string" ? p.projectName : void 0, args: typeof p.args === "string" ? p.args : void 0, vmArgs: typeof p.vmArgs === "string" ? p.vmArgs : void 0, remembered: p.remembered !== false, force: p.force === true });
      // .vscode/launch.json (src/worker/launchConfig.ts)
      case "configs": {
        const { configs, errors } = readLaunchConfigs(launchFolders(hub.root));
        return {
          configs: configs.map((c, index) => ({ index, name: c.name, request: c.request, file: path23.relative(hub.root, c.file) || c.file, mainClass: c.mainClass ?? null, asksArgs: asksForArgs(c), target: c.request === "attach" ? `${c.hostName ?? "localhost"}:${c.port ?? 5005}` : null })),
          errors
        };
      }
      case "runConfig": {
        const { configs } = readLaunchConfigs(launchFolders(hub.root));
        const config = configs[Number(p.index)];
        if (!config || config.name !== p.name) throw new Error(t(M10.configChanged));
        let file;
        try {
          file = own2 ? fileURLToPath5(hub.serverUri(own2)) : void 0;
        } catch {
        }
        const r = resolveLaunch(config, { file, askedArgs: typeof p.askedArgs === "string" ? p.askedArgs : void 0 });
        const ignored = config.ignored.length ? { ignored: config.ignored } : {};
        if (config.request === "attach") return { ...await runner.attach({ hostName: r.hostName, port: r.port, timeout: r.timeout, projectName: r.projectName, name: config.name }), ...ignored };
        const result = await runner.launchMain({
          debug: p.debug !== false,
          uri: own2,
          mainClass: typeof p.mainClass === "string" ? p.mainClass : r.mainClass,
          projectName: typeof p.projectName === "string" ? p.projectName : r.projectName,
          args: r.args,
          vmArgs: r.vmArgs,
          env: r.env,
          cwd: r.cwd,
          stopOnEntry: r.stopOnEntry,
          shortenCommandLine: r.shortenCommandLine,
          encoding: r.encoding,
          name: config.name,
          force: p.force === true
        });
        return { ...result, ...ignored };
      }
      case "attach":
        return runner.attach({ hostName: String(p.hostName || "localhost"), port: Number(p.port), projectName: typeof p.projectName === "string" ? p.projectName : void 0 });
      case "runArgs":
        if (p.set) runner.setRunArgs(String(p.mainClass), { args: String(p.args ?? ""), vmArgs: String(p.vmArgs ?? "") });
        return runner.runArgsOf(String(p.mainClass));
      case "addLaunchConfig": {
        const mainClass = String(p.mainClass ?? "");
        const projectName = String(p.projectName ?? "");
        const existing = launchFolders(hub.root).map((folder) => path23.join(folder, LAUNCH_FILE)).find((f) => existsSync17(f));
        const file = existing ?? path23.join(hub.root, LAUNCH_FILE);
        if (existing) {
          const text = readFileSync12(existing, "utf8");
          const already = readLaunchConfigs([path23.dirname(path23.dirname(existing))]).configs.some((c) => c.mainClass === mainClass);
          if (!already) {
            const next = addToLaunchFile(text, mainClass, projectName);
            if (next === null) throw new Error(t(M10.launchFileOdd, existing));
            writeFileSync5(existing, next);
          }
        } else {
          mkdirSync6(path23.dirname(file), { recursive: true });
          writeFileSync5(file, newLaunchFile(mainClass, projectName), { flag: "wx" });
        }
        await openInOrca(file, null);
        return { file };
      }
      case "tests":
        return { items: await runner.testsIn(own2).catch(() => []) };
      case "test":
        return runner.runTests({ debug: p.debug === true, items: Array.isArray(p.items) ? p.items : [], force: p.force === true, repeat: typeof p.repeat === "number" ? p.repeat : void 0, coverage: p.coverage === true });
      case "coverage":
        return { lines: runner.coverageOf(String(p.uri ?? "")) };
      case "projects":
        return { items: await runner.testProjects().catch(() => []) };
      case "locate":
        return { location: await runner.locate(String(p.line ?? "")) };
      case "results":
        return { nodes: runner.testResults() };
      case "control":
        await runner.control(String(p.action));
        return { ok: true };
      case "focus":
        runner.focus(Number(p.id));
        return { ok: true };
      case "thread":
        await runner.selectThread(Number(p.threadId));
        return { ok: true };
      case "frame":
        runner.selectFrame(Number(p.frameId));
        return { scopes: await runner.scopes(Number(p.frameId)) };
      case "variables":
        return { variables: await runner.variables(Number(p.reference)) };
      case "evaluate":
        return runner.evaluate(String(p.expression ?? ""), typeof p.context === "string" ? p.context : "repl", typeof p.frameId === "number" ? p.frameId : void 0);
      case "setVariable":
        return { value: await runner.setVariable(Number(p.reference), String(p.name), String(p.value)) };
      case "buildInfo": {
        const info = detectBuild(hub.root);
        const ci = info ? readCiConfigs(hub.root).flatMap((c) => c.commands.filter((command) => command.tool === info.tool).map((command) => ({ goals: command.goals, file: c.file }))) : [];
        const unique = ci.filter((c, i) => ci.findIndex((d) => d.goals === c.goals) === i).slice(0, 10);
        return { build: info ? { tool: info.tool, wrapper: info.wrapper, goals: info.goals, modules: info.modules, ci: unique } : null };
      }
      case "build": {
        const info = detectBuild(hub.root);
        if (!info) throw new Error(t(M10.noBuildFile));
        let goals = String(p.goals ?? "");
        if (!validGoals(goals)) throw new Error(t(M10.invalidGoals));
        if (typeof p.module === "string" && p.module) {
          if (!info.modules.includes(p.module)) throw new Error(t(M10.invalidGoals));
          goals = moduleGoals(info.tool, goals, p.module);
          if (!validGoals(goals)) throw new Error(t(M10.invalidGoals));
        }
        const workspace = (await workspaces()).filter((w) => inside(w.path, hub.root) || path23.resolve(w.path) === path23.resolve(hub.root)).sort((a, b) => b.path.length - a.path.length)[0];
        if (!workspace) throw new Error(t(M10.notInWorkspace, hub.root));
        const command = buildCommand(info, goals, workspace.path);
        log(`[worker] terminal: ${command}`);
        await orca.host.call("terminal.create", { workspaceId: workspace.id, title: `${info.tool === "maven" ? "mvn" : "gradle"} ${goals.trim()}`.slice(0, 60), command });
        return { command };
      }
      default:
        throw new Error(`unknown run op ${String(p.op)}`);
    }
  });
  orca.panels.handle("problems", async (input, context) => {
    const hub = panelHub.get(sessionKey(input, context));
    if (!hub) return { files: [], truncated: false };
    const all = hub.problems();
    if (input?.changedOnly !== true) return all;
    const files = [];
    const queue = all.files.slice(0, 300);
    const work = async () => {
      for (let file = queue.shift(); file; file = queue.shift()) {
        let fsPath;
        try {
          fsPath = fileURLToPath5(hub.serverUri(file.uri));
        } catch {
          continue;
        }
        const text = await hub.currentText(fsPath);
        const changed = text === null ? null : await changedLines(fsPath, text);
        const kept = changed === null ? file.diagnostics : file.diagnostics.filter((d) => changed.some((r) => d.range.start.line <= r.end && d.range.end.line >= r.start));
        if (kept.length) files.push({ uri: file.uri, diagnostics: kept });
      }
    };
    await Promise.all(Array.from({ length: 6 }, work));
    const order = new Map(all.files.map((f, i) => [f.uri, i]));
    files.sort((a, b) => order.get(a.uri) - order.get(b.uri));
    return { files, truncated: all.truncated || all.files.length > 300, changedOnly: true };
  });
  async function apiChangeFiles(hub) {
    const changed = await changedJavaFiles(hub.root);
    if (!changed) return null;
    const files = [];
    for (const file of changed.files) {
      const after = file.deleted ? null : await hub.currentText(file.path);
      const changes = apiChanges(file.before, after);
      if (changes.length) files.push({ path: file.path, relative: file.relative, changes });
    }
    return { files, truncated: changed.truncated };
  }
  orca.panels.handle("apiChanges", async (input, context) => {
    const hub = panelHub.get(sessionKey(input, context));
    if (!hub) throw new Error(t(M10.notAttached));
    const changed = await apiChangeFiles(hub);
    if (!changed) return { git: false, files: [], truncated: false, text: "" };
    const { files, truncated } = changed;
    return { git: true, files: files.map((f) => ({ ...f, uri: pathToFileURL4(f.path).href })), truncated, text: apiChangesText(files) };
  });
  const within = (root, p) => {
    const relative = path23.relative(root, p);
    return relative === "" || !relative.startsWith("..") && !path23.isAbsolute(relative);
  };
  const queryHost = {
    hubFor: async (fileOrDir) => {
      const live = [...hubs.values()].filter((h) => h.alive);
      const containing = live.filter((h) => within(h.root, fileOrDir)).sort((a, b) => b.root.length - a.root.length)[0];
      const running = containing ?? live.filter((h) => within(fileOrDir, h.root))[0];
      if (running) return readyFor(running);
      const root = await projectOf(fileOrDir);
      if (root) return agentHub(root);
      const only = live.length === 1 && !fileOrDir.toLowerCase().endsWith(".java") ? live[0] : null;
      return only ? readyFor(only) : null;
    },
    // From a folder: the project it is in, or every running project below it (a repository root).
    hubsFor: (dir) => {
      const live = [...hubs.values()].filter((h) => h.alive);
      const containing = live.filter((h) => within(h.root, dir)).sort((a, b) => b.root.length - a.root.length)[0];
      return Promise.all((containing ? [containing] : live.filter((h) => within(dir, h.root))).map(readyFor));
    },
    roots: async () => [.../* @__PURE__ */ new Set([...[...hubs.values()].filter((h) => h.alive).map((h) => h.root), ...(await workspaces()).map((w) => w.path)])],
    apiChanges: async (hub) => {
      const changed = await apiChangeFiles(hub);
      if (!changed) return `${hub.root} is not in a git repository`;
      return apiChangesText(changed.files) + (changed.truncated ? "\n(only the first 200 changed files)" : "");
    }
  };
  let stopAgentQueries = null;
  async function updateAgentQueries() {
    const wanted = (await orca.settings.get()).agentQueries !== false;
    if (wanted && !stopAgentQueries) {
      try {
        stopAgentQueries = await startAgentQueries(agentDir(stateRoot()), queryHost, log);
      } catch (error) {
        stopAgentQueries = null;
        log(`[agent] cannot serve queries: ${error?.message ?? error}`);
      }
    } else if (!wanted && stopAgentQueries) {
      stopAgentQueries();
      stopAgentQueries = null;
      rmSync2(path23.join(agentDir(stateRoot()), "endpoint.json"), { force: true });
    }
  }
  let agentQueriesUpdate = Promise.resolve();
  const scheduleAgentQueries = () => agentQueriesUpdate = agentQueriesUpdate.then(updateAgentQueries, updateAgentQueries);
  void scheduleAgentQueries();
  stopQueries = () => stopAgentQueries?.();
  const agentScript = () => path23.join(agentDir(stateRoot()), "orca-java.mjs");
  const agentCommand = () => process.platform === "win32" ? `node "${agentScript().split(path23.sep).join("/")}"` : path23.join(agentDir(stateRoot()), "orca-java");
  orca.panels.handle("agentQueryInfo", () => ({ enabled: !!stopAgentQueries, command: agentCommand(), script: agentScript(), usage: USAGE }));
  orca.commands.register("copyAgentInstructions", async () => {
    if (!stopAgentQueries) return tell(t(M10.notifyTitle), t(M10.agentQueriesOff));
    const text = agentInstructionsText(agentCommand(), USAGE);
    if (await writeClipboard(text)) return tell(t(M10.notifyTitle), t(M10.instructionsCopied));
    await tell(t(M10.notifyTitle), t(M10.clipboardFailedShort));
    return `${t(M10.clipboardFailed)}

${text}`;
  });
  orca.panels.handle("projectTree", async (input, context) => {
    const hub = panelHub.get(sessionKey(input, context));
    if (!hub) throw new Error(t(M10.notAttached));
    const exec = (command, args) => hub.request("workspace/executeCommand", { command, arguments: args }, 6e4);
    const toPath = (uri) => {
      try {
        return fileURLToPath5(uri);
      } catch {
        return uri;
      }
    };
    const projectUris = await exec("java.project.getAll", []).catch(() => []) ?? [];
    const sources = (await exec("java.project.listSourcePaths", []).catch(() => null))?.data ?? [];
    const budget = { files: 2e4 };
    const projects = [];
    for (const uri of projectUris) {
      const root = toPath(uri);
      if (/jdt\.ls-java-project$/.test(root)) continue;
      const settings = await exec("java.project.getSettings", [uri, ["org.eclipse.jdt.core.compiler.source", "org.eclipse.jdt.ls.core.vm.location"]]).catch(() => ({})) ?? {};
      const classpath = async (scope) => (await exec("java.project.getClasspaths", [uri, JSON.stringify({ scope })]).catch(() => null))?.classpaths ?? [];
      const [runtime, test] = await Promise.all([classpath("runtime"), classpath("test")]);
      const name = path23.basename(root);
      projects.push({
        name,
        root,
        ...settings["org.eclipse.jdt.core.compiler.source"] ? { javaVersion: settings["org.eclipse.jdt.core.compiler.source"] } : {},
        ...settings["org.eclipse.jdt.ls.core.vm.location"] ? { jdk: settings["org.eclipse.jdt.ls.core.vm.location"], ...readJdk(settings["org.eclipse.jdt.ls.core.vm.location"])?.major ? { jdkMajor: readJdk(settings["org.eclipse.jdt.ls.core.vm.location"]).major } : {} } : {},
        sourceFolders: sources.filter((s) => samePath(path23.dirname(s.path), root) || inside(root, s.path)).filter((s) => projectUris.every((other) => other === uri || !inside(toPath(other), s.path) || toPath(other).length <= root.length)).map((s) => ({ path: s.path, uri: hub.tabUri(pathToFileURL4(s.path).href), display: path23.relative(root, s.path).split(path23.sep).join("/") || s.displayPath, test: isTestFolder(path23.relative(root, s.path)), packages: packagesIn(s.path, budget) })),
        libraries: librariesOf(runtime, test)
      });
    }
    projects.sort((a, b) => a.root.localeCompare(b.root));
    return { projects, truncated: budget.files < 0, build: detectBuild(hub.root)?.tool ?? null };
  });
  orca.panels.handle("libraryWhy", async (input, context) => {
    const hub = panelHub.get(sessionKey(input, context));
    if (!hub) throw new Error(t(M10.notAttached));
    const info = detectBuild(hub.root);
    if (!info) throw new Error(t(M10.noBuildFile));
    const p = input ?? {};
    const goals = whyGoals(info.tool, { group: typeof p.group === "string" ? p.group : void 0, name: String(p.name ?? "") });
    if (!validGoals(goals)) throw new Error(t(M10.invalidGoals));
    if (p.preview === true) return { command: `${info.tool === "maven" ? info.wrapper ? "mvnw" : "mvn" : info.wrapper ? "gradlew" : "gradle"} ${goals}` };
    const workspace = (await workspaces()).filter((w) => inside(w.path, hub.root) || path23.resolve(w.path) === path23.resolve(hub.root)).sort((a, b) => b.path.length - a.path.length)[0];
    if (!workspace) throw new Error(t(M10.notInWorkspace, hub.root));
    const command = buildCommand(info, goals, workspace.path);
    await orca.host.call("terminal.create", { workspaceId: workspace.id, title: goals.slice(0, 60), command });
    return { command };
  });
  orca.panels.handle("classFile", async (input, context) => {
    const uris = input?.uris ?? [];
    const hub = panelHub.get(sessionKey(input, context));
    const files = [];
    if (!hub) return { files };
    for (const uri of uris.slice(0, 20)) {
      if (typeof uri !== "string" || !uri.startsWith("jdt:")) continue;
      const text = await hub.classFileContents(uri).catch((error) => {
        log(`[worker] classFileContents failed: ${error?.message ?? error}`);
        return null;
      });
      if (text !== null) files.push({ uri, text });
    }
    return { files };
  });
  orca.panels.handle("restart", async (input, context) => {
    const hub = panelHub.get(sessionKey(input, context));
    if (!hub) return { ok: false, reason: t(M10.notAttached) };
    const clean = input?.clean === true;
    try {
      await restartHub(hub, clean);
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: error.message };
    }
  });
  orca.panels.handle("trust", async (input, context) => {
    const hub = panelHub.get(sessionKey(input, context));
    if (!hub) return { ok: false, reason: t(M10.notAttached) };
    const value = input?.trusted;
    if (typeof value !== "boolean") return { ok: false, reason: "invalid input" };
    const folder = (await workspaces()).filter((w) => samePath(w.path, hub.root) || inside(w.path, hub.root)).sort((a, b) => b.path.length - a.path.length)[0]?.path;
    if (!folder) return { ok: false, reason: t(M10.notInWorkspace, hub.root) };
    setTrust(folder, value);
    return { ok: true, folder };
  });
  function setTrust(folder, value) {
    const before = [...hubs.values()].filter((h) => samePath(folder, h.root) || inside(folder, h.root)).map((h) => [h, trusted(h.root)]);
    trust.set(folder, value);
    log(`[worker] ${value ? "trusted" : "not trusted"}: ${folder}`);
    for (const [h, was] of before) if (was !== trusted(h.root)) void restartHub(h, false);
  }
  for (const [id, value] of [
    ["trustWorkspace", true],
    ["untrustWorkspace", false]
  ]) {
    orca.commands.register(id, async () => {
      const workspace = await focusedWorkspace();
      if (!workspace) return tell(t(M10.notifyTitle), t(M10.noWorkspace));
      setTrust(workspace.path, value);
      await tell(t(M10.notifyTitle), t(value ? M10.trusted : M10.untrusted, path23.basename(workspace.path) || workspace.path));
      return t(value ? M10.trusted : M10.untrusted, workspace.path);
    });
  }
  orca.panels.handle("jdkCheck", async (input, context) => {
    const hub = panelHub.get(sessionKey(input, context));
    if (!hub || !adoptiumPlatform()) return null;
    return jdkNeed(hub);
  });
  async function jdkNeed(hub) {
    const exec = (command, args) => hub.request("workspace/executeCommand", { command, arguments: args }, 6e4);
    const have = new Set(((await getBase().catch(() => null))?.runtimes ?? []).map((r) => javaLevel(r.name.replace(/^JavaSE-/, ""))));
    const projects = await exec("java.project.getAll", []).catch(() => []) ?? [];
    let need = 0;
    let current2 = 0;
    for (const uri of projects) {
      if (/jdt\.ls-java-project\/?$/.test(uri)) continue;
      const settings = await exec("java.project.getSettings", [uri, ["org.eclipse.jdt.core.compiler.source", "org.eclipse.jdt.ls.core.vm.location"]]).catch(() => ({})) ?? {};
      const level = javaLevel(settings["org.eclipse.jdt.core.compiler.source"]);
      const jdk = readJdk(settings["org.eclipse.jdt.ls.core.vm.location"] ?? "");
      if (level && jdk && level > jdk.major && ![...have].some((m) => m !== void 0 && m >= level) && level > need) {
        need = level;
        current2 = jdk.major;
      }
    }
    return need ? { need, have: current2, downloading: jdkDownloads.has(need) } : null;
  }
  const jdkDownloads = /* @__PURE__ */ new Set();
  orca.panels.handle("jdkDownload", async (input) => {
    const feature = Number(input?.feature);
    if (!Number.isInteger(feature) || feature < 8 || feature > 99) throw new Error(`Bad Java version: ${feature}`);
    const where = adoptiumPlatform();
    if (!where) throw new Error(t(M10.jdkNoPlatform, `${process.platform}-${process.arch}`));
    if (jdkDownloads.has(feature)) return { started: false };
    jdkDownloads.add(feature);
    const tell2 = (text, error = false) => {
      for (const hub of hubs.values()) hub.notice(text, error);
    };
    void (async () => {
      try {
        tell2(t(M10.jdkLooking, feature));
        const component = componentFromAdoptium(await fetchJson(adoptiumUrl(feature, where)), feature);
        log(`[worker] downloading ${component.title.en} from ${component.download.url}`);
        const home = await ensure(component, (text) => tell2(text));
        log(`[worker] installed ${home}`);
        await reloadRuntime();
        tell2(t(M10.jdkInstalled, t(component.title)));
      } catch (error) {
        log(`[worker] JDK ${feature} download: ${error.message}`);
        tell2(t(M10.jdkFailed, feature, error.message), true);
      } finally {
        jdkDownloads.delete(feature);
      }
    })();
    return { started: true };
  });
  orca.panels.handle("reloadProjects", async (input, context) => {
    const hub = panelHub.get(sessionKey(input, context));
    if (!hub) return { ok: false, reason: t(M10.notAttached) };
    const projects = (await hub.request("workspace/executeCommand", { command: "java.project.getAll", arguments: [] }, 6e4).catch(() => []) ?? []).filter((uri) => !/jdt\.ls-java-project\/?$/.test(uri));
    if (!projects.length) return { ok: false, reason: t(M10.noProjects) };
    hub.notifyServer("java/projectConfigurationsUpdate", { identifiers: projects.map((uri) => ({ uri })) });
    return { ok: true, count: projects.length };
  });
  orca.panels.handle("runtimeInfo", async (input, context) => {
    const hub = panelHub.get(sessionKey(input, context));
    if (!hub) return { lines: [] };
    return { lines: [...hub.info(), ...await frameworkLines(hub), ...await ciLines(hub)] };
  });
  async function ciLines(hub) {
    const configs = readCiConfigs(hub.root);
    if (!configs.length) return [];
    const lines2 = configs.map((c) => t(M10.ciConfig, c.file, c.java.length ? c.java.join(", ") : "?", c.commands.map((command) => `${command.tool === "maven" ? "mvn" : "gradle"} ${command.goals}`).join(" \xB7 ") || "\u2014"));
    const ciMajors = new Set(configs.flatMap((c) => c.java.map(majorOf)).filter((m) => m !== null));
    if (!ciMajors.size) return lines2;
    const exec = (command, args) => hub.request("workspace/executeCommand", { command, arguments: args }, 3e4);
    const projects = (await exec("java.project.getAll", []).catch(() => []) ?? []).filter((uri) => !/jdt\.ls-java-project\/?$/.test(uri));
    const here = /* @__PURE__ */ new Set();
    for (const uri of projects.slice(0, 20)) {
      const settings = await exec("java.project.getSettings", [uri, ["org.eclipse.jdt.ls.core.vm.location"]]).catch(() => ({})) ?? {};
      const major = readJdk(settings["org.eclipse.jdt.ls.core.vm.location"] ?? "")?.major;
      if (major) here.add(major);
    }
    const missing = [...here].filter((m) => !ciMajors.has(m));
    if (missing.length) lines2.push(t(M10.ciJdkDiffers, missing.join(", "), [...ciMajors].sort((a, b) => a - b).join(", ")));
    return lines2;
  }
  async function frameworkLines(hub) {
    const exec = (command, args) => hub.request("workspace/executeCommand", { command, arguments: args }, 3e4);
    const projects = (await exec("java.project.getAll", []).catch(() => []) ?? []).filter((uri) => !/jdt\.ls-java-project\/?$/.test(uri));
    const lines2 = [];
    for (const uri of projects.slice(0, 20)) {
      const classpath = async (scope) => (await exec("java.project.getClasspaths", [uri, JSON.stringify({ scope })]).catch(() => null))?.classpaths ?? [];
      const [runtime, test] = await Promise.all([classpath("runtime"), classpath("test")]);
      const found = frameworksOf(librariesOf(runtime, test));
      let name = uri;
      try {
        name = path23.basename(fileURLToPath5(uri));
      } catch {
      }
      if (found.length) lines2.push(t(M10.frameworks, name, found.join(", ")));
    }
    return lines2;
  }
  orca.commands.register("restartServers", async () => {
    const running = [...hubs.values()];
    base = null;
    await Promise.all(running.map((hub) => restartHub(hub, false)));
    return tell(t(M10.notifyTitle), running.length ? t(M10.restarted, running.length) : t(M10.noneRunning));
  });
  orca.commands.register("runtimeInfo", async () => {
    const running = [...hubs.values()].filter((hub) => hub.alive);
    if (!running.length) return tell(t(M10.runtimeTitle), t(M10.noneRunningHint));
    const summary = running.map((hub) => `${path23.basename(hub.root) || hub.root}: ${hub.statusText}${hub.untrusted ? t(M10.runtimeUntrusted) : ""}`);
    await tell(t(M10.runtimeTitle), [...summary, t(M10.runtimeMore)].join("\n"));
    return running.map((hub) => hub.info().join("\n")).join("\n\n");
  });
  orca.panels.handle("debug", (input) => {
    let count = 0;
    for (const hub of hubs.values()) count += hub.broadcast({ jsonrpc: "2.0", method: DEBUG, params: input ?? {} });
    return { editors: count };
  });
  orca.panels.handle("debugJdks", () => ({
    env: Object.fromEntries(["JAVA_HOME", "JDK_HOME", "ProgramFiles", "ProgramW6432", "LOCALAPPDATA", "HOME", "USERPROFILE", "PATH"].map((k) => [k, process.env[k] ?? null])),
    jdks: detectJdks().map((j) => `${j.name} ${j.version} ${j.home}`)
  }));
  orca.panels.handle("debugExecute", (input) => {
    const { command, arguments: args } = input ?? {};
    if (typeof command !== "string") return { ok: false };
    for (const hub of hubs.values()) hub.executeCommand(command, Array.isArray(args) ? args : []);
    return { ok: true, hubs: hubs.size };
  });
  orca.hooks.on("editor.save.before", async (event, next) => {
    if (!/\.java$/i.test(event.path)) return;
    const real2 = (p) => realpath4(p).catch(() => p);
    const absolute = path23.isAbsolute(event.path) ? await real2(event.path) : null;
    let workspace;
    try {
      workspace = saveWorkspace(await workspaces(), absolute ? { ...event, path: absolute } : event);
    } catch {
    }
    const file = absolute ?? (workspace ? await real2(path23.resolve(workspace.path, event.path)) : null);
    if (!file) return;
    const hub = [...hubs.values()].find((h) => inside(h.root, file));
    if (!hub) return;
    const started = Date.now();
    let editorConfig = {};
    try {
      editorConfig = editorConfigProps(file, workspace?.path ?? hub.root);
    } catch {
    }
    const text = editorConfigWhitespace(await javaSaveActions(hub, { path: file, text: event.text }, started) ?? event.text, editorConfig);
    if (text === event.text) return;
    return next({ ...event, text });
  });
  function saveWorkspace(all, event) {
    if (path23.isAbsolute(event.path)) return all.filter((w) => inside(w.path, event.path)).sort((a, b) => b.path.length - a.path.length)[0];
    const same = (a, b) => {
      const real2 = (p) => {
        try {
          return realpathSync3.native(p);
        } catch {
          return p;
        }
      };
      return path23.resolve(real2(a)).toLowerCase() === path23.resolve(real2(b)).toLowerCase();
    };
    const suffix = event.workspaceId?.includes("::") ? event.workspaceId.slice(event.workspaceId.indexOf("::") + 2) : null;
    return all.find((w) => w.id === event.workspaceId) ?? (suffix ? all.find((w) => same(w.path, suffix)) : void 0) ?? (suffix && path23.isAbsolute(suffix) ? { id: event.workspaceId ?? "", path: suffix } : void 0) ?? all.find((w) => existsSync17(path23.resolve(w.path, event.path)));
  }
  async function javaSaveActions(hub, event, started) {
    const settings = await orca.settings.get();
    let format = projectFormatOnSave(hub.root) ?? settings.formatOnSave === true;
    const cleanups = hub.javaSetting("java.cleanup.actionsOnSave");
    const organize = hub.javaSetting("java.saveActions.organizeImports") === true || Array.isArray(cleanups) && cleanups.length > 0;
    if (!format && !organize) return null;
    let ranges;
    const mode = projectFormatOnSaveMode(hub.root) ?? (settings.formatOnSaveMode === "modifications" || settings.formatOnSaveMode === "modificationsIfAvailable" ? settings.formatOnSaveMode : "file");
    if (format && mode !== "file") {
      const changed = await changedLines(event.path, event.text);
      if (changed === null) format = mode === "modificationsIfAvailable";
      else if (!changed.length) format = false;
      else ranges = changed;
      if (!format && !organize) return null;
    }
    return hub.saveActions(event.path, { organize, format, ...ranges ? { ranges } : {} }, Math.max(500, 1700 - (Date.now() - started)));
  }
  orca.panels.handle("saveActionsDone", (input, context) => {
    const { id, text } = input ?? {};
    panelHub.get(sessionKey(input, context))?.saveActionsDone(Number(id), typeof text === "string" ? text : null);
    return { ok: true };
  });
  const QUERY_COMMANDS = /* @__PURE__ */ new Set(["java.edit.handlePasteEvent", "vscode.java.test.navigateToTestOrTarget"]);
  const EDIT_COMMANDS = /* @__PURE__ */ new Set(["java.edit.organizeImports"]);
  orca.panels.handle("javaCommand", async (input, context) => {
    const { command, arguments: args } = input ?? {};
    const key2 = sessionKey(input, context);
    const hub = panelHub.get(key2);
    if (!hub) throw new Error(t(M10.notAttached));
    const params = { command, arguments: Array.isArray(args) ? args : [] };
    if (typeof command === "string" && QUERY_COMMANDS.has(command)) return { result: await hub.query("workspace/executeCommand", params, 6e4) ?? null };
    if (typeof command === "string" && EDIT_COMMANDS.has(command)) return hub.requestEdit(key2, "workspace/executeCommand", params);
    throw new Error(`${String(command)} is not allowed`);
  });
  orca.panels.handle("newFile", async (input) => {
    const { path: target, text } = input ?? {};
    if (typeof target !== "string" || typeof text !== "string" || !/\.java$/i.test(target)) return { ok: false };
    const file = path23.resolve(target);
    if (!(await workspaces()).some((w) => inside(w.path, file))) return { ok: false, reason: t(M10.notInWorkspace, file) };
    if (existsSync17(file)) return { ok: false, reason: t(M10.fileExists, file) };
    mkdirSync6(path23.dirname(file), { recursive: true });
    writeFileSync5(file, text, { flag: "wx" });
    return openInOrca(file, { start: { line: 2, character: 0 }, end: { line: 2, character: 0 } });
  });
  const views = new ViewStates(path23.join(stateRoot(), "state", "views.json"));
  flushViews = () => views.flush();
  orca.panels.handle("viewState", (input) => {
    const { file, state } = input ?? {};
    if (typeof file !== "string") return { state: null };
    if (state !== void 0) views.set(file, state);
    return { state: state === void 0 ? views.get(file) : null };
  });
  let lastCopy = null;
  orca.panels.handle("copied", (input) => {
    const { text, uri } = input ?? {};
    if (typeof text === "string" && typeof uri === "string" && text.length < 1e6) lastCopy = { text, uri, at: Date.now() };
    return { ok: true };
  });
  orca.panels.handle("copiedFrom", (input) => {
    const text = input?.text;
    const fresh = lastCopy && Date.now() - lastCopy.at < 60 * 6e4 && lastCopy.text.replace(/\r\n/g, "\n") === String(text ?? "").replace(/\r\n/g, "\n");
    return { uri: fresh ? lastCopy.uri : null };
  });
  const agents = createAgentWatch({
    hubs: () => hubs.values(),
    workspaceOf: async (file) => (await workspaces()).filter((w) => inside(w.path, file)).sort((a, b) => b.path.length - a.path.length)[0]?.path ?? null,
    enabled: async () => (await orca.settings.get()).agentDiagnostics !== "off",
    log,
    startFor: (file) => {
      void projectOf(file).then((root) => root ? agentHub(root) : null).catch(() => {
      });
    }
  });
  orca.hooks.on("agent.tool.before", (event) => agents.before(event));
  orca.hooks.on("agent.tool.after", (event) => agents.after(event));
  orca.panels.handle("detach", (input, context) => {
    const key2 = sessionKey(input, context);
    panelHub.get(key2)?.detach(key2);
    panelHub.delete(key2);
    return { ok: true };
  });
}
function deactivate() {
  flushViews?.();
  stopQueries?.();
  for (const hub of hubs.values()) hub.dispose();
  hubs.clear();
}
export {
  deactivate,
  activate as default
};
