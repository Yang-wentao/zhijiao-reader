import { useEffect, useRef, useState } from "react";
import type { SearchPlugin } from "@react-pdf-viewer/search";

type PdfSearchProps = {
  plugin: Pick<SearchPlugin, "highlight" | "jumpToMatch" | "clearHighlights">;
  onClose: () => void;
};

// Keep the search UI independent of the plugin's English, portalled popover.
// The plugin highlights and jumps to the first result of a new search.
export function PdfSearch({ plugin, onClose }: PdfSearchProps) {
  const [query, setQuery] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWords, setWholeWords] = useState(false);
  const [results, setResults] = useState<{ current: number; total: number } | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  // The plugin returns new method objects on each render over the same store.
  const clear = useRef(plugin.clearHighlights);
  useEffect(() => {
    input.current?.focus({ preventScroll: true });
    return () => {
      request.current++;
      clear.current();
    };
  }, []);

  function reset() {
    request.current++;
    setResults(null);
    setFailed(false);
    setPending(false);
    plugin.clearHighlights();
  }

  async function find(direction: 1 | -1) {
    const keyword = query.trim();
    if (!keyword || pending) return;
    if (results && results.total > 0) {
      const { current, total } = results;
      const next = (current - 1 + direction + total) % total + 1;
      plugin.jumpToMatch(next);
      setResults({ current: next, total });
      return;
    }
    const id = ++request.current;
    setPending(true);
    setFailed(false);
    try {
      const matches = await plugin.highlight({ keyword, matchCase, wholeWords });
      if (id !== request.current) return;
      setResults({ current: matches.length ? 1 : 0, total: matches.length });
    } catch {
      if (id === request.current) setFailed(true);
    } finally {
      if (id === request.current) setPending(false);
    }
  }

  return (
    <section className="pdf-search" aria-label="搜索 PDF" role="search">
      <div className="pdf-search-row">
        <input
          ref={input}
          className="pdf-search-input"
          aria-label="输入关键词并回车搜索"
          placeholder="输入关键词并回车搜索"
          value={query}
          onChange={(event) => { setQuery(event.target.value); reset(); }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            event.preventDefault();
            void find(event.shiftKey ? -1 : 1);
          }}
        />
        <button type="button" onClick={onClose}>关闭</button>
      </div>
      <div className="pdf-search-row">
        <label><input type="checkbox" checked={matchCase} onChange={(event) => {
          setMatchCase(event.target.checked);
          reset();
        }} />区分大小写</label>
        <label><input type="checkbox" checked={wholeWords} onChange={(event) => {
          setWholeWords(event.target.checked);
          reset();
        }} />全词匹配</label>
      </div>
      <div className="pdf-search-row">
        <span role="status">
          {pending ? "查找中…" : failed ? "搜索失败，请重试" : !results ? "" :
            results.total ? results.current + " / " + results.total : "未找到匹配项"}
        </span>
        <button type="button" disabled={!results?.total} onClick={() => void find(-1)}>上一个</button>
        <button type="button" disabled={!query.trim() || pending} onClick={() => void find(1)}>下一个</button>
      </div>
    </section>
  );
}
