(() => {
  const B = globalThis.browser || globalThis.chrome;
  try { document.documentElement.setAttribute('data-probe-cs', 'loaded:' + typeof B + ':' + typeof (B && B.runtime && B.runtime.onMessage)); } catch (e) {}
  async function run() {
    const out = {};
    out.href = location.href;
    out.hasFocus = document.hasFocus();
    out.visibility = document.visibilityState;
    out.pageGlobalFromIsolated = typeof window.pageGlobal;
    try {
      const s = document.createElement('script');
      s.textContent = "document.documentElement.setAttribute('data-probe-inline', typeof window.pageGlobal + ':' + (function(){try{return eval('1+1')}catch(e){return 'evalerr:'+e.name}})())";
      (document.head || document.documentElement).appendChild(s);
      s.remove();
      out.inlineInjection = document.documentElement.getAttribute('data-probe-inline');
    } catch (e) { out.inlineInjection = 'throw:' + e; }
    out.srcInjection = await new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = B.runtime.getURL('probe-page.js');
      s.onload = () => resolve('loaded:' + document.documentElement.getAttribute('data-probe-src'));
      s.onerror = () => resolve('error');
      (document.head || document.documentElement).appendChild(s);
      setTimeout(() => resolve('timeout'), 3000);
    });
    try { out.evalIsolated = String(eval('40+2')); } catch (e) { out.evalIsolated = 'err:' + e.name + ':' + e.message; }
    try { out.functionIsolated = String(new Function('return 40+3')()); } catch (e) { out.functionIsolated = 'err:' + e.name + ':' + e.message; }
    try { setTimeout("document.documentElement.setAttribute('data-probe-timeout','ran')", 0); out.setTimeoutString = 'scheduled'; } catch (e) { out.setTimeoutString = 'err:' + e.name; }
    const input = document.getElementById('text');
    if (input) {
      input.focus();
      out.activeIsInput = document.activeElement === input;
      let ok;
      try { ok = document.execCommand('insertText', false, 'hello'); } catch (e) { ok = 'throw:' + e; }
      out.execCommandInsertText = ok;
      out.inputValueAfterExec = input.value;
      const ed = document.getElementById('editable');
      ed.focus();
      let ok2;
      try { ok2 = document.execCommand('insertText', false, 'rich'); } catch (e) { ok2 = 'throw:' + e; }
      out.execCommandEditable = ok2;
      out.editableText = ed.textContent;
      const check = document.getElementById('check');
      check.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      out.checkboxAfterSyntheticClick = check.checked;
      document.getElementById('link').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      out.hashAfterLinkClick = location.hash;
      // File input: can an extension hand a file to a page without the picker?
      try {
        const fi = document.getElementById('file');
        const dt = new DataTransfer();
        dt.items.add(new File(['hello file'], 'probe.txt', { type: 'text/plain' }));
        fi.files = dt.files;
        fi.dispatchEvent(new Event('change', { bubbles: true }));
        out.fileInputSet = fi.files.length + ':' + (fi.files[0] && fi.files[0].name);
      } catch (e) { out.fileInputSet = 'err:' + e.name + ':' + e.message; }
    }
    await new Promise((r) => setTimeout(r, 150));
    out.timeoutStringRan = document.documentElement.getAttribute('data-probe-timeout');
    out.pageEvents = document.documentElement.getAttribute('data-events');
    return out;
  }
  B.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.cmd !== 'probe-run') return;
    run().then((r) => sendResponse(r), (e) => sendResponse({ error: String(e) }));
    return true;
  });
})();
