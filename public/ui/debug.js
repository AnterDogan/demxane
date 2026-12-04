// Messwerte für die Prüfung auf dem Gerät, einblendbar mit ?debug=1
// (ausblenden mit ?debug=0, gilt für die Sitzung). Fragt absichtlich alle
// 250 ms ab, weil im Standalone-Modus Ereignisse fehlen können.
// "env" ist der rohe Wert von env(safe-area-inset-*), "eff" der Wert, mit dem
// die App rechnet (inkl. Vorgabe per ?safe=). Liest env() direkt und steht
// deshalb in der tokens-Liste von ui-check.config.json.
// Nachbau von PackMate src/lib/ui/DebugOverlay.svelte.

const KEY = "ui-debug";

export function initDebugOverlay() {
  const flag = new URL(location.href).searchParams.get("debug");
  let on = false;
  try {
    if (flag === "1") sessionStorage.setItem(KEY, "1");
    if (flag === "0") sessionStorage.removeItem(KEY);
    on = sessionStorage.getItem(KEY) === "1";
  } catch {
    on = flag === "1";
  }
  if (!on) return;

  const el = document.createElement("div");
  el.className = "ui-debug";
  el.setAttribute("aria-hidden", "true");
  el.setAttribute("popover", "manual");
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:absolute;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;" +
    "padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)";
  const eff = document.createElement("div");
  eff.style.cssText =
    "position:absolute;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;" +
    "padding:var(--safe-top) 0 var(--safe-bottom) 0";
  document.body.append(el, probe, eff);

  let modalCount = -1;
  const px = (s) => `${Math.round(parseFloat(s) || 0)}`;
  const read = () => {
    const raw = getComputedStyle(probe);
    const used = getComputedStyle(eff);
    const root = document.documentElement;
    const rs = getComputedStyle(root);
    const v = window.visualViewport;
    const os = (navigator.userAgent.match(/OS (\d+[_\d]*)/) || [])[1];
    el.textContent = [
      `inner ${innerWidth}×${innerHeight} · vv ${v ? Math.round(v.height) : "–"} top ${v ? Math.round(v.offsetTop) : "–"} · scrollY ${Math.round(scrollY)}`,
      `env top ${px(raw.paddingTop)} bottom ${px(raw.paddingBottom)} · eff top ${px(used.paddingTop)} bottom ${px(used.paddingBottom)}`,
      `kb ${rs.getPropertyValue("--kb").trim() || "0px"} · open ${root.hasAttribute("data-kb-open")} · vvh ${rs.getPropertyValue("--vvh").trim()}`,
      `standalone ${matchMedia("(display-mode: standalone)").matches || !!navigator.standalone} · fake ${root.hasAttribute("data-viewport-fake")} · ${os ? os.replace(/_/g, ".") : ""}`,
    ].join("\n");
    // Über jeden neu geöffneten Dialog legen, sonst verdeckt dessen Backdrop die Werte
    const modals = document.querySelectorAll("dialog[open]").length;
    if (modals !== modalCount && typeof el.showPopover === "function") {
      modalCount = modals;
      try {
        if (el.matches(":popover-open")) el.hidePopover();
        el.showPopover();
      } catch {}
    }
  };
  setInterval(read, 250);
  read();
}
