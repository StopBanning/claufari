'use strict';
// The words a click result adds when a real click fell back to a simulated one. Every reason the
// helper or the bridge can give must read as plain words, never as an internal code.
//
//   node --test test/ax-why.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'extension', 'background.js'), 'utf8');
const start = src.indexOf('  function axWhy(');
const end = src.indexOf('\n  }\n', start);
// A fresh copy each time. Each chat (the first argument) hears a reason once in a row.
// eslint-disable-next-line no-new-func
const fresh = () => new Function(`${src.slice(start, end + 4)}; return axWhy;`)();

test('every fallback reason is said in plain words', () => {
  const reasons = ['helper-timeout', 'not-allowed', 'helper-not-installed', 'helper-unavailable', 'safari-not-running', 'element-not-found', 'press-refused', 'something-new'];
  for (const reason of reasons) {
    const said = fresh()({}, reason, '');
    assert.ok(said.length > 10, reason);
    assert.ok(!said.includes(reason) || reason === 'something-new', `${reason} shows its code: ${said}`);
  }
});

test('a helper that answered late does not sound like a failed click', () => {
  const said = fresh()({}, 'helper-timeout', '');
  assert.match(said, /simulated/);
  assert.doesNotMatch(said, /fail|error|timeout/i);
});

test('each chat hears the reason once, whatever other chats heard', () => {
  const why = fresh();
  const toaster = {}; const other = {};
  assert.ok(why(other, 'element-not-found', '').length > 10, 'the first chat hears it');
  assert.ok(why(toaster, 'element-not-found', '').length > 10, 'a second chat hears it too');
  assert.strictEqual(why(toaster, 'element-not-found', ''), '', 'not again in a row in the same chat');
  assert.ok(why(toaster, 'helper-timeout', '').length > 10, 'a new reason is said');
});
