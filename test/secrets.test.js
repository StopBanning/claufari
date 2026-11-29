'use strict';
// What read_network_requests hides before a body leaves the page. Runs the "secrets" part of
// extension/page-hook.js on its own, on body shapes real sites send.
//   node --test test/secrets.test.js

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'extension', 'page-hook.js'), 'utf8');
const from = src.indexOf('  // ---- secrets');
const to = src.indexOf('  // ---- end of secrets');
assert.ok(from > 0 && to > from, 'the secrets part of page-hook.js is marked');
const { hideSecrets, keep, scrubText } = new Function(src.slice(from, to) + '\nreturn { hideSecrets, keep, scrubText };')();

const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
// Fake keys and links in the shapes real ones have, put together here so that no secret scanner
// mistakes this file for a leak.
const fake = (...parts) => parts.join('');
const stripeKey = fake('sk', '_live_', '51Habcdefghijklmnop');
const githubToken = fake('gh', 'p_', 'abcdefghijklmnopqrstuvwxyz0123');
const slackToken = fake('xo', 'xb-', '1234567890-abcdefghij');
const slackHook = fake('https://hooks.', 'slack.com/services/', 'T00000000/B00000000/', 'X'.repeat(24));
const discordHook = fake('https://discord.com/api/', 'webhooks/', '123456789012345678/', 'abcDEF-ghiJKL_mnoPQR');

// [what it is, the body, what must not be in the result, what must still be there]
const HIDE = [
  ['Authorization echoed in JSON (Bearer JWT)', JSON.stringify({ headers: { Authorization: 'Bearer ' + jwt, Cookie: 'sid=abc' } }), [jwt, 'sid=abc'], ['Authorization']],
  ['Authorization echoed in JSON (opaque token)', JSON.stringify({ Authorization: 'Bearer 8f2a1c9e4b7d3f6a0c1d' }), ['8f2a1c9e4b7d3f6a0c1d'], []],
  ['Basic credentials', JSON.stringify({ authorization: 'Basic dXNlcjpodW50ZXIy' }), ['dXNlcjpodW50ZXIy'], []],
  ['authorization in a form', 'authorization=Bearer%208f2a1c9e4b7d3f6a0c1d&x=1', ['8f2a1c9e4b7d3f6a0c1d'], ['x=1']],
  ['login with pwd (JSON)', JSON.stringify({ log: 'colin', pwd: 'hunter2' }), ['hunter2'], ['colin']],
  ['login with pwd (form)', 'log=colin&pwd=hunter2', ['hunter2'], ['log=colin']],
  ['password (JSON)', JSON.stringify({ email: 'a@b.c', password: 'hunter2' }), ['hunter2'], ['a@b.c']],
  ['card in JSON', JSON.stringify({ card: { number: '4242424242424242', cvc: '123', exp_month: 12, exp_year: 2030 } }), ['4242424242424242', '"123"'], ['2030']],
  ['Stripe-style form, brackets encoded', 'type=card&card%5Bnumber%5D=4242424242424242&card%5Bcvc%5D=123&card%5Bexp_month%5D=12&key=pk_live_51Hxyz', ['4242424242424242', 'cvc%5D=123'], ['type=card', 'exp_month%5D=12']],
  ['card form, brackets plain', 'card[number]=4242424242424242&card[cvc]=123', ['4242424242424242', '=123'], []],
  ['card inside a "token" object', JSON.stringify({ securePaymentContainerRequest: { data: { type: 'TOKEN', token: { cardNumber: '4111111111111111', expirationDate: '122030', cardCode: '999' } } } }), ['4111111111111111', '122030', '999'], ['TOKEN']],
  ['GraphQL inline password', JSON.stringify({ query: 'mutation { login(email: "a@b.c", password: "hunter2") { token } }' }), ['hunter2'], ['a@b.c', 'mutation']],
  ['presigned S3 link', JSON.stringify({ url: 'https://b.s3.amazonaws.com/f.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20261128%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Expires=3600&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404' }), ['AKIAIOSFODNN7EXAMPLE', 'aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404'], ['f.pdf', 'X-Amz-Expires=3600']],
  ['magic link in JSON', JSON.stringify({ link: 'https://app.example.com/login/magic?token=f3a9c2e1b4d5a6978877665544332211aabbccddeeff00112233445566778899' }), ['f3a9c2e1b4d5a697'], ['app.example.com/login/magic']],
  ['magic link in text', 'Your link: https://app.example.com/login/magic?token=f3a9c2e1b4d5a6978877665544332211aabbccddeeff00112233445566778899', ['f3a9c2e1b4d5a697'], ['Your link']],
  ['link inside an ordinary value', 'next=https://app.example.com/cb?token=abc123def456&lang=en', ['abc123def456'], ['lang=en', 'next=']],
  ['password inside a URL', JSON.stringify({ endpoint: 'https://colin:hunter2@api.example.com/v1' }), ['hunter2'], ['colin', 'api.example.com']],
  ['password inside a URL with escaped slashes', '{"endpoint":"https:\\/\\/colin:hunter2@api.example.com\\/v1"}', ['hunter2'], ['api.example.com']],
  ['session id under "sid"', JSON.stringify({ sid: 'J3k9fP2qLmN8vR4tY6wZ1xC5bV7nM0aQ' }), ['J3k9fP2qLmN8vR4tY6wZ1xC5bV7nM0aQ'], []],
  ['UUID under "accessKey"', JSON.stringify({ accessKey: '550e8400-e29b-41d4-a716-446655440000' }), ['550e8400-e29b-41d4-a716-446655440000'], []],
  ['one-time code, PIN, SSN', JSON.stringify({ otp: '123456', pin: 4321, ssn: '123-45-6789' }), ['123456', '4321', '123-45-6789'], []],
  ['private key under "key"', JSON.stringify({ key: '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----' }), ['MIIEvQIBADANBgkqhkiG9w0BAQEFAASC'], []],
  ['PKCE verifier and JWT assertion', 'grant_type=x&code_verifier=dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk&client_assertion=' + jwt, ['dBjftJeZ4CVP', jwt], ['grant_type=x']],
  ['headers as a name/value list', JSON.stringify([{ name: 'Authorization', value: 'Bearer 8f2a1c9e4b7d3f6a0c1d' }, { name: 'X-Api-Key', value: 'abcdefgh' }, { name: 'Accept', value: 'text/html' }]), ['8f2a1c9e4b7d3f6a0c1d', 'abcdefgh'], ['text/html']],
  ['JWT under an innocent name', JSON.stringify({ data: jwt }), [jwt], []],
  ['XSSI-prefixed JSON', ")]}'\n" + JSON.stringify({ token: 'abc123', Authorization: 'Bearer 8f2a1c9e4b7d3f6a0c1d' }), ['abc123', '8f2a1c9e4b7d3f6a0c1d'], [")]}'"]],
  ['card number in text, in groups', 'Paid with 4242 4242 4242 4242 on Monday', ['4242 4242 4242 4242'], ['Paid with', 'on Monday']],
  ['card number as a JSON number', '{"pan_hint":"x","number":4242424242424242}', ['4242424242424242'], ['pan_hint']],
  ['well-known key shapes', `stripe ${stripeKey} github ${githubToken} slack ${slackToken}`, [stripeKey.slice(0, 11), githubToken.slice(0, 10), slackToken.slice(0, 15)], ['stripe', 'github', 'slack']],
  ['header line in a text body', 'Authorization: Bearer 8f2a1c9e4b7d3f6a0c1d\nAccept: */*', ['8f2a1c9e4b7d3f6a0c1d'], ['Accept: */*']],
  ['nested JSON string (escaped quotes)', JSON.stringify({ payload: JSON.stringify({ password: 'hunter2', user: 'ada' }) }), ['hunter2'], ['ada']],
  ['a body cut short in a secret', '{"user":"ada","token":"abc123def456', ['abc123def456'], ['ada']],
  ['a secret name right after an ordinary one', 'Login: password: hunter2', ['hunter2'], ['Login:']],
  // Found by the recheck: text that starts with a bracket but is not JSON, and more names.
  ['a log line in brackets', '[INFO] login user=colin password=hunter2 api_key=abc123', ['hunter2', 'abc123'], ['[INFO] login', 'user=colin']],
  ['a JavaScript-style object', '{user: "colin", password: "hunter2", card: "4242424242424242"}', ['hunter2', '4242424242424242'], ['colin']],
  ['single quotes', "{'password': 'hunter2'}", ['hunter2'], []],
  ['card security codes under other names', 'card[number]=4111111111111111&card[verification_value]=123&cvd=456&card_cid=7890&name=Ada', ['4111111111111111', 'value]=123', 'cvd=456', 'cid=7890'], ['name=Ada']],
  ['JSON sent URL-encoded in a form value', 'data=%7B%22password%22%3A%22hunter2%22%2C%22user%22%3A%22ada%22%7D&x=1', ['hunter2'], ['ada', 'x=1']],
  ['JSON two strings deep', JSON.stringify({ a: JSON.stringify({ b: JSON.stringify({ password: 'hunter2', user: 'ada' }) }) }), ['hunter2'], ['ada']],
  ['the value before the name', JSON.stringify([{ value: 'hunter2', name: 'password' }, { value: 'text/html', name: 'Accept' }]), ['hunter2'], ['text/html', 'Accept']],
  ['webhook links', JSON.stringify({ slack: slackHook, discord: discordHook }), ['X'.repeat(24), 'abcDEF-ghiJKL_mnoPQR', 'B00000000'], ['hooks.slack.com/services/', 'discord.com/api/webhooks/']],
];

const KEEP = [
  ['token counts', JSON.stringify({ usage: { input_tokens: 12, output_tokens: 40 }, max_tokens: 1024 }), ['12', '40', '1024']],
  ['error codes', JSON.stringify({ error: { code: 'NOT_FOUND', message: 'No such user' } }), ['NOT_FOUND', 'No such user']],
  ['long IDs keep every digit', '{"id":1234567890123456789,"big":12345678901234567890}', ['1234567890123456789', '12345678901234567890']],
  ['millisecond times', JSON.stringify({ created_at: 1764380000000 }), ['1764380000000']],
  ['author is not auth', JSON.stringify({ author: 'Colin', authorId: 7, authority: 'ca' }), ['Colin', '"authorId":7', 'ca']],
  ['passenger is not pass', JSON.stringify({ passenger: 'Ada Lovelace', passed: 3 }), ['Ada Lovelace', '"passed":3']],
  ['a session object keeps its user', JSON.stringify({ authenticated: true, session: { user: { name: 'Ada' }, expires: '2026-12-01' } }), ['true', 'Ada', '2026-12-01']],
  ['prose about tokens', 'Bearer tokens are short-lived. Basic information is public.', ['Bearer tokens', 'Basic information']],
  ['paths and file names', JSON.stringify({ src: 'https://example.com/static/js/Main.8f3a2c1bDeadBeef1234Cafe.chunk.js' }), ['Main.8f3a2c1bDeadBeef1234Cafe.chunk.js']],
  ['UUIDs and short ids', JSON.stringify({ id: '550e8400-e29b-41d4-a716-446655440000', order: 'A-10293' }), ['550e8400-e29b-41d4-a716-446655440000', 'A-10293']],
  ['a 16-digit number that fails the card check', JSON.stringify({ ref: '4242424242424241' }), ['4242424242424241']],
  ['phone numbers', 'Call +1 415 555 2671 or +44 7911 123456', ['+1 415 555 2671', '+44 7911 123456']],
  ['booleans under secret names', JSON.stringify({ cookie_consent: true, password_set: false }), ['true', 'false']],
];

for (const [name, body, gone, kept] of HIDE) {
  test(`hidden: ${name}`, () => {
    const out = hideSecrets(body);
    for (const g of gone) assert.ok(!out.includes(g), `${JSON.stringify(g)} still shows in: ${out}`);
    for (const k of kept) assert.ok(out.includes(k), `${JSON.stringify(k)} went missing from: ${out}`);
    assert.ok(out.includes('[hidden]'), out);
    assert.ok(!out.includes('[hidden]]'), `a hidden value left a stray bracket: ${out}`);
  });
}

for (const [name, body, kept] of KEEP) {
  test(`kept: ${name}`, () => {
    const out = hideSecrets(body);
    for (const k of kept) assert.ok(out.includes(k), `${JSON.stringify(k)} went missing from: ${out}`);
  });
}

// It runs on the page's main thread for every request, so even the worst inputs must be quick.
test('no input makes it slow', () => {
  const worst = [
    'a='.repeat(4000),
    'a:'.repeat(4000),
    '\\"'.repeat(4000),
    '"'.repeat(8000),
    Array.from({ length: 2000 }, () => '4242').join(' '),
    '{"a":'.repeat(1600),
    '[' .repeat(8000),
    'x'.repeat(7999) + ':',
    'password='.repeat(888),
  ];
  for (const body of worst) {
    const began = process.hrtime.bigint();
    hideSecrets(body);
    const ms = Number(process.hrtime.bigint() - began) / 1e6;
    assert.ok(ms < 50, `${ms.toFixed(1)} ms on ${JSON.stringify(body.slice(0, 20))}…`);
  }
});

test('URLs are cleaned too', () => {
  assert.strictEqual(scrubText('https://api.example.com/v1/me?access_token=abc123&fields=name'), 'https://api.example.com/v1/me?access_token=[hidden]&fields=name');
});

test('what is kept is cut, never ends in half a token, and says how long the whole was', () => {
  const body = JSON.stringify({ items: Array.from({ length: 2000 }, (_, i) => ({ id: i, note: 'some text' })) });
  const kept = keep(body, body.length);
  assert.ok(kept.text.length <= 8000, String(kept.text.length));
  assert.strictEqual(kept.cut, true);
  assert.strictEqual(kept.total, body.length);
  const tokenAtTheEdge = 'x'.repeat(7990) + ' ' + jwt;
  assert.ok(!keep(tokenAtTheEdge, tokenAtTheEdge.length).text.includes('eyJhbGciOiJIUzI1NiJ9'), 'a token cut in half at the edge is dropped');
  assert.deepStrictEqual(keep('{"ok":true}', 11), { text: '{"ok":true}', cut: false, total: 11 });
  assert.strictEqual(keep('partial', null).cut, true, 'a body read only in part is marked cut');
});
