const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
(async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: Number(process.env.WIDTH || 360), height: 740 }, isMobile: true, hasTouch: true });
        const errors = [];
        page.on('pageerror', err => { errors.push(err.message); console.error(err); });
        const origin = 'https://appassets.androidplatform.net';
        await page.route('**/*', route => {
            const u = new URL(route.request().url());
            if (u.origin !== origin)
                return route.abort();
            return route.fulfill({ path: path.resolve(__dirname, '../app/src/main/assets', path.basename(u.pathname)) });
        });
        await page.addInitScript(() => {
            window.calls = [];
            window.Mobile = { postMessage(s) {
                    const q = JSON.parse(s);
                    calls.push(q);
                    setTimeout(() => receive('ok' + q.id, q.cmd === 'files' ? '[]' : q.cmd === 'position' ? '2500' : ''), 0);
                } };
        });
        page.setDefaultTimeout(4000);
        await page.goto(origin + '/assets/index.html');
        await page.waitForSelector('#enter');
        await page.click('#switch');
        await page.waitForSelector('#username');
        await page.click('#switch');
        await page.evaluate(() => {
            window.testTracks = ['Zene', 'Alma', 'Béke'].map((title, i) => ({ title, artist: 'Teszt', user_id: 'u', id: '' + (i + 1), url: 'https://example.org/' + i, duration_seconds: 100 }));
            window.user = { id: 'u', username: 'Teszt', is_public: true, last_seen_at: iso() };
            window.other = { ...user, id: 'v', username: 'Másik' };
            window.refreshed = 0;
            request = async (path, method, body) => {
                if (path.startsWith('/auth/')) {
                    if (path.includes('refresh_token'))
                        refreshed++;
                    return { user, access_token: 'a', refresh_token: 'r' };
                }
                if (path.includes('profiles?id=eq.'))
                    return [path.endsWith('.v') ? other : user];
                if (path.includes('/profiles?'))
                    return [other];
                if (path.includes('/tracks?'))
                    return testTracks;
                return [];
            };
        });
        await page.fill('#email', 'demo@example.org');
        await page.fill('#password', '123456');
        await page.click('#enter');
        await page.waitForSelector('#rows');
        assert.equal(await page.locator('[data-play]').count(), 3);
        assert.equal(await page.evaluate(() => visible[0].title), 'Alma');
        await page.fill('#query', 'béke');
        assert.equal(await page.locator('[data-play]').count(), 1);
        await page.fill('#query', '');
        await page.click('#fields');
        await page.uncheck('input[value=artist]');
        await page.click('#save');
        await page.fill('#query', 'Teszt');
        assert.equal(await page.locator('[data-play]').count(), 0);
        await page.fill('#query', '');
        await page.click('[data-play="0"]');
        await page.evaluate(() => playerEvent('ready' + generation, 100000));
        assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
        await page.click('#next');
        assert.equal(await page.evaluate(() => song.title), 'Béke');
        await page.click('#repeat');
        await page.evaluate(() => ended());
        assert.equal(await page.evaluate(() => song.title), 'Béke');
        await page.click('#stop');
        assert.equal(await page.evaluate(() => stopped), true);
        await page.evaluate(() => save('lyrics:' + canonical(song.url), { syncedLyrics: '[00:00.00]A\n[00:02.30]B' }));
        assert.equal(await page.evaluate(()=>parseLrc(localLyrics('1\n00:01:02,100 --> 00:01:03,000\nA').syncedLyrics)[0].ms),62100);
        await page.click('#lyrics');
        await page.evaluate(() => { pos = 2500; highlight(); });
        assert.equal(await page.textContent('#lines .active'), 'B');
        await page.click('#close');
        assert.equal(await page.evaluate(() => parseLrc('[offset:100]\n[00:02.50][00:03.5]X')[1].ms), 3400);
        assert.equal(await page.evaluate(() => canonical('https://youtu.be/0123456789A?t=1') === canonical('https://music.youtube.com/watch?v=0123456789A')), true);
        assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
        await page.click('#people');
        await page.waitForSelector('[data-open]');
        await page.click('[data-open]');
        await page.waitForSelector('#join');
        await page.evaluate(async () => {
            follow = { id: 'f', owner: 'v', name: 'Másik', accepted: true };
            sessionBar();
            await sync({ track_id: '4', track_url: 'https://example.org/4', position_ms: 1000, updated_at: iso(), is_playing: true });
            await ended();
        });
        assert.equal(await page.evaluate(() => waitingEnd && song.id === '4' && $('next').disabled), true);
        await page.evaluate(async () => { await sync({ track_id: '5', track_url: 'https://example.org/5', position_ms: 7000, updated_at: iso(), is_playing: false }); });
        assert.deepEqual(await page.evaluate(() => [song.id, pos, playing]), ['5', 7000, false]);
        assert.equal(await page.evaluate(() => modal.open), false);
        await page.click('#leave');
        await page.click('#home');
        await page.waitForSelector('#add');
        await page.evaluate(async () => { auth.until = 0; await Promise.all([api('a'), api('b'), api('c')]); });
        assert.equal(await page.evaluate(() => refreshed), 1);
        await page.click('#account');
        await page.waitForSelector('#folder');
        await page.click('#logout');
        await page.waitForSelector('#offline');
        await page.click('#offline');
        await page.waitForSelector('#rows');
        assert.equal(await page.locator('[data-play]').count(), 0);
        assert.deepEqual(errors, []);
        console.log('PASS - login, signup UI, sorting, filters, columns, playback, repeat, lyrics, canonical URL, mobile width, profiles, follower lock, remote change, refresh, logout, offline filter');
    }
    finally {
        await browser.close();
    }
})().catch(err => { console.error(err); process.exitCode = 1; });
