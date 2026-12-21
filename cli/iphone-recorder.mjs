// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { randomBytes, randomUUID, timingSafeEqual, X509Certificate } from 'node:crypto';
import { createReadStream, createWriteStream, mkdirSync, rmSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { runAsync, PROBE_MS } from '../tools/exec.mjs';
import { faceClipArgs, hasFfmpeg, wavSeconds } from '../tools/face-clip.mjs';
import { qrSvg } from './qr.mjs';
import { lanAddress } from './serve.mjs';

const AUDIO = 'audio/wav';
const VIDEO = 'video/quicktime';
const LIMIT = 200 * 1024 * 1024;
const MAX_FACE = 60e6; // leave room under the existing narration upload limit
const ID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

class PhoneError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sameSecret(given, secret) {
  const a = Buffer.from(typeof given === 'string' ? given : '');
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

function reply(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}

async function deviceStatus(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 8192) throw new PhoneError(413, 'Status request is too large.');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (typeof body.device !== 'string' || !ID.test(body.device)) throw new Error();
    return body;
  } catch {
    throw new PhoneError(400, 'Invalid iPhone status.');
  }
}

// This is the certificate Decklight Recorder pins from the QR. The host is an
// address picked from the Mac's network interfaces, and the key lives only on it.
async function identity(dir, host) {
  const conf = join(dir, 'tls.cnf');
  const keyFile = join(dir, 'key.pem');
  const certFile = join(dir, 'cert.pem');
  await writeFile(conf, `[req]
distinguished_name = subject
x509_extensions = extensions
prompt = no
[subject]
CN = ${host}
[extensions]
subjectAltName = IP:${host}
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = serverAuth
subjectKeyIdentifier = hash
`, { mode: 0o600 });
  await runAsync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
    '-sha256', '-nodes', '-days', '2', '-config', conf, '-keyout', keyFile, '-out', certFile], { timeout: PROBE_MS });
  const [key, cert] = await Promise.all([readFile(keyFile), readFile(certFile)]);
  const pin = new X509Certificate(cert).fingerprint256.replaceAll(':', '').toLowerCase();
  return { key, cert, pin };
}

async function receiveMovie(req, take) {
  const { dir, signal, rate } = take;
  if (Number(req.headers['content-length']) > LIMIT) throw new PhoneError(413, 'The iPhone take is too large.');
  let size = 0;
  const limit = new Transform({
    transform(chunk, _encoding, done) {
      size += chunk.length;
      done(size > LIMIT ? new PhoneError(413, 'The iPhone take is too large.') : null, chunk);
    },
  });
  const movie = join(dir, 'take.mov');
  await pipeline(req, limit, createWriteStream(movie, { mode: 0o600 }), { signal });

  const wav = join(dir, 'take.wav');
  const options = { timeout: 90_000, signal, maxBuffer: 128_000 };
  await runAsync('ffmpeg', ['-nostdin', '-y', '-loglevel', 'error', '-protocol_whitelist', 'file',
    '-f', 'mov', '-copyts', '-start_at_zero', '-i', movie, '-map', '0:a:0', '-vn',
    '-af', 'aresample=async=1:first_pts=0', '-t', '92', '-ar', String(rate), '-ac', '1', '-c:a', 'pcm_s16le', wav,
    '-map', '0:v:0', '-frames:v', '1', '-f', 'null', '-'], options);
  const seconds = wavSeconds(await readFile(wav));
  if (!seconds || seconds < 0.2 || seconds > 91) throw new PhoneError(422, 'Read for at least a moment before finishing the take.');

  // The recorder's normal face route trims and joins face clips. Most iPhone
  // movies can go straight through it; compress a large one before handing it over.
  let face = movie;
  if (size > MAX_FACE) {
    face = join(dir, 'take.mp4');
    const args = faceClipArgs({ input: movie, out: face, seconds });
    args.splice(args.indexOf('-i'), 0, '-nostdin', '-protocol_whitelist', 'file', '-f', 'mov');
    args.splice(args.indexOf('-movflags'), 0, '-maxrate', '3M', '-bufsize', '6M');
    await runAsync('ffmpeg', args, options);
    if ((await stat(face)).size > MAX_FACE) throw new PhoneError(413, 'The iPhone take is too large to save.');
  }
  return { wav, face };
}

function takeScript({ slide, beat, text } = {}) {
  if (!Number.isInteger(slide) || slide < 1 || slide > 9999 ||
      !Number.isInteger(beat) || beat < 1 || beat > 999 ||
      typeof text !== 'string' || text.length > 200_000) throw new PhoneError(400, 'Invalid iPhone script.');
  return { slide, beat, text };
}

async function openBridge(deck, host) {
  if (!host) throw new PhoneError(503, 'Connect your Mac to a local network to pair your iPhone.');
  if (!(await hasFfmpeg())) throw new PhoneError(503, 'Install FFmpeg on the Mac (brew install ffmpeg) to record with your iPhone.');
  const folder = await mkdtemp(join(tmpdir(), 'decklight-iphone-'));
  const cleanup = () => rmSync(folder, { recursive: true, force: true });
  process.once('exit', cleanup);
  let credentials;
  try {
    credentials = await identity(folder, host);
  } catch {
    process.off('exit', cleanup);
    cleanup();
    throw new PhoneError(503, 'Decklight could not create the local pairing certificate. Check that OpenSSL is available.');
  }

  const clientKey = randomBytes(24).toString('base64url');
  const token = randomBytes(24).toString('base64url');
  let device, lastSeen = 0, devicePhase, cue, take, closed = false, lease;
  const online = () => Date.now() - lastSeen < 5000;
  const ready = () => online() && devicePhase === 'ready';

  function discard() {
    if (!take) return;
    const previous = take;
    take = null;
    previous.abort.abort();
    if (previous.state !== 'uploading') rmSync(previous.dir, { recursive: true, force: true });
  }

  const server = createServer({ key: credentials.key, cert: credentials.cert, minVersion: 'TLSv1.2', requestTimeout: 150_000 }, async (req, res) => {
    res.setHeader('content-type', 'application/json');
    if (!sameSecret(req.headers.authorization, 'Bearer ' + token)) {
      return reply(res, 401, { error: 'The pairing link expired. Scan the current code from your Mac.' });
    }
    try {
      if (req.method === 'POST' && req.url === '/v1/status') {
        const status = await deviceStatus(req);
        const id = status.device.toLowerCase();
        if (device && device !== id) throw new PhoneError(409, 'Decklight is paired with another iPhone.');
        device = id;
        lastSeen = Date.now();
        devicePhase = status.phase;
        if (take && typeof status.take === 'string' && status.take.toLowerCase() === take.id) {
          if (take.state === 'starting' && ['recording', 'held'].includes(status.phase)) take.state = status.phase;
          if (take.state === 'recording' && status.phase === 'held') take.state = 'held';
          if (status.phase === 'failed' && ['starting', 'recording', 'held', 'waiting'].includes(take.state)) {
            take.state = 'failed';
            take.error = typeof status.message === 'string' ? status.message.slice(0, 250) : 'The iPhone could not record the take.';
          }
        }
        const command = take && ['starting', 'recording', 'held', 'waiting', 'uploading'].includes(take.state)
          ? { id: take.id, slide: take.script.slide, beat: take.script.beat, action: take.state === 'waiting' || take.state === 'uploading' ? 'save' : 'record' }
          : null;
        return reply(res, 200, { deck, command, script: take?.script ?? cue });
      }

      if (req.method === 'POST' && take && req.url === '/v1/take/' + take.id) {
        if (!device || req.headers['x-decklight-device'] !== device) throw new PhoneError(403, 'Pair this iPhone with Decklight first.');
        if (take.state === 'complete') { req.resume(); return reply(res, 200, { ok: true }); }
        if (take.state !== 'waiting') throw new PhoneError(409, 'Decklight is not waiting for this take.');
        const incoming = take;
        incoming.state = 'uploading';
        try {
          incoming.files = await receiveMovie(req, incoming);
        } catch (error) {
          if (incoming !== take || closed) {
            await rm(incoming.dir, { recursive: true, force: true });
            throw new PhoneError(409, 'This take was discarded.');
          }
          if (req.aborted && !error.status) {
            incoming.state = 'waiting';
          } else {
            incoming.state = 'failed';
            incoming.error = error.status ? error.message : 'Decklight could not read the iPhone movie. Check the camera and microphone.';
          }
          throw new PhoneError(error.status ?? 422, incoming.error ?? 'The transfer was interrupted.');
        }
        if (incoming !== take || closed) throw new PhoneError(409, 'This take was discarded.');
        incoming.state = 'complete';
        return reply(res, 200, { ok: true });
      }
      reply(res, 404, { error: 'Unknown iPhone recorder request.' });
    } catch (error) {
      if (!res.destroyed) reply(res, error.status ?? 400, { error: error.status ? error.message : 'Invalid iPhone recorder request.' });
    }
  });

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(lease);
    discard();
    server.close();
    server.closeAllConnections();
    process.off('exit', cleanup);
    cleanup();
  }

  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, host, resolve);
    });
  } catch {
    close();
    throw new PhoneError(503, 'Decklight could not open the local iPhone listener. Check your network connection.');
  }
  const link = 'decklight-recorder://pair?' + new URLSearchParams({ host, port: server.address().port, pin: credentials.pin, token });
  const touch = () => {
    clearTimeout(lease);
    lease = setTimeout(close, 30_000);
    lease.unref();
  };
  touch();

  return {
    close,
    get closed() { return closed; },
    pairing: { key: clientKey, link, qr: qrSvg(link) },
    async action(data, res, json) {
      if (closed || !sameSecret(data.key, clientKey)) throw new PhoneError(409, 'Pair your iPhone again from the recording screen.');
      touch();
      if (data.action === 'disconnect') close();
      else if (data.action === 'cue') cue = takeScript(data.script);
      else if (data.action === 'discard') discard();
      else if (data.action === 'start') {
        if (!ready() || (take && ['starting', 'recording', 'held', 'waiting', 'uploading'].includes(take.state))) {
          throw new PhoneError(409, 'Wait for Decklight Recorder on your iPhone to be ready.');
        }
        const script = takeScript(data.script);
        if (!Number.isInteger(data.rate) || data.rate < 8000 || data.rate > 192000) throw new PhoneError(400, 'Invalid recording sample rate.');
        discard();
        const id = randomUUID();
        const dir = join(folder, id);
        mkdirSync(dir, { mode: 0o700 });
        const abort = new AbortController();
        take = { id, dir, script, rate: data.rate, abort, signal: abort.signal, state: 'starting' };
      } else if (data.action === 'finish') {
        if (!take || take.id !== data.id || !['recording', 'held'].includes(take.state)) throw new PhoneError(409, 'The iPhone is not recording this take.');
        take.state = 'waiting';
      } else if (data.action === 'wav' || data.action === 'face') {
        if (!take || take.id !== data.id || take.state !== 'complete') throw new PhoneError(409, 'The iPhone take has not arrived.');
        res.writeHead(200, { 'content-type': data.action === 'wav' ? AUDIO : VIDEO, 'cache-control': 'no-store' });
        await pipeline(createReadStream(take.files[data.action]), res);
        return;
      } else if (data.action !== 'status') throw new PhoneError(400, 'Unknown iPhone recorder action.');

      json(200, { ok: true, online: online(), ready: ready(), id: take?.id, state: take?.state, error: take?.error },
        { 'cache-control': 'no-store' });
    },
  };
}

/** One pairing owned by a recorder card in the local Decklight editor. */
export function createIPhoneRecorder({ deck, host }) {
  let bridge, opening, disposed = false;
  return {
    close() { disposed = true; bridge?.close(); },
    async route({ body, res, json }) {
      try {
        let data;
        try { data = JSON.parse(body); } catch { throw new PhoneError(400, 'Invalid iPhone recorder request.'); }
        if (!data || typeof data !== 'object') throw new PhoneError(400, 'Invalid iPhone recorder request.');
        if (data.action === 'pair') {
          if (opening || (bridge && !bridge.closed)) throw new PhoneError(409, 'An iPhone pairing is already open for this deck. Close its recording card first.');
          opening = true;
          try { bridge = await openBridge(deck, host ?? lanAddress()); } finally { opening = false; }
          if (disposed) { bridge.close(); return; }
          return json(200, { ok: true, ...bridge.pairing }, { 'cache-control': 'no-store' });
        }
        if (!bridge) throw new PhoneError(409, 'Pair your iPhone from the recording screen.');
        await bridge.action(data, res, json);
      } catch (error) {
        if (!res.headersSent && !res.destroyed) {
          json(error.status ?? 500, { ok: false, error: error.status ? error.message : 'Decklight could not complete the iPhone recording request.' });
        }
      }
    },
  };
}
