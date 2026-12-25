'use strict';
// Keeps an osascript running (safari.js) and hands it one request at a time. A new osascript for
// every request would take about 130 ms; this way one takes about 17. While a page holds up its
// answer, the requests for other tabs go to a second one, so one bad page stops only itself.

const { spawn } = require('child_process');
const path = require('path');

const ANSWER_MS = 25000;
const OPEN_MS = 50000; // the first time, macOS asks the person whether Claude may control Safari
const SCRIPT_MS = 115000; // as long as Safari itself waits, about; the main program gives up sooner, and says why
const STUCK_MS = 3000; // for a look at a page, and for a window that did not answer the last time
const PATIENCE_MS = 400; // how long the others wait for a slow one
const MOST = 4; // so many at once
const NEEDS_PAGE = new Set(['js', 'look']); // the page itself has to answer these

function defaultCommand() {
  // For the harness: a stand-in for Safari, as a JSON list.
  if (process.env.CIS_QUICK_OSA) return JSON.parse(process.env.CIS_QUICK_OSA);
  return ['/usr/bin/osascript', '-l', 'JavaScript', path.join(__dirname, 'safari.js')];
}

const failure = (code, message) => Object.assign(new Error(message), { code });

function startOsa(command, openMs = OPEN_MS) {
  const [cmd, ...args] = command || defaultCommand();
  const lanes = new Set(); // each { proc, job, since }
  const queue = [];
  const stuck = new Set(); // windows whose page gave no answer the last time
  let stopped = false;
  let next = 1;
  let nudge = null;

  function openLane() {
    const lane = { proc: spawn(cmd, args, { stdio: ['pipe', 'pipe', 'ignore'] }), job: null, since: 0 };
    lanes.add(lane);
    let parts = [];
    lane.proc.stdout.setEncoding('utf8');
    lane.proc.stdout.on('data', (chunk) => {
      parts.push(chunk);
      if (!chunk.includes('\n')) return;
      const lines = parts.join('').split('\n');
      parts = [lines.pop()];
      for (const line of lines) {
        let m;
        try { m = JSON.parse(line); } catch (e) { continue; }
        if (!lane.job || m.id !== lane.job.id) continue;
        if (NEEDS_PAGE.has(lane.job.op)) stuck.delete(lane.job.w);
        if ('ok' in m) settle(lane, null, m.ok);
        else settle(lane, Object.assign(failure(m.code || 'other', m.err || 'Safari refused.'), { number: m.n }));
      }
    });
    lane.proc.stdin.on('error', () => { /* its exit is handled below */ });
    const gone = () => closeLane(lane, failure('other', 'The connection to Safari broke off.'));
    lane.proc.on('error', gone);
    lane.proc.on('exit', gone);
    return lane;
  }

  function closeLane(lane, why) {
    if (!lanes.delete(lane)) return;
    lane.proc.kill('SIGKILL');
    settle(lane, why);
  }

  function settle(lane, fail, value) {
    const { job } = lane;
    lane.job = null;
    if (job) {
      clearTimeout(job.timer);
      if (fail) job.reject(fail); else job.resolve(value);
    }
    // One is enough while nothing is slow.
    if (lanes.has(lane) && !queue.length && [...lanes].some((l) => l !== lane && !l.job)) { lanes.delete(lane); lane.proc.stdin.end(); }
    pump();
  }

  // The next request that may go now. What needs the page keeps its order within one tab; what
  // Safari answers itself (close, address, size) does not wait for a page that is stuck.
  function take() {
    const busy = new Set();
    for (const lane of lanes) if (lane.job && NEEDS_PAGE.has(lane.job.op)) busy.add(lane.job.w);
    const held = new Set();
    for (let i = 0; i < queue.length; i++) {
      const job = queue[i];
      if (job.w == null || (!held.has(job.w) && !(NEEDS_PAGE.has(job.op) && busy.has(job.w)))) return queue.splice(i, 1)[0];
      if (NEEDS_PAGE.has(job.op) && !busy.has(job.w)) held.add(job.w);
    }
    return null;
  }

  function pump() {
    clearTimeout(nudge);
    while (!stopped && queue.length) {
      let lane = [...lanes].find((l) => !l.job);
      if (!lane && lanes.size) {
        const wait = Math.max(...[...lanes].map((l) => PATIENCE_MS - (Date.now() - l.since)));
        if (wait > 0) { nudge = setTimeout(pump, wait); return; }
        if (lanes.size >= MOST) return;
      }
      const job = take();
      if (!job) return;
      if (!lane) lane = openLane();
      run(lane, job);
    }
  }

  function run(lane, job) {
    lane.job = job;
    lane.since = Date.now();
    // Safari is waiting for a page that does not answer: that osascript is lost.
    job.timer = setTimeout(() => {
      if (NEEDS_PAGE.has(job.op)) stuck.add(job.w);
      closeLane(lane, job.op === 'open' ? failure('asking', 'Safari did not answer.') : failure('stuck', 'The page did not answer.'));
    }, job.op === 'open' ? openMs : job.op === 'look' || (NEEDS_PAGE.has(job.op) && stuck.has(job.w)) ? STUCK_MS : job.op === 'js' ? SCRIPT_MS : ANSWER_MS);
    // Plain ASCII, so that no letter is cut in two on the way.
    const line = JSON.stringify({ ...job.args, id: job.id, op: job.op }).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    lane.proc.stdin.write(line + '\n');
  }

  return {
    ask(op, params) {
      if (stopped) return Promise.reject(failure('other', 'The quick engine has stopped.'));
      return new Promise((resolve, reject) => {
        queue.push({ id: next++, op, args: params || {}, w: params && params.w, resolve, reject });
        pump();
      });
    },
    stop() {
      stopped = true;
      clearTimeout(nudge);
      const why = failure('other', 'The quick engine has stopped.');
      for (const lane of [...lanes]) closeLane(lane, why);
      for (const job of queue.splice(0)) job.reject(why);
    },
  };
}

module.exports = { startOsa };
