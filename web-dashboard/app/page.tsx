"use client";

import Image from "next/image";
import { ChangeEvent, FormEvent, KeyboardEvent, MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

type Device = { device_id: string; machine_name: string; ip: string; port: number; os?: string; status?: "online" | "offline" };
type SystemInfo = { hostname?: string; os?: string; cpu?: string; cpu_count?: number; ram_total?: number; ram_used?: number; ram_total_text?: string; ram_used_text?: string; disk_total?: number; disk_free?: number; disk_total_text?: string; disk_free_text?: string };
type FileEntry = { name: string; path: string; type: "file" | "folder"; size_text: string; modified?: string | null };
type ProcessEntry = { name: string; pid: number; cpu: number; memory_text: string };
type AppEntry = { name: string; version?: string; location?: string };
type Tab = "overview" | "screen" | "files" | "terminal" | "processes" | "apps";
type ConnectionState = "disconnected" | "connecting" | "online" | "error";

function sendJson(socket: WebSocket | null, payload: Record<string, unknown>) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
}

function percent(part = 0, total = 0) {
  if (!total) return 0;
  return Math.max(0, Math.min(100, Math.round((part / total) * 100)));
}

function downloadBase64(name: string, content: string) {
  const binary = atob(content);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const url = URL.createObjectURL(new Blob([bytes]));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}

export default function Home() {
  const [discoveryUrl, setDiscoveryUrl] = useState("ws://localhost:5000");
  const [agentToken, setAgentToken] = useState("");
  const [devices, setDevices] = useState<Device[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [discoveryState, setDiscoveryState] = useState<ConnectionState>("disconnected");
  const [agentState, setAgentState] = useState<ConnectionState>("disconnected");
  const [activeTab, setActiveTab] = useState<Tab>("overview");
  const [screenUrl, setScreenUrl] = useState<string | null>(null);
  const [systemInfo, setSystemInfo] = useState<SystemInfo>({});
  const [terminalLines, setTerminalLines] = useState(["RemoteDesk Console v1.0", "Kết nối một máy để bắt đầu phiên làm việc."]);
  const [terminalCwd, setTerminalCwd] = useState("C:\\Users");
  const [command, setCommand] = useState("");
  const [currentPath, setCurrentPath] = useState("");
  const [parentPath, setParentPath] = useState("");
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [processes, setProcesses] = useState<ProcessEntry[]>([]);
  const [apps, setApps] = useState<AppEntry[]>([]);
  const [toast, setToast] = useState("");
  const discoveryRef = useRef<WebSocket | null>(null);
  const agentRef = useRef<WebSocket | null>(null);
  const agentDeviceIdRef = useRef("");
  const screenObjectUrlRef = useRef<string | null>(null);
  const lastPointerSent = useRef(0);
  const toastTimerRef = useRef<number | null>(null);
  const selected = useMemo(() => devices.find((device) => device.device_id === selectedId), [devices, selectedId]);

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(""), 3200);
  }, []);

  const sendAgent = useCallback((payload: Record<string, unknown>) => {
    if (agentRef.current?.readyState !== WebSocket.OPEN) {
      notify("Chưa kết nối Agent.");
      return false;
    }
    sendJson(agentRef.current, { ...payload, request_id: crypto.randomUUID() });
    return true;
  }, [notify]);

  const clearScreenFrame = useCallback(() => {
    if (screenObjectUrlRef.current) URL.revokeObjectURL(screenObjectUrlRef.current);
    screenObjectUrlRef.current = null;
    setScreenUrl(null);
  }, []);

  const resetAgentSession = useCallback(() => {
    clearScreenFrame();
    setSystemInfo({});
    setTerminalLines(["RemoteDesk Console v1.0", "Kết nối một máy để bắt đầu phiên làm việc."]);
    setTerminalCwd("C:\\Users");
    setCurrentPath("");
    setParentPath("");
    setFiles([]);
    setProcesses([]);
    setApps([]);
  }, [clearScreenFrame]);

  const disconnectAgent = useCallback(() => {
    const socket = agentRef.current;
    agentRef.current = null;
    agentDeviceIdRef.current = "";
    socket?.close(1000, "Switching device");
    setAgentState("disconnected");
    resetAgentSession();
  }, [resetAgentSession]);

  useEffect(() => () => {
    const discoverySocket = discoveryRef.current;
    const agentSocket = agentRef.current;
    discoveryRef.current = null;
    agentRef.current = null;
    discoverySocket?.close();
    agentSocket?.close();
    if (screenObjectUrlRef.current) URL.revokeObjectURL(screenObjectUrlRef.current);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
  }, []);

  useEffect(() => {
    if (agentDeviceIdRef.current && agentDeviceIdRef.current !== selectedId) disconnectAgent();
  }, [disconnectAgent, selectedId]);

  function connectDiscovery(event?: FormEvent) {
    event?.preventDefault();
    if (window.location.protocol === "https:" && discoveryUrl.startsWith("ws://")) {
      setDiscoveryState("error");
      notify("Trang HTTPS cần địa chỉ wss://. Hãy chạy Dashboard local khi dùng ws:// trong mạng LAN.");
      return;
    }
    const previousSocket = discoveryRef.current;
    discoveryRef.current = null;
    previousSocket?.close();
    setDevices([]);
    setSelectedId("");
    setDiscoveryState("connecting");
    try {
      const socket = new WebSocket(discoveryUrl);
      discoveryRef.current = socket;
      socket.onopen = () => {
        if (discoveryRef.current !== socket) return;
        setDiscoveryState("online");
        sendJson(socket, { type: "SUBSCRIBE" });
        notify("Đã kết nối Discovery Server.");
      };
      socket.onmessage = (event) => {
        if (discoveryRef.current !== socket) return;
        try {
          const data = JSON.parse(String(event.data));
          if (!Array.isArray(data.devices)) return;
          const normalized = data.devices.map((item: Record<string, unknown>) => ({
            device_id: String(item.device_id ?? item.id ?? item.machine_name),
            machine_name: String(item.machine_name ?? item.name ?? "Máy không tên"),
            ip: String(item.ip ?? item.address ?? "127.0.0.1"),
            port: Number(item.port ?? 8080),
            os: String(item.os ?? "Windows"),
            status: "online" as const,
          }));
          setDevices(normalized);
          setSelectedId((id) => normalized.some((item: Device) => item.device_id === id) ? id : normalized[0]?.device_id ?? "");
        } catch {
          notify("Discovery Server gửi dữ liệu không hợp lệ.");
        }
      };
      socket.onerror = () => {
        if (discoveryRef.current === socket) setDiscoveryState("error");
      };
      socket.onclose = () => {
        if (discoveryRef.current !== socket) return;
        discoveryRef.current = null;
        setDevices([]);
        setSelectedId("");
        setDiscoveryState((state) => state === "error" ? "error" : "disconnected");
      };
    } catch {
      discoveryRef.current = null;
      setDiscoveryState("error");
    }
  }

  function connectAgent() {
    if (!selected) return;
    if (window.location.protocol === "https:") {
      setAgentState("error");
      notify("Trang HTTPS cần Agent hỗ trợ WSS. Hãy chạy Dashboard local cho bản demo LAN.");
      return;
    }
    const previousSocket = agentRef.current;
    agentRef.current = null;
    agentDeviceIdRef.current = "";
    previousSocket?.close(1000, "Reconnecting");
    resetAgentSession();
    setAgentState("connecting");
    const query = agentToken ? `?token=${encodeURIComponent(agentToken)}` : "";
    try {
      const socket = new WebSocket(`ws://${selected.ip}:${selected.port}${query}`);
      socket.binaryType = "blob";
      agentRef.current = socket;
      agentDeviceIdRef.current = selected.device_id;
      socket.onopen = () => {
        if (agentRef.current !== socket) return;
        setAgentState("online");
        sendJson(socket, { command: "get_system_info" });
        notify(`Đã kết nối ${selected.machine_name}.`);
      };
      socket.onmessage = (event) => {
        if (agentRef.current !== socket) return;
        if (event.data instanceof Blob) {
          if (screenObjectUrlRef.current) URL.revokeObjectURL(screenObjectUrlRef.current);
          const nextUrl = URL.createObjectURL(event.data);
          screenObjectUrlRef.current = nextUrl;
          setScreenUrl(nextUrl);
          return;
        }
        try {
          const data = JSON.parse(String(event.data));
          const message = data.message;
          if (data.what === "SystemInfo" && message && typeof message === "object") setSystemInfo(message);
          if (data.what === "TerminalOutput") {
            const output = typeof message === "object" ? String(message.output ?? "") : String(message ?? "");
            if (typeof message === "object" && message.cwd) setTerminalCwd(String(message.cwd));
            if (output) setTerminalLines((lines) => [...lines, output]);
          }
          if (data.what === "DirectoryList" && message && typeof message === "object") {
            setCurrentPath(String(message.path ?? ""));
            setParentPath(String(message.parent ?? ""));
            setFiles(Array.isArray(message.entries) ? message.entries : []);
          }
          if (data.what === "ProcessList") setProcesses(Array.isArray(message) ? message : []);
          if (data.what === "InstalledApps") setApps(Array.isArray(message) ? message : []);
          if (data.what === "FileDownload" && message?.content) downloadBase64(String(message.name || "download.bin"), String(message.content));
          if (data.what === "OperationResult") notify(String(message));
          if (data.what === "Error") notify(`Agent: ${String(message)}`);
        } catch {
          setTerminalLines((lines) => [...lines, String(event.data)]);
        }
      };
      socket.onerror = () => {
        if (agentRef.current !== socket) return;
        setAgentState("error");
        notify("Không thể kết nối Agent. Kiểm tra địa chỉ, token và cổng 8080.");
      };
      socket.onclose = () => {
        if (agentRef.current !== socket) return;
        agentRef.current = null;
        agentDeviceIdRef.current = "";
        setAgentState((state) => state === "error" ? "error" : "disconnected");
        resetAgentSession();
      };
    } catch {
      agentRef.current = null;
      agentDeviceIdRef.current = "";
      setAgentState("error");
    }
  }

  useEffect(() => {
    if (agentState !== "online") return;
    if (activeTab === "overview") sendAgent({ command: "get_system_info" });
    if (activeTab === "files") sendAgent({ command: "list_directory", path: currentPath || undefined });
    if (activeTab === "processes") sendAgent({ command: "get_process_list" });
    if (activeTab === "apps") sendAgent({ command: "get_installed_apps" });
  }, [activeTab, agentState, currentPath, sendAgent]);

  function runCommand(event: FormEvent) {
    event.preventDefault();
    const value = command.trim();
    if (!value) return;
    setTerminalLines((lines) => [...lines, `${terminalCwd}> ${value}`]);
    sendAgent({ command: "terminal", value });
    setCommand("");
  }

  function sendPointer(event: MouseEvent<HTMLButtonElement>, action: "move" | "down" | "up") {
    if (agentState !== "online") return;
    if (action === "move" && Date.now() - lastPointerSent.current < 50) return;
    lastPointerSent.current = Date.now();
    const rect = event.currentTarget.getBoundingClientRect();
    sendJson(agentRef.current, { command: "mouse", action, button: event.button === 2 ? "right" : event.button === 1 ? "middle" : "left", x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)), y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) });
  }

  function sendKey(event: KeyboardEvent<HTMLButtonElement>, action: "down" | "up") {
    if (agentState !== "online") return;
    event.preventDefault();
    sendJson(agentRef.current, { command: "keyboard", action, key: event.key, code: event.code });
  }

  async function uploadFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!currentPath) {
      notify("Hãy mở một thư mục trước khi tải tệp lên.");
      return;
    }
    const buffer = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (const byte of buffer) binary += String.fromCharCode(byte);
    const separator = currentPath.includes("\\") ? "\\" : "/";
    sendAgent({ command: "upload_file", name: file.name, path: `${currentPath}${separator}${file.name}`, content: btoa(binary) });
    event.target.value = "";
  }

  const nav: { id: Tab; label: string; icon: string }[] = [
    { id: "overview", label: "Tổng quan", icon: "⌂" }, { id: "screen", label: "Điều khiển màn hình", icon: "▣" }, { id: "files", label: "Quản lý tập tin", icon: "□" }, { id: "terminal", label: "Remote Terminal", icon: ">_" }, { id: "processes", label: "Tiến trình", icon: "≡" }, { id: "apps", label: "Ứng dụng", icon: "⊞" },
  ];

  return <main className="app-shell">
    <aside className="sidebar"><div className="brand"><span className="brand-mark">R</span><div><strong>RemoteDesk</strong><small>Control Center</small></div></div><nav>{nav.map((item) => <button key={item.id} className={activeTab === item.id ? "active" : ""} onClick={() => setActiveTab(item.id)}><span>{item.icon}</span>{item.label}</button>)}</nav><div className="sidebar-foot"><span className="pulse" /> Hệ thống sẵn sàng<small>Web Client · Phúc Lộc</small></div></aside>
    <section className="workspace"><header className="topbar"><div><p className="eyebrow">BẢNG ĐIỀU KHIỂN</p><h1>{nav.find((item) => item.id === activeTab)?.label}</h1></div><form className="discovery-form" onSubmit={connectDiscovery}><label>Discovery Server<input value={discoveryUrl} onChange={(event) => setDiscoveryUrl(event.target.value)} aria-label="Địa chỉ Discovery Server" /></label><label>Agent token<input className="token-input" type="password" autoComplete="current-password" value={agentToken} onChange={(event) => setAgentToken(event.target.value)} placeholder="Không bắt buộc" aria-label="Agent token" /></label><button type="submit">{discoveryState === "connecting" ? "Đang nối…" : "Kết nối"}</button><span className={`connection ${discoveryState}`}>{discoveryState === "online" ? "Trực tuyến" : discoveryState === "error" ? "Lỗi kết nối" : discoveryState === "connecting" ? "Đang kết nối" : "Chưa kết nối"}</span></form></header>
      <div className="content"><section className="device-strip"><div className="section-heading"><div><h2>Thiết bị trong mạng</h2><p>{devices.length} thiết bị đang trực tuyến</p></div><button className="ghost" onClick={() => sendJson(discoveryRef.current, { type: "GET_LIST" })}>↻ Làm mới</button></div>{devices.length > 0 ? <div className="device-list">{devices.map((device) => <button key={device.device_id} className={`device-card ${selectedId === device.device_id ? "selected" : ""}`} onClick={() => setSelectedId(device.device_id)}><span className="device-icon">▰</span><span><strong>{device.machine_name}</strong><small>{device.ip}:{device.port}</small></span><i>ONLINE</i></button>)}</div> : <div className="empty-state">Kết nối Discovery Server và khởi động Agent để tìm máy trong mạng.</div>}</section>
        {selected ? <section className="selected-bar"><div><span className="computer-avatar">▰</span><div><strong>{selected.machine_name}</strong><p>{selected.os} · {selected.device_id}</p></div></div><div className="session-state"><span className={agentState === "online" ? "dot green" : "dot"} />{agentState === "online" ? "Phiên đang hoạt động" : "Chưa kết nối Agent"}</div><button className="primary" onClick={connectAgent}>{agentState === "connecting" ? "Đang kết nối…" : agentState === "online" ? "Kết nối lại" : "Kết nối máy"}</button></section> : <div className="selected-bar status-copy">Chưa chọn được máy. Hãy chạy Discovery Server và Agent trước.</div>}
        {activeTab === "overview" && <Overview info={systemInfo} onOpen={setActiveTab} />}
        {activeTab === "screen" && <ScreenPanel screenUrl={screenUrl} online={agentState === "online"} onCommand={(action) => sendAgent({ command: action })} onPointer={sendPointer} onKey={sendKey} />}
        {activeTab === "files" && <FilePanel currentPath={currentPath} parentPath={parentPath} files={files} onBrowse={(pathValue) => sendAgent({ command: "list_directory", path: pathValue })} onUpload={uploadFile} onDownload={(file) => sendAgent({ command: "download_file", path: file.path })} onDelete={(file) => { if (window.confirm(`Xóa ${file.name}?`)) sendAgent({ command: "delete_file", path: file.path }); }} />}
        {activeTab === "terminal" && <Terminal lines={terminalLines} cwd={terminalCwd} command={command} setCommand={setCommand} runCommand={runCommand} />}
        {activeTab === "processes" && <ProcessPanel rows={processes} onRefresh={() => sendAgent({ command: "get_process_list" })} onKill={(pid) => { if (window.confirm(`Dừng tiến trình PID ${pid}?`)) sendAgent({ command: "kill_process", pid }); }} />}
        {activeTab === "apps" && <AppPanel rows={apps} onRefresh={() => sendAgent({ command: "get_installed_apps" })} />}
      </div></section>{toast && <div className="toast">{toast}</div>}
  </main>;
}

function Overview({ info, onOpen }: { info: SystemInfo; onOpen: (tab: Tab) => void }) {
  const ramPercent = percent(info.ram_used, info.ram_total);
  const diskUsed = Math.max(0, Number(info.disk_total || 0) - Number(info.disk_free || 0));
  const diskPercent = percent(diskUsed, info.disk_total);
  return <div className="dashboard-grid"><section className="metrics"><article><div><span>CPU</span><strong>{info.cpu_count ? `${info.cpu_count} luồng` : "Chưa có dữ liệu"}</strong></div><div className="meter"><i style={{ width: info.cpu_count ? "35%" : "0%" }} /></div><small>{info.cpu || "Kết nối Agent để đọc cấu hình"}</small></article><article><div><span>RAM</span><strong>{info.ram_used_text && info.ram_total_text ? `${info.ram_used_text} / ${info.ram_total_text}` : "Chưa có dữ liệu"}</strong></div><div className="meter violet"><i style={{ width: `${ramPercent}%` }} /></div><small>{ramPercent}% đang sử dụng</small></article><article><div><span>Ổ đĩa C:</span><strong>{info.disk_free_text ? `${info.disk_free_text} trống` : "Chưa có dữ liệu"}</strong></div><div className="meter amber"><i style={{ width: `${diskPercent}%` }} /></div><small>{info.disk_total_text ? `Tổng dung lượng ${info.disk_total_text}` : "Không có thông tin ổ đĩa"}</small></article></section>
    <section className="quick-actions"><div className="section-heading"><div><h2>Thao tác nhanh</h2><p>Các công cụ điều khiển thường dùng</p></div></div><div className="action-grid">{[["screen", "▣", "Điều khiển màn hình", "Xem và thao tác trực tiếp"], ["files", "□", "Quản lý tập tin", "Duyệt, tải lên và tải xuống"], ["terminal", ">_", "Mở Terminal", "Thực thi lệnh từ xa"], ["processes", "≡", "Xem tiến trình", "Theo dõi và kết thúc tác vụ"]].map(([tab, icon, title, text]) => <button key={tab} onClick={() => onOpen(tab as Tab)}><span>{icon}</span><div><strong>{title}</strong><small>{text}</small></div><b>→</b></button>)}</div></section>
    <section className="activity"><div className="section-heading"><div><h2>Thông tin phiên</h2><p>Dữ liệu từ Agent đang chọn</p></div></div><div className="activity-row"><span>✓</span><div><strong>{info.hostname || "Chưa kết nối"}</strong><small>{info.os || "Chưa nhận thông tin hệ điều hành"}</small></div><time>Agent</time></div><div className="activity-row"><span>✓</span><div><strong>WebSocket hai chiều</strong><small>Lệnh JSON và khung hình nhị phân</small></div><time>RFC 6455</time></div></section></div>;
}

function ScreenPanel({ screenUrl, online, onCommand, onPointer, onKey }: { screenUrl: string | null; online: boolean; onCommand: (command: string) => void; onPointer: (event: MouseEvent<HTMLButtonElement>, action: "move" | "down" | "up") => void; onKey: (event: KeyboardEvent<HTMLButtonElement>, action: "down" | "up") => void }) {
  return <section className="panel screen-section"><div className="panel-toolbar"><div><strong>Màn hình từ xa</strong><small>{online ? "Sẵn sàng nhận khung hình và gửi chuột, bàn phím" : "Kết nối Agent để bắt đầu"}</small></div><div><button onClick={() => onCommand("start_screen")}>▶ Bắt đầu</button><button onClick={() => onCommand("stop_screen")}>■ Dừng</button><button onClick={() => document.documentElement.requestFullscreen?.()}>⛶ Toàn màn hình</button></div></div><button type="button" className="remote-screen" aria-label="Khu vực điều khiển màn hình từ xa" onMouseMove={(event) => onPointer(event, "move")} onMouseDown={(event) => onPointer(event, "down")} onMouseUp={(event) => onPointer(event, "up")} onContextMenu={(event) => event.preventDefault()} onKeyDown={(event) => onKey(event, "down")} onKeyUp={(event) => onKey(event, "up")}>{screenUrl ? <Image src={screenUrl} alt="Màn hình máy tính từ xa" fill unoptimized /> : <div className="screen-empty"><span>▰</span><strong>Chưa có luồng màn hình</strong><p>Kết nối máy, sau đó nhấn “Bắt đầu”.</p><small>Nhấp vào khung để gửi bàn phím và chuột.</small></div>}</button></section>;
}

function FilePanel({ currentPath, parentPath, files, onBrowse, onUpload, onDownload, onDelete }: { currentPath: string; parentPath: string; files: FileEntry[]; onBrowse: (path: string) => void; onUpload: (event: ChangeEvent<HTMLInputElement>) => void; onDownload: (file: FileEntry) => void; onDelete: (file: FileEntry) => void }) {
  return <section className="panel data-panel"><div className="panel-toolbar"><div><strong>Quản lý tập tin</strong><small>Duyệt và truyền tệp tối đa 20 MB qua WebSocket</small></div><div className="inline-actions"><label className="upload-button">Tải tệp lên<input type="file" onChange={onUpload} /></label><button onClick={() => onBrowse(currentPath)}>Làm mới</button></div></div><form className="path-bar" onSubmit={(event) => { event.preventDefault(); const data = new FormData(event.currentTarget); onBrowse(String(data.get("path") || "")); }}><button type="button" disabled={!parentPath} onClick={() => onBrowse(parentPath)}>↑ Thư mục cha</button><input key={currentPath} name="path" defaultValue={currentPath} placeholder="Nhập đường dẫn trên máy Agent" /><button type="submit">Mở</button></form><div className="table-wrap"><table><thead><tr><th>Tên</th><th>Loại</th><th>Kích thước</th><th>Thao tác</th></tr></thead><tbody>{files.map((file) => <tr key={file.path}><td><span className="file-dot" />{file.type === "folder" ? <button className="link-button" onClick={() => onBrowse(file.path)}>{file.name}</button> : file.name}</td><td>{file.type === "folder" ? "Thư mục" : "Tệp"}</td><td>{file.size_text}</td><td className="table-action">{file.type === "file" && <button onClick={() => onDownload(file)}>Tải xuống</button>}<button className="danger" onClick={() => onDelete(file)}>Xóa</button></td></tr>)}</tbody></table>{files.length === 0 && <div className="empty-state">Chưa có dữ liệu thư mục.</div>}</div></section>;
}

function ProcessPanel({ rows, onRefresh, onKill }: { rows: ProcessEntry[]; onRefresh: () => void; onKill: (pid: number) => void }) {
  return <section className="panel data-panel"><div className="panel-toolbar"><div><strong>Tiến trình đang chạy</strong><small>{rows.length} tiến trình nhận từ Agent</small></div><button onClick={onRefresh}>Làm mới</button></div><div className="table-wrap"><table><thead><tr><th>Tên</th><th>PID</th><th>CPU time</th><th>RAM</th><th>Thao tác</th></tr></thead><tbody>{rows.map((row) => <tr key={`${row.pid}-${row.name}`}><td><span className="file-dot" />{row.name}</td><td>{row.pid}</td><td>{row.cpu.toFixed(1)} s</td><td>{row.memory_text}</td><td className="table-action"><button className="danger" onClick={() => onKill(row.pid)}>Dừng</button></td></tr>)}</tbody></table></div></section>;
}

function AppPanel({ rows, onRefresh }: { rows: AppEntry[]; onRefresh: () => void }) {
  return <section className="panel data-panel"><div className="panel-toolbar"><div><strong>Ứng dụng đã cài đặt</strong><small>{rows.length} ứng dụng đọc từ Windows Registry</small></div><button onClick={onRefresh}>Quét ứng dụng</button></div><div className="table-wrap"><table><thead><tr><th>Ứng dụng</th><th>Phiên bản</th><th>Thư mục cài đặt</th></tr></thead><tbody>{rows.map((row, index) => <tr key={`${row.name}-${index}`}><td><span className="file-dot" />{row.name}</td><td>{row.version || "-"}</td><td>{row.location || "-"}</td></tr>)}</tbody></table></div></section>;
}

function Terminal({ lines, cwd, command, setCommand, runCommand }: { lines: string[]; cwd: string; command: string; setCommand: (value: string) => void; runCommand: (event: FormEvent) => void }) {
  return <section className="panel terminal"><div className="terminal-head"><span className="term-dot red" /><span className="term-dot yellow" /><span className="term-dot green" /><strong>Remote Terminal</strong></div><div className="terminal-output" aria-live="polite">{lines.map((line, index) => <p key={`${index}-${line.slice(0, 20)}`}>{line}</p>)}</div><form onSubmit={runCommand}><span>{cwd}&gt;</span><input value={command} onChange={(event) => setCommand(event.target.value)} placeholder="Nhập lệnh…" aria-label="Lệnh terminal" /><button type="submit">Gửi</button></form></section>;
}
