/* Compiles Solidity in the browser with the official solc build. Used by /deploy. */
let compile = null;

function runtimeReady() {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    if (self.Module && self.Module.calledRun) return finish();
    const prev = self.Module && self.Module.onRuntimeInitialized;
    if (self.Module) self.Module.onRuntimeInitialized = () => { if (prev) prev(); finish(); };
    const t = setInterval(() => { if (self.Module && self.Module.calledRun) { clearInterval(t); finish(); } }, 200);
  });
}

self.onmessage = async (e) => {
  const { id, url, input } = e.data;
  try {
    if (!compile) {
      importScripts(url);
      await runtimeReady();
      compile = self.Module.cwrap("solidity_compile", "string", ["string", "number", "number"]);
    }
    const out = compile(JSON.stringify(input), 0, 0);
    self.postMessage({ id, ok: true, out });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String((err && err.message) || err) });
  }
};
