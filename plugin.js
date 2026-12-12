/**
 * ROT13 — plugin globale per Thymer.
 *
 * Aggiunge due comandi alla Command Palette:
 *   - "ROT13: Selection"  → ROT13 del testo selezionato (una o più righe)
 *   - "ROT13: Whole page" → ROT13 di tutte le righe della pagina attiva
 *
 * Cambia solo i segmenti di testo (testo, grassetto, corsivo, codice e il titolo
 * dei link con titolo). URL, hashtag, menzioni, riferimenti, date e icone restano
 * invariati, così la pagina continua a funzionare. ROT13 è l'inverso di se stesso:
 * rilanciare lo stesso comando ripristina il testo originale.
 *
 * L'SDK non ha un'API per la selezione dell'editor, quindi la selezione si legge
 * dal DOM: Thymer la disegna come rettangoli `.text-selection-self .text-selection`
 * (a volte anche come selezione nativa) e ogni riga è un `.listitem[data-guid]`.
 * Aprire la Command Palette toglie il focus all'editor, quindi il plugin ricorda
 * l'ultima selezione vista nell'editor e la usa quando quella attuale non c'è più.
 *
 * Incolla questo file in Custom Code così com'è (senza `export`, non serve build).
 */

const LISTITEM_SELECTOR = '.listitem[data-guid]';
const SELECTION_HIGHLIGHT_SELECTOR = '.text-selection-self .text-selection';
const STASH_MAX_AGE_MS = 5 * 60 * 1000;

// ---------------------------------------------------------------------------
// Logica pura (niente DOM, niente API di Thymer) — coperta da rot13.test.mjs
// ---------------------------------------------------------------------------

/** @param {string} str */
function rot13(str) {
	return str.replace(/[a-zA-Z]/g, (c) => {
		const base = c <= 'Z' ? 65 : 97;
		return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
	});
}

/** Tipi di segmento il cui `text` è una stringa che l'utente legge. */
const STRING_SEGMENT_TYPES = new Set(['text', 'bold', 'italic', 'code']);

/**
 * Il testo visibile e ruotabile di un segmento, o null se va lasciato com'è.
 * @param {{type: string, text: any}} seg
 * @returns {string|null}
 */
function rotatableText(seg) {
	if (STRING_SEGMENT_TYPES.has(seg.type) && typeof seg.text === 'string') return seg.text;
	if (seg.type === 'linkobj' && seg.text && typeof seg.text.title === 'string') return seg.text.title;
	return null;
}

/**
 * Copia di `seg` con il testo ruotabile sostituito da `newText`.
 * @param {{type: string, text: any}} seg
 * @param {string} newText
 */
function withRotatableText(seg, newText) {
	if (seg.type === 'linkobj') return { type: seg.type, text: { ...seg.text, title: newText } };
	return { type: seg.type, text: newText };
}

/**
 * ROT13 di tutto il testo ruotabile nei segmenti di una riga.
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
 * Dove inizia il testo ruotabile di ogni segmento nel testo visualizzato della riga.
 * I segmenti vengono cercati in ordine, così si saltano le decorazioni che l'editor
 * disegna intorno (numeri di lista, titoli dei riferimenti, date…). -1 = non trovato.
 * @param {{type: string, text: any}[]} segments
 * @param {string} renderedText
 * @returns {number[]}
 */
function locateSegments(segments, renderedText) {
	let cursor = 0;
	return segments.map((seg) => {
		const text = rotatableText(seg);
		if (text === null || text === '') return -1;
		const at = renderedText.indexOf(text, cursor);
		if (at < 0) return -1;
		cursor = at + text.length;
		return at;
	});
}

/**
 * ROT13 dei soli caratteri in [start, end) del testo visualizzato.
 * @param {{type: string, text: any}[]} segments
 * @param {number[]} positions  risultato di locateSegments()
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
// Funzioni DOM: trasformano ciò che l'editor mostra come selezionato in offset per riga
// ---------------------------------------------------------------------------

/**
 * I nodi di testo che appartengono alla riga stessa (non alle righe figlie annidate).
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
 * Offset in caratteri di un punto del DOM nel testo visualizzato della riga.
 * Un punto prima della riga dà 0, un punto dopo la riga dà la lunghezza intera.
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
		if (point.comparePoint(t, t.length) <= 0) idx += t.length; // t finisce prima del punto (o sul punto)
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
	// Fa sì che l'hit-testing passi attraverso i rettangoli di selezione e trovi il testo sotto.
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

		// Ricorda la selezione dell'editor prima che la Command Palette prenda il focus.
		this.onEditorActivity = () => this.captureSelection();
		this.onEditorActivityLater = () => requestAnimationFrame(() => this.captureSelection());
		document.addEventListener('selectionchange', this.onEditorActivityLater, true);
		window.addEventListener('mouseup', this.onEditorActivityLater, true);
		window.addEventListener('keyup', this.onEditorActivityLater, true);
		window.addEventListener('keydown', this.onEditorActivity, true); // prima che Ctrl/Cmd+P apra la palette
	}

	onUnload() {
		document.removeEventListener('selectionchange', this.onEditorActivityLater, true);
		window.removeEventListener('mouseup', this.onEditorActivityLater, true);
		window.removeEventListener('keyup', this.onEditorActivityLater, true);
		window.removeEventListener('keydown', this.onEditorActivity, true);
	}

	/** L'elemento del pannello attivo, o in mancanza l'intero documento. */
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
				// Il cursore è tornato nell'editor senza selezione: dimentica la selezione precedente.
				this.stash = null;
			}
			// Altrimenti il focus è altrove (es. nella Command Palette): tieni quella salvata.
		} catch (e) {
			// Il tracciamento della selezione non deve mai bloccare la scrittura nell'editor.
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
			const positions = locateSegments(item.segments, line.renderedText);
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
