import { useEffect, useState } from "react";
import { useGame } from "../state/store";

/**
 * Title-screen backdrop: the pre-rendered cinematic loop (day and night cuts, crossfaded with the
 * day/night switch). Until a video is actually playing, the live 3D scene behind shows instead;
 * while one is, the 3D canvas stops rendering to save the GPU.
 */
const BASE = `${import.meta.env.BASE_URL}media/attract`;
type Cut = "day" | "night";

async function hasVideo(url: string) {
  try {
    const r = await fetch(url, { method: "HEAD" });
    // the dev server answers unknown paths with index.html, so check the type too
    return r.ok && (r.headers.get("content-type") ?? "").startsWith("video/");
  } catch {
    return false;
  }
}

export function AttractBackground() {
  const screen = useGame((s) => s.screen);
  const page = useGame((s) => s.page);
  const night = useGame((s) => s.night);
  const [cuts, setCuts] = useState<Partial<Record<Cut, boolean>>>({});
  const [playing, setPlaying] = useState<Partial<Record<Cut, boolean>>>({});

  useEffect(() => {
    let alive = true;
    (["day", "night"] as Cut[]).forEach((c) => hasVideo(`${BASE}-${c}.mp4`).then((ok) => alive && setCuts((s) => ({ ...s, [c]: ok }))));
    return () => {
      alive = false;
    };
  }, []);

  const show = screen === "lobby";
  // prefer the cut that matches the time of day; fall back to whichever exists
  const want: Cut | undefined = night ? (cuts.night ? "night" : cuts.day ? "day" : undefined) : cuts.day ? "day" : cuts.night ? "night" : undefined;
  const covering = show && !!want && !!playing[want];

  useEffect(() => {
    useGame.setState({ attract: covering });
  }, [covering]);

  if (!want) return null;
  return (
    <div className={`attract ${show ? "" : "hidden"} ${page === "play" ? "" : "dim"}`} aria-hidden="true">
      {(["day", "night"] as Cut[])
        .filter((c) => cuts[c])
        .map((c) => (
          <video
            key={c}
            className={c === want && playing[c] ? "on" : ""}
            src={`${BASE}-${c}.mp4`}
            muted
            loop
            playsInline
            // only the cut on screen downloads and decodes; the other loads when day/night flips
            preload={c === want ? "auto" : "none"}
            onPlaying={() => setPlaying((s) => ({ ...s, [c]: true }))}
            ref={(v) => {
              if (!v) return;
              if (show && c === want) {
                if (v.paused) void v.play().catch(() => {});
              } else if (!v.paused) v.pause();
            }}
          />
        ))}
    </div>
  );
}
