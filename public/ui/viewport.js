// Einzige Stelle, die visualViewport liest (Skill mobile-ui, Regel 5).
// Nachbau von PackMate src/lib/ui/viewport.ts für reines JS.
// Schreibt auf <html>:
//   --kb           Höhe der Bildschirmtastatur (0px, wenn zu)
//   --vvh          sichtbare Höhe
//   data-kb-open   gesetzt, solange die Tastatur offen ist
// Komponenten lesen nur diese Variablen.
//
// Zum Ansehen am Desktop und für Tests lassen sich die Werte fest vorgeben:
//   ?kb=336            Tastaturhöhe
//   ?safe=59,34        Safe-Area oben,unten (optional ,links,rechts)
//   ?fake=0            Vorgaben wieder entfernen
// Die Vorgaben bleiben für die Sitzung (sessionStorage).

const STORAGE_KEY = "ui-viewport-fake";

const EDITABLE =
  "textarea, select, input:not([type=checkbox],[type=radio],[type=range],[type=button],[type=submit],[type=reset],[type=file],[type=color],[type=image],[type=hidden])";

export function isEditing(el) {
  return el instanceof HTMLElement && (el.isContentEditable || el.matches(EDITABLE));
}

/** Liest ?kb= / ?safe= / ?fake=0 aus der URL und merkt sie sich für die Sitzung. */
export function readFake(url = new URL(location.href)) {
  const params = url.searchParams;
  try {
    if (params.get("fake") === "0") sessionStorage.removeItem(STORAGE_KEY);
    if (params.has("kb") || params.has("safe")) {
      const fake = {};
      const kb = Number(params.get("kb"));
      if (params.has("kb") && Number.isFinite(kb) && kb >= 0) fake.kb = Math.round(kb);
      const safe = (params.get("safe") || "")
        .split(",")
        .map(Number)
        .filter((v) => Number.isFinite(v) && v >= 0);
      if (safe.length >= 2) fake.safe = [safe[0], safe[1], safe[2] || 0, safe[3] || 0];
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(fake));
    }
    const stored = sessionStorage.getItem(STORAGE_KEY);
    return stored ? JSON.parse(stored) : null;
  } catch {
    return null;
  }
}

/**
 * Startet die Messung. scrollLock: true für Apps, deren Dokument nie scrollt
 * (App-Hülle nach Regel 9); dann wird ein Verschieben durch iOS beim
 * Fokussieren zurückgesetzt.
 */
export function trackViewport({ fake = readFake(), scrollLock = true } = {}) {
  const root = document.documentElement;
  const vv = window.visualViewport;

  if (fake && fake.safe) {
    const [top, bottom, left, right] = fake.safe;
    root.style.setProperty("--safe-top", `${top}px`);
    root.style.setProperty("--safe-bottom", `${bottom}px`);
    root.style.setProperty("--safe-left", `${left}px`);
    root.style.setProperty("--safe-right", `${right}px`);
  }
  if (fake) root.dataset.viewportFake = "";

  let raf = 0;
  let lastKb = -1;

  const apply = (kb, height) => {
    root.style.setProperty("--kb", `${kb}px`);
    root.style.setProperty("--vvh", `${Math.round(height)}px`);
    root.toggleAttribute("data-kb-open", kb > 0);
  };

  const update = () => {
    raf = 0;
    if (fake && fake.kb !== undefined) {
      apply(fake.kb, window.innerHeight - fake.kb);
      return;
    }
    if (!vv) return;
    if (vv.scale > 1.01) return; // Pinch-Zoom ist keine Tastatur

    // offsetTop mitrechnen: iOS verschiebt beim Fokussieren zusätzlich die Seite
    const covered = window.innerHeight - vv.height - vv.offsetTop;
    const active = document.activeElement;
    // Kleine Differenzen sind Rundung oder Browserleisten, keine Tastatur
    const kb = isEditing(active) && covered > 80 ? Math.round(covered) : 0;
    apply(kb, vv.height);

    // Das Dokument scrollt nach Regel 9 nie. Hat iOS es beim Fokussieren
    // trotzdem verschoben, zurücksetzen, damit die Kopfzeile sichtbar bleibt.
    if (scrollLock && window.scrollY !== 0) window.scrollTo(0, 0);

    // Nachdem die Hülle über der Tastatur endet, das Feld im eigenen
    // Scrollbereich sichtbar halten
    if (kb > 0 && kb !== lastKb && isEditing(active)) {
      requestAnimationFrame(() => active.scrollIntoView({ block: "nearest" }));
    }
    lastKb = kb;
  };

  const schedule = () => {
    raf ||= requestAnimationFrame(update);
  };

  vv?.addEventListener("resize", schedule);
  vv?.addEventListener("scroll", schedule);
  window.addEventListener("resize", schedule);
  // Im Standalone-Modus kommen resize-Events nicht immer; diese fangen das ab
  const winEvents = ["focusin", "focusout", "pageshow", "orientationchange"];
  winEvents.forEach((e) => window.addEventListener(e, schedule));
  document.addEventListener("visibilitychange", schedule);
  schedule();

  return () => {
    cancelAnimationFrame(raf);
    vv?.removeEventListener("resize", schedule);
    vv?.removeEventListener("scroll", schedule);
    window.removeEventListener("resize", schedule);
    winEvents.forEach((e) => window.removeEventListener(e, schedule));
    document.removeEventListener("visibilitychange", schedule);
  };
}
