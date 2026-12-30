"""Start the local server and open the browser only when the workspace is ready."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
from urllib.request import build_opener, ProxyHandler
import webbrowser

ROOT = Path(__file__).resolve().parent
LOCAL = build_opener(ProxyHandler({}))


def ready(url):
    try:
        with LOCAL.open(url + "api/settings", timeout=1) as r:
            return json.load(r).get("app") == "kexu"
    except (OSError, ValueError, AttributeError):
        return False


def start(port=8765, browse=webbrowser.open):
    url = f"http://127.0.0.1:{port}/"
    if ready(url):
        print("课序已在运行，正在打开首页。")
        browse(url)
        return 0
    with socket.socket() as probe:
        if probe.connect_ex(("127.0.0.1",port)) == 0:
            print(f"端口 {port} 已被占用。若旧版课序仍在运行，请先关闭它再试。")
            return 1
    print("正在启动课序，请稍候…", flush=True)
    proc = subprocess.Popen([sys.executable, "-m", "uvicorn", "server:app", "--host",
                             "127.0.0.1", "--port", str(port), "--log-level", "warning"], cwd=ROOT)
    try:
        for _ in range(100):
            if proc.poll() is not None:
                print("启动失败，请检查上方提示与 requirements.txt 中的依赖。")
                return 1
            if ready(url):
                print(f"课序已启动  {url}\n使用期间请保留此窗口。结束使用后按 Ctrl+C 停止服务。",flush=True)
                browse(url)
                return proc.wait()
            time.sleep(.3)
        print("服务未能就绪，请检查上方提示。")
        return 1
    except KeyboardInterrupt:
        try:
            proc.wait(timeout=4)
        except subprocess.TimeoutExpired:
            pass
        return 0
    finally:
        if proc.poll() is None:
            proc.terminate()
            proc.wait()


if __name__ == "__main__":
    os.chdir(ROOT)
    sys.exit(start())
