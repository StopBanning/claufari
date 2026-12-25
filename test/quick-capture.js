'use strict';
// Stands in for the Mac's screencapture (CIS_QUICK_CAPTURE): the harness's test browser takes the
// picture. Called as: quick-capture.js -l<window> <file>
const net = require('net');
const [window, file] = process.argv.slice(2);
const socket = net.connect(process.env.CIS_QUICK_SOCK, () => socket.write(JSON.stringify({ id: 1, op: 'picture', w: Number(window.slice(2)), file }) + '\n'));
socket.on('data', () => socket.end());
socket.on('error', () => process.exit(1));
