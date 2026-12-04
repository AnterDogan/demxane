// Overlay-Bausteine für reines JS (Skill mobile-ui, Regeln 6, 11, 12).
// Nachbau von PackMate src/lib/ui/overlays.ts und modal.ts.
//
//   overlays        Kopplung an die History: Die Zurück-Geste (iOS-Randwisch,
//                   Android-Taste) schliesst das oberste Overlay, statt die
//                   Seite zu verlassen.
//   Dialog          modaler Dialog auf nativem <dialog> mit showModal():
//                   Top Layer, Rest inert, Fokus gefangen und zurückgegeben,
//                   Escape, Tap auf den Hintergrund und Zurück-Geste schliessen.
//   showOnTop(el)   popover="manual" (Toast, Debug) neu anzeigen, damit es in
//                   der Top Layer über einen gerade offenen Dialog rückt.
//
// Aussehen und Platz (Safe-Area, Tastatur) regelt ui.css über die Variablen
// aus tokens.css und viewport.js.

// Wie lange auf das popstate eines eigenen history.back() gewartet wird,
// bevor die Warteschlange trotzdem weiterläuft
const BACK_TIMEOUT = 500;

class Overlays {
  constructor() {
    this.stack = [];
    // Overlays, die geöffnet wurden, während ein eigenes history.back() noch
    // unterwegs war. Ihr Eintrag wird erst danach angelegt, sonst träfe das
    // Zurück den neuen Eintrag.
    this.queue = [];
    this.waiting = false;
    // Eigene Zurück-Schritte, die noch ausstehen. Ein zweites history.back()
    // verschluckt der Browser, solange das erste unterwegs ist: eines nach
    // dem anderen, jeweils nach dem popstate des vorigen.
    this.owed = 0;
    this.waitTimer = null;
    window.addEventListener("popstate", (e) => this.sync(e.state?.overlay ?? 0));
  }

  get pushedCount() {
    return this.stack.filter((h) => h.pushed).length;
  }

  /** Ein Overlay ist aufgegangen. close wird bei der Zurück-Geste aufgerufen. */
  open(close) {
    const handle = { close, pushed: false };
    this.stack.push(handle);
    if (this.waiting) this.queue.push(handle);
    else this.pushEntry(handle);
    return handle;
  }

  /** Das Overlay wurde über die Oberfläche geschlossen (Knopf, Hintergrund, Escape). */
  closed(handle) {
    if (!handle) return;
    const i = this.stack.indexOf(handle);
    if (i < 0) return; // schon über die History geschlossen
    this.stack.splice(i, 1);
    this.queue = this.queue.filter((h) => h !== handle);
    if (!handle.pushed) return;
    handle.pushed = false;
    this.owed++;
    if (!this.waiting) this.back();
  }

  /** Das Overlay verschwindet ohne Schliessen (Element wird entfernt). */
  release(handle) {
    if (!handle) return;
    this.stack = this.stack.filter((h) => h !== handle);
    this.queue = this.queue.filter((h) => h !== handle);
  }

  back() {
    this.owed--;
    this.waiting = true;
    clearTimeout(this.waitTimer);
    this.waitTimer = setTimeout(() => this.stopWaiting(), BACK_TIMEOUT);
    history.back();
  }

  sync(depth) {
    if (this.waiting) {
      // Ein eigenes Zurück ist angekommen; das nächste ausstehende folgt
      if (this.owed > 0) {
        this.back();
        return;
      }
      if (depth > this.pushedCount) return; // das eigene Zurück ist noch unterwegs
      this.closeAbove(depth);
      this.stopWaiting();
      return;
    }
    this.closeAbove(depth);
  }

  /** Zurück-Geste: alles oberhalb der erreichten Tiefe schliessen */
  closeAbove(depth) {
    while (this.pushedCount > depth) {
      const top = [...this.stack].reverse().find((h) => h.pushed);
      if (!top) break;
      this.stack.splice(this.stack.indexOf(top), 1);
      top.pushed = false;
      top.close();
    }
  }

  pushEntry(handle) {
    try {
      // Gleiche URL: ändert weder Hash noch Seite, nur einen Eintrag für die Zurück-Geste
      history.pushState({ ...(history.state || {}), overlay: this.pushedCount + 1 }, "");
      handle.pushed = true;
    } catch {
      // ohne Kopplung an die Zurück-Geste weiter
    }
  }

  stopWaiting() {
    clearTimeout(this.waitTimer);
    this.waitTimer = null;
    // Zeitlimit ohne popstate: ausstehende Schritte trotzdem nachholen
    if (this.owed > 0) {
      this.back();
      return;
    }
    this.waiting = false;
    const queued = this.queue;
    this.queue = [];
    for (const h of queued) if (this.stack.includes(h)) this.pushEntry(h);
  }
}

export const overlays = new Overlays();

/**
 * Modaler Dialog auf einem vorhandenen <dialog>-Element.
 *
 *   const d = new Dialog(el, { onclose: (value) => … });
 *   d.open();          // synchron im Tap aufrufen (Regel 11)
 *   d.close("ok");     // value landet in onclose
 *
 * Darstellung über Klassen aus ui.css: "ui-dialog" plus "card" (schwebende
 * Karte) oder "sheet" (am Handy unten bündig). Das Feld, das beim Öffnen den
 * Fokus bekommen soll, trägt data-autofocus; sonst bekommt ihn der Dialog
 * selbst, damit kein Eingabefeld ungefragt die Tastatur öffnet.
 *
 * Optionen:
 *   onclose(value)   nach jedem Schliessen (Knopf, Escape, Hintergrund, Zurück)
 *   canClose()       vor dem Schliessen über Hintergrund, Escape oder Zurück
 *                    gefragt; false hält den Dialog offen
 *   onCloseBlocked() Schliessen wurde wegen canClose verhindert
 */
export class Dialog {
  constructor(el, { onclose, canClose, onCloseBlocked } = {}) {
    this.el = el;
    this.opts = { onclose, canClose, onCloseBlocked };
    this.handle = null;
    this.downOnBackdrop = false;
    if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");

    // Escape: das native cancel-Ereignis lässt sich abbrechen
    el.addEventListener("cancel", (e) => {
      if (this.blocked()) {
        e.preventDefault();
        this.opts.onCloseBlocked?.();
      }
    });
    el.addEventListener("close", () => {
      overlays.closed(this.handle);
      this.handle = null;
      this.opts.onclose?.(el.returnValue);
    });
    // Ein Tap gilt nur als Tap auf den Hintergrund, wenn er dort auch begonnen hat
    el.addEventListener("pointerdown", (e) => {
      this.downOnBackdrop = this.isBackdrop(e);
    });
    el.addEventListener("click", (e) => {
      if (this.downOnBackdrop && this.isBackdrop(e)) this.requestClose();
      this.downOnBackdrop = false;
    });
  }

  get isOpen() {
    return this.el.open;
  }

  /** Synchron aufrufen, im selben Aufruf wie der Tap. */
  open() {
    const el = this.el;
    if (el.open) return;
    el.returnValue = "";
    el.showModal();
    this.handle = overlays.open(() => this.closeFromHistory());
    const target = el.querySelector("[data-autofocus]");
    (target || el).focus({ preventScroll: true });
  }

  close(value = "") {
    if (this.el.open) this.el.close(value);
  }

  /** Schliessen auf Wunsch der Oberfläche, mit Rückfrage über canClose. */
  requestClose(value = "") {
    if (this.blocked()) {
      this.opts.onCloseBlocked?.();
      return;
    }
    this.close(value);
  }

  // Zurück-Geste: Der History-Eintrag ist schon weg. Bleibt der Dialog offen,
  // bekommt er einen neuen, damit die nächste Geste wieder greift.
  closeFromHistory() {
    this.handle = null;
    if (this.blocked()) {
      setTimeout(() => {
        if (!this.el.open) return;
        if (!this.handle) this.handle = overlays.open(() => this.closeFromHistory());
        this.opts.onCloseBlocked?.();
      }, 0);
      return;
    }
    this.close();
  }

  blocked() {
    return !!this.opts.canClose && !this.opts.canClose();
  }

  isBackdrop(e) {
    const el = this.el;
    if (e.target !== el) return false;
    const r = el.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  }
}

/** popover="manual" neu anzeigen, damit es über alles andere in der Top Layer rückt. */
export function showOnTop(el) {
  if (typeof el.showPopover !== "function") return;
  try {
    if (el.matches(":popover-open")) el.hidePopover();
    el.showPopover();
  } catch {
    // Element nicht im Dokument oder kein popover-Attribut
  }
}

export function hidePopover(el) {
  if (typeof el.hidePopover !== "function") return;
  try {
    if (el.matches(":popover-open")) el.hidePopover();
  } catch {}
}
