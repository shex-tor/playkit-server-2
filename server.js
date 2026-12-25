// =============================================================================
// server.js — STREAMNET Movie Download Server
// Complete system with real link extraction, validation, and caching
// Integrated with Netnaija and Fzmovies.net indexers
// =============================================================================

const express = require('express');
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const axiosRetry = require('axios-retry').default;
const cheerio = require('cheerio');
const crypto = require('crypto');
const NodeCache = require('node-cache');
const rateLimit = require('express-rate-limit');
const compression = require('compression');
const os = require('os');
const { URL } = require('url');
const http = require('http');
const { Server: SocketServer } = require('socket.io');

// ytdl-core handles YouTube video extraction — `npm install ytdl-core`
let ytdl;
try {
    ytdl = require('ytdl-core');
} catch {
    console.warn('⚠️  ytdl-core not installed — trailer downloads will use redirect fallback. Run: npm install ytdl-core');
}

const app = express();
const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0';

// =============================================================================
// ADVANCED CORS & SECURITY
// =============================================================================
app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Accept, X-Requested-With');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Disposition, X-Exact-Size, X-Movie-Title, X-Cache-Hit');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
});

app.use(compression());
app.use(express.json({ limit: '10mb' }));
app.use(express.static('public'));

// =============================================================================
// CONFIGURATION — API keys live here only, never in the frontend
// =============================================================================
const TMDB_KEY = process.env.TMDB_KEY || '480f73d92f9395eb2140f092c746b3bc';
const YT_KEY   = process.env.YT_KEY || 'AIzaSyB3YRLnHIsJyzcktFLBROO-UkfW5wKwD-Q';

const TMDB_BASE = 'https://api.themoviedb.org/3';
const YT_BASE   = 'https://www.googleapis.com/youtube/v3';

const USER_AGENTS = [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:109.0) Gecko/20100101 Firefox/121.0',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
];

const TEMP_DIR = path.join(os.tmpdir(), 'playkit-downloads');
const CACHE_DIR = path.join(__dirname, 'cache');
const LOG_DIR = path.join(__dirname, 'logs');

// Create directories
[TEMP_DIR, CACHE_DIR, LOG_DIR].forEach(dir => {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

// =============================================================================
// CACHE SYSTEM
// =============================================================================
const linkCache = new NodeCache({
    stdTTL: 86400, // 24 hours default TTL
    checkperiod: 3600,
    useClones: false
});

// Persistent cache file
const CACHE_FILE = path.join(CACHE_DIR, 'links-cache.json');

// Load cache from disk on startup
function loadCacheFromDisk() {
    try {
        if (fs.existsSync(CACHE_FILE)) {
            const data = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
            Object.entries(data).forEach(([key, value]) => {
                linkCache.set(key, value);
            });
            console.log(`✅ Loaded ${Object.keys(data).length} cached links`);
        }
    } catch (error) {
        console.error('Failed to load cache:', error.message);
    }
}

// Save cache to disk periodically
function saveCacheToDisk() {
    try {
        const keys = linkCache.keys();
        const cacheData = {};
        keys.forEach(key => {
            cacheData[key] = linkCache.get(key);
        });
        fs.writeFileSync(CACHE_FILE, JSON.stringify(cacheData, null, 2));
        console.log(`💾 Saved ${keys.length} links to disk cache`);
    } catch (error) {
        console.error('Failed to save cache:', error.message);
    }
}

// Save cache every 5 minutes
setInterval(saveCacheToDisk, 5 * 60 * 1000);
loadCacheFromDisk();

// =============================================================================
// LOGGING SYSTEM
// =============================================================================
function logError(context, error, metadata = {}) {
    const logEntry = {
        timestamp: new Date().toISOString(),
        context,
        error: error.message,
        stack: error.stack,
        metadata
    };
    
    const logFile = path.join(LOG_DIR, `error-${new Date().toISOString().split('T')[0]}.log`);
    try {
        fs.appendFileSync(logFile, JSON.stringify(logEntry) + '\n');
    } catch (e) {
        // Ignore logging errors
    }
    console.error(`❌ [${context}]`, error.message);
}

function logInfo(context, message, data = {}) {
    console.log(`📌 [${context}]`, message, Object.keys(data).length ? JSON.stringify(data) : '');
}

// =============================================================================
// AXIOS CONFIGURATION WITH RETRY
// =============================================================================
axiosRetry(axios, {
    retries: 3,
    retryDelay: axiosRetry.exponentialDelay,
    retryCondition: (error) => {
        return axiosRetry.isNetworkOrIdempotentRequestError(error) ||
               error.response?.status >= 500;
    }
});

// Create axios instances with different configurations
const axiosWithProxy = axios.create({
    timeout: 30000,
    maxRedirects: 5,
    validateStatus: status => status < 400,
    headers: {
        'User-Agent': USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)],
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        'Accept-Encoding': 'gzip, deflate, br',
        'DNT': '1',
        'Connection': 'keep-alive',
        'Upgrade-Insecure-Requests': '1'
    }
});

// =============================================================================
// NETNAIJA EXTRACTOR
// =============================================================================
class NetnaijaExtractor {
    constructor() {
        this.name = 'netnaija';
        this.baseUrl = 'https://www.netnaija.com';
        this.searchUrl = 'https://www.netnaija.com/search';
    }

    async extract(movieId, title, year) {
        try {
            const searchQuery = `${title} ${year || ''}`.trim();
            const searchResponse = await axiosWithProxy.get(this.searchUrl, {
                params: { q: searchQuery },
                headers: {
                    'Referer': this.baseUrl,
                    'Origin': this.baseUrl
                }
            });

            const $ = cheerio.load(searchResponse.data);
            const links = [];
            
            // Find movie links in search results
            $('.movie-item a, .film-item a, .post-item a, .content-item a, .movie-link a').each((i, el) => {
                const href = $(el).attr('href');
                const text = $(el).text().toLowerCase();
                if (href && (text.includes(title.toLowerCase()) || text.includes(year))) {
                    const fullUrl = href.startsWith('http') ? href : `${this.baseUrl}${href}`;
                    if (!links.some(l => l.url === fullUrl)) {
                        links.push({
                            url: fullUrl,
                            type: 'page',
                            source: 'netnaija'
                        });
                    }
                }
            });

            // Also try direct search
            if (links.length === 0) {
                const directUrl = `${this.baseUrl}/movies/${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
                try {
                    await axiosWithProxy.head(directUrl);
                    links.push({
                        url: directUrl,
                        type: 'page',
                        source: 'netnaija'
                    });
                } catch (e) {
                    // Not found, continue
                }
            }

            // Extract download links from each found page
            const downloadLinks = [];
            for (const link of links.slice(0, 3)) {
                try {
                    const pageLinks = await this.extractDownloadLinks(link.url);
                    downloadLinks.push(...pageLinks);
                } catch (error) {
                    logError('NETNAIJA_PAGE', error, { url: link.url });
                }
            }

            return {
                links: this.deduplicateLinks(downloadLinks),
                quality: this.getBestQuality(downloadLinks),
                source: 'netnaija'
            };

        } catch (error) {
            logError('NETNAIJA_SEARCH', error, { title, year });
            return { links: [], quality: 'unknown', source: 'netnaija' };
        }
    }

    async extractDownloadLinks(pageUrl) {
        try {
            const response = await axiosWithProxy.get(pageUrl, {
                headers: {
                    'Referer': this.baseUrl
                }
            });

            const $ = cheerio.load(response.data);
            const links = [];

            // Look for download links
            const downloadPatterns = [
                'a[href*="download"]',
                'a[href*="dl"]',
                'a[href*="file"]',
                'a[href*="get"]',
                'a[href*="media"]',
                '.download-btn a',
                '.download-link a',
                '.download a',
                '.dl-btn a',
                'a.download',
                'a.btn-download'
            ];

            downloadPatterns.forEach(pattern => {
                $(pattern).each((i, el) => {
                    const href = $(el).attr('href');
                    const text = $(el).text().toLowerCase();
                    
                    if (href && (href.includes('http') || href.startsWith('/'))) {
                        let fullUrl = href;
                        if (href.startsWith('/')) {
                            fullUrl = `${this.baseUrl}${href}`;
                        }
                        
                        // Filter for video files or download links
                        if (fullUrl.match(/\.(mp4|mkv|avi|mov|webm|m3u8)/i) || 
                            text.includes('download') || 
                            text.includes('mp4') ||
                            text.includes('video')) {
                            
                            const quality = this.detectQuality(fullUrl);
                            links.push({
                                url: fullUrl,
                                quality: quality,
                                type: fullUrl.match(/\.(m3u8)/i) ? 'hls' : 'mp4',
                                source: 'netnaija',
                                filename: path.basename(fullUrl).split('?')[0]
                            });
                        }
                    }
                });
            });

            // Look for direct video links in source
            $('source, video[src]').each((i, el) => {
                const src = $(el).attr('src') || $(el).parent().attr('src');
                if (src && src.includes('http')) {
                    const quality = this.detectQuality(src);
                    links.push({
                        url: src,
                        quality: quality,
                        type: 'mp4',
                        source: 'netnaija',
                        filename: path.basename(src).split('?')[0]
                    });
                }
            });

            // Extract from scripts
            const scripts = $('script').map((i, el) => $(el).html()).get();
            scripts.forEach(script => {
                if (script) {
                    const videoMatches = script.match(/https?:\/\/[^"'\s]+\.(mp4|mkv|avi|mov)[^"'\s]*/gi);
                    if (videoMatches) {
                        videoMatches.forEach(url => {
                            const quality = this.detectQuality(url);
                            links.push({
                                url: url,
                                quality: quality,
                                type: 'mp4',
                                source: 'netnaija',
                                filename: path.basename(url).split('?')[0]
                            });
                        });
                    }
                }
            });

            return this.deduplicateLinks(links);
        } catch (error) {
            throw new Error(`Failed to extract from ${pageUrl}: ${error.message}`);
        }
    }

    detectQuality(url) {
        const urlLower = url.toLowerCase();
        if (urlLower.includes('1080') || urlLower.includes('1080p')) return '1080p';
        if (urlLower.includes('720') || urlLower.includes('720p')) return '720p';
        if (urlLower.includes('480') || urlLower.includes('480p')) return '480p';
        if (urlLower.includes('360') || urlLower.includes('360p')) return '360p';
        return 'auto';
    }

    deduplicateLinks(links) {
        const seen = new Set();
        return links.filter(link => {
            const key = link.url.split('?')[0];
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    }

    getBestQuality(links) {
        const qualityOrder = ['1080p', '720p', '480p', '360p', 'auto'];
        for (const q of qualityOrder) {
            if (links.some(l => l.quality === q)) return q;
        }
        return 'auto';
    }
}

// =============================================================================
// FZMOVIES EXTRACTOR
// =============================================================================
class FzmoviesExtractor {
    constructor() {
        this.name = 'fzmovies';
        this.baseUrl = 'https://www.fzmovies.net';
        this.searchUrl = 'https://www.fzmovies.net/search';
    }

    async extract(movieId, title, year) {
        try {
            const searchQuery = `${title} ${year || ''}`.trim();
            const searchResponse = await axiosWithProxy.get(this.searchUrl, {
                params: { q: searchQuery },
                headers: {
                    'Referer': this.baseUrl,
                    'Origin': this.baseUrl
                }
            });

            const $ = cheerio.load(searchResponse.data);
            const links = [];

            // Find movie links in search results
            $('.movie-item a, .film-item a, .video-item a, .post-item a, .entry-title a').each((i, el) => {
                const href = $(el).attr('href');
                const text = $(el).text().toLowerCase();
                if (href && (text.includes(title.toLowerCase()) || text.includes(year))) {
                    const fullUrl = href.startsWith('http') ? href : `${this.baseUrl}${href}`;
                    if (!links.some(l => l.url === fullUrl)) {
                        links.push({
                            url: fullUrl,
                            type: 'page',
                            source: 'fzmovies'
                        });
                    }
                }
            });

            // Also try direct category browsing
            if (links.length === 0) {
                const categoryUrls = [
                    `${this.baseUrl}/category/movies`,
                    `${this.baseUrl}/category/movie`,
                    `${this.baseUrl}/movies`
                ];

                for (const catUrl of categoryUrls) {
                    try {
                        const catResponse = await axiosWithProxy.get(catUrl);
                        const cat$ = cheerio.load(catResponse.data);
                        cat$('a').each((i, el) => {
                            const href = $(el).attr('href');
                            const text = $(el).text().toLowerCase();
                            if (href && (text.includes(title.toLowerCase()) || text.includes(year))) {
                                const fullUrl = href.startsWith('http') ? href : `${this.baseUrl}${href}`;
                                if (!links.some(l => l.url === fullUrl)) {
                                    links.push({
                                        url: fullUrl,
                                        type: 'page',
                                        source: 'fzmovies'
                                    });
                                }
                            }
                        });
                    } catch (e) {
                        continue;
                    }
                }
            }

            // Extract download links from each found page
            const downloadLinks = [];
            for (const link of links.slice(0, 3)) {
                try {
                    const pageLinks = await this.extractDownloadLinks(link.url);
                    downloadLinks.push(...pageLinks);
                } catch (error) {
                    logError('FZMOVIES_PAGE', error, { url: link.url });
                }
            }

            return {
                links: this.deduplicateLinks(downloadLinks),
                quality: this.getBestQuality(downloadLinks),
                source: 'fzmovies'
            };

        } catch (error) {
            logError('FZMOVIES_SEARCH', error, { title, year });
            return { links: [], quality: 'unknown', source: 'fzmovies' };
        }
    }

    async extractDownloadLinks(pageUrl) {
        try {
            const response = await axiosWithProxy.get(pageUrl, {
                headers: {
                    'Referer': this.baseUrl
                }
            });

            const $ = cheerio.load(response.data);
            const links = [];

            // Fzmovies specific download patterns
            const downloadPatterns = [
                'a[href*="download"]',
                'a[href*="dl"]',
                'a[href*="file"]',
                'a[href*="get"]',
                'a[href*="media"]',
                'a[href*="movie"]',
                '.download-btn a',
                '.download-link a',
                '.download a',
                '.dl-btn a',
                'a.download',
                'a.btn-download',
                'a[href*=".mp4"]',
                'a[href*=".mkv"]'
            ];

            downloadPatterns.forEach(pattern => {
                $(pattern).each((i, el) => {
                    const href = $(el).attr('href');
                    const text = $(el).text().toLowerCase();
                    
                    if (href && (href.includes('http') || href.startsWith('/'))) {
                        let fullUrl = href;
                        if (href.startsWith('/')) {
                            fullUrl = `${this.baseUrl}${href}`;
                        }
                        
                        if (fullUrl.match(/\.(mp4|mkv|avi|mov|webm|m3u8)/i) || 
                            text.includes('download') || 
                            text.includes('mp4') ||
                            text.includes('video')) {
                            
                            const quality = this.detectQuality(fullUrl);
                            links.push({
                                url: fullUrl,
                                quality: quality,
                                type: fullUrl.match(/\.(m3u8)/i) ? 'hls' : 'mp4',
                                source: 'fzmovies',
                                filename: path.basename(fullUrl).split('?')[0]
                            });
                        }
                    }
                });
            });

            // Look for direct video links
            $('video source, video[src]').each((i, el) => {
                const src = $(el).attr('src') || $(el).parent().attr('src');
                if (src && src.includes('http')) {
                    const quality = this.detectQuality(src);
                    links.push({
                        url: src,
                        quality: quality,
                        type: 'mp4',
                        source: 'fzmovies',
                        filename: path.basename(src).split('?')[0]
                    });
                }
            });

            // Extract from scripts
            const scripts = $('script').map((i, el) => $(el).html()).get();
            scripts.forEach(script => {
                if (script) {
                    const videoMatches = script.match(/https?:\/\/[^"'\s]+\.(mp4|mkv|avi|mov)[^"'\s]*/gi);
                    if (videoMatches) {
                        videoMatches.forEach(url => {
                            const quality = this.detectQuality(url);
                            links.push({
                                url: url,
                                quality: quality,
                                type: 'mp4',
                                source: 'fzmovies',
                                filename: path.basename(url).split('?')[0]
                            });
                        });
                    }
                }
            });

            return this.deduplicateLinks(links);
        } catch (error) {
            throw new Error(`Failed to extract from ${pageUrl}: ${error.message}`);
        }
    }

    detectQuality(url) {
        const urlLower = url.toLowerCase();
        if (urlLower.includes('1080') || urlLower.includes('1080p')) return '1080p';
        if (urlLower.includes('720') || urlLower.includes('720p')) return '720p';
        if (urlLower.includes('480') || urlLower.includes('480p')) return '480p';
        if (urlLower.includes('360') || urlLower.includes('360p')) return '360p';
        return 'auto';
    }

    deduplicateLinks(links) {
        const seen = new Set();
        return links.filter(link => {
            const key = link.url.split('?')[0];
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    }

    getBestQuality(links) {
        const qualityOrder = ['1080p', '720p', '480p', '360p', 'auto'];
        for (const q of qualityOrder) {
            if (links.some(l => l.quality === q)) return q;
        }
        return 'auto';
    }
}

// =============================================================================
// LINK EXTRACTORS FOR DIFFERENT SOURCES (Legacy/Backup)
// =============================================================================

class VidsrcExtractor {
    constructor() {
        this.name = 'vidsrc';
    }

    async extract(movieId, title, year) {
        const embedUrl = `https://vidsrc.to/embed/movie/${movieId}`;
        
        try {
            const response = await axiosWithProxy.get(embedUrl);
            const $ = cheerio.load(response.data);
            
            const links = [];
            
            // Extract video sources from various locations
            $('source').each((i, el) => {
                const src = $(el).attr('src');
                const type = $(el).attr('type');
                if (src && src.includes('.mp4')) {
                    links.push({
                        url: src,
                        quality: this.detectQuality(src),
                        type: 'mp4',
                        source: 'vidsrc'
                    });
                }
            });

            // Look for iframe sources
            $('iframe').each((i, el) => {
                const src = $(el).attr('src');
                if (src && (src.includes('embed') || src.includes('play'))) {
                    links.push({
                        url: src,
                        type: 'embed',
                        source: 'vidsrc'
                    });
                }
            });

            // Extract from data attributes
            $('[data-src], [data-url], [data-video]').each((i, el) => {
                const dataSrc = $(el).attr('data-src') || $(el).attr('data-url') || $(el).attr('data-video');
                if (dataSrc && dataSrc.includes('http')) {
                    links.push({
                        url: dataSrc,
                        quality: this.detectQuality(dataSrc),
                        type: 'mp4',
                        source: 'vidsrc'
                    });
                }
            });

            return {
                links: this.deduplicateLinks(links),
                quality: this.getBestQuality(links),
                source: 'vidsrc'
            };
        } catch (error) {
            throw new Error(`Vidsrc extraction failed: ${error.message}`);
        }
    }

    detectQuality(url) {
        const urlLower = url.toLowerCase();
        if (urlLower.includes('1080') || urlLower.includes('1080p')) return '1080p';
        if (urlLower.includes('720') || urlLower.includes('720p')) return '720p';
        if (urlLower.includes('480') || urlLower.includes('480p')) return '480p';
        if (urlLower.includes('360') || urlLower.includes('360p')) return '360p';
        return 'unknown';
    }

    deduplicateLinks(links) {
        const seen = new Set();
        return links.filter(link => {
            const key = link.url.split('?')[0];
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    }

    getBestQuality(links) {
        const qualityOrder = ['1080p', '720p', '480p', '360p', 'unknown'];
        for (const q of qualityOrder) {
            if (links.some(l => l.quality === q)) return q;
        }
        return 'unknown';
    }
}

// =============================================================================
// MAIN LINK EXTRACTOR
// =============================================================================

class LinkExtractor {
    constructor() {
        this.sources = [
            new NetnaijaExtractor(),
            new FzmoviesExtractor(),
            new VidsrcExtractor()
        ];
    }

    async extractLinks(movieId, title, year) {
        const cacheKey = `movie_${movieId}_${year}`;
        const cached = linkCache.get(cacheKey);
        
        if (cached) {
            logInfo('CACHE', `Cache hit for ${title}`, { movieId });
            return { ...cached, cached: true };
        }

        logInfo('EXTRACT', `Extracting links for ${title} (${year})`);
        
        const results = [];
        const errors = [];

        // Try each source in parallel with timeout
        const extractPromises = this.sources.map(async (source) => {
            try {
                const timeoutPromise = new Promise((_, reject) => {
                    setTimeout(() => reject(new Error('Source timeout')), 20000);
                });

                const sourcePromise = source.extract(movieId, title, year);
                const result = await Promise.race([sourcePromise, timeoutPromise]);
                
                if (result && result.links && result.links.length > 0) {
                    results.push({
                        source: source.name,
                        ...result
                    });
                }
            } catch (error) {
                errors.push({ source: source.name, error: error.message });
                logError('EXTRACTOR', error, { source: source.name, movieId });
            }
        });

        await Promise.allSettled(extractPromises);

        if (results.length === 0) {
            logError('EXTRACT', new Error('No links found'), { movieId, title, errors });
            return { error: 'No working links found', errors };
        }

        // Validate and clean links
        const validatedLinks = await this.validateLinks(results);
        
        const output = {
            movieId,
            title,
            year,
            timestamp: Date.now(),
            sources: validatedLinks,
            primary: validatedLinks[0]?.links[0] || null
        };

        // Cache the results
        linkCache.set(cacheKey, output);
        
        return output;
    }

    async validateLinks(results) {
        const validated = [];
        
        for (const sourceResult of results) {
            const validLinks = [];
            
            for (const link of sourceResult.links) {
                try {
                    const isValid = await this.checkLink(link.url);
                    if (isValid.valid) {
                        validLinks.push({
                            ...link,
                            validated: true,
                            checkedAt: Date.now(),
                            size: isValid.size,
                            contentType: isValid.contentType
                        });
                    }
                } catch (error) {
                    logError('VALIDATE', error, { url: link.url });
                }
                
                // Small delay to avoid rate limiting
                await new Promise(r => setTimeout(r, 500));
            }
            
            if (validLinks.length > 0) {
                validated.push({
                    source: sourceResult.source,
                    links: validLinks
                });
            }
        }
        
        return validated;
    }

    async checkLink(url) {
        try {
            const response = await axios.head(url, {
                timeout: 10000,
                maxRedirects: 5,
                headers: {
                    'User-Agent': USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)]
                }
            });
            
            const contentType = response.headers['content-type'] || '';
            const contentLength = response.headers['content-length'];
            
            // Check if it's a video file
            const isValid = contentType.includes('video/') || 
                           url.match(/\.(mp4|mkv|avi|mov|webm)$/i) ||
                           (contentLength && parseInt(contentLength) > 1024 * 1024); // > 1MB
            
            return {
                valid: isValid,
                contentType,
                size: contentLength ? parseInt(contentLength) : null,
                status: response.status
            };
        } catch (error) {
            if (error.response?.status === 302 || error.response?.status === 301) {
                // Follow redirect
                return this.checkLink(error.response.headers.location);
            }
            return { valid: false, error: error.message };
        }
    }
}

// =============================================================================
// TITLE MATCHING & SCORING SYSTEM
// =============================================================================
class TitleMatcher {
    constructor() {
        this.minScore = 0.5; // Reduced threshold for better matching
    }

    calculateSimilarity(title1, title2) {
        const normalize = (str) => str.toLowerCase()
            .replace(/[^\w\s]/g, '').replace(/\s+/g, ' ').trim();

        const a = normalize(title1);
        const b = normalize(title2);

        if (a === b) return 1.0;
        if (a.includes(b) || b.includes(a)) {
            const longer = a.length > b.length ? a : b;
            const shorter = a.length > b.length ? b : a;
            return shorter.length / longer.length;
        }

        const distance = this.levenshteinDistance(a, b);
        const maxLength = Math.max(a.length, b.length);
        return 1 - (distance / maxLength);
    }

    levenshteinDistance(a, b) {
        const matrix = [];
        for (let i = 0; i <= b.length; i++) matrix[i] = [i];
        for (let j = 0; j <= a.length; j++) matrix[0][j] = j;

        for (let i = 1; i <= b.length; i++) {
            for (let j = 1; j <= a.length; j++) {
                if (b.charAt(i - 1) === a.charAt(j - 1)) {
                    matrix[i][j] = matrix[i - 1][j - 1];
                } else {
                    matrix[i][j] = Math.min(
                        matrix[i - 1][j - 1] + 1,
                        matrix[i][j - 1] + 1,
                        matrix[i - 1][j] + 1
                    );
                }
            }
        }
        return matrix[b.length][a.length];
    }

    scoreMatch(sourceTitle, targetTitle, sourceYear, targetYear) {
        let score = this.calculateSimilarity(sourceTitle, targetTitle);
        if (sourceYear && targetYear && Math.abs(sourceYear - targetYear) <= 1) score += 0.15;
        if (sourceYear && targetYear && Math.abs(sourceYear - targetYear) > 2) score -= 0.3;
        return Math.min(1, Math.max(0, score));
    }

    isMatch(sourceTitle, sourceYear, targetTitle, targetYear) {
        return this.scoreMatch(sourceTitle, targetTitle, sourceYear, targetYear) >= this.minScore;
    }
}

// =============================================================================
// DOWNLOAD MANAGER
// =============================================================================
class DownloadManager {
    constructor() {
        this.extractor = new LinkExtractor();
        this.matcher = new TitleMatcher();
        this.activeDownloads = new Map();
    }

    async getDownloadLinks(movieId, title, year) {
        try {
            // Try to get TMDB info first
            let movieTitle = title;
            let movieYear = year;
            
            try {
                const tmdbResponse = await axios.get(
                    `${TMDB_BASE}/movie/${movieId}?api_key=${TMDB_KEY}`
                );
                const movie = tmdbResponse.data;
                movieTitle = movie.title;
                movieYear = new Date(movie.release_date).getFullYear();
            } catch (e) {
                // Use provided title/year if TMDB fails
                logInfo('DOWNLOAD_MANAGER', 'Using provided title/year', { title, year });
            }

            const cacheKey = `links_${movieId}`;
            const cached = linkCache.get(cacheKey);
            if (cached) {
                const age = Date.now() - cached.timestamp;
                if (age < 12 * 60 * 60 * 1000) {
                    logInfo('CACHE', `Returning cached links for ${movieTitle}`);
                    return { ...cached, cached: true, cacheAge: Math.floor(age / 1000 / 60) + ' minutes' };
                }
            }

            const links = await this.extractor.extractLinks(movieId, movieTitle, movieYear);
            if (links.error) throw new Error(links.error);

            const processed = this.processLinks(links, movieTitle, movieYear);
            linkCache.set(cacheKey, { ...processed, timestamp: Date.now() });
            return processed;

        } catch (error) {
            logError('DOWNLOAD_MANAGER', error, { movieId, title });
            throw error;
        }
    }

    processLinks(links, targetTitle, targetYear) {
        const processed = {
            movieId: links.movieId,
            title: targetTitle,
            year: targetYear,
            timestamp: Date.now(),
            sources: []
        };

        for (const source of links.sources) {
            const sourceLinks = source.links.map(link => ({
                ...link,
                quality: this.normalizeQuality(link.quality),
                verified: link.validated || false
            }));
            sourceLinks.sort((a, b) => this.qualityRank(b.quality) - this.qualityRank(a.quality));
            processed.sources.push({
                source: source.source,
                links: sourceLinks,
                bestQuality: sourceLinks[0]?.quality || 'unknown'
            });
        }

        processed.sources.sort((a, b) =>
            this.qualityRank(b.bestQuality) - this.qualityRank(a.bestQuality)
        );
        processed.qualityOptions = this.generateQualityOptions(processed.sources);
        return processed;
    }

    normalizeQuality(quality) {
        if (!quality || quality === 'auto' || quality === 'unknown') return '720p';
        quality = quality.toString().toLowerCase();
        if (quality.includes('1080')) return '1080p';
        if (quality.includes('720'))  return '720p';
        if (quality.includes('480'))  return '480p';
        if (quality.includes('360'))  return '360p';
        return '720p';
    }

    qualityRank(quality) {
        const ranks = { '1080p': 5, '720p': 4, '480p': 3, '360p': 2, 'unknown': 1 };
        return ranks[quality] || 1;
    }

    generateQualityOptions(sources) {
        const options = {};
        for (const source of sources) {
            for (const link of source.links) {
                if (!options[link.quality]) options[link.quality] = [];
                options[link.quality].push({ 
                    source: source.source, 
                    url: link.url, 
                    type: link.type,
                    filename: link.filename || null
                });
            }
        }
        const sorted = {};
        for (const q of ['1080p', '720p', '480p', '360p']) {
            if (options[q]) sorted[q] = options[q];
        }
        return sorted;
    }

    async initiateDownload(movieId, quality, title) {
        try {
            const links = await this.getDownloadLinks(movieId, title, null);
            
            // Try the requested quality first
            if (links.qualityOptions && links.qualityOptions[quality]) {
                for (const source of links.qualityOptions[quality]) {
                    try {
                        const response = await axios.head(source.url, {
                            timeout: 10000, 
                            maxRedirects: 5,
                            validateStatus: status => status < 400
                        });
                        if (response.status === 200 || response.status === 302 || response.status === 301) {
                            return {
                                url: source.url,
                                size: response.headers['content-length'] ? parseInt(response.headers['content-length']) : null,
                                type: source.type || 'mp4',
                                quality,
                                source: source.source,
                                filename: source.filename || `${title.replace(/[^a-z0-9]/gi, '_')}_${quality}.mp4`
                            };
                        }
                    } catch (e) {
                        continue;
                    }
                }
            }

            // Fallback: try any quality
            const qualities = ['1080p', '720p', '480p', '360p'];
            for (const q of qualities) {
                if (links.qualityOptions && links.qualityOptions[q]) {
                    for (const source of links.qualityOptions[q]) {
                        try {
                            const response = await axios.head(source.url, {
                                timeout: 10000, 
                                maxRedirects: 5,
                                validateStatus: status => status < 400
                            });
                            if (response.status === 200 || response.status === 302 || response.status === 301) {
                                return {
                                    url: source.url,
                                    size: response.headers['content-length'] ? parseInt(response.headers['content-length']) : null,
                                    type: source.type || 'mp4',
                                    quality: q,
                                    source: source.source,
                                    filename: source.filename || `${title.replace(/[^a-z0-9]/gi, '_')}_${q}.mp4`
                                };
                            }
                        } catch (e) {
                            continue;
                        }
                    }
                }
            }

            throw new Error('No working download sources found');
        } catch (error) {
            logError('DOWNLOAD_INIT', error, { movieId, quality });
            throw error;
        }
    }
}

// =============================================================================
// INITIALIZE MANAGERS
// =============================================================================
const downloadManager = new DownloadManager();
const extractor = new LinkExtractor();

// =============================================================================
// API ENDPOINTS
// =============================================================================

// Health check
app.get('/api/health', (req, res) => {
    res.json({ 
        status: 'ok', 
        timestamp: Date.now(), 
        uptime: process.uptime(), 
        cacheSize: linkCache.keys().length,
        sources: ['netnaija', 'fzmovies', 'vidsrc']
    });
});

// TMDB Proxy
app.get('/api/tmdb/*', async (req, res) => {
    try {
        const tmdbPath = req.params[0];
        const query    = { ...req.query, api_key: TMDB_KEY };
        const qs       = new URLSearchParams(query).toString();
        const url      = `${TMDB_BASE}/${tmdbPath}?${qs}`;

        const response = await axios.get(url, { timeout: 10000 });
        res.json(response.data);
    } catch (error) {
        logError('TMDB_PROXY', error);
        res.status(error.response?.status || 500).json({ error: error.message });
    }
});

// Clare.ai: the StreamNet assistant (clare-*.js sit next to this file).
// It reads movie data through the same TMDB access as the proxy above, so no key leaves the server.
// Wrapped in try/catch: if the files are missing, the rest of the server runs exactly as before.
try {
    require('./clare-index').mount(app, {
        tmdb: async (tmdbPath, params = {}) => {
            const response = await axios.get(`${TMDB_BASE}/${tmdbPath}`, { params: { ...params, api_key: TMDB_KEY }, timeout: 10000 });
            return response.data;
        },
        log: (...args) => console.log('[CLARE]', ...args),
    });
} catch (error) {
    console.warn('⚠️  Clare.ai not loaded:', error.message);
}

// YouTube Proxy
app.get('/api/youtube/*', async (req, res, next) => {
    if (req.params[0] === 'download') return next(); // the trailer download route is below
    try {
        const ytPath = req.params[0];
        const query  = { ...req.query, key: YT_KEY };
        const qs     = new URLSearchParams(query).toString();
        const url    = `${YT_BASE}/${ytPath}?${qs}`;

        const response = await axios.get(url, { timeout: 10000 });
        res.json(response.data);
    } catch (error) {
        logError('YT_PROXY', error);
        res.status(error.response?.status || 500).json({ error: error.message });
    }
});

// =============================================================================
// YOUTUBE TRAILER DOWNLOAD
// Streams the highest-quality mp4 directly to the browser when ytdl-core is
// available, or falls back to a cobalt.tools redirect (no server dependency).
// =============================================================================
app.get('/api/youtube/download', async (req, res) => {
    const { videoId } = req.query;
    if (!videoId || !/^[\w-]{11}$/.test(videoId)) {
        return res.status(400).json({ error: 'Invalid or missing videoId' });
    }

    const ytUrl = `https://www.youtube.com/watch?v=${videoId}`;

    // --- Path A: ytdl-core is installed → stream the file directly ----------
    if (ytdl) {
        try {
            const info = await ytdl.getInfo(ytUrl);
            const title = info.videoDetails.title.replace(/[^\w\s-]/g, '').trim() || `trailer_${videoId}`;

            // Pick the best mp4 format that has both video + audio
            const format = ytdl.chooseFormat(info.formats, {
                quality: 'highestvideo',
                filter: f => f.container === 'mp4' && f.hasVideo && f.hasAudio
            }) || ytdl.chooseFormat(info.formats, { quality: 'highest', filter: 'audioandvideo' });

            if (!format) throw new Error('No suitable mp4 format found');

            const safeTitle = encodeURIComponent(`${title}.mp4`);
            res.setHeader('Content-Type', 'video/mp4');
            res.setHeader('Content-Disposition', `attachment; filename="${safeTitle}"`);
            if (format.contentLength) {
                res.setHeader('Content-Length', format.contentLength);
            }

            logInfo('YT_DOWNLOAD', `Streaming: ${title}`, { videoId, quality: format.qualityLabel });
            ytdl(ytUrl, { format }).pipe(res);
            return;
        } catch (err) {
            logError('YT_DOWNLOAD', err, { videoId });
            // Fall through to redirect
        }
    }

    // --- Path B: no ytdl-core or extraction failed → redirect to cobalt.tools
    // cobalt.tools is an open-source, privacy-respecting download tool that the
    // user controls in their own browser — no API key, no ads, always up to date.
    const cobaltUrl = `https://cobalt.tools/#${encodeURIComponent(ytUrl)}`;
    res.json({
        redirect: true,
        url: cobaltUrl,
        message: 'Open this link to download the trailer'
    });
});

// Movie download search — returns a search URL on a reliable public index.
// We don't scrape or host anything; we point the user to the right search.
app.get('/api/movie/download-search', async (req, res) => {
    const { title, year, quality } = req.query;
    if (!title) return res.status(400).json({ error: 'Missing title' });

    const q = encodeURIComponent(`${title} ${year || ''} ${quality || ''}`.trim());
    res.json({
        sources: [
            { label: 'YTS (HD movies)', url: `https://yts.mx/browse-movies/${encodeURIComponent(title)}/all/${quality || 'all'}/0/latest` },
            { label: '1337x Search',    url: `https://1337x.to/search/${q}/1/` },
            { label: 'RARBG Mirror',    url: `https://rargb.to/search/?search=${q}` }
        ]
    });
});

// Get movie details
app.get('/api/movie/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const [movieRes, videosRes] = await Promise.all([
            axios.get(`${TMDB_BASE}/movie/${id}?api_key=${TMDB_KEY}`),
            axios.get(`${TMDB_BASE}/movie/${id}/videos?api_key=${TMDB_KEY}`)
        ]);

        const movie = movieRes.data;
        const trailer = videosRes.data.results.find(v => v.type === 'Trailer' && v.site === 'YouTube');
        res.json({ ...movie, trailerKey: trailer?.key || null });
    } catch (error) {
        logError('API_MOVIE', error);
        res.status(500).json({ error: error.message });
    }
});

// Media Metadata
app.get('/api/media/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const type = req.query.type === 'tv' ? 'tv' : 'movie';

        const [detailsRes, videosRes] = await Promise.all([
            axios.get(`${TMDB_BASE}/${type}/${id}?api_key=${TMDB_KEY}`),
            axios.get(`${TMDB_BASE}/${type}/${id}/videos?api_key=${TMDB_KEY}`)
        ]);

        const d = detailsRes.data;
        const title = d.title || d.name || 'Unknown';
        const releaseDate = d.release_date || d.first_air_date || null;
        const year = releaseDate ? new Date(releaseDate).getFullYear() : null;

        const vids = videosRes.data.results || [];
        const trailer = vids.find(v => v.site === 'YouTube' && v.type === 'Trailer' && v.official) ||
                        vids.find(v => v.site === 'YouTube' && v.type === 'Trailer') ||
                        vids.find(v => v.site === 'YouTube' && v.type === 'Teaser') ||
                        null;

        res.json({
            id: d.id,
            type,
            title,
            year,
            overview: d.overview || '',
            poster: d.poster_path ? `https://image.tmdb.org/t/p/w500${d.poster_path}` : null,
            backdrop: d.backdrop_path ? `https://image.tmdb.org/t/p/w1280${d.backdrop_path}` : null,
            rating: d.vote_average ?? null,
            genres: (d.genres || []).map(g => g.name),
            runtime: d.runtime ?? null,
            trailer: trailer ? {
                key: trailer.key,
                name: trailer.name,
                embedUrl: `https://www.youtube.com/embed/${trailer.key}`,
                watchUrl: `https://www.youtube.com/watch?v=${trailer.key}`
            } : null
        });
    } catch (error) {
        logError('API_MEDIA', error);
        res.status(error.response?.status || 500).json({ error: 'Failed to fetch media metadata' });
    }
});

// Get download options
app.get('/api/download/options/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { title, year } = req.query;
        
        if (!title) {
            return res.status(400).json({ error: 'Missing title parameter' });
        }

        const links = await downloadManager.getDownloadLinks(id, title, year);

        const qualityOptions = Object.entries(links.qualityOptions || {}).map(([quality, sources]) => {
            const runtime = 120; // Default runtime
            const sizePerMin = quality === '1080p' ? 25 : quality === '720p' ? 12 : quality === '480p' ? 8 : 5;
            const sizeMB = Math.round(runtime * sizePerMin);
            return {
                quality,
                label: `${quality} - H.264`,
                size: sizeMB,
                sizeText: sizeMB >= 1024 ? `${(sizeMB/1024).toFixed(2)} GB` : `${sizeMB} MB`,
                sources: sources.map(s => ({
                    url: s.url,
                    source: s.source,
                    type: s.type || 'mp4',
                    filename: s.filename || null
                })),
                available: true
            };
        });

        res.json({
            movie: {
                id: links.movieId || id,
                title: links.title || title,
                year: links.year || year,
                runtime: 120
            },
            options: qualityOptions,
            cached: links.cached || false,
            timestamp: links.timestamp,
            sources: links.sources ? links.sources.map(s => s.source) : []
        });
    } catch (error) {
        logError('API_DOWNLOAD_OPTIONS', error);
        res.status(500).json({ 
            error: 'Failed to fetch download options', 
            details: error.message 
        });
    }
});

// Initiate download
app.get('/api/download', async (req, res) => {
    try {
        const { movieId, quality, title } = req.query;
        if (!movieId || !quality || !title) {
            return res.status(400).json({ error: 'Missing required parameters: movieId, quality, title' });
        }

        const downloadInfo = await downloadManager.initiateDownload(movieId, quality, title);
        if (!downloadInfo || !downloadInfo.url) {
            return res.status(404).json({ error: 'No working download link found for this quality' });
        }

        // Set response headers
        res.setHeader('X-Download-URL', downloadInfo.url);
        res.setHeader('X-Download-Size', downloadInfo.size || 'unknown');
        res.setHeader('X-Download-Source', downloadInfo.source);
        res.setHeader('X-Download-Quality', downloadInfo.quality);
        res.setHeader('X-Download-Filename', downloadInfo.filename || '');

        res.json({
            success: true,
            url: downloadInfo.url,
            size: downloadInfo.size,
            quality: downloadInfo.quality,
            source: downloadInfo.source,
            filename: downloadInfo.filename || `${title.replace(/[^a-z0-9]/gi, '_')}_${quality}.mp4`
        });
    } catch (error) {
        logError('API_DOWNLOAD', error);
        res.status(500).json({ 
            error: 'Download initiation failed', 
            details: error.message 
        });
    }
});

// Proxy download (for CORS issues)
app.get('/api/download/proxy', async (req, res) => {
    try {
        const { url } = req.query;
        if (!url) return res.status(400).json({ error: 'Missing URL parameter' });

        const decodedUrl = decodeURIComponent(url);
        
        // Validate URL
        try {
            new URL(decodedUrl);
        } catch (e) {
            return res.status(400).json({ error: 'Invalid URL' });
        }

        const response = await axios({
            method: 'GET',
            url: decodedUrl,
            responseType: 'stream',
            timeout: 30000,
            maxRedirects: 5,
            headers: {
                'User-Agent': USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)],
                'Referer': 'https://www.google.com/'
            }
        });

        // Forward relevant headers
        Object.entries(response.headers).forEach(([key, value]) => {
            if (key.toLowerCase().startsWith('content-')) {
                res.setHeader(key, value);
            }
        });
        res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Content-Length');

        // Pipe the response
        response.data.pipe(res);
        response.data.on('end', () => logInfo('PROXY', 'Download completed'));
        response.data.on('error', (error) => {
            logError('PROXY_STREAM', error);
            if (!res.headersSent) {
                res.status(500).json({ error: 'Stream error' });
            }
        });
    } catch (error) {
        logError('PROXY_DOWNLOAD', error);
        if (!res.headersSent) {
            res.status(500).json({ error: 'Proxy download failed', details: error.message });
        }
    }
});

// Cache status
app.get('/api/cache/status', (req, res) => {
    res.json({
        totalEntries: linkCache.keys().length,
        keys: linkCache.keys().slice(0, 20),
        memory: process.memoryUsage(),
        uptime: process.uptime()
    });
});

// Clear cache
app.post('/api/cache/clear', (req, res) => {
    linkCache.flushAll();
    saveCacheToDisk();
    res.json({ success: true, message: 'Cache cleared' });
});

// =============================================================================
// BACKGROUND TASKS
// =============================================================================
async function refreshCache() {
    const keys = linkCache.keys();
    const refreshKeys = keys.filter(key => {
        const value = linkCache.get(key);
        return Date.now() - (value.timestamp || 0) > 6 * 60 * 60 * 1000;
    });

    for (const key of refreshKeys.slice(0, 5)) {
        try {
            const movieId = key.replace('links_', '');
            logInfo('REFRESH', `Refreshing cache for ${movieId}`);
            
            let title, year;
            try {
                const movieRes = await axios.get(`${TMDB_BASE}/movie/${movieId}?api_key=${TMDB_KEY}`);
                const movie = movieRes.data;
                title = movie.title;
                year = new Date(movie.release_date).getFullYear();
            } catch (e) {
                const cached = linkCache.get(key);
                if (cached) {
                    title = cached.title;
                    year = cached.year;
                } else {
                    continue;
                }
            }
            
            const links = await extractor.extractLinks(movieId, title, year);
            if (!links.error) {
                const processed = downloadManager.processLinks(links, title, year);
                linkCache.set(key, { ...processed, timestamp: Date.now() });
            }
            await new Promise(r => setTimeout(r, 5000));
        } catch (error) {
            logError('REFRESH', error, { key });
        }
    }
}

setInterval(refreshCache, 60 * 60 * 1000);

// =============================================================================
// CLEANUP
// =============================================================================
process.on('SIGINT', async () => {
    logInfo('SHUTDOWN', 'Saving cache and cleaning up...');
    saveCacheToDisk();
    process.exit(0);
});

process.on('SIGTERM', async () => {
    logInfo('SHUTDOWN', 'Saving cache and cleaning up...');
    saveCacheToDisk();
    process.exit(0);
});

// =============================================================================
// WATCH PARTY — ephemeral rooms over Socket.IO (namespace: /watchparty)
// In-memory only: no database, no chat history. A room vanishes when its last
// member leaves (or after 12h). Needs:  npm install socket.io
// =============================================================================
const attachWatchParty = (() => {
    const NAMESPACE      = '/watchparty';
    // Capacity belongs to the server, not to a room: everyone in every room counts toward one pool.
    // Set WATCHPARTY_CAPACITY to what your host can handle (default: 500 people at once).
    const CAPACITY       = Math.max(1, parseInt(process.env.WATCHPARTY_CAPACITY, 10) || 500);
    const MAX_ROOM_NAME  = 40;
    const ROOM_TTL_MS    = 12 * 60 * 60 * 1000;   // hard cap on a room's lifetime
    const AWAY_GRACE_MS  = 25 * 1000;             // survive refreshes / network blips
    const SWEEP_MS       = 5 * 60 * 1000;
    const MAX_CHAT_LEN   = 500;
    const MAX_NAME_LEN   = 24;
    const COLORS = ['#ffd700', '#ff6b6b', '#4ecdc4', '#a29bfe', '#fd9644', '#26de81',
                    '#45aaf2', '#fc5c9c', '#2bcbba', '#eb3b5a', '#f7b731', '#778beb'];
    const REACTIONS = new Set(['🔥', '😂', '😮', '❤️', '👏', '😭', '🍿']);

    // ── helpers ──────────────────────────────────────────────────────────────────
    const rand = n => crypto.randomBytes(n).toString('hex');
    const clean = (v, max) =>
        String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g, '').trim().slice(0, max);

    // ── VoSC (Voice over S-Cinema): LiveKit tokens. Keys come from the environment only. ──
    const [LK_URL, LK_KEY, LK_SECRET] = ['URL', 'API_KEY', 'API_SECRET'].map(k => (process.env['LIVEKIT_' + k] || '').trim());
    const lkReady = !!(LK_URL && LK_KEY && LK_SECRET);
    const lkRoom = room => `vosc-${room.code}-${room.createdAt}`;
    function lkJwt(claims, seconds) {
        const enc = o => Buffer.from(JSON.stringify(o)).toString('base64url');
        const now = Math.floor(Date.now() / 1000);
        const body = `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc({ iss: LK_KEY, nbf: now - 10, exp: now + seconds, ...claims })}`;
        return `${body}.${crypto.createHmac('sha256', LK_SECRET).update(body).digest('base64url')}`;
    }
    function lkRemove(room, pid) {
        if (!lkReady) return;
        const name = lkRoom(room);
        axios.post(`${LK_URL.replace(/^ws/, 'http')}/twirp/livekit.RoomService/RemoveParticipant`, { room: name, identity: pid },
            { headers: { Authorization: `Bearer ${lkJwt({ video: { roomAdmin: true, room: name } }, 60)}` } })
            .catch(() => {});   // they may never have joined voice
    }

    // Google-Meet style code: xxx-xxxx-xxx (10 random letters, 26^10 ≈ 1.4e14)
    function formatCode(letters) {
        return `${letters.slice(0, 3)}-${letters.slice(3, 7)}-${letters.slice(7, 10)}`;
    }
    function normCode(raw) {
        const letters = String(raw || '').toLowerCase().replace(/[^a-z]/g, '');
        return letters.length === 10 ? formatCode(letters) : null;
    }

    function cleanMedia(m) {
        if (!m || typeof m !== 'object') return null;
        const id = Number(m.id);
        if (!Number.isInteger(id) || id <= 0 || id > 1e9) return null;
        const type = m.type === 'tv' ? 'tv' : m.type === 'movie' ? 'movie' : null;
        if (!type) return null;
        const intIn = (v, d) => { v = Number(v); return Number.isInteger(v) && v >= 1 && v <= 9999 ? v : d; };
        const vote = Number(m.vote);
        return {
            id, type,
            title:  clean(m.title, 120) || 'Untitled',
            year:   /^\d{4}$/.test(String(m.year)) ? String(m.year) : '',
            poster: typeof m.poster === 'string' && /^\/[A-Za-z0-9_.-]{5,80}$/.test(m.poster) ? m.poster : '',
            vote:   Number.isFinite(vote) && vote > 0 && vote <= 10 ? Math.round(vote * 10) / 10 : 0,
            season:  type === 'tv' ? intIn(m.season, 1)  : null,
            episode: type === 'tv' ? intIn(m.episode, 1) : null,
        };
    }

    // Tiny sliding-window limiter (per key)
    function makeLimiter() {
        const hits = new Map();
        const hit = (key, limit, windowMs) => {
            const now = Date.now();
            const arr = (hits.get(key) || []).filter(t => now - t < windowMs);
            if (arr.length >= limit) { hits.set(key, arr); return false; }
            arr.push(now); hits.set(key, arr); return true;
        };
        const sweep = () => { const now = Date.now(); for (const [k, a] of hits) if (!a.length || now - a[a.length - 1] > 120000) hits.delete(k); };
        return { hit, sweep };
    }

    // ── main ─────────────────────────────────────────────────────────────────────
    return function attachWatchParty(io) {
        const ns = io.of(NAMESPACE);
        const rooms = new Map();           // code -> room
        const limiter = makeLimiter();

        const headcount  = () => { let n = 0; for (const r of rooms.values()) n += r.members.size; return n; };
        const atCapacity = () => headcount() >= CAPACITY;

        const room_public = room => ({
            roomName: room.roomName,
            media: room.media,
            hostPid: room.hostPid,
            members: [...room.members.values()].map(m => ({ pid: m.pid, name: m.name, color: m.color, away: !m.socketId })),
        });
        const broadcastRoster = room =>
            ns.to(room.code).emit('party:members', { hostPid: room.hostPid, members: room_public(room).members });
        const system = (room, kind, name, exceptSocket) =>
            (exceptSocket ? exceptSocket.to(room.code) : ns.to(room.code)).emit('party:system', { kind, name });

        function genCode() {
            for (let tries = 0; tries < 25; tries++) {
                let s = '';
                for (let i = 0; i < 10; i++) s += String.fromCharCode(97 + crypto.randomInt(26));
                const code = formatCode(s);
                if (!rooms.has(code)) return code;
            }
            return null;
        }

        function pickColor(room) {
            const used = new Set([...room.members.values()].map(m => m.color));
            return COLORS.find(c => !used.has(c)) || COLORS[room.members.size % COLORS.length];
        }

        function removeMember(room, pid) {
            const m = room.members.get(pid);
            if (!m) return;
            clearTimeout(m.awayTimer);
            room.members.delete(pid);
            lkRemove(room, pid);
            if (m.socketId) {
                const sock = ns.sockets.get(m.socketId);
                if (sock) { sock.leave(room.code); sock.data.code = null; sock.data.pid = null; }
            }
            if (room.members.size === 0) { rooms.delete(room.code); return; }
            system(room, 'leave', m.name);
            if (room.hostPid === pid) {
                // migrate to the longest-present member who is actually connected
                const all = [...room.members.values()].sort((a, b) => a.joinedAt - b.joinedAt);
                const next = all.find(x => x.socketId) || all[0];
                room.hostPid = next.pid;
                system(room, 'host', next.name);
            }
            broadcastRoster(room);
        }

        function closeRoom(room) {
            for (const m of room.members.values()) clearTimeout(m.awayTimer);
            ns.to(room.code).emit('party:closed', {});
            ns.in(room.code).socketsLeave(room.code);
            rooms.delete(room.code);
        }

        function getCtx(socket) {
            const room = rooms.get(socket.data.code);
            const me = room && room.members.get(socket.data.pid);
            return room && me ? { room, me } : null;
        }

        const clientIp = socket =>
            String(socket.handshake.headers['x-forwarded-for'] || socket.handshake.address || '').split(',')[0].trim();

        ns.on('connection', socket => {
            socket.data.code = null;
            socket.data.pid = null;
            const ip = clientIp(socket);

            // wrap every handler: ack safety + flood control
            const on = (event, fn) => socket.on(event, (payload, cb) => {
                const ack = typeof cb === 'function' ? cb : () => {};
                if (!limiter.hit('s:' + socket.id, 40, 10000)) return ack({ ok: false, error: 'rate' });
                try { fn(payload && typeof payload === 'object' ? payload : {}, ack); }
                catch (e) { console.error('[watchparty]', event, e); ack({ ok: false, error: 'server' }); }
            });

            function joinRoom(room, member) {
                // rebinding an existing member (refresh / reconnect) or a fresh one
                if (member.socketId && member.socketId !== socket.id) {
                    const old = ns.sockets.get(member.socketId);
                    if (old) { old.leave(room.code); old.data.code = null; old.data.pid = null; }
                }
                clearTimeout(member.awayTimer);
                member.socketId = socket.id;
                socket.data.code = room.code;
                socket.data.pid = member.pid;
                socket.join(room.code);
            }

            on('party:create', (d, ack) => {
                if (!limiter.hit('create:' + ip, 8, 60 * 60 * 1000)) return ack({ ok: false, error: 'rate' });
                const name = clean(d.name, MAX_NAME_LEN);
                const media = cleanMedia(d.media);
                const roomName = clean(d.roomName, MAX_ROOM_NAME) || `${name}’s room`;   // older clients send no name
                const listed = d.listed !== false;                                       // false = link-only room
                if (!name) return ack({ ok: false, error: 'bad_name' });
                if (!media) return ack({ ok: false, error: 'bad_media' });
                if (atCapacity()) return ack({ ok: false, error: 'busy' });

                const ctx = getCtx(socket);
                if (ctx) removeMember(ctx.room, ctx.me.pid);

                const code = genCode();
                if (!code) return ack({ ok: false, error: 'busy' });

                const room = { code, roomName, listed, media, hostPid: null, members: new Map(), createdAt: Date.now() };
                const me = { pid: rand(4), token: rand(16), name, color: COLORS[0], joinedAt: Date.now(), socketId: null, awayTimer: null };
                room.hostPid = me.pid;
                room.members.set(me.pid, me);
                rooms.set(code, room);
                joinRoom(room, me);
                ack({ ok: true, code, you: { pid: me.pid, token: me.token, name: me.name, color: me.color }, room: room_public(room) });
            });

            on('party:peek', (d, ack) => {
                if (!limiter.hit('peek:' + ip, 30, 10 * 60 * 1000)) return ack({ ok: false, error: 'rate' });
                const code = normCode(d.code);
                const room = code && rooms.get(code);
                if (!room) return ack({ ok: true, exists: false });
                const host = room.members.get(room.hostPid);
                ack({ ok: true, exists: true, media: room.media, count: room.members.size,
                      full: atCapacity(), hostName: host ? host.name : '', roomName: room.roomName });
            });

            on('party:join', (d, ack) => {
                if (!limiter.hit('join:' + ip, 40, 10 * 60 * 1000)) return ack({ ok: false, error: 'rate' });
                const code = normCode(d.code);
                const room = code && rooms.get(code);
                if (!room) return ack({ ok: false, error: 'not_found' });

                // rejoin with a secret token (refresh / reconnect keeps identity & host role)
                const token = typeof d.token === 'string' ? d.token : '';
                let me = token && [...room.members.values()].find(m => m.token === token);
                let isNew = false;

                if (!me) {
                    const name = clean(d.name, MAX_NAME_LEN);
                    if (!name) return ack({ ok: false, error: 'bad_name' });
                    if (atCapacity()) return ack({ ok: false, error: 'full' });
                    const prev = getCtx(socket);
                    if (prev) removeMember(prev.room, prev.me.pid);
                    me = { pid: rand(4), token: rand(16), name, color: pickColor(room), joinedAt: Date.now(), socketId: null, awayTimer: null };
                    room.members.set(me.pid, me);
                    isNew = true;
                }
                joinRoom(room, me);
                if (isNew) system(room, 'join', me.name, socket);
                broadcastRoster(room);
                ack({ ok: true, code, you: { pid: me.pid, token: me.token, name: me.name, color: me.color }, room: room_public(room) });
            });

            // ── Room radar: live, listed rooms ──────────────────────────────────
            on('party:list', (d, ack) => {
                if (!limiter.hit('list:' + socket.id, 6, 10000)) return ack({ ok: false, error: 'rate' });
                const out = [];
                for (const room of rooms.values()) {
                    if (!room.listed) continue;
                    const members = [...room.members.values()];
                    if (!members.some(m => m.socketId)) continue;          // everyone is away, not really live
                    const host = room.members.get(room.hostPid);
                    out.push({
                        code: room.code,
                        roomName: room.roomName,
                        hostName: host ? host.name : '',
                        count: members.length,
                        createdAt: room.createdAt,
                        media: room.media,
                    });
                }
                out.sort((a, b) => b.count - a.count || b.createdAt - a.createdAt);
                const online = headcount();
                ack({
                    ok: true, online, capacity: CAPACITY, full: online >= CAPACITY,
                    rooms: out.slice(0, 50).map(({ createdAt, ...r }) => r),
                });
            });

            on('party:leave', (d, ack) => {
                const ctx = getCtx(socket);
                if (ctx) removeMember(ctx.room, ctx.me.pid);
                ack({ ok: true });
            });

            // ── host-only controls ──────────────────────────────────────────────
            on('party:media', (d, ack) => {
                const ctx = getCtx(socket);
                if (!ctx || ctx.room.hostPid !== ctx.me.pid) return ack({ ok: false, error: 'not_host' });
                const media = cleanMedia(d.media);
                if (!media) return ack({ ok: false, error: 'bad_media' });
                ctx.room.media = media;
                socket.to(ctx.room.code).emit('party:media', { media, byName: ctx.me.name });
                ack({ ok: true });
            });

            on('party:cue', (d, ack) => {
                const ctx = getCtx(socket);
                if (!ctx || ctx.room.hostPid !== ctx.me.pid) return ack({ ok: false, error: 'not_host' });
                if (d.kind !== 'play' && d.kind !== 'pause') return ack({ ok: false, error: 'bad_cue' });
                if (!limiter.hit('cue:' + socket.id, 1, 1500)) return ack({ ok: false, error: 'rate' });
                ns.to(ctx.room.code).emit('party:cue', {
                    kind: d.kind, delayMs: d.kind === 'play' ? 3000 : 0, byName: ctx.me.name, id: rand(4),
                });
                ack({ ok: true });
            });

            on('party:host', (d, ack) => {
                const ctx = getCtx(socket);
                if (!ctx || ctx.room.hostPid !== ctx.me.pid) return ack({ ok: false, error: 'not_host' });
                const target = ctx.room.members.get(String(d.pid || ''));
                if (!target || target.pid === ctx.me.pid) return ack({ ok: false, error: 'bad_target' });
                ctx.room.hostPid = target.pid;
                system(ctx.room, 'host', target.name);
                broadcastRoster(ctx.room);
                ack({ ok: true });
            });

            on('party:voice', (d, ack) => {
                const ctx = getCtx(socket);
                if (!ctx) return ack({ ok: false, error: 'not_in_room' });
                if (!lkReady) return ack({ ok: false, error: 'voice_off' });
                const token = lkJwt({
                    sub: ctx.me.pid, name: ctx.me.name,
                    video: { room: lkRoom(ctx.room), roomJoin: true, canSubscribe: true, canPublish: true,
                             canPublishData: false, canPublishSources: ['microphone'] },
                }, 6 * 60 * 60);
                ack({ ok: true, url: LK_URL, token });
            });

            // ── ephemeral messaging (relayed, never stored) ─────────────────────
            on('party:chat', (d, ack) => {
                const ctx = getCtx(socket);
                if (!ctx) return ack({ ok: false, error: 'not_in_room' });
                if (!limiter.hit('chat:' + socket.id, 6, 5000)) return ack({ ok: false, error: 'rate' });
                const text = clean(d.text, MAX_CHAT_LEN);
                if (!text) return ack({ ok: false, error: 'empty' });
                ns.to(ctx.room.code).emit('party:chat', {
                    id: rand(6), pid: ctx.me.pid, name: ctx.me.name, color: ctx.me.color, text, ts: Date.now(),
                });
                ack({ ok: true });
            });

            on('party:react', (d, ack) => {
                const ctx = getCtx(socket);
                if (!ctx || !REACTIONS.has(d.emoji)) return ack({ ok: false });
                if (!limiter.hit('react:' + socket.id, 8, 3000)) return ack({ ok: false, error: 'rate' });
                socket.to(ctx.room.code).emit('party:react', { emoji: d.emoji, name: ctx.me.name });
                ack({ ok: true });
            });

            socket.on('disconnect', () => {
                const ctx = getCtx(socket);
                if (!ctx || ctx.me.socketId !== socket.id) return;
                ctx.me.socketId = null;                     // mark away, keep the seat briefly
                broadcastRoster(ctx.room);
                const { room, me } = ctx;
                me.awayTimer = setTimeout(() => {
                    const r = rooms.get(room.code);
                    if (r && r.members.get(me.pid) === me && !me.socketId) removeMember(r, me.pid);
                }, AWAY_GRACE_MS);
            });
        });

        // Hard lifetime cap + limiter housekeeping
        const sweeper = setInterval(() => {
            const now = Date.now();
            for (const room of rooms.values()) if (now - room.createdAt > ROOM_TTL_MS) closeRoom(room);
            limiter.sweep();
        }, SWEEP_MS);
        if (sweeper.unref) sweeper.unref();

        return { rooms, namespace: ns, stop: () => { clearInterval(sweeper); for (const r of [...rooms.values()]) closeRoom(r); } };
    };
})();

const server = http.createServer(app);
const io = new SocketServer(server, {
    cors: { origin: '*', methods: ['GET', 'POST'] },
    pingInterval: 20000,
    pingTimeout: 25000
});
attachWatchParty(io);

// =============================================================================
// START SERVER
// =============================================================================
server.listen(PORT, HOST, () => {
    console.log(`
╔════════════════════════════════════════════════════════════╗
║              STREAMNET Download Server v3.0                ║
║   Netnaija + Fzmovies.net Indexers · Validation · Caching  ║
╠════════════════════════════════════════════════════════════╣
║  Server: http://${HOST}:${PORT}                            ║
║  Cache: ${linkCache.keys().length} entries                 ║
║  Sources: netnaija, fzmovies, vidsrc                      ║
╚════════════════════════════════════════════════════════════╝
    `);
});
