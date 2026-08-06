import { WebSocketServer } from "ws";

const pngFrame = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

const discovery = new WebSocketServer({ port: 5000 });
discovery.on("connection", (socket) => {
  socket.on("message", (raw) => {
    const data = JSON.parse(raw.toString());
    if (data.type === "GET_LIST") {
      socket.send(JSON.stringify({
        devices: [{
          device_id: "MOCK-PC-01",
          machine_name: "Máy kiểm thử WebSocket",
          ip: "127.0.0.1",
          port: 8080,
          os: "Windows 11 Test",
        }],
      }));
    }
  });
});

const agent = new WebSocketServer({ port: 8080 });
agent.on("connection", (socket) => {
  socket.on("message", (raw) => {
    const data = JSON.parse(raw.toString());
    if (data.command === "terminal") {
      socket.send(JSON.stringify({ what: "TerminalOutput", message: `mock-output: ${data.value}` }));
    }
    if (data.command === "start_screen") {
      socket.send(pngFrame);
      setTimeout(() => socket.readyState === socket.OPEN && socket.send(pngFrame), 100);
    }
  });
});

function close() {
  discovery.close();
  agent.close();
}

process.on("SIGINT", close);
process.on("SIGTERM", close);
console.log("Mock Discovery ws://localhost:5000 and Agent ws://localhost:8080 are ready");
