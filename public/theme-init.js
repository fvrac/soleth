// Applies the theme and accent color before first paint to avoid a flash (same accents as Folio).
document.documentElement.dataset.theme = (window.api && window.api.theme) || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
// Soleth talks on its own cream paper whatever the theme is: the forest's wood isn't for its window
if (/shii\.html$/.test(location.pathname)) {
  document.documentElement.dataset.noForest = "1";
  document.documentElement.dataset.shiiLook = document.documentElement.dataset.theme; // forest, light or dark: Soleth's chat has its own version of each
  if (document.documentElement.dataset.theme === "forest") document.documentElement.dataset.theme = "dark";
}
document.documentElement.dataset.accent = "graphite"; // the only accent
// A page shown as a tab inside the Desk window has no title bar of its own (the Desk's tab bar is above it).
if (new URLSearchParams(location.search).has("embedded")) document.documentElement.classList.add("embedded");
