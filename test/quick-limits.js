'use strict';
// What the quick start (server/quick) does not do, by harness section and check. With QUICK=1 a
// check named here may fail: it is printed as LIMIT and not counted. Any other failure is one.
// A check that ends in "*" stands for every check of its section.

const LATER = 'not built yet'; // these go as the parts are built
const FRAMES = 'Safari gives no way into frames from other sites';
const EARLY = 'nothing can run ahead of a page\'s own first scripts';
const BUTTON = 'there is no toolbar button; the window after a Stop can take kept answers back';
const OWN = 'it works only in windows it opened, so nothing is shared with it and it needs no never-list for early scripts';

module.exports = {
  'batch, resize, sessions': {
    'the test browser\'s windows have one size; checked in real Safari': ['resize_window', 'screenshots follow the new size'],
  },
  'site permissions': {
    [BUTTON]: [
      'the popup lists the site that was always allowed', 'a real click reaches Remove', 'after a real click on Remove the site is read-only again',
      'a scripted click cannot switch "Allow everything" on', 'a real click switches "Allow everything" on',
      'with "Allow everything" on, a site nobody allowed can be acted on', 'a real click on its words reaches the switch',
    ],
  },
  'the approval panel and the visible pointer': { [LATER]: ['the popup offers all six pointer styles', 'a real click reaches a pointer style', 'a real click on a style changes the pointer'] },
  'nothing is left behind': { [LATER]: ['an approval window closes when the session that asked has gone', 'the popup offers "Close everything Claude has open"', 'nothing is left behind: no exception'] },
  'command line': { 'it does not update itself; it names a newer release': ['doctor reports updating by itself: on and when it last checked, a failed update, or off'] },
  'extension reload': { 'there is no extension to reload': ['the harness reloaded the extension'] },
  'Safari profiles': { 'there is one copy of it, whatever profiles Safari has': ['*'] },
  'waiting and change reports': { [FRAMES]: ['wait_for sees text inside a frame from another site'] },
  'emulate media': { [EARLY]: ['... tells the page\'s own listeners it changed'] },
  'background pages stay alive': { [EARLY]: ['repeating timers keep firing in a hidden page', 'animation frames keep coming in a hidden page'] },
  'what practice sites tripped on': { [EARLY]: ['a drag reaches a game that reads the mouse once per frame', 'a drag can hold at the end before letting go'] },
  'what the page\'s requests returned': {
    [EARLY]: ['a request the page made while it was still loading is shown too'],
    [OWN]: [
      'in a tab of the person\'s own, the recorder drops what it saw and takes itself out',
      'a never-listed site gets no early start at all, while a site beside it does',
      'while a tab is shared Claude sees its requests; once it is not, the hook has left it entirely',
      '... and the look Claude\'s click gave it (the page\'s :hover styles) is gone too',
      'sharing it again shows nothing the person did in between',
      '... and the hook is back in it at once: what Claude does there is seen again',
    ],
  },
  'real clicks': { 'Safari counts what its remote control does as done by the person': ['... and a simulated one is not a user gesture', '... and the field there now holds real focus'] },
};
