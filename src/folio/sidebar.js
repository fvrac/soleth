import { h } from "./ui.js";
import { icon } from "./icons.js";

const THUMB_W = 132;

/** Renders a page thumbnail into a canvas (cached per tab). */
export async function renderThumb(pdfDoc, index, width = THUMB_W, rotate = 0) {
  const page = await pdfDoc.getPage(index + 1);
  const base = page.getViewport({ scale: 1, rotation: (page.rotate + rotate) % 360 });
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const vp = page.getViewport({ scale: (width / base.width) * dpr, rotation: (page.rotate + rotate) % 360 });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  canvas.style.width = width + "px";
  canvas.style.height = Math.round(vp.height / dpr) + "px";
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, canvas, viewport: vp }).promise;
  return canvas;
}

export class Sidebar {
  constructor(app) {
    this.app = app;
    this.mode = "pages";
    this.el = h("aside", { class: "side-panel" });
    this.tabsEl = h("div", { class: "seg seg-sm side-tabs" });
    this.body = h("div", { class: "side-body" });
    this.handle = h("div", { class: "side-resize", title: "Drag to resize" });
    this.el.append(this.tabsEl, this.body, this.handle);
    this.observer = null;
    this.setWidth(app.settings.sidebarWidth || 184);
    this.renderedW = this.thumbW;
    this.bindResize();
    this.renderSeg();
  }

  /** Sidebar width in px; thumbnails fill it. */
  setWidth(w) {
    this.width = Math.round(Math.max(150, Math.min(w, Math.max(240, innerWidth * 0.5))));
    this.thumbW = Math.max(96, this.width - 52);
    this.el.style.setProperty("--sidebar-w", this.width + "px");
    this.el.style.setProperty("--thumb-w", this.thumbW + "px");
  }

  bindResize() {
    this.handle.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      this.handle.setPointerCapture(e.pointerId);
      const startX = e.clientX, startW = this.width;
      // keep the same page in view while thumbnails grow
      const anchor = [...this.body.querySelectorAll(".thumb")].find((c) => c.getBoundingClientRect().bottom > this.body.getBoundingClientRect().top);
      document.body.classList.add("resizing");
      const move = (ev) => {
        this.setWidth(startW + (ev.clientX - startX));
        anchor?.scrollIntoView({ block: "start" });
      };
      const up = () => {
        this.handle.removeEventListener("pointermove", move);
        this.handle.removeEventListener("pointerup", up);
        document.body.classList.remove("resizing");
        this.app.settings.sidebarWidth = this.width;
        this.app.saveSettings();
        this.app.refit();
        // Re-draw thumbnails sharply at the new size.
        if (Math.abs(this.thumbW - this.renderedW) > 8) {
          for (const t of this.app.tabs) t.thumbs.clear();
          const keep = anchor?.dataset.index;
          this.render();
          if (keep != null) this.body.querySelector(`.thumb[data-index="${keep}"]`)?.scrollIntoView({ block: "start" });
        }
      };
      this.handle.addEventListener("pointermove", move);
      this.handle.addEventListener("pointerup", up);
    });
  }

  renderSeg() {
    const mk = (id, label) =>
      h("button", { class: "seg-btn" + (this.mode === id ? " active" : ""), onClick: () => { this.mode = id; this.renderSeg(); this.render(); } }, label);
    this.tabsEl.replaceChildren(mk("pages", "Pages"), mk("outline", "Bookmarks"));
  }

  render() {
    this.observer?.disconnect();
    const tab = this.app.active;
    this.body.replaceChildren();
    this.body.scrollTop = 0;
    if (!tab?.pdfDoc) return;
    if (this.mode === "pages") this.renderPages(tab);
    else this.renderOutline(tab);
  }

  renderPages(tab) {
    this.renderedW = this.thumbW;
    const list = h("div", { class: "thumbs" });
    const current = tab.viewer.currentPageNumber;
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          const card = e.target;
          this.observer.unobserve(card);
          const i = +card.dataset.index;
          const slot = card.querySelector(".thumb-img");
          const cached = tab.thumbs.get(i);
          if (cached) { slot.replaceChildren(cached); continue; }
          renderThumb(tab.pdfDoc, i, this.thumbW).then((c) => {
            tab.thumbs.set(i, c);
            if (slot.isConnected) slot.replaceChildren(c);
          }).catch(() => {});
        }
      },
      { root: this.body, rootMargin: "400px 0px" }
    );
    for (let i = 0; i < tab.numPages; i++) {
      const pv = tab.viewer.getPageView(i);
      const vp = pv?.viewport;
      const ratio = vp ? vp.height / vp.width : 1.294;
      const card = h(
        "button",
        { class: "thumb" + (i + 1 === current ? " active" : ""), dataset: { index: i }, onClick: () => { tab.viewer.currentPageNumber = i + 1; } },
        h("div", { class: "thumb-img", style: { aspectRatio: `1 / ${ratio.toFixed(4)}` } }),
        h("span", { class: "thumb-num" }, String(i + 1))
      );
      list.append(card);
      this.observer.observe(card);
    }
    this.body.append(list);
  }

  setActivePage(n) {
    if (this.mode !== "pages") return;
    const cards = this.body.querySelectorAll(".thumb");
    cards.forEach((c) => c.classList.toggle("active", +c.dataset.index === n - 1));
    const active = cards[n - 1];
    if (active && this.app.sidebarOpen) {
      const r = active.getBoundingClientRect(), b = this.body.getBoundingClientRect();
      if (r.top < b.top || r.bottom > b.bottom) active.scrollIntoView({ block: "nearest" });
    }
  }

  async renderOutline(tab) {
    const outline = await tab.getOutline();
    if (this.mode !== "outline" || this.app.active !== tab) return;
    if (!outline?.length) {
      this.body.append(h("div", { class: "empty-small" }, h("div", { html: icon("bookmark", 22) }), h("p", {}, "This PDF has no bookmarks.")));
      return;
    }
    const build = (items, depth) => {
      const ul = h("ul", { class: "outline" });
      for (const it of items) {
        const hasKids = it.items?.length > 0;
        const li = h("li", { class: "outline-li" + (depth < 1 ? " open" : "") });
        const row = h(
          "div",
          { class: "outline-row", style: { paddingLeft: 8 + depth * 14 + "px" } },
          hasKids
            ? h("button", { class: "outline-caret", html: icon("chevronRight", 14), onClick: (e) => { e.stopPropagation(); li.classList.toggle("open"); } })
            : h("span", { class: "outline-caret-sp" }),
          h("button", {
            class: "outline-title",
            title: it.title,
            onClick: () => {
              if (it.dest) tab.linkService.goToDestination(it.dest);
              else if (it.url) window.open(it.url);
            },
          }, it.title)
        );
        li.append(row);
        if (hasKids) li.append(build(it.items, depth + 1));
        ul.append(li);
      }
      return ul;
    };
    this.body.append(build(outline, 0));
  }
}
