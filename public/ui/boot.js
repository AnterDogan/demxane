// Startet die mobile-ui-Bausteine und stellt sie dem klassischen Skript in
// index.html als window.ui bereit (das Skript ist kein Modul). window.ui erst
// bei Bedarf lesen (beim Öffnen der Suche), nicht beim Laden.
//
// demxane ist eine Seite mit normalem Seiten-Scroll (Regel 9 gilt nicht),
// darum ohne scrollLock.
import { trackViewport } from './viewport.js';
import { initDebugOverlay } from './debug.js';
import { Dialog, overlays } from './overlays.js';

window.ui = { Dialog, overlays };
trackViewport({ scrollLock: false });
initDebugOverlay();
