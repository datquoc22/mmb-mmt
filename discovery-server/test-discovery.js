import { WebSocketServer } from "ws";

const pngFrame = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

// Discovery Server - port 5000
const discovery = new WebSocketServer({ port: 5000 });

discovery.on("connection", (socket) => {
  console.log("Dashboard connected to Discovery Server");

  socket.on("message", (raw) => {
    try {
      const data = JSON.parse(raw.toString());

      if (data.type === "GET_LIST") {
        socket.send(
          JSON.stringify({
            devices: [
              {
                device_id: "MOCK-PC-01",
                machine_name: "Máy kiểm thử WebSocket",
                ip: "127.0.0.1",
                port: 8080,
                os: "Windows 11 Test",
              },
            ],
          })
        );

        console.log("Sent device list to Dashboard");
      }
    } catch (error) {
      console.error("Discovery error:", error);
    }
  });
});

// Agent Server - port 8080
const agent = new WebSocketServer({ port: 8080 });

agent.on("connection", (socket) => {
  console.log("Dashboard connected to Agent");

  socket.on("message", (raw) => {
    try {
      const data = JSON.parse(raw.toString());

      console.log("Agent received:", data);

      if (data.command === "get_system_info") {
        socket.send(
          JSON.stringify({
            what: "SystemInfo",
            os: "Windows 11 Test",
            cpu: "Mock CPU",
            ram: "8 GB",
          })
        );
      }

      if (data.command === "terminal") {
        socket.send(
          JSON.stringify({
            what: "TerminalOutput",
            message: `mock-output: ${data.value}`,
          })
        );
      }

      if (data.command === "start_screen") {
        socket.send(pngFrame);

        setTimeout(() => {
          if (socket.readyState === socket.OPEN) {
            socket.send(pngFrame);
          }
        }, 100);
      }

      if (data.command === "stop_screen") {
        console.log("Screen stopped");
      }
    } catch (error) {
      console.error("Agent error:", error);
    }
  });
});

function close() {
  console.log("\nStopping servers...");
  discovery.close();
  agent.close();
}

process.on("SIGINT", close);
process.on("SIGTERM", close);

console.log("========================================");
console.log("Mock servers are ready!");
console.log("Discovery: ws://localhost:5000");
console.log("Agent:     ws://localhost:8080");
console.log("========================================");