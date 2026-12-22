'use strict';
// =============================================================================
// clare-language.js
// How Clare.ai understands people (patterns, synonyms) and how it talks back
// (greetings, response variations, phrasing). No dependencies.
// =============================================================================

// ── tiny helpers ─────────────────────────────────────────────────────────────
const pick = arr => arr[Math.floor(Math.random() * arr.length)];

const normalize = text => String(text || '')
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/[“”]/g, '"')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const fill = (tpl, vars) => String(tpl).replace(/\{(\w+)\}/g, (_, k) => (vars && vars[k] != null ? vars[k] : ''));

const humanList = (items, joiner = 'and') => {
    const a = items.filter(Boolean);
    if (a.length <= 1) return a[0] || '';
    if (a.length === 2) return `${a[0]} ${joiner} ${a[1]}`;
    return `${a.slice(0, -1).join(', ')} ${joiner} ${a[a.length - 1]}`;
};

const timeOfDay = (hour = new Date().getHours()) =>
    hour < 5 ? 'night' : hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : hour < 21 ? 'evening' : 'night';

const clip = (text, max) => {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (t.length <= max) return t;
    const cut = t.slice(0, max);
    const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    if (stop > max * 0.5) return cut.slice(0, stop + 1);
    return cut.replace(/[\s,;:.\-–—]+\S*$/, '') + '…';
};

const firstSentence = (text, max = 150) => {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t) return '';
    const m = t.match(/^.*?[.!?](?=\s|$)/);
    return clip(m ? m[0] : t, max);
};

// ── what people mean by genre words ──────────────────────────────────────────
const GENRE_PATTERNS = [
    ['action',      /\b(action|fight(ing)?|explosi\w+|martial arts?|kung ?fu|shoot-?em-?up)\b/],
    ['adventure',   /\b(adventures?|quests?|expeditions?|treasure hunt)\b/],
    ['animation',   /\b(animat(ed|ion)|cartoons?|pixar|disney|anime)\b/],
    ['comedy',      /\b(comed(y|ies)|funny|hilarious|laughs?|laughing|sitcoms?|humou?r|lol)\b/],
    ['crime',       /\b(crime|gangsters?|mafia|heists?|mob|cops?|police)\b/],
    ['documentary', /\b(documentar(y|ies)|docu-?series|docs)\b/],
    ['drama',       /\b(dramas?|dramatic|tearjerkers?|heartfelt)\b/],
    ['family',      /\b(family|kids?|children|child-friendly|all ages)\b/],
    ['fantasy',     /\b(fantasy|magic(al)?|wizards?|dragons?|mythical)\b/],
    ['history',     /\b(history|historical|period pieces?|ancient)\b/],
    ['horror',      /\b(horror|scary|spooky|creepy|terrifying|haunted|ghosts?|slashers?|zombies?)\b/],
    ['music',       /\b(musicals?|concerts?|singing)\b/],
    ['mystery',     /\b(mystery|mysteries|whodunn?its?|detectives?|investigation)\b/],
    ['romance',     /\b(romance|romantic|love stor(y|ies)|rom-?coms?)\b/],
    ['scifi',       /\b(sci-?fi|science fiction|space|aliens?|futuristic|dystopi\w+|robots?|time travel)\b/],
    ['thriller',    /\b(thrillers?|suspense(ful)?|psychological|nail-?biting|edge of (my|your) seat)\b/],
    ['war',         /\b(war|military|soldiers?|battles?|world war)\b/],
    ['western',     /\b(westerns?|cowboys?|wild west)\b/],
    ['reality',     /\b(reality (tv|show|shows))\b/],
];

const GENRE_LABEL = {
    action: 'action', adventure: 'adventure', animation: 'animated', comedy: 'comedy', crime: 'crime',
    documentary: 'documentary', drama: 'drama', family: 'family', fantasy: 'fantasy', history: 'historical',
    horror: 'horror', music: 'music', mystery: 'mystery', romance: 'romance', scifi: 'sci-fi',
    thriller: 'thriller', war: 'war', western: 'western', reality: 'reality',
};

// ── moods → genres ──────────────────────────────────────────────────────────
const MOODS = [
    { re: /\b(feel-?good|cheer (me )?up|uplifting|lighthearted|wholesome|something happy|make me smile)\b/, genres: ['comedy', 'family'], label: 'feel-good' },
    { re: /\b(i'?m|i am|feeling|feel) (so )?(sad|down|low|blue|lonely|stressed)\b/, genres: ['comedy', 'family'], label: 'comforting', gentle: true },
    { re: /\b(make me cry|tearjerker|cry|emotional|heartbreaking)\b/, genres: ['drama', 'romance'], label: 'emotional' },
    { re: /\b(date night|couples?|romantic evening|with my (girlfriend|boyfriend|wife|husband|partner))\b/, genres: ['romance', 'comedy'], label: 'date-night' },
    { re: /\b(mind-?blowing|mind bending|plot twists?|twisty|brainy|make me think|clever)\b/, genres: ['thriller', 'scifi', 'mystery'], label: 'mind-bending' },
    { re: /\b(adrenaline|heart-?pounding|intense|on the edge)\b/, genres: ['action', 'thriller'], label: 'high-energy' },
    { re: /\b(chill|relax(ing)?|easy watch|cozy|cosy|low effort|background)\b/, genres: ['comedy', 'animation', 'family'], label: 'easy-going' },
    { re: /\b(family night|with (my )?(kids|children|little ones)|movie night with the family)\b/, genres: ['family', 'animation'], label: 'family-night' },
    { re: /\b(inspir\w+|motivat\w+|true story|based on a true)\b/, genres: ['drama', 'history'], label: 'inspiring' },
];

// ── places and languages ────────────────────────────────────────────────────
const REGIONS = [
    { re: /\b(nollywood|nigerian?)\b/,                key: 'nollywood', country: 'NG', name: 'Nollywood' },
    { re: /\b(ghana(ian)?|ghollywood)\b/,             key: 'ghana',     country: 'GH', name: 'Ghanaian' },
    { re: /\b(south africa(n)?)\b/,                   key: 'za',        country: 'ZA', name: 'South African' },
    { re: /\b(k-?dramas?|korean|korea)\b/,            key: 'korean',    lang: 'ko', name: 'Korean' },
    { re: /\b(bollywood|hindi|indian)\b/,             key: 'bollywood', lang: 'hi', name: 'Bollywood' },
    { re: /\b(japanese|japan|anime)\b/,                     key: 'japanese',  lang: 'ja', name: 'Japanese' },
    { re: /\b(french|france)\b/,                      key: 'french',    lang: 'fr', name: 'French' },
    { re: /\b(spanish|latino|latin american|mexican)\b/, key: 'spanish', lang: 'es', name: 'Spanish-language' },
    { re: /\b(chinese|mandarin|c-?dramas?)\b/,        key: 'chinese',   lang: 'zh', name: 'Chinese' },
    { re: /\b(turkish|turkey)\b/,                     key: 'turkish',   lang: 'tr', name: 'Turkish' },
    { re: /\b(thai|thailand)\b/,                      key: 'thai',      lang: 'th', name: 'Thai' },
    { re: /\b(german|germany)\b/,                     key: 'german',    lang: 'de', name: 'German' },
    { re: /\b(italian|italy)\b/,                      key: 'italian',   lang: 'it', name: 'Italian' },
    { re: /\b(portuguese|brazilian|brazil)\b/,        key: 'portuguese',lang: 'pt', name: 'Portuguese-language' },
    { re: /\b(british|uk|english)\b/,                 key: 'british',   country: 'GB', name: 'British' },
];

// ── conversation openers and closers ────────────────────────────────────────
const RX = {
    greeting:  /^(hi+|hello+|hey+|yo|hiya|sup|howdy|greetings|good (morning|afternoon|evening|day)|what'?s up|wassup|heya)\b/,
    thanks:    /\b(thanks?|thank you|thx|cheers|appreciate (it|that)|much obliged)\b/,
    bye:       /\b(bye|goodbye|see (you|ya)|later|good ?night|cya|gotta go|talk soon)\b/,
    howAreYou: /\bhow (are|r) (you|u)\b|\bhow'?s it going\b|\bhow have you been\b/,
    identity:  /\b(who|what) (are|r) (you|u)\b|\byour name\b|\bare you (an? )?(ai|bot|robot|human|real)\b|\bwho made you\b/,
    abilities: /\bwhat (can|do) you (do|know)\b|\bhow (can|do) you help\b|^help( me)?$|\bwhat can i ask\b|\bwhat should i ask\b/,
    more:      /^(more|another( one)?|next( one)?|show (me )?more|keep going|again|something else|others?|different( ones?)?|what else|any others?|more please)\b/,
    newer:     /\b(newer|more recent|latest|brand new)\b/,
    older:     /\b(older|classics?|old school|vintage|retro)\b/,
    surprise:  /\b(surprise me|random|anything|you pick|you choose|pick for me|i can'?t decide|cannot decide|dealer'?s choice|bored)\b/,
    recommend: /\b(recommend|suggest|what should i watch|what to watch|something to watch|any ideas|got anything|what'?s good)\b/,
    trending:  /\b(trending|hot right now|buzzing|everyone('?s| is) watching|viral|what'?s hot|popular right now)\b/,
    popular:   /\b(popular|most watched|crowd favou?rites?|fan favou?rites?|blockbusters?)\b/,
    topRated:  /\b(top[- ]?rated|best (rated|ever|of all time)|highest rated|critically acclaimed|award[- ]winning|must[- ]watch|greatest)\b/,
    upcoming:  /\b(upcoming|coming soon|not out yet|next year|future releases?|soon to be released)\b/,
    nowPlaying:/\b(now playing|in cinemas?|in theaters?|in theatres?|just released|new releases?|recently released|out now|new (movies?|films?|shows?|series))\b/,
    tvWord:    /\b(tv|series|tv shows?|shows|episodes?|seasons?|sitcoms?|k-?dramas?|c-?dramas?|binge|miniseries)\b/,
    movieWord: /\b(movies?|films?|flicks?|cinema)\b/,
    similar:   /(?:movies?|films?|shows?|series|something|stuff|anything)?\s*(?:like|similar to|reminds? me of|in the (?:same )?vibe of|same vibe as|if i (?:liked|loved|enjoyed))\s+(.+)/i,
    details:   /(?:tell me (?:more )?about|info(?:rmation)? (?:on|about)|what(?:'s| is) (?!the best|good|trending|popular|new|hot)|who(?:'s| is) in|cast of|plot of|synopsis of|is there a movie called|rating of|how long is|runtime of|review of)\s+(.+)/i,
    find:      /(?:find|search(?: for)?|look(?:ing)? for|look ?up|show me|where can i watch|i want to watch|let me watch|put on|play|open)\s+(.+)/i,
    person:    /(?:with|starring|featuring|stars?|actor|actress|directed by|director|films? by|movies? by)\s+([A-Z][\w'.-]+(?:\s+[A-Z][\w'.-]+){0,3})/,
    helpCue:   /\b(how (do|can|to|does|would)|how'?s|where (is|are|do|can)|can i|can you (help|show)|is there a way|what is|what'?s (a|an|the)|why (is|does|won'?t|can'?t|isn'?t|do)|not working|doesn'?t work|won'?t (play|load|work)|can'?t (play|load|find|watch|join|download|open|see)|stuck|error|problem|issue|broken|failed|fix|trouble|help with|explain|instructions?|steps?|guide|tutorial)\b/,
    platform:  /\b(download|stream(ing)?|watchlist|bookmark|s-?cinema|room radar|radar|watch party|watch together|invite|install|home ?screen|app\b|insights|share|trailer|subtitles?|captions?|quality|buffer(ing)?|lag|slow|account|sign ?(in|up)|log ?in|age|language badge|player|source|room|host|chat|streamnet|clare|site|website|server|capacity|notification|fullscreen|full screen)\b/,
};

// ── response variations ─────────────────────────────────────────────────────
const R = {
    greet: {
        morning:   ['Good morning! ', 'Morning! ', 'Hey, good morning! '],
        afternoon: ['Good afternoon! ', 'Hey there! ', 'Hi! '],
        evening:   ['Good evening! ', 'Hey, evening! ', 'Hi there! '],
        night:     ['Hey, night owl! ', 'Hi there! ', 'Evening! '],
    },
    intro: [
        "I'm Clare, your StreamNet guide. Tell me what you're in the mood for, or ask me how anything on the site works.",
        "I'm Clare. I can find you something to watch, or help with anything on StreamNet. What shall we do?",
        "Clare here. Ask me for a movie, a genre, an actor, or how a feature works, and I'll take it from there.",
    ],
    howAreYou: [
        "Doing great, thanks for asking! Ready to find you something good. What are you in the mood for?",
        "All good here! Want me to find you a movie or a series?",
    ],
    identity: [
        "I'm Clare.ai, the assistant built into StreamNet. I find movies and series for you and explain how the site works.",
        "I'm Clare, StreamNet's built-in assistant. Think of me as a friend who knows the whole catalogue.",
    ],
    abilities: [
        "I can suggest what to watch, find titles by genre, mood, actor, year or country, find movies like one you love, tell you about a specific title, and explain how StreamNet works, from downloads to S-Cinema. Try one!",
    ],
    thanks: ["Anytime! Shout if you need anything else.", "You're welcome! Enjoy the watch.", "Happy to help. Enjoy!", "My pleasure! Want another pick?"],
    bye: ["See you soon, enjoy the movie!", "Bye for now. Happy watching!", "Catch you later. Enjoy!"],
    nudge: [
        "I'm not sure what to look for yet. Tell me a genre, a mood, an actor, or a movie you liked.",
        "Give me a hint, like a genre, a mood, or a title you enjoyed, and I'll find something.",
    ],
    fallback: [
        "I didn't quite catch that. I can find movies and series for you, or explain how StreamNet works. What would you like?",
        "Hmm, I'm not sure I understood. Try something like \"funny movies\", \"movies like Inception\", or \"how do I download?\"",
    ],
    error: [
        "I couldn't reach the movie catalogue just now. Give it a few seconds and ask me again.",
        "Something got in the way while I was looking. Please try again in a moment.",
    ],
    notFound: [
        "I couldn't find anything for \"{q}\". Check the spelling, or tell me an actor or a genre instead.",
        "Nothing matched \"{q}\". Want to try a different title, or tell me a mood?",
    ],
    emptyList: [
        "I couldn't find a match for that. Want to try a different genre, mood or year?",
        "Nothing turned up for that one. Tell me a different genre or mood and I'll look again.",
    ],
    noMore: [
        "That's everything I have for this one. Want to try a different genre or mood?",
        "I've run out of fresh picks for that. Shall we switch things up?",
    ],
    help: [
        "Here's how that works:",
        "Sure, here's what to do:",
        "Happy to help. Here's the short version:",
    ],
    helpMiss: [
        "I'm not certain about that one. Try the Troubleshooting tips in the About page, or ask me in a different way.",
        "I don't have a clear answer for that. Could you tell me a little more about what you're trying to do?",
    ],
    // openers by kind. {label} is filled with a short phrase such as "comedy" or "Korean".
    found: {
        trending:   ["Here's what everyone is watching right now:", "These are trending at the moment:", "Fresh from the trending list:"],
        popular:    ["These are crowd favourites right now:", "Here are some popular picks:", "People can't stop watching these:"],
        top_rated:  ["These are among the best rated:", "Top-rated picks for you:", "Critics and viewers both love these:"],
        upcoming:   ["Coming soon to look out for:", "Here's what's on the way:", "Upcoming releases worth watching:"],
        now_playing:["Newly out and worth a look:", "Fresh releases for you:", "The latest arrivals:"],
        genre:      ["Here are some great {label}:", "Some {label} you might enjoy:", "Good {label} coming up:"],
        mood:       ["Here's something {label} for you:", "For a {label} mood, try these:", "Picked these for a {label} vibe:"],
        region:     ["Here are some {label} for you:", "Some good {label} to try:", "{label} worth watching:"],
        similar:    ["If you liked {title}, you might enjoy these:", "Since you like {title}, try these:", "Similar in feel to {title}:"],
        person:     ["Here's some of {name}'s best work:", "Top picks featuring {name}:", "You can't go wrong with these from {name}:"],
        search:     ["Here's what I found for \"{q}\":", "These match \"{q}\":", "Look what I found for \"{q}\":"],
        surprise:   ["Here's a surprise for you:", "Feeling lucky? Try these:", "Picked at random, but with good taste:"],
        recommend:  ["Here's what I'd put on tonight:", "A few picks I think you'll like:", "Try one of these:"],
        more:       ["Here are some more:", "A few more for you:", "More where that came from:"],
        newer:      ["Here are some newer picks:", "Fresher titles for you:", "Something more recent:"],
        older:      ["Here are some older favourites:", "Some classics for you:", "Time-tested picks:"],
    },
    top: [
        "{title} leads the list. {why}",
        "If I had to pick one, it's {title}. {why}",
        "{title} is my top pick. {why}",
    ],
    closers: [
        "Want me to narrow it down?", "Say \"more\" for another set.", "Tap a poster to see the details.",
        "Want something similar to one of these?", "Tell me if you'd like it newer or older.",
    ],
    tvSwitch: ["Want series instead? Just say so.", "I can also look for series if you prefer."],
    didYouMean: ["I wasn't sure what you meant, so here are the closest matches:", "Is it one of these?", "These are the closest I could find:"],
};

const say = (key, vars, sub) => {
    const pool = sub ? R[key][sub] : R[key];
    return fill(pick(pool), vars || {});
};

const greeting = hour => pick(R.greet[timeOfDay(hour)]);

// ── suggestion chips ────────────────────────────────────────────────────────
const SUGGESTIONS = {
    start:     ["What's trending?", 'Something funny', 'Movies like Inception', 'How do I download?'],
    afterList: ['More', 'Something newer', 'Show me series', 'Surprise me'],
    afterTv:   ['More', 'Something funny', 'Show me movies', 'Surprise me'],
    afterHelp: ["What's trending?", 'How do I use S-Cinema?', 'Surprise me'],
    afterInfo: ['Movies like this', "What's trending?", 'Surprise me'],
    empty:     ["What's trending?", 'Top rated movies', 'Surprise me'],
};

module.exports = {
    pick, normalize, fill, humanList, timeOfDay, clip, firstSentence,
    GENRE_PATTERNS, GENRE_LABEL, MOODS, REGIONS, RX, R, say, greeting, SUGGESTIONS,
};
