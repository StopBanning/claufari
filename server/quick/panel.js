/* global $, ObjC */
// Run by osascript (JavaScript for Automation), not by Node: a small window that asks the person
// something for the quick start, which has no app to show one. It looks and works like the app's
// own (app/App/main.swift): on the display in use, above other windows, without taking the
// keyboard. No web page and none of Claude's tools can reach it.
//
//   osascript -l JavaScript panel.js --approve <site>   prints once, always, keep or none
//   osascript -l JavaScript panel.js --stopped          prints resume, resume-ask or none
//
// "resume-ask": go on, and ask about every website again. What it is given is shown, never run.

ObjC.import('AppKit');
ObjC.import('stdlib');
ObjC.import('unistd');

function make([kind, site]) {
  const stopped = kind === '--stopped';
  const panel = $.NSPanel.alloc.initWithContentRectStyleMaskBackingDefer($.NSMakeRect(0, 0, 440, stopped ? 132 : 168),
    $.NSWindowStyleMaskTitled | $.NSWindowStyleMaskClosable | $.NSWindowStyleMaskNonactivatingPanel, $.NSBackingStoreBuffered, false);
  panel.title = 'Claufari';
  panel.level = $.NSFloatingWindowLevel;
  panel.floatingPanel = true;
  panel.hidesOnDeactivate = false;
  panel.becomesKeyOnlyIfNeeded = true;
  panel.releasedWhenClosed = false;
  panel.collectionBehavior = $.NSWindowCollectionBehaviorCanJoinAllSpaces | $.NSWindowCollectionBehaviorFullScreenAuxiliary;

  const texts = [];
  const text = (words, y, size, bold, color) => {
    const label = $.NSTextField.labelWithString($(words));
    label.font = bold ? $.NSFont.systemFontOfSizeWeight(size, $.NSFontWeightSemibold) : $.NSFont.systemFontOfSize(size);
    if (color) label.textColor = color;
    label.lineBreakMode = $.NSLineBreakByTruncatingMiddle;
    label.frame = $.NSMakeRect(20, y, 400, size + 8);
    panel.contentView.addSubview(label);
    texts.push(label);
  };
  if (stopped) text('Claude is stopped in Safari.', 92, 17, true);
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

  const choices = stopped ? [['Keep stopped', 'none'], ['Let Claude continue', 'resume']] : [['Keep read-only', 'keep'], ['Once', 'once'], ['Always', 'always']];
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
      'windowWillClose:': { types: ['void', ['id']], implementation: () => answer('none') },
      // A short pause before the buttons work, so a click already on its way to something else
      // cannot grant anything.
      'wake:': { types: ['void', ['id']], implementation: () => { for (const b of buttons) b.enabled = true; } },
      // If the bridge has gone, or nobody answers a site question for a long time, it is moot.
      'watch:': { types: ['void', ['id']], implementation: () => { if (Number($.getppid()) === 1 || (!stopped && Date.now() - started > 600000)) answer('none'); } },
    },
  });
  const target = $.ClaufariPanelAnswers.alloc.init;
  panel.delegate = target;
  const width = (400 - 8 * (choices.length - 1)) / choices.length;
  choices.forEach(([title], i) => {
    const b = $.NSButton.buttonWithTitleTargetAction($(title), target, 'choose:');
    b.tag = i;
    b.frame = $.NSMakeRect(20 + i * (width + 8), 18, width, 30);
    b.enabled = false;
    if (i === choices.length - 1) b.bezelColor = $.NSColor.systemOrangeColor;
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
  const words = stopped ? 'Claude is stopped in Safari.' : `Claude wants to click and type on\n${String(site || '').slice(0, 80)}\n\nUntil you allow it, Claude can only read this site.`;
  const buttons = stopped ? ['Keep stopped', 'Let Claude continue'] : ['Keep read-only', 'Once', 'Always'];
  const said = { 'Let Claude continue': 'resume', 'Keep read-only': 'keep', Once: 'once', Always: 'always' };
  try { return said[app.displayDialog(words, { buttons, defaultButton: buttons[0], withTitle: 'Claufari', givingUpAfter: 600 }).buttonReturned] || 'none'; } catch (e) { return 'none'; }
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
    const area = screen.visibleFrame;
    const size = made.panel.frame.size;
    made.panel.setFrameOrigin($.NSMakePoint(area.origin.x + (area.size.width - size.width) / 2, area.origin.y + area.size.height * 0.82 - size.height));
    made.panel.orderFrontRegardless;
    $.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(0.5, made.target, 'wake:', null, false);
    $.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(2, made.target, 'watch:', null, true);
  } catch (e) { return plain(argv); }
  app.run;
  return 'none';
}
