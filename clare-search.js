'use strict';
// =============================================================================
// clare-search.js
// Finds the right part of clare-knowledge.md for a question.
// Parses the markdown into entries, indexes them (BM25 with light stemming and
// synonym expansion) and returns the best matches with a confidence signal.
// No dependencies.
// =============================================================================

const fs = require('fs');

const STOP = new Set((
    'a an the and or but if so of to in on at for with by from as is are was were be been am do does did i me my you your ' +
    'we our it its this that these those can could would should will just please tell show want need get got how what why ' +
    'when where who which there here any some about into out up down over not no yes ok okay hi hello hey clare way'
).split(' '));

// Different words people use for the same thing in the docs.
const SYN = {
    download: ['save', 'offline', 'file'],
    save: ['download', 'watchlist'],
    offline: ['download', 'save'],
    watch: ['play', 'stream'],
    play: ['watch', 'stream'],
    stream: ['watch', 'play'],
    friend: ['party', 'cinema', 'room', 'together', 'invite'],
    together: ['cinema', 'party', 'room'],
    party: ['cinema', 'room', 'together'],
    cinema: ['room', 'together'],
    room: ['cinema', 'radar', 'join'],
    radar: ['room', 'find', 'public'],
    phone: ['mobile', 'install', 'home', 'screen'],
    mobile: ['phone', 'install'],
    app: ['install', 'home', 'screen'],
    install: ['app', 'home', 'screen'],
    buffer: ['slow', 'lag', 'load', 'stuck'],
    lag: ['buffer', 'slow'],
    slow: ['buffer', 'lag', 'wake'],
    black: ['play', 'video', 'blank'],
    error: ['problem', 'fail', 'issue', 'broken'],
    fail: ['error', 'problem', 'issue'],
    broken: ['error', 'problem', 'fail'],
    bookmark: ['watchlist', 'save'],
    watchlist: ['bookmark', 'save', 'list'],
    list: ['watchlist'],
    login: ['account', 'sign'],
    account: ['sign', 'login'],
    delete: ['remove'],
    remove: ['delete'],
    private: ['link', 'invite', 'radar'],
    capacity: ['full', 'limit', 'join'],
    full: ['capacity', 'limit'],
    limit: ['capacity', 'full'],
    subtitle: ['caption'],
    caption: ['subtitle'],
    trailer: ['preview', 'video'],
    cost: ['free', 'pay', 'subscription'],
    price: ['free', 'pay', 'subscription'],
    pay: ['free', 'subscription'],
    safe: ['privacy', 'data', 'kid'],
    privacy: ['data', 'safe'],
    search: ['find', 'look'],
    find: ['search', 'look'],
    genre: ['category', 'browse'],
    category: ['genre', 'browse'],
};

function stem(w) {
    if (w.length < 4) return w;
    if (w.endsWith('ies')) return w.slice(0, -3) + 'y';
    if (/(ches|shes|sses|xes|zes)$/.test(w)) return w.slice(0, -2);
    if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us')) w = w.slice(0, -1);
    if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
    else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
    return w;
}

const tokenize = text =>
    String(text || '').toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').replace(/-/g, ' ')
        .split(/\s+/).filter(w => w && !STOP.has(w)).map(stem);

// ── markdown → entries ──────────────────────────────────────────────────────
function parse(markdown) {
    const entries = [];
    let section = 'General', cur = null;
    const flush = () => { if (cur && cur.lines.join('').trim()) entries.push(cur); cur = null; };
    const text = String(markdown || '').replace(/<!--[\s\S]*?-->/g, '').replace(/\r/g, '');
    for (const raw of text.split('\n')) {
        const line = raw.trimEnd();
        if (/^# /.test(line)) continue;
        if (/^## /.test(line)) { flush(); section = line.slice(3).trim(); continue; }
        if (/^### /.test(line)) { flush(); cur = { section, title: line.slice(4).trim(), lines: [] }; continue; }
        if (cur) cur.lines.push(line);
    }
    flush();
    return entries.map((e, i) => ({
        id: i, section: e.section, title: e.title,
        text: e.lines.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
    }));
}

// ── index ───────────────────────────────────────────────────────────────────
function createKnowledge(markdown) {
    const docs = parse(markdown);
    const N = docs.length || 1;
    const df = new Map();

    docs.forEach(d => {
        // the title counts three times, the section once, so a question that mirrors a title wins
        d.tokens = [].concat(tokenize(d.title), tokenize(d.title), tokenize(d.title), tokenize(d.section), tokenize(d.text));
        d.tf = new Map();
        d.tokens.forEach(t => d.tf.set(t, (d.tf.get(t) || 0) + 1));
        d.titleSet = new Set(tokenize(d.title));
        new Set(d.tokens).forEach(t => df.set(t, (df.get(t) || 0) + 1));
    });
    const avgLen = docs.reduce((a, d) => a + d.tokens.length, 0) / N || 1;
    const idf = t => Math.log(1 + (N - (df.get(t) || 0) + 0.5) / ((df.get(t) || 0) + 0.5));
    const K1 = 1.4, B = 0.75;

    function expand(tokens) {
        const weights = new Map();
        tokens.forEach(t => weights.set(t, 1));
        // a word the docs never use ("offline") leans harder on its synonyms than one they do use
        tokens.forEach(t => (SYN[t] || []).forEach(s => { const st = stem(s), w = (df.get(t) || 0) === 0 ? 0.9 : 0.45; if ((weights.get(st) || 0) < w) weights.set(st, w); }));
        return weights;
    }

    function search(query, k = 3) {
        const base = tokenize(query);
        if (!base.length || !docs.length) return [];
        const weights = expand(base);
        const out = [];
        for (const d of docs) {
            let score = 0, hit = 0;
            for (const [t, w] of weights) {
                const f = d.tf.get(t);
                if (!f) continue;
                const s = idf(t) * ((f * (K1 + 1)) / (f + K1 * (1 - B + B * d.tokens.length / avgLen)));
                score += s * w;
                if (w === 1 && d.titleSet.has(t)) score += 0.8 * idf(t);
            }
            // coverage: how many of the asker's words does this entry answer, directly or through a synonym
            for (const t of base) {
                if (d.tf.has(t)) hit += 1;
                else if ((SYN[t] || []).some(x => d.tf.has(stem(x)))) hit += 0.7;
            }
            if (score > 0) out.push({
                id: d.id, title: d.title, section: d.section, text: d.text,
                score: +score.toFixed(3), coverage: +(hit / base.length).toFixed(2),
            });
        }
        out.sort((a, b) => b.score - a.score);
        return out.slice(0, k);
    }

    // Only claim an answer when it clearly matches.
    function best(query) {
        const r = search(query, 3);
        if (!r.length) return null;
        const top = r[0];
        const confident = top.score >= 2.2 && top.coverage >= 0.34;
        return { ...top, confident, related: r.slice(1).filter(x => x.score >= top.score * 0.6).map(x => x.title) };
    }

    return { search, best, size: docs.length, sections: [...new Set(docs.map(d => d.section))] };
}

function loadKnowledge(file) {
    let md = '';
    try { md = fs.readFileSync(file, 'utf8'); } catch { /* an empty base still lets discovery work */ }
    return createKnowledge(md);
}

// Trim an answer to something that reads well in a chat bubble, keeping numbered steps intact.
function brief(text, max = 520) {
    const t = String(text || '').trim();
    if (t.length <= max) return t;
    const lines = t.split('\n');
    let out = '';
    for (const l of lines) {
        if ((out + '\n' + l).length > max && out) break;
        out += (out ? '\n' : '') + l;
    }
    if (out.length > max) {
        const cut = out.slice(0, max);
        const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
        out = stop > max * 0.5 ? cut.slice(0, stop + 1) : cut.replace(/\s+\S*$/, '') + '…';
    }
    return out;
}

module.exports = { createKnowledge, loadKnowledge, parse, tokenize, brief };
