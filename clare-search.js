'use strict';
// =============================================================================
// clare-search.js
// Finds the right part of clare-knowledge.md for a question people actually ask.
//
// How it understands messy human wording:
//   1. canon()      slang, typos, contractions and synonyms are normalised first
//   2. fuzzy match  an unknown word is matched to the closest word the docs use
//   3. variants     every entry carries "Also asked:" phrasings; a question that
//                   resembles one of them scores very high
//   4. topic + type the question's topic (downloads, rooms, watchlist...) and kind
//                   (how-to, fix, what-is, yes/no) steer the ranking
//   5. BM25         the usual keyword relevance underneath, with synonym expansion
// No dependencies.
// =============================================================================

const fs = require('fs');
const { canon } = require('./clare-language');

const STOP = new Set((
    'a an the and or but if so of to in on at for with by from as is are was were be been am do does did i me my you your ' +
    'we our it its this that these those can could would should will just please tell show want need get got how what why ' +
    'when where who which there here any some about into out up down over not no yes ok okay hi hello hey way thing ' +
    'stuff really very much like also then than too more most have has had let know think see use using make made'
).split(' '));

// Different words for the same idea. Keys are stemmed.
const SYN = {
    download: ['save', 'offline', 'file'],
    save: ['download', 'watchlist'],
    offline: ['download', 'save'],
    watch: ['play', 'stream'],
    play: ['watch', 'stream'],
    stream: ['watch', 'play'],
    friend: ['scinema', 'room', 'together', 'invite'],
    together: ['scinema', 'room'],
    scinema: ['room', 'together', 'friend'],
    room: ['scinema', 'radar', 'join'],
    radar: ['room', 'find', 'public', 'list'],
    host: ['control', 'decide'],
    control: ['host'],
    phone: ['install', 'homescreen', 'device'],
    computer: ['device', 'install'],
    app: ['install', 'homescreen'],
    install: ['app', 'homescreen'],
    buffer: ['slow', 'lag', 'freeze'],
    freeze: ['buffer', 'lag'],
    lag: ['buffer', 'slow'],
    slow: ['buffer', 'lag', 'wake'],
    black: ['play', 'video', 'blank'],
    error: ['problem', 'fail'],
    fail: ['error', 'problem'],
    problem: ['error', 'fail', 'issue'],
    watchlist: ['save', 'list'],
    list: ['watchlist'],
    account: ['sign', 'login'],
    remove: ['delete'],
    delete: ['remove'],
    private: ['link', 'invite', 'radar'],
    stranger: ['private', 'link'],
    capacity: ['full', 'limit'],
    full: ['capacity', 'limit'],
    limit: ['capacity', 'full'],
    subtitle: ['caption'],
    caption: ['subtitle'],
    trailer: ['preview', 'video'],
    cost: ['free', 'pay'],
    free: ['cost', 'pay'],
    pay: ['free', 'cost'],
    safe: ['privacy', 'kid', 'age'],
    privacy: ['data', 'safe'],
    search: ['find', 'look'],
    find: ['search', 'look'],
    genre: ['category', 'browse'],
    category: ['genre', 'browse'],
    quality: ['resolution', 'source'],
    sync: ['together', 'play', 'host'],
    leave: ['exit', 'room'],
    share: ['link', 'send'],
    link: ['invite', 'share'],
    sound: ['audio'],
    chat: ['message', 'type'],
    message: ['chat'],
};

// Topics keep a question about downloads away from an answer about rooms.
const TOPICS = {
    scinema:   ['scinema', 'room', 'host', 'invite', 'guest', 'together', 'party', 'sync', 'leave', 'hide', 'panel', 'chat', 'private', 'capacity'],
    radar:     ['radar', 'public', 'listed', 'discover'],
    download:  ['download', 'offline', 'file', 'size'],
    watchlist: ['watchlist'],
    install:   ['install', 'homescreen', 'app', 'phone', 'computer', 'device'],
    share:     ['share', 'link'],
    playback:  ['play', 'video', 'black', 'buffer', 'freeze', 'lag', 'sound', 'subtitle', 'caption', 'quality', 'trailer', 'stream', 'episode', 'loading'],
    browse:    ['search', 'genre', 'category', 'browse', 'insights', 'hero', 'banner', 'find', 'country', 'language', 'similar'],
    account:   ['account', 'free', 'cost', 'pay', 'privacy', 'data', 'safe', 'kid', 'age'],
    clare:     ['clare', 'assistant', 'recommend'],
    org:       ['auraen', 'founder', 'cofounder', 'ceo', 'organisation', 'creator', 'department', 'deepwork', 'studio', 'sheppa', 'mngumi', 'remmy', 'damian', 'pius', 'raymond'],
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

const words = text => canon(text).replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
const tokenize = text => words(text).filter(w => !STOP.has(w)).map(stem);

function lev(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        const cur = [i]; let rowMin = i;
        for (let j = 1; j <= b.length; j++) {
            cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
            if (cur[j] < rowMin) rowMin = cur[j];
        }
        if (rowMin > max) return max + 1;
        prev = cur;
    }
    return prev[b.length];
}

// ── markdown → entries ──────────────────────────────────────────────────────
function inferType(section, title) {
    if (/^troubleshooting$/i.test(section)) return 'fix';
    if (/\b(did not|does not|cannot|can't|won't|will not|failed|fail)\b/i.test(title)) return 'fix';
    if (/^(what|who)\b/i.test(title)) return 'what';
    if (/^(how|where)\b/i.test(title)) return 'how';
    if (/^(why)\b/i.test(title)) return 'fix';
    return 'faq';
}

function parse(markdown) {
    const entries = [];
    let section = 'General', cur = null;
    const flush = () => { if (cur && (cur.lines.join('').trim())) entries.push(cur); cur = null; };
    const text = String(markdown || '').replace(/<!--[\s\S]*?-->/g, '').replace(/\r/g, '');
    for (const raw of text.split('\n')) {
        const line = raw.trimEnd();
        if (/^# /.test(line)) continue;
        if (/^## /.test(line)) { flush(); section = line.slice(3).trim(); continue; }
        if (/^### /.test(line)) { flush(); cur = { section, title: line.slice(4).trim(), lines: [], variants: [] }; continue; }
        if (!cur) continue;
        const v = line.match(/^Also asked:\s*(.+)$/i);
        if (v) { v[1].split('|').map(x => x.trim()).filter(Boolean).forEach(x => cur.variants.push(x)); continue; }
        cur.lines.push(line);
    }
    flush();
    return entries.map((e, i) => ({
        id: i, section: e.section, title: e.title, variants: e.variants, type: inferType(e.section, e.title),
        text: e.lines.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
    }));
}

// ── index ───────────────────────────────────────────────────────────────────
function createKnowledge(markdown) {
    const docs = parse(markdown);
    const N = docs.length || 1;
    const df = new Map();
    const vocab = new Set();

    docs.forEach(d => {
        const t = tokenize(d.title), s = tokenize(d.section), b = tokenize(d.text);
        d.vTokens = d.variants.map(v => new Set(tokenize(v)));
        const vFlat = d.variants.flatMap(v => tokenize(v));
        // title x3 and the variants x2, so a question that sounds like the entry wins
        d.tokens = [].concat(t, t, t, vFlat, vFlat, s, b);
        d.tf = new Map();
        d.tokens.forEach(x => d.tf.set(x, (d.tf.get(x) || 0) + 1));
        d.titleSet = new Set(t);
        d.topicSet = new Set();
        d.titleTopics = new Set();
        for (const [topic, keys] of Object.entries(TOPICS)) {
            if (keys.some(k => d.tf.has(stem(k)))) d.topicSet.add(topic);
            if (keys.some(k => d.titleSet.has(stem(k)) || vFlat.includes(stem(k)))) d.titleTopics.add(topic);
        }
        new Set(d.tokens).forEach(x => { df.set(x, (df.get(x) || 0) + 1); vocab.add(x); });
    });
    const avgLen = docs.reduce((a, d) => a + d.tokens.length, 0) / N || 1;
    const idf = t => Math.log(1 + (N - (df.get(t) || 0) + 0.5) / ((df.get(t) || 0) + 0.5));
    const K1 = 1.4, B = 0.75;
    const vocabList = [...vocab];

    // an unknown word ("downlaod") becomes the closest word the docs use
    function fuzzy(token) {
        if (vocab.has(token) || token.length < 4 || /^\d+$/.test(token)) return token;
        const max = token.length <= 5 ? 1 : 2;
        let best = null, bestD = max + 1, bestDf = -1;
        for (const v of vocabList) {
            const d = lev(token, v, max);
            if (d < bestD || (d === bestD && (df.get(v) || 0) > bestDf)) { best = v; bestD = d; bestDf = df.get(v) || 0; }
        }
        return best && bestD <= max ? best : token;
    }

    function queryTokens(query) {
        return tokenize(query).map(fuzzy);
    }

    function queryType(query, toks) {
        const q = canon(query);
        if (toks.includes('problem') || /\b(cannot|why|will not|do not work|not working)\b/.test(q)) return 'fix';
        if (/^(what is|what are|what does|what do|who is|what can|what s|what's)\b/.test(q)) return 'what';
        if (/^(how|where)\b/.test(q) || /\bhow (do|can|to|would)\b/.test(q)) return 'how';
        return null;
    }

    function expand(tokens) {
        const weights = new Map();
        tokens.forEach(t => weights.set(t, 1));
        tokens.forEach(t => (SYN[t] || []).forEach(sy => {
            const st = stem(sy), w = (df.get(t) || 0) === 0 ? 0.9 : 0.4;
            if ((weights.get(st) || 0) < w) weights.set(st, w);
        }));
        return weights;
    }

    let lastTopics = [];
    function search(query, k = 3) {
        const base = queryTokens(query);
        if (!base.length || !docs.length) return [];
        const uniq = [...new Set(base)];
        const weights = expand(uniq);
        const qSet = new Set(uniq);
        const qType = queryType(query, uniq);
        const qTopics = new Set();
        for (const [topic, keys] of Object.entries(TOPICS)) if (keys.some(x => qSet.has(stem(x)))) qTopics.add(topic);

        lastTopics = [...qTopics];
        const out = [];
        for (const d of docs) {
            let score = 0;
            for (const [t, w] of weights) {
                const f = d.tf.get(t);
                if (!f) continue;
                const s = idf(t) * ((f * (K1 + 1)) / (f + K1 * (1 - B + B * d.tokens.length / avgLen)));
                score += s * w;
                if (w === 1 && d.titleSet.has(t)) score += 0.8 * idf(t);
            }
            // coverage: how many of the asker's words does this entry answer, directly or through a synonym
            let hit = 0;
            for (const t of uniq) {
                if (d.tf.has(t)) hit += 1;
                else if ((SYN[t] || []).some(x => d.tf.has(stem(x)))) hit += 0.7;
            }
            const coverage = hit / uniq.length;

            // a question that reads like one of the stored phrasings
            let vsim = 0;
            for (const v of d.vTokens) {
                if (!v.size) continue;
                // overlap weighted by how rare each word is, so "limit" counts for more than "room"
                let inter = 0, union = 0;
                for (const t of uniq) { const w = idf(t); union += w; if (v.has(t)) inter += w; }
                for (const t of v) if (!qSet.has(t)) union += idf(t);
                const sim = union ? inter / union : 0;
                if (sim > vsim) vsim = sim;
            }
            score += vsim * 14;

            // topic: same subject helps, a different subject hurts
            if (qTopics.size) {
                let titleHit = 0, bodyHit = 0;
                for (const t of qTopics) { if (d.titleTopics.has(t)) titleHit++; else if (d.topicSet.has(t)) bodyHit++; }
                score += titleHit * 3 + bodyHit * 0.8;
                if (!titleHit && !bodyHit) score *= 0.7;
            }
            // type: a problem report wants a fix, a "what is" wants a definition
            if (qType) score *= (d.type === qType ? 1.25 : qType === 'fix' ? 0.8 : 0.97);

            if (score > 0) out.push({
                id: d.id, title: d.title, section: d.section, text: d.text, type: d.type,
                score: +score.toFixed(3), coverage: +coverage.toFixed(2), sim: +vsim.toFixed(2),
            });
        }
        out.sort((a, b) => b.score - a.score);
        return out.slice(0, k);
    }

    // Only claim an answer when it clearly matches; otherwise hand back candidates to ask about.
    function best(query) {
        const r = search(query, 4);
        if (!r.length) return null;
        const top = r[0], second = r[1];
        const margin = second ? (top.score - second.score) / top.score : 1;
        const strong = top.sim >= 0.35 || (top.score >= 9 && top.coverage >= 0.5);
        const decent = top.score >= 4.5 && top.coverage >= 0.4 && (margin >= 0.08 || top.sim >= 0.25);
        return {
            ...top, margin: +margin.toFixed(2), topics: lastTopics,
            confident: strong || decent,
            related: r.slice(1).filter(x => x.score >= top.score * 0.55).map(x => x.title),
            candidates: r.filter(x => x.score >= top.score * 0.5 && x.score >= 3).slice(0, 3).map(x => x.title),
        };
    }

    return { search, best, size: docs.length, sections: [...new Set(docs.map(d => d.section))], docs };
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
