// 论文导读卡: turn the open PDF into the text the guide request sends.
//
// We read the text straight from the pdf.js document the viewer already
// loaded (no second download, nothing leaves the browser except this text),
// mark where each page starts with <<第 N 页>> so the model can cite page
// numbers for the 章节导航 links, and keep the whole thing under a budget.

// Characters of paper text sent per guide request (~15–20k tokens). The
// gateway accepts up to 80k, leaving room for the header lines.
export const GUIDE_TEXT_BUDGET = 60_000;

export type PaperHeading = { title: string; page: number };

export type PaperExtract = {
  pages: string[]; // page text, index 0 = page 1
  outline: PaperHeading[]; // from the PDF's own bookmarks — reliable pages
};

export type GuideInput = {
  text: string;
  pageCount: number;
  truncated: boolean;
};

// Minimal slice of pdf.js's PDFDocumentProxy that we use. Typed locally
// because react-pdf-viewer re-exports only a narrow PdfJs type.
type TextItem = { str?: string; hasEOL?: boolean };
type OutlineNode = { title: string; dest: unknown; items?: OutlineNode[] };
export type PdfDocLike = {
  numPages: number;
  getPage(pageNumber: number): Promise<{ getTextContent(): Promise<{ items: TextItem[] }> }>;
  getOutline(): Promise<OutlineNode[] | null>;
  getDestination(id: string): Promise<unknown[] | null>;
  getPageIndex(ref: unknown): Promise<number>;
};

export async function extractPaper(doc: PdfDocLike, signal?: AbortSignal): Promise<PaperExtract> {
  const pages: string[] = [];
  for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
    signal?.throwIfAborted();
    const page = await doc.getPage(pageNumber);
    const content = await page.getTextContent();
    pages.push(joinTextItems(content.items));
  }
  return { pages, outline: await readOutline(doc) };
}

export function joinTextItems(items: TextItem[]): string {
  let out = "";
  for (const item of items) {
    if (typeof item.str !== "string") continue;
    out += item.str;
    if (item.hasEOL) out += "\n";
  }
  return out
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function readOutline(doc: PdfDocLike): Promise<PaperHeading[]> {
  try {
    const outline = await doc.getOutline();
    if (!outline) return [];
    const result: PaperHeading[] = [];
    const walk = async (nodes: OutlineNode[], depth: number) => {
      for (const node of nodes) {
        if (result.length >= 40) return;
        const page = await resolveDestPage(doc, node.dest);
        if (page != null && node.title.trim()) {
          result.push({ title: node.title.trim(), page });
        }
        if (depth < 1 && node.items?.length) await walk(node.items, depth + 1);
      }
    };
    await walk(outline, 0);
    return result;
  } catch {
    return [];
  }
}

async function resolveDestPage(doc: PdfDocLike, dest: unknown): Promise<number | null> {
  try {
    const explicit = typeof dest === "string" ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(explicit) || explicit.length === 0) return null;
    const ref = explicit[0];
    const index = typeof ref === "number" ? ref : await doc.getPageIndex(ref);
    return index + 1;
  } catch {
    return null;
  }
}

// Lines that look like section headings: "1 Introduction", "2.3 Prior
// specification", "Appendix A", "Abstract", "第3章 …", "三、…". Used only
// as hints for the model when the PDF has no bookmarks.
const NUMBERED_HEADING = /^(?:\d{1,2}(?:\.\d{1,2}){0,2}\.?|[IVX]{1,4}\.|Appendix\s+[A-Z0-9]+[.:]?|[A-Z]\.\d?)\s+[A-Z][^\n]{1,70}$/;
const NAMED_HEADING =
  /^(?:Abstract|Introduction|Background|Related Work|Methods?|Methodology|Materials and Methods|Results|Experiments?|Simulation Studies|Discussion|Conclusions?|Concluding Remarks|References|Bibliography|Acknowledge?ments?|Appendix|Supplementary Material)\s*$/i;
const CHINESE_HEADING = /^(?:第[一二三四五六七八九十\d]+[章节]|[一二三四五六七八九十]+、)\s*\S[^\n]{0,30}$/;

export function detectHeadings(pages: string[]): PaperHeading[] {
  const headings: PaperHeading[] = [];
  pages.forEach((text, index) => {
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (line.length < 3 || line.length > 80) continue;
      const isNumbered = NUMBERED_HEADING.test(line) && line.split(/\s+/).length <= 12 && !/[.,;:]$/.test(line);
      if (isNumbered || NAMED_HEADING.test(line) || CHINESE_HEADING.test(line)) {
        headings.push({ title: line, page: index + 1 });
      }
    }
  });
  return headings.slice(0, 60);
}

// Index of the page where the reference list starts, if it is in the back
// part of the paper — those pages are dropped (they cost tokens and add
// nothing to a guide). Appendices after the references go with them.
export function findReferencesStart(pages: string[]): number | null {
  for (let index = pages.length - 1; index >= Math.floor(pages.length * 0.5); index -= 1) {
    if (/^\s*(?:References|REFERENCES|Bibliography|参考文献)\s*$/m.test(pages[index])) {
      return index;
    }
  }
  return null;
}

// Fit pages into `budget` characters: short pages stay whole, the rest share
// what is left equally (water-filling), each cut at a line break.
export function fitPagesToBudget(pages: string[], budget: number): { pages: string[]; truncated: boolean } {
  const total = pages.reduce((sum, page) => sum + page.length, 0);
  if (total <= budget) return { pages, truncated: false };
  const order = pages.map((page, index) => ({ index, length: page.length })).sort((a, b) => a.length - b.length);
  const allowance = new Array<number>(pages.length).fill(0);
  let remaining = budget;
  order.forEach((entry, position) => {
    const share = Math.floor(remaining / (order.length - position));
    allowance[entry.index] = Math.min(entry.length, share);
    remaining -= allowance[entry.index];
  });
  return {
    pages: pages.map((page, index) => {
      if (page.length <= allowance[index]) return page;
      const cut = page.slice(0, allowance[index]);
      const lastBreak = cut.lastIndexOf("\n");
      return `${lastBreak > allowance[index] * 0.6 ? cut.slice(0, lastBreak) : cut}\n……（本页其余内容略）`;
    }),
    truncated: true,
  };
}

export function buildGuideInput(fileName: string, extract: PaperExtract, budget = GUIDE_TEXT_BUDGET): GuideInput {
  const referencesStart = findReferencesStart(extract.pages);
  const bodyPages = referencesStart == null ? extract.pages : extract.pages.slice(0, referencesStart + 1);
  const fitted = fitPagesToBudget(bodyPages, budget);

  const lines: string[] = [`文件名：${fileName}`, `共 ${extract.pages.length} 页`];
  if (extract.outline.length > 0) {
    lines.push("", "PDF 自带目录（页码可靠）：");
    extract.outline.forEach((entry) => lines.push(`- p.${entry.page} ${entry.title}`));
  } else {
    const headings = detectHeadings(bodyPages);
    if (headings.length > 0) {
      lines.push("", "疑似章节标题（程序自动识别，可能有误）：");
      headings.forEach((entry) => lines.push(`- p.${entry.page} ${entry.title}`));
    }
  }
  if (referencesStart != null && referencesStart + 1 < extract.pages.length) {
    lines.push("", `（第 ${referencesStart + 2} 页起为参考文献及之后的内容，已省略）`);
  }
  if (fitted.truncated) {
    lines.push("（论文较长，部分页面只保留了开头）");
  }
  lines.push("", "正文：");
  fitted.pages.forEach((page, index) => {
    lines.push(`<<第 ${index + 1} 页>>`, page);
  });
  return { text: lines.join("\n"), pageCount: extract.pages.length, truncated: fitted.truncated };
}

// Turn the model's "[p.12]" page citations into links the guide card renders
// as jump buttons. Pages outside the document are left as plain text.
export function linkifyPageRefs(markdown: string, pageCount: number): string {
  return markdown.replace(/\[(?:p\.?|P\.?|第)\s*(\d{1,4})\s*页?\]/g, (match, digits: string) => {
    const page = Number(digits);
    if (!Number.isInteger(page) || page < 1 || page > pageCount) return match;
    return `[第 ${page} 页](#zhijiao-page-${page})`;
  });
}

export function pageFromHref(href: string | undefined): number | null {
  const match = /^#zhijiao-page-(\d+)$/.exec(href ?? "");
  return match ? Number(match[1]) : null;
}

// Small, stable hash so a regenerated guide for the same paper text can be
// cached in localStorage under a short key.
export function hashText(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = (Math.imul(h2, 31) + code) | 0;
  }
  return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}${text.length.toString(36)}`;
}
