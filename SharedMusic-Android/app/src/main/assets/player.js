'use strict';
let song = null, queue = [], generation = 0, playing = false, ready = false, stopped = true, pos = 0, lengthMs = 0, repeat = read('repeat', false), volume = read('volume', 75), dragging = false, frame = null, ytReady = false, follow = null, hosting = false, manualUntil = 0, lines = [], activeLine = -1, loadingTimer, waitingEnd = false;
function controls() {
    $('deck').hidden = !song;
    $('play').textContent = playing ? 'Ⅱ' : '▶';
    $('repeat').classList.toggle('active', repeat);
    $('repeat').textContent = repeat ? '↻¹' : '↻';
    $('vol').textContent = volume + '%';
    for (const id of ['repeat', 'prev', 'play', 'next', 'stop', 'progress'])
        $(id).disabled = !!follow;
    if (song)
        $('now').textContent = [song.title, song.artist].filter(Boolean).join(' · ');
    $('elapsed').textContent = time(pos / 1000);
    $('duration').textContent = lengthMs ? time(lengthMs / 1000) : '–';
    if (!dragging) {
        $('progress').max = lengthMs || 1;
        $('progress').value = pos;
    }
}
function send(func, ...args) { frame?.contentWindow.postMessage(JSON.stringify({ event: 'command', func, args }), 'https://www.youtube.com'); }
function seek(ms) {
    pos = Math.max(0, Math.min(ms, lengthMs || ms));
    if (ready) {
        if (frame)
            send('seekTo', pos / 1000, true);
        else
            mobile('seek', { ms: Math.round(pos) });
    }
    controls();
}
async function state(on, stop = false) {
    playing = on;
    stopped = stop;
    if (stop)
        seek(0);
    if (ready) {
        if (frame)
            send(on ? 'playVideo' : 'pauseVideo');
        else
            await mobile(on ? 'play' : 'pause');
    }
    controls();
    publish();
}
function applyVolume() { if (frame)
    send('setVolume', volume);
else
    mobile('volume', { v: volume / 100 }); $('vol').textContent = volume + '%'; }
function reset() {
    dragging = false;
    ++generation;
    clearTimeout(loadingTimer);
    mobile('release');
    frame = null;
    $('video').replaceChildren();
    playing = ready = ytReady = waitingEnd = false;
    stopped = true;
    pos = lengthMs = 0;
    song = null;
    controls();
}
async function start(t, list, ms = 0, on = true) {
    if (!t)
        return;
    reset();
    let g = generation;
    song = t;
    queue = list.slice();
    pos = ms;
    playing = on;
    stopped = false;
    lengthMs = (t.duration_seconds || 0) * 1000;
    controls();
    render();
    if (modal.open && $('lines'))
        run(showLyrics)();
    const id = yt(t.url);
    loadingTimer = setTimeout(() => { if (g === generation && !ready)
        run(() => playerEvent('error' + g, 'Időtúllépés'))(); }, 30000);
    if (id) {
        frame = document.createElement('iframe');
        frame.title = 'YouTube';
        frame.allow = 'autoplay; encrypted-media; fullscreen';
        frame.src = 'https://www.youtube.com/embed/' + id + '?enablejsapi=1&playsinline=1&controls=' + (follow ? '0' : '1') + '&origin=' + encodeURIComponent(location.origin);
        frame.onload = () => frame?.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: g }), 'https://www.youtube.com');
        $('video').append(frame);
    }
    else {
        if (offline && !downloads.includes(keyOf(t)))
            throw Error('A fájl nincs letöltve.');
        try {
            await mobile('load', { url: t.url, key: keyOf(t), g });
        }
        catch (e) {
            if (g === generation)
                reset();
            throw e;
        }
    }
}
window.addEventListener('message', run(async (e) => {
    if (!frame || e.source !== frame.contentWindow || e.origin !== 'https://www.youtube.com')
        return;
    let d;
    try {
        d = JSON.parse(e.data);
    }
    catch {
        return;
    }
    if (d.event === 'onReady' && !ytReady) {
        ytReady = true;
        send('addEventListener', 'onStateChange');
        send('addEventListener', 'onError');
        await playerEvent('ready' + generation, lengthMs);
    }
    if (d.event === 'onError')
        await playerEvent('error' + generation, d.info);
    if (d.event === 'infoDelivery') {
        if (d.info.duration > 0)
            updateLength(Math.round(d.info.duration * 1000));
        if (ready && typeof d.info.currentTime === 'number')
            pos = d.info.currentTime * 1000;
    }
    if (d.event === 'onStateChange' && ready) {
        if (follow && ((d.info === 1 && !playing) || (d.info === 2 && playing))) {
            send(playing ? 'playVideo' : 'pauseVideo');
            return;
        }
        if (d.info === 0)
            await ended();
        else if ([1, 2].includes(d.info) && !follow && !stopped && playing !== (d.info === 1)) {
            playing = d.info === 1;
            controls();
            publish();
        }
    }
}));
function updateLength(ms) {
    if (!(ms > 0) || !song)
        return;
    lengthMs = ms;
    const sec = Math.round(ms / 1000);
    if (song.duration_seconds !== sec && !offline && !follow && song.user_id === me?.id) {
        song.duration_seconds = sec;
        run(() => saveDuration(song, sec))();
    }
}
async function playerEvent(name, v) {
    if (name === 'interrupt' && playing)
        return state(false);
    if (name === 'ready' + generation) {
        clearTimeout(loadingTimer);
        ready = true;
        updateLength(+v);
        applyVolume();
        seek(follow?.snapshot ? target(follow.snapshot) : pos);
        await state(playing, stopped);
    }
    else if (name === 'end' + generation)
        await ended();
    else if (name === 'error' + generation) {
        clearTimeout(loadingTimer);
        playing = ready = false;
        controls();
        publish();
        toast('Nem játszható le. Ellenőrizd a linket, a formátumot és a beágyazási engedélyt. (' + v + ')');
    }
}
async function ended() {
    if (follow) {
        waitingEnd = true;
        playing = false;
        controls();
        return;
    }
    if (repeat)
        return start(song, queue);
    return relative(1);
}
function relative(n) {
    const i = queue.findIndex(t => keyOf(t) === keyOf(song));
    return start(queue[(i + n + queue.length) % queue.length], queue);
}
click('prev', () => relative(-1));
click('next', () => relative(1));
click('play', () => ready ? state(!playing) : start(song, queue, pos, true));
click('stop', () => state(false, true));
click('repeat', () => { repeat = !repeat; save('repeat', repeat); controls(); publish(); });
$('progress').oninput = e => { dragging = true; $('elapsed').textContent = time(+e.target.value / 1000); };
$('progress').onchange = e => { dragging = false; seek(+e.target.value); publish(); };
$('progress').onpointercancel = () => dragging = false;
click('vol', () => {
    popup('Hangerő', '<input id="level" aria-label="Hangerő" type="range" min="0" max="100" value="' + volume + '"><p id="percent">' + volume + '%</p>');
    $('level').oninput = e => { volume = +e.target.value; save('volume', volume); applyVolume(); $('percent').textContent = volume + '%'; };
});
setInterval(run(async () => {
    if (!song)
        return;
    const g = generation;
    if (ready && playing && !frame) {
        const p = await mobile('position');
        if (g === generation)
            pos = +p;
    }
    controls();
    highlight();
}), 400);
function parseLrc(s) {
    const out = [];
    const offset = Number(s.match(/\[offset:([+-]?\d+)\]/i)?.[1] || 0);
    for (const line of s.split(/\r?\n/)) {
        const re = /\[(\d+):(\d{1,2})(?:[.:](\d+))?\]/g;
        for (const m of line.matchAll(re))
            out.push({ ms: (+m[1] * 60 + +m[2]) * 1000 + Math.round(Number('0.' + (m[3] || 0)) * 1000) - offset, text: line.replace(re, '').trim() });
    }
    return out.sort((a, b) => a.ms - b.ms);
}
function highlight() {
    const box = $('lines');
    if (!modal.open || !box || !lines.length)
        return;
    let i = lines.findLastIndex ? lines.findLastIndex(l => l.ms <= pos) : lines.filter(l => l.ms <= pos).length - 1;
    if (i !== activeLine) {
        box.children[activeLine]?.classList.remove('active');
        box.children[i]?.classList.add('active');
        activeLine = i;
    }
    const el = box.children[i];
    if (el && Date.now() > manualUntil) {
        const top = el.offsetTop - box.offsetTop - box.clientHeight / 2 + el.clientHeight / 2;
        if (Math.abs(top - box.scrollTop) > 2)
            box.scrollTo({ top, behavior: 'smooth' });
    }
}
function localLyrics(content) {
    const cues = [];
    for (const block of content.replace(/\r/g, '').split(/\n\s*\n/)) {
        const match = block.match(/(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})\s+-->[^\n]*\n([\s\S]+)/);
        if (!match) continue;
        const minute = Number(match[1] || 0) * 60 + Number(match[2]);
        cues.push('[' + minute + ':' + match[3] + '.' + match[4] + ']' + match[5].replace(/\n/g, ' '));
    }
    const syncedLyrics = cues.length ? cues.join('\n') : parseLrc(content).length ? content : '';
    return {syncedLyrics, plainLyrics: syncedLyrics ? '' : content};
}
async function showLyrics() {
    const t = song, k = 'lyrics:' + canonical(t.url);
    popup('Dalszöveg', '<div id="lines">Keresés…</div><a href="https://lrclib.net">LRCLIB</a><label>Saját szöveg vagy PC-s mentés<input type="file" id="importLyrics"></label>');
    $('importLyrics').onchange = run(async e => {
        const file = e.target.files[0];
        if (!file) return;
        if (file.size > 512000) throw Error('A fájl túl nagy.');
        let text = await file.text();
        if (file.name.toLowerCase().endsWith('.json')) text = JSON.parse(text).content;
        if (typeof text !== 'string' || !text.trim()) throw Error('Üres vagy hibás mentés.');
        save(k,localLyrics(text));
        if (song === t && modal.open) await showLyrics();
    });
    const box = $('lines');
    lines = [];
    activeLine = -1;
    manualUntil = 0;
    box.ontouchstart = box.ontouchmove = box.onwheel = () => manualUntil = Date.now() + 10000;
    let data = read(k);
    if (!data && !offline) {
        if (read('lrctime', 0) > Date.now())
            throw Error('Kérlek, próbáld újra később.');
        const params = new URLSearchParams({ track_name: t.title });
        if (t.artist)
            params.set('artist_name', t.artist);
        const res = await fetch('https://lrclib.net/api/search?' + params);
        if (res.status === 429)
            save('lrctime', Date.now() + (Number(res.headers.get('Retry-After')) || 60) * 1000);
        if (!res.ok)
            throw Error('A dalszöveg most nem érhető el.');
        const matches = await res.json();
        data = matches.filter(m => m.syncedLyrics || m.plainLyrics).sort((a, b) => {
            const score = m => (m.syncedLyrics ? 0 : 4) + (t.duration_seconds ? Math.abs(m.duration - t.duration_seconds) : 0);
            return score(a) - score(b);
        })[0];
        if (data && box === $('lines'))
            try {
                save(k, { syncedLyrics: data.syncedLyrics, plainLyrics: data.plainLyrics });
            }
            catch { }
    }
    if (box !== $('lines') || song !== t)
        return;
    lines = parseLrc(data?.syncedLyrics || '');
    if (lines.length)
        box.innerHTML = lines.map(l => '<p>' + esc(l.text || '♪') + '</p>').join('');
    else
        box.textContent = data?.plainLyrics || 'Nincs elérhető dalszöveg.';
    highlight();
}
click('lyrics', showLyrics);
