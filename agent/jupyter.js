// Runs code on a Hourglass GPU through its Jupyter server: no dependencies, needs Node 22+ (built-in WebSocket).
// One Python kernel per session is kept alive between calls, so variables, loaded models and files persist.
const crypto = require("crypto");
const path = require("path");

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
const MAX_CHARS = 20000;

class JupyterRunner {
  /** base: the Jupyter server URL (https://<pod>-8888.proxy.runpod.net), token: the session's Jupyter password. */
  constructor(base, token) {
    this.base = String(base).replace(/\/(lab|tree)\/?.*$/, "").replace(/\/+$/, "");
    this.token = token;
    this.kernelId = null;
    this.session = crypto.randomUUID();
  }
  async _http(method, path, body, timeoutMs = 20000) {
    let r;
    try {
      r = await fetch(this.base + path, { method, headers: { Authorization: `token ${this.token}`, "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) { throw new Error("Couldn't reach the GPU's Jupyter server. Is the session still running?"); }
    const text = await r.text();
    let j = null; try { j = text ? JSON.parse(text) : null; } catch (e) { /* not JSON */ }
    if (r.status === 401 || r.status === 403) { const e = new Error("The GPU's Jupyter server refused the session password. Get fresh access for this session and try again."); e.status = r.status; throw e; }
    if (!r.ok) { const e = new Error(`Jupyter ${r.status}: ${(j && j.message) || text.slice(0, 200)}`); e.status = r.status; throw e; }
    return j;
  }
  /** The kernel this runner uses, started on first use and started again if it went away. */
  async kernel() {
    if (this.kernelId) {
      try { await this._http("GET", `/api/kernels/${this.kernelId}`); return this.kernelId; }
      catch (e) { if (e.status !== 404) throw e; this.kernelId = null; }
    }
    const k = await this._http("POST", "/api/kernels", { name: "python3" });
    this.kernelId = k.id;
    {
      // A new kernel starts in Jupyter's root folder: note it, and move to the working folder (/workspace on Hourglass GPUs).
      const r = await this._exec(k.id, "import os, json\n_w = '/workspace' if os.path.isdir('/workspace') and os.access('/workspace', os.W_OK) else os.getcwd()\n" +
        "print('" + MARK + "' + json.dumps({'root': os.getcwd(), 'work': _w}))\nos.chdir(_w)", 30000);
      const j = parseMark(r.output);
      if (j) { this.root = j.root; this.work = j.work; }
    }
    return k.id;
  }
  /** Run Python (or shell, with shell: true) and collect everything it prints. Long output keeps its end. */
  async run(code, { shell = false, timeoutMs = 120000 } = {}) {
    if (typeof WebSocket !== "function") throw new Error("Running code on the GPU needs Node 22 or newer (built-in WebSocket).");
    const kid = await this.kernel();
    return this._exec(kid, shell ? "%%bash\n" + code : code, timeoutMs);
  }
  async _exec(kid, src, timeoutMs) {
    const msgId = crypto.randomUUID();
    const wsUrl = this.base.replace(/^http/, "ws") + `/api/kernels/${kid}/channels?session_id=${this.session}&token=${encodeURIComponent(this.token)}`;
    const started = Date.now();
    const parts = [];
    let error = null, replied = false, idle = false, timedOut = false, aborted = false;
    const push = (t) => { if (t) parts.push(String(t)); };
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      let timer;
      const finish = () => { clearTimeout(timer); try { ws.close(); } catch (e) { /* closed */ } resolve(); };
      // At the time limit, interrupt the code and wait (up to 15 s) for the kernel to go idle,
      // so the next call doesn't land on a busy kernel and get skipped.
      timer = setTimeout(() => {
        timedOut = true;
        this._http("POST", `/api/kernels/${kid}/interrupt`).catch(() => {});
        timer = setTimeout(finish, 15000);
      }, timeoutMs);
      ws.onerror = () => { clearTimeout(timer); reject(new Error("Couldn't connect to the GPU's Jupyter server. Is the session still running?")); };
      ws.onopen = () => ws.send(JSON.stringify({
        header: { msg_id: msgId, username: "hourglass-agent", session: this.session, msg_type: "execute_request", version: "5.3", date: new Date().toISOString() },
        parent_header: {}, metadata: {}, buffers: [], channel: "shell",
        content: { code: src, silent: false, store_history: true, user_expressions: {}, allow_stdin: false, stop_on_error: true },
      }));
      ws.onmessage = (ev) => {
        let m; try { m = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8")); } catch (e) { return; }
        if (!m.parent_header || m.parent_header.msg_id !== msgId) return;
        const t = m.header && m.header.msg_type, c = m.content || {};
        if (t === "stream") push(c.text);
        else if (t === "execute_result" || t === "display_data") {
          const d = c.data || {};
          push(d["text/plain"] != null ? d["text/plain"] + "\n" : Object.keys(d).some((k) => k.startsWith("image/")) ? "[image output]\n" : "");
        } else if (t === "error") {
          error = `${c.ename}: ${c.evalue}`;
          push((c.traceback || []).join("\n").replace(ANSI, "") + "\n");
        } else if (t === "execute_reply") { replied = true; if (c.status === "aborted") aborted = true; }
        else if (t === "status" && c.execution_state === "idle") idle = true;
        if (replied && idle) finish();
      };
    });
    let output = parts.join("").replace(ANSI, "");
    const truncated = output.length > MAX_CHARS;
    if (truncated) output = "[…earlier output cut…]\n" + output.slice(-MAX_CHARS);
    if (aborted && !error) error = "Skipped: the kernel was still busy with earlier code. Try again.";
    if (timedOut && output && !output.endsWith("\n")) output += "\n";
    return { ok: !error && !timedOut, output, error: timedOut ? null : error, timedOut, truncated, seconds: Math.round((Date.now() - started) / 100) / 10,
      note: timedOut ? "Stopped at the time limit. For long jobs, use a background task (startTask) and check back." : undefined };
  }

  /** Run a Python helper that prints one marked JSON line, and return that object. */
  async _py(src, timeoutMs = 60000) {
    const kid = await this.kernel();
    const r = await this._exec(kid, src, timeoutMs);
    const j = parseMark(r.output);
    if (!j) throw new Error(r.error || "The GPU didn't answer. Try again.");
    if (j.error) throw new Error(j.error);
    return j;
  }
  /** A path on the GPU: absolute, or relative to the working folder (/workspace). */
  abs(p) {
    p = String(p || "").trim();
    if (!p) throw new Error("Give a file path on the GPU.");
    return path.posix.normalize(p.startsWith("/") ? p : path.posix.join(this.work || "/workspace", p));
  }
  _rel(absPath) {
    const root = (this.root || "/").replace(/\/+$/, "");
    if (!root) return absPath.replace(/^\/+/, "");
    if (absPath === root || !absPath.startsWith(root + "/")) throw new Error(`Files can only move inside ${root}/ on this GPU.`);
    return absPath.slice(root.length + 1);
  }
  _contentsUrl(absPath) { return "/api/contents/" + this._rel(absPath).split("/").map(encodeURIComponent).join("/"); }

  /** Start code in the background on the GPU. It keeps running after this returns, until it ends, is stopped, or the session ends.
   *  Output goes to a log file; check it with taskStatus. */
  async startTask({ code, command, name } = {}) {
    const hasCode = typeof code === "string" && code.trim() !== "", hasCmd = typeof command === "string" && command.trim() !== "";
    if (hasCode === hasCmd) throw new Error("Pass exactly one: Python code or a shell command.");
    const src = Buffer.from(hasCode ? code : command, "utf8").toString("base64");
    const label = String(name || "").replace(/[^\w .-]/g, "").slice(0, 60);
    return this._py(PY_COMMON + `
_src = base64.b64decode(${JSON.stringify(src)}).decode()
_id = time.strftime('%Y%m%d-%H%M%S') + '-' + secrets.token_hex(2)
_d = os.path.join(_TASKS, _id); os.makedirs(_d)
_kind = ${JSON.stringify(hasCode ? "python" : "shell")}
_script = os.path.join(_d, 'task.py' if _kind == 'python' else 'task.sh')
open(_script, 'w').write(_src)
_run = (shlex.quote(sys.executable) + ' -u ' if _kind == 'python' else 'bash ') + shlex.quote(_script)
_line = 'cd ' + shlex.quote(_WORK) + ' && ' + _run + ' >> ' + shlex.quote(os.path.join(_d, 'out.log')) + ' 2>&1; echo $? > ' + shlex.quote(os.path.join(_d, 'exit_code'))
_p = subprocess.Popen(['bash', '-c', _line], start_new_session=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                      env=dict(os.environ, PYTHONUNBUFFERED='1'))
_meta = {'taskId': _id, 'name': ${JSON.stringify(label)} or _id, 'kind': _kind, 'pid': _p.pid, 'startedAt': time.time(), 'workdir': _WORK, 'log': os.path.join(_d, 'out.log')}
json.dump(_meta, open(os.path.join(_d, 'task.json'), 'w'))
time.sleep(1)
_out(_status(_id, 20))
`);
  }
  /** One task's state, elapsed time, exit code and the end of its log; without taskId, every task on this GPU. */
  async taskStatus(taskId, { lines = 40 } = {}) {
    const n = Math.min(400, Math.max(1, Number(lines) || 40));
    if (taskId == null || taskId === "") return this._py(PY_COMMON + `
_ids = sorted(os.listdir(_TASKS)) if os.path.isdir(_TASKS) else []
_rows = [_status(i, 0) for i in _ids if os.path.isfile(os.path.join(_TASKS, i, 'task.json'))]
for r in _rows: r.pop('logTail', None)
_out({'tasks': _rows, 'gpu': _gpu(), 'sessionEndsInSec': _ends()})
`);
    return this._py(PY_COMMON + `_out(_status(${JSON.stringify(cleanId(taskId))}, ${n}))
`);
  }
  /** Stop a background task (and anything it started): SIGTERM, then SIGKILL after 10 s. */
  async stopTask(taskId) {
    return this._py(PY_COMMON + `
_id = ${JSON.stringify(cleanId(taskId))}
_m = _meta_of(_id)
_d = os.path.join(_TASKS, _id)
if not os.path.exists(os.path.join(_d, 'exit_code')):
    open(os.path.join(_d, 'stopped'), 'w').write(str(time.time()))
    try: os.killpg(_m['pid'], signal.SIGTERM)
    except ProcessLookupError: pass
    for _ in range(20):
        if not _alive(_m['pid']): break
        time.sleep(0.5)
    else:
        try: os.killpg(_m['pid'], signal.SIGKILL)
        except ProcessLookupError: pass
        time.sleep(0.5)
_out(_status(_id, 20))
`, 60000);
  }

  /** Put bytes in a file on the GPU (folders are made as needed). Up to 25 MB. */
  async upload(remotePath, data) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (buf.length > MAX_FILE) throw new Error(`File is ${mb(buf.length)}; the most per upload is ${mb(MAX_FILE)}. Split it, or download it on the GPU with run_on_gpu (wget, pip, huggingface).`);
    await this.kernel();
    const p = this.abs(remotePath);
    this._rel(p);
    await this._py(PY_COMMON + `os.makedirs(${JSON.stringify(path.posix.dirname(p))}, exist_ok=True)
_out({'ok': True})
`);
    await this._http("PUT", this._contentsUrl(p), { type: "file", format: "base64", content: buf.toString("base64") }, 180000);
    return { path: p, bytes: buf.length };
  }
  /** Read a file from the GPU. Up to 25 MB. */
  async download(remotePath) {
    await this.kernel();
    const p = this.abs(remotePath);
    this._rel(p);
    const st = await this._py(PY_COMMON + `
_p = ${JSON.stringify(p)}
if not os.path.exists(_p): _out({'error': 'No file at ' + _p + ' on the GPU.'})
elif os.path.isdir(_p): _out({'error': _p + ' is a folder. Zip it first, e.g. shell: cd ' + shlex.quote(os.path.dirname(_p) or '/') + ' && zip -qr out.zip ' + shlex.quote(os.path.basename(_p))})
else: _out({'bytes': os.path.getsize(_p)})
`);
    if (st.bytes > MAX_FILE) throw new Error(`${p} is ${mb(st.bytes)}; the most per download is ${mb(MAX_FILE)}. Compress or split it on the GPU first, or push it to your own storage from the GPU.`);
    const j = await this._http("GET", this._contentsUrl(p) + "?type=file&format=base64&content=1", null, 180000);
    const data = Buffer.from(String((j && j.content) || "").replace(/\s+/g, ""), (j && j.format) === "text" ? "utf8" : "base64");
    return { path: p, bytes: data.length, data };
  }
}

const MARK = "__HOURGLASS__";
const MAX_FILE = 25 * 1024 * 1024;
const mb = (n) => (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + " MB";
function parseMark(out) {
  const ln = String(out || "").split("\n").reverse().find((l) => l.startsWith(MARK));
  if (!ln) return null;
  try { return JSON.parse(ln.slice(MARK.length)); } catch (e) { return null; }
}
function cleanId(id) {
  const s = String(id || "").trim();
  if (!/^[\w.-]{1,80}$/.test(s) || s.startsWith(".")) throw new Error("Unknown task id.");
  return s;
}
// Python shared by the task helpers: runs in the session's kernel, prints one marked JSON line.
const PY_COMMON = `
import os, sys, json, time, base64, secrets, shlex, signal, subprocess
_WORK = '/workspace' if os.path.isdir('/workspace') and os.access('/workspace', os.W_OK) else os.path.expanduser('~')
_TASKS = os.path.join(_WORK, 'hourglass-tasks')
def _out(o): print('${MARK}' + json.dumps(o))
def _alive(pid):
    try: os.waitpid(pid, os.WNOHANG)
    except Exception: pass
    try:
        with open('/proc/%d/stat' % pid) as f: return f.read().rsplit(')', 1)[1].split()[0] != 'Z'
    except Exception: return False
def _meta_of(i):
    try: return json.load(open(os.path.join(_TASKS, i, 'task.json')))
    except Exception: raise SystemExit(_out({'error': 'No task ' + i + ' on this GPU. Tasks are kept only while the session runs.'}))
def _ends():
    try: return max(0, int(float(os.environ['HG_STOP_AT']) - time.time()))
    except Exception: return None
def _gpu():
    try:
        r = subprocess.run(['nvidia-smi', '--query-gpu=utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'], capture_output=True, text=True, timeout=10)
        u, m, t = [x.strip() for x in r.stdout.strip().splitlines()[0].split(',')]
        return {'utilizationPct': int(float(u)), 'memoryUsedMiB': int(float(m)), 'memoryTotalMiB': int(float(t))}
    except Exception: return None
def _tail(fn, n):
    try:
        with open(fn, 'rb') as f:
            f.seek(0, 2); size = f.tell(); f.seek(max(0, size - 65536))
            t = f.read().decode('utf-8', 'replace').replace('\\r\\n', '\\n').split('\\n')
        t = [l.rsplit('\\r', 1)[-1] for l in t]
        if t and t[-1] == '': t = t[:-1]
        s = '\\n'.join(t[-n:]) if n else ''
        return s[-8000:], size
    except FileNotFoundError: return '', 0
def _status(i, n):
    m = _meta_of(i); d = os.path.join(_TASKS, i)
    ec = None
    try: ec = int(open(os.path.join(d, 'exit_code')).read().strip())
    except Exception: pass
    stopped = os.path.exists(os.path.join(d, 'stopped'))
    if ec is not None: state = 'stopped' if stopped else ('finished' if ec == 0 else 'failed')
    elif _alive(m['pid']): state = 'running'
    else: state = 'stopped' if stopped else 'ended'
    end = None
    for f in ('exit_code', 'stopped'):
        try: end = os.path.getmtime(os.path.join(d, f)); break
        except Exception: pass
    if end is None and state != 'running': end = time.time()
    tail, size = _tail(m['log'], n)
    r = {'taskId': i, 'name': m.get('name'), 'kind': m.get('kind'), 'state': state, 'exitCode': ec,
         'elapsedSec': int((end or time.time()) - m['startedAt']), 'log': m['log'], 'logBytes': size, 'workdir': m.get('workdir')}
    if n: r['logTail'] = tail
    if state == 'running': r['gpu'] = _gpu(); r['sessionEndsInSec'] = _ends()
    if state == 'ended': r['note'] = 'The task ended without an exit code: it was killed (for example out of memory) or the GPU restarted.'
    return r
`;

module.exports = { JupyterRunner };
