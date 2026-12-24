/* Clare Remote: voice and typed commands that operate Streamnet. Uses clare-language.js. */
(function () {
    'use strict';
    var S = window.__sn, L = null;
    if (!S) return;
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    var synth = window.speechSynthesis, KEY = 'sn_clare_remote';
    var on = false, rec = null, speaking = false, micBusy = false, armed = 0, voiceAsk = false, timer, bar, label, toggle;

    // clare-language.js is a CommonJS module, so give it a private `module`
    var ready = fetch('/clare-language.js').then(function (r) { if (!r.ok) throw 0; return r.text(); }).then(function (src) {
        var m = { exports: {} };
        new Function('module', 'exports', src)(m, m.exports);
        L = m.exports;
    }).catch(function () { console.warn('clare-language.js did not load; using basic matching'); });

    function norm(t) {
        t = L ? L.normalize(t) : String(t).toLowerCase().trim();
        return t.replace(/[?!,;:"]|\.(?=\s|$)/g, '').replace(/\b(pls|plz|abeg|please)\b/g, '')
            .replace(/\b(wacthlist|watchlst|whatchlist|watchist|watch list)\b/g, 'watchlist')
            .replace(/\b(trailor|traler|trialer)\b/g, 'trailer')
            .replace(/\s+/g, ' ').trim()
            .replace(/^((can|could|would|will) you |i want (you )?to |i wanna |let me |just |now |ok(ay)? )+/, '');
    }

    /* ---- speaking ---- */
    function femaleVoice() {
        var v = (synth.getVoices() || []).filter(function (x) { return /^en/i.test(x.lang); });
        var names = [/aria|jenny|sonia|libby/i, /samantha|karen|moira|tessa|serena/i, /zira|hazel|susan/i, /female/i, /google uk english female|google us english/i];
        for (var i = 0; i < names.length; i++) {
            var hit = v.filter(function (x) { return names[i].test(x.name); })[0];
            if (hit) return hit;
        }
        return v[0];
    }
    function speak(text) {
        status(text);
        if (!synth) return;
        synth.cancel();
        var u = new SpeechSynthesisUtterance(String(text).replace(/\*\*/g, '').slice(0, 220));
        var v = femaleVoice();
        if (v) { u.voice = v; u.lang = v.lang; }
        u.pitch = 1.1;
        speaking = true; halt();            // so Clare never hears herself
        var done = function () { clearTimeout(timer); speaking = false; status(); listen(); };
        u.onend = u.onerror = done;
        timer = setTimeout(done, 3000 + u.text.length * 90);   // some browsers never fire onend
        synth.speak(u);
    }

    /* ---- app actions ---- */
    function clearScreen(keepPlayer) {
        if (window.Clare) window.Clare.close();
        S.closeSearchModal(); S.closeWatchlistModal(); S.closeMovieModal();
        if (!keepPlayer && S.getState().open) S.closeStreamingModal();
    }
    function current() {
        var st = S.getState();
        if (st.open) return st.movie;
        return document.getElementById('movieModal').classList.contains('show') ? S.getModal() : null;
    }
    function lookup(name) {
        if (/^(this|it|that)( (one|movie|film|series|show))?$/.test(name)) return Promise.resolve(current());
        name = name.replace(/^(the )?(movie|film|series|show) (called |named )?/, '');
        return S.tmdbList('search/multi?query=' + encodeURIComponent(name)).then(function (list) {
            list = list.filter(function (m) { return m.media_type === 'movie' || m.media_type === 'tv'; });
            var m = list.filter(function (x) { return norm(x.title || x.name) === name; })[0] || list[0];
            return m ? Object.assign({}, m, { title: m.title || m.name, _isTV: m.media_type === 'tv' }) : null;
        });
    }
    function withTitle(name, fn) {
        return lookup(name).then(function (m) {
            return m ? fn(m) : (/^(this|it|that)/.test(name) ? 'Open a title first, or tell me its name.' : 'I couldn’t find ' + name + '.');
        }).catch(function () { return 'Something went wrong. Please try again.'; });
    }
    function setSaved(name, want) {
        return withTitle(name, function (m) {
            var has = S.getWatchlist().some(function (w) { return w.id === m.id; });
            if (has === want) return m.title + (want ? ' is already' : ' isn’t') + ' in your watchlist.';
            S.toggleWatchlist(m);
            var st = S.getState(), modal = S.getModal(), btn = document.getElementById('modalWatchlistBtn');
            if (st.movie && st.movie.id === m.id) S.syncStreamWatchlistBtn(st.movie);
            if (modal && modal.id === m.id) { btn.classList.toggle('active', want); btn.innerHTML = '<i class="' + (want ? 'fas' : 'far') + ' fa-bookmark"></i>'; }
            return (want ? 'Added ' : 'Removed ') + m.title + (want ? ' to' : ' from') + ' your watchlist.';
        });
    }
    function show(name, mode) {
        return withTitle(name, function (m) {
            clearScreen();
            if (mode === 'play') { S.openStreamingModal(m, m._isTV ? 'tv' : 'movie'); return 'Playing ' + m.title + '.'; }
            S.showMovieDetails(m, mode === 'trailer');
            return (mode === 'trailer' ? 'Here’s the trailer for ' : 'Here’s ') + m.title + '.';
        });
    }

    /* ---- understanding: returns a promise of the reply, or null if not a command ---- */
    var VAGUE = /^(me )?(some(thing)?|anything|a |an |more|movies?$|series$|trending|popular|top|new|latest)|\b(like|similar to)\b/;
    function run(text) {
        var t = norm(text), m;
        var say = function (s) { return Promise.resolve(s); };
        if (/^(stop listening|go to sleep|turn (yourself )?off)/.test(t)) { setOn(false); return say('Okay, I’ve stopped listening.'); }
        var chat = L && ['thanks', 'bye', 'howAreYou'].filter(function (k) { return L.RX[k].test(t) && t.split(' ').length < 6; })[0];
        if (chat) return say(L.say(chat));
        if (/^(help|what can you do)$/.test(t)) return say('Try: play Inception, add Dune to my watchlist, show the trailer for Wicked, search for Batman, or go home.');
        if ((m = t.match(/^(?:remove|delete|take) (.+?) (?:from|off) (?:my |the )?(?:watchlist|list|favou?rites)$/))) return setSaved(m[1], false);
        if ((m = t.match(/^(?:add|put|save) (.+?) (?:to|in|on) (?:my |the )?(?:watchlist|list|favou?rites)$/) || t.match(/^(?:save|bookmark) (.+)$/))) return setSaved(m[1], true);
        if (/^(open|show|view|see|go to)( me)?( my| the)? (watchlist|saved( movies)?)$/.test(t)) { clearScreen(); S.showWatchlist(); return say('Here’s your watchlist.'); }
        if (/^(close|exit|go back|back|stop (the )?(movie|video|playing))/.test(t)) { clearScreen(); return say('Closed.'); }
        if (/^(go |take me |open )?(to )?(the )?home( page)?$/.test(t)) { clearScreen(); document.getElementById('homeNavBtn').click(); return say('You’re home.'); }
        if (/^(open|show|go to)( me)?( the)? insights/.test(t)) { clearScreen(); document.getElementById('insightsNavBtn').click(); return say('Opening Insights.'); }
        if ((m = t.match(/^scroll (up|down)/))) { window.scrollBy({ top: (m[1] === 'up' ? -1 : 1) * innerHeight * 0.8, behavior: 'smooth' }); return say('Scrolling ' + m[1] + '.'); }
        if ((m = t.match(/^(?:play|watch|show)(?: me)?(?: the| a)? trailer(?: (?:of|for) (.+))?$/))) return show(m[1] || 'this', 'trailer');
        if ((m = t.match(/^(?:play|watch) (?:the )?(.+?) trailer$/))) return show(m[1], 'trailer');
        if ((m = t.match(/^(?:search(?: for)?|find|look (?:for|up)) (.+)$/)) && !VAGUE.test(m[1])) { clearScreen(); S.doSearch(m[1]); return say('Here’s what I found for ' + m[1] + '.'); }
        if ((m = t.match(/^(?:play|watch|stream|put on) (.+)$/)) && !VAGUE.test(m[1])) return show(m[1], 'play');
        if ((m = t.match(/^(?:open|(?:show(?: me)? )?(?:info|details)(?: (?:on|about|for|of))?|tell me about) (.+)$/)) && !VAGUE.test(m[1])) return show(m[1], 'info');
        return null;
    }

    /* ---- wake word and listening ---- */
    var WAKE = /^\W*(?:(?:hey|hi|okay|ok|hello) (?:clare|claire|clair|klare|clear)|clare|claire)\b[ ,.!?]*/i;
    function heard(text) {
        var woke = WAKE.test(text);
        if (!woke && Date.now() > armed) return;
        var cmd = text.replace(WAKE, '').trim();
        if (!cmd) { armed = Date.now() + 10000; return speak('Yes? What can I do for you?'); }
        armed = 0; status('“' + cmd + '”');
        ready.then(function () {
            var p = run(cmd);
            if (p) return p.then(speak);
            voiceAsk = true; window.Clare.open(); window.Clare.ask(cmd);   // questions go to Clare chat
        });
    }
    function halt() { if (rec) { var r = rec; rec = null; r.onend = r.onresult = r.onerror = null; r.abort(); } }
    function listen() {
        if (!on || rec || speaking || micBusy || document.hidden) return;
        var r = new SR();
        r.lang = /^en/i.test(navigator.language) ? navigator.language : 'en-US';
        r.continuous = true;
        r.onresult = function (e) { for (var i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) heard(e.results[i][0].transcript.trim()); };
        r.onerror = function (e) { if (/not-allowed/.test(e.error)) { setOn(false); S.showToast('Allow microphone access to use Clare Remote', 'error'); } };
        r.onend = function () { rec = null; setTimeout(listen, 600); };
        try { r.start(); rec = r; } catch (x) { setTimeout(listen, 1500); }
    }
    function status(text) { if (label) label.textContent = text || 'Say “Hey Clare”'; }
    function setOn(v) {
        on = v; armed = 0;
        try { localStorage.setItem(KEY, v ? '1' : ''); } catch (x) { /* private mode */ }
        bar.hidden = !v; toggle.setAttribute('aria-pressed', String(v)); status();
        if (v) listen(); else halt();
    }

    function buildUI() {
        var css = document.createElement('style');
        css.textContent = '.cr-toggle{margin-left:auto;min-height:40px;padding:0 12px;background:none;border:1px solid #3a3a3a;border-radius:6px;color:#ddd;font:500 13px/1 inherit;cursor:pointer;white-space:nowrap}' +
            '.cr-toggle[aria-pressed=true]{border-color:#ffd700;color:#ffd700}' +
            '.cr-bar{position:fixed;left:12px;bottom:calc(12px + env(safe-area-inset-bottom,0px));z-index:100000;display:flex;align-items:center;gap:12px;max-width:min(360px,calc(100vw - 96px));padding:4px 4px 4px 14px;background:#161616;border-left:3px solid #ffd700;border-radius:4px;color:#eee;font-size:13px}' +
            '.cr-bar[hidden]{display:none}.cr-bar span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.cr-bar button{min-height:40px;padding:0 10px;background:none;border:0;color:#ffd700;font:inherit;cursor:pointer}';
        document.head.appendChild(css);
        bar = document.createElement('div'); bar.className = 'cr-bar'; bar.hidden = true;
        bar.innerHTML = '<span role="status"></span><button type="button">Turn off</button>';
        label = bar.firstChild; bar.lastChild.onclick = function () { setOn(false); };
        document.body.appendChild(bar);
        toggle = document.createElement('button');
        toggle.type = 'button'; toggle.className = 'cr-toggle'; toggle.textContent = 'Clare Remote';
        toggle.setAttribute('aria-pressed', 'false');
        toggle.title = 'Control Streamnet by voice';
        toggle.onclick = function () { var v = !on; setOn(v); if (v) speak('Clare Remote is on. Say hey Clare, then your command.'); };
        var nc = document.getElementById('clNew');
        nc.parentNode.insertBefore(toggle, nc);
    }

    window.ClareRemote = {
        typed: function (text) { var p = run(text.replace(WAKE, '') || text); if (p) p.then(speak); return p; },
        chatReply: function (reply) { if (voiceAsk) { voiceAsk = false; speak(reply); } }
    };

    if (SR) {
        buildUI();
        document.addEventListener('sn:mic', function (e) { micBusy = e.detail; if (micBusy) halt(); else setTimeout(listen, 400); });
        document.addEventListener('visibilitychange', function () { if (document.hidden) halt(); else listen(); });
        try { if (localStorage.getItem(KEY)) setOn(true); } catch (x) { /* ignore */ }
    } else status = function () {};
})();
