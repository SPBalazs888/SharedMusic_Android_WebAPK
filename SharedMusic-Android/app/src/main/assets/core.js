'use strict';
const $ = id => document.getElementById(id), page = $('page'), modal = $('modal'), nav = document.querySelector('nav');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const read = (k, d) => JSON.parse(localStorage.getItem(k) ?? 'null') ?? d, save = (k, v) => localStorage.setItem(k, JSON.stringify(v));
const time = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
const iso = () => new Date().toISOString();
const online = p => Date.now() - Date.parse(p?.last_seen_at) <= 12000;
function yt(url) {
    try {
        const u = new URL(url), h = u.hostname.replace(/^(www|music|m)\./, '');
        const id = h === 'youtu.be' ? u.pathname.split('/')[1] : h === 'youtube.com' ? u.searchParams.get('v') || u.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/)?.[1] : '';
        return /^[\w-]{11}$/.test(id || '') ? id : null;
    }
    catch {
        return null;
    }
}
function canonical(u) { return yt(u) || u.trim().replace(/\/+$/, ''); }
let timer, serial = 0, callbacks = new Map();
function toast(s) {
    if (modal.open) {
        $('error').textContent = s;
        return;
    }
    $('toast').textContent = s;
    $('toast').hidden = false;
    clearTimeout(timer);
    timer = setTimeout(() => $('toast').hidden = true, 4200);
}
function run(fn) { return async (e) => { try {
    await fn(e);
}
catch (err) {
    toast(err.message || String(err));
} }; }
const click = (id, fn) => $(id).onclick = run(fn);
function popup(title, html) {
    modal.innerHTML = '<div class="row"><h2>' + esc(title) + '</h2><button id="close" aria-label="Bezárás">✕</button></div>' + html + '<div id="error" role="alert"></div>';
    if (!modal.open)
        modal.showModal();
    click('close', () => modal.close());
}
function confirmAction(title, text, fn) {
    popup(title, '<p>' + esc(text) + '</p><button class="primary" id="yes">Megerősítés</button>');
    click('yes', async () => { modal.close(); await fn(); });
}
function mobile(cmd, data = {}) {
    return new Promise((ok, fail) => { let id = ++serial; callbacks.set(id, { ok, fail }); Mobile.postMessage(JSON.stringify({ ...data, cmd, id })); });
}
function receive(name, v) {
    const m = /^(ok|err)(\d+)$/.exec(name);
    if (!m)
        return run(() => playerEvent(name, v))();
    const cb = callbacks.get(+m[2]);
    callbacks.delete(+m[2]);
    if (cb)
        m[1] === 'ok' ? cb.ok(v) : cb.fail(new Error(v));
}
let auth = null, refreshing = null, me = null, offline = false, profile = null, tracks = [], downloads = [], view = '', epoch = 0;
const keyOf = t => t.user_id + '_' + t.id;
async function request(path, method = 'GET', body, prefer = '', token = '') {
    const headers = { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + (token || SUPABASE_KEY) };
    if (!token && SUPABASE_KEY.startsWith('sb_'))
        delete headers.Authorization;
    if (prefer)
        headers.Prefer = prefer;
    if (body instanceof Blob) {
        headers['Content-Type'] = body.type;
        headers['x-upsert'] = 'true';
    }
    else if (body) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(body);
    }
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 15000);
    try {
        const res = await fetch(SUPABASE_URL + path, { method, headers, body, signal: controller.signal });
        const raw = await res.text();
        let data;
        try {
            data = JSON.parse(raw);
        }
        catch {
            data = null;
        }
        if (!res.ok)
            throw Object.assign(new Error(data?.message || data?.msg || data?.error_description || 'Hálózati hiba ' + res.status), { status: res.status });
        return data;
    }
    finally {
        clearTimeout(timeout);
    }
}
async function setAuth(a) {
    await mobile('save', { token: a.refresh_token });
    auth = a;
    auth.until = Date.now() + 1000 * (a.expires_in || 3600);
}
function refresh(token) {
    if (!refreshing)
        refreshing = request('/auth/v1/token?grant_type=refresh_token', 'POST', { refresh_token: token })
            .then(setAuth).finally(() => refreshing = null);
    return refreshing;
}
async function api(path, method, body, prefer) {
    if (!auth || offline)
        throw Error('Bejelentkezés szükséges.');
    if (Date.now() > auth.until - 120000)
        await refresh(auth.refresh_token);
    const a = auth, url = path.startsWith('/') ? path : '/rest/v1/' + path;
    try {
        return await request(url, method, body, prefer, a.access_token);
    }
    catch (e) {
        if (e.status !== 401 || !auth)
            throw e;
        if (auth === a)
            await refresh(a.refresh_token);
        return request(url, method, body, prefer, auth.access_token);
    }
}
const getProfile = async (id) => (await api('profiles?id=eq.' + encodeURIComponent(id)))[0];
const patchMe = async (data) => { await api('profiles?id=eq.' + me.id, 'PATCH', data); Object.assign(me, data); };
const getTracks = id => api('tracks?select=id,user_id,url,title,artist,genre,album,duration_seconds,created_at&order=created_at.desc&user_id=eq.' + encodeURIComponent(id));
function back() {
    if (modal.open)
        modal.close();
    else if (me && (profile || view !== 'home'))
        run(home)();
    else
        mobile('exit');
}
