// Per-tab handles to the live pdf.js document and the viewer's page jump,
// filled in by PdfPane's viewer plugin. App reads them when the user asks
// for a 论文导读卡 (to extract text) or clicks a 章节导航 link (to jump).
// Kept outside React state: these are imperative handles, not render data.
import type { PdfDocLike } from "./paperText";

type PaperHandle = {
  doc?: PdfDocLike;
  onReady?: (doc: PdfDocLike) => void;
  jumpToPage?: (pageIndex: number) => Promise<void> | void;
};

const handles = new Map<string, PaperHandle>();

export function registerPaperDoc(tabId: string, doc: PdfDocLike) {
  const handle = handles.get(tabId);
  handles.set(tabId, { ...handle, doc });
  handle?.onReady?.(doc);
}

export function registerPaperJump(tabId: string, jumpToPage: PaperHandle["jumpToPage"]) {
  handles.set(tabId, { ...handles.get(tabId), jumpToPage });
}

export function forgetPaper(tabId: string) {
  handles.delete(tabId);
}

// A tab owns at most one guide request. Resolve it from pdf.js, including
// when the request was made before the viewer installed its plug-in.
export function waitForPaperDoc(tabId: string, signal: AbortSignal): Promise<PdfDocLike> {
  signal.throwIfAborted();
  const handle = handles.get(tabId);
  if (handle?.doc) return Promise.resolve(handle.doc);
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error("PDF 加载超时，请在文档打开后重新生成导读。"));
    }, 45000);
    function cleanup() {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      const current = handles.get(tabId);
      if (current?.onReady === ready) delete current.onReady;
    }
    function ready(doc: PdfDocLike) {
      cleanup();
      resolve(doc);
    }
    function cancel() {
      cleanup();
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
    handles.set(tabId, { ...handle, onReady: ready });
  });
}

export function jumpToPaperPage(tabId: string, pageIndex: number): boolean {
  const jump = handles.get(tabId)?.jumpToPage;
  if (!jump) return false;
  void jump(pageIndex);
  return true;
}
