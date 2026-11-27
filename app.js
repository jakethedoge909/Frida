const $ = s => document.querySelector(s);

let fileBuffer = null;
let fileName = "";
let candidates = [];
let deferredPrompt = null;

const FRIDA_HINTS = [
  "Java.perform", "Java.use", "Interceptor.attach", "Interceptor.replace",
  "Module.findExportByName", "Module.findBaseAddress", "Process.findModuleByName",
  "rpc.exports", "send(", "recv(", "Memory.alloc", "Memory.scan",
  "NativeFunction", "NativeCallback", "ptr(", "Module.load",
  "frida", "hook", "onEnter", "onLeave", "Implementation"
];

window.addEventListener("beforeinstallprompt", e => {
  e.preventDefault();
  deferredPrompt = e;
  $("#installBtn").hidden = false;
});
$("#installBtn").addEventListener("click", async () => {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  await deferredPrompt.userChoice;
  deferredPrompt = null;
  $("#installBtn").hidden = true;
});

const drop = $("#drop");
const fileInput = $("#fileInput");

["dragenter", "dragover"].forEach(ev => {
  drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add("drag"); });
});
["dragleave", "drop"].forEach(ev => {
  drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove("drag"); });
});
drop.addEventListener("drop", e => {
  const f = e.dataTransfer.files[0];
  if (f) loadFile(f);
});
fileInput.addEventListener("change", () => {
  const f = fileInput.files[0];
  if (f) loadFile(f);
});

function loadFile(file) {
  fileName = file.name;
  const reader = new FileReader();
  reader.onload = () => {
    fileBuffer = new Uint8Array(reader.result);
    $("#fileInfo").textContent = `${file.name} • ${(file.size / 1024).toFixed(1)} KB`;
    $("#fileInfo").classList.remove("hidden");
    $("#scanBtn").disabled = false;
    $("#status").textContent = "Ready to scan";
    $("#status").className = "status";
    $("#results").classList.add("hidden");
  };
  reader.readAsArrayBuffer(file);
}

$("#scanBtn").addEventListener("click", () => {
  if (!fileBuffer) return;
  const minLen = Math.max(16, +$("#minLen").value || 40);
  const fridaOnly = $("#fridaOnly").checked;
  $("#status").textContent = "Scanning…";
  $("#status").className = "status";

  // allow UI to update
  setTimeout(() => {
    candidates = extractStrings(fileBuffer, minLen, fridaOnly);
    renderResults();
    $("#status").textContent = candidates.length
      ? `Found ${candidates.length} candidate(s)`
      : "No matching strings found";
    $("#status").className = candidates.length ? "status success" : "status";
  }, 30);
});

function extractStrings(buf, minLen, fridaOnly) {
  const results = [];
  let current = [];
  const push = () => {
    if (current.length >= minLen) {
      const s = String.fromCharCode(...current);
      if (!fridaOnly || looksLikeFridaOrJs(s)) {
        results.push(s);
      }
    }
    current = [];
  };

  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    // printable ASCII excluding control chars (keep tab/newline briefly then decide)
    if (b >= 32 && b <= 126) {
      current.push(b);
    } else if (b === 9 || b === 10 || b === 13) {
      current.push(b);
    } else {
      push();
    }
  }
  push();

  // de-dupe and sort by length desc
  const unique = [...new Set(results)];
  unique.sort((a, b) => b.length - a.length);
  return unique.slice(0, 80); // cap for UI
}

function looksLikeFridaOrJs(s) {
  const lower = s.toLowerCase();
  if (FRIDA_HINTS.some(h => s.includes(h) || lower.includes(h.toLowerCase()))) return true;
  // generic JS signals
  if (/\bfunction\s*\(|=>\s*\{|const\s+\w+\s*=|let\s+\w+\s*=|var\s+\w+\s*=/.test(s)) return true;
  if (/\{[\s\S]*\}/.test(s) && s.length > 80) return true;
  return false;
}

function renderResults() {
  const list = $("#list");
  $("#resultCount").textContent = `${candidates.length} candidate(s)`;
  $("#results").classList.remove("hidden");
  $("#aiSection").classList.remove("hidden");
  const saved = localStorage.getItem("groq_key") || "";
  if (saved) $("#groqKey").value = saved;

  list.innerHTML = candidates.map((s, i) => {
    const preview = s.length > 400 ? s.slice(0, 400) + "…" : s;
    const score = scoreString(s);
    return `
      <div class="item">
        <div class="item-top">
          <span>#${i + 1} • ${s.length} chars • score ${score}</span>
        </div>
        <pre>${escape(preview)}</pre>
        <div class="btns">
          <button class="btn neon" data-dl="${i}">Save .js</button>
          <button class="btn ghost" data-copy="${i}">Copy</button>
        </div>
      </div>`;
  }).join("");

  list.querySelectorAll("[data-dl]").forEach(btn => {
    btn.addEventListener("click", () => {
      const i = +btn.dataset.dl;
      downloadJs(candidates[i], `${baseName(fileName)}_extract_${i + 1}.js`);
    });
  });
  list.querySelectorAll("[data-copy]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const i = +btn.dataset.copy;
      try {
        await navigator.clipboard.writeText(candidates[i]);
        $("#status").textContent = "Copied";
        $("#status").className = "status success";
      } catch {
        $("#status").textContent = "Copy failed – select manually";
      }
    });
  });
}

function scoreString(s) {
  let score = 0;
  FRIDA_HINTS.forEach(h => { if (s.includes(h)) score += 3; });
  if (/function\s*\(/.test(s)) score += 2;
  if (/Java\.|Interceptor\.|Module\./.test(s)) score += 4;
  if (s.length > 200) score += 1;
  return score;
}

function downloadJs(content, name) {
  const header = `// Extracted from ${fileName}\n// Frida Bridge Extractor – review before use\n\n`;
  const blob = new Blob([header + content], { type: "application/javascript" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

$("#downloadAllBtn").addEventListener("click", () => {
  if (!candidates.length) return;
  const parts = candidates.map((s, i) =>
    `// ===== candidate ${i + 1} (${s.length} chars) =====\n${s}\n`
  );
  const header = `// Extracted from ${fileName}\n// ${candidates.length} candidate(s)\n\n`;
  downloadJs(header + parts.join("\n"), `${baseName(fileName)}_all_extracts.js`);
});

function baseName(n) {
  return n.replace(/\.[^.]+$/, "") || "extract";
}

function escape(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}



// ---------- AI refine with Groq ----------
$("#aiBtn").addEventListener("click", async () => {
  const key = $("#groqKey").value.trim() || localStorage.getItem("groq_key") || "";
  const status = $("#aiStatus");
  const out = $("#aiOut");
  const dl = $("#aiDownloadBtn");
  if (!key) { status.textContent = "enter groq key"; status.className = "status error"; return; }
  if (!candidates.length) { status.textContent = "scan first"; status.className = "status error"; return; }
  localStorage.setItem("groq_key", key);

  // send top candidates (truncated to fit limits)
  const top = candidates.slice(0, 12).map((s, i) => {
    const body = s.length > 1200 ? s.slice(0, 1200) + "\n/* truncated */" : s;
    return `--- candidate ${i + 1} (${s.length} chars) ---\n${body}`;
  }).join("\n\n");

  const prompt = `You are a reverse-engineering assistant. Below are string candidates extracted from a native binary (.so/.dll). Some may be Frida JavaScript bridge code or related JS.

Task:
1. Identify the piece(s) that look most like a real Frida script / bridge / hook code.
2. Clean and format them as a single valid JavaScript file.
3. Remove obvious garbage, keep real JS/Frida APIs (Java.perform, Interceptor, Module, rpc.exports, etc.).
4. If nothing looks like real Frida/JS, say so briefly and return the best-looking fragment anyway.
5. Output ONLY the JavaScript (or a short comment + JS). No markdown fences.

Candidates:
${top}`;

  status.textContent = "asking groq…"; status.className = "status";
  out.classList.add("hidden"); dl.classList.add("hidden");
  $("#aiBtn").disabled = true;

  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${key}`
      },
      body: JSON.stringify({
        model: "openai/gpt-oss-120b",
        messages: [{ role: "user", content: prompt }],
        temperature: 0.2,
        max_tokens: 900
      })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `HTTP ${res.status}`);
    }
    let code = (await res.json()).choices?.[0]?.message?.content || "";
    code = code.replace(/^```[\w]*\n?/, "").replace(/\n?```$/, "").trim();
    out.textContent = code;
    out.classList.remove("hidden");
    dl.classList.remove("hidden");
    dl.onclick = () => downloadJs(code, `${baseName(fileName)}_frida_refined.js`);
    status.textContent = "refined – review then download"; status.className = "status success";
  } catch (err) {
    status.textContent = "error: " + err.message; status.className = "status error";
  } finally {
    $("#aiBtn").disabled = false;
  }
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(console.error));
}
