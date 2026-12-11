import { afterEach, describe, expect, it } from "vitest";
import { installSelectionStabilizer } from "./selectionStabilizer";

function buildPage(root: HTMLElement, lines: string[]) {
  const layer = document.createElement("div");
  layer.className = "rpv-core__text-layer";
  for (const line of lines) {
    const span = document.createElement("span");
    span.className = "rpv-core__text-layer-text";
    span.textContent = line;
    layer.append(span);
  }
  root.append(layer);
  return layer;
}

const endDiv = (layer: HTMLElement) => layer.querySelector(".zhijiao-end-of-content");

describe("installSelectionStabilizer", () => {
  let cleanup: (() => void) | null = null;
  afterEach(() => {
    cleanup?.();
    cleanup = null;
    document.getSelection()?.removeAllRanges();
    document.body.innerHTML = "";
  });

  function setup() {
    const root = document.createElement("div");
    document.body.append(root);
    const page1 = buildPage(root, ["line 1", "line 2", "line 3", "line 4"]);
    const page2 = buildPage(root, ["line 5", "line 6"]);
    cleanup = installSelectionStabilizer(root);
    return { root, page1, page2 };
  }

  function select(startNode: Node, startOffset: number, endNode: Node, endOffset: number) {
    const range = document.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  }

  it("pins the filler right after the span where the selection ends", () => {
    const { page1 } = setup();
    const spans = page1.querySelectorAll("span");
    page1.querySelector("span")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));

    select(spans[1].firstChild!, 0, spans[2].firstChild!, 3);

    expect(page1.classList.contains("selecting")).toBe(true);
    expect(spans[2].nextSibling).toBe(endDiv(page1));
  });

  it("marks only the pages the selection crosses", () => {
    const { page1, page2 } = setup();
    const p1 = page1.querySelectorAll("span");
    const p2 = page2.querySelectorAll("span");
    p1[0].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));

    select(p1[3].firstChild!, 0, p1[3].firstChild!, 2);
    expect(page1.classList.contains("selecting")).toBe(true);
    // Page 2 is below the selection: its filler waits at the page START, so
    // hovering its top margin selects up to the end of page 1, not into page 2.
    expect(page2.firstChild).toBe(endDiv(page2));

    select(p1[3].firstChild!, 0, p2[0].firstChild!, 2);
    expect(page2.classList.contains("selecting")).toBe(true);
    expect(p2[0].nextSibling).toBe(endDiv(page2));
  });

  it("parks the filler at the END of pages above the selection", () => {
    const { page1, page2 } = setup();
    const p2 = page2.querySelectorAll("span");
    p2[1].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    expect(page1.lastChild).toBe(endDiv(page1));
    expect(page1.classList.contains("selecting")).toBe(true);
    select(p2[0].firstChild!, 0, p2[1].firstChild!, 2);
    expect(page1.lastChild).toBe(endDiv(page1));
  });

  it("pins the filler after the pressed line before any selection exists", () => {
    const { page1 } = setup();
    const spans = page1.querySelectorAll("span");
    spans[1].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    expect(page1.classList.contains("selecting")).toBe(true);
    expect(spans[1].nextSibling).toBe(endDiv(page1));
  });

  it("puts the filler back at the end of each layer on mouseup", () => {
    const { page1 } = setup();
    const spans = page1.querySelectorAll("span");
    spans[0].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    select(spans[0].firstChild!, 0, spans[1].firstChild!, 2);

    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));

    expect(page1.classList.contains("selecting")).toBe(false);
    expect(page1.lastElementChild).toBe(endDiv(page1));
  });

  it("does nothing for selections that did not start with a drag in a text layer", () => {
    const { page1 } = setup();
    const spans = page1.querySelectorAll("span");
    select(spans[0].firstChild!, 0, spans[1].firstChild!, 2);
    expect(page1.classList.contains("selecting")).toBe(false);
    expect(endDiv(page1)).toBeNull();
  });

  it("keeps the filler out of the copied text", () => {
    const { page1 } = setup();
    const spans = page1.querySelectorAll("span");
    spans[0].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    select(spans[0].firstChild!, 0, spans[1].firstChild!, 6);
    expect(document.getSelection()!.toString()).toBe("line 1line 2");
  });
});
