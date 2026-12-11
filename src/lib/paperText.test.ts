import { describe, expect, it } from "vitest";
import {
  buildGuideInput,
  detectHeadings,
  extractPaper,
  findReferencesStart,
  fitPagesToBudget,
  hashText,
  joinTextItems,
  linkifyPageRefs,
  pageFromHref,
  type PdfDocLike,
} from "./paperText";
import { GUIDE_SYSTEM_PROMPT } from "../../server/prompts";
// @ts-expect-error — plain-JS gateway module, no type declarations
import { GUIDE_SYSTEM_PROMPT as CLOUD_GUIDE_PROMPT } from "../../cloud/prompts.mjs";

describe("paperText", () => {
  it("joins pdf.js text items, breaking lines at hasEOL", () => {
    expect(
      joinTextItems([{ str: "1 Introduction", hasEOL: true }, { str: "In the era" }, { str: " of", hasEOL: true }, {}]),
    ).toBe("1 Introduction\nIn the era of");
  });

  it("detects numbered and named section headings, skipping sentences", () => {
    const pages = [
      "Abstract\nWe propose BLADE.\n1 Introduction\n2 patients were enrolled in the trial and followed up.",
      "2.1 Prior Specification\nSome text.\nReferences",
    ];
    expect(detectHeadings(pages)).toEqual([
      { title: "Abstract", page: 1 },
      { title: "1 Introduction", page: 1 },
      { title: "2.1 Prior Specification", page: 2 },
      { title: "References", page: 2 },
    ]);
  });

  it("finds the reference list only in the back half of the paper", () => {
    expect(findReferencesStart(["References\nintro", "b", "c", "d"])).toBeNull();
    expect(findReferencesStart(["a", "b", "References\n[1] X", "[2] Y"])).toBe(2);
  });

  it("keeps short pages whole and trims long ones to fit the budget", () => {
    const fitted = fitPagesToBudget(["short", "x".repeat(500), "y".repeat(500)], 305);
    expect(fitted.truncated).toBe(true);
    expect(fitted.pages[0]).toBe("short");
    expect(fitted.pages[1].startsWith("x".repeat(150))).toBe(true);
    expect(fitted.pages[1]).toContain("本页其余内容略");
    expect(fitPagesToBudget(["a", "b"], 10)).toEqual({ pages: ["a", "b"], truncated: false });
  });

  it("builds the request text with page markers, outline and no reference pages", () => {
    const input = buildGuideInput(
      "paper.pdf",
      {
        pages: ["Title\n1 Introduction\ntext", "2 Methods\nmore", "References\n[1] A", "[2] B"],
        outline: [],
      },
      10_000,
    );
    expect(input.pageCount).toBe(4);
    expect(input.text).toContain("文件名：paper.pdf");
    expect(input.text).toContain("- p.2 2 Methods");
    expect(input.text).toContain("<<第 1 页>>\nTitle");
    expect(input.text).toContain("<<第 3 页>>\nReferences");
    expect(input.text).not.toContain("<<第 4 页>>");
    expect(input.text).toContain("第 4 页起为参考文献");
  });

  it("prefers the PDF's own outline when it has one", () => {
    const input = buildGuideInput("p.pdf", { pages: ["1 Intro", "x"], outline: [{ title: "Intro", page: 1 }] });
    expect(input.text).toContain("PDF 自带目录（页码可靠）：\n- p.1 Intro");
    expect(input.text).not.toContain("疑似章节标题");
  });

  it("extracts every page and resolves outline destinations to page numbers", async () => {
    const doc: PdfDocLike = {
      numPages: 2,
      getPage: async (n) => ({ getTextContent: async () => ({ items: [{ str: `page ${n}`, hasEOL: true }] }) }),
      getOutline: async () => [{ title: "Results", dest: "sec3", items: [] }],
      getDestination: async () => [{ num: 7 }],
      getPageIndex: async () => 1,
    };
    await expect(extractPaper(doc)).resolves.toEqual({
      pages: ["page 1", "page 2"],
      outline: [{ title: "Results", page: 2 }],
    });
  });

  it("turns [p.N] citations into page links, ignoring pages that don't exist", () => {
    const out = linkifyPageRefs("- [p.3] 2 Methods —— 方法\n见 [p. 99] 和 [第5页]", 10);
    expect(out).toContain("[第 3 页](#zhijiao-page-3)");
    expect(out).toContain("[p. 99]");
    expect(out).toContain("[第 5 页](#zhijiao-page-5)");
    expect(pageFromHref("#zhijiao-page-3")).toBe(3);
    expect(pageFromHref("https://example.com")).toBeNull();
  });

  it("hashes text stably", () => {
    expect(hashText("abc")).toBe(hashText("abc"));
    expect(hashText("abc")).not.toBe(hashText("abd"));
  });

  it("keeps the gateway's guide prompt in sync with the desktop copy", () => {
    expect(CLOUD_GUIDE_PROMPT).toBe(GUIDE_SYSTEM_PROMPT);
  });
});
