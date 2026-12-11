// Per-tab handles to the live pdf.js document and the viewer's page jump,
// filled in by PdfPane's viewer plugin. App reads them when the user asks
// for a 论文导读卡 (to extract text) or clicks a 章节导航 link (to jump).
// Kept outside React state: these are imperative handles, not render data.
import type { PdfDocLike } from "./paperText";

type PaperHandle = {
  doc?: PdfDocLike;
  jumpToPage?: (pageIndex: number) => Promise<void> | void;
};

const handles = new Map<string, PaperHandle>();

export function registerPaperDoc(tabId: string, doc: PdfDocLike) {
  handles.set(tabId, { ...handles.get(tabId), doc });
}

export function registerPaperJump(tabId: string, jumpToPage: PaperHandle["jumpToPage"]) {
  handles.set(tabId, { ...handles.get(tabId), jumpToPage });
}

export function forgetPaper(tabId: string) {
  handles.delete(tabId);
}

export function getPaperDoc(tabId: string): PdfDocLike | undefined {
  return handles.get(tabId)?.doc;
}

export function jumpToPaperPage(tabId: string, pageIndex: number): boolean {
  const jump = handles.get(tabId)?.jumpToPage;
  if (!jump) return false;
  void jump(pageIndex);
  return true;
}
