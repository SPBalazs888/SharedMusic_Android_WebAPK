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
function fixture() {
  const plays = [], state = { currentTrack: { id: 'a' }, currentIndex: 2, repeatCurrent: true };
  const ctx = { URL, state, plays, playTrack: (...args) => plays.push(args),
    getVisibleTracks: () => [state.currentTrack], clearInterval, playNext: () => plays.push('next'), pollListening() {}, updatePlayerControls() {}, setPlayerStatus() {},
    $: () => ({classList:{toggle(){}}, setAttribute(){}}) };
  vm.runInNewContext(section('function youtubeId(', 'function isOwnLibrary(')
    + section('function canonicalLink(', 'async function loadTracks(')
    + section('function parseMobileLyrics(', 'function renderLyricsContent(')
    + section('function onTrackEnded(', "audio.addEventListener('ended'")
    + section('async function applyFollowSession(', 'async function seekAudioWhenReady('), ctx);
  return ctx;
}
test('duplicate video URLs and direct links, editing the same row', () => {
  const f = fixture();
  const rows = [{id:1,url:'https://youtu.be/abc?si=123'}];
  for (const link of ['https://music.youtube.com/watch?v=abc','https://youtube.com/shorts/abc']) {
    assert.throws(()=>f.checkLink(rows,link));
    f.checkLink(rows,link,1);
  }
  f.checkLink(rows,'https://notyoutube.com/watch?v=abc');
  assert.equal(f.canonicalLink('https://example.invalid/a/'),'https://example.invalid/a');
});
test('large cloud library uses stable, nonoverlapping pages', async () => {
  const f = fixture();
  const rows = Array.from({length:1201}, (_,id)=>({id}));
  const query = {select(){return this;}, eq(){return this;},order(){return this;},
    range(i,j){return {data:rows.slice(i,j+1)};}};
  f.supabase = {from:()=>query};
  assert.deepEqual(Array.from(await f.readLibrary('test')), rows);
});
test('timed lyrics support repeated LRC timestamps, SRT and VTT', () => {
  const f = fixture();
  const entries = f.parseMobileLyrics('[00:04.25][00:01.1]Test','lrc');
  assert.deepEqual(Array.from(entries,x=>x.time),[1.1,4.25]);
  assert.equal(f.parseMobileLyrics('1\r\n00:01:02,154 --> 00:01:03,999\r\nA','srt')[0].time,62.154);
  assert.equal(f.parseMobileLyrics('WEBVTT\n\n00:05.001 --> 00:09.250\n<b>Test</b>','vtt')[0].text,'Test');
});
test('host repeats or advances on natural end', () => {
  const f = fixture();
  f.onTrackEnded();
  assert.equal(f.plays[0][0],f.state.currentTrack);
  f.state.repeatCurrent = false;
  f.onTrackEnded();
  assert.equal(f.plays[1],'next');
});
for (const id of ['a','b']) test('follower waits for fresh host event for '+id, async () => {
  const f = fixture();
  Object.assign(f.state,{followingOwnerId:'host',lastSessionTrack:'a',lastSessionUpdated:'old'});
  f.SESSION_FRESH_MS = 45000;
  f.onTrackEnded();
  await f.applyFollowSession({updated_at:'old'});
  assert.equal(f.plays.length,0);
  const event = {track_id:id,track_url:'https://example.invalid/a',updated_at:new Date().toISOString(),is_playing:true,position_ms:1500};
  await f.applyFollowSession(event);
  await f.applyFollowSession(event);
  assert.equal(f.plays.length,1);
  assert.equal(f.plays[0][0].id,id);
  assert.equal(f.plays[0][2],true);
  assert.ok(f.plays[0][3].position>=1.5);
});

test('expired REST tokens refresh once and preserve the write body', async () => {
  const calls = [];
  let refreshed = 0;
  const result = token => ({data:{session:{user:{id:'a'},access_token:token}}});
  const ctx = {Request,state:{user:{id:'a'}}, SUPABASE_URL:'https://example.invalid',
    supabase:{auth:{getSession:async()=>result('old'),refreshSession:async()=>{refreshed++;return result('new');}}},
    fetch:async request=>{
      calls.push([request.headers.get('authorization'),await request.text()]);
      return Response.json({message:'JWT expired'}, {status:401});
    }};
  vm.runInNewContext(section('let refreshingSession;', 'const supabase = cloudAvailable'), ctx);
  await ctx.cloudFetch(ctx.SUPABASE_URL+'/rest/v1/tracks',{method:'POST',headers:{Authorization:'Bearer old'},body:'test'});
  assert.equal(refreshed,1);
  assert.deepEqual(calls,[['Bearer old','test'],['Bearer new','test']]);
});
