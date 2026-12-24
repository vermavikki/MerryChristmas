"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { codeToTokens, type ThemedToken } from "shiki";

interface CharCell {
  ch: string;
  color: string;
  italic: boolean;
  bold: boolean;
}

interface TokenRun {
  text: string;
  color: string;
  italic: boolean;
  bold: boolean;
}

interface PrecomputedCode {
  lines: CharCell[][];
  lineStarts: number[];
  totalChars: number;
}

type DockTab = "PROBLEMS" | "TERMINAL" | "DEBUG CONSOLE";

const CODE_SNIPPET = `import AsciiRenderer from "@/components/AsciiRenderer";
import CodeTyper from "@/components/CodeTyper";

export default function HomePage() {
  return (
    <main className="flex h-dvh w-full items-center justify-center overflow-hidden bg-[#050514]">
      <div className="flex h-dvh w-full max-w-[560px] flex-col overflow-hidden bg-[#050514]">
        <section className="relative h-[58%] min-h-0 w-full">
          <AsciiRenderer
            src="/Korean/myf2.mp4"
            cols={110}
            fontSize={11}
            ramp=" .:-=+*#%@"
            bg="#050514"
            ink="#f0dccd"
            introSeconds={5.0}
          />
        </section>

        <section className="h-[42%] min-h-0 w-full border-t border-white/10">
          <CodeTyper />
        </section>
      </div>
    </main>
  );
}`;

function buildPlainCodeModel(source: string): PrecomputedCode {
  const rawLines = source.split("\n");
  const lines: CharCell[][] = [];
  const lineStarts: number[] = [];
  let offset = 0;

  for (let i = 0; i < rawLines.length; i++) {
    lineStarts.push(offset);
    const chars = Array.from(rawLines[i]).map((ch) => ({
      ch,
      color: "#d4d4d4",
      italic: false,
      bold: false,
    }));
    lines.push(chars);
    offset += chars.length + (i < rawLines.length - 1 ? 1 : 0);
  }

  return { lines, lineStarts, totalChars: offset };
}

function buildShikiCodeModel(
  tokenLines: ThemedToken[][],
  defaultFg = "#d4d4d4"
): PrecomputedCode {
  const lines: CharCell[][] = [];
  const lineStarts: number[] = [];
  let offset = 0;

  for (let i = 0; i < tokenLines.length; i++) {
    lineStarts.push(offset);
    const lineCells: CharCell[] = [];
    for (const token of tokenLines[i]) {
      const color = token.color ?? defaultFg;
      const styleBits = token.fontStyle ?? 0;
      const italic = (styleBits & 1) !== 0;
      const bold = (styleBits & 2) !== 0;
      for (const ch of token.content) {
        lineCells.push({ ch, color, italic, bold });
      }
    }
    lines.push(lineCells);
    offset += lineCells.length + (i < tokenLines.length - 1 ? 1 : 0);
  }

  return { lines, lineStarts, totalChars: offset };
}

function coalesceVisibleRuns(cells: CharCell[], count: number): TokenRun[] {
  const limit = Math.min(count, cells.length);
  if (limit <= 0) return [];

  const runs: TokenRun[] = [];
  let current: TokenRun = {
    text: cells[0].ch,
    color: cells[0].color,
    italic: cells[0].italic,
    bold: cells[0].bold,
  };

  for (let i = 1; i < limit; i++) {
    const cell = cells[i];
    if (
      cell.color === current.color &&
      cell.italic === current.italic &&
      cell.bold === current.bold
    ) {
      current.text += cell.ch;
    } else {
      runs.push(current);
      current = {
        text: cell.ch,
        color: cell.color,
        italic: cell.italic,
        bold: cell.bold,
      };
    }
  }
  runs.push(current);
  return runs;
}

export default function CodeTyper() {
  const fallbackModel = useMemo(() => buildPlainCodeModel(CODE_SNIPPET), []);
  const [shikiModel, setShikiModel] = useState<PrecomputedCode | null>(null);
  const codeModel = shikiModel ?? fallbackModel;

  const [typedCount, setTypedCount] = useState(0);
  const [runId, setRunId] = useState(0);
  const [activeDockTab, setActiveDockTab] = useState<DockTab>("TERMINAL");

  const editorScrollRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLSpanElement>(null);

  // Precompute Shiki dark-plus character tokens once on mount.
  useEffect(() => {
    let cancelled = false;
    void codeToTokens(CODE_SNIPPET, {
      lang: "tsx",
      theme: "dark-plus",
    }).then((result) => {
      if (!cancelled) {
        setShikiModel(buildShikiCodeModel(result.tokens, result.fg ?? "#d4d4d4"));
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Smooth character-by-character auto-typing loop.
  useEffect(() => {
    const total = fallbackModel.totalChars;
    let index = 0;
    let timerId: number | null = null;
    let cancelled = false;

    const tick = () => {
      if (cancelled) return;
      index += 1;
      setTypedCount(index);

      if (index < total) {
        const ch = CODE_SNIPPET[index - 1];
        const delay = ch === "\n" ? 45 : ch === " " ? 14 : 22;
        timerId = window.setTimeout(tick, delay);
      }
    };

    timerId = window.setTimeout(tick, 180);

    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [fallbackModel.totalChars, runId]);

  // Keep active typed line scrolled cleanly into view.
  useEffect(() => {
    const container = editorScrollRef.current;
    const cursor = cursorRef.current;
    if (!container || !cursor) return;

    const cRect = container.getBoundingClientRect();
    const curRect = cursor.getBoundingClientRect();
    if (curRect.bottom > cRect.bottom - 14) {
      container.scrollTop += curRect.bottom - (cRect.bottom - 14);
    } else if (curRect.top < cRect.top + 8) {
      container.scrollTop -= cRect.top + 8 - curRect.top;
    }
  }, [typedCount]);

  const handleReplay = useCallback(() => {
    setTypedCount(0);
    if (editorScrollRef.current) {
      editorScrollRef.current.scrollTop = 0;
    }
    setRunId((n) => n + 1);
  }, []);

  const isComplete = typedCount >= codeModel.totalChars;

  // Determine the current active line index for line-highlight and cursor placement.
  let activeLineIdx = 0;
  for (let i = 0; i < codeModel.lineStarts.length; i++) {
    if (codeModel.lineStarts[i] <= typedCount) {
      activeLineIdx = i;
    } else {
      break;
    }
  }

  const visibleLineCount = activeLineIdx + 1;
  const activeCol = Math.max(
    1,
    typedCount - codeModel.lineStarts[activeLineIdx] + 1
  );

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#1e1e1e] font-sans text-[#cccccc] select-none">
      {/* macOS VS Code Window Chrome */}
      <div className="flex h-7 shrink-0 items-center justify-between border-b border-[#252526] bg-[#323233] px-3">
        <div className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-[#ff5f56]" />
          <span className="h-2.5 w-2.5 rounded-full bg-[#ffbd2e]" />
          <span className="h-2.5 w-2.5 rounded-full bg-[#27c93f]" />
        </div>

        <span className="truncate px-2 text-[11px] font-medium tracking-tight text-[#cccccc]/90">
          app/page.tsx — Next.js (App Router)
        </span>

        <button
          type="button"
          onClick={handleReplay}
          title="Replay typing animation"
          className="flex items-center gap-1 rounded bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-[#cccccc]/80 transition hover:bg-white/15 hover:text-white"
        >
          <svg
            viewBox="0 0 16 16"
            className="h-2.5 w-2.5 fill-none stroke-current"
            strokeWidth="1.6"
          >
            <path d="M2.75 7.5a5.25 5.25 0 1 1 1.54 3.71" />
            <path d="M2.75 3.75v3.75h3.75" />
          </svg>
          <span>{isComplete ? "Replay" : "Typing"}</span>
        </button>
      </div>

      {/* Main Workspace Area: Explorer Sidebar + Editor + Terminal Dock */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Compact Left Explorer Sidebar */}
        <aside className="hidden w-[152px] shrink-0 flex-col border-r border-[#2b2b2b] bg-[#252526] text-[11px] sm:flex">
          <div className="px-3 py-1.5 text-[9px] font-semibold tracking-wider text-[#bbbbbb]/80">
            EXPLORER
          </div>
          <div className="flex items-center gap-1 px-2 py-0.5 text-[10px] font-bold tracking-wide text-[#cccccc]">
            <span className="text-[9px] text-[#8f8f8f]">▾</span>
            <span className="truncate">MERRYCHRISTMAS</span>
          </div>

          <div className="mt-0.5 flex flex-col space-y-px font-sans text-[11px]">
            <div className="flex items-center gap-1.5 px-3 py-0.5 text-[#cccccc]/85">
              <span className="text-[9px] text-[#8f8f8f]">▾</span>
              <span className="text-[#dcb67a]">app</span>
            </div>
            <div className="flex items-center gap-1.5 bg-[#37373d] py-0.5 pr-2 pl-7 text-white">
              <span className="font-mono text-[9px] font-bold text-[#3178c6]">
                TS
              </span>
              <span className="truncate">page.tsx</span>
            </div>

            <div className="flex items-center gap-1.5 px-3 py-0.5 text-[#cccccc]/85">
              <span className="text-[9px] text-[#8f8f8f]">▾</span>
              <span className="text-[#dcb67a]">components</span>
            </div>
            <div className="flex items-center gap-1.5 py-0.5 pr-2 pl-7 text-[#cccccc]/80">
              <span className="font-mono text-[9px] font-bold text-[#3178c6]">
                TS
              </span>
              <span className="truncate">AsciiRenderer.tsx</span>
            </div>
            <div className="flex items-center gap-1.5 py-0.5 pr-2 pl-7 text-[#cccccc]/80">
              <span className="font-mono text-[9px] font-bold text-[#3178c6]">
                TS
              </span>
              <span className="truncate">CodeTyper.tsx</span>
            </div>

            <div className="flex items-center gap-1.5 px-3 py-0.5 text-[#cccccc]/85">
              <span className="text-[9px] text-[#8f8f8f]">▾</span>
              <span className="text-[#dcb67a]">public/Korean</span>
            </div>
            <div className="flex items-center gap-1.5 py-0.5 pr-2 pl-7 text-[#cccccc]/75">
              <span className="font-mono text-[9px] text-[#c586c0]">▶</span>
              <span className="truncate">myf2.mp4</span>
            </div>
          </div>
        </aside>

        {/* Right Column: Editor Tabs + Code Canvas + Bottom Terminal Dock */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[#1e1e1e]">
          {/* Tab Strip */}
          <div className="flex h-7 shrink-0 items-center justify-between border-b border-[#252526] bg-[#252526]">
            <div className="flex h-full items-center gap-1.5 border-t border-t-[#007acc] border-r border-r-[#252526] bg-[#1e1e1e] px-3 text-[11px] text-white">
              <span className="font-mono text-[9px] font-bold text-[#3178c6]">
                TS
              </span>
              <span>app/page.tsx</span>
              <span className="ml-1 text-[10px] text-[#858585]">×</span>
            </div>

            <div className="pr-2.5 font-mono text-[10px] text-[#858585]">
              Ln {activeLineIdx + 1}, Col {activeCol}
            </div>
          </div>

          {/* Code Editor Area */}
          <div
            ref={editorScrollRef}
            className="vscode-scrollbar min-h-0 flex-1 overflow-auto px-2 py-2 font-mono text-[11px] leading-[1.45]"
          >
            <div className="min-w-fit">
              {codeModel.lines.slice(0, visibleLineCount).map((lineCells, lineIdx) => {
                const lineStart = codeModel.lineStarts[lineIdx];
                const visibleInLine = Math.max(0, typedCount - lineStart);
                const runs = coalesceVisibleRuns(lineCells, visibleInLine);
                const isActiveLine = lineIdx === activeLineIdx;

                return (
                  <div
                    key={lineIdx}
                    className={`flex items-start whitespace-pre ${
                      isActiveLine ? "bg-white/[0.04]" : ""
                    }`}
                  >
                    <span
                      className={`mr-3 inline-block w-6 shrink-0 text-right select-none ${
                        isActiveLine ? "text-[#c6c6c6]" : "text-[#858585]"
                      }`}
                    >
                      {lineIdx + 1}
                    </span>

                    <span className="min-w-0 flex-1">
                      {runs.map((run, rIdx) => (
                        <span
                          key={rIdx}
                          style={{
                            color: run.color,
                            fontStyle: run.italic ? "italic" : "normal",
                            fontWeight: run.bold ? 600 : 400,
                          }}
                        >
                          {run.text}
                        </span>
                      ))}
                      {isActiveLine && (
                        <span
                          ref={cursorRef}
                          className="vscode-cursor-blink inline-block h-[13px] w-[1.5px] translate-y-[2px] bg-[#aeafad]"
                        />
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Compact Bottom Terminal Dock */}
          <div className="flex h-[56px] shrink-0 flex-col border-t border-[#3c3c3c]/70 bg-[#1e1e1e]">
            <div className="flex h-6 shrink-0 items-center gap-4 px-3 text-[10px] tracking-wide">
              {(["PROBLEMS", "TERMINAL", "DEBUG CONSOLE"] as const).map(
                (tab) => {
                  const active = activeDockTab === tab;
                  return (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setActiveDockTab(tab)}
                      className={`h-full border-b transition ${
                        active
                          ? "border-[#007acc] text-white"
                          : "border-transparent text-[#858585] hover:text-[#cccccc]"
                      }`}
                    >
                      {tab}
                    </button>
                  );
                }
              )}
            </div>

            <div className="flex min-h-0 flex-1 items-center overflow-hidden px-3 font-mono text-[10px] whitespace-nowrap">
              {activeDockTab === "TERMINAL" && (
                <div className="truncate text-[#cccccc]">
                  <span className="text-[#4ec9b0]">ready</span>
                  <span className="text-[#cccccc]">
                    {" "}
                    - started server on 0.0.0.0:3000, url:{" "}
                  </span>
                  <span className="text-[#4fc1ff] underline decoration-[#4fc1ff]/40">
                    http://localhost:3000
                  </span>
                </div>
              )}
              {activeDockTab === "PROBLEMS" && (
                <div className="truncate text-[#858585]">
                  No problems have been detected in the workspace.
                </div>
              )}
              {activeDockTab === "DEBUG CONSOLE" && (
                <div className="truncate text-[#858585]">
                  Next.js App Router DevTools attached (TypeScript + Turbopack).
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
