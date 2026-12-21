// Runs code on a Hourglass GPU through its Jupyter server: no dependencies, needs Node 22+ (built-in WebSocket).
// One Python kernel per session is kept alive between calls, so variables, loaded models and files persist.
const crypto = require("crypto");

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
  async _http(method, path, body) {
    let r;
    try {
      r = await fetch(this.base + path, { method, headers: { Authorization: `token ${this.token}`, "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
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
    return k.id;
  }
  /** Run Python (or shell, with shell: true) and collect everything it prints. Long output keeps its end. */
  async run(code, { shell = false, timeoutMs = 120000 } = {}) {
    if (typeof WebSocket !== "function") throw new Error("Running code on the GPU needs Node 22 or newer (built-in WebSocket).");
    const kid = await this.kernel();
    const src = shell ? "%%bash\n" + code : code;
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
      note: timedOut ? "Stopped at the time limit. For long jobs, start them in the background (nohup … &) and check back." : undefined };
  }
}

module.exports = { JupyterRunner };
