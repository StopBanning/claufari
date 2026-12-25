/* global $, ObjC */
// Run by osascript: loads server/quick/panel.js, builds its window without letting it be seen, says
// what it shows, and presses one of its buttons the way AppKit does.
//   osascript -l JavaScript quick-panel-driver.js <panel.js> <button title, "close" or ""> <arguments>
ObjC.import('Foundation');

function run(argv) { // eslint-disable-line no-unused-vars
  const [file, press, ...args] = argv;
  const source = ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError(file, $.NSUTF8StringEncoding, null));
  const make = new Function(source + '\nreturn make;')();
  const made = make(args);
  const shown = { texts: made.texts.map((t) => ObjC.unwrap(t.stringValue)), buttons: made.buttons.map((b) => ObjC.unwrap(b.title)), enabled: made.buttons.map((b) => !!b.isEnabled) };
  $.NSFileHandle.fileHandleWithStandardError.writeData($(JSON.stringify(shown)).dataUsingEncoding($.NSUTF8StringEncoding));
  if (press === 'close') { made.panel.close; return; }
  for (const b of made.buttons) if (ObjC.unwrap(b.title) === press) { b.setEnabled(true); if (made.tick) made.tick.state = args[0] === '--stopped' && args[1] === 'tick' ? 1 : 0; b.performClick(null); }
}
