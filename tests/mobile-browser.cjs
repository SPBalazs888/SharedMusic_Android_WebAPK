const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const http = require('node:http');
const read = name => fs.readFileSync(path.join(__dirname, '../mobile_web', name), 'utf8');
const browser = process.env.CHROME_BIN || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sharedmusic-ui-'));
const fixture = `
try {
  state.user = {id:'test'};
  const song = {id:1,user_id:'test',title:'Hosszú cím '.repeat(15),url:'https://example.invalid/',artist:'Teszt'};
  await cacheOwnTracks([song,{...song,id:2}]);
  // Ten seconds of 8-bit unsigned mono silence, no network media.
  const bytes = new Uint8Array(80044);
  const view = new DataView(bytes.buffer);
  for (const [offset,tag] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']]) bytes.set(new TextEncoder().encode(tag),offset);
  for (const [offset,value] of [[4,80036],[16,16],[24,8000],[28,8000],[40,80000]]) view.setUint32(offset,value,true);
  for (const [offset,value] of [[20,1],[22,1],[32,1],[34,8]]) view.setUint16(offset,value,true);
  bytes.fill(128,44);
  const blob = new Blob([bytes],{type:'audio/wav'});
  await idbPut(AUDIO_STORE,{key:'test:1',trackId:'1',userId:'test',blob});
  state.user = null;
  await startApp({id:'test'},true);
  if ($$('.track-card').length !== 1) throw Error('offline filter');
  await playTrack(song,0);
  if (!audio.src.startsWith('blob:') || audio.paused || audio.duration !== 10) throw Error('local playback');
  await pausePlayback(false);
  setCurrentTime(3,false);
  if (!audio.paused || Math.abs(audio.currentTime - 3) > 0.1) throw Error('pause/seek');
  await resumePlayback(false);
  if (audio.paused) throw Error('resume');
  for (const selector of ['#appContent','.track-card','.player-controls','.player-track','#playerDock']) {
    const el = $(selector);
    if (!el.clientWidth || el.scrollWidth > el.clientWidth + 1)
      throw Error(selector+' width '+el.scrollWidth+' / '+el.clientWidth);
  }
  $('#collapsePlayer').click();
  if (getComputedStyle($('.volume-row')).display !== 'none') throw Error('collapse');
  await idbPut(META_STORE,{key:lyricsKey(song),lyrics:{content:'[00:02.30]Test', format:'lrc'}});
  await openLyricsDialog();
  updateLyricsPosition(3);
  if (!$('.lyrics-line.active')) throw Error('lyric cache');
  await stopPlayback(false);
  if (state.currentObjectUrl || state.currentTrack) throw Error('stop');
  parent.postMessage('PASS '+innerWidth, '*');
} catch(e) { parent.postMessage('FAIL '+e.stack,'*'); }
`;
const page = read('index.html').split('<script src=')[0].replace(/<link[^>]+>/g,'')
  .replace('</head>',()=>'<style>'+read('styles.css')+'</style></head>')
  + '<script>window.onerror=m=>parent.postMessage("FAIL "+m,"*")</script><script type=module>'
  + read('app.js') + '\n' + fixture + '</script>';
const widths = [320,360,412,640];

const wrapper = '<body><script>window.onmessage=e=>fetch("/report",{method:"POST",body:e.data})</script>'
  + widths.map(width=>'<iframe width="'+width+'" height="760" src="/test"></iframe>').join('');
const reports = [];
const server = http.createServer((req,res)=>{
  if (req.url === '/report') {
    let report = '';
    req.on('data', chunk=>{ report += chunk; });
    req.on('end', ()=>{
      res.end();
      reports.push(report);
      console.log(report);
      if (reports.length === widths.length) finish();
    });
    return;
  }
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end(req.url === '/test' ? page : req.url === '/' ? wrapper : '');
});
let child, timer;
function finish() {
  clearTimeout(timer);
  if (widths.some(width=>!reports.includes('PASS '+width))) process.exitCode = 1;
  child?.kill();
  server.close();
  server.closeAllConnections();
}
server.listen(0,'127.0.0.1',()=>{
  child = spawn(browser,['--headless','--autoplay-policy=no-user-gesture-required','--disable-background-networking','--disable-gpu','--no-first-run',
    '--user-data-dir='+dir,'http://127.0.0.1:'+server.address().port+'/'],{stdio:'ignore',windowsHide:true});
  child.on('error', error=>{console.error(error); finish();});
  timer = setTimeout(()=>{console.error('Browser timeout'); finish();},20000);
});
