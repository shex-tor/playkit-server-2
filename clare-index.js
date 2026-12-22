'use strict';
// =============================================================================
// clare-index.js
// The Clare.ai API. Mount it on the existing StreamNet server:
//
//   require('./clare-index').mount(app, {
//       tmdb: async (path, params) => (await axios.get(`${TMDB_BASE}/${path}`,
//                { params: { ...params, api_key: TMDB_KEY }, timeout: 10000 })).data,
//   });
//
// Endpoints (default base /api/clare):
//   POST /chat    { message, context?, hour? }  ->  { ok, reply, movies, suggestions, context, intent }
//   GET  /health  ->  { ok, knowledge }
//
// Movie data always comes from the server's own TMDB access (the `tmdb`
// function), so no API key ever reaches the browser.
// =============================================================================

const path = require('path');
const { loadKnowledge } = require('./clare-search');
const { createEngine } = require('./clare-engine');

const MAX_MESSAGE = 300;
const WINDOW_MS = 60 * 1000;
const MAX_PER_WINDOW = 30;

// small per-IP limiter, so the assistant cannot be used to hammer the movie catalogue
function makeLimiter() {
    const hits = new Map();
    setInterval(() => {
        const now = Date.now();
        for (const [k, v] of hits) if (now - v.start > WINDOW_MS) hits.delete(k);
    }, WINDOW_MS).unref();
    return key => {
        const now = Date.now();
        const h = hits.get(key);
        if (!h || now - h.start > WINDOW_MS) { hits.set(key, { start: now, n: 1 }); return true; }
        h.n += 1;
        return h.n <= MAX_PER_WINDOW;
    };
}

function mount(app, { tmdb, base = '/api/clare', knowledgeFile, log } = {}) {
    if (!app || typeof app.post !== 'function') throw new Error('mount(app, options) needs an Express app');
    const say = typeof log === 'function' ? log : () => {};
    const knowledge = loadKnowledge(knowledgeFile || path.join(__dirname, 'clare-knowledge.md'));
    const engine = createEngine({ tmdb, knowledge, log: say });
    const allow = makeLimiter();

    app.get(`${base}/health`, (req, res) => {
        res.json({ ok: true, name: 'Clare.ai', knowledge: { entries: knowledge.size, sections: knowledge.sections.length } });
    });

    app.post(`${base}/chat`, async (req, res) => {
        const started = Date.now();
        try {
            const ip = (req.headers['x-forwarded-for'] || '').toString().split(',')[0].trim() || req.ip || 'anon';
            if (!allow(ip)) {
                return res.status(429).json({ ok: false, reply: "You're sending messages a little fast. Give me a few seconds and try again.", movies: [], suggestions: [] });
            }
            const body = req.body && typeof req.body === 'object' ? req.body : {};
            const message = typeof body.message === 'string' ? body.message.trim() : '';
            if (message.length > MAX_MESSAGE) {
                return res.status(400).json({ ok: false, reply: `That's a bit long for me. Could you keep it under ${MAX_MESSAGE} characters?`, movies: [], suggestions: [] });
            }
            const out = await engine.respond({ message, context: body.context, hour: Number.isInteger(body.hour) ? body.hour : undefined });
            res.json({ ok: true, ...out, ms: Date.now() - started });
        } catch (e) {
            say('chat failed:', e && e.message);
            res.status(500).json({ ok: false, reply: "Something went wrong on my side. Please try again in a moment.", movies: [], suggestions: [] });
        }
    });

    say(`ready at ${base} (${knowledge.size} knowledge entries)`);
    return { engine, knowledge };
}

module.exports = { mount };
