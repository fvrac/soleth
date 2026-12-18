// Safe Markdown for AI answers: marked + DOMPurify, with maths rendered by KaTeX.
import katex from "katex";
import { marked } from "marked";
import DOMPurify from "dompurify";
import "katex/dist/katex.min.css";

export function esc(s) { return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]); }
const MATH_RE = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$(?![\s$])((?:\\\$|[^$\n])+?)(?<!\s)\$(?!\d)/g;
function renderMath(tex, display) {
  try { return katex.renderToString(tex, { displayMode: display, throwOnError: false, strict: "ignore", output: "html" }); } catch { return esc(tex); }
}
marked.setOptions({ gfm: true, breaks: true });
export function markdown(text) {
  const slots = [];
  const keep = (html) => `%%MATHSLOT${slots.push(html) - 1}%%`;
  const parts = text.split(/(```[\s\S]*?(?:```|$)|`[^`\n]+`)/g);
  const prepared = parts.map((p, i) => (i % 2 ? p : p.replace(MATH_RE, (_m, d1, d2, i1, i2) => keep(renderMath((d1 ?? d2 ?? i1 ?? i2).trim(), d1 != null || d2 != null))))).join("");
  const html = DOMPurify.sanitize(marked.parse(prepared), { FORBID_TAGS: ["img", "style", "form", "input", "button", "iframe", "video", "audio"] });
  return html.replace(/%%MATHSLOT(\d+)%%/g, (_, n) => slots[+n] ?? "");
}
/** Hides "<think>…</think>" reasoning some models emit. */
export function visible(text) {
  const t = text.replace(/<think>[\s\S]*?<\/think>/g, "");
  const open = t.indexOf("<think>");
  return { text: open >= 0 ? t.slice(0, open) : t };
}
export function fmtDuration(ms) {
  const sec = ms / 1000;
  if (sec < 10) return sec.toFixed(1) + "s";
  if (sec < 60) return Math.round(sec) + "s";
  return `${Math.floor(sec / 60)}m ${String(Math.round(sec % 60)).padStart(2, "0")}s`;
}
