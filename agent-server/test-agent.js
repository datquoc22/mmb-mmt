import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import WebSocket from "ws";
import { createAgentServer } from "./index.js";

function waitFor(socket, predicate) {
  return new Promise((resolve, reject) => {
    const onMessage = (raw, isBinary) => {
      const value = isBinary ? raw : JSON.parse(raw.toString());
      if (!predicate(value, isBinary)) return;
      cleanup();
      resolve(value);
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      socket.off("message", onMessage);
      socket.off("error", onError);
    };
    socket.on("message", onMessage);
    socket.on("error", onError);
  });
}

test("serves system, terminal, directory, process and screen commands", async () => {
  const logger = { info() {}, error() {} };
  const instance = createAgentServer({ port: 0, host: "127.0.0.1", discoveryUrl: null, disableNative: true, logger });
  await once(instance.server, "listening");
  const port = instance.server.address().port;
  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  const readyPromise = waitFor(socket, (value) => value.what === "AgentReady");
  await once(socket, "open");
  await readyPromise;

  const systemPromise = waitFor(socket, (value) => value.what === "SystemInfo");
  socket.send(JSON.stringify({ command: "get_system_info", request_id: "system" }));
  const system = await systemPromise;
  assert.equal(system.request_id, "system");
  assert.ok(system.message.hostname);

  const terminalPromise = waitFor(socket, (value) => value.what === "TerminalOutput");
  socket.send(JSON.stringify({ command: "terminal", value: "echo RemoteDesk", request_id: "terminal" }));
  const terminal = await terminalPromise;
  assert.match(terminal.message.output, /RemoteDesk/);

  const directoryPromise = waitFor(socket, (value) => value.what === "DirectoryList");
  socket.send(JSON.stringify({ command: "list_directory", request_id: "directory" }));
  const directory = await directoryPromise;
  assert.ok(Array.isArray(directory.message.entries));

  const processPromise = waitFor(socket, (value) => value.what === "ProcessList");
  socket.send(JSON.stringify({ command: "get_process_list", request_id: "process" }));
  const processes = await processPromise;
  assert.ok(Array.isArray(processes.message));

  const startedPromise = waitFor(socket, (value) => value.what === "ScreenStarted");
  socket.send(JSON.stringify({ command: "start_screen", request_id: "screen" }));
  await startedPromise;
  const frame = await waitFor(socket, (_value, isBinary) => isBinary);
  assert.ok(frame.length > 0);
  socket.send(JSON.stringify({ command: "stop_screen" }));

  socket.close();
  await once(socket, "close");
  await instance.close();
});
