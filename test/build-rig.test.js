'use strict';
// scripts/build-rig.sh: a compile that fails stops the build with an error, rather than printing
// "built" over the old binary and letting the harness test a stale rig.
//
//   node --test test/build-rig.test.js
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const hasSwift = spawnSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' }).status === 0;

test('a rig that does not compile fails the build and is not reported as built', { skip: !hasSwift && 'no swiftc on this Mac' }, () => {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'cis-rig-'));
  try {
    for (const f of ['scripts/build-rig.sh', 'test/rig/main.swift', 'app/Helper/main.swift', 'app/PdfText/main.swift']) {
      fs.mkdirSync(path.dirname(path.join(copy, f)), { recursive: true });
      fs.copyFileSync(path.join(ROOT, f), path.join(copy, f));
    }
    fs.appendFileSync(path.join(copy, 'test/rig/main.swift'), '\nlet broken: Int = "not a number"\n');
    fs.mkdirSync(path.join(copy, 'build'));
    fs.writeFileSync(path.join(copy, 'build/rig'), 'an old rig');
    const r = spawnSync('bash', [path.join(copy, 'scripts/build-rig.sh')], { encoding: 'utf8' });
    const said = r.stdout + r.stderr;
    assert.notStrictEqual(r.status, 0, said);
    assert.doesNotMatch(said, /built: .*build\/rig\n/);
    assert.match(said, /error/);
    assert.ok(!fs.existsSync(path.join(copy, 'build/rig')), 'the old rig was left in place');
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
});
