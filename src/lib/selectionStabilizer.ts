// Keeps PDF text selection from "jumping" while the user drags.
//
// The text layer is a pile of absolutely positioned <span>s with gaps
// between lines. When the pointer is over a gap during a drag, the browser
// hit-tests the text-layer <div> itself and resolves the selection focus to
// the START of that div — so the selection suddenly swallows every line
// above where the drag began. Dragging across a page boundary is worse:
// the focus lands on the next page's container and the whole page turns
// blue.
//
// This is the same fix PDF.js's own viewer uses (TextLayerBuilder's
// "endOfContent" element): every text layer gets an empty, unselectable
// <div> that, while a drag is in progress, covers the whole layer and is
// moved in DOM order to sit right after the current selection end. A gap
// then hits that div, whose DOM position IS the current selection end, so
// the selection stays where it is instead of snapping to the page top.
//
// react-pdf-viewer only removes its own spans when it re-renders a text
// layer, so our div survives; it is tagged `--not` so the viewer never
// mistakes it for a text span.

export const TEXT_LAYER_SELECTOR = ".rpv-core__text-layer";
const END_CLASS = "zhijiao-end-of-content";

function endDivFor(layer: HTMLElement): HTMLElement {
  let endDiv = layer.querySelector<HTMLElement>(`:scope > .${END_CLASS}`);
  if (!endDiv) {
    endDiv = document.createElement("div");
    endDiv.className = `${END_CLASS} rpv-core__text-layer-text--not`;
    endDiv.setAttribute("aria-hidden", "true");
    layer.append(endDiv);
  }
  return endDiv;
}

function resetLayer(layer: HTMLElement) {
  layer.classList.remove("selecting");
  const endDiv = layer.querySelector<HTMLElement>(`:scope > .${END_CLASS}`);
  if (endDiv && endDiv !== layer.lastElementChild) {
    layer.append(endDiv);
  }
}

// The direct child of `layer` that contains `node`, or null when `node` is
// the layer itself (or outside it).
function childOfLayer(layer: HTMLElement, node: Node): Node | null {
  let current: Node | null = node;
  while (current && current.parentNode !== layer) {
    current = current.parentNode;
  }
  return current;
}

export function installSelectionStabilizer(root: HTMLElement): () => void {
  const doc = root.ownerDocument;
  let pointerDown = false;
  let prevRange: Range | null = null;

  const layers = () => Array.from(root.querySelectorAll<HTMLElement>(TEXT_LAYER_SELECTOR));

  const resetAll = () => {
    prevRange = null;
    layers().forEach(resetLayer);
  };

  // A layer the selection has not reached yet: its filler covers the whole
  // layer and sits at the layer's start (for pages below the selection) or
  // end (pages above), so a pointer in that page's margin or between its
  // lines resolves to the page edge nearest the selection instead of to an
  // arbitrary point in the middle of the page.
  const parkLayer = (layer: HTMLElement, after: boolean) => {
    const endDiv = endDivFor(layer);
    layer.classList.add("selecting");
    if (after) {
      if (layer.firstChild !== endDiv) layer.insertBefore(endDiv, layer.firstChild);
    } else if (layer.lastChild !== endDiv) {
      layer.append(endDiv);
    }
  };

  const handlePointerDown = (event: MouseEvent) => {
    if (event.button !== 0) return;
    const startLayer = (event.target as Element | null)?.closest?.(TEXT_LAYER_SELECTOR);
    if (!startLayer) return;
    pointerDown = true;
    prevRange = null;
    let seenStart = false;
    for (const layer of layers()) {
      if (layer === startLayer) {
        seenStart = true;
        // Until the first selectionchange arrives, pin the filler right
        // after the line that was pressed, so a pointer that jumps straight
        // into a gap stays on that line instead of running to the page end.
        const endDiv = endDivFor(layer);
        layer.classList.add("selecting");
        const pressed = childOfLayer(layer, event.target as Node);
        if (pressed && pressed !== endDiv) layer.insertBefore(endDiv, pressed.nextSibling);
        continue;
      }
      parkLayer(layer, seenStart);
    }
  };

  const handlePointerUp = () => {
    if (!pointerDown) return;
    pointerDown = false;
    resetAll();
  };

  const handleSelectionChange = () => {
    if (!pointerDown) return;
    const selection = doc.getSelection();
    if (!selection || selection.rangeCount === 0) {
      resetAll();
      return;
    }
    const range = selection.getRangeAt(0);

    for (const layer of layers()) {
      if (range.intersectsNode(layer)) {
        endDivFor(layer);
        layer.classList.add("selecting");
      } else {
        parkLayer(layer, range.comparePoint(layer, 0) > 0);
      }
    }

    // Which end of the range is moving? If the end stayed put since the
    // last change, the user is dragging the start (selecting upward).
    const modifyStart =
      prevRange != null &&
      (range.compareBoundaryPoints(Range.END_TO_END, prevRange) === 0 ||
        range.compareBoundaryPoints(Range.START_TO_END, prevRange) === 0);
    prevRange = range.cloneRange();

    const anchor = modifyStart ? range.startContainer : range.endContainer;
    const anchorEl = anchor.nodeType === Node.ELEMENT_NODE ? (anchor as Element) : anchor.parentElement;
    const layer = anchorEl?.closest<HTMLElement>(TEXT_LAYER_SELECTOR);
    if (!layer || !root.contains(layer)) return;
    const child = childOfLayer(layer, anchor);
    if (!child) return; // anchor is the layer itself: nothing to pin to
    const endDiv = endDivFor(layer);
    if (child === endDiv) return;
    layer.insertBefore(endDiv, modifyStart ? child : child.nextSibling);
  };

  root.addEventListener("mousedown", handlePointerDown);
  doc.addEventListener("mouseup", handlePointerUp);
  doc.addEventListener("selectionchange", handleSelectionChange);
  const win = doc.defaultView;
  win?.addEventListener("blur", handlePointerUp);

  return () => {
    root.removeEventListener("mousedown", handlePointerDown);
    doc.removeEventListener("mouseup", handlePointerUp);
    doc.removeEventListener("selectionchange", handleSelectionChange);
    win?.removeEventListener("blur", handlePointerUp);
    resetAll();
  };
}
