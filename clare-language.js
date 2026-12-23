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


// ── turning messy human text into something matchable ───────────────────────
// Used by the knowledge search so "cant", "downlaod", "my list", "s cinema" and
// "abeg how i go download" all land on the same words the docs use.
const SLANG = {
    pls: 'please', plz: 'please', plss: 'please', abeg: 'please', u: 'you', ur: 'your', r: 'are', y: 'why',
    wanna: 'want to', gonna: 'going to', gotta: 'have to', lemme: 'let me', gimme: 'give me', dunno: 'do not know',
    wetin: 'what', dey: 'is', na: 'is', ya: 'you', yh: 'yes', yep: 'yes', nope: 'no', thx: 'thanks',
    bro: '', bruh: '', dude: '', man: '', fam: '', sis: '', guys: '', pls: 'please', lol: '', lmao: '',
    whos: 'who is', cant: 'cannot', cannot: 'cannot', wont: 'will not', dont: 'do not', doesnt: 'does not', isnt: 'is not',
    didnt: 'did not', wasnt: 'was not', couldnt: 'could not', shouldnt: 'should not', arent: 'are not',
    im: 'i am', ive: 'i have', whats: 'what is', hows: 'how is', wheres: 'where is', thats: 'that is', theres: 'there is',
    downlaod: 'download', donwload: 'download', dowload: 'download', downlod: 'download', dwnload: 'download', downoad: 'download', dwonload: 'download',
    wacthlist: 'watchlist', watchlst: 'watchlist', whatchlist: 'watchlist', watchist: 'watchlist', watchlisr: 'watchlist',
    trailor: 'trailer', traler: 'trailer', trialer: 'trailer', subtitel: 'subtitle', subtitels: 'subtitles', subtitls: 'subtitles',
    instal: 'install', intall: 'install', isntall: 'install', bufering: 'buffering', bufferring: 'buffering', buffring: 'buffering',
    recomend: 'recommend', reccomend: 'recommend', recommand: 'recommend', moive: 'movie', movei: 'movie', mvoie: 'movie', mobie: 'movie',
    flim: 'film', seires: 'series', serie: 'series', cinima: 'cinema', cinemma: 'cinema', sinema: 'cinema', raadar: 'radar', radr: 'radar',
    freez: 'freeze', frezing: 'freezing', lagging: 'lagging', plays: 'plays', netflix: 'netflix',
};

const CANON_RULES = [
    // the feature names
    [/\bs[\s-]*c?i?nema\b|\bs[\s-]*cinema\b|\bscinema\b|\bs cin\w+\b/g, 'scinema'],
    [/\bwatch[\s-]*part(y|ies)\b|\bwatch(ing)? together\b|\bmovie rooms?\b|\bcinema rooms?\b|\bwatch with (my |some |a )?(friends?|people|others)\b/g, 'scinema together'],
    [/\broom radar\b|\bradar\b|\b(find|see|discover|browse|look for|search for) (my |your |a |the |other |public |open |live |available |people'?s? )*(rooms?|watch ?part(y|ies))\b|\b(people|others?|strangers?) (find|see|discover|join) (my |your |a |the )?(rooms?)\b/g, 'radar room'],
    [/\b(see|view|open|check|access|where (is|are)|where can i (find|see)|show me) (the |my )?(list of )?(movies? )?(i |that i )?(saved|watchlist|bookmarks?|favou?rites?|list)\b/g, 'watchlist locate'],
    [/\b(bookmark(ing)?|save for later|watch later|add to (my )?(list|favou?rites?)|(add|put|save|mark) (it |this |a |the |that )?(movie |series |show )?(to |in |on )?(my )?(list|watchlist))\b/g, 'watchlist add'],
    [/\bwish ?lists?\b|\bsaved (list|movies?|films?|titles?)\b|\bmy list\b|\bfavou?rites?\b|\bbookmarks?(ed)?\b|\bwatch later\b|\bsave for later\b/g, 'watchlist'],
    [/\bhome ?screen\b|\badd to home\b|\bshortcut\b/g, 'homescreen install'],
    [/\bfilms?\b|\bflicks?\b|\bmovies?\b|\btitles?\b/g, 'movie'],
    [/\btv shows?\b|\btv series\b|\bseasons?\b|\bepisodes?\b/g, 'series episode'],
    [/\b(iphone|ipad|ios|android|smartphone|cellphone|mobile)\b/g, 'phone'],
    [/\b(laptop|pc|computer|desktop|macbook|windows|chromebook)\b/g, 'computer'],
    // who is "someone"
    [/\b(girlfriend|boyfriend|wife|husband|partner|cousin|brother|sister|mates?|buddy|buddies|squad|crew|family|someone|guests?|colleague|roommate)\b/g, 'friend'],
    [/\b(strangers?|random people|unknown people|anyone (else|can)|public)\b/g, 'stranger'],
    [/\bhow (i|we|una|you) go\b/g, 'how do i'],
    [/\b(far away|long distance|(different|another|other) (city|country|place|town|state|continent)|apart|abroad|overseas|remotely|not (near|with) me|miles away)\b/g, 'together remote'],
    [/\bwatch(ing)? (it |this |a movie |movies )?(together )?with (a |my |some )?friend\b|\bwatch with me\b|\bwatch together\b/g, 'scinema together'],
    [/\bwho (has|holds|got|is holding) the (remote|controls?)\b|\bwho is in control\b/g, 'host control'],
    [/\b(vanish(ed|es)?|disappear(ed|s)?|gone|lost|erased|wiped|deleted)\b/g, 'disappear problem'],
    [/\b(make|create|start|host|set up|open|begin|build|launch) (a |my |an |the )?(new )?(private |public )?(room|scinema|watch ?part(y|ies))\b/g, 'start create room scinema'],
    [/\b(join|enter|get into|go into|come into|accept)\b (a |my |the |an )?(friend'?s? |their )?(room|scinema|invite|link|code)\b|\b(got|have|received|sent me) (a |an |the )?(link|code|invite)\b/g, 'join room link'],
    [/\b(switch|change|swap|pick|choose|play) (the |another |a different |a new )?movie (while )?(in|inside|during) (a |the )?(room|scinema)\b/g, 'host control change movie'],
    [/\b(plot|synopsis|summary|storyline|description|overview|cast|actors?|who stars|who is in|rating|runtime|how long is|details? (of|about))\b/g, 'details plot cast rating'],
    [/\bwho (made|make|created|built|developed|trained|programmed|owns|is behind|designed|coded) (you|clare|clare ai|this ai|this assistant|this bot)\b|\b(your|clares?) (creator|developer|maker|owner)\b/g, 'clare creator organisation'],
    [/\bwho (made|make|makes|built|builds|developed|designed|coded|programmed|started|owns|invented)\b/g, 'who organisation creator'],
    [/\bco[- ]?founders?\b/g, 'cofounder'],
    [/\bfound(er|ers|ed|ing)\b/g, 'founder'],
    [/\b(ceo|chief executive( officer)?|the boss|head of (the )?(company|organi[sz]ation|auraen)|in charge of|runs the company)\b/g, 'ceo'],
    [/\b(departments?|divisions?|branches|units|arms|sections of auraen)\b/g, 'department'],
    [/\b(company|organi[sz]ation|firm|business|owner|owners|owns|behind (this|the|streamnet)|creator|developer|developed|built|created|invented|designed|coded|made by)\b/g, 'organisation creator'],
    // actions
    [/\b(get out of|exit|quit|log out of|walk out of|go out of|escape)\b/g, 'leave'],
    [/\b(invite|send (them )?(a |the |my )?link|bring in|add (my )?friends?)\b/g, 'invite'],
    [/\b(save|keep|store|get|grab|put) (it |this |a |the |that )?(movie )?(on|onto|in|to) (my )?(phone|computer|device|storage|offline)\b/g, 'download offline'],
    [/\bsave (a |the |this |that )?(movie|series|episode)\b/g, 'download'],
    [/\boffline\b|\bwithout (internet|data|wifi)\b/g, 'offline download'],
    [/\b(send|forward|show|give|tell) (a |the |this |that )?movie (to|with) (my )?friend\b/g, 'share movie'],
    [/\bsend (it|this|that) to\b|\bshare\b/g, 'share'],

    // more ways people describe the same things
    [/\b(spinning|spins|circle|wheel|hourglass|loading (icon|circle|wheel))\b/g, 'loading play problem'],
    [/\b(stops?|pauses?|cuts? (off|out)|drops?) (every|again|often|randomly|by itself|on its own|all the time|after)\b|\bevery (few|couple of) seconds\b/g, 'buffering freeze problem'],
    [/\b(no one else|nobody else|only (me|us|my friends?)|just (for )?(me|us)|invite only|hidden|secret|not public|not listed|unlisted|keep (it )?(secret|hidden|private))\b/g, 'private'],
    [/\b(which|what|any|all|open|live|available|active|current) (rooms?|watch ?part(y|ies))\b|\bwho (is|are) (watching|online|live)\b/g, 'radar room'],
    [/\b(max(imum)?|number of (people|viewers|users|friends)|viewers|how big|size of (a |the )?room|capacity)\b/g, 'limit capacity people'],
    [/\b(talk|speak|message|text|type|say|reply|discuss|communicate) (to|with|in)\b|\bgroup chat\b/g, 'chat message'],
    [/\b(list of )?(the )?(movies?|series|titles?) (that )?(i|we) (have )?(saved|added|bookmarked|liked|marked)\b|\b(i|we) (saved|bookmarked|added)\b/g, 'watchlist'],
    [/\b(switch|change|changed|changing|new|another|replace|lost|broke|reset) (my )?(phone|device|browser|computer|laptop)\b/g, 'clear browser data'],
    [/\btop of the (home ?)?page\b|\bkeeps? changing\b|\bslideshow\b|\bslides?\b|\bcarousel\b|\bbig (picture|image)\b/g, 'banner hero top'],
    [/\b(looks?|appears?|seems?|is|are) (weird|strange|off|wrong|bad|messed( up)?|broken|different|ugly)\b|\b(stacked|overlapping|overlap|misaligned|cut off|squashed|stretched|too big|too small)\b/g, 'layout broken problem'],
    [/\b(is not there|not there|does not (show|appear|exist)|no results|nothing (came up|found|comes up)|not found|is not here|missing from|cannot be found)\b/g, 'not found missing problem'],
    [/\b(closed|hid|hidden|minimi[sz]ed|lost|disappeared|gone|missing) (the |my )?(room |chat )?(panel|chat|sidebar)\b|\b(bring|get) (it |the (panel|chat) )?back\b|\b(reopen|re-open|open (it )?again|show (it )?again)\b/g, 'hide panel stay reopen'],
    [/\b(red|yellow|green|small|little|tiny) (tag|label|badge|text|box)\b|\bon (the )?posters?\b/g, 'badge label poster'],
    [/\bwho can see (my )?(name|messages?|chat)\b|\bsee my name\b|\bis my name (visible|shown)\b/g, 'privacy data name'],
    // trouble
    [/\bblack screen\b|\bblank screen\b|\bwhite screen\b|\bscreen (goes|turns|is|stays) (black|blank|white)\b|\bnothing happens (when|after) (i )?(press|click|tap)\w* play\b/g, 'black screen play problem'],
    [/\bnothing (shows|appears|displays|loads|comes up on the (home ?)?page)\b|\b(home ?page|page|site|website|app) (is )?(empty|blank|white|bare)\b|\bno (movies|posters|images|pictures) (show|appear|load|display)\w*\b/g, 'empty blank load problem'],
    [/\bnot loading\b|\b(does not|will not|never|cannot) load\w*\b|\bstuck on loading\b|\bloading forever\b|\bkeeps? loading\b|\bwon't load\b/g, 'loading play problem'],
    [/\bout of sync\b|\bnot (in )?sync(ed)?\b|\bdesync\w*\b|\bdifferent time\b|\bnot at the same (time|place|point)\b|\bbehind\b|\bahead of\b/g, 'sync problem'],
    [/\bkeeps? (stopping|freezing|pausing|lagging|crashing|buffering|cutting)\b|\bfreez(e|es|ing)\b|\bfrozen\b|\blagg?(y|ing)\b|\bstutter\w*\b|\bchoppy\b|\bhang(s|ing)?\b/g, 'buffering freeze problem'],
    [/\b(loading forever|takes? forever|so slow|very slow|too slow|super slow|slow af|taking (so )?long)\b/g, 'slow problem'],
    [/\b(not working|does not work|will not work|broken|failed|fails|error|crash(es|ed|ing)?|glitch(es|y)?|bug(gy)?|issue|trouble|stuck)\b/g, '$& problem'],
    [/\b(no sound|no audio|cannot hear|can't hear|muted|silent|without sound)\b/g, 'sound missing problem'],
    // money, accounts, safety
    [/\b(do i (have|need) to pay|need to pay|how much|any cost|costs?|price|subscription|premium|paid|pay for|for free|free of charge)\b/g, 'free cost pay'],
    [/\b(sign ?up|register|log ?in|create (an )?account|make (an )?account|username|password)\b/g, 'account'],
    [/\b(clear(ed|ing)? (my )?(browser|cache|data|history|cookies)|delete(d)? (my )?(browser|history|data)|different (browser|device))\b/g, 'clear browser data'],
    // little words people use for the player
    [/\b(pause|unpause|resume|rewind|skip|fast forward|seek)\b/g, 'control host $&'],
    [/\bwho (controls|decides|is in charge|runs|owns)\b|\bcan (anyone|everyone|guests?|friends?) (pause|play|change|control|skip)\b/g, 'host control'],
    [/\b(hide|close|minimi[sz]e|collapse) (the |my )?(panel|chat|room panel)\b/g, 'hide panel stay'],
];

function canon(text) {
    let t = normalize(text).replace(/[?!.,;:()"]/g, ' ');
    t = t.split(' ').map(w => (Object.prototype.hasOwnProperty.call(SLANG, w) ? SLANG[w] : w)).join(' ');
    for (const [re, to] of CANON_RULES) t = t.replace(re, to);
    return t.replace(/\s+/g, ' ').trim();
}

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
    identity:  /\b(who|what) (are|r) (you|u)\b|\byour name\b|\bare you (an? )?(ai|bot|robot|human|real)\b/,
    abilities: /\bwhat (can|do) you (do|know)\b|\bhow (can|do) you help\b|^help( me)?$|\bwhat can i ask\b|\bwhat should i ask\b/,
    more:      /^(more|another( one)?|next( one)?|show (me )?more|keep going|again|something else|others?|different( ones?)?|what else|any others?|more please)\b/,
    newer:     /\b(newer|more recent|latest|brand new)\b/,
    older:     /\b(older|classics?|old school|vintage|retro)\b/,
    surprise:  /\b(surprise me|random|anything|you pick|you choose|pick for me|i can'?t decide|cannot decide|dealer'?s choice|bored)\b/,
    recommend: /\b(recommend|suggest|what should i watch|what to watch|something to watch|any ideas|got anything|what'?s good)\b/,
    trending:  /\b(trending|hot right now|buzzing|everyone('?s| is) watching|viral|what'?s hot|popular right now)\b/,
    popular:   /\b(popular|most watched|crowd favou?rites?|fan favou?rites?|blockbusters?)\b/,
    topRated:  /\b(top[- ]?rated|best|highest rated|critically acclaimed|award[- ]winning|must[- ]watch|greatest|finest)\b/,
    upcoming:  /\b(upcoming|coming soon|not out yet|next year|future releases?|soon to be released)\b/,
    nowPlaying:/\b(now playing|in cinemas?|in theaters?|in theatres?|just released|new releases?|recently released|out now|new (movies?|films?|shows?|series))\b/,
    tvWord:    /\b(tv|series|tv shows?|shows|episodes?|seasons?|sitcoms?|k-?dramas?|c-?dramas?|binge|miniseries)\b/,
    movieWord: /\b(movies?|films?|flicks?|cinema)\b/,
    similar:   /(?:movies?|films?|shows?|series|something|stuff|anything)?\s*(?:like|similar to|reminds? me of|in the (?:same )?vibe of|same vibe as|if i (?:liked|loved|enjoyed))\s+(.+)/i,
    details:   /(?:tell me (?:more )?about|info(?:rmation)? (?:on|about)|what(?:'s| is) (?!the best|good|trending|popular|new|hot)|who(?:'s| is) in|cast of|plot of|synopsis of|is there a movie called|rating of|how long is|runtime of|review of)\s+(.+)/i,
    find:      /^(?:(?:hey|hi|please|pls|can you|could you|would you|just|now|ok(?:ay)?)[ ,]+)*(?:find|search(?: for)?|look(?:ing)? for|look ?up|show me|where can i watch|i want to watch|let me watch|put on|play|open)\s+(.+)/i,
    person:    /(?:with|starring|featuring|stars?|actor|actress|directed by|director|films? by|movies? by)\s+([A-Z][\w'.-]+(?:\s+[A-Z][\w'.-]+){0,3})/,
    problem:   /\b(wrong|nothing (works|is working)|not right|acting up|not (loading|working|playing|opening|showing|responding)|(does|do|did|will|would|is|are|was|were) ?n'?o?t (work|load|play|open|show|start|run|respond)|keeps? (freezing|stopping|crashing|buffering|loading|lagging|pausing)|stuck|freez\w*|crash\w*|black screen|blank screen|no sound|cannot|can'?t|won'?t|never|broken|error|glitch\w*|failed|fails|slow|lag\w*|buffer\w*|out of sync|not in sync|disappear\w*|missing|gone|lost)\b/,
    question:  /^(how|what|whats|what's|why|where|when|who|which|can|could|do|does|did|is|are|will|would|should|am|may|any(one)? (way|idea)|is there)\b|\?$/,
    helpCue:   /\b(how (do|can|to|does|would)|how'?s|where (is|are|do|can)|can i|can you (help|show)|is there a way|what is|what'?s (a|an|the)|why (is|does|won'?t|can'?t|isn'?t|do)|not working|doesn'?t work|won'?t (play|load|work)|can'?t (play|load|find|watch|join|download|open|see)|stuck|error|problem|issue|broken|failed|fix|trouble|help with|explain|instructions?|steps?|guide|tutorial)\b/,
    platform:  /\b(auraen|sheppa|mngumi|remmy|damian pius|raymond k|founders?|co-?founders?|ceo|deepworks|auraen (platforms|studios)|download|stream(ing)?|watchlist|bookmark|s-?cinema|room radar|radar|watch party|watch together|invite|install|home ?screen|app\b|insights|share|trailer|subtitles?|captions?|quality|buffer(ing)?|lag|slow|account|sign ?(in|up)|log ?in|age|language badge|player|source|room|host|chat|streamnet|clare|site|website|server|capacity|notification|fullscreen|full screen)\b/,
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
    clarify: [
        "I want to get this right. Is it one of these?",
        "I'm not completely sure what you mean. Which of these is closest?",
        "Let me check I understood. Did you mean one of these?",
    ],
    helpBy: {
        what: ["Good question.", "Happy to explain.", "Here's the short version."],
        how:  ["Happy to help. Here's how:", "Sure, here's what to do:", "Here's how that works:"],
        fix:  ["Sorry about that. Here's what usually helps:", "Let's sort that out. Try this:", "That's annoying. This usually fixes it:"],
        faq:  ["Short answer:", "Good one.", "Here's the answer:"],
    },
    whatsWrong: [
        "Happy to help. What isn't working: the video, a download, an S-Cinema room, or the site itself?",
        "Sorry about that. Which part is giving you trouble?",
        "Let's fix it. What exactly is going wrong?",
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
    whatsWrongChips: ["The video won't play", 'Download not working', "Can't join an S-Cinema room", 'The site is slow'],
    afterHelp: ["What's trending?", 'How do I use S-Cinema?', 'Surprise me'],
    afterInfo: ['Movies like this', "What's trending?", 'Surprise me'],
    empty:     ["What's trending?", 'Top rated movies', 'Surprise me'],
};

module.exports = {
    pick, normalize, fill, humanList, timeOfDay, clip, firstSentence,
    GENRE_PATTERNS, GENRE_LABEL, MOODS, REGIONS, RX, R, say, greeting, SUGGESTIONS, canon,
};
