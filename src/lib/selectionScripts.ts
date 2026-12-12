import type { SelectionScript } from "../types";
import { TEXT_LAYER_SELECTOR } from "./selectionStabilizer";

type Run = {
  start: number;
  end: number;
  left: number;
  right: number;
  baseline: number;
  size: number;
  layer: Element;
};

// PDF.js places each run in its own span. Match it back to the browser's
// exact selection, including partial end spans. Synthetic line breaks can
// separate scripts on the same base, so Range.toString() offsets won't do.
function selectedRuns(range: Range, text: string): Run[] {
  const common = range.commonAncestorContainer;
  if (!(common instanceof Element)) return [];
  const runs: Run[] = [];
  let cursor = 0;
  const spans = common.querySelectorAll<HTMLElement>(
    TEXT_LAYER_SELECTOR + " > span.rpv-core__text-layer-text",
  );
  for (const span of Array.from(spans)) {
    if (!range.intersectsNode(span)) continue;
    const selected = range.cloneRange();
    selected.selectNodeContents(span);
    if (span.contains(range.startContainer)) selected.setStart(range.startContainer, range.startOffset);
    if (span.contains(range.endContainer)) selected.setEnd(range.endContainer, range.endOffset);
    const part = selected.toString().trim();
    if (!part) continue;

    while (cursor < text.length && /\s/.test(text[cursor])) cursor++;
    const start = cursor;
    for (const char of part) {
      if (/\s/.test(char)) continue;
      while (cursor < text.length && /\s/.test(text[cursor])) cursor++;
      if (!text.startsWith(char, cursor)) return [];
      cursor += char.length;
    }
    if (span.dir === "rtl" || span.style.transform.includes("rotate")) return [];
    const rect = span.getBoundingClientRect();
    if (!span.parentElement || !rect.height) return [];
    runs.push({
      start, end: cursor, left: rect.left, right: rect.right, size: rect.height,
      // Estimate the alphabetic baseline rather than comparing top edges
      // (smaller type on the same baseline also starts lower).
      baseline: rect.top + rect.height * 0.8,
      layer: span.parentElement,
    });
  }
  return cursor === text.length ? runs : [];
}

function scriptKind(base: Run, run: Run): SelectionScript["kind"] | undefined {
  if (base.layer !== run.layer) return;
  const ratio = run.size / base.size;
  const shift = (run.baseline - base.baseline) / base.size;
  if (ratio < 0.55 || ratio > 0.88) return;
  if (shift <= -0.17 && shift >= -0.8) return "sup";
  if (shift >= 0.11 && shift <= 0.58) return "sub";
}

// Prefer an unmarked passage to guessing a base from a nearby line or
// attaching a small footnote marker to an entire prose word.
const mathBase = new RegExp(String.raw`^(?:[\p{L}\p{N})\]∑∏∫∞]|log|lim|max|min|arg|exp|softmax)$`, "iu");
const scriptContent = new RegExp(String.raw`^[\p{L}\p{N}\p{M}\p{Sm}.,:'′″()+−*/!\- ]+$`, "u");

export function readSelectionScripts(range: Range, text: string): SelectionScript[] | undefined {
  if (!text || text.length > 8000) return;
  const runs = selectedRuns(range, text);
  const scripts: SelectionScript[] = [];
  for (let i = 0; i + 1 < runs.length; i++) {
    const base = runs[i];
    if (!mathBase.test(text.slice(base.start, base.end))) continue;
    const first = runs[i + 1];
    const gap = (first.left - base.right) / base.size;
    if (gap < -0.22 || gap > 0.34) continue;
    let previousKind: SelectionScript["kind"] | undefined;
    // A superscript and a subscript can share the same horizontal origin.
    // Each may consist of several adjacent glyphs from different fonts.
    for (let group = 0; group < 2 && i + 1 < runs.length; group++) {
      const start = runs[i + 1];
      const kind = scriptKind(base, start);
      if (!kind || kind === previousKind || Math.abs(start.left - first.left) > 0.32 * base.size) break;
      if (!scriptContent.test(text.slice(start.start, start.end))) break;
      i++;
      while (i + 1 < runs.length) {
        const next = runs[i + 1];
        const spacing = (next.left - runs[i].right) / base.size;
        if (
          spacing < -0.2 || spacing > 0.27 ||
          scriptKind(base, next) !== kind ||
          Math.abs(next.baseline - start.baseline) > base.size * 0.1 ||
          !scriptContent.test(text.slice(next.start, next.end))
        ) break;
        i++;
      }
      scripts.push({ start: start.start, end: runs[i].end, kind });
      previousKind = kind;
    }
  }
  return scripts.length ? scripts : undefined;
}

const italicLatin = new RegExp("[𝐴-𝑧]", "gu");

export function selectionForModel(text: string, scripts?: SelectionScript[]): string {
  if (!scripts?.length) return text;
  let result = "";
  let offset = 0;
  for (const { start, end, kind } of scripts) {
    result += text.slice(offset, start).trimEnd();
    result += (kind === "sup" ? "^{" : "_{") + text.slice(start, end) + "}";
    offset = end;
  }
  result += text.slice(offset);
  // PDF math italic Latin letters are separate Unicode code points. Use
  // ordinary Latin letters in the model input, keeping the source intact.
  result = result.replace(italicLatin, (char) => char.normalize("NFKC"));
  return result.length <= 8000 ? result : text;
}
