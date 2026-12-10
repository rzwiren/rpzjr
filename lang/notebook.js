import { combineRuntimeOutput, createLangRuntime } from "./lang.js";

function normalize(text) {
  return String(text ?? "").replace(/\r\n/g, "\n");
}

function trimTrailingNewlines(text) {
  return normalize(text).replace(/(?:\n)+$/, "");
}

function isBlock(node) {
  return !!node && node.nodeType === Node.ELEMENT_NODE && node.matches(".doc-line, .doc-output");
}

function isLine(node) {
  return !!node && node.nodeType === Node.ELEMENT_NODE && node.matches(".doc-line");
}

function isRunnableBlock(node) {
  return !!node && node.nodeType === Node.ELEMENT_NODE && node.matches(".doc-line, .doc-output");
}

export function bootNotebook() {
  const docEl = document.getElementById("doc");
  const runBtn = document.getElementById("run");
  const clearBtn = document.getElementById("clear");
  const statusEl = document.getElementById("status");

  if (!docEl || !runBtn || !clearBtn || !statusEl) {
    throw new Error("Notebook UI is missing required elements.");
  }

  let nextNodeId = 0;
  let runtime = null;
  let running = false;
  let preservedAction = null;

  function setStatus(text) {
    statusEl.textContent = text;
  }

  function setReady(ready) {
    runBtn.disabled = !ready;
  }

  function ensureBlockId(block) {
    if (!block) return "";
    if (!block.dataset.nodeId) {
      nextNodeId += 1;
      block.dataset.nodeId = `node-${nextNodeId}`;
    }
    return block.dataset.nodeId;
  }

  function blockText(block) {
    return normalize(block?.textContent || "");
  }

  function makeLine(text, className = "doc-line code") {
    const line = document.createElement("div");
    line.className = className;
    if (text === "") line.innerHTML = "<br>";
    else line.textContent = text;
    ensureBlockId(line);
    return line;
  }

  function prepareLine(line) {
    ensureBlockId(line);
    delete line.dataset.anchorId;
    if (line.textContent === "" && line.childNodes.length === 0) {
      line.innerHTML = "<br>";
    }
  }

  function prepareOutput(block) {
    ensureBlockId(block);
  }

  function normalizeDocStructure() {
    const children = Array.from(docEl.childNodes);
    for (const child of children) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (!child.textContent || !child.textContent.trim()) {
          child.remove();
          continue;
        }
        const rows = normalize(child.textContent).split("\n");
        const fragment = document.createDocumentFragment();
        for (const row of rows) fragment.appendChild(makeLine(row));
        child.replaceWith(fragment);
        continue;
      }

      if (child.nodeType !== Node.ELEMENT_NODE) {
        child.remove();
        continue;
      }

      const element = child;
      if (element.matches(".doc-line")) {
        prepareLine(element);
        continue;
      }
      if (element.matches(".doc-output")) {
        prepareOutput(element);
        continue;
      }
      if (element.matches(".canvas-wrap")) {
        element.contentEditable = "false";
        continue;
      }
      if (element.tagName === "BR") {
        element.replaceWith(makeLine(""));
        continue;
      }

      element.replaceWith(makeLine(blockText(element)));
    }
  }

  function getBlock(node) {
    if (!node) return null;
    const element = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    return element?.closest?.(".doc-line, .doc-output") ?? null;
  }

  function getCurrentBlock(node) {
    const block = getBlock(node);
    return isRunnableBlock(block) ? block : null;
  }

  function captureAction() {
    normalizeDocStructure();

    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return null;

    const range = selection.getRangeAt(0);
    const common = range.commonAncestorContainer;
    if (!docEl.contains(common) && common !== docEl) return null;

    if (!selection.isCollapsed) {
      const source = selection.toString();
      const anchor =
        getBlock(range.endContainer) ||
        getBlock(range.commonAncestorContainer) ||
        getCurrentBlock(range.startContainer);
      if (!anchor) return null;
      return { source, anchor };
    }

    const block = getCurrentBlock(range.startContainer) || getCurrentBlock(range.endContainer);
    if (!block) return null;
    return { source: blockText(block), anchor: block };
  }

  function appendOutput(anchor, text) {
    const outputText = trimTrailingNewlines(text);
    if (!anchor || outputText === "") return null;

    const anchorId = ensureBlockId(anchor);
    const output = document.createElement("div");
    output.className = "doc-output";
    output.dataset.anchorId = anchorId;
    output.textContent = outputText;
    ensureBlockId(output);
    anchor.after(output);
    return output;
  }

  async function runAction(action) {
    const nextAction = action || preservedAction || captureAction();
    preservedAction = null;
    if (!nextAction || nextAction.source === "" || running) return;
    if (!runtime || runBtn.disabled) {
      setStatus("Loading...");
      return;
    }

    running = true;
    setStatus("Running...");

    try {
      const result = runtime.evalLang(nextAction.source);
      const output = combineRuntimeOutput(result);
      const outputNode = appendOutput(nextAction.anchor, output);
      setStatus("Ready");
      if (outputNode) {
        requestAnimationFrame(() => {
          outputNode.scrollIntoView({ block: "nearest" });
        });
      }
    } catch (error) {
      console.error(error);
      appendOutput(nextAction.anchor, `err: ${String(error)}`);
      setStatus("Runtime error");
    } finally {
      running = false;
    }
  }

  async function loadRuntime() {
    setStatus("Loading...");
    setReady(false);
    try {
      runtime = await createLangRuntime();
      normalizeDocStructure();
      setStatus("Ready");
      setReady(true);
    } catch (error) {
      console.error(error);
      runtime = null;
      setStatus("Failed to load WASM");
      setReady(false);
    }
  }

  runBtn.addEventListener("mousedown", (event) => {
    preservedAction = captureAction();
    event.preventDefault();
  });

  runBtn.addEventListener("click", () => {
    runAction(preservedAction);
  });

  clearBtn.addEventListener("click", () => {
    docEl.querySelectorAll(".doc-output").forEach((node) => node.remove());
    docEl.focus({ preventScroll: true });
  });

  docEl.addEventListener("input", () => {
    normalizeDocStructure();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.ctrlKey) {
      const action = captureAction();
      if (!action) return;
      event.preventDefault();
      runAction(action);
    }
  });

  normalizeDocStructure();
  setReady(false);
  loadRuntime();
}
