// Run with node --test tests/youtube-recovery.test.cjs. No network or media needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const app = fs.readFileSync(path.join(__dirname, '../mobile_web/app.js'), 'utf8');

function section(start, end) {
  const i = app.indexOf(start), j = app.indexOf(end, i);
  assert.ok(i >= 0 && j > i);
  return app.slice(i, j);
}

function fixture(...responses) {
  const state = { currentTrack: { url: 'https://example.invalid/song' }, playSequence: 1,
    wantsPlayback: true, nativeYoutubePosition: 0, volume: 75 };
  const clients = [], checks = [], plays = [], errors = [];
  let receive;
  const scope = {
    state, window: { addEventListener: (_, listener) => { receive = listener; } },
    resolveYoutubeWithAndroid: async (_, client, verifySelected) => {
      clients.push(client);
      checks.push(verifySelected);
      const result = responses.shift();
      if (result instanceof Error) throw result;
      assert.ok(result, 'unexpected extra resolution');
      return result;
    },
    postNativeMediaMessage: (_, payload) => { plays.push(payload); return true; },
    setPlayerStatus() {}, confirmYoutubePlayback() {},
    failYoutubePlayback: (_, message) => errors.push(message)
  };
  vm.runInNewContext(section('async function startNativeStream(', 'async function playTrack(')
    + section("window.addEventListener('sharedmusic-native-player'", "audio.addEventListener('loadedmetadata'"), scope);
  return { state, clients, checks, plays, errors,
    start: () => scope.startNativeStream(state.currentTrack, 1),
    fail: (forbidden = true, message = 'source error') => receive({ detail: { sequence: 1, event: 'error',
      retryable: true, forbidden, position: 17, message } }) };
}

const stream = (key, nextClient = 0, headers = {}) => ({
  url: 'https://example.invalid/' + key, candidates: [], nextClient, headers
});

test('403 refresh preserves pause and position, and cannot restart the client loop', async () => {
  const f = fixture(stream('old'), stream('fresh'));
  await f.start();
  f.state.wantsPlayback = false;
  await f.fail();
  assert.equal(f.plays[1].url, stream('fresh').url);
  assert.equal(f.plays[1].seconds, 17);
  assert.equal(f.plays[1].playing, false);
  await f.fail();
  assert.deepEqual(f.clients, [0, 0]);
  assert.match(f.errors[0], /403/);
});

test('Media3 rejection continues the checked pass and stops at the last client', async () => {
  const f = fixture(stream('old'), stream('checked', 1), stream('checked', 2), stream('later', 3), stream('last'));
  await f.start();
  await f.fail();
  f.state.wantsPlayback = false;
  await f.fail();
  assert.equal(f.plays[2].url, stream('later').url);
  assert.equal(f.plays[2].playing, false);
  assert.equal(f.plays[2].seconds, 17);
  assert.deepEqual(f.errors, []);
  await f.fail(false);
  await f.fail();
  assert.deepEqual(f.clients, [0, 0, 1, 2, 3]);
  assert.deepEqual(f.checks, [false, true, true, true, true]);
  assert.equal(f.errors.length, 1);
  assert.match(f.errors[0], /HTTP 403/);
});

test('a repeated client index cannot restart the checked pass', async () => {
  const f = fixture(stream('old'), stream('one', 1), stream('two', 1));
  await f.start();
  await f.fail();
  await f.fail();
  await f.fail();
  assert.deepEqual(f.clients, [0, 0, 1]);
  assert.equal(f.errors.length, 1);
});

test('duplicate rejected URLs are skipped and a later client can recover', async () => {
  const f = fixture(stream('a', 1), stream('a', 2), stream('b'));
  await f.start();
  await f.fail();
  assert.deepEqual(f.clients, [0, 1, 2]);
  assert.deepEqual(f.plays.map(p => p.url), [stream('a').url, stream('b').url]);
});

test('a later format error does not hide a 403 or replay the rejected URL', async () => {
  const f = fixture(stream('old', 1), new Error('format unavailable'), stream('old'));
  await f.start();
  await f.fail();
  assert.deepEqual(f.clients, [0, 1, 0]);
  assert.equal(f.plays.length, 1);
  assert.match(f.errors[0], /403/);
});

test('updated headers may make the same URL usable', async () => {
  const f = fixture(stream('a'), stream('a', 0, { Accept: 'audio/*' }));
  await f.start();
  await f.fail();
  assert.equal(f.plays.length, 2);
});

test('a duplicate checked source advances to the next checked playlist without enabling video', async () => {
  const playlist = stream('playlist');
  playlist.candidates = [{ url: playlist.url, mimeType: 'application/x-mpegURL' }];
  const f = fixture(stream('denied'), stream('denied', 1), playlist);
  await f.start();
  await f.fail();
  assert.deepEqual(f.clients, [0, 0, 1]);
  assert.deepEqual(f.checks, [false, true, true]);
  assert.equal(f.plays.length, 2);
  assert.equal(f.plays[1].candidates[0].mimeType, 'application/x-mpegURL');
  assert.equal(f.plays[1].seconds, 17);
  assert.equal(f.errors.length, 0);
});

test('duplicate checked sources terminate after the last client', async () => {
  const f = fixture(stream('a'), stream('a', 1), stream('a', 2), stream('a', 3), stream('a'));
  await f.start();
  await f.fail();
  assert.deepEqual(f.clients, [0, 0, 1, 2, 3]);
  assert.equal(f.plays.length, 1);
  assert.match(f.errors[0], /HTTP 403/);
});

test('non-403 errors do not trigger a fresh resolution', async () => {
  const f = fixture(stream('a'));
  await f.start();
  await f.fail(false);
  assert.deepEqual(f.clients, [0]);
  assert.deepEqual(f.errors, ['source error']);
});

test('the phone exception text triggers one checked refresh without the native flag', async () => {
  const f = fixture(stream('old'), stream('new'));
  await f.start();
  const message = 'Source error (részlet: InvalidResponseCodeException: Response code: 403). A rendszer több hangformátumot is megpróbált.';
  await f.fail(false, message);
  assert.deepEqual(f.checks, [false, true]);
  assert.equal(f.plays[1].url, stream('new').url);
  await f.fail(false, message);
  assert.equal(f.clients.length, 2);
  assert.match(f.errors[0], /HTTP 403/);
});

test('an unrelated status or a URL containing 403 is not a forbidden response', async () => {
  const f = fixture(stream('old'));
  await f.start();
  await f.fail(false, 'InvalidResponseCodeException: Response code: 404 /track/403');
  assert.deepEqual(f.checks, [false]);
  assert.equal(f.errors.length, 1);
});

test('stopping or switching songs cancels a pending refresh', async () => {
  const f = fixture(stream('a'), stream('b'));
  await f.start();
  const pending = f.fail();
  f.state.playSequence++;
  f.state.youtubeRecovery = null;
  await pending;
  assert.equal(f.plays.length, 1);
  assert.deepEqual(f.errors, []);
});
