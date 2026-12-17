// চালান: node scripts/scrape-khobor.mjs
// ফল: public/khobor.json — নিরলস খবর (overall) ফিড। নিরলস অ্যাপের news.json থেকে সম্পূর্ণ আলাদা:
// study ফিল্টার নেই, সব বিভাগ (খেলা/বিনোদন/রাজনীতি/অপরাধসহ), AI সারাংশ নেই (extractive),
// একই খবর একাধিক পত্রিকায় এলে cluster হয়ে একটাই মূল খবর + others-এ বাকি সূত্র।
// কপিরাইট: শিরোনাম + ছোট extractive সারাংশ + সূত্র + মূল লিংক — পুরো খবর কপি হয় না।
// কোনো source fail করলে শুধু ওইটা skip — script কখনো crash করে না।
import fs from "node:fs";
import crypto from "node:crypto";
import * as cheerio from "cheerio";
import { todayDhaka, addDays, diffDays } from "./lib.mjs";

const OUT = "public/khobor.json";
const MAX_NEW = 500;
const PER_SOURCE = 18;
const EXAMINE_CAP = 45;
const KEEP_DAYS = 7;
const FRESH_DAYS = 2;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const CATEGORIES = ["জাতীয়","রাজনীতি","আন্তর্জাতিক","অর্থনীতি","বাণিজ্য","খেলা","বিনোদন","শিক্ষা","চাকরি","প্রযুক্তি","স্বাস্থ্য","অপরাধ","আবহাওয়া","অন্যান্য"];
const today = todayDhaka();

const SOURCES = [
  { name: "প্রথম আলো", channels: [
    { t: "rss", u: "https://www.prothomalo.com/feed" },
    { t: "home", u: "https://www.prothomalo.com/" },
  ] },
  { name: "বিডিনিউজ টোয়েন্টিফোর", channels: [
    { t: "rss", u: "https://bangla.bdnews24.com/rss.xml" },
    { t: "home", u: "https://bangla.bdnews24.com/" },
  ] },
  { name: "আজকের পত্রিকা", channels: [
    { t: "rss", u: "https://www.ajkerpatrika.com/feed" },
    { t: "newsmap", u: "https://www.ajkerpatrika.com/news-sitemap.xml" },
    { t: "home", u: "https://www.ajkerpatrika.com/" },
  ] },
  { name: "সংবাদ", channels: [
    { t: "rss", u: "https://www.sangbad.net.bd/rss.xml" },
    { t: "home", u: "https://www.sangbad.net.bd/" },
  ] },
  { name: "মানবজমিন", channels: [
    { t: "sitemap", u: "https://www.mzamin.com/post-sitemap.xml", path: "/article/" },
    { t: "home", u: "https://www.mzamin.com/" },
  ] },
  { name: "ভোরের কাগজ", channels: [
    { t: "dailymap", tpl: "https://www.bhorerkagoj.net/sitemap/sitemap-daily-{date}.xml" },
    { t: "rss", u: "https://www.bhorerkagoj.com/rss.xml" },
    { t: "home", u: "https://www.bhorerkagoj.net/" },
  ] },
  { name: "নয়াদিগন্ত", channels: [
    { t: "dailymap", tpl: "https://dailynayadiganta.com/sitemap/news/{date}", suffix: ": Daily Naya Diganta (দৈনিক নয়া দিগন্ত)" },
    { t: "home", u: "https://dailynayadiganta.com/" },
  ] },
  { name: "যুগান্তর", channels: [
    { t: "newsmap", u: "https://www.jugantor.com/news_sitemap.xml" },
    { t: "rss", u: "https://www.jugantor.com/rss.xml" },
    { t: "home", u: "https://www.jugantor.com/" },
  ] },
  { name: "সমকাল", channels: [
    { t: "rss", u: "https://samakal.com/rss.xml" },
    { t: "dailymap", tpl: "https://samakal.com/sitemap/sitemap-daily-{date}.xml" },
    { t: "home", u: "https://samakal.com/" },
  ] },
  { name: "ইত্তেফাক", channels: [
    { t: "rss", u: "https://www.ittefaq.com.bd/rss.xml" },
    { t: "newsmap", u: "https://www.ittefaq.com.bd/news_sitemap.xml" },
    { t: "home", u: "https://www.ittefaq.com.bd/" },
  ] },
  { name: "কালের কণ্ঠ", channels: [
    { t: "rss", u: "https://www.kalerkantho.com/rss.xml" },
    { t: "newsmap", u: "https://www.kalerkantho.com/news_sitemap.xml" },
    { t: "home", u: "https://www.kalerkantho.com/" },
  ] },
  { name: "বাংলাদেশ প্রতিদিন", channels: [
    { t: "rss", u: "https://www.bd-pratidin.com/rss.xml" },
    { t: "newsmap", u: "https://www.bd-pratidin.com/news_sitemap.xml" },
    { t: "home", u: "https://www.bd-pratidin.com/" },
  ] },
  { name: "জনকণ্ঠ", channels: [
    { t: "rss", u: "https://www.dailyjanakantha.com/rss.xml" },
    { t: "newsmap", u: "https://www.dailyjanakantha.com/news_sitemap.xml" },
    { t: "home", u: "https://www.dailyjanakantha.com/" },
  ] },
  { name: "ইনকিলাব", channels: [
    { t: "rss", u: "https://www.dailyinqilab.com/rss.xml" },
    { t: "newsmap", u: "https://www.dailyinqilab.com/news_sitemap.xml" },
    { t: "home", u: "https://www.dailyinqilab.com/" },
  ] },
  { name: "জাগো নিউজ ২৪", channels: [
    { t: "rss", u: "https://www.jagonews24.com/rss.xml" },
    { t: "home", u: "https://www.jagonews24.com/" },
  ] },
  { name: "বাংলা ট্রিবিউন", channels: [
    { t: "rss", u: "https://www.banglatribune.com/rss.xml" },
    { t: "newsmap", u: "https://www.banglatribune.com/news_sitemap.xml" },
    { t: "home", u: "https://www.banglatribune.com/" },
  ] },
  { name: "ঢাকা পোস্ট", channels: [
    { t: "rss", u: "https://www.dhakapost.com/rss.xml" },
    { t: "newsmap", u: "https://www.dhakapost.com/news_sitemap.xml" },
    { t: "home", u: "https://www.dhakapost.com/" },
  ] },
  { name: "কালবেলা", channels: [
    { t: "rss", u: "https://www.kalbela.com/rss.xml" },
    { t: "newsmap", u: "https://www.kalbela.com/news_sitemap.xml" },
    { t: "home", u: "https://www.kalbela.com/" },
  ] },
  { name: "দেশ রূপান্তর", channels: [
    { t: "rss", u: "https://www.deshrupantor.com/rss.xml" },
    { t: "newsmap", u: "https://www.deshrupantor.com/news_sitemap.xml" },
    { t: "home", u: "https://www.deshrupantor.com/" },
  ] },
  { name: "সময় নিউজ", channels: [
    { t: "rss", u: "https://www.somoynews.tv/rss.xml" },
    { t: "newsmap", u: "https://www.somoynews.tv/news_sitemap.xml" },
    { t: "home", u: "https://www.somoynews.tv/" },
  ] },
  { name: "একাত্তর", channels: [
    { t: "rss", u: "https://ekattor.tv/rss.xml" },
    { t: "home", u: "https://ekattor.tv/" },
  ] },
  { name: "The Daily Star", lang: "en", channels: [
    { t: "rss", u: "https://www.thedailystar.net/rss.xml" },
    { t: "home", u: "https://www.thedailystar.net/" },
  ] },
  { name: "Dhaka Tribune", lang: "en", channels: [
    { t: "rss", u: "https://www.dhakatribune.com/rss.xml" },
    { t: "rss", u: "https://www.dhakatribune.com/feed" },
    { t: "home", u: "https://www.dhakatribune.com/" },
  ] },
  { name: "The Business Standard", lang: "en", channels: [
    { t: "rss", u: "https://www.tbsnews.net/rss.xml" },
    { t: "home", u: "https://www.tbsnews.net/" },
  ] },
  { name: "বিবিসি বাংলা", channels: [
    { t: "rss", u: "https://feeds.bbci.co.uk/bengali/rss.xml" },
  ] },
  { name: "এনটিভি", channels: [
    { t: "home", u: "https://www.ntvbd.com/" },
    { t: "rss", u: "https://www.ntvbd.com/rss.xml" },
  ] },
  { name: "চ্যানেল আই", channels: [
    { t: "rss", u: "https://www.channelionline.com/rss.xml" },
    { t: "home", u: "https://www.channelionline.com/" },
  ] },
];

const readPrev = () => { try { const j = JSON.parse(fs.readFileSync(OUT, "utf8")); return Array.isArray(j) ? j : (j.items || []); } catch { return []; } };
const idOf = (url) => crypto.createHash("sha1").update(url).digest("hex").slice(0, 12);
const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
const stripTags = (s) => clean(cheerio.load(`<div>${s || ""}</div>`)("div").text());
const normTitle = (t) => clean(t).toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
const dhakaDate = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });

async function get(url) {
  const r = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.text();
}

// --- প্রার্থী সংগ্রহ: channel অনুযায়ী parser ---
// RSS item-এর ছবি (যদি থাকে): media:content/thumbnail, image enclosure, অথবা body HTML-র প্রথম <img> —
// পাওয়া না গেলে পরে article page-এর og:image (articleText/articlePage/articleFull) দিয়ে ভরা হয়।
function rssImage($, $el, bodyHtml) {
  let img = "";
  $el.find("media\\:content, media\\:thumbnail, enclosure").each((_, e) => {
    if (img) return;
    const $e = $(e);
    const u = $e.attr("url") || $e.attr("href") || "";
    const t = $e.attr("type") || "";
    if (/^https?:\/\//.test(u) && (/^image\//i.test(t) || /\.(jpe?g|png|webp)(\?|$)/i.test(u))) img = u;
  });
  if (!img && bodyHtml) {
    const m = String(bodyHtml).match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i);
    if (m) img = m[1];
  }
  return img;
}

function parseRss(xml) {
  const $ = cheerio.load(xml, { xmlMode: true });
  const out = [];
  $("item").each((_, el) => {
    const $el = $(el);
    const title = clean($el.find("title").first().text());
    let link = clean($el.find("link").first().text());
    if (!link) link = clean($el.find("guid").first().text());
    const pub = $el.find("pubDate, date, published, updated").first().text();
    const body = $el.find("content\\:encoded, encoded").first().text() || $el.find("description").first().text() || "";
    const img = rssImage($, $el, body);
    if (title.length >= 12 && /^https?:\/\//.test(link)) out.push({ title, url: link, pubDate: pub ? new Date(pub) : null, rssText: stripTags(body), ...(img ? { img } : {}) });
  });
  if (!out.length) { // Atom
    $("entry").each((_, el) => {
      const $el = $(el);
      const title = clean($el.find("title").first().text());
      const link = $el.find("link[rel=alternate]").attr("href") || $el.find("link").attr("href") || "";
      const pub = $el.find("published, updated").first().text();
      const body = $el.find("content, summary").first().text() || "";
      const img = rssImage($, $el, body);
      if (title.length >= 12 && /^https?:\/\//.test(link)) out.push({ title, url: link, pubDate: pub ? new Date(pub) : null, rssText: stripTags(body), ...(img ? { img } : {}) });
    });
  }
  return out;
}

// Google News sitemap: প্রতিটা <url>-এ loc + news:title + news:publication_date থাকে
function parseNewsMap(xml) {
  const $ = cheerio.load(xml, { xmlMode: true });
  const out = [];
  $("url").each((_, el) => {
    const $el = $(el);
    const link = clean($el.find("loc").first().text());
    const title = clean($el.find("news\\:title").first().text());
    const pub = $el.find("news\\:publication_date").first().text();
    const img = clean($el.find("image\\:loc").first().text());
    if (title.length >= 12 && /^https?:\/\//.test(link)) out.push({ title, url: link, pubDate: pub ? new Date(pub) : null, rssText: "", ...(img ? { img } : {}) });
  });
  return out;
}

// plain urlset sitemap: loc + lastmod; title থাকলে slug থেকে (বাংলা headline-slug), নাহলে article page থেকে আসবে
function slugTitle(url) {
  try {
    const seg = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() || "");
    if (/^\d+$/.test(seg)) return "";
    const t = clean(seg.replace(/[-_]+/g, " "));
    return t.length >= 12 ? t : "";
  } catch { return ""; }
}
function parseSitemap(xml, ch) {
  const $ = cheerio.load(xml, { xmlMode: true });
  const out = [];
  $("url").each((_, el) => {
    const $el = $(el);
    const link = clean($el.find("loc").first().text());
    if (!/^https?:\/\//.test(link)) return;
    if (ch.path && !link.includes(ch.path)) return;
    const lm = $el.find("lastmod").first().text();
    out.push({ title: slugTitle(link), url: link, pubDate: lm ? new Date(lm) : null, rssText: "" });
  });
  return out;
}

// WordPress REST: title/excerpt/content সরাসরি JSON-এই থাকে
function parseWpJson(txt) {
  const posts = JSON.parse(txt);
  if (!Array.isArray(posts)) return [];
  const out = [];
  for (const p of posts) {
    const title = stripTags(p?.title?.rendered || "");
    const link = p?.link || "";
    const body = stripTags(p?.content?.rendered || "") || stripTags(p?.excerpt?.rendered || "");
    if (title.length >= 12 && /^https?:\/\//.test(link)) out.push({ title, url: link, pubDate: p?.date ? new Date(p.date) : null, rssText: body });
  }
  return out;
}

async function fromHome(homeUrl) {
  const html = await get(homeUrl);
  const $ = cheerio.load(html);
  const host = new URL(homeUrl).hostname.replace(/^www\./, "");
  const seen = new Set(), out = [];
  $("a[href]").each((_, a) => {
    const title = clean($(a).text());
    if (title.length < 25 || title.length > 180) return;
    let href; try { href = new URL($(a).attr("href"), homeUrl).href; } catch { return; }
    if (!href.includes(host) || seen.has(href)) return;
    if (/\/(video|photo|live|tag|topic|author|category|archive|search)/i.test(href)) return;
    seen.add(href);
    out.push({ title, url: href, pubDate: null, rssText: "" });
  });
  return out.slice(0, 30);
}

async function collectCandidates(src) {
  for (const ch of src.channels) {
    try {
      let items = [];
      if (ch.t === "rss") items = parseRss(await get(ch.u));
      else if (ch.t === "newsmap") items = parseNewsMap(await get(ch.u));
      else if (ch.t === "sitemap") items = parseSitemap(await get(ch.u), ch);
      else if (ch.t === "wpjson") items = parseWpJson(await get(ch.u));
      else if (ch.t === "dailymap") {
        const seen = new Set();
        for (const back of [0, 1, 2]) {
          const u = ch.tpl.replace("{date}", addDays(today, -back));
          try {
            for (const it of parseSitemap(await get(u), ch)) {
              if (seen.has(it.url)) continue;
              seen.add(it.url);
              if (!it.pubDate) it.pubDate = new Date(`${addDays(today, -back)}T12:00:00+06:00`);
              items.push(it);
            }
          } catch { /* ওই দিনের ফাইল না থাকলে পরের দিন */ }
          if (items.length >= 40) break;
        }
        items.sort((a, b) => (a.pubDate < b.pubDate ? 1 : -1));
      }
      else if (ch.t === "home") items = await fromHome(ch.u);
      if (items.length) { console.log(`  channel ok (${src.name}): ${ch.t}`); return items.slice(0, 40); }
    } catch (e) { console.warn(`  channel fail (${src.name}/${ch.t}):`, e.message); }
  }
  return [];
}

// --- article-এর মূল লেখা ---
async function articleText(cand) {
  if (cand.rssText && cand.rssText.length >= 200) return cand.rssText.slice(0, 6000);
  try {
    const $ = cheerio.load(await get(cand.url));
    if (!cand.img) { const og = $('meta[property="og:image"]').attr("content"); if (og && /^https?:\/\//.test(og)) cand.img = og; }
    $("script, style, nav, header, footer, aside, form, iframe, noscript").remove();
    const paras = [];
    $("article p, main p, .content p, p").each((_, p) => {
      const t = clean($(p).text());
      if (t.length >= 40 && !paras.includes(t)) paras.push(t);
    });
    const text = paras.join("\n");
    if (text.length >= 200) return text.slice(0, 6000);
  } catch (e) { console.warn("  article fail:", e.message); }
  return (cand.rssText || "").slice(0, 6000);
}

// sitemap candidate-এর title না থাকলে article page থেকে og:title + লেখা এক fetch-এ
function cleanPageTitle(t, suffix) {
  let out = clean(t).normalize("NFC");
  if (suffix) {
    const suf = suffix.normalize("NFC");
    if (out.endsWith(suf)) out = out.slice(0, -suf.length);
    else { const i = out.indexOf(suf); if (i > 12) out = out.slice(0, i); }
  }
  if (out.includes(" | ")) out = out.split(" | ")[0];
  return clean(out);
}
async function articlePage(cand, suffix) {
  try {
    const $ = cheerio.load(await get(cand.url));
    let title = $('meta[property="og:title"]').attr("content") || $("title").first().text() || $("h1").first().text() || "";
    title = cleanPageTitle(title, suffix);
    const og = $('meta[property="og:image"]').attr("content");
    const img = og && /^https?:\/\//.test(og) ? og : "";
    $("script, style, nav, header, footer, aside, form, iframe, noscript").remove();
    const paras = [];
    $("article p, main p, .content p, p").each((_, p) => {
      const t = clean($(p).text());
      if (t.length >= 40 && !paras.includes(t)) paras.push(t);
    });
    return { title, text: paras.join("\n").slice(0, 6000), img };
  } catch { return { title: "", text: "", img: "" }; }
}

const CAT_KEYS = [
  ["বিনোদন", /সিনেমা|চলচ্চিত্র|অভিনেতা|অভিনেত্রী|গান|সংগীত|নাটক|ওয়েব সিরিজ|তারকা|শোবিজ|ট্রেলার|মুক্তি পেল|কনসার্ট/i],
  ["রাজনীতি", /বিএনপি|আওয়ামী লীগ|জামায়াত|এনসিপি|নির্বাচন|ভোট|সংসদ|মন্ত্রী|প্রধানমন্ত্রী|রাজনীতি|দলীয়|কর্মসূচি|সমাবেশ|মিছিল/i],
  ["শিক্ষা", /শিক্ষার্থী|বিশ্ববিদ্যালয়|কলেজ|স্কুল|মাদ্রাসা|পরীক্ষার ফল|ভর্তি|এসএসসি|এইচএসসি|শিক্ষক|পাঠ্যবই|বৃত্তি/i],
  ["অপরাধ", /গ্রেপ্তার|আটক|হত্যা|খুন|ধর্ষণ|ডাকাতি|ছিনতাই|মামলা|রিমান্ড|অভিযুক্ত|আসামি|পুলিশের অভিযান|মাদক/i],
  ["আবহাওয়া", /আবহাওয়া|বৃষ্টি|ঝড়|ঘূর্ণিঝড়|শৈত্যপ্রবাহ|তাপমাত্রা|কুয়াশা|বন্যা|নিম্নচাপ|বজ্রপাত/i],
  ["খেলা", /ক্রিকেট|ফুটবল|ম্যাচ|টুর্নামেন্ট|আইপিএল|বিপিএল|খেলোয়াড়|গোল|উইকেট|সাকিব|তামিম|মেসি|রোনালদো|হকি|টেনিস|অলিম্পিক/i],
  ["বাণিজ্য", /বাণিজ্য|আমদানি|রপ্তানি|শেয়ারবাজার|পুঁজিবাজার|বাজারদর|(?<!কক্স)বাজার|ব্যবসায়ী|ব্যবসা|কোম্পানি|মেলা|শুল্ক|এলসি|ঋণপত্র|গার্মেন্টস|তৈরি পোশাক/i],
  ["অর্থনীতি", /ব্যাংক|টাকা|ডলার|মূল্যস্ফীতি|বাজেট|অর্থনীতি|বিনিয়োগ|রেমিট্যান্স|প্রবৃদ্ধি|জিডিপি|রাজস্ব|মুদ্রানীতি|কেন্দ্রীয় ব্যাংক|সুদের হার|রিজার্ভ/i],
  ["প্রযুক্তি", /রোবট|কৃত্রিম বুদ্ধিমত্তা|এআই|মোবাইল|ইন্টারনেট|সফটওয়্যার|প্রযুক্তি|স্মার্টফোন|অ্যাপ|সাইবার|ডিজিটাল|উপগ্রহ/i],
  ["স্বাস্থ্য", /হাসপাতাল|রোগী|চিকিৎসা|ভাইরাস|রোগ|স্বাস্থ্য|ডেঙ্গু|এমপক্স|মাঙ্কিপক্স|টিকা|ঔষধ|ওষুধ|আইসোলেশন/i],
  ["চাকরি", /নিয়োগ|বিজ্ঞপ্তি|চাকরি|আবেদন|পরীক্ষা|বিসিএস|প্রার্থী|পদে|জনবল/i],
  ["আন্তর্জাতিক", /যুক্তরাষ্ট্র|চীন|ভারত|পাকিস্তান|রাশিয়া|ইউক্রেন|জাতিসংঘ|মিয়ানমার|ইসরায়েল|গাজা|ট্রাম্প|বিশ্ব|আন্তর্জাতিক|যুক্তরাজ্য|জাপান/i],
];
function guessCategory(title, text) {
  const t = `${title} ${(text || "").slice(0, 800)}`;
  let best = "জাতীয়", score = 0;
  for (const [cat, re] of CAT_KEYS) { const n = (t.match(re) || []).length; if (n > score) { score = n; best = cat; } }
  return fixCategory(title, text, best);
}

const PROTEST_KEYS = /কোটা|আন্দোলন|বিক্ষোভ|মানববন্ধন|অবরোধ|হরতাল|প্রেসক্লাব|সাংবাদিক|শিক্ষার্থী|ছাত্রছাত্রী|ছাত্রদল|ছাত্রলীগ|ছাত্রশিবির/;
const JOB_STRONG = /নিয়োগ বিজ্ঞপ্তি|চাকরির বিজ্ঞপ্তি|জনবল নিয়োগ|পদে নিয়োগ|নিয়োগ দেওয়া হবে|আবেদনের শেষ|আবেদনপত্র|শূন্য পদ|পদসংখ্যা/;
const TRADE_STRONG_KEYS = /বাণিজ্য|আমদানি|রপ্তানি|শেয়ারবাজার|পুঁজিবাজার|বাজারদর|শুল্ক|ঋণপত্র|গার্মেন্টস|তৈরি পোশাক|ব্যবসায়ী|ব্যবসা প্রতিষ্ঠান|কোম্পানির মুনাফা/;
const ECON_KEYS = /ব্যাংক|বাজেট|মূল্যস্ফীতি|মুদ্রানীতি|রিজার্ভ|রেমিট্যান্স|জিডিপি|সুদের হার|কেন্দ্রীয় ব্যাংক/;
function fixCategory(title, text, cat) {
  if (cat === "সম্পাদকীয়" || cat === "বিশ্লেষণ") return cat;
  const t = String(title || "");
  const full = `${t} ${(text || "").slice(0, 1200)}`;
  if (PROTEST_KEYS.test(t) && !JOB_STRONG.test(t)) return "জাতীয়";
  if (cat === "চাকরি" && !JOB_STRONG.test(full)) return "জাতীয়";
  if (cat === "বাণিজ্য" && !TRADE_STRONG_KEYS.test(t) &&
      (full.match(new RegExp(TRADE_STRONG_KEYS.source, "g")) || []).length < 2)
    return ECON_KEYS.test(full) ? "অর্থনীতি" : "জাতীয়";
  return cat;
}

function ensureBalanced(s) {
  const t = String(s || "");
  const n = (t.match(/\*\*/g) || []).length;
  return n % 2 === 0 ? t : t.replace(/\*\*/g, "");
}

// extractive fallback-এর জন্য সতর্ক auto-bold: শুধু একক সংখ্যাগত তথ্য (%, কোটি, টাকা, জন, সাল/তারিখ)
// সর্বোচ্চ ৩টি span; অনিশ্চিত হলে plain-ই থাকে, কখনো unbalanced marker হয় না।
function autoBold(text) {
  let out = String(text || ""), spans = 0;
  if (out.includes("**")) return ensureBalanced(out);
  const patterns = [
    /[\d০-৯][\d০-৯,.\/–-]*\s*(?:%|শতাংশ|কোটি|লাখ|হাজার|টাকা|জন|টি|বার|গুণ|বছর|মাস|দিন)/g,
    /(?:১৯|২০)[\d০-৯]{2}\s*সাল/g,
    /[\d০-৯]{1,2}\s*(?:জানুয়ারি|ফেব্রুয়ারি|মার্চ|এপ্রিল|মে|জুন|জুলাই|আগস্ট|সেপ্টেম্বর|অক্টোবর|নভেম্বর|ডিসেম্বর)/g,
  ];
  for (const re of patterns) {
    if (spans >= 3) break;
    out = out.replace(re, (m) => (spans >= 3 ? m : (spans++, `**${m}**`)));
  }
  return ensureBalanced(out);
}

function extractiveSummary(text, title, targetWords = 55, capWords = 70) {
  const body = clean(text).replace(/^(বাংলাদেশ|ঢাকা)\s*[:|]\s*/i, "");
  const sentences = body.split(/(?<=।)\s+|(?<=\.)\s+/).map((s) => s.trim()).filter((s) => s.length >= 25);
  let out = "";
  for (const s of sentences) {
    if (out && out.split(/\s+/).length >= targetWords) break;
    if (s === title) continue;
    out = out ? `${out} ${s}` : s;
    if (out.split(/\s+/).length >= targetWords + 10) break;
  }
  if (!out) out = body.split(/\s+/).slice(0, 60).join(" ");
  const words = out.split(/\s+/);
  if (words.length > capWords) out = words.slice(0, capWords).join(" ") + "…";
  return autoBold(out);
}


// --- একই খবর cluster: শিরোনামের শব্দ মিলিয়ে ---
const STOP = new Set(["করে","হয়ে","হয়েছে","হবে","থেকে","জন্য","সঙ্গে","নিয়ে","বলে","আর","এবং","কি","কী","না","নয়","এক","দুই","আজ","গত","the","and","for","with","from","that","this","will","has","have","after","over"]);
const tokens = (t) => new Set(clean(t).toLowerCase().replace(/[\p{P}\p{S}]/gu, " ").split(/\s+/).filter((w) => w.length >= 3 && !STOP.has(w)));
function similar(a, b) {
  const A = tokens(a), B = tokens(b);
  if (!A.size || !B.size) return false;
  let inter = 0; for (const w of A) if (B.has(w)) inter++;
  const j = inter / (A.size + B.size - inter);
  return j >= 0.42 || (inter >= 4 && inter / Math.min(A.size, B.size) >= 0.7);
}
function cluster(items) {
  const sorted = [...items].sort((x, y) => y.ts - x.ts);
  const used = new Set(), out = [];
  for (const it of sorted) {
    if (used.has(it.id)) continue;
    used.add(it.id);
    const others = [];
    for (const o of sorted) {
      if (used.has(o.id) || o.source === it.source) continue;
      if (Math.abs(o.ts - it.ts) > 48 * 3600e3) continue;
      if (similar(it.title, o.title)) { used.add(o.id); others.push({ source: o.source, url: o.url, title: o.title, ts: o.ts }); if (!it.img && o.img) it.img = o.img; if (!it.summary && o.summary) it.summary = o.summary; }
    }
    const ageH = Math.max(0, (Date.now() - it.ts) / 3600e3);
    const score = Math.round((others.length * 30 + Math.max(0, 48 - ageH) + (it.img ? 5 : 0)) * 10) / 10;
    out.push({ ...it, others, score });
  }
  return out.sort((a, b) => b.ts - a.ts);
}

// ছবিহীন খবরের backfill: কিছু উৎসের feed/sitemap-এ ছবি থাকে না (যুগান্তর news sitemap,
// চ্যানেল আই RSS) — খবরের পেজের og:image তুলে আনা হয়। শুধু ছবিহীনদের জন্য, সমান্তরালে,
// ছোট timeout-এ, সর্বোচ্চ ৮০টা; ব্যর্থ হলে (যেমন Cloudflare 403) খবরটা ছবি ছাড়াই থাকে।
async function backfillImages(items) {
  const targets = items.filter((i) => !i.img).sort((a, b) => b.ts - a.ts).slice(0, 80);
  if (!targets.length) return;
  let filled = 0;
  const queue = [...targets];
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (queue.length) {
      const it = queue.shift();
      try {
        // og:image তোলার জন্য facebookexternalhit UA — যুগান্তরের মতো Cloudflare-আটকানো
        // সাইটও এই crawler-কে og ট্যাগসহ পেজ দেয় (robots.txt-এ Allow করা)
        const r = await fetch(it.url, { headers: { "User-Agent": "facebookexternalhit/1.1" }, signal: AbortSignal.timeout(8000) });
        if (!r.ok) continue;
        const $ = cheerio.load(await r.text());
        const og = $('meta[property="og:image"]').attr("content") || $('meta[name="twitter:image"]').attr("content") || "";
        if (/^https?:\/\//.test(og)) { it.img = og; filled++; }
        if (!it.summary) {
          const desc = clean($('meta[property="og:description"]').attr("content") || "");
          if (desc.length >= 30) it.summary = autoBold(desc.slice(0, 400));
        }
      } catch { /* ছবি ছাড়াই থাকবে */ }
    }
  }));
  console.log(`image backfill: ${filled}/${targets.length} filled`);
}

async function main() {
  const prev = readPrev();
  const knownUrls = new Set();
  const flatPrev = [];
  for (const it of prev) { knownUrls.add(it.url); flatPrev.push({ ...it, others: undefined, score: undefined }); for (const o of it.others || []) { knownUrls.add(o.url); flatPrev.push({ _other: 1, id: idOf(o.url), date: dhakaDate(o.ts), ts: o.ts, title: o.title, summary: "", category: it.category, source: o.source, url: o.url }); } }
  const fresh = [];
  async function runSource(src) {
    const cands = await collectCandidates(src);
    let added = 0, examined = 0;
    for (const cand of cands) {
      if (added >= PER_SOURCE || examined >= EXAMINE_CAP || fresh.length >= MAX_NEW) break;
      if (!cand.url || knownUrls.has(cand.url)) continue;
      if (cand.pubDate && !isNaN(cand.pubDate) && diffDays(today, dhakaDate(cand.pubDate)) > FRESH_DAYS) continue;
      examined++;
      let title = clean(cand.title), text = "";
      if (title.length < 12) {
        const page = await articlePage(cand, src.channels.find((c) => c.suffix)?.suffix);
        title = page.title; text = page.text; if (page.img && !cand.img) cand.img = page.img;
        if (title.length < 12) continue;
      }
      if (!text) text = await articleText(cand);
      let summary = extractiveSummary(text, title, 45, 60);
      if (!summary || summary.length < 30) summary = clean(cand.rssText || "").slice(0, 280);
      const ts = cand.pubDate && !isNaN(cand.pubDate) ? cand.pubDate.getTime() : Date.now();
      fresh.push({ id: idOf(cand.url), date: dhakaDate(ts), ts, title, summary, category: guessCategory(title, text), source: src.name, url: cand.url, ...(cand.img ? { img: cand.img } : {}) });
      knownUrls.add(cand.url); added++;
    }
    console.log(`${src.name}: +${added}`);
  }
  const queue = [...SOURCES];
  await Promise.all(Array.from({ length: 6 }, async () => { while (queue.length && fresh.length < MAX_NEW) await runSource(queue.shift()); }));
  const cutoff = Date.now() - KEEP_DAYS * 86400e3;
  const byUrl = new Map();
  for (const it of [...flatPrev, ...fresh]) if (it.ts >= cutoff && it.summary !== undefined) byUrl.set(it.url, it);
  // summary-ছাড়া পুরনো others-কে মূল হিসেবে রাখা হয় না (শুধু dedupe-এর জন্য ছিল)
  const all = [...byUrl.values()].filter((i) => !i._other);
  await backfillImages(all);
  const items = cluster(all).slice(0, 1200);
  const out = { updatedAt: new Date().toISOString(), sources: SOURCES.map((s) => s.name), items };
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log(`khobor.json: ${items.length} clustered items (${fresh.length} new), sources ${SOURCES.length}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
