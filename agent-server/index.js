import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { WebSocket, WebSocketServer } from "ws";

const execFileAsync = promisify(execFile);
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLACEHOLDER_FRAME = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const DEFAULT_PORT = Number(process.env.AGENT_PORT || 8080);
const DEFAULT_HOST = process.env.AGENT_HOST || "0.0.0.0";
const DEFAULT_DISCOVERY_URL = process.env.DISCOVERY_URL || "ws://127.0.0.1:5000";
const MAX_FILE_BYTES = Number(process.env.AGENT_MAX_FILE_BYTES || 20 * 1024 * 1024);

function sendJson(socket, what, message, requestId) {
  if (socket.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify({ type: "json", what, message, request_id: requestId, timestamp: Date.now() }));
}

function formatBytes(value) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = Number(value || 0);
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function virtualKey(code, key) {
  if (/^Key[A-Z]$/.test(code)) return code.charCodeAt(3);
  if (/^Digit[0-9]$/.test(code)) return code.charCodeAt(5);
  if (/^F([1-9]|1[0-2])$/.test(code)) return 111 + Number(code.slice(1));
  const map = {
    Backspace: 8, Tab: 9, Enter: 13, ShiftLeft: 16, ShiftRight: 16,
    ControlLeft: 17, ControlRight: 17, AltLeft: 18, AltRight: 18,
    Escape: 27, Space: 32, PageUp: 33, PageDown: 34, End: 35,
    Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
    Insert: 45, Delete: 46, MetaLeft: 91, MetaRight: 92,
  };
  return map[code] ?? map[key] ?? null;
}

class WindowsHelper {
  constructor({ disabled = false, logger = console } = {}) {
    this.disabled = disabled || process.platform !== "win32";
    this.logger = logger;
    this.child = null;
    this.pending = new Map();
    this.sequence = 0;
  }

  start() {
    if (this.disabled || this.child) return;
    this.child = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(MODULE_DIR, "windows-helper.ps1")], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const output = createInterface({ input: this.child.stdout });
    output.on("line", (line) => {
      try {
        const result = JSON.parse(line);
        const pending = this.pending.get(result.id);
        if (!pending) return;
        this.pending.delete(result.id);
        if (result.ok) pending.resolve(result);
        else pending.reject(new Error(result.error || "Native helper failed"));
      } catch (error) {
        this.logger.error("Native helper output error:", error.message);
      }
    });
    this.child.stderr.on("data", (data) => this.logger.error("Native helper:", data.toString().trim()));
    this.child.on("exit", () => {
      for (const pending of this.pending.values()) pending.reject(new Error("Native helper stopped"));
      this.pending.clear();
      this.child = null;
    });
  }

  request(payload, timeoutMs = 8_000) {
    if (this.disabled) return Promise.resolve({ ok: true, data: PLACEHOLDER_FRAME.toString("base64") });
    this.start();
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Native helper timeout"));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      this.child.stdin.write(`${JSON.stringify({ ...payload, id })}\n`);
    });
  }

  async capture(quality) {
    const result = await this.request({ action: "capture", quality }, 15_000);
    return Buffer.from(result.data, "base64");
  }

  stop() {
    this.child?.kill();
    this.child = null;
  }
}

async function diskInfo() {
  if (process.platform !== "win32") return null;
  try {
    const command = "$d=Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='C:'\"; @{total=$d.Size;free=$d.FreeSpace}|ConvertTo-Json -Compress";
    const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { windowsHide: true, timeout: 10_000 });
    return JSON.parse(stdout.trim());
  } catch {
    return null;
  }
}

async function getSystemInfo() {
  const cpus = os.cpus();
  const disk = await diskInfo();
  return {
    hostname: os.hostname(),
    os: `${os.type()} ${os.release()}`,
    cpu: cpus[0]?.model || "Unknown CPU",
    cpu_count: cpus.length,
    ram_total: os.totalmem(),
    ram_used: os.totalmem() - os.freemem(),
    ram_total_text: formatBytes(os.totalmem()),
    ram_used_text: formatBytes(os.totalmem() - os.freemem()),
    disk_total: Number(disk?.total || 0),
    disk_free: Number(disk?.free || 0),
    disk_total_text: disk ? formatBytes(disk.total) : "Unknown",
    disk_free_text: disk ? formatBytes(disk.free) : "Unknown",
    uptime_seconds: Math.round(os.uptime()),
  };
}

async function listDirectory(requestedPath) {
  const target = path.resolve(String(requestedPath || os.homedir()));
  const items = await fs.readdir(target, { withFileTypes: true });
  const entries = await Promise.all(items.slice(0, 500).map(async (item) => {
    const fullPath = path.join(target, item.name);
    let stats;
    try { stats = await fs.stat(fullPath); } catch { stats = null; }
    return {
      name: item.name,
      path: fullPath,
      type: item.isDirectory() ? "folder" : "file",
      size: stats?.size || 0,
      size_text: item.isDirectory() ? "-" : formatBytes(stats?.size || 0),
      modified: stats?.mtime?.toISOString() || null,
    };
  }));
  return { path: target, parent: path.dirname(target), entries };
}

async function runTerminal(command, cwd) {
  const value = String(command || "").trim();
  if (!value) return { output: "", cwd };
  const marker = `__REMOTEDESK_CWD_${Date.now()}__`;
  const { stdout, stderr } = await execFileAsync("cmd.exe", ["/d", "/s", "/c", `chcp 65001>nul & ${value} & echo ${marker}%CD%`], {
    cwd,
    windowsHide: true,
    timeout: 20_000,
    maxBuffer: 2 * 1024 * 1024,
  });
  const combined = `${stdout}${stderr || ""}`;
  const markerIndex = combined.lastIndexOf(marker);
  const nextCwd = markerIndex >= 0 ? combined.slice(markerIndex + marker.length).trim() : cwd;
  const output = markerIndex >= 0 ? combined.slice(0, markerIndex).trimEnd() : combined.trimEnd();
  return { output, cwd: nextCwd || cwd };
}

async function getProcesses() {
  if (process.platform !== "win32") {
    return [{ name: process.title, pid: process.pid, cpu: 0, memory: process.memoryUsage().rss, memory_text: formatBytes(process.memoryUsage().rss) }];
  }
  const command = "Get-Process | Select-Object -First 300 Name,Id,CPU,WorkingSet64 | ConvertTo-Json -Compress";
  const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { windowsHide: true, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 });
  const parsed = JSON.parse(stdout.trim() || "[]");
  return (Array.isArray(parsed) ? parsed : [parsed]).map((item) => ({
    name: item.Name,
    pid: item.Id,
    cpu: Number(item.CPU || 0),
    memory: Number(item.WorkingSet64 || 0),
    memory_text: formatBytes(item.WorkingSet64 || 0),
  }));
}

async function getInstalledApps() {
  if (process.platform !== "win32") return [];
  const command = "$p='HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; Get-ItemProperty $p -ErrorAction SilentlyContinue | Where-Object DisplayName | Sort-Object DisplayName -Unique | Select-Object -First 300 @{N='name';E={$_.DisplayName}},@{N='version';E={$_.DisplayVersion}},@{N='location';E={$_.InstallLocation}} | ConvertTo-Json -Compress";
  const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { windowsHide: true, timeout: 20_000, maxBuffer: 4 * 1024 * 1024 });
  const parsed = JSON.parse(stdout.trim() || "[]");
  return Array.isArray(parsed) ? parsed : [parsed];
}

function createAnnouncer({ discoveryUrl, device, logger, stopped }) {
  let socket = null;
  let heartbeat = null;
  let reconnect = null;

  function connect() {
    if (stopped()) return;
    socket = new WebSocket(discoveryUrl);
    socket.on("open", () => {
      socket.send(JSON.stringify({ type: "ANNOUNCE", ...device }));
      heartbeat = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "HEARTBEAT", device_id: device.device_id }));
      }, 10_000);
      heartbeat.unref();
      logger.info(`Registered with Discovery Server: ${discoveryUrl}`);
    });
    socket.on("close", () => {
      clearInterval(heartbeat);
      if (!stopped()) {
        reconnect = setTimeout(connect, 3_000);
        reconnect.unref();
      }
    });
    socket.on("error", (error) => logger.error("Discovery connection error:", error.message));
  }

  connect();
  return () => {
    clearInterval(heartbeat);
    clearTimeout(reconnect);
    socket?.close();
  };
}

export function createAgentServer(options = {}) {
  const port = options.port ?? DEFAULT_PORT;
  const host = options.host ?? DEFAULT_HOST;
  const discoveryUrl = options.discoveryUrl === undefined ? DEFAULT_DISCOVERY_URL : options.discoveryUrl;
  const logger = options.logger ?? console;
  const token = options.token ?? process.env.AGENT_TOKEN ?? "";
  const helper = options.helper ?? new WindowsHelper({ disabled: options.disableNative ?? process.env.AGENT_DISABLE_NATIVE === "true", logger });
  const streams = new Map();
  const workingDirectories = new WeakMap();
  let stopped = false;

  const server = new WebSocketServer({
    port,
    host,
    verifyClient: token ? ({ req }) => {
      const url = new URL(req.url, "ws://agent.local");
      return url.searchParams.get("token") === token;
    } : undefined,
  });

  async function stopScreen(socket) {
    const state = streams.get(socket);
    if (state) state.active = false;
    streams.delete(socket);
  }

  async function startScreen(socket) {
    await stopScreen(socket);
    const state = { active: true };
    streams.set(socket, state);
    const fps = Math.max(1, Math.min(10, Number(process.env.AGENT_SCREEN_FPS || 3)));
    const quality = Math.max(20, Math.min(90, Number(process.env.AGENT_SCREEN_QUALITY || 55)));
    sendJson(socket, "ScreenStarted", { fps, quality });
    while (state.active && socket.readyState === WebSocket.OPEN) {
      const started = Date.now();
      try {
        const frame = await helper.capture(quality);
        if (state.active && socket.readyState === WebSocket.OPEN) socket.send(frame, { binary: true });
      } catch (error) {
        sendJson(socket, "Error", `Screen capture failed: ${error.message}`);
        state.active = false;
      }
      const delay = Math.max(10, Math.round(1000 / fps) - (Date.now() - started));
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    streams.delete(socket);
  }

  async function handleCommand(socket, data) {
    const requestId = data.request_id;
    switch (data.command) {
      case "get_system_info": {
        const info = await getSystemInfo();
        sendJson(socket, "SystemInfo", info, requestId);
        break;
      }
      case "start_screen":
        void startScreen(socket);
        break;
      case "stop_screen":
        await stopScreen(socket);
        sendJson(socket, "ScreenStopped", "Screen streaming stopped", requestId);
        break;
      case "mouse":
        if (data.action === "move") await helper.request({ action: "mouse_move", x: Number(data.x), y: Number(data.y) });
        else await helper.request({ action: "mouse_button", button: data.button || "left", state: data.action });
        break;
      case "keyboard": {
        const vk = virtualKey(String(data.code || ""), String(data.key || ""));
        if (vk) await helper.request({ action: "key", vk, state: data.action });
        break;
      }
      case "terminal": {
        const cwd = workingDirectories.get(socket) || os.homedir();
        const result = await runTerminal(data.value, cwd);
        workingDirectories.set(socket, result.cwd);
        sendJson(socket, "TerminalOutput", result, requestId);
        break;
      }
      case "list_directory":
        sendJson(socket, "DirectoryList", await listDirectory(data.path), requestId);
        break;
      case "download_file": {
        const filePath = path.resolve(String(data.path || ""));
        const stats = await fs.stat(filePath);
        if (!stats.isFile() || stats.size > MAX_FILE_BYTES) throw new Error(`File must be smaller than ${formatBytes(MAX_FILE_BYTES)}`);
        const content = await fs.readFile(filePath);
        sendJson(socket, "FileDownload", { name: path.basename(filePath), path: filePath, content: content.toString("base64") }, requestId);
        break;
      }
      case "upload_file": {
        const content = Buffer.from(String(data.content || ""), "base64");
        if (content.length > MAX_FILE_BYTES) throw new Error(`File must be smaller than ${formatBytes(MAX_FILE_BYTES)}`);
        const target = path.resolve(String(data.path || path.join(os.homedir(), String(data.name || "upload.bin"))));
        await fs.writeFile(target, content, { flag: "wx" });
        sendJson(socket, "OperationResult", `Uploaded ${target}`, requestId);
        break;
      }
      case "delete_file": {
        const target = path.resolve(String(data.path || ""));
        const stats = await fs.stat(target);
        if (stats.isDirectory()) await fs.rmdir(target);
        else await fs.unlink(target);
        sendJson(socket, "OperationResult", `Deleted ${target}`, requestId);
        break;
      }
      case "get_process_list":
        sendJson(socket, "ProcessList", await getProcesses(), requestId);
        break;
      case "kill_process": {
        const pid = Number(data.pid);
        if (!Number.isInteger(pid) || pid <= 4 || pid === process.pid) throw new Error("Protected or invalid process ID");
        process.kill(pid);
        sendJson(socket, "OperationResult", `Stopped process ${pid}`, requestId);
        break;
      }
      case "get_installed_apps":
        sendJson(socket, "InstalledApps", await getInstalledApps(), requestId);
        break;
      case "start_application": {
        const executable = path.resolve(String(data.path || ""));
        const child = spawn(executable, Array.isArray(data.args) ? data.args.map(String) : [], { detached: true, stdio: "ignore", windowsHide: false });
        child.unref();
        sendJson(socket, "OperationResult", `Started ${executable}`, requestId);
        break;
      }
      default:
        throw new Error(`Unsupported command: ${data.command || "empty"}`);
    }
  }

  server.on("connection", (socket) => {
    workingDirectories.set(socket, os.homedir());
    sendJson(socket, "AgentReady", { machine_name: os.hostname(), platform: process.platform });
    socket.on("message", async (raw, isBinary) => {
      if (isBinary) return;
      let data;
      try {
        data = JSON.parse(raw.toString());
        await handleCommand(socket, data);
      } catch (error) {
        sendJson(socket, "Error", error.message, data?.request_id);
      }
    });
    socket.on("close", () => stopScreen(socket));
    socket.on("error", (error) => logger.error("Agent socket error:", error.message));
  });

  server.on("listening", () => {
    const address = server.address();
    const activePort = typeof address === "object" && address ? address.port : port;
    logger.info(`Agent Server running on ws://${host}:${activePort}`);
  });
  server.on("error", (error) => logger.error("Agent Server error:", error));

  const device = {
    device_id: process.env.AGENT_DEVICE_ID || `${os.hostname()}-${port}`,
    machine_name: process.env.AGENT_NAME || os.hostname(),
    port,
    os: `${os.type()} ${os.release()}`,
  };
  const stopAnnouncer = discoveryUrl ? createAnnouncer({ discoveryUrl, device, logger, stopped: () => stopped }) : () => {};

  async function close() {
    stopped = true;
    stopAnnouncer();
    for (const socket of server.clients) {
      await stopScreen(socket);
      socket.close(1001, "Agent shutting down");
    }
    helper.stop();
    await new Promise((resolve) => server.close(resolve));
  }

  return { server, close, device };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isMain) {
  const instance = createAgentServer();
  const shutdown = async () => {
    await instance.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
