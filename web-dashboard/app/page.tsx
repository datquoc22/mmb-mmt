"use client";

import Image from "next/image";
import { FormEvent, KeyboardEvent, MouseEvent, useEffect, useMemo, useRef, useState } from "react";

type Device = {
  device_id: string;
  machine_name: string;
  ip: string;
  port: number;
  os?: string;
  status?: "online" | "offline";
};

type Tab = "overview" | "screen" | "files" | "terminal" | "processes" | "apps";

const demoDevices: Device[] = [
  { device_id: "LAB-PC-01", machine_name: "Máy phòng Lab 01", ip: "192.168.1.108", port: 8080, os: "Windows 11", status: "online" },
  { device_id: "OFFICE-PC", machine_name: "Máy văn phòng", ip: "192.168.1.115", port: 8080, os: "Windows 10", status: "online" },
];

const demoProcesses = [
  ["System", "4", "0.1%", "3.2 MB"],
  ["chrome.exe", "6480", "8.4%", "612 MB"],
  ["Code.exe", "9124", "4.1%", "388 MB"],
  ["explorer.exe", "2840", "1.2%", "146 MB"],
];

const demoFiles = [
  ["Tài liệu", "Thư mục", "—"],
  ["Downloads", "Thư mục", "—"],
  ["bao-cao-do-an.pdf", "PDF", "2.4 MB"],
  ["notes.txt", "Văn bản", "18 KB"],
];

function sendJson(socket: WebSocket | null, payload: Record<string, unknown>) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
}

export default function Home() {
  const [discoveryUrl, setDiscoveryUrl] = useState("ws://localhost:5000");
  const [devices, setDevices] = useState<Device[]>(demoDevices);
  const [selectedId, setSelectedId] = useState(demoDevices[0].device_id);
  const [discoveryState, setDiscoveryState] = useState<"demo" | "connecting" | "online" | "error">("demo");
  const [agentState, setAgentState] = useState<"disconnected" | "connecting" | "online" | "error">("disconnected");
  const [activeTab, setActiveTab] = useState<Tab>("overview");
  const [screenUrl, setScreenUrl] = useState<string | null>(null);
  const [terminalLines, setTerminalLines] = useState(["RemoteDesk Console v1.0", "Chọn Kết nối máy để bắt đầu phiên làm việc."]);
  const [command, setCommand] = useState("");
  const [toast, setToast] = useState("");
  const discoveryRef = useRef<WebSocket | null>(null);
  const agentRef = useRef<WebSocket | null>(null);
  const screenObjectUrlRef = useRef<string | null>(null);
  const lastPointerSent = useRef(0);

  const selected = useMemo(() => devices.find((device) => device.device_id === selectedId) ?? devices[0], [devices, selectedId]);

  useEffect(() => () => {
    discoveryRef.current?.close();
    agentRef.current?.close();
    if (screenObjectUrlRef.current) URL.revokeObjectURL(screenObjectUrlRef.current);
  }, []);

  function notify(message: string) {
    setToast(message);
    window.setTimeout(() => setToast(""), 2600);
  }

  function connectDiscovery(event?: FormEvent) {
    event?.preventDefault();
    if (window.location.protocol === "https:" && discoveryUrl.startsWith("ws://")) {
      setDiscoveryState("error");
      notify("Trang HTTPS yêu cầu địa chỉ wss://. Hãy chạy bản local nếu server chỉ hỗ trợ ws://.");
      return;
    }
    discoveryRef.current?.close();
    setDiscoveryState("connecting");
    try {
      const socket = new WebSocket(discoveryUrl);
      discoveryRef.current = socket;
      socket.onopen = () => {
        setDiscoveryState("online");
        sendJson(socket, { type: "GET_LIST" });
        notify("Đã kết nối Discovery Server");
      };
      socket.onmessage = (event) => {
        try {
          const data = JSON.parse(String(event.data));
          let list = data.devices ?? data.message ?? data;
          if (typeof list === "string") {
            const parsed = JSON.parse(list);
            list = parsed.devices ?? parsed;
          }
          if (Array.isArray(list)) {
            const normalized = list.map((item: Record<string, unknown>) => ({
              device_id: String(item.device_id ?? item.id ?? item.machine_name),
              machine_name: String(item.machine_name ?? item.name ?? "Máy không tên"),
              ip: String(item.ip ?? item.address ?? "127.0.0.1"),
              port: Number(item.port ?? 8080),
              os: String(item.os ?? "Windows"),
              status: "online" as const,
            }));
            setDevices(normalized);
            if (normalized[0]) setSelectedId(normalized[0].device_id);
          }
        } catch { notify("Discovery Server gửi dữ liệu không hợp lệ"); }
      };
      socket.onerror = () => setDiscoveryState("error");
      socket.onclose = () => setDiscoveryState((state) => state === "error" ? "error" : "demo");
    } catch { setDiscoveryState("error"); }
  }

  function connectAgent() {
    if (!selected) return;
    if (window.location.protocol === "https:") {
      setAgentState("error");
      notify("Bản trực tuyến cần Agent hỗ trợ WSS. Với WS trong mạng LAN, hãy chạy Dashboard local.");
      return;
    }
    agentRef.current?.close();
    setAgentState("connecting");
    try {
      const socket = new WebSocket(`ws://${selected.ip}:${selected.port}`);
      socket.binaryType = "blob";
      agentRef.current = socket;
      socket.onopen = () => {
        setAgentState("online");
        sendJson(socket, { command: "get_system_info" });
        notify(`Đã kết nối ${selected.machine_name}`);
      };
      socket.onmessage = (event) => {
        if (event.data instanceof Blob) {
          if (screenObjectUrlRef.current) URL.revokeObjectURL(screenObjectUrlRef.current);
          const nextUrl = URL.createObjectURL(event.data);
          screenObjectUrlRef.current = nextUrl;
          setScreenUrl(nextUrl);
          return;
        }
        try {
          const data = JSON.parse(String(event.data));
          if (data.what === "TerminalOutput" || data.type === "terminal") {
            setTerminalLines((lines) => [...lines, String(data.message ?? data.output ?? "")]);
          }
          if (data.what === "SystemInfo") {
          console.log("SystemInfo:", data);
          }
          if (data.what === "ScreenFrame" && data.message) {
            if (screenObjectUrlRef.current) URL.revokeObjectURL(screenObjectUrlRef.current);
            screenObjectUrlRef.current = null;
            setScreenUrl(`data:image/jpeg;base64,${data.message}`);
          }
        } catch { setTerminalLines((lines) => [...lines, String(event.data)]); }
      };
      socket.onerror = () => setAgentState("error");
      socket.onclose = () => setAgentState((state) => state === "error" ? "error" : "disconnected");
    } catch { setAgentState("error"); }
  }

  function runCommand(event: FormEvent) {
    event.preventDefault();
    const value = command.trim();
    if (!value) return;
    setTerminalLines((lines) => [...lines, `C:\\Users\\Admin> ${value}`]);
    sendJson(agentRef.current, { command: "terminal", value });
    if (agentState !== "online") setTerminalLines((lines) => [...lines, "[Demo] Lệnh đã được ghi nhận. Hãy kết nối Agent để nhận kết quả thật."]);
    setCommand("");
  }

  function sendPointer(event: MouseEvent<HTMLDivElement>, action: "move" | "down" | "up") {
    if (action === "move" && Date.now() - lastPointerSent.current < 50) return;
    lastPointerSent.current = Date.now();
    const rect = event.currentTarget.getBoundingClientRect();
    sendJson(agentRef.current, {
      command: "mouse",
      action,
      button: event.button === 2 ? "right" : "left",
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    });
  }

  function sendKey(event: KeyboardEvent<HTMLDivElement>, action: "down" | "up") {
    event.preventDefault();
    sendJson(agentRef.current, { command: "keyboard", action, key: event.key, code: event.code });
  }

  const nav: { id: Tab; label: string; icon: string }[] = [
    { id: "overview", label: "Tổng quan", icon: "⌂" },
    { id: "screen", label: "Điều khiển màn hình", icon: "▣" },
    { id: "files", label: "Quản lý tập tin", icon: "□" },
    { id: "terminal", label: "Remote Terminal", icon: ">_" },
    { id: "processes", label: "Tiến trình", icon: "≡" },
    { id: "apps", label: "Ứng dụng", icon: "⊞" },
  ];

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark">R</span><div><strong>RemoteDesk</strong><small>Control Center</small></div></div>
        <nav>
          {nav.map((item) => <button key={item.id} className={activeTab === item.id ? "active" : ""} onClick={() => setActiveTab(item.id)}><span>{item.icon}</span>{item.label}</button>)}
        </nav>
        <div className="sidebar-foot"><span className="pulse" /> Hệ thống sẵn sàng<small>Web Client · Phúc Lộc</small></div>
      </aside>

      <section className="workspace">
        <header className="topbar">
          <div><p className="eyebrow">BẢNG ĐIỀU KHIỂN</p><h1>{nav.find((item) => item.id === activeTab)?.label}</h1></div>
          <form className="discovery-form" onSubmit={connectDiscovery}>
            <label>Discovery Server<input value={discoveryUrl} onChange={(e) => setDiscoveryUrl(e.target.value)} aria-label="Địa chỉ Discovery Server" /></label>
            <button type="submit">{discoveryState === "connecting" ? "Đang nối…" : "Kết nối"}</button>
            <span className={`connection ${discoveryState}`}>{discoveryState === "online" ? "Trực tuyến" : discoveryState === "demo" ? "Chế độ demo" : discoveryState === "error" ? "Lỗi kết nối" : "Đang kết nối"}</span>
          </form>
        </header>

        <div className="content">
          <section className="device-strip">
            <div className="section-heading"><div><h2>Thiết bị trong mạng</h2><p>{devices.length} thiết bị khả dụng</p></div><button className="ghost" onClick={() => discoveryRef.current && sendJson(discoveryRef.current, { type: "GET_LIST" })}>↻ Làm mới</button></div>
            <div className="device-list">
              {devices.map((device) => <button key={device.device_id} className={`device-card ${selectedId === device.device_id ? "selected" : ""}`} onClick={() => setSelectedId(device.device_id)}>
                <span className="device-icon">▰</span><span><strong>{device.machine_name}</strong><small>{device.ip}:{device.port}</small></span><i>ONLINE</i>
              </button>)}
            </div>
          </section>

          {selected && <section className="selected-bar">
            <div><span className="computer-avatar">▰</span><div><strong>{selected.machine_name}</strong><p>{selected.os} · {selected.device_id}</p></div></div>
            <div className="session-state"><span className={agentState === "online" ? "dot green" : "dot"} />{agentState === "online" ? "Phiên đang hoạt động" : "Chưa kết nối Agent"}</div>
            <button className="primary" onClick={connectAgent}>{agentState === "connecting" ? "Đang kết nối…" : agentState === "online" ? "Kết nối lại" : "Kết nối máy"}</button>
          </section>}

          {activeTab === "overview" && <Overview onOpen={setActiveTab} />}
          {activeTab === "screen" && <ScreenPanel screenUrl={screenUrl} online={agentState === "online"} onCommand={(command) => sendJson(agentRef.current, { command })} onPointer={sendPointer} onKey={sendKey} />}
          {activeTab === "files" && <DataPanel title="C:\\Users\\Admin" columns={["Tên", "Loại", "Kích thước"]} rows={demoFiles} action="Tải tệp lên" onAction={() => notify("Chọn tệp sẽ được bổ sung khi Agent hỗ trợ upload.")} />}
          {activeTab === "terminal" && <Terminal lines={terminalLines} command={command} setCommand={setCommand} runCommand={runCommand} />}
          {activeTab === "processes" && <DataPanel title="Tiến trình đang chạy" columns={["Tên", "PID", "CPU", "RAM"]} rows={demoProcesses} action="Làm mới" onAction={() => sendJson(agentRef.current, { command: "get_process_list" })} />}
          {activeTab === "apps" && <DataPanel title="Ứng dụng đã cài đặt" columns={["Ứng dụng", "Phiên bản", "Trạng thái"]} rows={[["Google Chrome", "126.0", "Sẵn sàng"], ["Visual Studio Code", "1.91", "Đang chạy"], ["VLC media player", "3.0.21", "Sẵn sàng"]]} action="Quét ứng dụng" onAction={() => sendJson(agentRef.current, { command: "get_installed_apps" })} />}
        </div>
      </section>
      {toast && <div className="toast">{toast}</div>}
    </main>
  );
}

function Overview({ onOpen }: { onOpen: (tab: Tab) => void }) {
  return <div className="dashboard-grid">
    <section className="metrics">
      <article><div><span>CPU</span><strong>24%</strong></div><div className="meter"><i style={{ width: "24%" }} /></div><small>Intel Core · Bình thường</small></article>
      <article><div><span>RAM</span><strong>6.8 / 16 GB</strong></div><div className="meter violet"><i style={{ width: "42%" }} /></div><small>42% đang sử dụng</small></article>
      <article><div><span>Ổ đĩa C:</span><strong>186 GB trống</strong></div><div className="meter amber"><i style={{ width: "61%" }} /></div><small>289 / 475 GB đã dùng</small></article>
    </section>
    <section className="quick-actions"><div className="section-heading"><div><h2>Thao tác nhanh</h2><p>Các công cụ điều khiển thường dùng</p></div></div><div className="action-grid">
      {[["screen", "▣", "Điều khiển màn hình", "Xem và thao tác trực tiếp"], ["files", "□", "Quản lý tập tin", "Duyệt, tải lên và tải xuống"], ["terminal", ">_", "Mở Terminal", "Thực thi lệnh từ xa"], ["processes", "≡", "Xem tiến trình", "Theo dõi và kết thúc tác vụ"]].map(([tab, icon, title, text]) => <button key={tab} onClick={() => onOpen(tab as Tab)}><span>{icon}</span><div><strong>{title}</strong><small>{text}</small></div><b>→</b></button>)}
    </div></section>
    <section className="activity"><div className="section-heading"><div><h2>Hoạt động gần đây</h2><p>Nhật ký phiên làm việc</p></div></div>{[["Kết nối thiết bị", "Máy phòng Lab 01", "Vừa xong"], ["Cập nhật danh sách", "Discovery Server", "2 phút trước"], ["Nhận thông tin hệ thống", "CPU, RAM, OS", "5 phút trước"]].map((x) => <div className="activity-row" key={x[0]}><span>✓</span><div><strong>{x[0]}</strong><small>{x[1]}</small></div><time>{x[2]}</time></div>)}</section>
  </div>;
}

function ScreenPanel({ screenUrl, online, onCommand, onPointer, onKey }: { screenUrl: string | null; online: boolean; onCommand: (command: string) => void; onPointer: (e: MouseEvent<HTMLDivElement>, action: "move" | "down" | "up") => void; onKey: (e: KeyboardEvent<HTMLDivElement>, action: "down" | "up") => void }) {
  return <section className="panel screen-section"><div className="panel-toolbar"><div><strong>Màn hình từ xa</strong><small>{online ? "Đang nhận dữ liệu thời gian thực" : "Kết nối Agent để bắt đầu"}</small></div><div><button onClick={() => onCommand("start_screen")}>▶ Bắt đầu</button><button onClick={() => onCommand("stop_screen")}>■ Dừng</button><button onClick={() => document.documentElement.requestFullscreen?.()}>⛶ Toàn màn hình</button></div></div>
    <button type="button" className="remote-screen" aria-label="Khu vực điều khiển màn hình từ xa" onMouseMove={(e) => onPointer(e, "move")} onMouseDown={(e) => onPointer(e, "down")} onMouseUp={(e) => onPointer(e, "up")} onContextMenu={(e) => e.preventDefault()} onKeyDown={(e) => onKey(e, "down")} onKeyUp={(e) => onKey(e, "up")}>
      {screenUrl ? <Image src={screenUrl} alt="Màn hình máy tính từ xa" fill unoptimized /> : <div className="screen-empty"><span>▰</span><strong>Chưa có luồng màn hình</strong><p>Kết nối máy, sau đó nhấn “Bắt đầu”.</p><small>Nhấp vào khung này để gửi bàn phím và chuột.</small></div>}
    </button>
  </section>;
}

function DataPanel({ title, columns, rows, action, onAction }: { title: string; columns: string[]; rows: string[][]; action: string; onAction: () => void }) {
  return <section className="panel data-panel"><div className="panel-toolbar"><div><strong>{title}</strong><small>Dữ liệu mẫu sẽ được thay bằng phản hồi từ Agent</small></div><button onClick={onAction}>{action}</button></div><div className="table-wrap"><table><thead><tr>{columns.map((column) => <th key={column}>{column}</th>)}</tr></thead><tbody>{rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{j === 0 ? <><span className="file-dot" />{cell}</> : cell}</td>)}</tr>)}</tbody></table></div></section>;
}

function Terminal({ lines, command, setCommand, runCommand }: { lines: string[]; command: string; setCommand: (value: string) => void; runCommand: (event: FormEvent) => void }) {
  return <section className="panel terminal"><div className="terminal-head"><span className="term-dot red" /><span className="term-dot yellow" /><span className="term-dot green" /><strong>Remote Terminal</strong></div><div className="terminal-output" aria-live="polite">{lines.map((line, i) => <p key={i}>{line}</p>)}</div><form onSubmit={runCommand}><span>C:\Users\Admin&gt;</span><input value={command} onChange={(e) => setCommand(e.target.value)} placeholder="Nhập lệnh…" aria-label="Lệnh terminal" /><button type="submit">Gửi</button></form></section>;
}
