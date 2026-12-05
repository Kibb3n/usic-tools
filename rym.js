// RYM import (experimental), shared by every µsic tools page.
//
// The homepage's beta menu parses a RateYourMusic CSV export and saves it as
//   localStorage.rymImport = { importedAt, albums: [{ artist, title, year, rating (1-10, 0 = unrated), reviewed }] }
//
// This script then works through it in the background on whichever µsic tools page is open,
// finding each candidate on Apple Music, and saves what it finds as
//   localStorage.rymMatch = { importedAt, albums: { key: hit | null }, artists: { key: hit | null }, done, pausedUntil }
// so recommendations never wait on a lookup. Candidates are every album rated 4/5 or higher (at least the
// top 60), every reviewed album and the top 60 artists; only full albums (6+ tracks, no singles or EPs) count.
// Progress is saved as it goes, carries on across pages and visits, and only one open tab does the work.
//
// Pages read it through window.RYM: lists() for the matched picks, mix() for a fresh random order each visit
// and onChange() to hear about progress. Without an import none of this does anything.
(function () {
    const STORAGE = 'rymImport';
    const MATCH = 'rymMatch';
    const LOCK = 'rymMatchLock';
    const MIN_TRACKS = 6;
    const POOL_ARTISTS = 60;
    const POOL_MIN_ALBUMS = 60;

    const read = (key) => { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (_) { return null; } };
    const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (_) { return false; } };
    const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/&|\band\b/g, '').replace(/[^\p{L}\p{N}]/gu, '');
    const albumKey = (a) => norm(a.artist) + '|' + norm(a.title);
    const byRating = (a, b) => b.rating - a.rating || (b.year || 0) - (a.year || 0);
    const stars = (rating) => `${(rating / 2).toFixed(1).replace(/\.0$/, '')}/5`;

    const readImport = () => {
        const d = read(STORAGE);
        return d && Array.isArray(d.albums) && d.albums.length ? d : null;
    };
    const readMatch = (data) => {
        const m = read(MATCH);
        return m && data && m.importedAt === data.importedAt ? m : { importedAt: data ? data.importedAt : null, albums: {}, artists: {}, done: false };
    };

    // Artists by weighted average rating, so one 5-star album doesn't outrank ten 4.5s
    function topArtists(albums) {
        const rated = albums.filter(a => a.rating > 0);
        if (!rated.length) return [];
        const mean = rated.reduce((s, a) => s + a.rating, 0) / rated.length;
        const groups = new Map();
        for (const a of rated) {
            const k = norm(a.artist);
            if (!k || k === 'variousartists') continue;
            if (!groups.has(k)) groups.set(k, { name: a.artist, albums: [] });
            groups.get(k).albums.push(a);
        }
        return [...groups.values()].map(g => {
            const sum = g.albums.reduce((s, a) => s + a.rating, 0);
            return {
                name: g.name,
                count: g.albums.length,
                average: sum / g.albums.length,
                score: (sum + 2 * mean) / (g.albums.length + 2),
                best: [...g.albums].sort(byRating)[0],
            };
        }).sort((a, b) => b.score - a.score || b.count - a.count);
    }

    // The candidates that get matched
    function pools(data) {
        const rated = data.albums.filter(a => a.rating > 0).sort(byRating);
        let top = rated.filter(a => a.rating >= 8);
        if (top.length < POOL_MIN_ALBUMS) top = rated.slice(0, POOL_MIN_ALBUMS);
        return {
            rated: top,
            reviewed: data.albums.filter(a => a.reviewed).sort(byRating),
            artists: topArtists(data.albums).slice(0, POOL_ARTISTS),
        };
    }

    // The matched picks, each with its iTunes item as `hit`, plus progress
    function lists(data) {
        data = data || readImport();
        if (!data) return null;
        const m = readMatch(data);
        const p = pools(data);
        const albumHit = (a) => m.albums[albumKey(a)];
        const artistHit = (a) => m.artists[norm(a.name)];
        const keys = new Set();
        let checked = 0;
        for (const a of [...p.rated, ...p.reviewed]) {
            const k = albumKey(a);
            if (keys.has(k)) continue;
            keys.add(k);
            if (k in m.albums) checked++;
        }
        for (const a of p.artists) if (norm(a.name) in m.artists) checked++;
        return {
            rated: p.rated.filter(albumHit).map(a => ({ ...a, hit: albumHit(a) })),
            reviewed: p.reviewed.filter(albumHit).map(a => ({ ...a, hit: albumHit(a) })),
            artists: p.artists.filter(artistHit).map(a => ({ ...a, hit: artistHit(a) })),
            done: !!m.done,
            paused: !m.done && (m.pausedUntil || 0) > Date.now(),
            checked,
            total: keys.size + p.artists.length,
        };
    }

    // A different mix on every visit, favouring higher ratings (weighted random order). The order of a
    // pick stays put for the rest of the visit, so lists don't reshuffle while matching adds to them.
    const randoms = new Map();
    const random = (k) => { if (!randoms.has(k)) randoms.set(k, Math.random()); return randoms.get(k); };
    function mix(list, kind) {
        const weight = (r) => Math.pow(Math.max(0.5, (kind === 'artists' ? r.average : r.rating) - 6), 2);
        const key = (r) => kind === 'artists' ? 'a|' + norm(r.name) : albumKey(r);
        const order = new Map(list.map(r => [r, Math.pow(random(key(r)), 1 / weight(r))]));
        return [...list].sort((a, b) => order.get(b) - order.get(a));
    }

    // ── iTunes lookups ──
    // Plain requests rather than JSONP, so Apple can answer repeats from its cache, and a request budget to
    // stay under its rate limit: a burst of 20, then one every 2 seconds.
    let tokens = 20, tokenTime = Date.now();
    async function request(url) {
        for (;;) {
            const now = Date.now();
            tokens = Math.min(20, tokens + (now - tokenTime) / 2000);
            tokenTime = now;
            if (tokens >= 1) { tokens -= 1; break; }
            await new Promise(r => setTimeout(r, (1 - tokens) * 2000 + 20));
        }
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 20000);
        try {
            const res = await fetch(url, { signal: ctrl.signal });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return await res.json();
        } finally {
            clearTimeout(timer);
        }
    }
    const isFullAlbum = (r) => (r.trackCount || 0) >= MIN_TRACKS && !/ - (single|ep)$/i.test(r.collectionName || '');
    function matchTitle(albums, title) {
        const t = norm(title);
        if (!t) return null;
        const full = albums.filter(isFullAlbum);
        return full.find(r => norm(r.collectionName) === t) || full.find(r => norm(r.collectionName).startsWith(t)) || null;
    }
    // Every album iTunes has for an artist, fetched once per artist
    const artistAlbums = new Map();
    function findArtistAlbums(name) {
        const key = norm(name);
        if (!artistAlbums.has(key)) {
            const p = (async () => {
                const data = await request(`https://itunes.apple.com/search?term=${encodeURIComponent(name)}&entity=musicArtist&limit=10`);
                const artist = (data.results || []).find(r => r.wrapperType === 'artist' && norm(r.artistName) === key);
                if (!artist) return { artist: null, albums: [] };
                const list = await request(`https://itunes.apple.com/lookup?id=${artist.artistId}&entity=album&limit=200`);
                return { artist, albums: (list.results || []).filter(r => r.wrapperType === 'collection') };
            })();
            p.catch(() => artistAlbums.delete(key));
            artistAlbums.set(key, p);
        }
        return artistAlbums.get(key);
    }
    const albumHit = (a) => a ? { collectionId: a.collectionId, collectionName: a.collectionName, artistId: a.artistId, artistName: a.artistName, artworkUrl100: a.artworkUrl100, trackCount: a.trackCount, releaseDate: a.releaseDate, primaryGenreName: a.primaryGenreName, collectionType: a.collectionType } : null;
    // Usable if they have a full album; the card shows their top-rated one if possible
    const artistHit = (artist, albums, rec) => {
        const cover = artist && ((rec.best && matchTitle(albums, rec.best.title)) || albums.find(isFullAlbum));
        return cover ? { artistId: artist.artistId, artistName: artist.artistName, artistLinkUrl: artist.artistLinkUrl, primaryGenreName: artist.primaryGenreName, artworkUrl100: cover.artworkUrl100 } : null;
    };
    const searchAlbum = async (rec) => {
        const data = await request(`https://itunes.apple.com/search?term=${encodeURIComponent(`${rec.artist} ${rec.title}`)}&entity=album&limit=15`);
        return matchTitle((data.results || []).filter(r => r.wrapperType === 'collection' && norm(r.artistName) === norm(rec.artist)), rec.title);
    };

    // ── Background matching ──
    const listeners = new Set();
    const notify = () => listeners.forEach(fn => { try { fn(); } catch (_) { } });
    const tabId = Math.random().toString(36).slice(2);
    let running = false;
    let retryTimer = null;

    // One tab at a time: the tab doing the work refreshes a lock; others wait for it to go stale
    const lockFree = () => { const l = read(LOCK); return !l || l.id === tabId || Date.now() - l.t > 15000; };
    const holdLock = () => write(LOCK, { id: tabId, t: Date.now() });
    const dropLock = () => { const l = read(LOCK); if (l && l.id === tabId) localStorage.removeItem(LOCK); };

    async function start() {
        clearTimeout(retryTimer);
        if (running) return;
        const data = readImport();
        if (!data) return;
        const m = readMatch(data);
        if (m.done) return;
        if (!lockFree()) { retryTimer = setTimeout(start, 20000); return; }
        holdLock();
        running = true;
        const heartbeat = setInterval(holdLock, 5000);
        try {
            await run(data, m);
        } finally {
            running = false;
            clearInterval(heartbeat);
            dropLock();
        }
        // The import was replaced while this run was going: start on the new one
        const now = readImport();
        if (now && !readMatch(now).done) retryTimer = setTimeout(start, 1000);
    }

    async function run(data, m) {
        const p = pools(data);
        const shuffle = (arr) => { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; };
        // Albums in priority order: reviews first, then by rating (10s, then 9s...), random within a rating
        const ordered = [];
        const seen = new Set();
        const add = (a) => { const k = albumKey(a); if (!seen.has(k) && !(k in m.albums)) { seen.add(k); ordered.push(a); } };
        p.reviewed.forEach(add);
        for (const r of [...new Set(p.rated.map(a => a.rating))]) shuffle(p.rated.filter(a => a.rating === r)).forEach(add);
        // One job per artist, so an artist's albums (and the artist pick itself) are matched from a single
        // look at their catalogue instead of a search each. Jobs run in the order of each artist's first album;
        // artist picks are spread in, about one per three albums.
        const groups = new Map();
        const group = (name, order) => {
            const k = norm(name);
            if (!groups.has(k)) groups.set(k, { key: k, name, albums: [], artist: null, order });
            return groups.get(k);
        };
        ordered.forEach((a, i) => group(a.artist, i).albums.push(a));
        p.artists.forEach((a, i) => { if (!(norm(a.name) in m.artists)) { const g = group(a.name, i * 3); g.artist = a; g.order = Math.min(g.order, i * 3); } });
        const queue = [...groups.values()].sort((a, b) => a.order - b.order);

        const runJob = async (g) => {
            if (g.albums.length === 1 && !g.artist) {
                // A lone album: a direct search is usually enough
                const rec = g.albums[0];
                m.albums[albumKey(rec)] = albumHit((await searchAlbum(rec)) || matchTitle((await findArtistAlbums(rec.artist)).albums, rec.title));
                return;
            }
            const { artist, albums } = await findArtistAlbums(g.name);
            for (const rec of g.albums) {
                // Not listed under that exact name (e.g. some collaborations): search for the album instead
                m.albums[albumKey(rec)] = albumHit(artist ? matchTitle(albums, rec.title) : await searchAlbum(rec));
            }
            if (g.artist) m.artists[g.key] = artistHit(artist, albums, g.artist);
        };

        let saveTimer = null;
        const save = () => { saveTimer = null; if (current()) { write(MATCH, m); notify(); } };
        const saveSoon = () => { if (!saveTimer) saveTimer = setTimeout(save, 1500); };
        const current = () => { const d = readImport(); return !!d && d.importedAt === data.importedAt; };

        let pause = 30000;
        const worker = async () => {
            while (queue.length) {
                const job = queue.shift();
                for (;;) {
                    if (!current()) return;
                    try {
                        await runJob(job);
                        pause = 30000;
                        break;
                    } catch (_) {
                        // Usually rate limiting: wait (longer each time in a row, up to 5 minutes) and try again
                        if ((m.pausedUntil || 0) < Date.now()) {
                            m.pausedUntil = Date.now() + pause;
                            pause = Math.min(pause * 2, 300000);
                            save();
                        }
                        await new Promise(r => setTimeout(r, Math.max(1000, m.pausedUntil - Date.now())));
                    }
                }
                saveSoon();
            }
        };
        await Promise.all([worker(), worker(), worker()]);
        clearTimeout(saveTimer);
        if (!current()) return;
        m.done = true;
        delete m.pausedUntil;
        save();
    }

    // Hear about imports, removals and progress, in this tab and others. Returns an unsubscribe function.
    function onChange(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
    }
    window.addEventListener('storage', (e) => {
        if (e.key === STORAGE || e.key === MATCH) notify();
        if (e.key === STORAGE) setTimeout(start, 500); // a new import (or one taken over from a closed tab)
    });

    localStorage.removeItem('rymLookups'); // left over from an earlier version
    window.RYM = { STORAGE, MATCH, readImport, lists, mix, norm, stars, start, onChange, notify };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(start, 1500));
    else setTimeout(start, 1500);
})();
