#!/usr/bin/env node
/**
 * Update mifa.json from the daily MIFA Telegram post.
 *
 * The post deliberately contains a wrong subscription path (for example
 * /phonix) plus a spoiler with a key hint (for example "← e →").  The real
 * endpoint is reached by applying the hinted key/letter to the path, e.g.
 * /phonix + e -> /phoenix.  This script builds those candidate paths and
 * accepts only a response that contains real proxy configs; the endpoint's
 * decoy response ("Проверка не пройдена", UUID 12345678-...) is rejected.
 *
 * Usage:
 *   node scripts/update-mifa.mjs direct   # fetch + relay
 *   node scripts/update-mifa.mjs browser  # Playwright fallback
 */

import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

const CHANNEL = process.env.MIFA_CHANNEL || 'mifa_world';
const POST_ID = process.env.MIFA_POST_ID || '42161';
const OUT_FILE = path.resolve(process.env.MIFA_OUT || 'mifa.json');
const STATE_FILE = path.resolve(process.env.MIFA_STATE || '.mifa_state.json');
const MODE = (process.argv[2] || 'direct').toLowerCase();
const RELAY_ENABLED = process.env.MIFA_DISABLE_RELAY !== '1';
const DIRECT_ENABLED = process.env.MIFA_DISABLE_DIRECT !== '1';
const CHAT_ENABLED = process.env.MIFA_DISABLE_CHAT !== '1';
const PROXY_URL = process.env.MIFA_PROXY || '';
const MIN_CONFIGS = Math.max(1, Number(process.env.MIFA_MIN_CONFIGS || 1));
const MAX_CHAT_WORDS = Math.max(0, Number(process.env.MIFA_MAX_CHAT_WORDS || 60));

const UA_CLIENT = 'v2rayN/6.0';
const UA_BROWSER =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const CONFIG_RE = /^(?:vless|vmess|trojan|ss|ssr|hysteria2|hy2|tuic):\/\/\S+$/i;
const CONFIG_GLOBAL_RE = /(?:vless|vmess|trojan|ss|ssr|hysteria2|hy2|tuic):\/\/[^\s"'<>\\]+/gi;
const DUMMY_UUID = '12345678-1234-1234-1234-123456789012';
const DUMMY_FRAGMENT = /проверка\s+не\s+пройдена/i;

const PRIORITY_LETTERS = 'eaoiunrstlcdmphgbfywkvxzjq';
const BASE64_PREFIXES = [
  'dmxlc3M6Ly8', // vless://
  'dm1lc3M6Ly8', // vmess://
  'dHJvamFuOi8v', // trojan://
  'c3M6Ly8', // ss://
  'c3NyOi8v', // ssr://
  'aHlzdGVyaWEyOi8v', // hysteria2://
  'dHVpYzovLw', // tuic://
];

const STOP_WORDS = new Set(
  (
    'http https www mifa world telegram tme vless vmess trojan ss ssr hysteria hy2 tuic ' +
    'proxy proxies vpn subscription config configs update obnov happ v2ray clash ' +
    'streisand shadowrocket karing neko singbox android windows linux iphone ios mac ' +
    'server servers port tls reality ws grpc key link links site user agent bot bots ' +
    'true false null html php js json'
  ).split(/\s+/),
);

const DIRECT_UAS = [UA_CLIENT, UA_BROWSER];
const TELEGRAM_ENDPOINTS = [
  `https://tg.i-c-a.su/json/${CHANNEL}/?id=${POST_ID}&limit=1`,
  `https://t.me/${CHANNEL}/${POST_ID}?embed=1`,
  `https://t.me/${CHANNEL}/1310/${POST_ID}?embed=1`,
  `https://t.me/s/${CHANNEL}/${POST_ID}`,
  `https://telegram.me/${CHANNEL}/${POST_ID}?embed=1`,
  `https://tg.i-c-a.su/json/${CHANNEL}/?limit=100`,
];

function log(...args) {
  console.log(`[mifa]`, ...args);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function decodeEntities(value) {
  return String(value)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&#x0*27;|&apos;/gi, "'")
    .replace(/&#0*60;|&lt;/gi, '<')
    .replace(/&#0*62;|&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function htmlToText(value) {
  return decodeEntities(
    String(value)
      .replace(/\\\//g, '/')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|blockquote|code|pre)>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function stripTrailingPunctuation(value) {
  return value.replace(/[.,;:!?)\]]+$/g, '');
}

function extractMifaUrl(text) {
  const matches = [
    ...text.matchAll(/https?:\/\/(?:[a-z0-9-]+\.)*mifa\.[a-z]{2,}(?:\/[^\s"'<>\\]*)?/gi),
  ].map((m) => stripTrailingPunctuation(m[0]));
  const withPath = matches.find((u) => {
    try {
      return new URL(u).pathname.replace(/\/+$/, '').length > 0;
    } catch {
      return false;
    }
  });
  return withPath || matches[0] || '';
}

function extractHint(raw, text) {
  const spoiler = raw.match(
    /(?:<tg-spoiler[^>]*>|<span[^>]*class="[^"]*tg-spoiler[^"]*"[^>]*>)([\s\S]*?)<\/(?:tg-spoiler|span)>/i,
  );
  if (spoiler) {
    const value = htmlToText(spoiler[1]).replace(/\s+/g, ' ').trim();
    if (value) return value;
  }
  const line = text.match(/Защита\s*от\s*ботов\s*:\s*([^\n\r]+)/i);
  return line ? line[1].replace(/\s+/g, ' ').trim() : '';
}

function parsePostPayload(raw, source) {
  const normalized = String(raw).replace(/\\\//g, '/');
  const text = htmlToText(normalized);
  const url = extractMifaUrl(text);
  const hint = extractHint(normalized, text);
  return { url, hint, text, source };
}

async function fetchText(url, { headers = {}, timeoutMs = 25000, allowPartial = false } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      redirect: 'follow',
      headers: {
        'user-agent': UA_BROWSER,
        'accept': '*/*',
        'accept-language': 'ru-RU,ru;q=0.9,en;q=0.8',
        'cache-control': 'no-cache',
        ...headers,
      },
      signal: controller.signal,
    });

    if (!allowPartial || !response.body) {
      const body = await response.text();
      return { response, body, partial: false };
    }

    const reader = response.body.getReader();
    const chunks = [];
    let partial = false;
    for (;;) {
      try {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) chunks.push(Buffer.from(value));
      } catch {
        partial = true;
        break;
      }
    }
    try {
      await reader.cancel();
    } catch {
      // stream is already closed/aborted
    }
    const body = Buffer.concat(chunks).toString('utf8');
    return { response, body, partial };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchPost() {
  if (process.env.MIFA_URL) {
    const post = {
      url: process.env.MIFA_URL,
      hint: process.env.MIFA_HINT || '',
      text: '',
      source: 'env:MIFA_URL',
    };
    log(`Post source: env:MIFA_URL`);
    log(`Post URL: ${post.url}`);
    log(`Hint: ${post.hint || '(none)'}`);
    return post;
  }

  const failures = [];
  for (const endpoint of TELEGRAM_ENDPOINTS) {
    try {
      const { response, body } = await fetchText(endpoint, {
        headers: { accept: 'text/html,application/json;q=0.9,*/*;q=0.8' },
        timeoutMs: 20000,
      });
      if (!response.ok || !body) {
        failures.push(`${endpoint}: HTTP ${response.status}`);
        continue;
      }

      let raw = body;
      if (endpoint.includes('tg.i-c-a.su/json/')) {
        const data = JSON.parse(body);
        const messages = Array.isArray(data?.messages) ? data.messages : [];
        const message =
          messages.find((item) => String(item?.id) === String(POST_ID)) || messages[0];
        raw = message?.message || '';
        if (!raw) {
          failures.push(`${endpoint}: no message text`);
          continue;
        }
      } else if (endpoint.includes(`/s/${CHANNEL}`)) {
        const marker = `data-post="${CHANNEL}/${POST_ID}"`;
        const at = body.indexOf(marker);
        if (at !== -1) raw = body.slice(at, at + 24000);
      }

      const post = parsePostPayload(raw, endpoint);
      if (post.url) {
        log(`Post source: ${endpoint}`);
        log(`Post URL: ${post.url}`);
        log(`Hint: ${post.hint || '(none)'}`);
        return post;
      }
      failures.push(`${endpoint}: no mifa URL in post`);
    } catch (error) {
      failures.push(`${endpoint}: ${error?.message || error}`);
    }
  }
  throw new Error(`MIFA URL not found. ${failures.join(' | ')}`);
}

function parseRssMessages(xml) {
  const messages = [];
  for (const block of String(xml).split(/<item\b[^>]*>/i).slice(1)) {
    const description = (block.match(/<description>([\s\S]*?)<\/description>/i) || [])[1] || '';
    const title = (block.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '';
    const text = `${htmlToText(decodeEntities(description))}\n${htmlToText(decodeEntities(title))}`.trim();
    if (text) messages.push({ text });
  }
  return messages;
}

function parseJsonMessages(raw) {
  const data = JSON.parse(raw);
  return (Array.isArray(data?.messages) ? data.messages : [])
    .map((message) => ({ text: htmlToText(String(message?.message || '')) }))
    .filter((message) => message.text);
}

function extractChatCandidates(messages) {
  const direct = [];
  const scores = new Map();

  const addDirect = (value) => {
    try {
      const parsed = new URL(stripTrailingPunctuation(value));
      if (!parsed.pathname.replace(/\/+$/, '')) return;
      const clean = parsed.toString();
      if (!direct.includes(clean)) direct.push(clean);
    } catch {
      // not a URL
    }
  };

  const addWord = (word, score) => {
    if (!/^[a-z0-9]{2,32}$/.test(word)) return;
    if (STOP_WORDS.has(word)) return;
    if (!/[a-z]/.test(word) && !/^\d{4,10}$/.test(word)) return;
    const current = scores.get(word) || 0;
    if (score > current) scores.set(word, score);
  };

  messages.forEach((message, index) => {
    const text = String(message.text || '');
    const recency = Math.max(0, messages.length - index);

    for (const match of text.matchAll(
      /https?:\/\/(?:[a-z0-9-]+\.)*mifa\.[a-z]{2,}\/[^\s"'<>]*/gi,
    )) {
      addDirect(match[0]);
    }

    const withoutUrls = text
      .replace(/https?:\/\/\S+/gi, ' ')
      .replace(/\bwww\.\S+/gi, ' ');
    const compact = withoutUrls.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
    const contextual =
      /mifa|ссылк|ребус|ответ|разгад|word|слов|phoenix|phonix/i.test(withoutUrls);

    if (/^\d{4,10}$/.test(compact)) addWord(compact, 600 + recency);

    for (const match of withoutUrls.matchAll(/\b[A-Za-z][A-Za-z0-9]{2,31}\b/g)) {
      const word = match[0].toLowerCase();
      let score = 10;
      if (compact === word) score = 600;
      else if (contextual) score = 150;
      addWord(word, score + recency);
    }
  });

  const ranked = [...scores.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );
  const words = ranked.slice(0, MAX_CHAT_WORDS).map(([word]) => word);
  const hasStrong = direct.length > 0 || ranked.slice(0, MAX_CHAT_WORDS).some(([, score]) => score >= 600);
  return { direct: direct.slice(0, 12), words, hasStrong };
}

async function fetchChatCandidates() {
  if (!CHAT_ENABLED) return { direct: [], words: [], hasStrong: false };

  const sources = [
    {
      url: `https://tg.i-c-a.su/rss/${CHANNEL}?limit=100`,
      kind: 'rss',
      accept: 'application/rss+xml,application/xml;q=0.9,*/*;q=0.8',
    },
    {
      url: `https://tg.i-c-a.su/json/${CHANNEL}/?limit=100`,
      kind: 'json',
      accept: 'application/json,*/*;q=0.8',
    },
  ];

  for (const source of sources) {
    try {
      const { response, body, partial } = await fetchText(source.url, {
        headers: { accept: source.accept },
        timeoutMs: 25000,
        allowPartial: source.kind === 'rss',
      });
      if (!response.ok || !body) {
        log(`chat ${source.kind}: HTTP ${response.status}`);
        continue;
      }
      const messages =
        source.kind === 'json' ? parseJsonMessages(body) : parseRssMessages(body);
      if (!messages.length) {
        log(`chat ${source.kind}: no messages parsed`);
        continue;
      }
      const candidates = extractChatCandidates(messages);
      log(
        `chat ${source.kind}: ${messages.length} messages${partial ? ' (partial)' : ''}, links=${candidates.direct.length}, words=${candidates.words.length}`,
      );
      return candidates;
    } catch (error) {
      log(`chat ${source.kind} failed: ${error?.message || error}`);
    }
  }
  return { direct: [], words: [], hasStrong: false };
}

function hintLetters(hint) {
  const found = new Set();
  for (const char of String(hint).normalize('NFKC')) {
    if (/[a-z]/i.test(char)) found.add(char.toLowerCase());
  }
  return [...found];
}

function hintWordCandidates(baseUrl, hint) {
  const origin = new URL(baseUrl).origin;
  const words = [
    ...String(hint || '')
      .toLowerCase()
      .matchAll(/[a-z][a-z0-9]{2,31}/g),
  ].map((match) => match[0]);
  const result = words.map((word) => `${origin}/${encodeURIComponent(word)}`);
  if (words.length > 1) {
    const joined = words.join('');
    if (joined.length <= 32) result.push(`${origin}/${encodeURIComponent(joined)}`);
  }
  return [...new Set(result)];
}

function buildCandidates(originalUrl, hint) {
  const parsed = new URL(originalUrl);
  const segments = parsed.pathname.split('/');
  let index = -1;
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    if (segments[i]) {
      index = i;
      break;
    }
  }
  if (index === -1) return [originalUrl];

  const base = segments[index];
  const candidates = new Set([originalUrl]);
  const add = (value) => {
    if (!value || value === base) return;
    const next = new URL(parsed.toString());
    const nextSegments = [...segments];
    nextSegments[index] = value;
    next.pathname = nextSegments.join('/');
    candidates.add(next.toString());
  };

  const hintChars = hintLetters(hint);
  const hintSet = new Set(hintChars);
  const priority = PRIORITY_LETTERS.split('');
  const firstLetters = hintChars.length
    ? [...hintChars].sort(
        (a, b) => PRIORITY_LETTERS.indexOf(a) - PRIORITY_LETTERS.indexOf(b),
      )
    : priority;
  const restLetters = hintChars.length
    ? priority.filter((letter) => !hintSet.has(letter))
    : [];

  const addInsertions = (letters) => {
    for (const letter of letters) {
      for (let i = 0; i <= base.length; i += 1) {
        add(base.slice(0, i) + letter + base.slice(i));
      }
    }
  };
  const addSubstitutions = (letters) => {
    for (const letter of letters) {
      for (let i = 0; i < base.length; i += 1) {
        add(base.slice(0, i) + letter + base.slice(i + 1));
      }
    }
  };

  // 1) Hinted letter insertions. /phonix + e -> /phoenix.
  addInsertions(firstLetters);
  addSubstitutions(firstLetters);

  // 2) Structural edits: remove one character or swap neighbours.
  for (let i = 0; i < base.length; i += 1) {
    add(base.slice(0, i) + base.slice(i + 1));
  }
  for (let i = 0; i < base.length - 1; i += 1) {
    add(base.slice(0, i) + base[i + 1] + base[i] + base.slice(i + 2));
  }

  // 3) The hint may not name the missing letter; try the rest of the alphabet.
  addInsertions(restLetters);
  addSubstitutions(restLetters);

  return [...candidates];
}

async function buildCandidatePlan(post) {
  const origin = new URL(post.url).origin;
  const chat = await fetchChatCandidates();
  const chatDirect = chat.direct.slice(0, 12);
  const chatWords = chat.words.map((word) => `${origin}/${encodeURIComponent(word)}`);
  const hintWords = hintWordCandidates(post.url, post.hint);
  const edits = buildCandidates(post.url, post.hint);

  // Chat links/words first (people post the solved path), then deterministic
  // hint edits, then the wider edit fallback.
  const ordered = [
    ...chatDirect,
    ...chatWords.slice(0, 10),
    ...edits.slice(0, 8),
    ...hintWords,
    ...chatWords.slice(10),
    ...edits.slice(8),
  ];

  const candidates = [];
  const seen = new Set();
  const add = (url) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    candidates.push(url);
  };
  ordered.forEach(add);

  const strongOrder = [
    ...chatDirect,
    ...chatWords.slice(0, 10),
    ...edits.slice(0, 8),
    ...hintWords,
  ];
  const strongSet = new Set(strongOrder);
  const strong = candidates.filter((url) => strongSet.has(url));

  log(
    `Candidates: total=${candidates.length} strong=${strong.length || Math.min(8, candidates.length)} ` +
      `chatLinks=${chatDirect.length} chatWords=${chatWords.length} hintWords=${hintWords.length} edits=${edits.length}`,
  );
  return {
    candidates,
    strong: strong.length ? strong : candidates.slice(0, 8),
  };
}

function configFragment(value) {
  const hash = value.indexOf('#');
  if (hash === -1) return '';
  try {
    return decodeURIComponent(value.slice(hash + 1));
  } catch {
    return value.slice(hash + 1);
  }
}

function isDecoyConfig(value) {
  return value.includes(DUMMY_UUID) || DUMMY_FRAGMENT.test(configFragment(value));
}

function extractConfigs(text) {
  const result = [];
  for (const line of String(text).split(/\r?\n/)) {
    const value = line.trim();
    if (!value || value.includes('0.0.0.0')) continue;
    if (CONFIG_RE.test(value) && !isDecoyConfig(value)) result.push(value);
  }
  if (!result.length) {
    for (const match of String(text).matchAll(CONFIG_GLOBAL_RE)) {
      const value = match[0].trim();
      if (!value.includes('0.0.0.0') && !isDecoyConfig(value)) result.push(value);
    }
  }
  return [...new Set(result)];
}

function compactResponseText(raw) {
  let text = String(raw);
  if (/<(?:script|style|html|body|pre)\b/i.test(text)) {
    text = text
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&(?:amp|lt|gt|quot|#0*39|#x0*27|nbsp);/gi, ' ');
  }
  return text.replace(/\s+/g, '');
}

function decodeBase64(value) {
  try {
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    return Buffer.from(padded, 'base64').toString('utf8');
  } catch {
    return '';
  }
}

function extractBase64Configs(raw) {
  const compact = compactResponseText(raw);
  const chunks = [];

  for (const prefix of new Set(BASE64_PREFIXES)) {
    let at = compact.indexOf(prefix);
    while (at !== -1) {
      const match = compact.slice(at).match(/^[A-Za-z0-9+/=_-]+/);
      if (match) chunks.push(match[0]);
      at = compact.indexOf(prefix, at + 1);
    }
  }
  if (!chunks.length) {
    for (const match of compact.matchAll(/[A-Za-z0-9+/=_-]{200,}/g)) chunks.push(match[0]);
  }

  let best = [];
  for (const chunk of chunks) {
    const configs = extractConfigs(decodeBase64(chunk));
    if (configs.length > best.length) best = configs;
  }
  return best;
}

function parseSubscription(raw) {
  const text = String(raw).replace(/\r/g, '');
  const lower = text.toLowerCase();
  const decoy =
    text.includes(DUMMY_UUID) ||
    DUMMY_FRAGMENT.test(text) ||
    lower.includes(encodeURIComponent('проверка не пройдена').toLowerCase());

  const plainSource = text.includes('&amp;') ? decodeEntities(text) : text;
  const configs = [
    ...new Set([...extractConfigs(plainSource), ...extractBase64Configs(text)]),
  ].filter((value) => !isDecoyConfig(value) && !value.includes('0.0.0.0'));

  const challenge =
    !decoy &&
    configs.length === 0 &&
    /защита\s*от\s*ботов|arrowleft|keydown|нажмите|press\s|turnstile|captcha|challenge/i.test(
      text,
    );

  if (configs.length >= MIN_CONFIGS) {
    return { ok: true, kind: 'valid', configs };
  }
  return {
    ok: false,
    kind: decoy ? 'decoy' : challenge ? 'challenge' : 'invalid',
    configs,
  };
}

function translateUrl(targetUrl) {
  const parsed = new URL(targetUrl);
  const relayHost = `${parsed.hostname.replace(/\./g, '-')}.translate.goog`;
  const query = new URLSearchParams(parsed.search);
  query.set('_x_tr_sl', 'ru');
  query.set('_x_tr_tl', 'en');
  query.set('_x_tr_hl', 'en');
  return `https://${relayHost}${parsed.pathname}?${query.toString()}`;
}

async function fetchParse(targetUrl, headers = {}) {
  try {
    const { response, body } = await fetchText(targetUrl, { headers, timeoutMs: 25000 });
    const result = parseSubscription(body);
    result.httpStatus = response.status;
    result.bodyLength = body.length;
    result.finalUrl = response.url;
    return result;
  } catch (error) {
    return {
      ok: false,
      kind: 'network-error',
      error: error?.message || String(error),
      configs: [],
    };
  }
}

async function saveConfigs(configs) {
  const lines = [
    '#profile-update-interval: 1',
    '#profile-title: PrihVPN⚡ Mifa Full',
    '#announce: Все обновы в тг PrihsVPN!',
    '',
    ...configs,
  ];
  const content = `${lines.join('\n')}\n`;
  const previous = await readFile(OUT_FILE, 'utf8').catch(() => '');
  if (previous === content) {
    log(`No changes to ${OUT_FILE} (${configs.length} configs)`);
    return;
  }
  const temporary = `${OUT_FILE}.tmp-${process.pid}`;
  await writeFile(temporary, content, 'utf8');
  await rename(temporary, OUT_FILE);
  log(`Updated ${OUT_FILE}: ${configs.length} configs`);
}

async function saveState(post, candidates = []) {
  const value = {
    url: post.url,
    hint: post.hint,
    source: post.source,
    candidates: candidates.slice(0, 80),
  };
  await writeFile(STATE_FILE, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

async function loadState() {
  try {
    const value = JSON.parse(await readFile(STATE_FILE, 'utf8'));
    if (value?.url) return value;
  } catch {
    // no state from a previous step
  }
  return null;
}

async function tryDirectList(candidates, userAgents = DIRECT_UAS) {
  for (const userAgent of userAgents) {
    for (const candidate of candidates) {
      const result = await fetchParse(candidate, {
        'user-agent': userAgent,
        accept: '*/*',
      });
      log(
        `direct ${result.kind} status=${result.httpStatus ?? '-'} bytes=${result.bodyLength ?? 0} ua=${userAgent.slice(0, 16)} url=${candidate}`,
      );
      if (result.ok) {
        await saveConfigs(result.configs);
        return true;
      }
      await sleep(120);
    }
  }
  return false;
}

async function tryRelayList(candidates) {
  if (!RELAY_ENABLED) return false;
  let consecutive429 = 0;
  for (const candidate of candidates.slice(0, 20)) {
    const relay = translateUrl(candidate);
    const result = await fetchParse(relay, {
      'user-agent': UA_BROWSER,
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    });
    log(
      `relay ${result.kind} status=${result.httpStatus ?? '-'} bytes=${result.bodyLength ?? 0} url=${candidate}`,
    );
    if (result.ok) {
      await saveConfigs(result.configs);
      return true;
    }
    consecutive429 = result.httpStatus === 429 ? consecutive429 + 1 : 0;
    if (consecutive429 >= 3) {
      log('Relay rate-limited (429 x3); stopping relay attempts');
      break;
    }
    await sleep(350);
  }
  return false;
}

async function runDirect() {
  const post = await fetchPost();
  const plan = await buildCandidatePlan(post);
  await saveState(post, plan.candidates);
  const strongSet = new Set(plan.strong);
  const primary = plan.strong.slice(0, 24);
  const secondary = plan.candidates
    .filter((url) => !strongSet.has(url))
    .slice(0, 60);

  // Fast path: solved chat links, hint edits, and likely chat words.
  if (DIRECT_ENABLED && await tryDirectList(primary)) return;
  if (await tryRelayList(primary)) return;

  // Bounded slower path: one client UA, no relay flood.
  if (secondary.length) {
    log(`Trying ${secondary.length} secondary candidates`);
    if (DIRECT_ENABLED && await tryDirectList(secondary, [UA_CLIENT])) return;
  }

  if (!DIRECT_ENABLED) log('Direct requests disabled by MIFA_DISABLE_DIRECT=1');
  if (!RELAY_ENABLED) log('Relay disabled by MIFA_DISABLE_RELAY=1');
  if (!CHAT_ENABLED) log('Chat harvesting disabled by MIFA_DISABLE_CHAT=1');
  log('No valid subscription via direct/relay; browser fallback is required');
  process.exitCode = 2;
}

function sequenceFromHint(hint) {
  const arrows = { '←': 'ArrowLeft', '→': 'ArrowRight', '↑': 'ArrowUp', '↓': 'ArrowDown' };
  const tokens = [];
  for (const char of String(hint || '').trim()) {
    if (arrows[char]) tokens.push(arrows[char]);
    else if (/^[a-z0-9]$/i.test(char)) tokens.push(char.toLowerCase());
  }
  return tokens;
}

function looksLikeChallenge(text) {
  return /защита\s*от\s*ботов|arrowleft|keydown|нажмите|press\s|turnstile|captcha|challenge/i.test(
    text,
  );
}

function parseKnownConfigs(...chunks) {
  for (const chunk of chunks) {
    if (!chunk) continue;
    const result = parseSubscription(chunk);
    if (result.ok) return result.configs;
  }
  return null;
}

async function solveKeyGate(page, sequence, hint) {
  const keys = sequence.length ? sequence : ['ArrowLeft', 'e', 'ArrowRight'];
  log(`Solving key gate: ${keys.join(' ')}`);
  try {
    await page.mouse.click(8, 8);
  } catch {
    // page may not accept a click; keyboard events still work
  }
  for (const key of keys) {
    await page.keyboard.press(key);
    await page.waitForTimeout(450);
  }
  await page.waitForTimeout(1200);

  let text = '';
  try {
    text = (await page.evaluate(() => document.body?.innerText || '')) + '\n' + (await page.content());
  } catch {
    return;
  }
  if (!looksLikeChallenge(text)) return;

  // Some variants draw the keys as buttons instead of listening for keydown.
  log('Keyboard sequence did not clear the gate; trying visible key elements');
  for (const token of String(hint || '').match(/[^\s]/gu) || []) {
    const selectors = ['button', '[role="button"]', '.key', '.btn', 'a'];
    let clicked = false;
    for (const selector of selectors) {
      const locator = page.locator(selector).filter({ hasText: new RegExp(`^\\s*${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`) });
      if (await locator.count()) {
        try {
          await locator.first().click({ timeout: 1500 });
          await page.waitForTimeout(450);
          clicked = true;
          break;
        } catch {
          // try the next selector
        }
      }
    }
    if (!clicked) log(`Key element not found for token: ${token}`);
  }
  await page.waitForTimeout(1200);
}

async function runBrowser() {
  const saved = await loadState();
  const post = saved?.url ? saved : await fetchPost();
  let candidates;
  if (Array.isArray(saved?.candidates) && saved.candidates.length) {
    candidates = saved.candidates.slice(0, 30);
  } else {
    const plan = await buildCandidatePlan(post);
    candidates = plan.candidates.slice(0, 30);
    await saveState(post, plan.candidates);
  }
  log(`Browser candidates: ${candidates.length}`);

  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch (error) {
    throw new Error(`Playwright is not installed: ${error?.message || error}`);
  }

  const launchOptions = {
    headless: true,
    args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
  };
  if (PROXY_URL) launchOptions.proxy = { server: PROXY_URL };

  const browser = await chromium.launch(launchOptions);
  try {
    for (const userAgent of [UA_BROWSER, UA_CLIENT]) {
      const context = await browser.newContext({
        userAgent,
        locale: 'ru-RU',
        timezoneId: 'Europe/Moscow',
        viewport: { width: 1365, height: 768 },
        ignoreHTTPSErrors: true,
        extraHTTPHeaders: {
          'accept-language': 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7',
        },
      });
      try {
        const page = await context.newPage();
        const captured = [];
        page.on('response', async (response) => {
          try {
            const url = response.url();
            const contentType = response.headers()['content-type'] || '';
            if (url.includes('mifa.') || /text\/plain/i.test(contentType)) {
              const body = await response.text();
              if (body) captured.push(body);
            }
          } catch {
            // ignore aborted/empty response bodies
          }
        });

        for (const candidate of candidates) {
          captured.length = 0;
          let navigationError = '';
          try {
            await page.goto(candidate, { waitUntil: 'domcontentloaded', timeout: 30000 });
          } catch (error) {
            navigationError = error?.message || String(error);
          }
          await page.waitForTimeout(1500);

          let pageText = '';
          let pageHtml = '';
          try {
            pageText = await page.evaluate(() => document.body?.innerText || '');
            pageHtml = await page.content();
          } catch {
            // navigation may have failed; try captured responses anyway
          }

          let configs = parseKnownConfigs(pageText, pageHtml, ...captured);
          log(
            `browser ${configs ? 'valid' : 'miss'} bytes=${pageText.length} candidates=${configs?.length ?? 0} ua=${userAgent.slice(0, 16)} url=${candidate}${navigationError ? ` err=${navigationError.slice(0, 80)}` : ''}`,
          );
          if (configs) {
            await saveConfigs(configs);
            return;
          }

          const challengeText = `${pageText}\n${pageHtml}`;
          if (looksLikeChallenge(challengeText) && !/проверка\s+не\s+пройдена/i.test(challengeText)) {
            const sequence = sequenceFromHint(post.hint);
            await solveKeyGate(page, sequence, post.hint);
            await page.waitForTimeout(1500);

            try {
              pageText = await page.evaluate(() => document.body?.innerText || '');
              pageHtml = await page.content();
            } catch {
              pageText = '';
              pageHtml = '';
            }
            configs = parseKnownConfigs(pageText, pageHtml, ...captured);
            if (!configs) {
              try {
                const retry = await context.request.get(candidate, { headers: { accept: '*/*' } });
                configs = parseKnownConfigs(await retry.text());
              } catch {
                // retry failed; fall through to the next candidate
              }
            }
            if (configs) {
              await saveConfigs(configs);
              return;
            }
          }
        }
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }

  log('Browser fallback failed: no candidate returned a valid subscription');
  process.exitCode = 1;
}

async function main() {
  if (MODE === 'direct') return runDirect();
  if (MODE === 'browser') return runBrowser();
  throw new Error(`Unknown mode: ${MODE}. Use "direct" or "browser".`);
}

main().catch((error) => {
  console.error(`[mifa] ERROR: ${error?.stack || error}`);
  process.exitCode = 1;
});
