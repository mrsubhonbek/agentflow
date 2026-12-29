const paths = {
  bell: 'M6 9a6 6 0 0 1 12 0c0 5 2 6 2 8H4c0-2 2-3 2-8M10 20a2.5 2.5 0 0 0 4 0M12 2v1',
  failed: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M9 9l6 6m0-6-6 6',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  marketing: 'M4 8h4l12-5v16L8 14H4a2 2 0 0 1-2-2v-2a2 2 0 0 1 2-2Zm4 0v6l2 7H6l-2-7',
  business: 'M3 7h18v13H3zM8 7V4h8v3M3 11l9 3 9-3M12 13v3',
  research: 'M9 3h6m-5 0v7L4 19q-1 2 2 2h12q3 0 2-2l-6-9V3M7 15h10',
  support: 'M3 15v-4a9 9 0 0 1 18 0v6q0 4-5 4h-4M3 11h4v6H5q-2 0-2-2zm18 0h-4v6h4',
  people: 'M15 20v-1a6 6 0 0 0-6-6H8a6 6 0 0 0-6 6v1M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0M16 4a3.5 3.5 0 0 1 0 6.5M18 14a5 5 0 0 1 4 5v1',
  check: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12l3 3 5-6',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
  refresh: 'M20 5v5h-5M4 19v-5h5M4 9a8.5 8.5 0 0 1 16 1M20 15a8.5 8.5 0 0 1-16-1',
  play: 'M6 4v16l13-8z',
  history: 'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l4 2',
  dashboard: 'M3 4a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5H3z M14 3h6a1 1 0 0 1 1 1v9h-7z M3 13h7v8H4a1 1 0 0 1-1-1z M14 17h7v3a1 1 0 0 1-1 1h-6z',
  flow: 'M3 3h6v6H3z M15 15h6v6h-6z M9 6h7a3 3 0 0 1 0 6H8a3 3 0 0 0 0 6h7',
  plus: 'M5 12h14M12 5v14',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  next: 'm9 6 6 6-6 6',
  close: 'M6 6l12 12M6 18 18 6',
  date: 'M3 6q0-1 1-1h16q1 0 1 1v14H3z M7 3v4m10-4v4M3 10h18',
  box: 'm12 2 9 5v10l-9 5-9-5V7z M3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5',
  server: 'M4 4h16v6H4z M4 14h16v6H4z M7 7h1m-1 10h1',
  data: 'M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0',
  layers: 'm12 3 10 5-10 5L2 8z M2 12l10 5 10-5M2 16l10 5 10-5',
  spark: 'M10 3c1 6 2 8 8 9-6 1-7 3-8 9-1-6-2-8-8-9 6-1 7-3 8-9ZM19 2v5m-2.5-2.5h5',
  external: 'M6 18 18 6M7 6h11v11',
  save: 'M3 3h13l5 5v13H3z M7 3v6h8V3M7 21v-8h10v8',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  terminal: 'm4 6 6 6-6 6m9 0h7',
  back: 'M20 12H4l6-6m-6 6 6 6',
  settings: 'M3 7h3m5 0h10M3 17h10m5 0h3M6 5h5v4H6zM13 15h5v4h-5z',
  trigger: 'm14 2-11 12h8l-1 8 11-13h-8z',
  agent: 'M4 8h16v12H4z M12 8V4m-2 0h4M8 13v2m8-2v2M1 12v4m22-4v4',
  llm: 'M10 3c1 6 2 8 8 9-6 1-7 3-8 9-1-6-2-8-8-9 6-1 7-3 8-9ZM19 2v5m-2.5-2.5h5',
  mcp: 'M8 3v5m8-5v5M5 8h14v3a7 7 0 0 1-14 0zM12 18v4',
  condition: 'm9 6 6 6-6 6-6-6zM15 12h2q2 0 2-2V4m-3 2 3-3 3 3m-7 6h2q2 0 2 2v6m-3-2 3 3 3-3',
  parallel: 'M3 12h4q4 0 4-4t4-4h6m-4-3 4 3-4 3M7 12q4 0 4 4t4 4h6m-4-3 4 3-4 3',
  merge: 'M3 5h3q4 0 4 3t4 4h7M3 19h3q4 0 4-3t4-4m3-4 4 4-4 4',
  context: 'M5 3h14v18H5zM9 8h6m-6 4h6m-6 4h3',
  approval: 'M4 20v-1a6 6 0 0 1 11-3M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0m1 11 2.5 2.5L22 15',
  output: 'M12 3H4v18h8m-3-9h12m-5-5 5 5-5 5',
};

export function Icon({ name, size = 18 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  );
}

export function Mark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 44 40" width="38" height="36">
      <defs>
        <linearGradient id="ribbon" x1="0" y1="0" x2="1" y2="1">
          <stop stopColor="#b6a1ff" /><stop offset="1" stopColor="#7453fc" />
        </linearGradient>
      </defs>
      <path fill="url(#ribbon)" d="M1 36 18 5a5 5 0 0 1 8 0l17 31H32L22 17l-7 13a11 11 0 0 1-10 6z" />
      <path fill="#d3c8ff" d="M18 5a5 5 0 0 1 8 0l2 4q-5 0-8 6l-7 13Q9 36 1 36z" />
      <path fill="#67e8ec" d="M17 36l4-7q2-4 7-4h13l-3 5q-3 6-8 6z" />
    </svg>
  );
}
