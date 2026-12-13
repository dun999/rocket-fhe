import { useId } from "react";

/**
 * Detailed card emblems: a riveted hex medallion with a tone-coloured metal rim and a dark face,
 * holding a shaded, outlined, multi-part illustration. Each instance gets its own gradient ids.
 */
export type CrestKind = "target" | "rocket" | "lock" | "eye" | "house" | "trophy" | "shield" | "book";
export type CrestTone = "gold" | "steel" | "violet" | "red";

const RIM: Record<CrestTone, [string, string, string]> = {
  gold: ["#fff3a8", "#ffd21a", "#a87400"],
  steel: ["#eef2f8", "#9aa6b8", "#4a5466"],
  violet: ["#d9ccff", "#8b6df0", "#3f2a9e"],
  red: ["#ffb0a8", "#ff4545", "#871616"],
};
const GLOW: Record<CrestTone, string> = { gold: "#ffd21a", steel: "#9cc4ff", violet: "#a78bfa", red: "#ff6b4a" };

const INK = "#10131b";
const OUT = { stroke: INK, strokeWidth: 1.3, strokeLinejoin: "round" as const, strokeLinecap: "round" as const };

/** A four-point sparkle. */
const spark = (x: number, y: number, r: number) =>
  `M${x} ${y - r}Q${x + r * 0.18} ${y - r * 0.18} ${x + r} ${y}Q${x + r * 0.18} ${y + r * 0.18} ${x} ${y + r}Q${x - r * 0.18} ${y + r * 0.18} ${x - r} ${y}Q${x - r * 0.18} ${y - r * 0.18} ${x} ${y - r}Z`;

function Art({ kind, u }: { kind: CrestKind; u: (n: string) => string }) {
  switch (kind) {
    case "target":
      return (
        <>
          <circle cx="30" cy="34" r="15.2" fill={u("red")} {...OUT} />
          <circle cx="30" cy="34" r="13.4" fill="none" stroke={u("gold")} strokeWidth="1.6" />
          <circle cx="30" cy="34" r="11.6" fill={u("white")} />
          <circle cx="30" cy="34" r="8.2" fill={u("red")} />
          <circle cx="30" cy="34" r="4.8" fill={u("white")} />
          <circle cx="30" cy="34" r="2.1" fill="#c62a1f" />
          <circle cx="30" cy="34" r="15.2" fill={u("ball")} />
          <path d="M17.6 27.5A13.6 13.6 0 0 1 26 20.9" fill="none" stroke="#fff" strokeOpacity=".55" strokeWidth="1.6" strokeLinecap="round" />
          {/* rocket buried nose-first in the bullseye */}
          <g transform="translate(38.6 25.4) rotate(135) scale(0.86)">
            <path d="M-11.5 -2.8L-14.6 -6.8L-6.5 -2.8ZM-11.5 2.8L-14.6 6.8L-6.5 2.8Z" fill={u("red")} {...OUT} />
            <rect x="-11.8" y="-2.9" width="16" height="5.8" rx="2.4" fill={u("white")} {...OUT} />
            <path d="M4 -2.9C8 -2.4 10.4 -1.2 11.6 0C10.4 1.2 8 2.4 4 2.9Z" fill={u("red")} {...OUT} />
            <rect x="-5.2" y="-2.9" width="1.6" height="5.8" fill="#e23b2e" />
            <circle cx="0.2" cy="0" r="1.35" fill={u("glass")} stroke={INK} strokeWidth=".8" />
            <path d="M-10.4 -1.6H2.6" stroke="#fff" strokeOpacity=".7" strokeWidth=".9" strokeLinecap="round" />
          </g>
          <path d={spark(22.5, 27, 3)} fill="#ffe27a" />
          <path d={spark(25.6, 43.2, 2.3)} fill="#ffe27a" />
          <path d={spark(37.6, 41.6, 1.8)} fill="#fff6d0" />
        </>
      );
    case "rocket":
      return (
        <>
          {/* smoke puffs trailing behind */}
          <circle cx="18.6" cy="46.2" r="3.6" fill={u("smoke")} {...OUT} />
          <circle cx="23.2" cy="47.8" r="2.7" fill={u("smoke")} {...OUT} />
          <circle cx="15.6" cy="41.8" r="2.4" fill={u("smoke")} {...OUT} />
          <g transform="translate(33.4 30.6) rotate(-45) scale(0.86)">
            {/* exhaust flame */}
            <path d="M-12 -3.6C-17 -3.6 -21.5 -1.8 -25 0C-21.5 1.8 -17 3.6 -12 3.6Z" fill={u("flame")} {...OUT} />
            <path d="M-12 -1.8C-15 -1.8 -17.5 -0.8 -19.5 0C-17.5 0.8 -15 1.8 -12 1.8Z" fill="#fff6c2" />
            {/* fins */}
            <path d="M-9 -4.6L-14.6 -11L-3.5 -4.6ZM-9 4.6L-14.6 11L-3.5 4.6Z" fill={u("red")} {...OUT} />
            <rect x="-12.6" y="-3.4" width="2.6" height="6.8" rx=".8" fill="#5b6475" {...OUT} />
            {/* body */}
            <rect x="-10.5" y="-4.8" width="21" height="9.6" rx="4" fill={u("white")} {...OUT} />
            <path d="M10 -4.7C15 -4 18.4 -2 19.6 0C18.4 2 15 4 10 4.7Z" fill={u("red")} {...OUT} />
            {/* three bands: three shots */}
            {[-8, -5.6, -3.2].map((x) => (
              <rect key={x} x={x} y="-4.8" width="1.3" height="9.6" fill="#e23b2e" />
            ))}
            <path d="M-8.5 -2.8H9.5" stroke="#fff" strokeOpacity=".85" strokeWidth="1.1" strokeLinecap="round" />
            {/* porthole */}
            <circle cx="3.6" cy="0" r="2.8" fill={u("steel")} {...OUT} />
            <circle cx="3.6" cy="0" r="1.75" fill={u("glass")} />
            <circle cx="3" cy="-0.7" r=".6" fill="#fff" />
          </g>
          <path d="M41.2 18.6l2.4-2.4M45.8 23l2.4-2.4" stroke="#fff" strokeOpacity=".7" strokeWidth="1.4" strokeLinecap="round" />
          <path d={spark(46.6, 36.4, 2.3)} fill="#ffe27a" />
        </>
      );
    case "lock":
      return (
        <>
          {/* the sealed bits floating around */}
          <g fill="#c9b8ff" fillOpacity=".55" fontFamily="ui-monospace, monospace" fontWeight="700" fontSize="5.6">
            <text x="12.5" y="23">10</text>
            <text x="43.5" y="22.5">01</text>
            <text x="13.5" y="47">1</text>
            <text x="47.5" y="46">0</text>
          </g>
          <path d="M23.6 31V25a8.4 8.4 0 0 1 16.8 0v6" fill="none" stroke={INK} strokeWidth="7.4" />
          <path d="M23.6 31V25a8.4 8.4 0 0 1 16.8 0v6" fill="none" stroke={u("steel")} strokeWidth="4.8" />
          <path d="M25 27.5V25a7 7 0 0 1 6-6.9" fill="none" stroke="#fff" strokeOpacity=".7" strokeWidth="1.1" strokeLinecap="round" />
          <rect x="17.5" y="29.5" width="29" height="22" rx="4.2" fill={u("violet")} {...OUT} />
          <rect x="20" y="31.6" width="24" height="3.4" rx="1.7" fill="#fff" fillOpacity=".28" />
          <path d="M17.5 46h29v1.3a4.2 4.2 0 0 1-4.2 4.2H21.7a4.2 4.2 0 0 1-4.2-4.2z" fill="#000" fillOpacity=".22" />
          {[
            [21, 33.4],
            [43, 33.4],
            [21, 47.6],
            [43, 47.6],
          ].map(([x, y]) => (
            <g key={`${x}-${y}`}>
              <circle cx={x} cy={y} r="1.25" fill={u("gold")} stroke={INK} strokeWidth=".7" />
            </g>
          ))}
          <circle cx="32" cy="40.2" r="5.6" fill={u("gold")} {...OUT} />
          <circle cx="32" cy="39" r="1.9" fill={INK} />
          <path d="M30.9 39.6h2.2l.7 4.2h-3.6z" fill={INK} />
          <path d="M28.6 37.6a4 4 0 0 1 3-2.4" fill="none" stroke="#fff" strokeOpacity=".75" strokeWidth="1" strokeLinecap="round" />
        </>
      );
    case "eye":
      return (
        <>
          {/* scope reticle */}
          <circle cx="32" cy="32" r="17.2" fill="none" stroke={INK} strokeWidth="4.4" />
          <circle cx="32" cy="32" r="17.2" fill="none" stroke={u("steel")} strokeWidth="2.4" />
          {[0, 90, 180, 270].map((a) => (
            <g key={a} transform={`rotate(${a} 32 32)`}>
              <path d="M32 12.4V17.6" stroke={INK} strokeWidth="3.8" strokeLinecap="round" />
              <path d="M32 12.6V17.4" stroke={u("gold")} strokeWidth="2" strokeLinecap="round" />
            </g>
          ))}
          {/* the eye */}
          <path d="M16.5 32C21 24.6 26.4 22.2 32 22.2S43 24.6 47.5 32C43 39.4 37.6 41.8 32 41.8S21 39.4 16.5 32Z" fill={u("white")} {...OUT} />
          <path d="M18.6 31C22.8 25.6 27.2 23.8 32 23.8S41.2 25.6 45.4 31C41 27.6 36.8 26.6 32 26.6S23 27.6 18.6 31Z" fill="#000" fillOpacity=".13" />
          <circle cx="32" cy="32" r="7.4" fill={u("glass")} {...OUT} />
          <circle cx="32" cy="32" r="7.4" fill="none" stroke="#7cc4ff" strokeOpacity=".6" strokeWidth=".8" strokeDasharray="1 1.6" />
          <circle cx="32" cy="32" r="3.3" fill={INK} />
          <circle cx="29.5" cy="29.4" r="1.7" fill="#fff" />
          <circle cx="34.6" cy="34.4" r=".75" fill="#fff" fillOpacity=".8" />
          <path d="M22.8 24.2l-1.6-2.6M27.4 22.6l-.8-2.9M32 22.2v-3M36.6 22.6l.8-2.9M41.2 24.2l1.6-2.6" stroke={INK} strokeWidth="1.5" strokeLinecap="round" />
        </>
      );
    case "house":
      return (
        <>
          {/* chimney smoke */}
          <circle cx="40.6" cy="16.4" r="2.3" fill={u("smoke")} {...OUT} />
          <circle cx="37.4" cy="13.4" r="2.6" fill={u("smoke")} {...OUT} />
          <rect x="38.4" y="19.5" width="5" height="9" fill="#8a3a2a" {...OUT} />
          <rect x="37.8" y="18.6" width="6.2" height="2.2" rx=".6" fill="#5c2a1f" {...OUT} />
          {/* timber chalet */}
          <rect x="19" y="33" width="26" height="17.5" fill={u("plaster")} {...OUT} />
          <path d="M19 40.2H45M25.2 33V50.5M38.8 33V50.5M19 33L25.2 40.2M45 33L38.8 40.2" stroke="#5c3a1f" strokeWidth="1.5" />
          <rect x="20.8" y="42.2" width="3.2" height="3.6" fill={u("window")} stroke={INK} strokeWidth=".8" />
          <rect x="40" y="42.2" width="3.2" height="3.6" fill={u("window")} stroke={INK} strokeWidth=".8" />
          <rect x="28.6" y="41.6" width="6.8" height="8.9" rx="1" fill={u("wood")} {...OUT} />
          <circle cx="33.8" cy="46.4" r=".7" fill={u("gold")} />
          <path d="M32 41.6v8.9" stroke="#000" strokeOpacity=".3" strokeWidth=".8" />
          {/* roof */}
          <path d="M14.5 35.2L32 19.6L49.5 35.2L46.8 37.2L32 24.2L17.2 37.2Z" fill={u("red")} {...OUT} />
          <path d="M20.5 32.2L32 22M26 31.2L32 25.8M38 31.2L32 25.8M43.5 32.2L32 22" stroke="#7a1712" strokeOpacity=".45" strokeWidth="1" />
          <path d="M16.6 34.6L32 21" stroke="#fff" strokeOpacity=".45" strokeWidth="1" strokeLinecap="round" />
          {/* fire on the roof */}
          <path d="M19.5 33.6C18.4 29.4 20.2 26.2 22.6 23C22.6 25.8 24.4 26.2 25 27.6C25.8 25.8 25.8 24 25.2 22.2C28.8 25 29.6 29.6 27.6 33.6Z" fill={u("flame")} {...OUT} />
          <path d="M21.8 33C21.4 31 22.2 29.4 23.4 28C23.6 29.4 24.6 29.8 25 30.6C25.6 29.6 25.6 28.6 25.4 27.8C27 29.4 27.2 31.4 26.2 33Z" fill="#fff6c2" />
          <circle cx="20" cy="21.5" r=".9" fill="#ffb02e" />
          <circle cx="27.8" cy="19" r=".7" fill="#ffd27a" />
          <circle cx="17.4" cy="26.4" r=".6" fill="#ff7a29" />
        </>
      );
    case "trophy":
      return (
        <>
          {/* handles */}
          <path d="M22 19.5h-4.6c-1.2 0-2 .9-2 2.2 0 4.4 3 7.4 7.2 8M42 19.5h4.6c1.2 0 2 .9 2 2.2 0 4.4-3 7.4-7.2 8" fill="none" stroke={INK} strokeWidth="4.6" strokeLinecap="round" />
          <path d="M22 19.5h-4.6c-1.2 0-2 .9-2 2.2 0 4.4 3 7.4 7.2 8M42 19.5h4.6c1.2 0 2 .9 2 2.2 0 4.4-3 7.4-7.2 8" fill="none" stroke={u("gold")} strokeWidth="2.6" strokeLinecap="round" />
          {/* cup */}
          <path d="M21.5 16.6H42.5V24.6C42.5 31.2 37.8 35.6 32 35.6S21.5 31.2 21.5 24.6Z" fill={u("gold")} {...OUT} />
          <rect x="20" y="14.2" width="24" height="3.6" rx="1.6" fill={u("gold")} {...OUT} />
          <path d="M24.2 19.4V24.6C24.2 28.6 26.4 31.6 29.4 32.8" fill="none" stroke="#fff" strokeOpacity=".7" strokeWidth="1.5" strokeLinecap="round" />
          <path d="M32 19.6l1.55 3.15 3.45.5-2.5 2.45.6 3.45L32 27.5l-3.1 1.65.6-3.45-2.5-2.45 3.45-.5z" fill="#fff6c2" stroke="#a87400" strokeWidth=".7" strokeLinejoin="round" />
          {/* stem + base */}
          <path d="M29.6 35.4h4.8l.8 4.6h-6.4z" fill={u("gold")} {...OUT} />
          <rect x="26.6" y="39.6" width="10.8" height="2.6" rx="1" fill={u("gold")} {...OUT} />
          <path d="M23.5 42.2H40.5L42.6 47.4H21.4Z" fill="#c58f00" {...OUT} />
          <rect x="19" y="47.2" width="26" height="4.4" rx="1.2" fill={u("wood")} {...OUT} />
          <rect x="28.4" y="48.4" width="7.2" height="2" rx=".5" fill={u("gold")} />
          {/* wax seal: the proof */}
          <path d="M40.4 47.6l-1.6 6 2.6-1.4 1.6 2.4 1-6.2zM46.6 47.6l1.6 6-2.6-1.4-1.6 2.4-1-6.2z" fill="#a81e1e" {...OUT} />
          <circle cx="43.5" cy="44.6" r="5.4" fill={u("red")} {...OUT} />
          <circle cx="43.5" cy="44.6" r="3.8" fill="none" stroke="#7a1712" strokeOpacity=".6" strokeWidth=".8" />
          <path d="M41.2 44.7l1.6 1.6 3-3.2" fill="none" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          <path d={spark(18.6, 23.4, 2.2)} fill="#fff6c2" />
        </>
      );
    case "shield":
      return (
        <>
          <path d="M32 12.4L47.6 18.2V30C47.6 40.4 40.8 47.6 32 51.6C23.2 47.6 16.4 40.4 16.4 30V18.2Z" fill={u("gold")} {...OUT} />
          <path d="M32 15.8L44.6 20.5V30C44.6 38.6 39.1 44.6 32 48.1C24.9 44.6 19.4 38.6 19.4 30V20.5Z" fill={u("navy")} />
          {/* encrypted circuitry */}
          <g stroke="#7dd3fc" strokeWidth="1.1" fill="none" strokeLinecap="round" strokeLinejoin="round" strokeOpacity=".9">
            <path d="M32 26V20.2M26.4 31.6H22.2V26.6M37.6 31.6H41.8V26.6M28 36.4L24.8 40.2M36 36.4L39.2 40.2M32 37.4V44.2" />
          </g>
          <g fill="#7dd3fc">
            {[
              [32, 19.6],
              [22.2, 26],
              [41.8, 26],
              [24.4, 40.8],
              [39.6, 40.8],
              [32, 44.8],
            ].map(([x, y]) => (
              <circle key={`${x}-${y}`} cx={x} cy={y} r="1.3" />
            ))}
          </g>
          <path d="M32 15.8L19.4 20.5V30C19.4 34 20.6 37.4 22.6 40.2" fill="none" stroke="#fff" strokeOpacity=".22" strokeWidth="1.4" />
          {/* keyhole core */}
          <circle cx="32" cy="31.6" r="6" fill={u("gold")} {...OUT} />
          <circle cx="32" cy="30.4" r="1.9" fill={INK} />
          <path d="M30.9 31h2.2l.7 4.2h-3.6z" fill={INK} />
          <path d="M28.6 29a4.2 4.2 0 0 1 3-2.8" fill="none" stroke="#fff" strokeOpacity=".75" strokeWidth="1" strokeLinecap="round" />
          <path d="M32 12.4L47.6 18.2" stroke="#fff" strokeOpacity=".6" strokeWidth="1" strokeLinecap="round" />
        </>
      );
    case "book":
      return (
        <>
          <path d="M12.6 20.6C19 18.4 25.6 18.8 32 22.4C38.4 18.8 45 18.4 51.4 20.6V47.8C45 45.6 38.4 46 32 49.6C25.6 46 19 45.6 12.6 47.8Z" fill="#9e1d15" {...OUT} />
          <path d="M14.6 19.4C20 17.6 26.4 18 31.4 21.2V46.4C26.4 43.4 20 43 14.6 44.8Z" fill={u("paper")} {...OUT} />
          <path d="M49.4 19.4C44 17.6 37.6 18 32.6 21.2V46.4C37.6 43.4 44 43 49.4 44.8Z" fill={u("paper")} {...OUT} />
          <path d="M18 24.6c3.4-.9 6.6-.6 9.8.8M18 28.6c3.4-.9 6.6-.6 9.8.8M18 32.6c3.4-.9 6.6-.6 9.8.8M18 36.6c2.2-.6 4.2-.5 6.2.2" stroke="#8b8f9c" strokeWidth="1.1" strokeLinecap="round" fill="none" />
          {/* a target diagram on the right-hand page */}
          <circle cx="41" cy="31" r="5.6" fill="none" stroke="#e23b2e" strokeWidth="1.3" />
          <circle cx="41" cy="31" r="2.8" fill="none" stroke="#e23b2e" strokeWidth="1.3" />
          <circle cx="41" cy="31" r=".9" fill="#e23b2e" />
          <path d="M36 39.6h10" stroke="#8b8f9c" strokeWidth="1.1" strokeLinecap="round" />
          {/* bookmark ribbon */}
          <path d="M44.6 18.2V27.4L46.6 25.6L48.6 27.4V18.6" fill={u("gold")} {...OUT} />
          <path d="M32 21.6V47.4" stroke={INK} strokeOpacity=".5" strokeWidth="1" />
        </>
      );
  }
}

export function Crest({ kind, tone = "gold", size = 64, className = "crest" }: { kind: CrestKind; tone?: CrestTone; size?: number; className?: string }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const u = (n: string) => `url(#${id}${n})`;
  const g = (n: string) => `${id}${n}`;
  const [hi, mid, lo] = RIM[tone];
  const lin = (name: string, stops: [number, string][], x2 = 0, y2 = 1) => (
    <linearGradient id={g(name)} x1="0" y1="0" x2={x2} y2={y2}>
      {stops.map(([o, c]) => (
        <stop key={o} offset={o} stopColor={c} />
      ))}
    </linearGradient>
  );
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        {lin("rim", [
          [0, hi],
          [0.45, mid],
          [1, lo],
        ])}
        {lin("face", [
          [0, "#2c3650"],
          [1, "#10141e"],
        ])}
        {lin("gold", [
          [0, "#fff1a6"],
          [0.45, "#ffd21a"],
          [1, "#c08600"],
        ])}
        {lin("red", [
          [0, "#ff8a7a"],
          [0.5, "#e23b2e"],
          [1, "#9e1d15"],
        ])}
        {lin("white", [
          [0, "#ffffff"],
          [1, "#cfd5e0"],
        ])}
        {lin("steel", [
          [0, "#f4f7fb"],
          [0.5, "#a5b0c2"],
          [1, "#5d6878"],
        ])}
        {lin("violet", [
          [0, "#c9b8ff"],
          [0.5, "#7c5cf0"],
          [1, "#4026a8"],
        ])}
        {lin("glass", [
          [0, "#d4efff"],
          [0.5, "#3b8bff"],
          [1, "#173f8f"],
        ])}
        {lin("smoke", [
          [0, "#eef0f3"],
          [1, "#9aa1ab"],
        ])}
        {lin("plaster", [
          [0, "#fbf1df"],
          [1, "#d6bf98"],
        ])}
        {lin("wood", [
          [0, "#a8693a"],
          [1, "#5e3419"],
        ])}
        {lin("window", [
          [0, "#fff3b0"],
          [1, "#ffb02e"],
        ])}
        {lin("navy", [
          [0, "#24314f"],
          [1, "#0d1220"],
        ])}
        {lin("paper", [
          [0, "#ffffff"],
          [1, "#e6e0d2"],
        ])}
        <radialGradient id={g("flame")} cx="0.5" cy="0.75" r="0.75">
          <stop offset="0" stopColor="#fff6c2" />
          <stop offset="0.45" stopColor="#ffb02e" />
          <stop offset="1" stopColor="#ff4a12" />
        </radialGradient>
        <radialGradient id={g("ball")} cx="0.38" cy="0.32" r="0.75">
          <stop offset="0.55" stopColor="#000" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity="0.32" />
        </radialGradient>
        <radialGradient id={g("glow")} cx="0.5" cy="0.45" r="0.5">
          <stop offset="0" stopColor={GLOW[tone]} stopOpacity="0.42" />
          <stop offset="1" stopColor={GLOW[tone]} stopOpacity="0" />
        </radialGradient>
      </defs>
      {/* medallion */}
      <path d="M32 1.5L58.5 16.8V47.2L32 62.5L5.5 47.2V16.8Z" fill={u("rim")} stroke={INK} strokeWidth="1.5" strokeLinejoin="round" />
      <path d="M32 1.5L58.5 16.8L53.4 19.7L32 7.4L10.6 19.7L5.5 16.8Z" fill="#fff" fillOpacity=".3" />
      <path d="M5.5 47.2L32 62.5L58.5 47.2L53.4 44.3L32 56.6L10.6 44.3Z" fill="#000" fillOpacity=".28" />
      <path d="M32 7.4L53.4 19.7V44.3L32 56.6L10.6 44.3V19.7Z" fill={u("face")} stroke={INK} strokeWidth="1.2" strokeLinejoin="round" />
      <path d="M32 9.6L51.4 20.8V43.2L32 54.4L12.6 43.2V20.8Z" fill={u("glow")} />
      <path d="M32 7.4L53.4 19.7V44.3L32 56.6L10.6 44.3V19.7Z" fill="none" stroke="#fff" strokeOpacity=".1" strokeWidth="1" transform="translate(0 1)" />
      {[
        [32, 4.4],
        [56, 18.2],
        [56, 45.8],
        [32, 59.6],
        [8, 45.8],
        [8, 18.2],
      ].map(([x, y]) => (
        <g key={`${x}-${y}`}>
          <circle cx={x} cy={y} r="1.35" fill="#000" fillOpacity=".45" />
          <circle cx={x - 0.35} cy={y - 0.35} r=".55" fill="#fff" fillOpacity=".7" />
        </g>
      ))}
      <Art kind={kind} u={u} />
    </svg>
  );
}
