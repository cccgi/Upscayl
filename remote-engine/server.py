#!/usr/bin/env python3
"""
Upscayl remote engine server.

Runs resources/engine/upscayl_engine.py on this machine (the GPU PC) on behalf of
an Upscayl app running on another machine (for example a Mac). Standard library
only, so it runs with the same Python that has torch / spandrel installed.

  python remote-engine/server.py --host 0.0.0.0 --port 8765 --token CHANGE_ME

Security: anyone with the token can run GPU jobs on this PC and read/write files
in the job folder. Only expose it on a private network (LAN or Tailscale), never
on the public internet. Use a long random token.

Protocol (JSON unless noted; Authorization: Bearer <token>):
  GET    /health
  POST   /jobs                        {mode: "file"|"dir", input_name, output_name, args} -> {id}
  PUT    /jobs/<id>/in/<relpath>      raw bytes: an input image (dir mode may use subfolders)
  PUT    /jobs/<id>/meta/<name>       raw bytes: a model mapping or selected-files JSON
  POST   /jobs/<id>/start             queues the job (one engine run at a time)
  GET    /jobs/<id>/status?since=N    -> {status, exit_code, lines, next}
  GET    /jobs/<id>/outputs           -> {files: [relpath, ...]}
  GET    /jobs/<id>/out/<relpath>     raw bytes: an output image
  POST   /jobs/<id>/cancel
  DELETE /jobs/<id>                   removes the job folder
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
DEFAULT_ENGINE = os.path.join(ROOT, "resources", "engine", "upscayl_engine.py")
DEFAULT_MODELS = os.path.join(ROOT, "resources", "models")
DEFAULT_JOBS = os.path.join(ROOT, "remote-engine", "jobs")

# The client's -i/-o/-m values are ignored: the server sets those to its own folders.
PATH_FLAGS_SET_BY_SERVER = {"-i", "-o", "-m"}
# These take a JSON file name that the client uploads to the job's meta folder.
META_FLAGS = {"--model_mapping", "--selected_files"}

CONFIG = {}
GPU_LOCK = threading.Lock()  # one engine run at a time
JOBS = {}
JOBS_LOCK = threading.Lock()


def safe_relpath(rel):
    """Reject absolute paths and anything that escapes the job folder."""
    rel = unquote(rel).replace("\\", "/")
    if not rel or rel.startswith("/") or re.match(r"^[A-Za-z]:", rel):
        raise ValueError("absolute paths are not allowed")
    norm = os.path.normpath(rel).replace("\\", "/")
    if norm in (".", "..") or norm.startswith("../"):
        raise ValueError("path escapes the job folder")
    return norm


class Job:
    def __init__(self, job_id, mode, input_name, output_name, args):
        self.id = job_id
        self.mode = mode
        self.input_name = input_name
        self.output_name = output_name
        self.args = args
        self.dir = os.path.join(CONFIG["jobs_dir"], job_id)
        self.in_dir = os.path.join(self.dir, "in")
        self.out_dir = os.path.join(self.dir, "out")
        self.meta_dir = os.path.join(self.dir, "meta")
        for d in (self.in_dir, self.out_dir, self.meta_dir):
            os.makedirs(d, exist_ok=True)
        self.status = "created"  # created -> queued -> running -> done | failed | cancelled
        self.exit_code = None
        self.lines = []
        self.cond = threading.Condition()
        self.proc = None
        self.cancelled = False

    def add_line(self, text):
        # Swap this PC's folder paths for tokens so the Mac can map them to its own folders.
        text = text.replace(os.path.abspath(self.out_dir), "@@OUT@@")
        text = text.replace(os.path.abspath(self.in_dir), "@@IN@@")
        text = text.replace("@@OUT@@\\", "@@OUT@@/").replace("@@IN@@\\", "@@IN@@/")
        with self.cond:
            self.lines.append(text)
            self.cond.notify_all()

    def set_status(self, status, exit_code=None):
        with self.cond:
            self.status = status
            if exit_code is not None:
                self.exit_code = exit_code
            self.cond.notify_all()

    def build_engine_args(self):
        """Turn the client's argument list into paths on this PC."""
        if self.mode == "file":
            input_path = os.path.join(self.in_dir, self.input_name)
            output_path = os.path.join(self.out_dir, self.output_name)
        else:
            input_path = self.in_dir
            output_path = self.out_dir
        out = ["-i", input_path, "-o", output_path, "-m", CONFIG["models_dir"]]
        args = list(self.args)
        i = 0
        while i < len(args):
            flag = args[i]
            if flag in PATH_FLAGS_SET_BY_SERVER:
                i += 2
                continue
            if flag in META_FLAGS and i + 1 < len(args):
                out += [flag, os.path.join(self.meta_dir, safe_relpath(args[i + 1]))]
                i += 2
                continue
            out.append(flag)
            i += 1
        return out


def run_job(job):
    with GPU_LOCK:
        if job.cancelled:
            job.set_status("cancelled")
            return
        job.set_status("running")
        cmd = [sys.executable, CONFIG["engine"]] + job.build_engine_args()
        job.add_line(f"[remote] Running engine on {os.environ.get('COMPUTERNAME', 'remote PC')}")
        env = dict(os.environ, PYTHONUTF8="1", PYTHONIOENCODING="utf-8")
        try:
            job.proc = subprocess.Popen(
                cmd,
                cwd=ROOT,
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
            )
            for line in job.proc.stdout:
                job.add_line(line.rstrip("\r\n"))
            code = job.proc.wait()
        except Exception as e:  # report any launch failure to the client
            job.add_line(f"Error: could not start engine: {e}")
            code = 1
        job.proc = None
        if job.cancelled:
            job.set_status("cancelled", code)
        else:
            job.set_status("done" if code == 0 else "failed", code)


class Handler(BaseHTTPRequestHandler):
    server_version = "UpscaylRemote/1.0"

    def log_message(self, fmt, *args):
        sys.stderr.write("[remote] %s - %s\n" % (self.address_string(), fmt % args))

    def _authorized(self):
        token = CONFIG.get("token")
        if not token:
            return True
        return self.headers.get("Authorization", "") == f"Bearer {token}"

    def _json(self, code, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _bytes(self, data):
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _read_body(self):
        length = int(self.headers.get("Content-Length", "0") or 0)
        return self.rfile.read(length) if length else b""

    def _job(self, job_id):
        with JOBS_LOCK:
            return JOBS.get(job_id)

    def _route(self):
        parsed = urlparse(self.path)
        parts = [p for p in parsed.path.split("/") if p]
        return parts, parse_qs(parsed.query)

    def do_GET(self):
        if not self._authorized():
            return self._json(401, {"error": "bad token"})
        parts, query = self._route()
        if parts == ["health"]:
            return self._json(200, {
                "ok": True,
                "engine": os.path.isfile(CONFIG["engine"]),
                "models": os.path.isdir(CONFIG["models_dir"]),
            })
        if len(parts) >= 3 and parts[0] == "jobs":
            job = self._job(parts[1])
            if not job:
                return self._json(404, {"error": "no such job"})
            if parts[2] == "status":
                try:
                    since = max(0, int(query.get("since", ["0"])[0]))
                except ValueError:
                    since = 0
                with job.cond:
                    lines = job.lines[since:]
                    return self._json(200, {
                        "status": job.status,
                        "exit_code": job.exit_code,
                        "lines": lines,
                        "next": len(job.lines),
                    })
            if parts[2] == "outputs":
                files = []
                for root, _, names in os.walk(job.out_dir):
                    for name in names:
                        rel = os.path.relpath(os.path.join(root, name), job.out_dir)
                        files.append(rel.replace("\\", "/"))
                return self._json(200, {"files": sorted(files)})
            if parts[2] == "out" and len(parts) > 3:
                try:
                    rel = safe_relpath("/".join(parts[3:]))
                except ValueError as e:
                    return self._json(400, {"error": str(e)})
                path = os.path.join(job.out_dir, rel)
                if not os.path.isfile(path):
                    return self._json(404, {"error": "no such output"})
                with open(path, "rb") as f:
                    return self._bytes(f.read())
        return self._json(404, {"error": "not found"})

    def do_PUT(self):
        if not self._authorized():
            return self._json(401, {"error": "bad token"})
        parts, _ = self._route()
        if len(parts) >= 4 and parts[0] == "jobs" and parts[2] in ("in", "meta"):
            job = self._job(parts[1])
            if not job:
                return self._json(404, {"error": "no such job"})
            if job.status != "created":
                return self._json(409, {"error": "uploads are only accepted before start"})
            try:
                rel = safe_relpath("/".join(parts[3:]))
            except ValueError as e:
                return self._json(400, {"error": str(e)})
            base = job.in_dir if parts[2] == "in" else job.meta_dir
            target = os.path.join(base, rel)
            os.makedirs(os.path.dirname(target), exist_ok=True)
            data = self._read_body()
            with open(target, "wb") as f:
                f.write(data)
            return self._json(200, {"ok": True, "bytes": len(data)})
        return self._json(404, {"error": "not found"})

    def do_POST(self):
        if not self._authorized():
            return self._json(401, {"error": "bad token"})
        parts, _ = self._route()
        if parts == ["jobs"]:
            try:
                body = json.loads(self._read_body() or b"{}")
                mode = body.get("mode")
                if mode not in ("file", "dir"):
                    raise ValueError("mode must be 'file' or 'dir'")
                input_name = safe_relpath(body.get("input_name", "")) if mode == "file" else ""
                output_name = safe_relpath(body.get("output_name", "")) if mode == "file" else ""
                args = [str(a) for a in body.get("args", [])]
            except (ValueError, TypeError, json.JSONDecodeError) as e:
                return self._json(400, {"error": str(e)})
            job_id = uuid.uuid4().hex
            job = Job(job_id, mode, input_name, output_name, args)
            with JOBS_LOCK:
                JOBS[job_id] = job
            return self._json(201, {"id": job_id})

        if len(parts) == 3 and parts[0] == "jobs":
            job = self._job(parts[1])
            if not job:
                return self._json(404, {"error": "no such job"})
            if parts[2] == "start":
                if job.status != "created":
                    return self._json(409, {"error": f"job is {job.status}"})
                job.set_status("queued")
                threading.Thread(target=run_job, args=(job,), daemon=True).start()
                return self._json(202, {"ok": True})
            if parts[2] == "cancel":
                job.cancelled = True
                proc = job.proc
                if proc and proc.poll() is None:
                    proc.kill()
                if job.status in ("created", "queued"):
                    job.set_status("cancelled")
                return self._json(200, {"ok": True})
        return self._json(404, {"error": "not found"})

    def do_DELETE(self):
        if not self._authorized():
            return self._json(401, {"error": "bad token"})
        parts, _ = self._route()
        if len(parts) == 2 and parts[0] == "jobs":
            job = self._job(parts[1])
            if not job:
                return self._json(404, {"error": "no such job"})
            job.cancelled = True
            proc = job.proc
            if proc and proc.poll() is None:
                proc.kill()
            with JOBS_LOCK:
                JOBS.pop(job.id, None)
            shutil.rmtree(job.dir, ignore_errors=True)
            return self._json(200, {"ok": True})
        return self._json(404, {"error": "not found"})


def main():
    parser = argparse.ArgumentParser(description="Upscayl remote engine server")
    parser.add_argument("--host", default="127.0.0.1",
                        help="Bind address. Use 0.0.0.0 for LAN or Tailscale access.")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--token", default=os.environ.get("UPSCAYL_REMOTE_TOKEN", ""),
                        help="Shared secret. Required when --host is not 127.0.0.1.")
    parser.add_argument("--engine", default=DEFAULT_ENGINE)
    parser.add_argument("--models", default=DEFAULT_MODELS)
    parser.add_argument("--jobs-dir", default=DEFAULT_JOBS)
    args = parser.parse_args()

    if args.host != "127.0.0.1" and not args.token:
        sys.exit("Refusing to listen on a network address without --token (or UPSCAYL_REMOTE_TOKEN).")
    if not os.path.isfile(args.engine):
        sys.exit(f"Engine script not found: {args.engine}")

    CONFIG.update({
        "engine": os.path.abspath(args.engine),
        "models_dir": os.path.abspath(args.models),
        "jobs_dir": os.path.abspath(args.jobs_dir),
        "token": args.token,
    })
    os.makedirs(CONFIG["jobs_dir"], exist_ok=True)
    for name in os.listdir(CONFIG["jobs_dir"]):  # clear jobs left over from an earlier run
        shutil.rmtree(os.path.join(CONFIG["jobs_dir"], name), ignore_errors=True)

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"Upscayl remote engine listening on http://{args.host}:{args.port}", flush=True)
    print(f"  engine: {CONFIG['engine']}", flush=True)
    print(f"  models: {CONFIG['models_dir']}", flush=True)
    print(f"  auth:   {'token required' if args.token else 'none (localhost only)'}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
