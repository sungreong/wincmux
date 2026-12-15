// Language grammars are bundled with the app and loaded only when a file needs them.
// Highlighting runs in a Web Worker created from this same file, so large files never
// block the viewer. Tokens are offsets into the original text, so the colored text,
// search positions and the source always match. Results go in a small size-limited cache.
(() => {
  const VENDOR = "./vendor/highlight/";

  // Shared by the worker and the main-thread fallback.
  function scopeClass(scope) {
    if (!scope || scope.startsWith("language:")) return "";
    const [head, ...rest] = scope.split(".");
    return [`hljs-${head}`, ...rest.map((piece, index) => `${piece}${"_".repeat(index + 1)}`)].join(" ");
  }

  // ops holds pairs [length, classId]; classId -1 marks a newline that is one source character.
  function encoder() {
    const ids = new Map([["", 0]]);
    const classes = [""];
    const ops = [];
    const idFor = (name) => {
      let id = ids.get(name);
      if (id === undefined) { id = classes.length; ids.set(name, id); classes.push(name); }
      return id;
    };
    const push = (text, name) => {
      const id = idFor(name);
      let start = 0;
      for (;;) {
        const newline = text.indexOf("\n", start);
        const end = newline < 0 ? text.length : newline;
        if (end > start) {
          if (ops.length && ops[ops.length - 1] === id) ops[ops.length - 2] += end - start;
          else ops.push(end - start, id);
        }
        if (newline < 0) return;
        ops.push(0, -1);
        start = newline + 1;
      }
    };
    const done = () => ({ classes, ops: Int32Array.from(ops) });
    return { push, done };
  }

  const join = (outer, inner) => (outer && inner ? `${outer} ${inner}` : outer || inner);

  function encodeTree(root) {
    const out = encoder();
    const stack = [[root, ""]];
    // Iterative walk in source order: children are pushed in reverse.
    while (stack.length) {
      const [node, name] = stack.pop();
      if (typeof node === "string") { out.push(node, name); continue; }
      const next = join(name, scopeClass(node.scope));
      const children = node.children || [];
      for (let index = children.length - 1; index >= 0; index -= 1) {
        stack.push([children[index], next]);
      }
    }
    return out.done();
  }

  // Fallback when the emitter tree is unavailable: scan hljs markup as a string, no DOM.
  const entities = { amp: "&", lt: "<", gt: ">", quot: "\"", "#x27": "'", "#39": "'" };
  function encodeMarkup(markup) {
    const out = encoder();
    const names = [""];
    const pattern = /<span class="([^"]*)">|<\/span>|&(amp|lt|gt|quot|#x27|#39);|[^<&]+|[<&]/g;
    for (const match of markup.matchAll(pattern)) {
      const current = names[names.length - 1];
      if (match[1] !== undefined) {
        const own = match[1].split(/\s+/).filter((name) => name && !name.startsWith("language-")).join(" ");
        names.push(join(current, own));
      } else if (match[0] === "</span>") {
        if (names.length > 1) names.pop();
      } else out.push(match[2] ? entities[match[2]] : match[0], current);
    }
    return out.done();
  }

  async function tokenize(hljs, loadGrammar, job, available) {
    let language = job.candidate;
    if (language && !hljs.getLanguage(language) && /^[a-z0-9-]+$/.test(language)) {
      const bundled = !available?.length || available.includes(language);
      if (bundled) {
        try { await loadGrammar(language); } catch (error) { if (job.explicit) throw error; }
      }
    }
    if (!language || !hljs.getLanguage(language)) {
      const guess = hljs.highlightAuto(job.source.slice(0, 8000));
      language = guess.relevance >= 5 ? guess.language : null;
    }
    if (!language) return { language: null, classes: null, ops: null };
    const result = hljs.highlight(job.source, { language, ignoreIllegals: true });
    const root = result._emitter?.rootNode;
    return { language, ...(root ? encodeTree(root) : encodeMarkup(result.value)) };
  }

  // Worker side.
  if (typeof window === "undefined" && typeof importScripts === "function") {
    let available = null;
    self.onmessage = async ({ data }) => {
      if (data.type === "init") { available = data.available; return; }
      try {
        if (!self.hljs) importScripts(`${VENDOR}highlight.min.js`);
      } catch (error) {
        self.postMessage({ id: data.id, ok: false, core: true, error: String(error?.message ?? error) });
        return;
      }
      try {
        const result = await tokenize(self.hljs, (name) => importScripts(`${VENDOR}languages/${name}.min.js`), data, available);
        self.postMessage({ id: data.id, ok: true, ...result }, result.ops ? [result.ops.buffer] : []);
      } catch (error) {
        self.postMessage({ id: data.id, ok: false, error: String(error?.message ?? error) });
      }
    };
    return;
  }

  // Main thread.
  const languageByExtension = {
    py: "python", pyi: "python", js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
    ts: "typescript", tsx: "typescript", rs: "rust", go: "go", c: "c", h: "cpp", cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "cpp",
    cs: "csharp", java: "java", kt: "kotlin", kts: "kotlin", swift: "swift", rb: "ruby", php: "php", lua: "lua",
    pl: "perl", sh: "bash", zsh: "bash", bash: "bash", ps1: "powershell", sql: "sql", html: "xml", htm: "xml",
    xml: "xml", svg: "xml", css: "css", scss: "scss", less: "less", json: "json", jsonc: "json", ipynb: "json",
    yaml: "yaml", yml: "yaml", toml: "ini", ini: "ini", md: "markdown", mdx: "markdown", r: "r", dart: "dart",
    ex: "elixir", exs: "elixir", erl: "erlang", hs: "haskell", scala: "scala", clj: "clojure", cljs: "clojure",
    fs: "fsharp", fsx: "fsharp", jl: "julia", nim: "nim", zig: "zig", vue: "xml", svelte: "xml",
    asm: "x86asm", v: "verilog", vhd: "vhdl", vhdl: "vhdl", groovy: "groovy", gradle: "groovy",
    tf: "hcl", hcl: "hcl", proto: "protobuf", graphql: "graphql", gql: "graphql", dockerfile: "dockerfile"
  };
  const languageByName = { makefile: "makefile", dockerfile: "dockerfile" };
  const plainExtensions = new Set(["txt", "log", "csv", "tsv", "lock", "pdf", "png", "jpg", "jpeg", "gif"]);
  const MAX_CHARS = 5_000_000; // beyond this the viewer shows plain text
  const MAX_MAIN_THREAD_CHARS = 400_000; // without a worker, avoid long UI freezes
  const JOB_TIMEOUT_MS = 15_000;
  const SUPERSEDE_AFTER_MS = 150;
  const CACHE_ENTRIES = 16;
  const CACHE_BYTES = 24 * 1024 * 1024;
  const PLAIN = Object.freeze({ language: null, classes: null, ops: null });
  const workerUrl = document.currentScript?.src || "";

  // Script tags for the fallback path; a failed load is forgotten so the next call retries.
  const pendingScripts = new Map();
  function loadScript(path) {
    if (!pendingScripts.has(path)) {
      const promise = new Promise((resolve, reject) => {
        const tag = document.createElement("script");
        tag.src = `${VENDOR}${path}`;
        tag.onload = resolve;
        tag.onerror = () => {
          tag.remove();
          if (pendingScripts.get(path) === promise) pendingScripts.delete(path);
          reject(new Error(`Could not load syntax grammar: ${path}`));
        };
        document.head.append(tag);
      });
      pendingScripts.set(path, promise);
    }
    return pendingScripts.get(path);
  }

  function planFor(path, override) {
    const name = String(path ?? "").split(/[\\/]/).pop()?.toLowerCase() || "";
    const extension = name.includes(".") ? name.split(".").pop() : "";
    if (!override && plainExtensions.has(extension)) return null;
    const known = languageByExtension[extension] || languageByName[name];
    return { candidate: override || known || extension, explicit: Boolean(override || known) };
  }

  function digest(text) {
    let a = 0x811c9dc5;
    let b = 5381;
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      a = Math.imul(a ^ code, 16777619);
      b = (Math.imul(b, 33) + code) | 0;
    }
    return `${text.length}:${(a >>> 0).toString(36)}:${(b >>> 0).toString(36)}`;
  }

  // Bounded LRU of compact results (offsets, not text), keyed by language request and content hash.
  const cache = new Map();
  let cacheBytes = 0;
  const sizeOf = (entry) => 64 + (entry.ops?.byteLength || 0) + (entry.classes?.join(" ").length || 0) * 2;
  function cacheGet(key) {
    const entry = cache.get(key);
    if (!entry) return null;
    cache.delete(key);
    cache.set(key, entry);
    return entry.value;
  }
  function cachePut(key, value) {
    const bytes = sizeOf(value);
    if (bytes > CACHE_BYTES / 2) return;
    if (cache.has(key)) { cacheBytes -= cache.get(key).bytes; cache.delete(key); }
    cache.set(key, { value, bytes });
    cacheBytes += bytes;
    for (const [oldKey, entry] of cache) {
      if (cache.size <= CACHE_ENTRIES && cacheBytes <= CACHE_BYTES) break;
      cache.delete(oldKey);
      cacheBytes -= entry.bytes;
    }
  }

  // One job at a time. A newer request replaces queued ones and cancels a slow running job.
  const queue = [];
  let active = null;
  let worker = null;
  let workerBroken = !workerUrl || typeof Worker !== "function";
  let nextId = 0;

  function resetWorker() {
    worker?.terminate();
    worker = null;
  }

  function ensureWorker() {
    if (worker || workerBroken) return worker;
    try {
      worker = new Worker(workerUrl);
      worker.onmessage = ({ data }) => {
        const job = active;
        if (!job || job.id !== data.id) return;
        if (data.ok) finish(job, data);
        else if (data.core) {
          // The worker could not load highlight.js; the page itself may still can.
          workerBroken = true;
          resetWorker();
          detach(job);
          runMain(job);
        } else finish(job, null, new Error(data.error));
      };
      worker.onerror = (event) => {
        event.preventDefault?.();
        workerBroken = true;
        resetWorker();
        const job = active;
        if (job) { detach(job); runMain(job); } else pump();
      };
      worker.postMessage({ type: "init", available: window.wincmuxHighlightLanguages || null });
    } catch {
      workerBroken = true;
      worker = null;
    }
    return worker;
  }

  function detach(job) {
    clearTimeout(job.timer);
    if (active === job) active = null;
  }

  function finish(job, value, error) {
    detach(job);
    if (error) job.reject(error);
    else job.resolve(value);
    pump();
  }

  async function runMain(job) {
    active = job;
    try {
      if (job.source.length > MAX_MAIN_THREAD_CHARS) { finish(job, { ...PLAIN, transient: true }); return; }
      await loadScript("highlight.min.js");
      const value = await tokenize(window.hljs, (name) => loadScript(`languages/${name}.min.js`), job, window.wincmuxHighlightLanguages);
      finish(job, value);
    } catch (error) {
      finish(job, null, error);
    }
  }

  function pump() {
    if (active || !queue.length) return;
    const job = queue.shift();
    if (!ensureWorker()) { runMain(job); return; }
    active = job;
    job.worker = true;
    job.started = performance.now();
    job.timer = setTimeout(() => {
      if (active !== job) return;
      resetWorker();
      finish(job, { ...PLAIN, slow: true });
    }, JOB_TIMEOUT_MS);
    worker.postMessage({ id: job.id, source: job.source, candidate: job.candidate, explicit: job.explicit });
  }

  function schedule(source, plan) {
    return new Promise((resolve, reject) => {
      for (const stale of queue.splice(0)) stale.resolve({ ...PLAIN, transient: true });
      if (active?.worker && performance.now() - active.started > SUPERSEDE_AFTER_MS) {
        const stale = active;
        resetWorker();
        detach(stale);
        stale.resolve({ ...PLAIN, transient: true });
      }
      queue.push({ id: ++nextId, source, ...plan, resolve, reject });
      pump();
    });
  }

  const inflight = new Map();
  function compactFor(source, plan) {
    const key = `${plan.candidate}\u0000${plan.explicit ? 1 : 0}\u0000${digest(source)}`;
    const cached = cacheGet(key);
    if (cached) return Promise.resolve(cached);
    if (inflight.has(key)) return inflight.get(key);
    const promise = schedule(source, plan).then((value) => {
      if (!value.transient) cachePut(key, value);
      return value;
    }).finally(() => { if (inflight.get(key) === promise) inflight.delete(key); });
    inflight.set(key, promise);
    return promise;
  }

  // Token text is sliced from the source, never taken from highlighter output.
  const EMPTY = [];
  function materialize(source, { classes, ops }) {
    const classLists = classes.map((name) => (name ? name.split(" ") : EMPTY));
    const lines = [[]];
    let line = lines[0];
    let position = 0;
    for (let index = 0; index < ops.length; index += 2) {
      const length = ops[index];
      const id = ops[index + 1];
      if (id < 0) {
        if (source.charCodeAt(position) !== 10) return null;
        position += 1;
        line = [];
        lines.push(line);
        continue;
      }
      if (length <= 0 || position + length > source.length || classLists[id] === undefined) return null;
      line.push({ text: source.slice(position, position + length), classes: classLists[id] });
      position += length;
    }
    return position === source.length ? lines : null;
  }

  async function highlight(source, path, override) {
    const plan = planFor(path, override || null);
    if (!plan) return { language: null, lines: null };
    const text = String(source ?? "");
    const normalized = text.includes("\r\n") ? text.replace(/\r\n/g, "\n") : text;
    if (normalized.length > MAX_CHARS) return { language: null, lines: null };
    const compact = await compactFor(normalized, plan);
    if (!compact.language || !compact.ops) return { language: compact.language || null, lines: null };
    return { language: compact.language, lines: materialize(normalized, compact) };
  }

  const classNames = new WeakMap();
  function classNameOf(classes) {
    let name = classNames.get(classes);
    if (name === undefined) { name = classes.join(" "); classNames.set(classes, name); }
    return name;
  }

  function paint(code, text, tokens, active) {
    const value = String(text ?? "");
    let list = tokens;
    if (list) {
      let total = 0;
      for (const token of list) total += token.text.length;
      if (total !== value.length) list = null; // stale tokens: fall back to the plain line
    }
    const fragment = document.createDocumentFragment();
    let position = 0;
    let activeMark = null;
    const addText = (parent, part, classes) => {
      if (!part) return;
      if (!classes?.length) { parent.append(part); return; }
      const span = document.createElement("span");
      span.className = classNameOf(classes);
      span.textContent = part;
      parent.append(span);
    };
    for (const token of list || [{ text: value, classes: EMPTY }]) {
      const end = position + token.text.length;
      if (active && position < active.start + active.length && end > active.start) {
        const before = Math.max(position, active.start);
        const after = Math.min(end, active.start + active.length);
        addText(fragment, token.text.slice(0, before - position), token.classes);
        if (!activeMark) { activeMark = document.createElement("mark"); fragment.append(activeMark); }
        addText(activeMark, token.text.slice(before - position, after - position), token.classes);
        addText(fragment, token.text.slice(after - position), token.classes);
      } else addText(fragment, token.text, token.classes);
      position = end;
    }
    if (!value) code.textContent = " ";
    else code.replaceChildren(fragment);
  }

  function clearCache() {
    cache.clear();
    cacheBytes = 0;
  }

  window.wincmuxViewerHighlighter = { highlight, paint, clearCache };
})();
