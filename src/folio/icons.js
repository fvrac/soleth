// Stroke icons (24×24 grid, Lucide-style geometry).
const P = (d) => `<path d="${d}"/>`;

const ICONS = {
  panel: `<rect x="3" y="3" width="18" height="18" rx="2"/>${P("M9 3v18")}`,
  chevronLeft: P("m15 18-6-6 6-6"),
  chevronRight: P("m9 18 6-6-6-6"),
  chevronDown: P("m6 9 6 6 6-6"),
  chevronUp: P("m18 15-6-6-6 6"),
  minus: P("M5 12h14"),
  plus: P("M5 12h14M12 5v14"),
  search: `<circle cx="11" cy="11" r="7"/>${P("m20 20-3.5-3.5")}`,
  pointer: P("M4.04 4.69a.5.5 0 0 1 .65-.65l16 6.5a.5.5 0 0 1-.06.95l-6.13 1.58a2 2 0 0 0-1.43 1.44l-1.58 6.12a.5.5 0 0 1-.95.06z"),
  highlighter: P("m9 11-6 6v3h9l3-3") + P("m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"),
  underline: P("M6 4v6a6 6 0 0 0 12 0V4") + P("M4 20h16"),
  strike: P("M16 4H9a3 3 0 0 0-2.83 4") + P("M14 12a4 4 0 0 1 0 8H6") + P("M4 12h16"),
  pen: P("M12 20h9") + P("M16.38 3.62a1 1 0 0 1 3 3L7.37 18.64a2 2 0 0 1-.86.5l-2.87.84a.5.5 0 0 1-.62-.62l.84-2.87a2 2 0 0 1 .5-.86z"),
  text: P("M4 7V4h16v3") + P("M9 20h6") + P("M12 4v16"),
  note: P("M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8Z") + P("M15 3v4a2 2 0 0 0 2 2h4"),
  sign: P("m21 17-2.16-1.87a.5.5 0 0 0-.84.37v.5a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1c0-2.55-4-3.97-8.5-4a1 1 0 0 0 0 5c4.15 0 4.75-11.3 5.7-13.5a2.5 2.5 0 1 1 3.31 3.28") + P("M3 21h18"),
  sun: `<circle cx="12" cy="12" r="4"/>${P("M12 2v2M12 20v2m-7.07-17.07 1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41")}`,
  moon: P("M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"),
  monitor: `<rect x="2" y="3" width="20" height="14" rx="2"/>${P("M8 21h8M12 17v4")}`,
  x: P("M18 6 6 18M6 6l12 12"),
  folder: P("m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"),
  save: P("M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z") + P("M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7") + P("M7 3v4a1 1 0 0 0 1 1h7"),
  printer: P("M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2") + P("M6 9V3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v6") + `<rect x="6" y="14" width="12" height="8" rx="1"/>`,
  scissors: `<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/>${P("M8.12 8.12 12 12M20 4 8.12 15.88M14.8 14.8 20 20")}`,
  layers: P("M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z") + P("M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12") + P("M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"),
  shrink: P("M14 10l7-7M20 10h-6V4M3 21l7-7M4 14h6v6"),
  image: `<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/>${P("m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21")}`,
  fileText: P("M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z") + P("M14 2v4a2 2 0 0 0 2 2h4") + P("M10 9H8M16 13H8M16 17H8"),
  file: P("M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z") + P("M14 2v4a2 2 0 0 0 2 2h4"),
  fileImage: P("M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z") + P("M14 2v4a2 2 0 0 0 2 2h4") + `<circle cx="10" cy="12" r="2"/>` + P("m20 17-1.3-1.3a2.4 2.4 0 0 0-3.4 0L9 22"),
  rotateCw: P("M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8") + P("M21 3v5h-5"),
  rotateCcw: P("M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8") + P("M3 3v5h5"),
  trash: P("M3 6h18M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"),
  undo: P("M9 14 4 9l5-5") + P("M4 9h10.5a5.5 5.5 0 0 1 0 11H11"),
  redo: P("m15 14 5-5-5-5") + P("M20 9H9.5a5.5 5.5 0 0 0 0 11H13"),
  check: P("M20 6 9 17l-5-5"),
  upload: P("M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4") + P("m17 8-5-5-5 5") + P("M12 3v12"),
  bookmark: P("m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"),
  grid: `<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/>`,
  copy: `<rect x="8" y="8" width="14" height="14" rx="2"/>${P("M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2")}`,
  scanText: P("M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 8h8M7 12h10M7 16h6"),
  languages: P("m5 8 6 6M4 14l6-6 2-3M2 5h12M7 2h1m14 20-5-10-5 10m2-4h6"),
  globe: `<circle cx="12" cy="12" r="9"/>${P("M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18")}`,
  swap: P("M8 3 4 7l4 4M4 7h16M16 21l4-4-4-4M20 17H4"),
  hand: P("M18 11V6a2 2 0 0 0-4 0v1M14 10V4a2 2 0 0 0-4 0v2M10 10.5V6a2 2 0 0 0-4 0v8") + P("M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"),
  bold: P("M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8"),
  italic: P("M19 4h-9M14 20H5M15 4 9 20"),
  reply: P("M20 18v-2a4 4 0 0 0-4-4H4") + P("m9 17-5-5 5-5"),
  send: P("M3.7 3.3a.6.6 0 0 1 .8-.7l16.2 8.8a.7.7 0 0 1 0 1.2L4.5 21.4a.6.6 0 0 1-.8-.7L6 12zM6 12h7"),
  stop: `<rect x="6" y="6" width="12" height="12" rx="2"/>`,
  message: P("M7.9 20A9 9 0 1 0 4 16.1L2 22z"),
  cpu: `<rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6" rx="1"/>${P("M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3")}`,
  hash: P("M4 9h16M4 15h16M10 3 8 21M16 3l-2 18"),
  unlock: `<rect x="3" y="11" width="18" height="11" rx="2"/>${P("M7 11V7a5 5 0 0 1 9.9-1")}`,
  lock: `<rect x="3" y="11" width="18" height="11" rx="2"/>${P("M7 11V7a5 5 0 0 1 10 0v4")}`,
  book: P("M12 7v14") + P("M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"),
  scroll: P("M3 2h18") + `<rect x="3" y="6" width="18" height="12" rx="2"/>` + P("M3 22h18"),
  fitWidth: P("m18 8 4 4-4 4M2 12h20M6 8l-4 4 4 4"),
  fitPage: P("M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"),
  contrast: `<circle cx="12" cy="12" r="9"/>${P("M12 18a6 6 0 0 0 0-12v12z")}`,
  more: `<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>`,
  download: P("M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4") + P("m7 10 5 5 5-5") + P("M12 15V3"),
  grip: `<circle cx="9" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="18" r="1"/>`,
  external: P("M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"),
};

export function icon(name, size = 18) {
  const body = ICONS[name] || "";
  return `<svg class="i" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

export function iconEl(name, size) {
  const t = document.createElement("template");
  t.innerHTML = icon(name, size);
  return t.content.firstElementChild;
}
