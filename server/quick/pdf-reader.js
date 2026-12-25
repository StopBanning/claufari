/* global $, ObjC */
// Run by osascript (JavaScript for Automation), not by Node: reads the text of a PDF with the
// Mac's own PDFKit where the compiled reader (app/PdfText) is not there. Prints
// { pages: [...] } or { error: "a plain sentence" }.

ObjC.import('Quartz');

function run(argv) { // eslint-disable-line no-unused-vars
  const doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0]));
  if (doc.isNil()) return JSON.stringify({ error: 'This file is not a PDF, or it could not be opened.' });
  if (doc.isLocked && !doc.unlockWithPassword('')) return JSON.stringify({ error: 'This PDF is locked with a password.' });
  const pages = [];
  for (let i = 0; i < Number(doc.pageCount); i++) pages.push(ObjC.unwrap(doc.pageAtIndex(i).string) || '');
  return JSON.stringify({ pages });
}
