import json
import os
import shutil
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
AI_SERVICE_DIR = ROOT_DIR / "ai-service"
BACKEND_DIR = ROOT_DIR / "backend"
FRONTEND_DIR = ROOT_DIR / "frontend"

AI_HEALTH_URL = "http://127.0.0.1:8000/health"
BACKEND_HEALTH_URL = "http://127.0.0.1:5000/api/health"
FRONTEND_URLS = ("http://localhost:5173", "http://127.0.0.1:5173")


def get_python_exe() -> str:
    """Resolve the Python interpreter for ai-service, preferring dedicated venvs."""
    rel = Path("Scripts/python.exe") if os.name == "nt" else Path("bin/python")
    candidates = [
        AI_SERVICE_DIR / "venv" / rel,
        AI_SERVICE_DIR / ".venv" / rel,
        BACKEND_DIR / "venv" / rel,
        BACKEND_DIR / ".venv" / rel,
    ]
    for candidate in candidates:
        if candidate.exists():
            return str(candidate)
    return sys.executable


def get_npm_cmd() -> str:
    """Resolve the npm executable for the current OS."""
    if os.name == "nt":
        return shutil.which("npm.cmd") or shutil.which("npm") or "npm.cmd"
    return shutil.which("npm") or "npm"


def spawn_service(cmd: list[str], cwd: Path) -> subprocess.Popen:
    """Spawn a service in its own process group so shutdown is clean and tree-safe."""
    kwargs: dict = {"cwd": str(cwd)}
    if os.name == "nt":
        kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
    else:
        kwargs["start_new_session"] = True
    return subprocess.Popen(cmd, **kwargs)


def _fetch_json(url: str, timeout: float = 2.0) -> tuple[int, dict | None]:
    req = urllib.request.Request(url, headers={"Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return resp.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            payload = json.loads(raw) if raw else None
        except json.JSONDecodeError:
            payload = None
        return exc.code, payload


def wait_for_ai_service(proc: subprocess.Popen, timeout: float = 60.0) -> bool:
    """Poll AI Service /health until status == 'ok' or model_loaded is True."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            print(f"[Launcher] AI Service exited early with code {proc.returncode}.")
            return False
        try:
            status, payload = _fetch_json(AI_HEALTH_URL, timeout=2.0)
            if status == 200 and isinstance(payload, dict):
                if payload.get("status") == "ok" or payload.get("model_loaded") is True:
                    print("[Launcher] AI Service is healthy on http://127.0.0.1:8000.")
                    return True
        except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError):
            pass
        time.sleep(0.5)

    print("[Launcher] Timed out waiting for AI Service health readiness.")
    return False


def wait_for_backend(proc: subprocess.Popen, timeout: float = 30.0) -> bool:
    """Poll Node Backend /api/health until healthy (200) or serving degraded (503)."""
    deadline = time.monotonic() + timeout
    first_degraded_at: float | None = None
    last_payload: dict | None = None

    while time.monotonic() < deadline:
        if proc.poll() is not None:
            print(f"[Launcher] Backend Gateway exited early with code {proc.returncode}.")
            return False
        try:
            status, payload = _fetch_json(BACKEND_HEALTH_URL, timeout=2.0)
            last_payload = payload
            if status == 200:
                print("[Launcher] Backend Gateway is healthy on http://127.0.0.1:5000 (MongoDB + AI connected).")
                return True
            if status == 503 and isinstance(payload, dict) and payload.get("service") == "backend":
                if first_degraded_at is None:
                    first_degraded_at = time.monotonic()
                elif time.monotonic() - first_degraded_at >= 6.0:
                    mongo_ok = payload.get("services", {}).get("mongodb", {}).get("connected")
                    ai_ok = payload.get("services", {}).get("aiService", {}).get("reachable")
                    print(
                        f"[Launcher] Warning: Backend Gateway listening on :5000 in degraded mode "
                        f"(mongodb={mongo_ok}, aiService={ai_ok})."
                    )
                    return True
        except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError):
            pass
        time.sleep(0.5)

    print(f"[Launcher] Timed out waiting for Backend Gateway ({last_payload}).")
    return False


def wait_for_frontend(proc: subprocess.Popen, timeout: float = 25.0) -> bool:
    """Poll Vite dev server until it serves HTTP responses on port 5173."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            print(f"[Launcher] Frontend exited early with code {proc.returncode}.")
            return False
        for url in FRONTEND_URLS:
            try:
                with urllib.request.urlopen(url, timeout=1.5) as resp:
                    if resp.status < 500:
                        print("[Launcher] Vite Frontend is listening on http://localhost:5173.")
                        return True
            except (urllib.error.URLError, TimeoutError, OSError):
                continue
        time.sleep(0.5)

    print("[Launcher] Timed out waiting for Vite Frontend readiness.")
    return False


def terminate_process(name: str, proc: subprocess.Popen | None, timeout: float = 5.0) -> None:
    """Gracefully stop a service process group and force-clean orphans on timeout."""
    if proc is None or proc.poll() is not None:
        return

    print(f"[Launcher] Stopping {name} (PID {proc.pid})...")
    try:
        if os.name == "nt":
            try:
                os.kill(proc.pid, signal.CTRL_BREAK_EVENT)
            except OSError:
                proc.terminate()
            try:
                proc.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                subprocess.run(
                    ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    check=False,
                )
                try:
                    proc.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    proc.kill()
        else:
            try:
                os.killpg(proc.pid, signal.SIGTERM)
            except OSError:
                proc.terminate()
            try:
                proc.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except OSError:
                    proc.kill()
                proc.wait(timeout=2)
    except Exception as exc:
        print(f"[Launcher] Error while stopping {name}: {exc}")


def _register_signal_handlers() -> None:
    def _on_signal(_signum, _frame):
        raise KeyboardInterrupt()

    signal.signal(signal.SIGINT, _on_signal)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _on_signal)


def main() -> int:
    _register_signal_handlers()

    print("=" * 72)
    print(" SmartXWeb GenAI — 3-Service Microservice Launcher")
    print(" AI Service (:8000) · Node Gateway (:5000) · Vite Frontend (:5173)")
    print("=" * 72)

    node_exe = shutil.which("node")
    if not node_exe:
        print("[Launcher] Error: 'node' executable not found on PATH.")
        return 1

    if not (AI_SERVICE_DIR / "app" / "main.py").exists():
        print(f"[Launcher] Error: Missing {AI_SERVICE_DIR / 'app' / 'main.py'}.")
        return 1
    if not (BACKEND_DIR / "src" / "server.js").exists():
        print(f"[Launcher] Error: Missing {BACKEND_DIR / 'src' / 'server.js'}.")
        return 1
    if not (FRONTEND_DIR / "package.json").exists():
        print(f"[Launcher] Error: Missing {FRONTEND_DIR / 'package.json'}.")
        return 1

    python_exe = get_python_exe()
    npm_cmd = get_npm_cmd()
    print(f"[Launcher] Python (AI Service): {python_exe}")
    print(f"[Launcher] Node   (Backend):    {node_exe}")
    print(f"[Launcher] npm    (Frontend):   {npm_cmd}")

    ai_proc: subprocess.Popen | None = None
    backend_proc: subprocess.Popen | None = None
    frontend_proc: subprocess.Popen | None = None

    try:
        # 1. Start Python AI Service (:8000) and wait for /health
        print("[Launcher] Starting Python AI Service on http://127.0.0.1:8000 ...")
        ai_proc = spawn_service(
            [python_exe, "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"],
            cwd=AI_SERVICE_DIR,
        )
        if not wait_for_ai_service(ai_proc, timeout=60.0):
            return 1

        # 2. Start Node.js API Gateway (:5000) and wait for /api/health
        print("[Launcher] Starting Node.js Gateway on http://127.0.0.1:5000 ...")
        backend_proc = spawn_service([node_exe, "src/server.js"], cwd=BACKEND_DIR)
        if not wait_for_backend(backend_proc, timeout=30.0):
            return 1

        # 3. Start Vite React Frontend (:5173) and wait for readiness
        print("[Launcher] Starting Vite Frontend on http://localhost:5173 ...")
        frontend_proc = spawn_service([npm_cmd, "run", "dev"], cwd=FRONTEND_DIR)
        if not wait_for_frontend(frontend_proc, timeout=25.0):
            return 1

        print("-" * 72)
        print(" [READY] All 3 services are live!")
        print(" -> Frontend UI:        http://localhost:5173")
        print(" -> Backend API Health: http://localhost:5000/api/health")
        print(" -> Backend WebSocket:  ws://localhost:5000/ws/stream")
        print(" -> AI Service Health:  http://127.0.0.1:8000/health")
        print(" -> AI Swagger Docs:    http://127.0.0.1:8000/docs")
        print("-" * 72)
        print(" Press Ctrl+C in this terminal to gracefully terminate all 3 services.")
        print("-" * 72)

        services = [
            ("AI Service", ai_proc),
            ("Backend Gateway", backend_proc),
            ("Vite Frontend", frontend_proc),
        ]
        while True:
            time.sleep(1.0)
            for name, proc in services:
                if proc.poll() is not None:
                    print(f"[Launcher] {name} stopped unexpectedly (exit code {proc.returncode}).")
                    return 1

    except KeyboardInterrupt:
        print("\n[Launcher] Shutdown signal received; stopping all services...")
        return 0
    finally:
        # Stop in reverse dependency order: Frontend -> Backend -> AI Service
        terminate_process("Vite Frontend", frontend_proc)
        terminate_process("Backend Gateway", backend_proc)
        terminate_process("AI Service", ai_proc)
        print("[Launcher] All services terminated.")


if __name__ == "__main__":
    sys.exit(main())
