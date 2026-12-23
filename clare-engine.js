'use strict';
// =============================================================================
// clare-engine.js
// Works out what a person wants, gets the facts (movie data from the existing
// StreamNet server's TMDB proxy, how-to answers from the knowledge base) and
// answers in a human voice.
//
//   const engine = createEngine({ tmdb, knowledge });
//   const out = await engine.respond({ message, context, hour });
//   -> { reply, movies, suggestions, context, intent }
//
// `tmdb(path, params)` is supplied by the server and returns TMDB JSON.
// =============================================================================

const L = require('./clare-language');
const { brief } = require('./clare-search');
const {
    RX, GENRE_PATTERNS, GENRE_LABEL, MOODS, REGIONS, R, say, pick, normalize,
    humanList, firstSentence, clip, SUGGESTIONS, greeting,
} = L;

const MAX_CARDS = 8;
const MAX_SEEN = 60;
const MAX_PAGE = 8;

const MOVIE_GENRE = {
    action: 28, adventure: 12, animation: 16, comedy: 35, crime: 80, documentary: 99, drama: 18, family: 10751,
    fantasy: 14, history: 36, horror: 27, music: 10402, mystery: 9648, romance: 10749, scifi: 878,
    thriller: 53, war: 10752, western: 37,
};
// TV has fewer genres, so the closest match is used
const TV_GENRE = {
    action: 10759, adventure: 10759, animation: 16, comedy: 35, crime: 80, documentary: 99, drama: 18, family: 10751,
    fantasy: 10765, history: 18, horror: 9648, music: 18, mystery: 9648, romance: 18, scifi: 10765,
    thriller: 9648, war: 10768, western: 37, reality: 10764,
};
const NOISE_TV = new Set([10763, 10767]); // news and talk shows are never "a show to watch"

const INTENTS = new Set(['trending', 'popular', 'top_rated', 'upcoming', 'now_playing', 'discover', 'surprise',
    'recommend', 'similar', 'person', 'search', 'details']);

const ymd = d => d.toISOString().slice(0, 10);
const addDays = (d, n) => new Date(d.getTime() + n * 86400000);
const randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const shuffle = a => { const x = a.slice(); for (let i = x.length - 1; i > 0; i--) { const j = randInt(0, i); [x[i], x[j]] = [x[j], x[i]]; } return x; };
const wordCount = s => (s.match(/\S+/g) || []).length;
const onlyFiller = s => !String(s).replace(/\b(show|me|some|any|the|a|an|please|can|you|i|want|to|see|watch|movies?|films?|series|tv|shows?|instead|only|just|give|let'?s|try)\b/g, '').replace(/[^a-z0-9]/g, '');

// Words that say "something is wrong" without saying what. If a message has nothing else, ask.
const GENERIC = new Set(['problem', 'work', 'working', 'works', 'wrong', 'issue', 'issues', 'broken', 'error', 'fail', 'failed', 'fails',
    'help', 'fix', 'stuck', 'site', 'website', 'app', 'page', 'thing', 'things', 'something', 'everything', 'anything', 'nothing', 'it', 'its',
    'this', 'that', 'thats', 'is', 'are', 'not', 'no', 'my', 'the', 'a', 'an', 'today', 'again', 'now', 'please', 'just', 'keeps', 'keep', 'still',
    'cannot', 'will', 'does', 'do', 'did', 'with', 'on', 'of', 'to', 'and', 'so', 'very', 'really', 'i', 'me', 'you', 'your', 'all', 'acting',
    'up', 'weird', 'bad', 'off', 'glitch', 'glitchy', 'bug', 'buggy', 'crash', 'crashing', 'crashes', 'trouble', 'have', 'having', 'got', 'there', 'whats', 'what']);
const vagueProblem = text => {
    // plain words only: canon() would turn "keeps crashing" into topic words and hide that it is vague
    const toks = normalize(text).replace(/[^a-z0-9'\s]/g, ' ').split(/\s+/).map(t => t.replace(/'/g, '')).filter(Boolean);
    return toks.length > 0 && toks.every(t => GENERIC.has(t));
};

const cleanTitle = s => String(s || '')
    .replace(/[?!.]+$/g, '').replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/\b(please|for me|on streamnet|thanks|thank you)\s*$/i, '')
    .replace(/\s+(movie|film|series|tv show|show)\s*$/i, '')
    .trim().slice(0, 80);

function createEngine({ tmdb, knowledge, log = () => {} }) {
    if (typeof tmdb !== 'function') throw new Error('createEngine needs a tmdb(path, params) function');

    // ── data access (tiny cache so repeat asks are instant and kind to TMDB) ──
    const cache = new Map();
    const TTL = 5 * 60 * 1000;
    async function api(path, params = {}) {
        const key = path + '?' + JSON.stringify(params);
        const hit = cache.get(key);
        if (hit && hit.exp > Date.now()) return hit.data;
        const data = await tmdb(path, { language: 'en-US', ...params });
        cache.set(key, { data, exp: Date.now() + TTL });
        if (cache.size > 300) cache.delete(cache.keys().next().value);
        return data;
    }

    const toCard = (m, forceTV) => {
        const isTV = forceTV != null ? forceTV : (m.media_type === 'tv' || (!m.title && !!m.name));
        const date = (isTV ? m.first_air_date : m.release_date) || '';
        return {
            id: m.id, title: m.title || m.name || '', year: date.slice(0, 4), date,
            rating: m.vote_average ? Math.round(m.vote_average * 10) / 10 : 0, votes: m.vote_count || 0,
            overview: m.overview || '', poster: m.poster_path || '', backdrop: m.backdrop_path || '',
            genreIds: m.genre_ids || (m.genres || []).map(g => g.id), isTV, popularity: m.popularity || 0,
        };
    };
    const usable = m => m && m.id && !m.adult && m.poster_path && (m.title || m.name) &&
        !(m.genre_ids || []).some(g => NOISE_TV.has(g));

    function shape(rawList, { forceTV, seen = [], n = MAX_CARDS } = {}) {
        const out = [], ids = new Set(seen);
        for (const m of rawList || []) {
            if (!usable(m)) continue;
            const c = toCard(m, forceTV != null ? forceTV : (m.media_type ? m.media_type === 'tv' : undefined));
            if (ids.has(c.id)) continue;
            ids.add(c.id); out.push(c);
            if (out.length >= n) break;
        }
        return out;
    }

    // ── context from the browser: whitelisted, never trusted ─────────────────
    function cleanContext(ctx) {
        const out = { last: null, seen: [], focus: null };
        if (!ctx || typeof ctx !== 'object') return out;
        if (Array.isArray(ctx.seen)) out.seen = ctx.seen.filter(x => Number.isInteger(x)).slice(-MAX_SEEN);
        const f = ctx.focus;
        if (f && Number.isInteger(f.id)) out.focus = { id: f.id, isTV: !!f.isTV, title: String(f.title || '').slice(0, 80) };
        const l = ctx.last;
        if (l && INTENTS.has(l.intent)) {
            const y = l.year && Number.isFinite(l.year.from) && Number.isFinite(l.year.to)
                ? { from: l.year.from | 0, to: l.year.to | 0, label: String(l.year.label || '').slice(0, 20) } : null;
            out.last = {
                intent: l.intent,
                type: l.type === 'tv' ? 'tv' : 'movie',
                genres: (Array.isArray(l.genres) ? l.genres : []).filter(g => MOVIE_GENRE[g] || TV_GENRE[g]).slice(0, 4),
                genreMode: l.genreMode === 'and' ? 'and' : 'or',
                mood: MOODS.some(m => m.label === l.mood) ? l.mood : null,
                region: REGIONS.some(r => r.key === l.region) ? l.region : null,
                year: y,
                recency: l.recency === 'new' || l.recency === 'old' ? l.recency : null,
                q: String(l.q || '').slice(0, 80),
                page: Math.min(Math.max(parseInt(l.page, 10) || 1, 1), MAX_PAGE),
            };
        }
        return out;
    }

    // ── understanding the message ────────────────────────────────────────────
    function parseSlots(n) {
        const s = { genres: [], mood: null, region: null, year: null, recency: null, type: null, list: null };
        GENRE_PATTERNS.forEach(([k, re]) => { if (re.test(n)) s.genres.push(k); });
        if (/rom-?com/.test(n) && !s.genres.includes('comedy')) s.genres.push('comedy');
        const mood = MOODS.find(m => m.re.test(n));
        if (mood) s.mood = mood;
        const reg = REGIONS.find(r => r.re.test(n));
        if (reg) s.region = reg;

        const now = new Date().getFullYear();
        let m;
        if ((m = n.match(/\b(19\d{2}|20\d{2})s\b/))) s.year = { from: +m[1], to: +m[1] + 9, label: `the ${m[1].slice(2)}s` };
        else if ((m = n.match(/\b(\d0)'?s\b/))) { const d = +m[1], st = d >= 30 ? 1900 + d : 2000 + d; s.year = { from: st, to: st + 9, label: `the ${m[1]}s` }; }
        else if ((m = n.match(/\b(19\d{2}|20\d{2})\b/))) s.year = { from: +m[1], to: +m[1], label: m[1] };
        else if (/\bthis year\b/.test(n)) s.year = { from: now, to: now, label: 'this year' };
        else if (/\blast year\b/.test(n)) s.year = { from: now - 1, to: now - 1, label: 'last year' };

        if (RX.upcoming.test(n)) s.list = 'upcoming';
        else if (RX.nowPlaying.test(n)) s.list = 'now_playing';
        else if (RX.topRated.test(n)) s.list = 'top_rated';
        else if (RX.trending.test(n)) s.list = 'trending';
        else if (RX.popular.test(n)) s.list = 'popular';

        if (!s.year && !s.list) {
            if (RX.newer.test(n) || /\b(new|newest|recent)\b/.test(n)) s.recency = 'new';
            else if (RX.older.test(n)) s.recency = 'old';
        }
        if (RX.tvWord.test(n)) s.type = 'tv';
        else if (RX.movieWord.test(n)) s.type = 'movie';
        else if (/\banime\b/.test(n)) s.type = 'tv';
        return s;
    }

    const hasSlot = s => !!(s.genres.length || s.mood || s.region || s.year || s.list || s.recency);

    function planFromSlots(s, prev) {
        // explicit genres are AND ("romantic comedy"); mood genres are OR (any of these will do)
        let genres = s.genres.slice(0, 3), genreMode = 'and';
        if (!genres.length && s.mood) { genres = s.mood.genres.slice(); genreMode = 'or'; }
        return {
            intent: s.list || 'discover', type: s.type || (prev && prev.type) || 'movie',
            genres, genreMode, mood: s.mood ? s.mood.label : null, region: s.region ? s.region.key : null,
            year: s.year, recency: s.recency, q: '', page: 1,
        };
    }

    // ── fetching ─────────────────────────────────────────────────────────────
    function genreIds(plan) {
        const map = plan.type === 'tv' ? TV_GENRE : MOVIE_GENRE;
        const ids = [...new Set(plan.genres.map(g => map[g]).filter(Boolean))];
        return ids.length ? ids.join(plan.genreMode === 'and' ? ',' : '|') : '';
    }

    function discoverQuery(plan) {
        const tv = plan.type === 'tv';
        const dateKey = tv ? 'first_air_date' : 'primary_release_date';
        const p = { include_adult: 'false', sort_by: 'popularity.desc', 'vote_count.gte': 150, page: plan.page };
        const g = genreIds(plan); if (g) p.with_genres = g;
        const reg = REGIONS.find(r => r.key === plan.region);
        if (reg) {
            if (reg.lang) p.with_original_language = reg.lang;
            if (reg.country) p.with_origin_country = reg.country;
            p['vote_count.gte'] = reg.country && reg.country !== 'GB' ? 3 : 25;   // smaller industries have fewer votes
        }
        const today = new Date();
        if (plan.year) { p[`${dateKey}.gte`] = `${plan.year.from}-01-01`; p[`${dateKey}.lte`] = `${plan.year.to}-12-31`; }
        else if (plan.recency === 'new') { p[`${dateKey}.gte`] = ymd(addDays(today, -730)); p[`${dateKey}.lte`] = ymd(today); }
        else if (plan.recency === 'old') { p[`${dateKey}.lte`] = '2000-12-31'; p['vote_count.gte'] = 500; p.sort_by = 'vote_average.desc'; }
        if (plan.intent === 'top_rated') { p.sort_by = 'vote_average.desc'; p['vote_count.gte'] = reg ? 30 : 400; }
        if (plan.intent === 'now_playing') { p[`${dateKey}.gte`] = ymd(addDays(today, -75)); p[`${dateKey}.lte`] = ymd(today); p['vote_count.gte'] = 5; }
        if (plan.intent === 'upcoming') { p[`${dateKey}.gte`] = ymd(addDays(today, 1)); p[`${dateKey}.lte`] = ymd(addDays(today, 365)); p['vote_count.gte'] = 0; }
        return { path: `discover/${tv ? 'tv' : 'movie'}`, params: p };
    }

    const isPlainList = plan => !plan.genres.length && !plan.region && !plan.year && !plan.recency && !plan.mood;

    async function fetchList(plan, seen) {
        const tv = plan.type === 'tv';
        let path, params = { page: plan.page };
        if (isPlainList(plan) && ['trending', 'popular', 'top_rated', 'upcoming', 'now_playing'].includes(plan.intent)) {
            const kind = plan.intent;
            if (kind === 'trending') path = `trending/${tv ? 'tv' : 'movie'}/week`;
            else if (kind === 'popular') path = `${tv ? 'tv' : 'movie'}/popular`;
            else if (kind === 'top_rated') path = `${tv ? 'tv' : 'movie'}/top_rated`;
            else if (kind === 'upcoming') path = tv ? 'tv/on_the_air' : 'movie/upcoming';
            else path = tv ? 'tv/airing_today' : 'movie/now_playing';
        } else {
            ({ path, params } = discoverQuery(plan));
        }
        const data = await api(path, params);
        return shape(data.results, { forceTV: tv, seen });
    }

    async function fetchSurprise(plan, seen) {
        const tv = plan.type === 'tv';
        const q = discoverQuery({ ...plan, intent: 'discover', page: randInt(1, 6) });
        q.params['vote_count.gte'] = Math.max(q.params['vote_count.gte'], 400);
        q.params['vote_average.gte'] = 6.5;
        const data = await api(q.path, q.params);
        return shape(shuffle(data.results || []), { forceTV: tv, seen, n: 5 });
    }

    async function resolveTitle(query) {
        const data = await api('search/multi', { query, include_adult: 'false', page: 1 });
        const res = data.results || [];
        const nq = normalize(query);
        const titled = res.filter(r => (r.media_type === 'movie' || r.media_type === 'tv') && usable(r));
        const exact = titled.find(r => normalize(r.title || r.name) === nq);
        const person = res.find(r => r.media_type === 'person');
        // a famous name that matches the query beats a loosely matching title
        if (!exact && person && normalize(person.name) === nq) return { person };
        const hit = exact || titled[0];
        if (!hit) return person && person.popularity > 8 ? { person } : null;
        return { item: toCard(hit, hit.media_type === 'tv'), exact: !!exact, others: titled.slice(0, MAX_CARDS).map(r => toCard(r, r.media_type === 'tv')) };
    }

    async function fetchSimilar(focus, page, seen) {
        const type = focus.isTV ? 'tv' : 'movie';
        let data = await api(`${type}/${focus.id}/recommendations`, { page });
        let items = shape(data.results, { forceTV: focus.isTV, seen });
        if (items.length < 4) {
            data = await api(`${type}/${focus.id}/similar`, { page });
            const more = shape(data.results, { forceTV: focus.isTV, seen: seen.concat(items.map(i => i.id)) });
            items = items.concat(more).slice(0, MAX_CARDS);
        }
        return items;
    }

    async function fetchPerson(person, plan, seen, wantDirector) {
        const data = await api(`person/${person.id}/combined_credits`);
        const pool = wantDirector ? (data.crew || []).filter(c => c.job === 'Director') : (data.cast || []);
        const seenIds = new Set(seen);
        const typeWanted = plan.type;
        const list = pool
            .filter(c => usable(c) && c.vote_count >= 80 && (c.media_type === 'movie' || c.media_type === 'tv'))
            .filter(c => !/self|himself|herself/i.test(c.character || ''))
            .filter(c => !typeWanted || (typeWanted === 'tv') === (c.media_type === 'tv'))
            .sort((a, b) => b.popularity - a.popularity);
        const out = [], ids = new Set();
        for (const c of list) {
            if (ids.has(c.id) || seenIds.has(c.id)) continue;
            ids.add(c.id); out.push(toCard(c, c.media_type === 'tv'));
            if (out.length >= MAX_CARDS) break;
        }
        return out;
    }

    async function fetchDetails(item) {
        const type = item.isTV ? 'tv' : 'movie';
        const d = await api(`${type}/${item.id}`, { append_to_response: 'credits' });
        const cast = ((d.credits && d.credits.cast) || []).slice(0, 3).map(c => c.name);
        const genres = (d.genres || []).slice(0, 3).map(g => g.name);
        const mins = item.isTV ? ((d.episode_run_time && d.episode_run_time[0]) || 0) : (d.runtime || 0);
        return { cast, genres, mins, seasons: d.number_of_seasons || 0, tagline: d.tagline || '' };
    }

    // ── writing the reply ────────────────────────────────────────────────────
    const noun = plan => (plan.type === 'tv' ? 'series' : 'movies');

    function labelFor(plan) {
        const reg = REGIONS.find(r => r.key === plan.region);
        if (plan.mood) return reg ? `${reg.name} ${plan.mood}` : plan.mood;   // moods read as an adjective: "feel-good"
        const genreText = plan.genres.map(k => GENRE_LABEL[k] || k).join(' ');
        const base = [reg ? reg.name : '', genreText].filter(Boolean).join(' ');
        if (!base && !plan.year) return '';
        return `${base} ${noun(plan)}`.trim() + (plan.year ? ` from ${plan.year.label}` : '');
    }

    function topLine(items) {
        const t = items[0];
        if (!t) return '';
        const why = [t.rating && t.votes > 40 ? `Rated ${t.rating}/10.` : '', firstSentence(t.overview, 130)].filter(Boolean).join(' ');
        return fill2(pick(R.top), { title: `**${t.title}${t.year ? ` (${t.year})` : ''}**`, why }).trim();
    }
    const fill2 = (tpl, v) => L.fill(tpl, v);

    function openerFor(plan, label) {
        const kind = plan.intent;
        if (plan.intent === 'discover') {
            const k = plan.mood ? 'mood' : plan.region ? 'region' : 'genre';
            if (label) return say('found', { label }, k);
            return say('found', {}, 'recommend');
        }
        if (kind === 'trending' || kind === 'popular' || kind === 'top_rated' || kind === 'upcoming' || kind === 'now_playing') {
            const base = say('found', {}, kind);
            // "trending comedy movies" should say so
            return label ? base.replace(/:$/, '') + ` (${label}):` : base;
        }
        return say('found', {}, 'recommend');
    }

    function listSuggestions(plan) {
        const base = plan.type === 'tv' ? SUGGESTIONS.afterTv : SUGGESTIONS.afterList;
        return base.slice(0, 4);
    }

    function nextContext(ctx, last, items, focus) {
        const seen = ctx.seen.concat((items || []).map(i => i.id)).slice(-MAX_SEEN);
        return { last: last || ctx.last, seen, focus: focus || ctx.focus };
    }

    const cardOut = c => ({
        id: c.id, title: c.title, year: c.year, rating: c.rating, overview: clip(c.overview, 240),
        poster: c.poster, backdrop: c.backdrop, genreIds: c.genreIds, isTV: c.isTV, date: c.date,
    });
    const pack = (reply, movies, suggestions, context, intent) =>
        ({ reply: reply.trim(), movies: (movies || []).map(cardOut), suggestions: suggestions || [], context, intent });

    // ── the main entry point ─────────────────────────────────────────────────
    async function respond({ message, context, hour } = {}) {
        const raw = String(message || '').replace(/\s+/g, ' ').trim().slice(0, 300);
        const ctx = cleanContext(context);
        const n = normalize(raw);
        const keep = nextContext(ctx, ctx.last, [], ctx.focus);
        const h = Number.isInteger(hour) && hour >= 0 && hour < 24 ? hour : undefined;

        try {
            if (!n) return pack(`${greeting(h)}${say('intro')}`, [], SUGGESTIONS.start, keep, 'greeting');

            // 1. small talk
            const stripped = n.replace(RX.greeting, '').replace(/^[\s,!.]+/, '');
            if (RX.greeting.test(n) && wordCount(stripped) <= 1) return pack(`${greeting(h)}${say('intro')}`, [], SUGGESTIONS.start, keep, 'greeting');
            if (RX.howAreYou.test(n) && wordCount(n) <= 8) return pack(say('howAreYou'), [], SUGGESTIONS.start, keep, 'smalltalk');
            if (RX.thanks.test(n) && wordCount(n) <= 7) return pack(say('thanks'), [], SUGGESTIONS.afterHelp, keep, 'thanks');
            if (RX.bye.test(n) && wordCount(n) <= 5) return pack(say('bye'), [], [], keep, 'bye');
            if (RX.abilities.test(n)) return pack(say('abilities'), [], SUGGESTIONS.start, keep, 'abilities');
            if (RX.identity.test(n)) return pack(say('identity'), [], SUGGESTIONS.start, keep, 'identity');

            const body = RX.greeting.test(n) ? stripped : n;
            const slots = parseSlots(body);
            const detailsM = raw.match(RX.details);
            const detailsPhrase = detailsM ? cleanTitle(detailsM[1]) : '';

            // "where can I watch Inception" is a title lookup
            const watchM = body.match(/^(?:where can i (?:watch|stream|find)|i want to watch|i wanna watch|let me watch|put on|play)\s+(.+)/i);
            if (watchM && !hasSlot(slots)) {
                const phrase = cleanTitle(watchM[1]);
                if (phrase.length >= 2 && !RX.platform.test(normalize(phrase))) return await runTitleFlow(phrase, 'search', ctx, slots);
            }

            // 2. questions about StreamNet itself go to the knowledge base
            if (RX.problem.test(body) && wordCount(body) <= 8 && vagueProblem(body)) {
                return pack(say('whatsWrong'), [], SUGGESTIONS.whatsWrongChips, keep, 'help');
            }
            const platformTalk = RX.platform.test(body);
            const asksHow = RX.helpCue.test(body);
            const isQuestion = RX.question.test(body);
            const hasProblem = RX.problem.test(body);
            const aboutPlatform = detailsPhrase && RX.platform.test(normalize(detailsPhrase));
            const discoveryish = hasSlot(slots) || RX.similar.test(raw) || RX.recommend.test(body) || RX.surprise.test(body) ||
                (RX.person.test(raw) && !slots.list) || (!!detailsPhrase && !aboutPlatform) || (RX.find.test(raw) && !platformTalk);
            const kb = knowledge ? knowledge.best(body) : null;
            const words = wordCount(body);

            // A near-exact match for a question people ask is trusted even when the message also
            // mentions a genre or a place ("how do I find k-dramas"). Otherwise a movie request wins.
            const askedAsQuestion = isQuestion || asksHow || hasProblem;
            const resembles = !!(kb && kb.confident && kb.sim >= 0.45);
            // a plain statement only counts as a StreamNet question when it closely matches one
            const knowsIt = !!(kb && kb.confident && (askedAsQuestion || platformTalk || kb.sim >= 0.45) &&
                (!discoveryish || (resembles && askedAsQuestion)));
            const mediaTalk = /\b(movie|film|video|series|episode|trailer|stream|site|app|page|website|player|download|room|screen|sound|audio)\b/i.test(body);
            if ((platformTalk && (asksHow || aboutPlatform || (!discoveryish && words <= 7))) ||
                (knowsIt && (isQuestion || asksHow || hasProblem || platformTalk || words >= 3)) ||
                (hasProblem && mediaTalk && !discoveryish && kb)) {
                return answerHelp(raw, keep, kb);
            }

            // 3. "more", "newer", "as series" and other follow-ups
            if (ctx.last && !RX.similar.test(raw)) {
                const follow = followUp(body, slots, ctx);
                if (follow) return await runPlan(follow.plan, ctx, follow.opener);
            }

            // 4. discovery by title, person, mood, genre, region, year, list
            const simM = raw.match(RX.similar);
            const looksLikeWish = /\b(would|'d|do you|did you) like\b/i.test(raw);
            if (simM && !looksLikeWish) {
                let phrase = cleanTitle(simM[1]);
                if (/^(this|that|it|these|those|the first one|the last one)$/i.test(phrase) && ctx.focus) {
                    return await runSimilar(ctx.focus, 1, ctx, slots.type);
                }
                if (phrase && !/^(to|a|an|some|more|the same|watching)\b/i.test(phrase) && phrase.length >= 2) {
                    return await runTitleFlow(phrase, 'similar', ctx, slots);
                }
            }
            if (detailsPhrase && !hasSlot(slots)) return await runTitleFlow(detailsPhrase, 'details', ctx, slots);

            const personM = raw.match(RX.person);
            if (personM && !slots.list && !slots.region) {
                const cand = cleanTitle(personM[1]);
                const candN = normalize(cand);
                const clash = REGIONS.some(r => r.re.test(candN)) || GENRE_PATTERNS.some(([, re]) => re.test(candN));
                if (cand && !clash) return await runPerson(cand, planFromSlots({ ...slots, genres: [], mood: null, region: null }, null), ctx, /\bdirect/i.test(raw));
            }

            if (RX.surprise.test(body) && !hasSlot(slots)) {
                const plan = { ...planFromSlots(slots, null), intent: 'surprise' };
                return await runPlan(plan, ctx, null);
            }
            if (hasSlot(slots)) return await runPlan(planFromSlots(slots, ctx.last), ctx, null);
            if (RX.recommend.test(body)) return await runPlan({ ...planFromSlots(slots, ctx.last), intent: 'recommend' }, ctx, null);

            const findM = raw.match(RX.find);
            if (findM) {
                const phrase = cleanTitle(findM[1]);
                if (phrase.length >= 2) return await runTitleFlow(phrase, 'search', ctx, slots);
            }

            // a bare "show me series" with nothing before it: start with what is popular
            if (slots.type && !hasSlot(slots) && onlyFiller(body)) return await runPlan({ ...planFromSlots(slots, null), intent: 'popular' }, ctx, null);

            // 5. a short message that is not a question is probably a title or a name
            if (wordCount(raw) <= 5 && !isQuestion && !hasProblem) return await runTitleFlow(cleanTitle(raw), 'search', ctx, slots);

            // 6. last chance in the docs, then ask what they meant instead of a dead end
            if (kb && (kb.confident || kb.candidates.length)) return answerHelp(raw, keep, kb);
            return pack(say('fallback'), [], SUGGESTIONS.start, keep, 'fallback');
        } catch (e) {
            log('respond failed:', e && e.message);
            return pack(say('error'), [], SUGGESTIONS.empty, keep, 'error');
        }
    }

    // ── flows ────────────────────────────────────────────────────────────────
    function answerHelp(raw, keep, known) {
        const kb = known || (knowledge && knowledge.best(raw));
        if (kb && kb.confident) {
            const sugg = kb.related.slice(0, 3);
            if (sugg.length < 2) sugg.push("What's trending?");
            const opener = pick(R.helpBy[kb.type] || R.helpBy.how);
            return pack(`${opener}\n\n${brief(kb.text)}`, [], sugg, keep, 'help');
        }
        if (kb && kb.candidates && kb.candidates.length) {
            // not sure: say what it looks like, and let them pick the closest question
            const first = kb.candidates[0];
            const lead = kb.candidates.length === 1 || kb.score >= 6
                ? `I think you're asking: **${first}**\n\n${brief(kb.text, 420)}`
                : pick(R.clarify);
            return pack(lead, [], kb.candidates.concat(kb.candidates.length === 1 ? SUGGESTIONS.afterHelp : []).slice(0, 4), keep, 'help');
        }
        return pack(say('helpMiss'), [], SUGGESTIONS.afterHelp, keep, 'help');
    }

    function followUp(body, slots, ctx) {
        const last = ctx.last;
        if (!last) return null;
        const isMore = RX.more.test(body);
        const typeOnly = slots.type && !hasSlot(slots) && onlyFiller(body);
        const modifier = (slots.recency || (slots.year && wordCount(body) <= 4)) && !slots.genres.length && !slots.mood && !slots.region && !slots.list && wordCount(body) <= 5;
        if (!isMore && !typeOnly && !modifier) return null;
        const plan = { ...last };
        let opener = null;
        if (isMore) { plan.page = Math.min(last.page + 1, MAX_PAGE); opener = 'more'; }
        else { plan.page = 1; }
        if (slots.type) plan.type = slots.type;
        if (slots.recency) { plan.recency = slots.recency; plan.year = null; if (!isMore) opener = slots.recency === 'new' ? 'newer' : 'older'; }
        if (slots.year) { plan.year = slots.year; plan.recency = null; }
        if (!isMore && (plan.intent === 'similar' || plan.intent === 'person')) plan.intent = 'discover';
        return { plan, opener };
    }

    async function runPlan(plan, ctx, opener) {
        const seen = ctx.seen;
        let items;
        if (plan.intent === 'surprise') items = await fetchSurprise(plan, seen);
        else if (plan.intent === 'similar' && ctx.focus && opener === 'more') return runSimilar(ctx.focus, plan.page, ctx, plan.type, true);
        else if (plan.intent === 'person' && opener === 'more') return runPerson(plan.q, plan, ctx, false, true);
        else items = await fetchList(plan, seen);

        // not enough on this page: try the next one once before giving up
        if (items.length < 3 && opener === 'more' && plan.page < MAX_PAGE) {
            plan = { ...plan, page: plan.page + 1 };
            items = await fetchList(plan, seen);
        }
        let relaxed = false;
        if (!items.length && (plan.year || plan.region) && opener !== 'more') {
            const loose = { ...plan, year: null, recency: null, page: 1 };
            items = await fetchList(loose, seen);
            relaxed = items.length > 0;
            if (relaxed) plan = loose;
        }
        if (!items.length) {
            return pack(opener === 'more' ? say('noMore') : say('emptyList'), [],
                SUGGESTIONS.empty, nextContext(ctx, ctx.last, [], ctx.focus), 'empty');
        }

        const label = labelFor(plan);
        let head = plan.intent === 'surprise' ? say('found', {}, 'surprise')
            : opener && R.found[opener] ? say('found', {}, opener)
            : openerFor(plan, label);
        if (relaxed) head = "I couldn't find an exact match, but these come close:";
        const reply = [head, topLine(items), pick(R.closers)].filter(Boolean).join('\n\n');
        const stored = { ...plan, intent: plan.intent === 'recommend' ? 'popular' : plan.intent };
        return pack(reply, items, listSuggestions(plan), nextContext(ctx, stored, items, items[0] && { id: items[0].id, isTV: items[0].isTV, title: items[0].title }), plan.intent);
    }

    async function runSimilar(focus, page, ctx, typeHint, more) {
        const f = typeHint ? { ...focus, isTV: typeHint === 'tv' } : focus;
        const items = await fetchSimilar(f, page, ctx.seen);
        const last = { intent: 'similar', type: f.isTV ? 'tv' : 'movie', genres: [], genreMode: 'or', mood: null, region: null, year: null, recency: null, q: f.title, page };
        if (!items.length) return pack(say('noMore'), [], SUGGESTIONS.empty, nextContext(ctx, last, [], focus), 'empty');
        const head = more ? say('found', {}, 'more') : say('found', { title: f.title }, 'similar');
        return pack([head, topLine(items), pick(R.closers)].join('\n\n'), items, listSuggestions({ type: f.isTV ? 'tv' : 'movie' }),
            nextContext(ctx, last, items, focus), 'similar');
    }

    async function runPerson(name, plan, ctx, wantDirector, more) {
        const found = await api('search/person', { query: name, include_adult: 'false' });
        const person = (found.results || []).find(p => !p.adult) || null;
        if (!person) return pack(say('notFound', { q: name }), [], SUGGESTIONS.empty, nextContext(ctx, ctx.last, [], ctx.focus), 'empty');
        const page = plan.page || 1;
        const all = await fetchPerson(person, plan, ctx.seen, wantDirector);
        const items = all.slice(0, MAX_CARDS);
        const last = { intent: 'person', type: plan.type || 'movie', genres: [], genreMode: 'or', mood: null, region: null, year: null, recency: null, q: person.name, page };
        if (!items.length) return pack(page > 1 ? say('noMore') : say('notFound', { q: person.name }), [], SUGGESTIONS.empty, nextContext(ctx, last, [], ctx.focus), 'empty');
        const head = more ? say('found', {}, 'more') : say('found', { name: person.name }, 'person');
        return pack([head, topLine(items), pick(R.closers)].join('\n\n'), items, listSuggestions({ type: plan.type }),
            nextContext(ctx, last, items, { id: items[0].id, isTV: items[0].isTV, title: items[0].title }), 'person');
    }

    async function runTitleFlow(phrase, mode, ctx, slots) {
        const hit = await resolveTitle(phrase);
        if (!hit) return pack(say('notFound', { q: phrase }), [], SUGGESTIONS.empty, nextContext(ctx, ctx.last, [], ctx.focus), 'empty');
        if (hit.person) {
            return runPerson(hit.person.name, { type: slots.type || null, page: 1 }, ctx, false);
        }
        const item = hit.item;
        const focus = { id: item.id, isTV: item.isTV, title: item.title };

        if (mode === 'similar') return runSimilar(focus, 1, ctx, slots.type);

        if (mode === 'details') {
            const d = await fetchDetails(item);
            const meta = [
                item.rating ? `★ ${item.rating}` : '', item.year,
                d.mins ? `${d.mins >= 60 ? `${Math.floor(d.mins / 60)}h ` : ''}${d.mins % 60 ? `${d.mins % 60}m` : ''}`.trim() : '',
                item.isTV && d.seasons ? `${d.seasons} season${d.seasons === 1 ? '' : 's'}` : '',
                d.genres.join(', '),
            ].filter(Boolean).join(' · ');
            const lines = [`**${item.title}**`, meta, clip(item.overview, 280), d.cast.length ? `Starring ${humanList(d.cast)}.` : ''].filter(Boolean);
            const last = { intent: 'details', type: item.isTV ? 'tv' : 'movie', genres: [], genreMode: 'or', mood: null, region: null, year: null, recency: null, q: item.title, page: 1 };
            return pack(lines.join('\n'), [item], SUGGESTIONS.afterInfo, nextContext(ctx, ctx.last, [item], focus), 'details');
        }

        // plain search
        const items = hit.others && hit.others.length ? hit.others : [item];
        const head = hit.exact ? `Found it. Here's **${item.title}**${item.year ? ` (${item.year})` : ''}:` : pick(R.didYouMean);
        const tail = hit.exact ? firstSentence(item.overview, 160) : '';
        return pack([head, tail].filter(Boolean).join(' '), items, SUGGESTIONS.afterInfo,
            nextContext(ctx, ctx.last, items.slice(0, 1), focus), 'search');
    }

    return { respond, cleanContext };
}

module.exports = { createEngine };
