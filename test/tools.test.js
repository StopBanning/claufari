'use strict';
// The words Claude reads about each tool, in every session: nothing left unexplained, and not
// longer than they need to be.
//
//   node --test test/tools.test.js

const test = require('node:test');
const assert = require('node:assert');
const { TOOLS, INSTRUCTIONS } = require('../server/lib/tools.js');

test('every setting of every tool says what it is, or lists its choices', () => {
  const bare = [];
  for (const t of TOOLS) {
    for (const [name, p] of Object.entries(t.inputSchema.properties || {})) {
      if (!p.description && !p.enum) bare.push(`${t.name}.${name}`);
    }
  }
  assert.deepStrictEqual(bare, []);
});

test('the tools that overlap point to each other', () => {
  const says = (name, other) => assert.match(TOOLS.find((t) => t.name === name).description, new RegExp(`\\b${other}\\b`), `${name} should mention ${other}`);
  says('tabs_create', 'navigate');
  says('navigate', 'tabs_create');
  says('get_page_text', 'read_page');
  says('read_page', 'get_page_text');
  says('upload_image', 'file_upload');
});

test('the descriptions stay short: every session pays for them', () => {
  const size = JSON.stringify(TOOLS).length + INSTRUCTIONS.length;
  assert.ok(size <= 18600, `${size} characters`);
});
