'use strict';
// Takes the place of `osascript safari.js` in tests: passes the engine's requests on to whoever
// serves CIS_QUICK_SOCK (see quick-lab.js), and the answers back.
const socket = require('net').connect(process.env.CIS_QUICK_SOCK);
process.stdin.pipe(socket);
socket.pipe(process.stdout);
socket.on('error', () => process.exit(1));
socket.on('close', () => process.exit(0));
