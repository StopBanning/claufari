// Registered dynamically for the page's own world at document start.
document.documentElement.setAttribute('data-early', 'ran:' + typeof window.pageGlobal + ':' + document.readyState);
