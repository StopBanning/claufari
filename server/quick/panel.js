/* global $, ObjC */
// Run by osascript (JavaScript for Automation), not by Node: a small window that asks the person
// something for the quick start, which has no app to show one. It looks and works like the app's
// own (app/App/main.swift): on the display in use, above other windows, without taking the
// keyboard. No web page and none of Claude's tools can reach it.
//
//   osascript -l JavaScript panel.js --approve <site>   prints once, always, keep or none
//   osascript -l JavaScript panel.js --stopped          prints resume, resume-ask or none
//   osascript -l JavaScript panel.js --boxes            prints not-now; the bridge closes it once done
//
// "resume-ask": go on, and ask about every website again. What it is given is shown, never run.

ObjC.import('AppKit');
ObjC.import('stdlib');
ObjC.import('unistd');

const BOXES = {
  title: 'Two boxes to tick in Safari',
  how: 'Open Safari, press Command-comma',
  asks: 'Safari then asks whether you are sure, and for your password or Touch ID.',
  boxes: ['\u2610 Advanced > Show features for web developers', '\u2610 Developer > Allow JavaScript from Apple Events'],
  means: 'The second box also lets other apps you have allowed to control Safari run code in any tab you are signed in to. You can untick it any time; Claufari then stops working.',
};

function make([kind, site]) {
  const stopped = kind === '--stopped';
  const boxes = kind === '--boxes';
  const panel = $.NSPanel.alloc.initWithContentRectStyleMaskBackingDefer($.NSMakeRect(0, 0, 440, stopped ? 132 : boxes ? 268 : 168),
    $.NSWindowStyleMaskTitled | $.NSWindowStyleMaskClosable | $.NSWindowStyleMaskNonactivatingPanel, $.NSBackingStoreBuffered, false);
  panel.title = 'Claufari';
  panel.level = $.NSFloatingWindowLevel;
  panel.floatingPanel = true;
  panel.hidesOnDeactivate = false;
  panel.becomesKeyOnlyIfNeeded = true;
  panel.releasedWhenClosed = false;
  panel.collectionBehavior = $.NSWindowCollectionBehaviorCanJoinAllSpaces | $.NSWindowCollectionBehaviorFullScreenAuxiliary;

  const texts = [];
  const text = (words, y, size, bold, color, lines) => {
    const label = $.NSTextField.labelWithString($(words));
    label.font = bold ? $.NSFont.systemFontOfSizeWeight(size, $.NSFontWeightSemibold) : $.NSFont.systemFontOfSize(size);
    if (color) label.textColor = color;
    label.lineBreakMode = lines ? $.NSLineBreakByWordWrapping : $.NSLineBreakByTruncatingMiddle;
    label.usesSingleLineMode = !lines;
    label.frame = $.NSMakeRect(20, y, 400, lines ? lines * (size + 4) : size + 8);
    panel.contentView.addSubview(label);
    texts.push(label);
  };
  if (stopped) text('Claude is stopped in Safari.', 92, 17, true);
  else if (boxes) {
    text(BOXES.title, 228, 17, true);
    text(BOXES.how, 200, 13, false, $.NSColor.secondaryLabelColor);
    text(BOXES.boxes[0], 174, 13, false);
    text(BOXES.boxes[1], 150, 13, false);
    text(BOXES.asks, 129, 11, false, $.NSColor.secondaryLabelColor);
    text(BOXES.means, 72, 11, false, $.NSColor.secondaryLabelColor, 3);
  }
  else {
    text('Claude wants to click and type on', 132, 13, false, $.NSColor.secondaryLabelColor);
    text(String(site || '').slice(0, 80), 102, 19, true);
    text('Until you allow it, Claude can only read this site.', 74, 11, false, $.NSColor.tertiaryLabelColor);
  }
  let tick = null;
  if (stopped) {
    tick = $.NSButton.checkboxWithTitleTargetAction('Ask me about every website again', null, null);
    tick.frame = $.NSMakeRect(18, 62, 400, 20);
    panel.contentView.addSubview(tick);
  }

  const choices = boxes ? [['Not now', 'not-now']] : stopped ? [['Keep stopped', 'none'], ['Let Claude continue', 'resume']] : [['Keep read-only', 'keep'], ['Once', 'once'], ['Always', 'always']];
  const buttons = [];
  const started = Date.now();
  const answer = (word) => {
    $.NSFileHandle.fileHandleWithStandardOutput.writeData($(word + '\n').dataUsingEncoding($.NSUTF8StringEncoding));
    $.exit(0);
  };
  ObjC.registerSubclass({
    name: 'ClaufariPanelAnswers',
    methods: {
      'choose:': { types: ['void', ['id']], implementation: (sender) => {
        const word = choices[Number(sender.tag)][1];
        answer(word === 'resume' && Number(tick.state) === 1 ? 'resume-ask' : word);
      } },
      'windowWillClose:': { types: ['void', ['id']], implementation: () => answer(boxes ? 'not-now' : 'none') },
      // A short pause before the buttons work, so a click already on its way to something else
      // cannot grant anything.
      'wake:': { types: ['void', ['id']], implementation: () => { for (const b of buttons) b.enabled = true; } },
      // If the bridge has gone, or nobody answers a site question for a long time, it is moot.
      'watch:': { types: ['void', ['id']], implementation: () => { if (Number($.getppid()) === 1 || (!stopped && !boxes && Date.now() - started > 600000)) answer('none'); } },
    },
  });
  const target = $.ClaufariPanelAnswers.alloc.init;
  panel.delegate = target;
  const width = boxes ? 110 : (400 - 8 * (choices.length - 1)) / choices.length;
  choices.forEach(([title], i) => {
    const b = $.NSButton.buttonWithTitleTargetAction($(title), target, 'choose:');
    b.tag = i;
    b.frame = $.NSMakeRect(boxes ? 310 : 20 + i * (width + 8), 18, width, 30);
    b.enabled = false;
    if (!boxes && i === choices.length - 1) b.bezelColor = $.NSColor.systemOrangeColor;
    panel.contentView.addSubview(b);
    buttons.push(b);
  });
  return { panel, texts, buttons, tick, target };
}

// Should the window kit fail one day, a plain dialog asks the same.
function plain([kind, site]) {
  const app = Application.currentApplication();
  app.includeStandardAdditions = true;
  const stopped = kind === '--stopped';
  const boxes = kind === '--boxes';
  const words = boxes ? [BOXES.title, '', BOXES.how, ...BOXES.boxes, BOXES.asks, '', BOXES.means].join('\n') : stopped ? 'Claude is stopped in Safari.' : `Claude wants to click and type on\n${String(site || '').slice(0, 80)}\n\nUntil you allow it, Claude can only read this site.`;
  const buttons = boxes ? ['Not now'] : stopped ? ['Keep stopped', 'Let Claude continue'] : ['Keep read-only', 'Once', 'Always'];
  const said = { 'Not now': 'not-now', 'Let Claude continue': 'resume', 'Keep read-only': 'keep', Once: 'once', Always: 'always' };
  try { return said[app.displayDialog(words, { buttons, defaultButton: buttons[0], withTitle: 'Claufari', givingUpAfter: 600 }).buttonReturned] || 'none'; } catch (e) { return 'none'; }
}

// The two boxes are in Safari's settings, which open around the middle of the screen, and this
// window stays on top of them: so it goes into the corner. The questions belong in the middle.
function place(kind, area, size) {
  if (kind === '--boxes') return { x: area.origin.x + 16, y: area.origin.y + 16 };
  return { x: area.origin.x + (area.size.width - size.width) / 2, y: area.origin.y + area.size.height * 0.82 - size.height };
}

function run(argv) { // eslint-disable-line no-unused-vars
  const app = $.NSApplication.sharedApplication;
  let made;
  try {
    app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
    made = make(argv);
    // The display the pointer is on is the one the person is using.
    const mouse = $.NSEvent.mouseLocation;
    let screen = $.NSScreen.mainScreen;
    for (const s of ObjC.unwrap($.NSScreen.screens)) if ($.NSMouseInRect(mouse, s.frame, false)) screen = s;
    const at = place(argv[0], screen.visibleFrame, made.panel.frame.size);
    made.panel.setFrameOrigin($.NSMakePoint(at.x, at.y));
    made.panel.orderFrontRegardless;
    $.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(0.5, made.target, 'wake:', null, false);
    $.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(2, made.target, 'watch:', null, true);
  } catch (e) { return plain(argv); }
  app.run;
  return 'none';
}
