import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import WebSocket from "ws";
import { createDiscoveryServer } from "./index.js";

function nextJson(socket) {
  return new Promise((resolve, reject) => {
    const onMessage = (raw) => {
      cleanup();
      resolve(JSON.parse(raw.toString()));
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

test("registers agents and publishes the live device list", async () => {
  const logger = { info() {}, error() {} };
  const instance = createDiscoveryServer({ port: 0, host: "127.0.0.1", staleMs: 10_000, logger });
  await once(instance.server, "listening");
  const port = instance.server.address().port;
  const dashboard = new WebSocket(`ws://127.0.0.1:${port}`);
  await once(dashboard, "open");
  dashboard.send(JSON.stringify({ type: "GET_LIST" }));
  const emptyList = await nextJson(dashboard);
  assert.deepEqual(emptyList.devices, []);

  const agent = new WebSocket(`ws://127.0.0.1:${port}`);
  await once(agent, "open");
  const registeredPromise = nextJson(agent);
  const publishedPromise = nextJson(dashboard);
  agent.send(JSON.stringify({ type: "ANNOUNCE", device_id: "TEST-PC", machine_name: "Test PC", port: 8080, os: "Windows" }));
  const registered = await registeredPromise;
  const published = await publishedPromise;
  assert.equal(registered.type, "REGISTERED");
  assert.equal(published.devices.length, 1);
  assert.equal(published.devices[0].device_id, "TEST-PC");
  assert.equal(published.devices[0].ip, "127.0.0.1");

  const removedPromise = nextJson(dashboard);
  agent.close();
  const removed = await removedPromise;
  assert.deepEqual(removed.devices, []);
  dashboard.close();
  await once(dashboard, "close");
  await instance.close();
});
