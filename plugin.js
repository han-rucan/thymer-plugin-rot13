/**
 * ROT13 — global Thymer plugin.
 *
 * Adds two Command Palette commands:
 *   - "ROT13: Selection"  → ROT13 of the selected text (one or more lines)
 *   - "ROT13: Whole page" → ROT13 of every line in the active page
 *
 * Only textual segments are changed (text, bold, italic, code and the title of
 * titled links). URLs, hashtags, mentions, references, dates and icons are left
 * as they are, so the page keeps working. ROT13 is its own inverse: running the
 * same command again restores the original text.
 *
 * The SDK has no API for the editor selection, so the selection is read from the
 * DOM: Thymer draws it as `.text-selection-self .text-selection` rectangles (and
 * sometimes as a native selection), and every line is a `.listitem[data-guid]`.
 * Opening the Command Palette moves focus away from the editor, so the last
 * selection seen in the editor is remembered and used when the live one is gone.
 *
 * Paste this file into Custom Code as-is (no `export`, no build step needed).
 */

const LISTITEM_SELECTOR = '.listitem[data-guid]';
const SELECTION_HIGHLIGHT_SELECTOR = '.text-selection-self .text-selection';
const STASH_MAX_AGE_MS = 5 * 60 * 1000;

// ---------------------------------------------------------------------------
// Pure logic (no DOM, no Thymer API) — covered by rot13.test.mjs
// ---------------------------------------------------------------------------

/** @param {string} str */
function rot13(str) {
	return str.replace(/[a-zA-Z]/g, (c) => {
		const base = c <= 'Z' ? 65 : 97;
		return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
	});
}

/** Segment types whose `text` is a plain string the user reads. */
const STRING_SEGMENT_TYPES = new Set(['text', 'bold', 'italic', 'code']);

/**
 * The visible, rotatable text of a segment, or null if it must be left alone.
 * @param {{type: string, text: any}} seg
 * @returns {string|null}
 */
function rotatableText(seg) {
	if (STRING_SEGMENT_TYPES.has(seg.type) && typeof seg.text === 'string') return seg.text;
	if (seg.type === 'linkobj' && seg.text && typeof seg.text.title === 'string') return seg.text.title;
	return null;
}

/**
 * Copy of `seg` with its rotatable text replaced by `newText`.
 * @param {{type: string, text: any}} seg
 * @param {string} newText
 */
function withRotatableText(seg, newText) {
	if (seg.type === 'linkobj') return { type: seg.type, text: { ...seg.text, title: newText } };
	return { type: seg.type, text: newText };
}

/**
 * ROT13 of all rotatable text in a line's segments.
 * @param {{type: string, text: any}[]} segments
 * @returns {{segments: {type: string, text: any}[], changed: boolean}}
 */
function rot13AllSegments(segments) {
	let changed = false;
	const out = segments.map((seg) => {
		const text = rotatableText(seg);
		if (text === null) return seg;
		const rotated = rot13(text);
		if (rotated === text) return seg;
		changed = true;
		return withRotatableText(seg, rotated);
	});
	return { segments: out, changed };
}

/**
 * Where each segment's rotatable text starts in the line's rendered text.
 * Segments are searched in order, so decorations the editor renders around them
 * (list numbers, reference titles, date chips…) are skipped over. -1 = not found.
 * The rendered text may lag one ROT13 behind the segments (the DOM is read just
 * after a previous run, before the editor re-rendered); ROT13 keeps lengths and
 * positions, so the rotated form of the segment is searched as a fallback.
 * @param {{type: string, text: any}[]} segments
 * @param {string} renderedText
 * @returns {number[]}
 */
function locateSegments(segments, renderedText) {
	let cursor = 0;
	return segments.map((seg) => {
		const text = rotatableText(seg);
		if (text === null || text === '') return -1;
		let at = renderedText.indexOf(text, cursor);
		if (at < 0) at = renderedText.indexOf(rot13(text), cursor);
		if (at < 0) return -1;
		cursor = at + text.length;
		return at;
	});
}

/**
 * ROT13 of only the characters in [start, end) of the rendered text.
 * @param {{type: string, text: any}[]} segments
 * @param {number[]} positions  result of locateSegments()
 * @param {number} start
 * @param {number} end
 * @returns {{segments: {type: string, text: any}[], changed: boolean}}
 */
function rot13SegmentsInRange(segments, positions, start, end) {
	let changed = false;
	const out = segments.map((seg, i) => {
		const text = rotatableText(seg);
		const pos = positions[i];
		if (text === null || pos < 0) return seg;
		const from = Math.max(start - pos, 0);
		const to = Math.min(end - pos, text.length);
		if (from >= to) return seg;
		const rotated = text.slice(0, from) + rot13(text.slice(from, to)) + text.slice(to);
		if (rotated === text) return seg;
		changed = true;
		return withRotatableText(seg, rotated);
	});
	return { segments: out, changed };
}

// ---------------------------------------------------------------------------
// DOM helpers: turn what the editor shows as selected into per-line offsets
// ---------------------------------------------------------------------------

/**
 * Text nodes that belong to this line itself (not to nested child lines).
 * @param {Element} li
 * @returns {Text[]}
 */
function ownTextNodes(li) {
	/** @type {Text[]} */
	const nodes = [];
	const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
	for (let n = walker.nextNode(); n; n = walker.nextNode()) {
		const parent = n.parentElement;
		if (parent && parent.closest(LISTITEM_SELECTOR) === li) nodes.push(/** @type {Text} */ (n));
	}
	return nodes;
}

/**
 * Character offset of a DOM point within the line's own rendered text.
 * Points before the line give 0, points after it give the full length.
 * @param {Text[]} texts
 * @param {Node} node
 * @param {number} offset
 */
function offsetInLine(texts, node, offset) {
	const point = document.createRange();
	point.setStart(node, offset);
	let idx = 0;
	for (const t of texts) {
		if (t === node) return idx + offset;
		if (point.comparePoint(t, t.length) <= 0) idx += t.length; // t ends at/before the point
		else break;
	}
	return idx;
}

/**
 * @typedef {{guid: string, start: number, end: number, renderedText: string}} LineSelection
 */

/**
 * @param {Map<string, LineSelection>} acc
 * @param {Element} li
 * @param {Text[]} texts
 * @param {number} start
 * @param {number} end
 */
function addLineRange(acc, li, texts, start, end) {
	if (end <= start) return;
	const guid = li.getAttribute('data-guid');
	if (!guid) return;
	const prev = acc.get(guid);
	if (prev) {
		prev.start = Math.min(prev.start, start);
		prev.end = Math.max(prev.end, end);
	} else {
		acc.set(guid, { guid, start, end, renderedText: texts.map((t) => t.data).join('') });
	}
}

/** @param {Element} root */
function selectionFromHighlights(root) {
	/** @type {Map<string, LineSelection>} */
	const acc = new Map();
	const highlights = /** @type {HTMLElement[]} */ (Array.from(root.querySelectorAll(SELECTION_HIGHLIGHT_SELECTOR)));
	if (!highlights.length) return acc;
	const doc = /** @type {any} */ (document);
	// Let hit-testing see through the highlight rectangles to the text below.
	const saved = highlights.map((h) => h.style.pointerEvents);
	highlights.forEach((h) => (h.style.pointerEvents = 'none'));
	try {
		for (const h of highlights) {
			const r = h.getBoundingClientRect();
			if (r.width < 2 || r.height < 1) continue;
			const y = r.top + r.height / 2;
			const a = caretAt(doc, r.left + 1, y);
			const b = caretAt(doc, r.right - 1, y);
			if (!a || !b) continue;
			const li = closestLine(a.node);
			if (!li || closestLine(b.node) !== li) continue;
			const texts = ownTextNodes(li);
			const s = offsetInLine(texts, a.node, a.offset);
			const e = offsetInLine(texts, b.node, b.offset);
			addLineRange(acc, li, texts, Math.min(s, e), Math.max(s, e));
		}
	} finally {
		highlights.forEach((h, i) => (h.style.pointerEvents = saved[i]));
	}
	return acc;
}

/** @param {Element} root */
function selectionFromNative(root) {
	/** @type {Map<string, LineSelection>} */
	const acc = new Map();
	const sel = window.getSelection();
	if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return acc;
	const range = sel.getRangeAt(0);
	for (const li of Array.from(root.querySelectorAll(LISTITEM_SELECTOR))) {
		if (!range.intersectsNode(li)) continue;
		const texts = ownTextNodes(li);
		const s = offsetInLine(texts, range.startContainer, range.startOffset);
		const e = offsetInLine(texts, range.endContainer, range.endOffset);
		addLineRange(acc, li, texts, s, e);
	}
	return acc;
}

/**
 * @param {any} doc
 * @param {number} x
 * @param {number} y
 * @returns {{node: Node, offset: number}|null}
 */
function caretAt(doc, x, y) {
	if (doc.caretPositionFromPoint) {
		const p = doc.caretPositionFromPoint(x, y);
		return p ? { node: p.offsetNode, offset: p.offset } : null;
	}
	if (doc.caretRangeFromPoint) {
		const r = doc.caretRangeFromPoint(x, y);
		return r ? { node: r.startContainer, offset: r.startOffset } : null;
	}
	return null;
}

/**
 * The line's rendered text as the editor shows it now; the copy stored with the
 * selection can be stale. Offsets stay valid either way, since ROT13 keeps length.
 * @param {LineSelection} line
 */
function currentRenderedText(line) {
	const li = document.querySelector(`${LISTITEM_SELECTOR}[data-guid="${CSS.escape(line.guid)}"]`);
	return li ? ownTextNodes(li).map((t) => t.data).join('') : line.renderedText;
}

/** @param {Node|null} node */
function closestLine(node) {
	const el = node && (node.nodeType === Node.ELEMENT_NODE ? /** @type {Element} */ (node) : node.parentElement);
	return el ? el.closest(LISTITEM_SELECTOR) : null;
}

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

class Plugin extends AppPlugin {
	onLoad() {
		/** @type {{lines: LineSelection[], at: number}|null} */
		this.stash = null;

		this.ui.addCommandPaletteCommand({
			label: 'ROT13: Selection',
			icon: 'abc',
			onSelected: () => this.rot13Selection(),
		});
		this.ui.addCommandPaletteCommand({
			label: 'ROT13: Whole page',
			icon: 'file-text',
			onSelected: () => this.rot13Page(),
		});

		// Remember the editor selection before the Command Palette takes focus.
		this.onEditorActivity = () => this.captureSelection();
		this.onEditorActivityLater = () => requestAnimationFrame(() => this.captureSelection());
		document.addEventListener('selectionchange', this.onEditorActivityLater, true);
		window.addEventListener('mouseup', this.onEditorActivityLater, true);
		window.addEventListener('keyup', this.onEditorActivityLater, true);
		window.addEventListener('keydown', this.onEditorActivity, true); // before Ctrl/Cmd+P opens the palette
	}

	onUnload() {
		document.removeEventListener('selectionchange', this.onEditorActivityLater, true);
		window.removeEventListener('mouseup', this.onEditorActivityLater, true);
		window.removeEventListener('keyup', this.onEditorActivityLater, true);
		window.removeEventListener('keydown', this.onEditorActivity, true);
	}

	/** The element of the active panel, or the whole document as a fallback. */
	scanRoot() {
		const panel = this.ui.getActivePanel();
		return (panel && panel.getElement()) || document.body;
	}

	/** @returns {LineSelection[]} */
	readLiveSelection() {
		const root = this.scanRoot();
		let lines = selectionFromHighlights(root);
		if (!lines.size) lines = selectionFromNative(root);
		return Array.from(lines.values());
	}

	captureSelection() {
		try {
			const lines = this.readLiveSelection();
			if (lines.length) {
				this.stash = { lines, at: Date.now() };
			} else if (closestLine(document.activeElement) || closestLine(window.getSelection()?.focusNode || null)) {
				// Caret is back in the editor with nothing selected: forget the old selection.
				this.stash = null;
			}
			// Otherwise focus is elsewhere (e.g. the Command Palette): keep what we had.
		} catch (e) {
			// Never let selection tracking break typing in the editor.
		}
	}

	async rot13Selection() {
		let lines = this.readLiveSelection();
		if (!lines.length && this.stash && Date.now() - this.stash.at < STASH_MAX_AGE_MS) lines = this.stash.lines;
		this.stash = null;

		if (!lines.length) {
			this.toast('Nothing selected', 'Select some text in a page first.');
			return;
		}

		let changed = 0;
		for (const line of lines) {
			const item = await this.data.getLineItem(line.guid);
			if (!item || !item.segments || !item.segments.length) continue;
			const positions = locateSegments(item.segments, currentRenderedText(line));
			const result = rot13SegmentsInRange(item.segments, positions, line.start, line.end);
			if (!result.changed) continue;
			await item.setSegments(/** @type {any} */ (result.segments));
			changed++;
		}
		if (!changed) this.toast('Nothing to change', 'The selection has no letters to rotate.');
	}

	async rot13Page() {
		const panel = this.ui.getActivePanel();
		const record = panel ? panel.getActiveRecord() : null;
		if (!record) {
			this.toast('No page open', 'Open a page first.');
			return;
		}

		const items = await record.getLineItems();
		let changed = 0;
		for (const item of items) {
			if (!item.segments || !item.segments.length) continue;
			const result = rot13AllSegments(item.segments);
			if (!result.changed) continue;
			await item.setSegments(/** @type {any} */ (result.segments));
			changed++;
		}
		this.toast('ROT13', `${changed} line${changed === 1 ? '' : 's'} changed.`);
	}

	/**
	 * @param {string} title
	 * @param {string} message
	 */
	toast(title, message) {
		this.ui.addToaster({ title, message, dismissible: true, autoDestroyTime: 2500 });
	}
}
