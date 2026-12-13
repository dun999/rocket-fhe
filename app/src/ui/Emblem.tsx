/** Small game emblems (burned into wooden card headers, and used in the navbar). */
const P: Record<string, React.ReactNode> = {
  rocket: (
    <>
      <path d="M14.5 3.5c3-1 5.4-.9 6 0 .9.6 1 3-.0 6L13 17l-6-6z" />
      <path d="M7 11l-3.2.6L2 14l4 .3M13 17l-.6 3.2L10 22l-.3-4" />
      <path d="M6.5 15.5C5 16.2 4 18 4 20c2 0 3.8-1 4.5-2.5z" opacity=".75" />
      <circle cx="15.6" cy="8.4" r="1.7" fill="#000" fillOpacity=".35" />
    </>
  ),
  tank: (
    <>
      <path d="M3 15.5h18l-1.6 4.2H4.6z" />
      <path d="M5 15.5l1.4-3.4h11.2l1.4 3.4z" />
      <path d="M8.2 12.1l1-3h5.4l1 3z" />
      <path d="M14 9.8l7.4-2.3.4 1.2-7.3 2.4z" />
      <circle cx="7" cy="17.6" r="1" fill="#000" fillOpacity=".35" />
      <circle cx="12" cy="17.6" r="1" fill="#000" fillOpacity=".35" />
      <circle cx="17" cy="17.6" r="1" fill="#000" fillOpacity=".35" />
    </>
  ),
  bot: (
    <>
      <path d="M11 2h2v3h-2z" />
      <circle cx="12" cy="2.4" r="1.6" />
      <path d="M5 7.5A2.5 2.5 0 0 1 7.5 5h9A2.5 2.5 0 0 1 19 7.5v8a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 5 15.5z" />
      <path d="M2.5 10h2v4h-2zM19.5 10h2v4h-2zM8 18.5h8l1 3.5H7z" />
      <circle cx="9.2" cy="10.6" r="1.7" fill="#000" fillOpacity=".45" />
      <circle cx="14.8" cy="10.6" r="1.7" fill="#000" fillOpacity=".45" />
      <path d="M9 14.2h6v1.4H9z" fill="#000" fillOpacity=".35" />
    </>
  ),
  target: (
    <>
      <path d="M12 2.5a9.5 9.5 0 1 1 0 19 9.5 9.5 0 0 1 0-19zm0 3a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13z" fillRule="evenodd" />
      <circle cx="12" cy="12" r="3.2" />
    </>
  ),
  trophy: (
    <>
      <path d="M7 3h10v5a5 5 0 0 1-10 0z" />
      <path d="M7 5H3.5v1.5A3.5 3.5 0 0 0 7 10M17 5h3.5v1.5A3.5 3.5 0 0 1 17 10" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <path d="M10.6 12.6h2.8l.6 4h-4zM7.5 17.6h9l.7 3.4H6.8z" />
    </>
  ),
  scroll: (
    <>
      <path d="M6 4h11a2.5 2.5 0 0 1 2.5 2.5V8H17v10.5A2.5 2.5 0 0 1 14.5 21h-9A2.5 2.5 0 0 1 3 18.5V17h3z" />
      <path d="M8.5 8.5h6M8.5 11.5h6M8.5 14.5h4" stroke="#000" strokeOpacity=".35" strokeWidth="1.4" />
    </>
  ),
  lock: (
    <>
      <path d="M7.5 10V7.5a4.5 4.5 0 0 1 9 0V10" fill="none" stroke="currentColor" strokeWidth="2.4" />
      <rect x="4.5" y="10" width="15" height="11" rx="2.2" />
      <path d="M12 13.5v3.5" stroke="#000" strokeOpacity=".4" strokeWidth="2" strokeLinecap="round" />
    </>
  ),
  boom: <path d="M12 1.5l2.2 5.6 5.6-2.5-2.5 5.6 5.2 2.2-5.6 2.2 2.6 5.6-5.6-2.5L12 22.5l-2.2-5.8-5.6 2.5 2.5-5.6L1.5 11.4l5.2-2.2-2.5-5.6 5.6 2.5z" />,
  book: (
    <>
      <path d="M3 5.5C5.5 4.3 8.5 4.3 11.2 5.8V20c-2.7-1.5-5.7-1.5-8.2-.3z" />
      <path d="M21 5.5c-2.5-1.2-5.5-1.2-8.2.3V20c2.7-1.5 5.7-1.5 8.2-.3z" />
    </>
  ),
  flag: (
    <>
      <path d="M5 2.5h2v19H5z" />
      <path d="M7 3.5h11.5l-2.6 4 2.6 4H7z" />
    </>
  ),
  coin: (
    <>
      <circle cx="12" cy="12" r="9.5" />
      <path d="M12 6.5v11M9.2 9.2c0-1.2 1.3-1.9 2.8-1.9s2.8.7 2.8 1.9-1.3 1.7-2.8 2-2.8.9-2.8 2.1 1.3 2 2.8 2 2.8-.8 2.8-2" fill="none" stroke="#000" strokeOpacity=".4" strokeWidth="1.5" />
    </>
  ),
  house: (
    <>
      <path d="M2.5 11.5L12 3.5l9.5 8-1.3 1.4L12 6.2l-8.2 6.7z" />
      <path d="M5.5 12l6.5-5.3 6.5 5.3V21h-4.5v-5h-4v5H5.5z" />
    </>
  ),
  eye: (
    <>
      <path d="M1.5 12S5.5 5 12 5s10.5 7 10.5 7-4 7-10.5 7S1.5 12 1.5 12z" />
      <circle cx="12" cy="12" r="3.4" fill="#000" fillOpacity=".4" />
    </>
  ),
};

export type EmblemKind = keyof typeof P;

export function Emblem({ kind, size = 18, className = "emblem" }: { kind: EmblemKind; size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      {P[kind]}
    </svg>
  );
}
