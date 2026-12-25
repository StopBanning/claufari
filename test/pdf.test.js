'use strict';
// Reading PDFs: the per-page text the Mac's PDF reader returns, laid out and cut like
// get_page_text's other answers, and the reader itself on a real file.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { formatPages, extractPdf } = require('../server/lib/pdf');
const { makePdf } = require('./pdf-fixture');

test('pages are numbered and kept in order', () => {
  const r = formatPages(['alpha words', 'beta words'], {});
  assert.match(r.text, /--- Page 1 of 2 ---\nalpha words\n\n--- Page 2 of 2 ---\nbeta words/);
  assert.strictEqual(r.truncated, false);
});

test('a long PDF is cut at max_chars and says where to go on', () => {
  const pages = Array.from({ length: 30 }, (_, i) => `page ${i + 1} ` + 'x'.repeat(200));
  const r = formatPages(pages, { maxChars: 1000 });
  assert.strictEqual(r.truncated, true);
  assert.ok(r.text.length <= 1000);
  const next = formatPages(pages, { maxChars: 1000, offset: r.end });
  assert.strictEqual(next.start, r.end);
  assert.ok(next.text.length > 0 && !next.text.startsWith('--- Page 1 of'));
});

test('a cut is exactly max_chars long, and the next part starts where it ended', () => {
  const pages = Array.from({ length: 30 }, (_, i) => `page ${i + 1} ` + 'abcdefghij'.repeat(20));
  const all = formatPages(pages, { maxChars: 1000000 }).text;
  const first = formatPages(pages, { maxChars: 1000 });
  assert.strictEqual(first.text.length, 1000);
  assert.strictEqual(first.text, all.slice(0, 1000));
  const second = formatPages(pages, { maxChars: 1000, offset: first.end });
  assert.strictEqual(second.text, all.slice(1000, 2000));
});

test('max_chars is kept between 500 and 1,000,000', () => {
  const big = ['y'.repeat(1200000)];
  assert.strictEqual(formatPages(big, { maxChars: 5000000 }).text.length, 1000000);
  assert.strictEqual(formatPages(big, { maxChars: 10 }).text.length, 500);
  assert.strictEqual(formatPages(big, {}).text.length, 50000);
});

test('from starts at a phrase, and says so when the phrase is not there', () => {
  const r = formatPages(['intro', 'the Results section', 'end'], { from: 'results section' });
  assert.match(r.text, /^Results section/);
  assert.ok(formatPages(['intro'], { from: 'nowhere' }).notFound);
});

test('pages with no text say so instead of returning nothing', () => {
  const r = formatPages(['', '  '], {});
  assert.match(r.text, /no text layer/i);
});

test('the Mac PDF reader returns the text of every page', { skip: !process.env.CIS_PDF_TEXT && 'CIS_PDF_TEXT not set (scripts/build-rig.sh builds build/pdftext)' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfr-pdf-'));
  const file = path.join(dir, 'two.pdf');
  fs.writeFileSync(file, makePdf(['First page words', 'Second page words']));
  const r = await extractPdf(file);
  assert.deepStrictEqual(r.pages.map((p) => p.trim()), ['First page words', 'Second page words']);
  fs.writeFileSync(file, 'not a pdf');
  await assert.rejects(extractPdf(file), /not a PDF|could not be opened/i);
  fs.rmSync(dir, { recursive: true });
});

test('without the compiled reader the Mac itself reads the PDF', { skip: process.platform !== 'darwin' && 'macOS only' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cis-pdf-'));
  const before = { text: process.env.CIS_PDF_TEXT, app: process.env.CIS_APP };
  delete process.env.CIS_PDF_TEXT;
  process.env.CIS_APP = path.join(dir, 'none.app');
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (before.text === undefined) delete process.env.CIS_PDF_TEXT; else process.env.CIS_PDF_TEXT = before.text;
    if (before.app === undefined) delete process.env.CIS_APP; else process.env.CIS_APP = before.app;
  });
  const file = path.join(dir, 'a "b".pdf');
  fs.writeFileSync(file, makePdf(['First page here', 'Second page there']));
  const { pages } = await extractPdf(file);
  assert.strictEqual(pages.length, 2);
  assert.match(pages[0], /First page here/);
  assert.match(pages[1], /Second page there/);
  fs.writeFileSync(file, 'hello');
  await assert.rejects(extractPdf(file), /not a PDF/);
});

test('from lands on the phrase even after letters that lower-case to two characters', () => {
  // "İ" lower-cases to "i" plus a combining dot: two characters for one.
  const r = formatPages(['İİİİİİİİİİ then the Results section'], { from: 'results section' });
  assert.match(r.text, /^Results section/, JSON.stringify(r.text.slice(0, 40)));
});

test('from finds a phrase at the end of a long PDF at once', () => {
  // The search once re-read all the text so far for every letter: 240 pages took seconds, 500 took minutes.
  const pages = Array.from({ length: 240 }, (_, i) => `Page ${i}  lorem \n ipsum dolor sit amet. `.repeat(70));
  const began = Date.now();
  const r = formatPages(pages, { from: 'page 239 lorem ipsum' });
  const ms = Date.now() - began;
  assert.match(r.text, /^Page 239 {2}lorem/);
  assert.ok(ms < 1000, `took ${ms} ms`);
});
