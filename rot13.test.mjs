// Tests for the pure logic in plugin.js. Run: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('./plugin.js', import.meta.url), 'utf8');
const { rot13, locateSegments, rot13SegmentsInRange, rot13AllSegments } = new Function(
	'AppPlugin',
	`${src}\nreturn { rot13, locateSegments, rot13SegmentsInRange, rot13AllSegments };`,
)(class {});

test('rot13 rotates letters and keeps everything else', () => {
	assert.equal(rot13('Hello, World! 123 àé'), 'Uryyb, Jbeyq! 123 àé');
	assert.equal(rot13(rot13('The Quick Brown Fox')), 'The Quick Brown Fox');
	assert.equal(rot13('azAZ'), 'nmNM');
});

test('whole line: only textual segments change', () => {
	const segs = [
		{ type: 'text', text: 'see ' },
		{ type: 'link', text: 'https://example.com' },
		{ type: 'bold', text: 'bold' },
		{ type: 'hashtag', text: '#tag' },
		{ type: 'linkobj', text: { link: 'https://x.y', title: 'Title' } },
		{ type: 'ref', text: { guid: 'ABC' } },
	];
	const { segments, changed } = rot13AllSegments(segs);
	assert.equal(changed, true);
	assert.deepEqual(segments, [
		{ type: 'text', text: 'frr ' },
		{ type: 'link', text: 'https://example.com' },
		{ type: 'bold', text: 'obyq' },
		{ type: 'hashtag', text: '#tag' },
		{ type: 'linkobj', text: { link: 'https://x.y', title: 'Gvgyr' } },
		{ type: 'ref', text: { guid: 'ABC' } },
	]);
});

test('whole line with no letters reports no change', () => {
	assert.equal(rot13AllSegments([{ type: 'text', text: '123 !' }]).changed, false);
});

test('selection inside one segment', () => {
	const segs = [{ type: 'text', text: 'hello world' }];
	const pos = locateSegments(segs, 'hello world');
	const { segments } = rot13SegmentsInRange(segs, pos, 6, 11);
	assert.deepEqual(segments, [{ type: 'text', text: 'hello jbeyq' }]);
});

test('selection across segments with formatting', () => {
	const segs = [
		{ type: 'text', text: 'abc ' },
		{ type: 'bold', text: 'def' },
		{ type: 'text', text: ' ghi' },
	];
	const pos = locateSegments(segs, 'abc def ghi');
	assert.deepEqual(pos, [0, 4, 7]);
	const { segments } = rot13SegmentsInRange(segs, pos, 2, 9);
	assert.deepEqual(segments, [
		{ type: 'text', text: 'abp ' },
		{ type: 'bold', text: 'qrs' },
		{ type: 'text', text: ' thi' },
	]);
});

test('rendered decorations (list number, ref title) are skipped when locating', () => {
	const segs = [
		{ type: 'text', text: 'go to ' },
		{ type: 'ref', text: { guid: 'X' } },
		{ type: 'text', text: ' now' },
	];
	const rendered = '1.go to My Page now';
	const pos = locateSegments(segs, rendered);
	assert.deepEqual(pos, [2, -1, 15]);
	const { segments } = rot13SegmentsInRange(segs, pos, 0, rendered.length);
	assert.deepEqual(segments, [
		{ type: 'text', text: 'tb gb ' },
		{ type: 'ref', text: { guid: 'X' } },
		{ type: 'text', text: ' abj' },
	]);
});

test('selection outside textual segments changes nothing', () => {
	const segs = [{ type: 'text', text: 'abc' }];
	const { changed } = rot13SegmentsInRange(segs, [0], 3, 5);
	assert.equal(changed, false);
});

test('second run works when the rendered text is stale (still shows the pre-ROT13 text)', () => {
	// After the first run the stored selection can carry the old rendered text,
	// while the line's segments already hold the rotated text.
	const segs = [
		{ type: 'text', text: 'uryyb ' },
		{ type: 'bold', text: 'jbeyq' },
	];
	const staleRendered = 'hello world';
	const pos = locateSegments(segs, staleRendered);
	assert.deepEqual(pos, [0, 6]);
	const { segments, changed } = rot13SegmentsInRange(segs, pos, 0, staleRendered.length);
	assert.equal(changed, true);
	assert.deepEqual(segments, [
		{ type: 'text', text: 'hello ' },
		{ type: 'bold', text: 'world' },
	]);
});
