'use strict';
const fields = { title: 'Cím', artist: 'Előadó', genre: 'Műfaj', album: 'Album', duration: 'Hossz', added: 'Hozzáadva' };
let columns = read('columns', Object.keys(fields)), sort = read('sort', 'title'), descending = read('desc', false);
let visible = [], busyFiles = new Set();
function login(signup = false) {
    view = 'login';
    nav.hidden = $('account').hidden = true;
    page.innerHTML = '<form class="card stack"><h1>' + (signup ? 'Regisztráció' : 'Bejelentkezés') + '</h1>' +
        (signup ? '<label>Felhasználónév<input id="username" required maxlength="48"></label>' : '') +
        '<label>E-mail<input type="email" id="email" autocomplete="email" required></label><label>Jelszó<input type="password" id="password" minlength="6" required></label>' +
        '<button class="primary" id="enter">' + (signup ? 'Fiók létrehozása' : 'Belépés') + '</button>' +
        '<button type="button" id="switch">' + (signup ? 'Van már fiókom' : 'Regisztráció') + '</button>' +
        '<button type="button" id="offline">Offline könyvtár</button></form>';
    click('switch', () => login(!signup));
    click('offline', () => enter(true));
    page.querySelector('form').onsubmit = run(async (e) => {
        e.preventDefault();
        const button = $('enter');
        button.disabled = true;
        try {
            const body = { email: $('email').value.trim(), password: $('password').value };
            if (signup)
                body.data = { username: $('username').value.trim() };
            const a = await request('/auth/v1/' + (signup ? 'signup' : 'token?grant_type=password'), 'POST', body);
            if (!a?.access_token) {
                login();
                toast('Ellenőrizd az e-mail-fiókodat a megerősítéshez.');
                return;
            }
            await setAuth(a);
            await enter(false);
        }
        finally {
            button.disabled = false;
        }
    });
}
async function enter(local) {
    downloads = JSON.parse(await mobile('files'));
    offline = local;
    if (local) {
        const id = read('last');
        if (!id || !read('tracks:' + id, []).length)
            throw Error('Először jelentkezz be internetkapcsolattal.');
        me = { id, username: 'Offline' };
    }
    else {
        me = await getProfile(auth.user.id);
        if (!me)
            throw Error('Nem található a profil.');
        save('last', me.id);
    }
    nav.hidden = $('account').hidden = false;
    $('account').textContent = me.username;
    $('friends').hidden = $('people').hidden = offline;
    await home();
}
async function logout() {
    modal.close();
    reset();
    ++epoch;
    if (!offline) {
        await leave().catch(() => { });
        await endHost().catch(() => { });
        await api('/auth/v1/logout?scope=local', 'POST', {}).catch(() => { });
        await mobile('save', { token: '' });
    }
    auth = me = profile = follow = null;
    hosting = offline = false;
    queue = tracks = visible = [];
    sessionBar();
    login();
}
function tab(name) {
    view = name;
    ++epoch;
    for (const b of nav.children)
        b.classList.toggle('active', b.id === name);
    return epoch;
}
async function home() {
    if (follow)
        await leave();
    profile = null;
    return library(null);
}
async function library(p) {
    const n = tab('home');
    profile = p;
    page.innerHTML = '<p>Könyvtár betöltése…</p>';
    const id = (p || me).id;
    let rows;
    try {
        rows = offline ? read('tracks:' + id, []).filter(t => downloads.includes(keyOf(t))) : await getTracks(id);
    }
    catch (e) {
        if (epoch === n) {
            page.innerHTML = '<button id="retry">Újrapróbálás</button>';
            click('retry', () => library(p));
        }
        throw e;
    }
    if (n !== epoch)
        return;
    tracks = rows;
    if (!p && !offline)
        save('tracks:' + id, tracks);
    page.innerHTML = '<div class="row"><h1>' + esc(p ? p.username : offline ? 'Letöltések' : 'Könyvtár') + '</h1>' +
        (p ? '<button class="primary" id="join">Együtt hallgatom</button>' : offline ? '' : '<button id="add" class="primary">＋ URL</button>') +
        '</div><input id="query" type="search" placeholder="Keresés a látható mezőkben"><div class="row wrap"><select id="sort" aria-label="Rendezés">' +
        Object.entries(fields).map(([k, v]) => '<option value="' + k + '">' + v + '</option>').join('') +
        '</select><button id="order">' + (descending ? '↓' : '↑') + '</button><button id="fields">Mezők</button><small id="count"></small></div><div id="rows"></div>';
    if (p)
        click('join', join);
    else if (!offline)
        click('add', () => edit());
    $('query').oninput = render;
    $('sort').value = sort;
    $('sort').onchange = e => { sort = e.target.value; save('sort', sort); render(); publish(); };
    click('order', () => { descending = !descending; save('desc', descending); $('order').textContent = descending ? '↓' : '↑'; render(); });
    click('fields', () => {
        popup('Látható mezők', Object.entries(fields).map(([k, v]) => '<label><input type="checkbox" value="' + k + '" ' + (columns.includes(k) ? 'checked' : '') + '>' + v + '</label>').join('') + '<button id="save" class="primary">Mentés</button>');
        click('save', () => { const c = [...modal.querySelectorAll(':checked')].map(e => e.value); if (!c.length)
            throw Error('Válassz legalább egy mezőt.'); columns = c; save('columns', c); modal.close(); render(); });
    });
    render();
    sessionBar();
}
function value(t, k) {
    return k === 'duration' ? (t.duration_seconds ? time(t.duration_seconds) : '') : k === 'added' ? (t.created_at ? new Date(t.created_at).toLocaleDateString('hu-HU') : '') : t[k] || '';
}
function compare(a, b) {
    const c = sort === 'duration' ? (a.duration_seconds || 0) - (b.duration_seconds || 0) :
        String(a[sort === 'added' ? 'created_at' : sort] || '').localeCompare(String(b[sort === 'added' ? 'created_at' : sort] || ''), 'hu', { sensitivity: 'base' });
    return descending ? -c : c;
}
function render() {
    if (!$('rows'))
        return;
    const q = $('query').value.trim().toLocaleLowerCase('hu');
    visible = tracks.filter(t => columns.some(k => value(t, k).toLocaleLowerCase('hu').includes(q))).sort(compare);
    if (song && !follow && visible.some(t => keyOf(t) === keyOf(song)))
        queue = visible.slice();
    $('count').textContent = visible.length + ' szám';
    $('rows').innerHTML = visible.map((t, i) => {
        const values = columns.map(k => value(t, k)).filter(Boolean);
        return '<div class="row item"><button data-play="' + i + '" ' + (follow ? 'disabled' : '') + ' class="' + (song && keyOf(song) === keyOf(t) ? 'active' : '') + '">' +
            (downloads.includes(keyOf(t)) ? '↓ ' : '') + esc(values.shift() || '–') + '<small>' + esc(values.join(' · ')) + '</small></button><button aria-label="Műveletek" data-menu="' + i + '">•••</button></div>';
    }).join('') || '<p>Nincs megjeleníthető szám.</p>';
    $('rows').onclick = run(async (e) => {
        const b = e.target.closest('button');
        if (!b)
            return;
        if (b.dataset.menu != null)
            return menu(visible[b.dataset.menu]);
        if (!follow) {
            await start(visible[b.dataset.play], visible);
            render();
        }
    });
}
function menu(t) {
    const key = keyOf(t), local = downloads.includes(key);
    popup(t.title, '<p>' + esc([t.artist, t.album, t.genre].filter(Boolean).join(' · ')) + '</p><div class="stack">' +
        (profile ? '<button id="copy">＋ Saját könyvtárba</button>' : offline ? '' : '<button id="edit">Szerkesztés</button>') +
        (!profile && !yt(t.url) ? '<button id="download">' + (local ? 'Letöltés törlése' : 'Letöltés') + '</button>' : '') +
        '<button id="link">Link másolása</button>' +
        (!profile && !offline ? '<button class="danger" id="delete">Törlés a könyvtárból</button>' : '') + '</div>');
    click('link', async () => { await navigator.clipboard.writeText(t.url); modal.close(); toast('Link másolva.'); });
    if ($('copy'))
        click('copy', async () => {
            const own = await getTracks(me.id);
            if (own.some(x => canonical(x.url) === canonical(t.url)))
                throw Error('Ez a szám már szerepel a könyvtáradban.');
            const { id, ...copy } = t;
            copy.user_id = me.id;
            await api('tracks', 'POST', copy);
            modal.close();
            toast('Hozzáadva a saját könyvtárhoz.');
        });
    if ($('edit'))
        click('edit', () => edit(t));
    if ($('delete'))
        click('delete', () => confirmAction('Törlés', t.title + (local ? ' törlése a felhőből és a telefonról?' : ' törlése a felhőből?'), async () => {
            await api(trackPath(t), 'DELETE');
            if (song?.id === t.id) {
                reset();
                publish();
            }
            if (local) {
                try {
                    await mobile('remove', { key });
                    downloads = downloads.filter(x => x !== key);
                }
                catch {
                    toast('A helyi példányt nem sikerült törölni.');
                }
            }
            await home();
        }));
    if ($('download'))
        click('download', () => {
            if (local)
                return confirmAction('Letöltés törlése', 'A telefonon tárolt példány törlődik.', async () => {
                    await mobile('remove', { key });
                    downloads = downloads.filter(x => x !== key);
                    await home();
                });
            modal.close();
            return download(t);
        });
}
async function download(t) {
    const key = keyOf(t);
    if (busyFiles.has(key))
        throw Error('A letöltés folyamatban van.');
    busyFiles.add(key);
    toast('Letöltés elindítva…');
    try {
        await mobile('download', { key, title: t.title.slice(0, 55), url: t.url });
        downloads.push(key);
        render();
        toast('Letöltve: ' + t.title);
    }
    finally {
        busyFiles.delete(key);
    }
}
const trackPath = t => 'tracks?id=eq.' + encodeURIComponent(t.id) + '&user_id=eq.' + me.id;
async function saveDuration(t, sec) {
    if (!sec || !me || offline || me.id !== t.user_id)
        return;
    await api(trackPath(t) + '&url=eq.' + encodeURIComponent(t.url), 'PATCH', { duration_seconds: sec });
    const row = tracks.find(x => x.id === t.id && x.url === t.url);
    if (row && !profile) {
        row.duration_seconds = sec;
        save('tracks:' + me.id, tracks);
        render();
    }
}
function edit(t) {
    const names = { url: 'HTTPS-link', title: 'Cím', artist: 'Előadó', genre: 'Műfaj', album: 'Album' };
    popup(t ? 'Szerkesztés' : 'Új szám', Object.entries(names).map(([k, v]) => '<label>' + v + '<input id="f_' + k + '" type="' + (k === 'url' ? 'url' : 'text') + '" value="' + esc(t?.[k]) + '"></label>').join('') + '<button class="primary" id="save">Mentés</button>');
    click('save', async () => {
        const data = Object.fromEntries(Object.keys(names).map(k => [k, $('f_' + k).value.trim() || null]));
        if (!data.title || !/^https:\/\//i.test(data.url) || !new URL(data.url).hostname)
            throw Error('Adj meg címet és HTTPS-linket.');
        if (tracks.some(x => x.id !== t?.id && canonical(x.url) === canonical(data.url)))
            throw Error('Ez a link már szerepel a könyvtárban.');
        if (t?.url !== data.url) {
            if (t && downloads.includes(keyOf(t)))
                throw Error('Linkcsere előtt töröld a helyi példányt.');
            data.duration_seconds = null;
        }
        if (!t)
            data.user_id = me.id;
        const [row] = await api(t ? trackPath(t) : 'tracks', t ? 'PATCH' : 'POST', data, 'return=representation');
        modal.close();
        if (t && song?.id === t.id && t.url !== data.url) {
            reset();
            publish();
        }
        await home();
        if (row && !row.duration_seconds && !yt(row.url))
            mobile('duration', { url: row.url }).then(ms => saveDuration(row, Math.round(+ms / 1000))).catch(() => { });
    });
}
click('home', home);
