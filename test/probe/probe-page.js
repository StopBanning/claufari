// Loaded into the page's own world through a <script src> pointing at the extension.
document.documentElement.setAttribute('data-probe-src', typeof window.pageGlobal + ':' + (function () {
  try { return eval('1+1'); } catch (e) { return 'evalerr:' + e.name; }
})());
