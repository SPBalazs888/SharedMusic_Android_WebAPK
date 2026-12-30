'use strict';
function avatar(p) { return /^https:\/\//.test(p.avatar_url) ? '<img alt="" src="' + esc(p.avatar_url) + '" referrerpolicy="no-referrer">' : ''; }
async function account() {
    popup(me.username, '<div class="stack">' + (offline ? '' : avatar(me) +
        '<label>Profilkép<input type="file" id="photo" accept="image/*"></label>' +
        '<label><input id="public" type="checkbox" ' + (me.is_public ? 'checked' : '') + '>Nyilvános profil</label>' +
        '<label><input id="auto" type="checkbox" ' + (me.auto_accept_listening ? 'checked' : '') + '>Közös hallgatás automatikus elfogadása</label>' +
        '<button id="folder">Letöltési mappa kiválasztása</button><small id="path"></small>') +
        '<button id="logout" class="danger">' + (offline ? 'Vissza a belépéshez' : 'Kijelentkezés') + '</button></div>');
    click('logout', logout);
    if (offline)
        return;
    for (const [id, k] of [['public', 'is_public'], ['auto', 'auto_accept_listening']]) {
        $(id).onchange = run(async (e) => {
            const box = e.target;
            box.disabled = true;
            try {
                await patchMe({ [k]: box.checked });
            }
            finally {
                box.checked = me[k];
                box.disabled = false;
            }
        });
    }
    $('photo').onchange = run(e => crop(e.target.files[0]));
    click('folder', async () => { const uri = await mobile('folder'); if ($('path'))
        $('path').textContent = decodeURIComponent(uri); });
    const path = await mobile('directory');
    if ($('path'))
        $('path').textContent = decodeURIComponent(path);
}
async function crop(file) {
    if (!file)
        return;
    const img = await createImageBitmap(file);
    popup('Profilkép igazítása', '<canvas id="canvas" width="512" height="512"></canvas><input id="zoom" type="range" min="1" max="4" step=".01" value="1"><button class="primary" id="upload">Mentés</button>');
    const canvas = $('canvas'), ctx = canvas.getContext('2d');
    let x = 0, y = 0, last;
    function draw() {
        const scale = 512 / Math.min(img.width, img.height) * +$('zoom').value;
        const w = img.width * scale, h = img.height * scale;
        x = Math.max((512 - w) / 2, Math.min((w - 512) / 2, x));
        y = Math.max((512 - h) / 2, Math.min((h - 512) / 2, y));
        ctx.fillStyle = '#1b1d2a';
        ctx.fillRect(0, 0, 512, 512);
        ctx.drawImage(img, (512 - w) / 2 + x, (512 - h) / 2 + y, w, h);
    }
    draw();
    $('zoom').oninput = draw;
    canvas.onpointerdown = e => { last = e; canvas.setPointerCapture(e.pointerId); };
    canvas.onpointermove = e => { if (last) {
        const f = 512 / canvas.clientWidth;
        x += (e.clientX - last.clientX) * f;
        y += (e.clientY - last.clientY) * f;
        last = e;
        draw();
    } };
    canvas.onpointerup = canvas.onpointercancel = () => last = null;
    click('upload', async () => {
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .9));
        const path = me.id + '/avatar.jpg';
        await api('/storage/v1/object/avatars/' + path, 'POST', blob);
        await patchMe({ avatar_url: SUPABASE_URL + '/storage/v1/object/public/avatars/' + path + '?v=' + Date.now() });
        img.close();
        modal.close();
    });
}
click('account', account);
let peopleRender = null, lastPeople = 0;
async function people(friends = false) {
    if (follow)
        await leave();
    const n = tab(friends ? 'friends' : 'people');
    profile = null;
    peopleRender = null;
    page.innerHTML = '<p>Profilok betöltése…</p>';
    const [users, favs, links, received, sent] = await Promise.all([
        api('profiles?is_public=eq.true&id=neq.' + me.id + '&order=username.asc&limit=1000'),
        api('profile_favorites?user_id=eq.' + me.id),
        api('friendships?user_id=eq.' + me.id),
        api('friend_requests?status=eq.pending&to_user=eq.' + me.id),
        api('friend_requests?status=eq.pending&from_user=eq.' + me.id)
    ]);
    const starred = new Set(favs.map(f => f.favorite_user_id)), ids = new Set(links.map(f => f.friend_id));
    const missing = [...new Set([...ids, ...received.map(r => r.from_user)])].filter(id => !users.some(u => u.id === id));
    if (missing.length)
        users.push(...await api('profiles?id=in.(' + missing.join(',') + ')'));
    if (epoch !== n)
        return;
    page.innerHTML = '<h1>' + (friends ? 'Barátok' : 'Nyilvános profilok') + '</h1><div id="requests"></div><input id="search" type="search" placeholder="Felhasználónév"><div class="row wrap"><select id="filter"><option value="all">Mindenki</option><option value="online">Elérhető</option><option value="star">Kedvencek</option><option value="friend">Barátok</option></select><button id="reload">Frissítés</button></div><div id="users"></div>';
    click('reload', () => people(friends));
    if (friends && received.length) {
        $('requests').innerHTML = '<h2>Felkérések</h2>' + received.map((r, i) => '<div class="row item">' + esc(users.find(p => p.id === r.from_user)?.username || r.from_user) + '<button data-yes="' + i + '">Elfogad</button><button data-no="' + i + '">Elutasít</button></div>').join('');
        $('requests').onclick = run(async (e) => {
            const b = e.target.dataset;
            if (b.yes != null)
                await api('rpc/accept_friend_request', 'POST', { request_id: received[b.yes].id });
            else if (b.no != null)
                await api('friend_requests?id=eq.' + received[b.no].id + '&to_user=eq.' + me.id, 'PATCH', { status: 'declined' });
            else
                return;
            await people(true);
        });
    }
    function draw() {
        if (epoch !== n)
            return;
        const q = $('search').value.toLowerCase(), filter = $('filter').value;
        const list = users.filter(p => (p.is_public || (friends && ids.has(p.id))) && p.username.toLowerCase().includes(q) &&
            (filter === 'all' || filter === 'star' && starred.has(p.id) || filter === 'online' && online(p) || filter === 'friend' && ids.has(p.id)))
            .sort((a, b) => (friends ? Number(ids.has(b.id)) - Number(ids.has(a.id)) : 0) || Number(starred.has(b.id)) - Number(starred.has(a.id)) || Number(online(b)) - Number(online(a)) || a.username.localeCompare(b.username, 'hu'));
        $('users').innerHTML = list.map((p, i) => '<div class="row item"><button data-open="' + i + '">' + esc(p.username) + '<small>' + (online(p) ? '🟢 Online' : 'Offline') + (ids.has(p.id) ? ' · Barát' : '') + '</small></button>' + avatar(p) +
            '<button data-star="' + i + '">' + (starred.has(p.id) ? '★' : '☆') + '</button>' +
            (friends ? '<button data-add="' + i + '" ' + (sent.some(r => r.to_user === p.id) || received.some(r => r.from_user === p.id) ? 'disabled' : '') + '>' + (ids.has(p.id) ? 'Eltávolít' : sent.some(r => r.to_user === p.id) ? 'Elküldve' : '＋') + '</button>' : '') + '</div>').join('') || '<p>Nincs találat.</p>';
        $('users').onclick = run(async (e) => {
            const b = e.target.closest("button")?.dataset || {}, p = list[b.open ?? b.star ?? b.add];
            if (!p)
                return;
            if (b.open != null) {
                if (hosting)
                    throw Error('Előbb fejezd be a közös hallgatást.');
                return library(p);
            }
            if (b.star != null) {
                if (starred.has(p.id)) {
                    await api('profile_favorites?user_id=eq.' + me.id + '&favorite_user_id=eq.' + p.id, 'DELETE');
                    starred.delete(p.id);
                }
                else {
                    await api('profile_favorites', 'POST', { user_id: me.id, favorite_user_id: p.id }, 'resolution=ignore-duplicates');
                    starred.add(p.id);
                }
                draw();
                return;
            }
            if (ids.has(p.id))
                return confirmAction('Barát eltávolítása', p.username, async () => { await api('rpc/remove_friendship', 'POST', { p_friend_id: p.id }); await people(true); });
            await api('friend_requests', 'POST', { from_user: me.id, to_user: p.id, status: 'pending' });
            await people(true);
        });
    }
    $('search').oninput = $('filter').onchange = draw;
    draw();
    peopleRender = async () => {
        if (epoch !== n)
            return;
        const fresh = await api('profiles?select=id,last_seen_at&is_public=eq.true&limit=1000');
        const times = new Map(fresh.map(p => [p.id, p.last_seen_at]));
        for (const p of users)
            if (times.has(p.id))
                p.last_seen_at = times.get(p.id);
        draw();
    };
}
click('people', () => people());
click('friends', () => people(true));
let lastPresence = 0, lastHeartbeat = 0, publishing = Promise.resolve(), lastFull = 0;
const updateRequest = (id, status) => api('listening_requests?id=eq.' + id, 'PATCH', { status, updated_at: iso() });
function sessionBar() {
    const bar = $('session');
    bar.hidden = !follow && !hosting;
    if (!bar.hidden) {
        bar.innerHTML = '<strong>' + esc(follow ? (follow.accepted ? 'Követés · ' : 'Várakozás · ') + follow.name : 'Közös hallgatás') + '</strong><button id="leave">Kilépés</button>';
        click('leave', () => follow ? leave() : endHost());
    }
    if ($('join')) {
        $('join').disabled = !!follow || !online(profile);
        $('join').textContent = online(profile) ? 'Együtt hallgatom' : 'Offline';
    }
    if ($('sort'))
        $('sort').disabled = $('order').disabled = !!follow;
    controls();
}
async function join() {
    const p = await getProfile(profile.id);
    if (!online(p))
        throw Error('A felhasználó offline.');
    if (!profile || profile.id !== p.id || follow)
        return;
    const [r] = await api('listening_requests', 'POST', { requester_id: me.id, owner_id: p.id, status: p.auto_accept_listening ? 'accepted' : 'pending' }, 'return=representation');
    if (!profile || profile.id !== p.id || follow) {
        await updateRequest(r.id, 'closed');
        return;
    }
    reset();
    follow = { id: r.id, owner: p.id, name: p.username, since: Date.now(), accepted: r.status === 'accepted' };
    sessionBar();
    render();
}
async function leave(close = true) {
    if (!follow)
        return;
    const id = follow.id;
    follow = null;
    reset();
    repeat = read('repeat', false);
    sort = read('sort', 'title');
    descending = read('desc', false);
    if ($('sort')) {
        $('sort').value = sort;
        $('order').textContent = descending ? '↓' : '↑';
    }
    sessionBar();
    render();
    if (close)
        await updateRequest(id, 'closed');
}
async function endHost() {
    if (!hosting)
        return;
    hosting = false;
    sessionBar();
    await publishing;
    await api('listening_requests?owner_id=eq.' + me.id + '&status=in.(pending,accepted)', 'PATCH', { status: 'closed', updated_at: iso() });
    await api('listening_sessions?owner_id=eq.' + me.id, 'DELETE');
}
function snapshot() {
    const valid = song && song.user_id === me.id;
    return { track_id: valid ? song.id : null, track_url: valid ? song.url : null, title: valid ? song.title : '', artist: valid ? song.artist || '' : '',
        position_ms: valid ? Math.floor(pos) : 0, is_playing: !!valid && playing, is_stopped: !valid || stopped, repeat_current: repeat, sort_column: sort, updated_at: iso() };
}
function publish(heartbeat = false) {
    if (!hosting || offline || follow)
        return;
    if (!heartbeat)
        lastFull = Date.now();
    const data = { owner_id: me.id, heartbeat_at: iso(), ...(heartbeat ? {} : snapshot()) };
    publishing = publishing.then(() => api('listening_sessions?on_conflict=owner_id', 'POST', data, 'resolution=merge-duplicates,return=minimal')).catch(e => { lastHeartbeat = 0; toast(e.message); });
}
function target(s) { return Math.max(0, +s.position_ms || 0) + (s.is_playing ? Math.max(0, Date.now() - Date.parse(s.updated_at)) : 0); }
async function sync(s) {
    if (!s?.track_url || !s.track_id) {
        if (song)
            reset();
        return;
    }
    const changed = follow.snapshot?.updated_at !== s.updated_at;
    follow.snapshot = s;
    if (!changed && waitingEnd)
        return;
    waitingEnd = false;
    repeat = !!s.repeat_current;
    if (fields[s.sort_column] && sort !== s.sort_column) {
        sort = s.sort_column;
        descending = false;
        if ($('sort'))
            $('sort').value = sort;
        render();
    }
    if (!song || song.id !== s.track_id || song.url !== s.track_url) {
        const t = tracks.find(t => t.id === s.track_id && t.url === s.track_url) || { id: s.track_id, url: s.track_url, title: s.title, artist: s.artist, user_id: follow.owner };
        await start(t, [t], target(s), s.is_playing);
        render();
    }
    if (changed || Math.abs(pos - target(s)) > 2200 || playing !== s.is_playing) {
        if (!s.is_stopped)
            seek(target(s));
        await state(s.is_playing, s.is_stopped);
    }
}
async function poll() {
    if (!me || offline || !auth)
        return;
    const user = me;
    if (Date.now() - lastPresence > 4000) {
        lastPresence = Date.now();
        await patchMe({ last_seen_at: iso() });
        if (profile && !follow) {
            const p = await getProfile(profile.id);
            if (p && profile?.id === p.id) {
                profile = p;
                sessionBar();
            }
        }
        if (view === 'friends' || view === 'people')
            await peopleRender?.();
    }
    if (me !== user)
        return;
    if (follow) {
        const f = follow;
        const [r] = await api('listening_requests?id=eq.' + f.id);
        if (f !== follow)
            return;
        if (!r || !['pending', 'accepted'].includes(r.status)) {
            await leave(false);
            toast('A közös hallgatás véget ért.');
            return;
        }
        if (r.status === 'pending') {
            if (Date.now() - f.since > 90000)
                await leave();
            return;
        }
        if (!f.accepted) {
            f.accepted = true;
            f.since = Date.now();
            sessionBar();
        }
        const [s] = await api('listening_sessions?owner_id=eq.' + f.owner);
        if (f !== follow)
            return;
        if (!s || Date.now() - Date.parse(s.heartbeat_at || s.updated_at) > 15000) {
            if (Date.now() - f.since > 15000) {
                await leave();
                toast('A házigazda nem elérhető.');
            }
            return;
        }
        await sync(s);
        return;
    }
    if (profile)
        return;
    const requests = await api('listening_requests?owner_id=eq.' + me.id + '&status=in.(pending,accepted)&order=created_at.asc');
    if (me !== user || follow || profile)
        return;
    const accepted = requests.filter(r => r.status === 'accepted');
    if (accepted.length) {
        if (!hosting) {
            const [old] = await api('listening_sessions?owner_id=eq.' + me.id);
            if (me !== user || profile || follow)
                return;
            if (Date.now() - Date.parse(old?.heartbeat_at || accepted[accepted.length - 1].created_at) > 15000 && accepted.every(r => Date.now() - Date.parse(r.created_at) > 15000)) {
                for (const r of accepted)
                    await updateRequest(r.id, 'closed');
                return;
            }
            hosting = true;
            sessionBar();
            lastHeartbeat = Date.now();
            publish();
        }
        else if (Date.now() - lastHeartbeat > 4000) {
            lastHeartbeat = Date.now();
            publish(Date.now() - lastFull < 20000);
        }
    }
    else if (hosting) {
        hosting = false;
        sessionBar();
        await api('listening_sessions?owner_id=eq.' + me.id, 'DELETE');
    }
    const r = requests.find(r => r.status === 'pending');
    if (!r || modal.open)
        return;
    if (Date.now() - Date.parse(r.created_at) > 90000)
        return updateRequest(r.id, 'closed');
    if (me.auto_accept_listening)
        return updateRequest(r.id, 'accepted');
    const p = await getProfile(r.requester_id);
    if (modal.open || user !== me)
        return;
    popup('Közös hallgatás', '<p>' + esc(p?.username || 'Egy felhasználó') + ' csatlakozna hozzád.</p><div class="row"><button id="accept" class="primary">Elfogadás</button><button id="decline">Elutasítás</button></div>');
    for (const [id, status] of [['accept', 'accepted'], ['decline', 'declined']])
        click(id, async () => { await updateRequest(r.id, status); modal.close(); });
}
async function loop() {
    try {
        await poll();
    }
    catch (e) {
        if (me && !offline && Date.now() - lastPeople > 30000) {
            lastPeople = Date.now();
            toast('Szinkronizálási hiba: ' + e.message);
        }
    }
    finally {
        setTimeout(loop, follow || hosting ? 900 : 3000);
    }
}
async function boot() {
    page.innerHTML = '<p>Fiók betöltése…</p>';
    try {
        const token = await mobile('restore');
        if (token) {
            await refresh(token);
            await enter(false);
        }
        else
            login();
    }
    catch (e) {
        me = null;
        login();
        toast('Nem sikerült visszaállítani a fiókot. ' + e.message);
    }
    loop();
}
boot();
