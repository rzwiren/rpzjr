const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

export const THEME_KEY = "lang.wasm.repl.theme";

function normalizeNewlines(text) {
  return String(text ?? "").replace(/\r\n/g, "\n");
}

function trimTrailingNewlines(text) {
  return normalizeNewlines(text).replace(/(?:\n)+$/, "");
}

export function getActiveTheme() {
  const root = document.documentElement;
  const theme = root?.dataset?.theme;
  if (theme === "dark" || theme === "light") return theme;
  const prefersDark =
    window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  return prefersDark ? "dark" : "light";
}

export function setTheme(theme, persist = true) {
  if (theme !== "dark" && theme !== "light") return;
  document.documentElement.dataset.theme = theme;
  if (!persist) return;
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch (error) {}
}

export function toggleTheme() {
  const next = getActiveTheme() === "dark" ? "light" : "dark";
  setTheme(next, true);
  return next;
}

export function combineRuntimeOutput(result) {
  const pieces = [];
  const stdout = trimTrailingNewlines(result?.stdout || "");
  const stderr = trimTrailingNewlines(result?.stderr || "");
  const value = trimTrailingNewlines(result?.value || "");
  if (stdout) pieces.push(stdout);
  if (stderr) pieces.push(stderr);
  if (value) pieces.push(value);
  return pieces.join("\n");
}

function resolveCanvas(selector) {
  if (!selector) return null;
  let element = null;
  try {
    element = document.querySelector(selector);
  } catch (error) {
    element = null;
  }
  if (!element && selector[0] === "#") {
    element = document.getElementById(selector.slice(1));
  }
  if (!element) return null;
  if (element instanceof HTMLCanvasElement) return element;
  const canvas = element.querySelector ? element.querySelector("canvas") : null;
  return canvas instanceof HTMLCanvasElement ? canvas : null;
}

function chartDraw(canvas, mode, series) {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const width = canvas.width || canvas.clientWidth || 800;
  const height = canvas.height || canvas.clientHeight || 400;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;

  const css = getComputedStyle(document.documentElement);
  const bg = css.getPropertyValue("--panel").trim() || "#ffffff";
  const fg = css.getPropertyValue("--fg").trim() || "#222222";
  const border = css.getPropertyValue("--border").trim() || "rgba(0,0,0,.2)";

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  const padL = 44;
  const padR = 12;
  const padT = 12;
  const padB = 28;
  const x0 = padL;
  const y0 = padT;
  const x1 = width - padR;
  const y1 = height - padB;
  const plotW = Math.max(1, x1 - x0);
  const plotH = Math.max(1, y1 - y0);

  let minY = Infinity;
  let maxY = -Infinity;
  let maxLen = 0;
  for (const seriesItem of series) {
    if (!seriesItem || !seriesItem.length) continue;
    maxLen = Math.max(maxLen, seriesItem.length);
    for (const value of seriesItem) {
      if (!Number.isFinite(value)) continue;
      if (value < minY) minY = value;
      if (value > maxY) maxY = value;
    }
  }
  if (!Number.isFinite(minY) || !Number.isFinite(maxY)) {
    minY = 0;
    maxY = 1;
  }
  if (minY === maxY) {
    minY -= 1;
    maxY += 1;
  }
  if (maxLen < 2) maxLen = 2;

  const yScale = (value) => {
    const t = (value - minY) / (maxY - minY);
    return y1 - t * plotH;
  };
  const xScale = (index) => x0 + (index / (maxLen - 1)) * plotW;

  ctx.strokeStyle = border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x0, y1);
  ctx.lineTo(x1, y1);
  ctx.stroke();

  ctx.fillStyle = fg;
  ctx.font = "12px Iosevka Term, IBM Plex Mono, Consolas, monospace";
  ctx.textBaseline = "middle";
  ctx.fillText(String(maxY.toFixed(3)), 6, y0 + 8);
  ctx.fillText(String(minY.toFixed(3)), 6, y1 - 8);

  const palette = [
    "#6a8cff",
    "#ef8f52",
    "#d8555a",
    "#5aa8a1",
    "#84b761",
    "#d9b24c",
    "#a27bc9",
    "#f0a1af",
    "#8f6d55",
    "#b1aaa2",
  ];

  for (let s = 0; s < series.length; s += 1) {
    const row = series[s];
    if (!row || row.length === 0) continue;
    const color = palette[s % palette.length];
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 2;

    if (mode === 0) {
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < row.length; i += 1) {
        const value = row[i];
        if (!Number.isFinite(value)) continue;
        const x = xScale(i);
        const y = yScale(value);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      continue;
    }

    for (let i = 0; i < row.length; i += 1) {
      const value = row[i];
      if (!Number.isFinite(value)) continue;
      const x = xScale(i);
      const y = yScale(value);
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

export async function createLangRuntime({ wasmUrl = "./lang.wasm" } = {}) {
  let stdoutBuf = "";
  let stderrBuf = "";
  let memoryRef = null;
  const jsHandles = new Map();
  let jsNext = 1;
  const bitsBuf = new ArrayBuffer(8);
  const bitsView = new DataView(bitsBuf);

  function readUtf8(ptr, len) {
    if (!memoryRef || !ptr || !len) return "";
    const bytes = new Uint8Array(memoryRef.buffer, ptr, len);
    return decoder.decode(bytes);
  }

  function writeUtf8(ptr, cap, text) {
    if (!memoryRef || !ptr || !cap) return 0;
    const bytes = encoder.encode(text ?? "");
    const n = Math.min(cap, bytes.length);
    new Uint8Array(memoryRef.buffer, ptr, n).set(bytes.subarray(0, n));
    return bytes.length;
  }

  function jsPut(value) {
    if (value === undefined || value === null) return 0;
    const id = jsNext;
    jsNext += 1;
    jsHandles.set(id, value);
    return id >>> 0;
  }

  function jsGet(id) {
    const key = id >>> 0;
    if (!key) return undefined;
    return jsHandles.get(key);
  }

  function jsDrop(id) {
    const key = id >>> 0;
    if (!key) return;
    jsHandles.delete(key);
  }

  function u64ToF64(bits) {
    bitsView.setBigUint64(0, BigInt.asUintN(64, bits), true);
    return bitsView.getFloat64(0, true);
  }

  function decodeJsVal(kind, ptr, len, bits) {
    switch (kind | 0) {
      case 1:
        return jsGet(ptr);
      case 2:
        return readUtf8(ptr >>> 0, len >>> 0);
      case 3:
        return Number(BigInt.asIntN(64, bits));
      case 4:
        return u64ToF64(bits);
      default:
        return undefined;
    }
  }

  const imports = {
    env: {
      l_wasm_write_stdout(ptr, len) {
        if (!memoryRef) return;
        const bytes = new Uint8Array(memoryRef.buffer, ptr, len);
        stdoutBuf += decoder.decode(bytes);
      },
      l_wasm_write_stderr(ptr, len) {
        if (!memoryRef) return;
        const bytes = new Uint8Array(memoryRef.buffer, ptr, len);
        stderrBuf += decoder.decode(bytes);
      },
      l_wasm_now_ns() {
        return BigInt(Math.floor(performance.now() * 1000000));
      },
      l_wasm_js_eval_into(srcPtr, srcLen, outPtr, outCap) {
        const src = readUtf8(srcPtr, srcLen);
        let out = "";
        try {
          const value = globalThis.eval(src);
          out = value === undefined ? "" : (typeof value === "string" ? value : String(value));
        } catch (error) {
          out = `err:${error && error.message ? error.message : String(error)}`;
        }
        const bytes = encoder.encode(out);
        const need = bytes.length;
        if (outPtr && outCap) {
          const n = Math.min(outCap, need);
          new Uint8Array(memoryRef.buffer, outPtr, n).set(bytes.subarray(0, n));
        }
        return need;
      },
      l_wasm_http_get_into(urlPtr, urlLen, outPtr, outCap, statusPtr) {
        const url = readUtf8(urlPtr, urlLen);
        let status = -1;
        let body = "";
        try {
          const xhr = new XMLHttpRequest();
          xhr.open("GET", url, false);
          xhr.send(null);
          status = (xhr.status | 0) || 0;
          body = xhr.responseText ?? "";
        } catch (error) {
          status = -1;
          body = `err:${error && error.message ? error.message : String(error)}`;
        }
        if (statusPtr) {
          new Int32Array(memoryRef.buffer, statusPtr, 1)[0] = status;
        }
        const bytes = encoder.encode(body);
        const need = bytes.length;
        if (outPtr && outCap) {
          const n = Math.min(outCap, need);
          new Uint8Array(memoryRef.buffer, outPtr, n).set(bytes.subarray(0, n));
        }
        return need;
      },
      l_wasm_dom_append_text(targetPtr, targetLen, textPtr, textLen) {
        const target = readUtf8(targetPtr, targetLen);
        const text = readUtf8(textPtr, textLen);
        try {
          if (!target) return 0;
          const element =
            target[0] === "#" || /[ .\\[]/.test(target)
              ? document.querySelector(target)
              : document.getElementById(target);
          if (!element) return 0;
          element.textContent += text;
          return 1;
        } catch (error) {
          return 0;
        }
      },
      l_wasm_js_global() {
        return jsPut(globalThis);
      },
      l_wasm_js_get(objId, keyPtr, keyLen) {
        try {
          const obj = jsGet(objId);
          const key = readUtf8(keyPtr, keyLen);
          if (obj === undefined || obj === null) return 0;
          return jsPut(obj[key]);
        } catch (error) {
          return 0;
        }
      },
      l_wasm_js_set(objId, keyPtr, keyLen, valKind, valPtr, valLen, valBits) {
        try {
          const obj = jsGet(objId);
          const key = readUtf8(keyPtr, keyLen);
          if (obj === undefined || obj === null) return 0;
          obj[key] = decodeJsVal(valKind, valPtr, valLen, valBits);
          return 1;
        } catch (error) {
          return 0;
        }
      },
      l_wasm_js_call(fnId, argc, kindsPtr, ptrsPtr, lensPtr, bitsPtr) {
        try {
          const fn = jsGet(fnId);
          if (typeof fn !== "function") return 0;
          const n = argc | 0;
          if (n <= 0) return jsPut(fn());
          const kinds = new Int32Array(memoryRef.buffer, kindsPtr, n);
          const ptrs = new Uint32Array(memoryRef.buffer, ptrsPtr, n);
          const lens = new Uint32Array(memoryRef.buffer, lensPtr, n);
          const bits = new BigUint64Array(memoryRef.buffer, bitsPtr, n);
          const args = new Array(n);
          for (let i = 0; i < n; i += 1) {
            args[i] = decodeJsVal(kinds[i], ptrs[i], lens[i], bits[i]);
          }
          return jsPut(fn(...args));
        } catch (error) {
          return 0;
        }
      },
      l_wasm_js_call_method(objId, keyPtr, keyLen, argc, kindsPtr, ptrsPtr, lensPtr, bitsPtr) {
        try {
          const obj = jsGet(objId);
          if (obj === undefined || obj === null) return 0;
          const key = readUtf8(keyPtr, keyLen);
          const fn = obj[key];
          if (typeof fn !== "function") return 0;
          const n = argc | 0;
          if (n <= 0) return jsPut(fn.call(obj));
          const kinds = new Int32Array(memoryRef.buffer, kindsPtr, n);
          const ptrs = new Uint32Array(memoryRef.buffer, ptrsPtr, n);
          const lens = new Uint32Array(memoryRef.buffer, lensPtr, n);
          const bits = new BigUint64Array(memoryRef.buffer, bitsPtr, n);
          const args = new Array(n);
          for (let i = 0; i < n; i += 1) {
            args[i] = decodeJsVal(kinds[i], ptrs[i], lens[i], bits[i]);
          }
          return jsPut(fn.apply(obj, args));
        } catch (error) {
          return 0;
        }
      },
      l_wasm_js_drop(handle) {
        try {
          jsDrop(handle);
          return 1;
        } catch (error) {
          return 0;
        }
      },
      l_wasm_js_to_string_into(handle, outPtr, outCap) {
        try {
          const value = jsGet(handle);
          const text = value === undefined ? "" : String(value);
          return writeUtf8(outPtr, outCap, text);
        } catch (error) {
          return writeUtf8(
            outPtr,
            outCap,
            `err:${error && error.message ? error.message : String(error)}`
          );
        }
      },
      l_wasm_chart_draw(targetPtr, targetLen, mode, seriesCount, ptrsPtr, lensPtr, kindsPtr) {
        const selector = readUtf8(targetPtr, targetLen);
        const canvas = resolveCanvas(selector);
        if (!canvas) return 0;

        const ptrs = new Uint32Array(memoryRef.buffer, ptrsPtr, seriesCount);
        const lens = new Uint32Array(memoryRef.buffer, lensPtr, seriesCount);
        const kinds = new Int32Array(memoryRef.buffer, kindsPtr, seriesCount);
        const series = [];

        for (let i = 0; i < seriesCount; i += 1) {
          const dataPtr = ptrs[i] >>> 0;
          const len = lens[i] >>> 0;
          const kind = kinds[i] | 0;
          if (!dataPtr || !len) {
            series.push([]);
            continue;
          }
          if (kind === 0) {
            series.push(Array.from(new Float64Array(memoryRef.buffer, dataPtr, len)));
            continue;
          }
          const ints = new BigInt64Array(memoryRef.buffer, dataPtr, len);
          const row = new Array(ints.length);
          for (let j = 0; j < ints.length; j += 1) row[j] = Number(ints[j]);
          series.push(row);
        }

        chartDraw(canvas, mode | 0, series);
        return 1;
      },
    },
  };

  async function fetchAndInstantiate() {
    const response = await fetch(wasmUrl);
    const bytes = await response.arrayBuffer();
    return WebAssembly.instantiate(bytes, imports);
  }

  let instance;
  try {
    const result = await WebAssembly.instantiateStreaming(fetch(wasmUrl), imports);
    instance = result.instance;
  } catch (error) {
    const result = await fetchAndInstantiate();
    instance = result.instance;
  }

  const {
    memory,
    lang_init,
    lang_alloc,
    lang_eval,
    lang_eval_q,
    lang_last_len,
    lang_last_ptr,
    lang_q_type,
    lang_q_shape,
    lang_q_dkind,
    lang_q_ls,
    lang_q_len,
    lang_q_atom_bits,
    lang_q_elem,
    lang_rat2_display_f64,
  } = instance.exports;
  memoryRef = memory;
  lang_init();

  function evalLang(source) {
    stdoutBuf = "";
    stderrBuf = "";

    const bytes = encoder.encode(source);
    const ptr = lang_alloc(bytes.length);
    new Uint8Array(memory.buffer, ptr, bytes.length).set(bytes);

    const outPtr = lang_eval(ptr, bytes.length);
    const outLen = lang_last_len();
    const value = outPtr && outLen
      ? decoder.decode(new Uint8Array(memory.buffer, outPtr, outLen))
      : "";

    return { value, stdout: stdoutBuf, stderr: stderrBuf };
  }

  function evalLangQ(source) {
    stdoutBuf = "";
    stderrBuf = "";

    if (typeof lang_eval_q !== "function") {
      const result = evalLang(source);
      return { ...result, q: 0n };
    }

    const bytes = encoder.encode(source);
    const ptr = lang_alloc(bytes.length);
    new Uint8Array(memory.buffer, ptr, bytes.length).set(bytes);

    const q = lang_eval_q(ptr, bytes.length);
    const outLen = lang_last_len();
    const valuePtr = typeof lang_last_ptr === "function" ? lang_last_ptr() : 0;
    const value = valuePtr && outLen
      ? decoder.decode(new Uint8Array(memory.buffer, valuePtr, outLen))
      : "";

    return { q, value, stdout: stdoutBuf, stderr: stderrBuf };
  }

  function qType(q) {
    return lang_q_type(q);
  }

  function qShape(q) {
    return lang_q_shape(q);
  }

  function qLen(q) {
    return lang_q_len(q);
  }

  function qAtomBits(q) {
    return lang_q_atom_bits(q);
  }

  function qElem(q, index) {
    return lang_q_elem(q, index);
  }

  function bitsToF64(bits) {
    bitsView.setBigUint64(0, BigInt.asUintN(64, bits), true);
    return bitsView.getFloat64(0, true);
  }

  function qNumber(q) {
    const tq = qType(q);
    const bits = qAtomBits(q);
    if (tq === 3) return Number(BigInt.asIntN(64, bits));
    if (tq === 8) return bitsToF64(bits);
    if (tq === 14) return lang_rat2_display_f64(bits);
    return Number.NaN;
  }

  function qSeries(q) {
    const tq = qType(q);
    const sq = qShape(q);
    if (sq === 0) {
      const value = qNumber(q);
      return Number.isNaN(value) ? null : [[value]];
    }

    const len = qLen(q);
    if (tq === 0) {
      const rows = [];
      for (let i = 0; i < len; i += 1) {
        const child = qSeries(qElem(q, i));
        if (!child || child.length !== 1) return null;
        rows.push(child[0]);
      }
      return rows;
    }

    if (tq !== 3 && tq !== 8 && tq !== 14) return null;
    const row = [];
    for (let i = 0; i < len; i += 1) {
      const value = qNumber(qElem(q, i));
      if (Number.isNaN(value)) return null;
      row.push(value);
    }
    return [row];
  }

  return {
    evalLang,
    evalLangQ,
    q: {
      type: qType,
      shape: qShape,
      dkind: (q) => lang_q_dkind(q),
      ls: (q) => lang_q_ls(q),
      len: qLen,
      atomBits: qAtomBits,
      elem: qElem,
      number: qNumber,
      series: qSeries,
      rat2Number: (bits) => lang_rat2_display_f64(bits),
    },
  };
}
