// Applies the saved theme before first paint to avoid a flash. Inside Soleth's Desk (?embedded): Soleth's theme and accent.
try {
  const q = new URLSearchParams(location.search);
  const s = JSON.parse(localStorage.getItem("folio:settings") || "{}");
  if (q.has("embedded")) { document.documentElement.classList.add("embedded"); s.theme = q.get("theme") || s.theme; s.accent = q.get("accent") || s.accent; }
  const dark = s.theme ? s.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.dataset.theme = s.theme === "forest" ? "forest" : dark ? "dark" : "light"; // forest: Soleth's wood look, pages stay paper
  document.documentElement.dataset.accent = "graphite"; // the only accent
  const t = document.documentElement.dataset.theme; // same rule as the reader's pagesDark(): it decides before the first paint
  const inv = q.has("embedded") ? (t === "light" ? !!s.lightDarkPages : t === "forest" ? !!s.forestDarkPages : s.darkPages !== false) : dark && s.darkPages !== false;
  document.documentElement.dataset.invert = inv ? "1" : "0";
} catch {}
