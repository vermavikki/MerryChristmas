import AsciiRenderer from "@/components/AsciiRenderer";

export default function HomePage() {
  return (
    <main className="flex h-dvh w-full items-center justify-center overflow-hidden bg-[#050514] bg-[radial-gradient(ellipse_at_top,_rgba(240,220,205,0.08),_#050514_68%)] sm:p-3">
      <div className="flex h-dvh w-full max-w-[560px] flex-col overflow-hidden bg-[#050514] sm:h-[calc(100dvh-1.5rem)] sm:max-h-[920px] sm:rounded-2xl sm:border sm:border-white/10 sm:shadow-[0_24px_80px_rgba(0,0,0,0.85)]">
        <header className="flex h-10 shrink-0 items-center justify-between border-b border-white/[0.08] bg-[#08081a]/90 px-3.5 backdrop-blur-md">
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-gradient-to-tr from-rose-400 via-amber-300 to-cyan-400 shadow-[0_0_8px_rgba(240,220,205,0.5)]" />
            <span className="font-mono text-[11px] font-medium tracking-[0.14em] text-[#f0dccd]/90">
              LIVE ASCII PLAYER
            </span>
          </div>
          <span className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] text-[#f0dccd]/65">
            RGB + MONO
          </span>
        </header>

        <section className="relative min-h-0 w-full flex-1">
          <AsciiRenderer
            src="/Korean/wganda.mp4"
            cols={110}
            fontSize={11}
            ramp=" .:-=+*#%@"
            bg="#050514"
            ink="#f0dccd"
            introSeconds={5.0}
            color
          />
        </section>
      </div>
    </main>
  );
}
