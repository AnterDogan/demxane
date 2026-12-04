#!/usr/bin/env node
// ui-check — prüft Web-Projekte auf die Muster, aus denen verdeckte Overlays,
// von der Tastatur überlagerte Eingaben und falsch sitzende Leisten entstehen.
// Ohne Abhängigkeiten, unabhängig vom Framework (Svelte, React, Vue, reines HTML/CSS).
// Version: 2026-12-03.2 (Original: ~/.claude/skills/mobile-ui/scripts/ui-check.mjs)
//
//   node ui-check.mjs [projektordner]        prüfen; Exit 1 bei neuen Fehlern
//   node ui-check.mjs --update-baseline      heutigen Stand als bekannt festhalten
//   node ui-check.mjs --json                 maschinenlesbar
//   node ui-check.mjs --scan <ordner>...     jeden Unterordner als Projekt zählen
//
// Konfiguration (optional) in <projekt>/ui-check.config.json:
//   {
//     "tokens":     ["src/app.css"],    // hier dürfen rohe z-index-Zahlen und env(safe-area-…) stehen
//     "primitives": ["src/lib/ui/"],    // hier darf position: fixed stehen (App-Rahmen, Overlay-Bausteine)
//     "ignore":     ["static/offline.html"]
//   }
// Einzelne Stelle ausnehmen: Kommentar auf derselben oder der Zeile davor,
//   ui-check-ignore Z-RAW: Begründung
// Ohne Begründung zählt die Ausnahme nicht.

import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, resolve, basename, sep } from 'node:path';

const SKIP_DIRS = new Set([
	'node_modules', '.git', '.svelte-kit', 'dist', 'build', '.wrangler', '.next', '.nuxt', '.output',
	'out', 'coverage', 'vendor', '.venv', 'venv', '__pycache__', 'target', 'Pods', 'DerivedData',
	'.cache', '.turbo', '.vercel', 'playwright-report', 'test-results'
]);
const MARKUP = new Set(['.svelte', '.tsx', '.jsx', '.vue', '.html', '.htm', '.astro', '.php']);
const STYLE = new Set(['.css', '.scss', '.sass', '.less', '.pcss']);
const SCRIPT = new Set(['.ts', '.js', '.mjs', '.cjs']);
const MAX_BYTES = 400_000;

const RULES = {
	'Z-RAW': {
		level: 'error',
		text: 'Roher Stapelwert. Ebenen nur über die zentralen Tokens (--z-…) oder die Top Layer (<dialog>, popover); lokal höchstens 0–2 in einem Container mit isolation: isolate.'
	},
	'VH': {
		level: 'error',
		text: 'vh/h-screen rechnet mit der grössten Viewport-Höhe und ignoriert Browserleisten. dvh/svh oder die zentrale Höhenvariable verwenden.'
	},
	'SAFE': {
		level: 'error',
		text: 'env(safe-area-inset-…) ausserhalb der Token-Datei. Nur die zentralen Variablen verwenden, sonst wird der Abstand doppelt oder gar nicht eingerechnet.'
	},
	'FIXED': {
		level: 'error',
		text: 'position: fixed ausserhalb der freigegebenen Bausteine. Fixierte Flächen gehören in den App-Rahmen oder in die Overlay-Bausteine.'
	},
	'VIEWPORT-FIT': {
		level: 'error',
		text: 'Projekt nutzt Safe-Area-Werte, aber der Viewport-Meta-Tag hat kein viewport-fit=cover. Ohne das liefert env(safe-area-inset-…) immer 0.'
	},
	'INPUT-16': {
		level: 'error',
		text: 'Eingabefeld mit Schrift unter 16px. iOS zoomt beim Fokussieren hinein. Mindestens 16px setzen.'
	},
	'ZOOM-LOCK': {
		level: 'warn',
		text: 'user-scalable=no / maximum-scale=1 im Viewport-Meta-Tag. iOS ignoriert es beim Pinch-Zoom, Android sperrt den Zoom damit wirklich. Mit 16px-Eingabefeldern ist es unnötig.'
	},
	'FOCUS-ASYNC': {
		level: 'warn',
		text: 'focus() nach tick(), setTimeout oder requestAnimationFrame. iOS öffnet die Tastatur nur, wenn focus() synchron in der Nutzergeste läuft.'
	},
	'INNER-HEIGHT': {
		level: 'warn',
		text: 'window.innerHeight für Layout. Die Tastatur verändert auf iOS nur window.visualViewport; die zentrale Tastatur-/Höhenvariable verwenden.'
	}
};

// ---------- Dateien einsammeln ----------

function walk(dir, out = []) {
	let entries;
	try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
	for (const e of entries) {
		if (e.name.startsWith('.') && e.name !== '.') { if (SKIP_DIRS.has(e.name) || e.isDirectory()) continue; }
		const p = join(dir, e.name);
		if (e.isDirectory()) {
			if (!SKIP_DIRS.has(e.name)) walk(p, out);
		} else if (e.isFile()) {
			const ext = extOf(e.name);
			if (!MARKUP.has(ext) && !STYLE.has(ext) && !SCRIPT.has(ext)) continue;
			if (/\.(min|test|spec)\.[a-z]+$/.test(e.name) || /\.d\.ts$/.test(e.name)) continue;
			if (e.name === 'ui-check.mjs' || /\.config\.[a-z]+$/.test(e.name)) continue;
			out.push(p);
		}
	}
	return out;
}

function extOf(name) {
	const i = name.lastIndexOf('.');
	return i < 0 ? '' : name.slice(i).toLowerCase();
}

function matchesAny(rel, patterns) {
	const r = rel.split(sep).join('/');
	return patterns.some((p) => (p.endsWith('/') ? r.startsWith(p) : r === p || r.endsWith('/' + p)));
}

// ---------- Hilfen ----------

function lineStarts(text) {
	const starts = [0];
	for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
	return starts;
}

function lineOf(starts, index) {
	let lo = 0, hi = starts.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (starts[mid] <= index) lo = mid; else hi = mid - 1;
	}
	return lo; // nullbasiert
}

// "#" ist in keiner der geprüften Sprachen ein Kommentar, in CSS aber der
// Anfang einer ID-Regel (#toast { position: fixed }). Nur die Shebang-Zeile zählt.
function isCommentLine(line) {
	const t = line.trim();
	return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('<!--') || t.startsWith('#!');
}

// Liest ein Tag ab "<name" bis zum schliessenden ">", auch wenn Attribute
// Pfeilfunktionen oder Vergleiche enthalten.
function readTag(text, start) {
	let quote = null, depth = 0;
	for (let i = start; i < text.length && i < start + 4000; i++) {
		const c = text[i];
		if (quote) { if (c === quote) quote = null; continue; }
		if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
		if (c === '{') depth++;
		else if (c === '}') depth = Math.max(0, depth - 1);
		else if (c === '>' && depth === 0) return text.slice(start, i + 1);
	}
	return text.slice(start, Math.min(text.length, start + 4000));
}

// Liefert die Textbereiche, die Klassenlisten sind: class="…", className="…",
// class={`…`} und @apply-Zeilen. Nur dort wird das Wort "fixed" als Klasse gewertet.
function classRanges(text) {
	const ranges = [];
	const attr = /\bclass(?:Name)?\s*=\s*(?:\{\s*)?(["'`])/g;
	let m;
	while ((m = attr.exec(text))) {
		const q = m[1];
		const from = attr.lastIndex;
		let i = from, depth = 0;
		for (; i < text.length && i < from + 3000; i++) {
			const c = text[i];
			if (c === '{') depth++;
			else if (c === '}') depth = Math.max(0, depth - 1);
			else if (c === q && depth === 0) break;
		}
		ranges.push([from, i]);
	}
	const apply = /@apply\s+([^;]+);/g;
	while ((m = apply.exec(text))) ranges.push([m.index, m.index + m[0].length]);
	return ranges;
}

// ---------- Schriftgrösse von Eingabefeldern über CSS ----------

const NON_TEXT_TYPES = /type\s*=\s*["']?(checkbox|radio|range|file|hidden|color|submit|button|image|reset)/;
const FIELD_TAG = /<(input|textarea|select)\b/g;

// Klassen und IDs, die irgendwo im Projekt auf einem Textfeld stehen, auch in
// HTML, das ein Skript als Zeichenkette zusammensetzt. Eine CSS-Regel auf eine
// dieser Klassen trifft also ein Eingabefeld.
function collectFieldNames(text, names) {
	let m;
	FIELD_TAG.lastIndex = 0;
	while ((m = FIELD_TAG.exec(text))) {
		const tag = readTag(text, m.index);
		if (NON_TEXT_TYPES.test(tag)) continue;
		const cls = /\bclass(?:Name)?\s*=\s*\{?\s*(["'`])([\s\S]*?)\1/.exec(tag);
		if (cls) for (const c of cls[2].match(/[A-Za-z_][\w-]*/g) ?? []) names.classes.add(c);
		const id = /\bid\s*=\s*["']([\w-]+)["']/.exec(tag);
		if (id) names.ids.add(id[1]);
	}
}

// Bereiche mit CSS: die ganze Datei bei Stylesheets, sonst die <style>-Blöcke.
function styleRegions(text, ext) {
	if (STYLE.has(ext)) return [[0, text.length]];
	if (!MARKUP.has(ext)) return [];
	const out = [];
	const re = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
	let m;
	while ((m = re.exec(text))) {
		const from = m.index + m[0].indexOf('>') + 1;
		out.push([from, from + m[1].length]);
	}
	return out;
}

// Zerlegt CSS in Blöcke { start, end, prelude, parent }. Kommentare und
// Zeichenketten werden übersprungen, verschachtelte Regeln (SCSS, CSS Nesting) bleiben erhalten.
function cssBlocks(text, from, to) {
	const blocks = [];
	const stack = [];
	let preludeStart = from, quote = null;
	for (let i = from; i < to; i++) {
		const c = text[i];
		if (quote) { if (c === '\\') i++; else if (c === quote) quote = null; continue; }
		if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); i = e < 0 ? to : e + 1; continue; }
		if (c === '"' || c === "'") { quote = c; continue; }
		if (c === '{') {
			const prelude = text.slice(preludeStart, i).replace(/\/\*[\s\S]*?\*\//g, '').trim();
			const b = { start: i, end: to, prelude, parent: stack[stack.length - 1] ?? null };
			blocks.push(b); stack.push(b); preludeStart = i + 1;
		} else if (c === '}') {
			const b = stack.pop();
			if (b) b.end = i;
			preludeStart = i + 1;
		} else if (c === ';') preludeStart = i + 1;
	}
	return blocks;
}

function splitTop(s, sepRe) {
	const parts = [];
	let depth = 0, cur = '';
	for (const c of s) {
		if (c === '(' || c === '[') depth++;
		else if (c === ')' || c === ']') depth = Math.max(0, depth - 1);
		if (depth === 0 && sepRe.test(c)) { parts.push(cur); cur = ''; } else cur += c;
	}
	parts.push(cur);
	return parts.map((p) => p.trim()).filter(Boolean);
}

// Vollständiger Selektor eines Blocks, verschachtelte Regeln mit den Eltern verbunden.
function fullSelectors(block) {
	if (!block || block.prelude.startsWith('@')) return block?.parent ? fullSelectors(block.parent) : [''];
	const own = splitTop(block.prelude, /,/);
	const parents = fullSelectors(block.parent);
	const out = [];
	for (const p of parents) for (const s of own) out.push(s.includes('&') ? s.replaceAll('&', p) : (p ? `${p} ${s}` : s));
	return out;
}

// Trifft der Selektor ein Textfeld? Ausschlaggebend ist der letzte Teil (das Subjekt).
// Liefert das Element (input, select, textarea), "?" bei einer Klasse oder ID
// eines Textfelds, sonst null.
function fieldOfSelector(selector, names) {
	const sel = selector.replace(/:global\(([^()]*)\)/g, '$1');
	const parts = splitTop(sel, /[\s>+~]/);
	const subject = parts[parts.length - 1] ?? '';
	if (!subject || subject.includes('::')) return null; // ::placeholder u. ä. lösen keinen Zoom aus
	if (NON_TEXT_TYPES.test(subject)) return null;
	const plain = subject.replace(/:not\([^()]*\)/g, '');
	const el = /^(input|textarea|select)(?![\w-])/i.exec(plain);
	if (el) return el[1].toLowerCase();
	if (names) {
		for (const m of plain.matchAll(/\.([\w-]+)/g)) if (names.classes.has(m[1])) return '?';
		for (const m of plain.matchAll(/#([\w-]+)/g)) if (names.ids.has(m[1])) return '?';
	}
	return null;
}

function fontPx(value) {
	const v = value.replace(/!important/i, '').trim();
	if (/^(xx-small|x-small|small|smaller)$/i.test(v)) return 0;
	let m;
	if ((m = /^(\d*\.?\d+)px$/i.exec(v))) return Number(m[1]);
	if ((m = /^(\d*\.?\d+)r?em$/i.exec(v))) return Number(m[1]) * 16;
	return null; // var(), calc(), clamp(), % und inherit lassen sich statisch nicht beurteilen
}

// Schriftgrösse aus der Kurzform font: [style] [weight] SIZE[/line-height] family
function shorthandSize(value) {
	const m = /(?:^|\s)((?:\d*\.?\d+)(?:px|r?em)|xx-small|x-small|small|smaller)(?=\s|\/|$)/i.exec(value);
	return m ? m[1] : null;
}

const mediaPx = (prelude, feature) => {
	const m = new RegExp(`${feature}\\s*:\\s*(\\d*\\.?\\d+)(px|r?em)?`, 'i').exec(prelude);
	return m ? Number(m[1]) * (m[2] && m[2] !== 'px' ? 16 : 1) : null;
};

// Gilt der Block auf einem Handy im Hochformat nicht? Das ist der Fall bei
// @media (pointer: fine) und bei @media (min-width: ≥ 768px), der üblichen Desktop-Verdichtung.
function notOnPhone(block) {
	for (let b = block; b; b = b.parent) {
		if (!b.prelude.startsWith('@media')) continue;
		if (/pointer\s*:\s*fine/i.test(b.prelude)) return true;
		const min = mediaPx(b.prelude, 'min-width');
		if (min !== null && min >= 768) return true;
	}
	return false;
}

// Gilt der Block nur auf schmalen Bildschirmen, also auch am Handy?
function phoneOnly(block) {
	for (let b = block; b; b = b.parent) {
		if (!b.prelude.startsWith('@media')) continue;
		const max = mediaPx(b.prelude, 'max-width');
		if (max !== null && max >= 480) return true;
	}
	return false;
}

const normSel = (s) => s.replace(/:global\(([^()]*)\)/g, '$1').replace(/\s+/g, ' ').trim();

// Alle Schriftgrössen-Deklarationen in den CSS-Bereichen einer Datei.
function* fontDecls(text, ext) {
	for (const [from, to] of styleRegions(text, ext)) {
		const blocks = cssBlocks(text, from, to);
		const decl = /(?<![\w-])(font-size|font)\s*:\s*([^;{}]+)/g;
		decl.lastIndex = from;
		let m;
		while ((m = decl.exec(text)) && m.index < to) {
			const size = m[1] === 'font' ? shorthandSize(m[2]) : m[2];
			const px = size ? fontPx(size) : null;
			if (px === null) continue;
			// innerster Block, der die Deklaration enthält
			let block = null;
			for (const b of blocks) if (b.start < m.index && m.index < b.end && (!block || b.start > block.start)) block = b;
			if (!block || block.prelude.startsWith('@')) continue;
			yield { index: m.index, prop: m[1], value: m[2].trim(), px, important: /!important/i.test(m[2]), block };
		}
	}
}

// Handy-Regeln, die ein kleines Feld wieder auf 16px setzen, z. B.
//   @media (max-width: 899px) { select.status-wahl { font-size: 16px } }
//   @media (max-width: 768px) { input, select, textarea { font-size: 16px !important } }
function collectPhoneOverrides(text, ext, overrides) {
	for (const d of fontDecls(text, ext)) {
		if (d.px < 16 || !phoneOnly(d.block)) continue;
		for (const s of fullSelectors(d.block)) {
			overrides.selectors.add(normSel(s));
			const el = fieldOfSelector(s, null);
			if (el && d.important && normSel(s).toLowerCase() === el) overrides.elements.add(el);
		}
	}
}

function coveredOnPhone(selector, field, overrides) {
	if (overrides.selectors.has(normSel(selector))) return true;
	if (field === '?') return ['input', 'select', 'textarea'].every((e) => overrides.elements.has(e));
	return overrides.elements.has(field);
}

function cssInputFindings(text, ext, ctx, add) {
	for (const d of fontDecls(text, ext)) {
		if (d.px >= 16 || notOnPhone(d.block)) continue;
		for (const s of fullSelectors(d.block)) {
			const field = fieldOfSelector(s, ctx.names);
			if (!field || coveredOnPhone(s, field, ctx.overrides)) continue;
			add('INPUT-16', d.index, `${normSel(s).slice(0, 50)} { ${d.prop}: ${d.value} }`);
			break;
		}
	}
}

// ---------- Prüfung einer Datei ----------

const emptyContext = () => ({ names: { classes: new Set(), ids: new Set() }, overrides: { selectors: new Set(), elements: new Set() } });

function checkFile(abs, rel, cfg, ctx = emptyContext()) {
	let text;
	try {
		if (statSync(abs).size > MAX_BYTES) return [];
		text = readFileSync(abs, 'utf8');
	} catch { return []; }

	const ext = extOf(abs);
	const starts = lineStarts(text);
	const lines = text.split('\n');
	const isToken = matchesAny(rel, cfg.tokens);
	const isPrimitive = matchesAny(rel, cfg.primitives);
	const found = [];

	const add = (rule, index, snippet) => {
		const ln = lineOf(starts, index);
		const line = lines[ln] ?? '';
		if (line.length > 1500) return; // gebündelter oder generierter Code
		if (isCommentLine(line)) return;
		const marker = new RegExp(`ui-check-ignore\\s+${rule}\\s*:\\s*\\S`);
		if (marker.test(line) || marker.test(lines[ln - 1] ?? '')) return;
		found.push({ rule, file: rel.split(sep).join('/'), line: ln + 1, snippet: snippet.trim().slice(0, 80), source: line.trim() });
	};

	const each = (re, fn) => { let m; re.lastIndex = 0; while ((m = re.exec(text))) fn(m); };

	// Z-RAW
	if (!isToken) {
		each(/(?<![\w-])-?z-(?:\[(-?\d+)\]|(\d+))(?![\w-])/g, (m) => {
			if (Math.abs(Number(m[1] ?? m[2])) >= 10) add('Z-RAW', m.index, m[0]);
		});
		each(/z-index\s*:\s*(-?\d+)/gi, (m) => { if (Math.abs(Number(m[1])) >= 10) add('Z-RAW', m.index, m[0]); });
		each(/\bzIndex\s*[:=]\s*['"]?(-?\d+)/g, (m) => { if (Math.abs(Number(m[1])) >= 10) add('Z-RAW', m.index, m[0]); });
	}

	// VH
	each(/(?<![\w.-])\d*\.?\d+vh\b/g, (m) => add('VH', m.index, m[0]));
	each(/(?<![\w-])(?:min-|max-)?h-screen(?![\w-])/g, (m) => add('VH', m.index, m[0]));

	// SAFE
	if (!isToken) each(/env\(\s*safe-area-inset-[a-z]+/g, (m) => add('SAFE', m.index, m[0] + ')'));

	// FIXED
	if (!isPrimitive) {
		each(/position\s*:\s*['"]?fixed\b/g, (m) => add('FIXED', m.index, m[0]));
		each(/\.position\s*=\s*['"]fixed['"]/g, (m) => add('FIXED', m.index, m[0]));
		for (const [from, to] of classRanges(text)) {
			const chunk = text.slice(from, to);
			const re = /(?<![\w-])fixed(?![\w-])/g;
			let m;
			while ((m = re.exec(chunk))) {
				const after = chunk.slice(m.index, m.index + 40).split(/\s+/).slice(0, 3).join(' ');
				add('FIXED', from + m.index, after);
			}
		}
	}

	// INPUT-16
	if (MARKUP.has(ext)) {
		each(/<(input|textarea|select)\b/g, (m) => {
			const tag = readTag(text, m.index);
			if (/type\s*=\s*["']?(checkbox|radio|range|file|hidden|color|submit|button|image|reset)/.test(tag)) return;
			const small =
				/(?<![\w-])text-(xs|sm)(?![\w-])/.exec(tag) ||
				matchIf(/text-\[(\d+(?:\.\d+)?)px\]/.exec(tag), (v) => v < 16) ||
				matchIf(/text-\[(\d*\.?\d+)rem\]/.exec(tag), (v) => v < 1) ||
				matchIf(/font-size\s*:\s*(\d+(?:\.\d+)?)px/.exec(tag), (v) => v < 16) ||
				matchIf(/font-size\s*:\s*(\d*\.?\d+)rem/.exec(tag), (v) => v < 1);
			if (small) add('INPUT-16', m.index, `<${m[1]}> ${small[0]}`);
		});
	}
	cssInputFindings(text, ext, ctx, add);

	// FOCUS-ASYNC
	each(/(?:tick\(\)\s*\.then|setTimeout|requestAnimationFrame)\s*\([^\n]*\.focus\(/g, (m) => add('FOCUS-ASYNC', m.index, m[0]));

	// ZOOM-LOCK
	each(/<meta[^>]*name\s*=\s*["']viewport["'][^>]*>/gi, (m) => {
		if (/user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*1(\.0)?(?![\d.])/.test(m[0])) add('ZOOM-LOCK', m.index, 'meta viewport');
	});

	// INNER-HEIGHT
	if (!isPrimitive) each(/\bwindow\.innerHeight\b/g, (m) => add('INNER-HEIGHT', m.index, m[0]));

	return found;
}

function matchIf(m, pred) {
	return m && pred(Number(m[1])) ? m : null;
}

// ---------- Prüfung eines Projekts ----------

function loadConfig(root) {
	const cfg = { tokens: [], primitives: [], ignore: [] };
	const p = join(root, 'ui-check.config.json');
	if (existsSync(p)) {
		try { Object.assign(cfg, JSON.parse(readFileSync(p, 'utf8'))); }
		catch (e) { console.error(`ui-check.config.json ist kein gültiges JSON: ${e.message}`); process.exit(2); }
	}
	return cfg;
}

function checkProject(root) {
	const cfg = loadConfig(root);
	const files = walk(root).filter((f) => !matchesAny(relative(root, f), cfg.ignore));
	const findings = [];
	let usesSafeArea = false;
	const viewportTags = [];

	// Erster Durchgang: welche Klassen und IDs tragen Textfelder, und welche
	// Handy-Regeln setzen Felder wieder auf 16px?
	const ctx = emptyContext();
	for (const f of files) {
		const ext = extOf(f);
		let text;
		try { if (statSync(f).size > MAX_BYTES) continue; text = readFileSync(f, 'utf8'); } catch { continue; }
		if (MARKUP.has(ext) || SCRIPT.has(ext)) collectFieldNames(text, ctx.names);
		collectPhoneOverrides(text, ext, ctx.overrides);
	}

	for (const f of files) {
		const rel = relative(root, f);
		findings.push(...checkFile(f, rel, cfg, ctx));
		let text = '';
		try { if (statSync(f).size <= MAX_BYTES) text = readFileSync(f, 'utf8'); } catch { /* unlesbar */ }
		if (/safe-area-inset-/.test(text)) usesSafeArea = true;
		const re = /<meta[^>]*name\s*=\s*["']viewport["'][^>]*>/gi;
		let m;
		while ((m = re.exec(text))) viewportTags.push({ rel, index: m.index, tag: m[0], text });
	}

	// Ein Befund pro Projekt: welche Seite welches CSS lädt, lässt sich statisch
	// nicht sagen, und 100 gleiche Zeilen helfen niemandem.
	if (usesSafeArea) {
		const missing = viewportTags.filter((v) => !/viewport-fit\s*=\s*cover/.test(v.tag));
		if (missing.length > 0) {
			const v = missing[0];
			const line = v.text.slice(0, v.index).split('\n').length;
			const more = missing.length > 1 ? ` (und ${missing.length - 1} weitere Seiten)` : '';
			findings.push({ rule: 'VIEWPORT-FIT', file: v.rel.split(sep).join('/'), line, snippet: `meta viewport${more}`, source: 'viewport-fit' });
		}
	}

	return { findings, fileCount: files.length };
}

const fingerprint = (f) => `${f.rule}|${f.file}|${f.source.replace(/\s+/g, ' ')}`;

function applyBaseline(root, findings) {
	const p = join(root, 'ui-check.baseline.json');
	if (!existsSync(p)) return { fresh: findings, known: [] };
	let budget;
	try { budget = new Map(Object.entries(JSON.parse(readFileSync(p, 'utf8')).known ?? {})); }
	catch { console.error('ui-check.baseline.json ist kein gültiges JSON.'); process.exit(2); }
	const fresh = [], known = [];
	for (const f of findings) {
		const k = fingerprint(f);
		const left = budget.get(k) ?? 0;
		if (left > 0) { budget.set(k, left - 1); known.push(f); } else fresh.push(f);
	}
	return { fresh, known };
}

function writeBaseline(root, findings) {
	const known = {};
	for (const f of findings) known[fingerprint(f)] = (known[fingerprint(f)] ?? 0) + 1;
	const sorted = Object.fromEntries(Object.entries(known).sort(([a], [b]) => a.localeCompare(b)));
	writeFileSync(join(root, 'ui-check.baseline.json'), JSON.stringify({ known: sorted }, null, '\t') + '\n');
}

// ---------- Ausgabe ----------

function countByRule(findings) {
	const c = {};
	for (const f of findings) c[f.rule] = (c[f.rule] ?? 0) + 1;
	return c;
}

function report(root, fresh, known, fileCount) {
	const errors = fresh.filter((f) => RULES[f.rule].level === 'error');
	const warns = fresh.filter((f) => RULES[f.rule].level === 'warn');

	for (const group of [errors, warns]) {
		const byRule = new Map();
		for (const f of group) (byRule.get(f.rule) ?? byRule.set(f.rule, []).get(f.rule)).push(f);
		for (const [rule, list] of byRule) {
			console.log(`\n${RULES[rule].level === 'error' ? 'FEHLER' : 'HINWEIS'} ${rule} (${list.length})`);
			console.log(`  ${RULES[rule].text}`);
			for (const f of list) console.log(`  ${f.file}:${f.line}  ${f.snippet}`);
		}
	}

	const parts = [`${errors.length} Fehler`, `${warns.length} Hinweise`];
	if (known.length) parts.push(`${known.length} bekannt laut Baseline`);
	console.log(`\n${basename(resolve(root))}: ${parts.join(', ')} in ${fileCount} Dateien.`);
	return errors.length;
}

function scan(roots) {
	const rows = [];
	for (const r of roots) {
		let children;
		try { children = readdirSync(r, { withFileTypes: true }); } catch { continue; }
		for (const c of children) {
			if (!c.isDirectory() || c.name.startsWith('.') || c.name.startsWith('_')) continue;
			const dir = join(r, c.name);
			const { findings, fileCount } = checkProject(dir);
			if (fileCount === 0) continue;
			const by = countByRule(findings);
			const errors = findings.filter((f) => RULES[f.rule].level === 'error').length;
			rows.push({ dir, fileCount, errors, by });
		}
	}
	rows.sort((a, b) => b.errors - a.errors);
	const rules = Object.keys(RULES);
	console.log(['Projekt', 'Dateien', 'Fehler', ...rules].join(' | '));
	console.log(['---', '---', '---', ...rules.map(() => '---')].join(' | '));
	for (const row of rows) {
		console.log([row.dir, row.fileCount, row.errors, ...rules.map((k) => row.by[k] ?? 0)].join(' | '));
	}
}

// ---------- Einstieg ----------

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const positional = args.filter((a) => !a.startsWith('--'));

if (flags.has('--help')) {
	console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 20).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
	process.exit(0);
}

if (flags.has('--scan')) {
	scan(positional.length ? positional : ['.']);
	process.exit(0);
}

const root = resolve(positional[0] ?? '.');
const { findings, fileCount } = checkProject(root);

if (flags.has('--update-baseline')) {
	writeBaseline(root, findings);
	console.log(`Baseline geschrieben: ${findings.length} bekannte Stellen in ui-check.baseline.json.`);
	process.exit(0);
}

const { fresh, known } = applyBaseline(root, findings);

if (flags.has('--json')) {
	console.log(JSON.stringify({ fresh, known: known.length, files: fileCount }, null, 2));
	process.exit(fresh.some((f) => RULES[f.rule].level === 'error') ? 1 : 0);
}

process.exit(report(root, fresh, known, fileCount) > 0 ? 1 : 0);
