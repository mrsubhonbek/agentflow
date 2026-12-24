// Isometric signal paths and translucent circuit tiles, drawn in the hero's own coordinates.
export function Artwork() {
  return (
    <svg className="artwork" viewBox="0 0 660 300" fill="none" aria-hidden="true">
      <defs>
        <pattern id="grid" width="88" height="48" patternUnits="userSpaceOnUse">
          <path d="M0 24 44 0l44 24-44 24Z" stroke="#ada6ff" strokeOpacity=".13" />
          <circle cx="44" cy="0" r="1.8" fill="#ddd6ff" opacity=".6" />
        </pattern>
        <linearGradient id="beam">
          <stop stopColor="#7b7cff" stopOpacity="0" />
          <stop offset=".32" stopColor="#c799ff" />
          <stop offset=".64" stopColor="#cfdeff" />
          <stop offset="1" stopColor="#50dfff" />
        </linearGradient>
        <linearGradient id="glass" x2=".95" y2="1">
          <stop stopColor="#dfadff" /><stop offset=".35" stopColor="#9565ff" />
          <stop offset=".7" stopColor="#6140de" /><stop offset="1" stopColor="#6b9bff" />
        </linearGradient>
        <linearGradient id="edge">
          <stop stopColor="#d1a5ff" /><stop offset=".15" stopColor="#5522c2" />
          <stop offset=".45" stopColor="#8960ff" /><stop offset=".5" stopColor="#d4caff" />
          <stop offset=".55" stopColor="#4a3aaa" /><stop offset=".88" stopColor="#283aab" />
          <stop offset="1" stopColor="#82e6ff" />
        </linearGradient>
        <linearGradient id="base" x2=".8" y2="1">
          <stop stopColor="#543586" /><stop offset="1" stopColor="#121038" />
        </linearGradient>
        <filter id="glow" x="-60%" y="-90%" width="220%" height="280%">
          <feGaussianBlur stdDeviation="5" />
        </filter>
        <path id="tile" d="M-91-8-16-49Q0-58 16-49L91-8Q106 0 91 8L16 49Q0 58-16 49L-91 8Q-106 0-91-8Z" />
        <path id="lip" d="M-98.5 0v13q0 4 7.5 8l75 41q16 9 32 0l75-41q7.5-4 7.5-8V0Z" fill="url(#edge)" />
        <g id="deck">
          <use href="#lip" />
          <use href="#tile" fill="url(#base)" stroke="#b3a5ff" strokeWidth="1.5" />
        </g>
        <path id="traces" d="M-12 76 103 139q9 5 19 0l51-28q9-5 18 0l91 50m80-19 97-53q9-5 18 0l93 51q9 5 18 0l87-47M55 288l131-72q9-5 18 0l51 28q9 5 18 0l77-42m47-28 68 37q9 5 18 0l73-40q9-5 18 0l110 60M332 115 205 46q-9-5-18 0L42 125M403 159 684 6" />
      </defs>
      <path fill="url(#grid)" d="M0 0h660v300H0z" />
      <use href="#traces" stroke="url(#beam)" strokeWidth="5" filter="url(#glow)" />
      <use href="#traces" stroke="url(#beam)" strokeWidth="1.6" />
      <g transform="translate(178 110) scale(.43)">
        <use href="#deck" />
        <path d="M-31 6 2-23 0-5l30-1L-4 24l5-19z" fill="#e1cdff" />
      </g>
      <g transform="translate(546 172) scale(.46)">
        <use href="#deck" />
        <g transform="matrix(.86 .47 -.86 .47 0 0)" stroke="#89f4ff" strokeWidth="5">
          <path d="M-24-14H0v28h24M0-14h24" />
          <circle cx="-24" cy="-14" r="6" fill="#89f4ff" />
          <circle cx="24" cy="-14" r="6" fill="#89f4ff" />
          <circle cx="24" cy="14" r="6" fill="#89f4ff" />
        </g>
      </g>
      <g transform="translate(357 175)">
        <use href="#tile" transform="translate(0 26) scale(1.25)" stroke="#9082ff" strokeDasharray="4 6" />
        <use href="#deck" />
        <use href="#tile" stroke="#7ee7ff" strokeWidth="7" filter="url(#glow)" />
        <use href="#deck" y="-28" />
        <use href="#tile" y="-28" stroke="#dc9aff" strokeWidth="12" filter="url(#glow)" />
        <use href="#lip" y="-65" />
        <use href="#tile" y="-65" fill="url(#glass)" stroke="#e5deff" strokeWidth="2" />
        <use href="#tile" transform="translate(0 -65) scale(.85)" stroke="#fff" strokeOpacity=".45" />
        <path transform="matrix(1 .54 -1 .54 0 -65)" fill="white"
          d="M-34 25-7-26q7-11 14 0L34 25H16L0-6-11 15q-5 10-17 10z" />
        <path transform="matrix(1 .54 -1 .54 0 -65)" fill="#b9faff" d="M-8 25 0 10h30l-5 9q-3 6-9 6z" />
      </g>
      {[[117, 140], [245, 220], [266, 79], [509, 68], [610, 128], [467, 212]].map(([x, y]) => (
        <g key={x} transform={`translate(${x} ${y})`}>
          <circle r="7" fill="#a5aaff" filter="url(#glow)" />
          <circle r="2.6" fill="#effaff" />
        </g>
      ))}
    </svg>
  );
}
