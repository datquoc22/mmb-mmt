import { fileURLToPath } from "node:url";
import path from "node:path";
import { WebSocket, WebSocketServer } from "ws";

const DEFAULT_PORT = Number(process.env.DISCOVERY_PORT || 5000);
const DEFAULT_HOST = process.env.DISCOVERY_HOST || "0.0.0.0";
const DEFAULT_STALE_MS = Number(process.env.DISCOVERY_STALE_MS || 30_000);

function normalizeAddress(address = "") {
  if (address.startsWith("::ffff:")) return address.slice(7);
  if (address === "::1") return "127.0.0.1";
  return address;
}

function sendJson(socket, payload) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
}

function publicDevice(device) {
  return {
    device_id: device.device_id,
    machine_name: device.machine_name,
    ip: device.ip,
    port: device.port,
    os: device.os,
    status: "online",
    last_seen: new Date(device.last_seen).toISOString(),
  };
}

export function createDiscoveryServer(options = {}) {
  const port = options.port ?? DEFAULT_PORT;
  const host = options.host ?? DEFAULT_HOST;
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS;
  const logger = options.logger ?? console;
  const clients = new Map();
  const devices = new Map();
  const server = new WebSocketServer({ port, host });

  function deviceList() {
    return [...devices.values()]
      .sort((a, b) => a.machine_name.localeCompare(b.machine_name))
      .map(publicDevice);
  }

  function publishDevices(target) {
    const payload = { type: "DEVICE_LIST", what: "DeviceList", devices: deviceList() };
    if (target) {
      sendJson(target, payload);
      return;
    }
    for (const [socket, meta] of clients) {
      if (meta.role === "dashboard") sendJson(socket, payload);
    }
  }

  server.on("connection", (socket, request) => {
    const remoteIp = normalizeAddress(request.socket.remoteAddress);
    clients.set(socket, { role: "unknown", deviceId: null });

    socket.on("message", (raw) => {
      let data;
      try {
        data = JSON.parse(raw.toString());
      } catch {
        sendJson(socket, { type: "ERROR", message: "Invalid JSON message" });
        return;
      }

      if (data.type === "ANNOUNCE") {
        const deviceId = String(data.device_id || "").trim();
        const machineName = String(data.machine_name || "").trim();
        const agentPort = Number(data.port);
        if (!deviceId || !machineName || !Number.isInteger(agentPort) || agentPort < 1 || agentPort > 65535) {
          sendJson(socket, { type: "ERROR", message: "Invalid ANNOUNCE payload" });
          return;
        }

        const previous = devices.get(deviceId);
        if (previous?.socket && previous.socket !== socket && previous.socket.readyState === WebSocket.OPEN) {
          previous.socket.close(4001, "Agent re-registered");
        }

        clients.set(socket, { role: "agent", deviceId });
        devices.set(deviceId, {
          socket,
          device_id: deviceId,
          machine_name: machineName,
          ip: remoteIp || String(data.ip || "127.0.0.1"),
          port: agentPort,
          os: String(data.os || "Unknown"),
          last_seen: Date.now(),
        });
        sendJson(socket, { type: "REGISTERED", device_id: deviceId });
        publishDevices();
        logger.info(`Agent online: ${machineName} (${remoteIp}:${agentPort})`);
        return;
      }

      if (data.type === "HEARTBEAT") {
        const meta = clients.get(socket);
        const device = meta?.deviceId ? devices.get(meta.deviceId) : null;
        if (device) device.last_seen = Date.now();
        sendJson(socket, { type: "HEARTBEAT_ACK", timestamp: Date.now() });
        return;
      }

      if (data.type === "GET_LIST" || data.type === "SUBSCRIBE") {
        clients.set(socket, { role: "dashboard", deviceId: null });
        publishDevices(socket);
        return;
      }

      sendJson(socket, { type: "ERROR", message: "Unsupported message type" });
    });

    socket.on("close", () => {
      const meta = clients.get(socket);
      clients.delete(socket);
      if (meta?.role === "agent" && meta.deviceId) {
        const device = devices.get(meta.deviceId);
        if (device?.socket === socket) {
          devices.delete(meta.deviceId);
          publishDevices();
          logger.info(`Agent offline: ${meta.deviceId}`);
        }
      }
    });

    socket.on("error", (error) => logger.error("Discovery socket error:", error.message));
  });

  const pruneTimer = setInterval(() => {
    const now = Date.now();
    for (const [deviceId, device] of devices) {
      if (now - device.last_seen <= staleMs) continue;
      devices.delete(deviceId);
      device.socket.close(4000, "Heartbeat timeout");
    }
    publishDevices();
  }, Math.max(1_000, Math.floor(staleMs / 2)));
  pruneTimer.unref();

  server.on("listening", () => {
    const address = server.address();
    const activePort = typeof address === "object" && address ? address.port : port;
    logger.info(`Discovery Server running on ws://${host}:${activePort}`);
  });
  server.on("error", (error) => logger.error("Discovery Server error:", error));

  async function close() {
    clearInterval(pruneTimer);
    for (const socket of clients.keys()) socket.close(1001, "Server shutting down");
    await new Promise((resolve) => server.close(resolve));
  }

  return { server, devices, close };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isMain) {
  const instance = createDiscoveryServer();
  const shutdown = async () => {
    await instance.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
