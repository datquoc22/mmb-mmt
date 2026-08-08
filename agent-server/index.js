import { WebSocketServer } from "ws";

const PORT = 8080;

const agent = new WebSocketServer({
    port: PORT
});

console.log(`Agent Server running on ws://localhost:${PORT}`);

agent.on("connection", (socket) => {
    console.log("Dashboard connected to Agent");

    socket.on("message", (raw) => {
        try {
            const data = JSON.parse(raw.toString());

            console.log("Received command:", data);
            if (data.command === "get_system_info") {
    socket.send(
        JSON.stringify({
            what: "SystemInfo",
            cpu: "Intel Core",
            ram: "16 GB",
            os: "Windows",
        })
    );
}

            
            if (data.command === "terminal") {
                const output = {
                    what: "TerminalOutput",
                    message: `agent-output: ${data.value ?? ""}`
                };

                socket.send(JSON.stringify(output));
            }

            // Screen command
            if (data.command === "start_screen") {
                socket.send(
                    JSON.stringify({
                        what: "ScreenStarted",
                        message: "Screen streaming started"
                    })
                );
            }
            if (data.command === "stop_screen") {
    socket.send(
        JSON.stringify({
            what: "ScreenStopped",
            message: "Screen streaming stopped"
        })
    );
}
        } catch (error) {
            console.error("Invalid message:", error);

            socket.send(
                JSON.stringify({
                    what: "Error",
                    message: "Invalid JSON command"
                })
            );
        }
    });

    socket.on("close", () => {
        console.log("Client disconnected from Agent");
    });

    socket.on("error", (error) => {
        console.error("WebSocket error:", error);
    });
});