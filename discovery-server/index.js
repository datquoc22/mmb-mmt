import { WebSocketServer } from "ws";

const PORT = 5000;

const discovery = new WebSocketServer({
    port: PORT
});

console.log(
    `Discovery Server running on ws://localhost:${PORT}`
);

discovery.on("connection", (socket) => {
    console.log("Dashboard connected");

    socket.on("message", (raw) => {
        try {
            const data = JSON.parse(raw.toString());

            console.log("Received:", data);

            if (data.type === "GET_LIST") {
                const response = {
                    devices: [
                        {
                            device_id: "AGENT-PC-01",
                            machine_name: "My Computer",
                            ip: "127.0.0.1",
                            port: 8080,
                            os: "Windows"
                        }
                    ]
                };

                socket.send(JSON.stringify(response));

                console.log("Device list sent");
            }
        } catch (error) {
            console.error("Invalid message:", error);
        }
    });

    socket.on("close", () => {
        console.log("Dashboard disconnected");
    });
});