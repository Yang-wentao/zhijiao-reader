import { describe, expect, it } from "vitest";
import { readSelectionScripts, selectionForModel } from "./selectionScripts";

type GlyphRun = [text: string, x: number, baseline: number, height: number, width: number];

// Font sizes and relative baselines from the DeepSeek V4 report, page 10.
// jsdom does not lay out the absolutely positioned PDF.js spans.
function selection(runs: GlyphRun[], scale = 1) {
  const layer = document.createElement("div");
  layer.className = "rpv-core__text-layer";
  for (const [value, x, baseline, height, width] of runs) {
    const span = document.createElement("span");
    span.className = "rpv-core__text-layer-text";
    span.textContent = value;
    span.getBoundingClientRect = () => ({
      left: x * scale,
      top: (baseline - 0.8 * height) * scale,
      height: height * scale,
      right: (x + width) * scale,
    }) as DOMRect;
    layer.append(span);
  }
  const range = document.createRange();
  range.selectNodeContents(layer);
  return range;
}

describe("PDF selection script positions", () => {
  it.each([0.65, 1, 2.4])("keeps all of aKV above W at scale %s", (scale) => {
    const range = selection([
      ["𝐶", 0, 10, 10, 6], ["𝑎", 6.6, 5.5, 7.3, 4],
      [" = ", 14, 10, 11, 6], ["𝑊", 25, 10, 10, 9],
      ["𝑎", 35, 5.5, 7.3, 4], ["𝐾𝑉", 39, 5.5, 7.3, 9],
    ], scale);
    const text = range.toString();
    expect(selectionForModel(text, readSelectionScripts(range, text))).toBe("C^{a} = W^{aKV}");
  });

  it("pairs a superscript with its full subscript despite PDF.js line breaks", () => {
    const range = selection([
      ["𝑆", 0, 10, 10, 5.4], ["𝑎", 5.8, 5.5, 7.3, 3.8],
      ["𝑚𝑖", 5.5, 13.6, 7.3, 8.3], [":", 14, 13.6, 8, 2],
      ["𝑚", 16.2, 13.6, 7.3, 6], [" + ", 23, 10, 10.9, 5],
      ["𝐶", 32, 10, 10, 6], ["Comp", 38.6, 3.9, 8, 22], ["𝑖", 38.5, 13.8, 7.3, 2],
    ]);
    const text = "𝑆𝑎\n𝑚𝑖:𝑚 + 𝐶Comp\n𝑖";
    expect(selectionForModel(text, readSelectionScripts(range, text))).toBe("S^{a}_{mi:m} + C^{Comp}_{i}");
  });

  it("uses only the selected part of the first and last spans", () => {
    const range = selection([["=W", 0, 12, 10, 15], ["aZ", 16, 8, 7, 9]]);
    const layer = range.commonAncestorContainer;
    range.setStart(layer.firstChild!.firstChild!, 1);
    range.setEnd(layer.lastChild!.firstChild!, 1);
    expect(selectionForModel("Wa", readSelectionScripts(range, "Wa"))).toBe("W^{a}");
    expect(readSelectionScripts(range, "Wb")).toBeUndefined();
  });

  it("leaves normal text, smaller baseline text, footnotes and separate lines alone", () => {
    const range = selection([
      ["paper", 0, 10, 10, 26], ["1", 26, 6, 7, 4],
      ["X", 40, 10, 10, 6], ["Y", 46, 10, 7, 5],
      ["a", 52, 25, 5, 5], ["B", 57, 25, 10, 6], ["2", 84, 21, 7, 4],
    ]);
    expect(readSelectionScripts(range, range.toString())).toBeUndefined();
  });

  it("preserves the original text near the gateway length limit", () => {
    const text = "x".repeat(7999) + "2";
    expect(selectionForModel(text, [{ start: 7999, end: 8000, kind: "sup" }])).toBe(text);
  });
});
