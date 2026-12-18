// PDF comment pop-ups (pdf.js). Out of the box they vanish when you move the mouse into them,
// and a click inside an opened one closes it, so their text can't be selected or copied.
// This keeps them open while you're in them, pins one as soon as you press inside it,
// and closes opened ones on a click elsewhere or Esc.

const PREFIX = "pdfjs_internal_id_";
const GRACE = 350; // ms to cross the gap between the marked spot and its pop-up

const hostId = (trig) => trig.closest("[data-annotation-id]")?.dataset.annotationId;
const idsOf = (pop) => (pop.getAttribute("aria-controls") || "").split(",").map((s) => s.replace(PREFIX, ""));

function popupOf(trig) {
  const layer = trig.closest(".annotationLayer"), id = hostId(trig);
  if (!layer || !id) return null;
  return [...layer.querySelectorAll(".popupAnnotation[aria-controls]")].find((p) => idsOf(p).includes(id)) || null;
}
function triggerOf(pop) {
  const ids = idsOf(pop);
  return [...(pop.closest(".annotationLayer")?.querySelectorAll(".popupTriggerArea") || [])]
    .find((t) => ids.includes(hostId(t))) || null;
}

/** Is the current text selection inside a comment pop-up? */
export function selectionInComment() {
  const sel = getSelection();
  if (!sel?.rangeCount) return false;
  const n = sel.getRangeAt(0).commonAncestorContainer;
  return !!(n.nodeType === 1 ? n : n.parentElement)?.closest(".popupAnnotation");
}

export function installCommentFix(root = document) {
  const pinned = new WeakSet(); // pop-ups opened by a click (pdf.js "pinned")
  let synthetic = false, timer = 0;

  const fire = (el, type) => {
    synthetic = true;
    try { el.dispatchEvent(type === "click" ? new MouseEvent("click", { bubbles: true }) : new PointerEvent(type)); }
    finally { synthetic = false; }
  };
  const visible = (pop) => pop && !pop.hidden;
  const hovered = (el) => el?.matches(":hover");
  // After a click on the marked spot pdf.js flips pinned: shown means pinned, hidden means not.
  const track = (pop) => setTimeout(() => { if (visible(pop)) pinned.add(pop); else pinned.delete(pop); }, 0);
  const pin = (pop) => { const t = triggerOf(pop); if (t && !pinned.has(pop)) { fire(t, "click"); pinned.add(pop); } };
  const unpin = (pop) => { const t = triggerOf(pop); if (t && pinned.has(pop) && visible(pop)) fire(t, "click"); pinned.delete(pop); };
  const openPinned = () => [...root.querySelectorAll(".annotationLayer .popupAnnotation")].filter((p) => visible(p) && pinned.has(p));

  // Hide a hovered pop-up only once the pointer is on neither the spot nor the pop-up.
  const later = (trig, pop) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (pinned.has(pop) || hovered(trig) || hovered(pop.querySelector(".popup"))) return;
      fire(trig, "pointerleave");
    }, GRACE);
  };

  root.addEventListener("pointerleave", (e) => {
    if (synthetic) return;
    const el = e.target;
    if (el.classList?.contains("popupTriggerArea")) {
      const pop = popupOf(el);
      if (!visible(pop) || pinned.has(pop)) return;
      e.stopPropagation(); // pdf.js would hide it right now
      later(el, pop);
    } else if (el.classList?.contains("popup") && el.parentElement?.classList.contains("popupAnnotation")) {
      const pop = el.parentElement;
      if (pinned.has(pop) || e.buttons) return;
      const t = triggerOf(pop);
      if (t) later(t, pop);
    }
  }, true);

  root.addEventListener("pointerenter", (e) => {
    if (e.target.classList?.contains("popup") || e.target.classList?.contains("popupTriggerArea")) clearTimeout(timer);
  }, true);

  root.addEventListener("pointerdown", (e) => {
    const t = e.target;
    const pop = t.closest?.(".popupAnnotation");
    if (pop) { clearTimeout(timer); return pin(pop); } // pressing to select: keep it open
    if (t.closest?.(".popupTriggerArea")) return;
    if (e.button === 0) for (const p of openPinned()) unpin(p); // click elsewhere closes opened comments
  }, true);

  root.addEventListener("click", (e) => {
    if (synthetic) return;
    const t = e.target;
    if (t.closest?.(".popupAnnotation")) return e.stopPropagation(); // a click or finished selection inside keeps it open
    const trig = t.closest?.(".popupTriggerArea");
    const pop = trig && popupOf(trig);
    if (pop) { clearTimeout(timer); track(pop); }
  }, true);

  root.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const open = openPinned();
    if (!open.length) return;
    for (const p of open) unpin(p);
    getSelection()?.removeAllRanges();
    e.stopPropagation();
  }, true);
}
