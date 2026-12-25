'use strict';
// Reading a PDF for get_page_text. The extension fetches the file inside the page (so the
// person's sign-in comes along), the bridge hands the bytes here, and a small tool in the
// app (app/PdfText) reads each page's text with Apple's PDFKit. Nothing leaves the Mac.

const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// The reader: named by tests, else the one inside the app this server runs from, else the
// installed app's.
function readerPath() {
  if (process.env.CIS_PDF_TEXT) return process.env.CIS_PDF_TEXT;
  const candidates = [
    path.resolve(__dirname, '..', '..', '..', 'Helpers', 'pdftext'),
    path.join(process.env.CIS_APP || path.join(os.homedir(), 'Applications', 'Claufari.app'), 'Contents', 'Helpers', 'pdftext'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || '';
}

// { pages: [string, ...] } for the PDF at `file`, or a rejection with a plain sentence.
function extractPdf(file) {
  const reader = readerPath();
  // Without the app (the quick start) the Mac's own scripting reads it, a little slower.
  const [command, args] = reader ? [reader, [file]] : ['/usr/bin/osascript', ['-l', 'JavaScript', path.join(__dirname, '..', 'quick', 'pdf-reader.js'), file]];
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 60000, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) return reject(new Error(String(stderr || '').trim() || (error.killed ? 'Reading the PDF took over a minute.' : error.message)));
      try {
        const doc = JSON.parse(String(stdout));
        if (doc.error) return reject(new Error(String(doc.error)));
        if (!Array.isArray(doc.pages)) throw new Error('no pages');
        resolve({ pages: doc.pages.map((p) => String(p || '')) });
      } catch (e) {
        reject(new Error('The PDF reader gave an answer that could not be read.'));
      }
    });
  });
}

const fold = (s) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ');

// The pages laid out as one text, numbered, then cut the way get_page_text cuts a web page:
// { text, start, end, total, truncated } or { notFound, total }.
function formatPages(pages, opts) {
  const o = opts || {};
  const maxChars = Math.max(500, Math.min(Number(o.maxChars) || 50000, 1000000));
  const n = pages.length;
  let full;
  if (!pages.some((p) => p.trim())) {
    full = `(This PDF has ${n} page${n === 1 ? '' : 's'} but no text layer: it is probably scanned images. Take a screenshot to read it.)`;
  } else {
    full = pages.map((p, i) => `--- Page ${i + 1} of ${n} ---\n${p.replace(/[ \t]+\n/g, '\n').trim()}`).join('\n\n');
  }
  const total = full.length;
  let start = 0;
  if (o.from != null && String(o.from).trim()) {
    // Find the phrase ignoring case and how the spaces fall, then map back to a real position.
    const want = fold(String(o.from).trim());
    let folded = '';
    const map = [];
    let gap = false; // the last letter kept was a space (asking `folded` re-reads all of it each time)
    for (let i = 0; i < full.length; i++) {
      const c = /\s/.test(full[i]) ? ' ' : full[i];
      if (c === ' ' && gap) continue;
      gap = c === ' ';
      // One character can lower-case to two ("İ" is "i" and a dot): each maps back to it.
      const f = fold(c);
      folded += f;
      for (let k = 0; k < f.length; k++) map.push(i);
    }
    const at = folded.indexOf(want);
    if (at < 0) return { notFound: String(o.from), total };
    start = map[at];
  } else if (Number(o.offset) > 0) {
    start = Math.min(Math.floor(Number(o.offset)), total);
  }
  const end = Math.min(start + maxChars, total);
  return { text: full.slice(start, end), start, end, total, truncated: end < total };
}

module.exports = { extractPdf, formatPages, readerPath };
