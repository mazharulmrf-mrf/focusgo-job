// চালান: node scripts/scrape-news.mjs
// ফল: public/news.json — StudyPlano Current Affairs ফিড: [{id, date, ts, title, summary, category, studyScore, source, url, img?}]
// img (ছবি) থাকলে তবেই field থাকে: RSS media/enclosure/body-<img>, নাহলে article page-এর og:image — অতিরিক্ত fetch ছাড়াই।
// যতগুলো বড় বাংলা/ইংরেজি পত্রিকা পারা যায়, সবগুলোই source — প্রতিটার সবচেয়ে নির্ভরযোগ্য machine-readable
// channel ব্যবহার হয়: RSS → Google News sitemap → WordPress wp-json → dated sitemap → হোমপেজ।
// article পড়ে ~৬০ শব্দের সারাংশ বানায় (ANTHROPIC_API_KEY থাকলে Claude, নাহলে extractive fallback)।
// ইংরেজি পত্রিকার সারাংশও বাংলায় হয় (AI দিয়ে); AI না থাকলে ইংরেজি item skip করা হয়।
// এরপর আলাদা editorial pass-এ পত্রিকাগুলোর সম্পাদকীয় (category "সম্পাদকীয়") ও মতামত/বিশ্লেষণ
// (category "বিশ্লেষণ") পাতা থেকে আরও কিছু লেখা একই ফাইলে যোগ হয় — সারাংশে মূল বক্তব্য/যুক্তি থাকে।
// কোনো source fail করলে শুধু ওইটা skip — script কখনো crash করে না।
import fs from "node:fs";
import crypto from "node:crypto";
import * as cheerio from "cheerio";
import { todayDhaka, addDays, diffDays } from "./lib.mjs";

const OUT = "public/news.json";
const MAX_NEW = 80;        // প্রতি run-এ সর্বোচ্চ নতুন আইটেম (সব source মিলিয়ে, trim-এর পর)
const PER_SOURCE = 6;      // প্রতি পত্রিকা থেকে সর্বোচ্চ নতুন
const EXAMINE_CAP = 25;    // প্রতি পত্রিকার সর্বোচ্চ কয়টা candidate যাচাই হবে
const KEEP_DAYS = 45;      // এত দিনের পুরনো খবর ফাইলে থাকবে
const FRESH_DAYS = 4;      // feed-এ এর চেয়ে পুরনো item নেবে না
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const CATEGORIES = ["জাতীয়", "আন্তর্জাতিক", "অর্থনীতি", "বাণিজ্য", "খেলা", "প্রযুক্তি", "স্বাস্থ্য", "চাকরি", "অন্যান্য"];
const today = todayDhaka();
const HAS_AI = !!process.env.ANTHROPIC_API_KEY;

// channel type: rss | newsmap (Google News sitemap: title+date থাকে) | sitemap (plain urlset; title slug/article থেকে)
//             | dailymap ({date} template-এ দৈনিক sitemap ফাইল) | wpjson | home (হোমপেজের headline link)
// যেসব host এই VM থেকে 403/000 দেয়, সেগুলোর channel-ও রাখা আছে — Actions-এর IP থেকে চলতে পারে; fail হলে silent skip।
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
];

// --- সম্পাদকীয় / বিশ্লেষণ pass-এর config ---
// cat: "সম্পাদকীয়" = পত্রিকার নিজের (স্বাক্ষরবিহীন) সম্পাদকীয়; "বিশ্লেষণ" = স্বাক্ষরিত কলাম/মতামত/বিশ্লেষণ;
// "auto" = article-এর byline দেখে ঠিক হবে (byline-এ "সম্পাদকীয়"/"editorial" থাকলে সম্পাদকীয়, নাহলে বিশ্লেষণ)।
// via: "pa" = প্রথম আলোর পাতার embedded JSON; "links" = section পাতার <a> link; "rss" = section RSS feed।
// path থাকলে শুধু ওই path-যুক্ত article link নেবে। যেসব host এই VM থেকে 403 দেয়, সেগুলো Actions-এ চলতে পারে — fail হলে silent skip।
// lang: "en" হলে সারাংশ AI দিয়ে বাংলায় হবে; AI না থাকলে ওই source-এর editorial item নেওয়া হয় না।
const ED_MAX_NEW = 10;     // প্রতি run-এ সম্পাদকীয়+বিশ্লেষণ মিলিয়ে সর্বোচ্চ নতুন
const ED_PER_SOURCE = 2;   // প্রতি পত্রিকা থেকে category-প্রতি (সম্পাদকীয়/বিশ্লেষণ আলাদা bucket) সর্বোচ্চ
const ED_FRESH_DAYS = 5;   // এর চেয়ে পুরনো লেখা নেবে না (তারিখ জানা থাকলে)
const ED_SOURCES = [
  { name: "প্রথম আলো", sections: [
    { url: "https://www.prothomalo.com/opinion/editorial", via: "pa", prefix: "opinion/editorial/", cat: "সম্পাদকীয়" },
    { url: "https://www.prothomalo.com/opinion/column", via: "pa", prefix: "opinion/column/", cat: "বিশ্লেষণ" },
  ] },
  { name: "বিডিনিউজ টোয়েন্টিফোর", sections: [
    { url: "https://bangla.bdnews24.com/opinion", via: "links", path: "/opinion/", cat: "বিশ্লেষণ" },
  ] },
  { name: "যুগান্তর", sections: [
    { url: "https://www.jugantor.com/tp-editorial", via: "links", path: "/editorial", cat: "সম্পাদকীয়" },
    { url: "https://www.jugantor.com/editorial", via: "links", path: "/editorial", cat: "বিশ্লেষণ" },
  ] },
  { name: "ইত্তেফাক", sections: [
    { url: "https://www.ittefaq.com.bd/opinion", via: "links", path: "/opinion/", cat: "auto" },
  ] },
  { name: "কালের কণ্ঠ", sections: [
    { url: "https://www.kalerkantho.com/editorial", via: "links", path: "/editorial", cat: "সম্পাদকীয়" },
    { url: "https://www.kalerkantho.com/opinion", via: "links", path: "/opinion/", cat: "বিশ্লেষণ" },
  ] },
  { name: "বাংলাদেশ প্রতিদিন", sections: [
    { url: "https://www.bd-pratidin.com/editorial", via: "links", path: "/editorial", cat: "সম্পাদকীয়" },
    { url: "https://www.bd-pratidin.com/opinion", via: "links", path: "/opinion/", cat: "বিশ্লেষণ" },
  ] },
  { name: "আজকের পত্রিকা", sections: [
    { url: "https://www.ajkerpatrika.com/opinion", via: "links", path: "/opinion", cat: "auto" },
  ] },
  { name: "সংবাদ", sections: [
    { url: "https://www.sangbad.net.bd/opinion", via: "links", path: "/opinion", cat: "auto" },
  ] },
  { name: "The Daily Star", lang: "en", sections: [
    { url: "https://www.thedailystar.net/opinion/rss.xml", via: "rss", cat: "auto" },
  ] },
  { name: "The Business Standard", lang: "en", sections: [
    { url: "https://www.tbsnews.net/opinion", via: "links", path: "/opinion", cat: "auto" },
  ] },
  { name: "Dhaka Tribune", lang: "en", sections: [
    { url: "https://www.dhakatribune.com/opinion", via: "links", path: "/opinion", cat: "auto" },
  ] },
];

const read = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return []; } };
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
    if (title.length >= 12 && /^https?:\/\//.test(link)) out.push({ title, url: link, pubDate: pub ? new Date(pub) : null, rssText: "" });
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
  if (cand.rssText && cand.rssText.length >= 500) return cand.rssText.slice(0, 6000);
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

// --- সারাংশ: Claude (scrape-jobs.mjs-এর extractWithAI প্যাটার্ন), নাহলে extractive ---
// সারাংশ সবসময় বাংলায় — মূল লেখা ইংরেজি হলেও (lang="en") বাংলায় মূল পয়েন্ট দিতে বলা হয়।
async function summarizeWithAI(title, text, lang = "bn") {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key || !text) return null;
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 500, messages: [{ role: "user", content:
        `নিচের ${lang === "en" ? "ইংরেজি " : ""}সংবাদের শুধু মূল পয়েন্টগুলো দিয়ে ৫০–৭০ শব্দের একটি সারাংশ লিখুন (অবশ্যই বাংলায়, নিজের ভাষায়, কোনো ভূমিকা/মন্তব্য নয় — শুধু তথ্য: কী ঘটেছে, কোথায়, কারা জড়িত, কেন গুরুত্বপূর্ণ)।\n` +
        `গুরুত্বপূর্ণ তথ্যগুলো **bold** আকারে চিহ্নিত করুন: মূল নাম, সংখ্যা/পরিসংখ্যান, তারিখ, সিদ্ধান্ত/ফলাফল — পুরো সারাংশে মাত্র ২–৪টি **...** span রাখুন; কখনো পুরো বাক্য bold করবেন না, পুরো সারাংশও নয়।\n` +
        `সঙ্গে এই খবরটির পড়াশোনা/পরীক্ষা-প্রাসঙ্গিকতা ০–৩ স্কেলে "score" হিসেবে দিন: ৩ = সরাসরি পরীক্ষা-প্রাসঙ্গিক (সরকারি নীতি/সিদ্ধান্ত, অর্থনীতি/বাণিজ্য/ব্যাংক, আন্তর্জাতিক বড় ঘটনা, বিজ্ঞান/প্রযুক্তি, পুরস্কার/সম্মাননা, নিয়োগ/শিক্ষা), ২ = সাধারণভাবে কাজের সাধারণ জ্ঞান (জাতীয় বড় খবর, খেলার বড় অর্জন, পরিবেশ/স্বাস্থ্য), ১ = সাধারণ খবর, ০ = পড়াশোনায় কম মূল্যের (দুর্ঘটনা, অপরাধ, স্থানীয় ছোট ঘটনা, বিনোদন গুজব)।\n` +
        `শিরোনাম: ${title}\nলেখা:\n${text.slice(0, 5000)}\n` +
        `category বাছাইয়ে খেয়াল রাখুন: বাণিজ্য = বাণিজ্য/ব্যবসা/বাজার/আমদানি-রপ্তানি/শেয়ারবাজার/কোম্পানি-সংক্রান্ত খবর; অর্থনীতি = সামষ্টিক নীতি/বাজেট/মুদ্রাস্ফীতি/ব্যাংক-নীতি। কোটা/আন্দোলন/শিক্ষার্থী/প্রেসক্লাব/সাংবাদিক-সংক্রান্ত খবর জাতীয় (কখনো বাণিজ্য বা চাকরি নয়); চাকরি শুধু আসল নিয়োগ বিজ্ঞপ্তি/জনবল নিয়োগের খবরে।\n` +
        `শুধু JSON দিন (অন্য কিছু নয়): {"summary": "...", "category": "...", "score": 0} — category অবশ্যই এই তালিকার একটি হবে: ${CATEGORIES.join(" / ")}` }] }),
      signal: AbortSignal.timeout(45000),
    });
    if (!r.ok) { console.warn("AI error", r.status); return null; }
    const j = await r.json();
    const raw = j.content?.map((c) => c.text || "").join("") || "";
    const parsed = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
    if (!parsed.summary || parsed.summary.length < 40) return null;
    const category = fixCategory(title, text, CATEGORIES.includes(parsed.category) ? parsed.category : guessCategory(title, text));
    const sc = Number(parsed.score);
    const score = Number.isFinite(sc) ? Math.min(3, Math.max(0, Math.round(sc))) : studyScoreFor(title, text, category);
    return { summary: ensureBalanced(clean(parsed.summary)), category, score };
  } catch { return null; }
}

const CAT_KEYS = [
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

// Category guard (2026-12-15): AI/heuristic ভুল tag ঠিক করা — কোটা আন্দোলনের খবরে
// বাণিজ্য আর প্রেসক্লাবের খবরে চাকরি এসেছিল। চাকরি শুধু আসল নিয়োগ বিজ্ঞপ্তিতে,
// বাণিজ্য শুধু শক্তিশালী বাণিজ্য keyword-এ (শিরোনামে, অথবা লেখায় অন্তত ২ বার)।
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

// --- studyScore (০–৩): পরীক্ষা/পড়াশোনায় খবরটার মূল্য — app study-valuable খবর আগে দেখায়।
// AI score না দিলে বা AI না থাকলে এই heuristic: category + শিরোনামের keyword দেখে ঠিক হয়।
const SCORE_STRONG_CATS = ["অর্থনীতি", "বাণিজ্য", "আন্তর্জাতিক", "প্রযুক্তি", "সম্পাদকীয়", "বিশ্লেষণ", "চাকরি"];
const SCORE3_KEYS = /ব্যাংক|বাজেট|মুদ্রানীতি|নীতি|সিদ্ধান্ত|রিজার্ভ|মূল্যস্ফীতি|রেমিট্যান্স|রপ্তানি|আমদানি|জিডিপি|প্রবৃদ্ধি|সুদের হার|ঋণ|বিনিয়োগ|শেয়ারবাজার|পুঁজিবাজার|আইএমএফ|বিশ্বব্যাংক|নিয়োগ|বিসিএস|ভর্তি|পুরস্কার|নোবেল|সম্মাননা|জাতিসংঘ|চুক্তি|সমঝোতা|স্যাটেলাইট|মহাকাশ|গবেষণা|শিক্ষা|বিশ্ববিদ্যালয়|এসএসসি|এইচএসসি|বৃত্তি|স্কলারশিপ/;
const SCORE0_KEYS = /দুর্ঘটনা|অগ্নিকাণ্ড|আগুন|নিহত|আহত|গ্রেপ্তার|আটক|রিমান্ড|মামলা|হত্যা|খুন|ধর্ষণ|ডাকাতি|ছিনতাই|লাশ|মরদেহ|আত্মহত্যা|বজ্রপাত|নৌকাডুবি|ভূমিধস|বিদ্যুৎস্পৃষ্ট/;
const SCORE_SPORT_BIG = /রেকর্ড|বিশ্বকাপ|চ্যাম্পিয়ন|শিরোপা|স্বর্ণ|অলিম্পিক|ঐতিহাসিক জয়|বড় জয়/;
function studyScoreFor(title, text, category) {
  const t = `${title} ${(text || "").slice(0, 600)}`;
  if (SCORE_STRONG_CATS.includes(category)) return SCORE3_KEYS.test(t) ? 3 : 2;
  if (SCORE0_KEYS.test(t)) return 0;
  if (category === "খেলা") return SCORE_SPORT_BIG.test(t) ? 2 : 1;
  if (SCORE3_KEYS.test(t)) return 2; // জাতীয়/স্বাস্থ্য/অন্যান্য-তে নীতি/সিদ্ধান্ত-জাতীয় বড় খবর = কাজের GK
  return 1;
}

// --- bold: সারাংশের গুরুত্বপূর্ণ তথ্য **...** দিয়ে চিহ্নিত থাকে (app render করে) ---
// চূড়ান্ত সারাংশে ** অবশ্যই জোড়ায় (even) থাকতে হবে — বেজোড় হলে সব marker সরিয়ে plain রাখা হয়।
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

// --- সম্পাদকীয় / বিশ্লেষণ: প্রার্থী সংগ্রহ ---
// প্রথম আলো: section পাতার embedded JSON-এ প্রতিটা story-র "headline","slug","last-published-at" পরপর থাকে (slash \u002F escape করা থাকতে পারে)
function paStories(html, prefix) {
  const out = [];
  const re = /"headline":"((?:[^"\\]|\\.)*)","slug":"(opinion(?:\\u002F|\/)[a-z-]+(?:\\u002F|\/)[a-z0-9]+)","last-published-at":(\d+)/g;
  let m;
  while ((m = re.exec(html)) && out.length < 12) {
    const slug = m[2].replace(/\\u002F/g, "/");
    if (!slug.startsWith(prefix)) continue;
    let title; try { title = clean(JSON.parse(`"${m[1]}"`)); } catch { continue; }
    if (title.length < 12) continue;
    out.push({ title, url: `https://www.prothomalo.com/${slug}`, pubDate: new Date(Number(m[3])), rssText: "" });
  }
  return out;
}

// সাধারণ section পাতা: article link গুলো (section index বাদে, চাইলে path মিলিয়ে)
async function sectionLinks(sec) {
  const html = await get(sec.url);
  const $ = cheerio.load(html);
  const host = new URL(sec.url).hostname.replace(/^www\./, "");
  const basePath = new URL(sec.url).pathname.replace(/\/$/, "");
  const seen = new Set(), out = [];
  $("a[href]").each((_, a) => {
    const title = clean($(a).text());
    if (title.length < 15 || title.length > 180) return;
    let href; try { href = new URL($(a).attr("href"), sec.url).href; } catch { return; }
    let u; try { u = new URL(href); } catch { return; }
    if (!u.hostname.replace(/^www\./, "").includes(host)) return;
    if (sec.path && !u.pathname.includes(sec.path)) return;
    if (u.pathname.replace(/\/$/, "") === basePath) return;
    if (/\/(video|photo|live|tag|topic|author|category|archive|search)/i.test(href)) return;
    if (seen.has(href)) return;
    seen.add(href);
    out.push({ title, url: href, pubDate: null, rssText: "" });
  });
  return out.slice(0, 12);
}


// article পাতা থেকে লেখা + প্রকাশের তারিখ + byline (সম্পাদকীয় pass-এর জন্য)
async function articleFull(cand) {
  try {
    const html = await get(cand.url);
    const $ = cheerio.load(html);
    let pub = $('meta[property="article:published_time"]').attr("content")
      || $('meta[name="publish-date"], meta[name="date"]').attr("content")
      || $("time[datetime]").first().attr("datetime") || null;
    if (!pub) { const m = html.match(/"datePublished"\s*:\s*"([^"]+)"/); if (m) pub = m[1]; }
    let author = clean($('meta[name="author"]').attr("content") || "");
    if (!author) { const m = html.match(/"author"\s*:\s*(?:\{\s*"name"\s*:\s*"([^"]+)"|"([^"]+)")/); if (m) author = clean(m[1] || m[2]); }
    if (!author) author = clean($('[class*="author"], [class*="byline"]').first().text()).slice(0, 60);
    const og = $('meta[property="og:image"]').attr("content");
    const img = og && /^https?:\/\//.test(og) ? og : "";
    $("script, style, nav, header, footer, aside, form, iframe, noscript").remove();
    const paras = [];
    $("article p, main p, .content p, p").each((_, p) => {
      const t = clean($(p).text());
      if (t.length >= 40 && !paras.includes(t)) paras.push(t);
    });
    return { text: paras.join("\n").slice(0, 6000), pubDate: pub ? new Date(pub) : null, author, img };
  } catch { return { text: "", pubDate: null, author: "", img: "" }; }
}

// --- সম্পাদকীয়/বিশ্লেষণের সারাংশ: মূল বক্তব্য/যুক্তি ধরা হয়; সারাংশ সবসময় বাংলায় ---
async function summarizeOpinionAI(title, text, lang = "bn", category = "বিশ্লেষণ") {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key || !text) return null;
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 500, messages: [{ role: "user", content:
        `নিচের ${lang === "en" ? "ইংরেজি " : "বাংলা "}সম্পাদকীয়/বিশ্লেষণধর্মী লেখাটির মূল বক্তব্য ৬০–৮০ শব্দে অবশ্যই বাংলায় সারাংশ করুন — লেখক কী দাবি বা বক্তব্য রাখছেন, কেন (কোন যুক্তি/তথ্যে), এবং শেষে কী প্রস্তাব বা সিদ্ধান্ত দিচ্ছেন তা ধরুন। নিরপেক্ষ ভাষায় সরাসরি পয়েন্টগুলো লিখুন; "লেখক বলেছেন" জাতীয় ভূমিকা নয়। বিশ্লেষণ হলে মূল তথ্য ও তার তাৎপর্য ধরুন। গুরুত্বপূর্ণ অংশগুলো **bold** আকারে চিহ্নিত করুন: মূল দাবি/নাম, সংখ্যা/পরিসংখ্যান, তারিখ, প্রস্তাব/সিদ্ধান্ত — পুরো সারাংশে মাত্র ২–৪টি **...** span রাখুন; কখনো পুরো বাক্য bold করবেন না, পুরো সারাংশও নয়।\n` +
        `সঙ্গে এই লেখাটির পড়াশোনা/পরীক্ষা-প্রাসঙ্গিকতা ০–৩ স্কেলে "score" হিসেবে দিন: ৩ = সরাসরি পরীক্ষা-প্রাসঙ্গিক বিষয় (সরকারি নীতি/সিদ্ধান্ত, অর্থনীতি/বাণিজ্য/ব্যাংক, আন্তর্জাতিক বড় ঘটনা, বিজ্ঞান/প্রযুক্তি, নিয়োগ/শিক্ষা), ২ = সাধারণভাবে কাজের সাধারণ জ্ঞান, ১ = সাধারণ, ০ = পড়াশোনায় কম মূল্যের। (বাণিজ্য = বাণিজ্য/ব্যবসা/বাজার/আমদানি-রপ্তানি/শেয়ারবাজার/কোম্পানি; অর্থনীতি = সামষ্টিক নীতি/বাজেট/মুদ্রাস্ফীতি/ব্যাংক-নীতি — দুটোই সরাসরি প্রাসঙ্গিক।)\n` +
        `শিরোনাম: ${title}\nলেখা:\n${text.slice(0, 5000)}\n` +
        `শুধু JSON দিন (অন্য কিছু নয়): {"summary": "...", "score": 0}` }] }),
      signal: AbortSignal.timeout(45000),
    });
    if (!r.ok) { console.warn("AI error", r.status); return null; }
    const j = await r.json();
    const raw = j.content?.map((c) => c.text || "").join("") || "";
    const parsed = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
    if (!parsed.summary || parsed.summary.length < 40) return null;
    const sc = Number(parsed.score);
    const score = Number.isFinite(sc) ? Math.min(3, Math.max(0, Math.round(sc))) : studyScoreFor(title, text, category);
    return { summary: ensureBalanced(clean(parsed.summary)), score };
  } catch { return null; }
}

async function collectEditorial(knownUrls, knownTitles) {
  const items = [];
  const perBucket = new Map(); // `${পত্রিকা}|${bucket}` -> কয়টা নেওয়া হয়েছে (সম্পাদকীয় আর বিশ্লেষণ আলাদা bucket, যাতে একটা অন্যটাকে ঠেকিয়ে না রাখে)
  const bucketOf = (sec) => (sec.cat === "সম্পাদকীয়" ? "সম্পাদকীয়" : "বিশ্লেষণ");
  const bucketFull = (name, bucket) => (perBucket.get(`${name}|${bucket}`) || 0) >= ED_PER_SOURCE;
  for (const src of ED_SOURCES) {
    if (items.length >= ED_MAX_NEW) break;
    if (src.lang === "en" && !HAS_AI) { console.log(`${src.name} (সম্পাদকীয়/বিশ্লেষণ): skip — English source, AI key নেই`); continue; }
    let added = 0;
    for (const sec of src.sections) {
      if (items.length >= ED_MAX_NEW) break;
      const bucket = bucketOf(sec);
      if (bucketFull(src.name, bucket)) continue;
      let cands = [];
      try {
        if (sec.via === "pa") cands = paStories(await get(sec.url), sec.prefix);
        else if (sec.via === "rss") cands = parseRss(await get(sec.url));
        else cands = await sectionLinks(sec);
      } catch (e) { console.warn(`  editorial section fail (${src.name}):`, e.message); continue; }
      for (const cand of cands) {
        if (items.length >= ED_MAX_NEW || bucketFull(src.name, bucket)) break;
        if (knownUrls.has(cand.url) || knownTitles.has(normTitle(cand.title))) continue;
        if (cand.pubDate && !isNaN(cand.pubDate) && diffDays(today, dhakaDate(cand.pubDate)) > ED_FRESH_DAYS) continue;
        const full = await articleFull(cand);
        let text = full.text;
        if (!text || text.length < 150) text = await articleText(cand);
        if (!text || text.length < 150) continue;
        const pubDate = (cand.pubDate && !isNaN(cand.pubDate)) ? cand.pubDate : full.pubDate;
        if (pubDate && !isNaN(pubDate) && diffDays(today, dhakaDate(pubDate)) > ED_FRESH_DAYS) continue;
        const category = sec.cat === "auto"
          ? (/সম্পাদকীয়|editorial/i.test(full.author || "") ? "সম্পাদকীয়" : "বিশ্লেষণ")
          : sec.cat;
        const op = await summarizeOpinionAI(cand.title, text, src.lang || "bn", category);
        let summary = op ? op.summary : null;
        let studyScore = op ? op.score : null;
        if (!summary) {
          if (src.lang === "en") continue; // ইংরেজি লেখার extractive fallback নেই — বাংলা সারাংশ ছাড়া নেওয়া হয় না
          summary = extractiveSummary(text, cand.title, 68, 85);
          studyScore = studyScoreFor(cand.title, text, category);
        }
        if (!summary || summary.length < 40) continue;
        const ts = pubDate && !isNaN(pubDate) ? pubDate : new Date();
        const edImg = cand.img || full.img || "";
        items.push({
          id: idOf(cand.url), date: dhakaDate(ts), ts: ts.toISOString(),
          title: cand.title, summary, category, studyScore, source: src.name, url: cand.url,
          ...(edImg ? { img: edImg } : {}),
        });
        knownUrls.add(cand.url); knownTitles.add(normTitle(cand.title));
        const key = `${src.name}|${bucket}`;
        perBucket.set(key, (perBucket.get(key) || 0) + 1);
        added++;
      }
    }
    console.log(`${src.name} (সম্পাদকীয়/বিশ্লেষণ): +${added}`);
  }
  return items;
}

// --- পড়াশোনা-প্রথম trim: intake বেশি হলে খেলা/অন্যান্য (বিনোদন-জাতীয়) আগে ঝরবে;
// জাতীয়/আন্তর্জাতিক/অর্থনীতি/প্রযুক্তি/চাকরি/স্বাস্থ্য/সম্পাদকীয়/বিশ্লেষণ সুরক্ষিত ---
const DROP_FIRST = ["খেলা", "অন্যান্য"];
function trimFresh(fresh) {
  if (fresh.length <= MAX_NEW) return fresh;
  let pool = fresh.slice();
  const byOld = (a, b) => (a.ts < b.ts ? -1 : 1);
  for (const cat of DROP_FIRST) {
    if (pool.length <= MAX_NEW) break;
    for (const v of pool.filter((i) => i.category === cat).sort(byOld)) {
      if (pool.length <= MAX_NEW) break;
      pool = pool.filter((i) => i !== v);
      console.log(`  trim (intake): বাদ ${cat} — ${v.title.slice(0, 40)}`);
    }
  }
  if (pool.length > MAX_NEW) pool = pool.sort(byOld).slice(pool.length - MAX_NEW);
  return pool;
}

// --- soft balance: কোনো এক দিনে এক পত্রিকা মোটের ~৪০%-এর বেশি হবে না ---
// dominant source-এর item ঝরিয়ে ভারসাম্য আনা হয় — শিকার বাছাইয়ে পড়াশোনা-প্রথম নিয়ম:
// খেলা/অন্যান্য আগে, তারপর সাধারণ, সুরক্ষিত category (জাতীয়/আন্তর্জাতিক/অর্থনীতি/প্রযুক্তি/স্বাস্থ্য/
// চাকরি/সম্পাদকীয়/বিশ্লেষণ) সবার শেষে; একই rank-এ সবচেয়ে পুরনো আগে। তবে ওই দিনে বাকি সব পত্রিকা
// মিলিয়ে যতগুলো item আছে, dominant-কে তার নিচে নামানো হয় না (অন্য source কম থাকলে দিনটা ফাঁকা হবে না)।
const PROTECTED_CATS = ["জাতীয়", "আন্তর্জাতিক", "অর্থনীতি", "বাণিজ্য", "প্রযুক্তি", "স্বাস্থ্য", "চাকরি", "সম্পাদকীয়", "বিশ্লেষণ"];
const victimRank = (it) => (DROP_FIRST.includes(it.category) ? 0 : PROTECTED_CATS.includes(it.category) ? 2 : 1);
function applyBalance(all) {
  const byDate = new Map();
  for (const it of all) { if (!byDate.has(it.date)) byDate.set(it.date, []); byDate.get(it.date).push(it); }
  const removed = new Set();
  for (const [date, dayItems] of byDate) {
    let pool = dayItems.slice();
    for (;;) {
      const total = pool.length;
      if (!total) break;
      const counts = {};
      for (const it of pool) counts[it.source] = (counts[it.source] || 0) + 1;
      const [topSrc, topN] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
      const others = total - topN;
      if (topN / total <= 0.40 || others === 0 || topN <= others) break;
      const victim = pool.filter((i) => i.source === topSrc)
        .sort((a, b) => victimRank(a) - victimRank(b) || (a.ts < b.ts ? -1 : 1))[0];
      removed.add(victim.id);
      pool = pool.filter((i) => i !== victim);
      console.log(`  balance ${date}: বাদ ${topSrc} (${victim.category}) — ${victim.title.slice(0, 40)}`);
    }
  }
  return all.filter((i) => !removed.has(i.id));
}

// --- score-0 cap: কোনো দিনে studyScore 0 item চূড়ান্ত সেটের ~১৫%-এর বেশি থাকবে না;
// বেশি হলে সবচেয়ে পুরনো score-0 গুলো আগে ঝরবে (দুর্ঘটনা/অপরাধের ভিড় কমাতে) ---
function applyScoreCap(all) {
  const byDate = new Map();
  for (const it of all) { if (!byDate.has(it.date)) byDate.set(it.date, []); byDate.get(it.date).push(it); }
  const removed = new Set();
  for (const [date, dayItems] of byDate) {
    const zeros = dayItems.filter((i) => i.studyScore === 0).sort((a, b) => (a.ts < b.ts ? -1 : 1)); // পুরনো আগে
    const nonZero = dayItems.length - zeros.length;
    if (!nonZero || !zeros.length) continue;
    const keep0 = Math.floor((nonZero * 0.15) / 0.85); // ঝরানোর পরেও 0-এর share ≤ ~১৫% থাকে
    for (const v of zeros.slice(keep0)) {
      removed.add(v.id);
      console.log(`  score-cap ${date}: বাদ (score 0) — ${v.title.slice(0, 40)}`);
    }
  }
  return all.filter((i) => !removed.has(i.id));
}

// ================= English Newspapers pass (public/news-en.json) =================
// আলাদা ফিড (user, 2026-12-10): Daily Star + Dhaka Tribune + Business Standard + Financial Express
// (+ New Age/Daily Sun channel, VM থেকে 403)-এর ইংরেজি খবর — ইংরেজি সারাংশ, English category,
// একই item shape; app-এর আলাদা "English Newspapers" page এটা পড়ে। পড়াশোনা-কেন্দ্রিক নিয়ম: studyScore < 2
// (বিনোদন/খেলা-শুধু/অপরাধ-ফিলার) item এই ফিডে ঢোকে না। AI key লাগে না — extractive English সারাংশ, তাই
// লোকাল run (EN_ONLY=1) আর Actions run একই ফল দেয়। এই pass main()-এর শেষে চলে; fail হলে শুধু warn —
// Bangla pipeline কখনো এর জন্য crash করে না। Dhaka Tribune এই VM থেকে 403/000 দিতে পারে; Actions-এ চলতে পারে।
const EN_OUT = "public/news-en.json";
const EN_PER_SOURCE = 10;   // প্রতি পত্রিকা থেকে প্রতি run-এ সর্বোচ্চ নতুন (সব section মিলিয়ে)
const EN_EXAMINE_CAP = 30;  // প্রতি পত্রিকার সর্বোচ্চ candidate যাচাই
const EN_FRESH_DAYS = 10;   // English section feed (বিশেষত Education) ধীরে update হয় — Bangla FRESH_DAYS (৪)-এর বদলে ১০ দিন
const EN_SOURCES = [
  { name: "The Daily Star", sections: [
    { u: "https://www.thedailystar.net/news/bangladesh/education/rss.xml", cat: "Education" },
    { u: "https://www.thedailystar.net/news/bangladesh/rss.xml", cat: null },
    { u: "https://www.thedailystar.net/business/economy/rss.xml", cat: "Economy" },
    { u: "https://www.thedailystar.net/business/rss.xml", cat: "Business" },
    { u: "https://www.thedailystar.net/news/world/rss.xml", cat: "International" },
    { u: "https://www.thedailystar.net/opinion/rss.xml", cat: "auto-opinion" },
    { u: "https://www.thedailystar.net/news/rss.xml", cat: null },
  ], channels: [
    { t: "home", u: "https://www.thedailystar.net/" },
  ] },
  { name: "Dhaka Tribune", sections: [
    { u: "https://www.dhakatribune.com/rss.xml", cat: null },
    { u: "https://www.dhakatribune.com/feed", cat: null },
  ], channels: [
    { t: "home", u: "https://www.dhakatribune.com/" },
  ] },
  // 2026-12-10 যোগ: TBS-এর section RSS যাচাই করা (সাম্প্রতিক item + media:content ছবি আসে);
  // মূল rss.xml পুরনো (2019–2021) বলে section feed-ই ব্যবহার হয়।
  { name: "The Business Standard", sections: [
    { u: "https://www.tbsnews.net/bangladesh/education/rss.xml", cat: "Education" },
    { u: "https://www.tbsnews.net/bangladesh/rss.xml", cat: null },
    { u: "https://www.tbsnews.net/economy/rss.xml", cat: "Economy" },
    { u: "https://www.tbsnews.net/world/rss.xml", cat: "International" },
    { u: "https://www.tbsnews.net/tech/rss.xml", cat: "Technology" },
    { u: "https://www.tbsnews.net/analysis/rss.xml", cat: "Analysis" },
  ], channels: [
    { t: "home", u: "https://www.tbsnews.net/" },
  ] },
  // Financial Express-এর RSS নেই (rss.xml/feed 404, sitemap শুধু section তালিকা) — হোমপেজের
  // headline link থেকেই candidate আসে; article page থেকে লেখা + og:image পাওয়া যায় (যাচাই করা)।
  { name: "Financial Express", sections: [], channels: [
    { t: "home", u: "https://thefinancialexpress.com.bd/" },
  ] },
  // New Age + Daily Sun এই VM থেকে 403 (Cloudflare) — Dhaka Tribune-এর মতোই channel রাখা আছে,
  // Actions-এর IP থেকে চললে নিজে নিজেই item আসবে; fail হলে silent skip।
  { name: "New Age", sections: [
    { u: "https://www.newagebd.net/rss.xml", cat: null },
  ], channels: [
    { t: "home", u: "https://www.newagebd.net/" },
  ] },
  { name: "Daily Sun", sections: [
    { u: "https://www.daily-sun.com/rss.xml", cat: null },
  ], channels: [
    { t: "home", u: "https://www.daily-sun.com/" },
  ] },
];

const EN_SKIP_URL = /\/(sports?|entertainment|showbiz|lifestyle|slow-reads|bytes|weekend|magazine)\//i;
const EN_SCORE0_KEYS = /accident|killed|dies\b|death toll|arrested|detained|rape|murder|stabbed|crash|drown|electrocut|suicide|robbery|mugging|fire breaks|fire at/i;
const EN_SCORE3_KEYS = /\b(BCS|PSC|admission|exam|examination|scholarship|university|education|SSC|HSC|cabinet|policy|budget|inflation|GDP|remittance|exports?|imports?|trade deficit|foreign reserves|interest rate|monetary|IMF|World Bank|ADB|Nobel|treaty|agreement|MoU|United Nations|election commission|climate|satellite|research|vaccine|tariff|investment|revenue|fiscal|bank|banking)\b/i;
const EN_SPORT_KEYS = /cricket|football|tournament|league|wicket|tennis|hockey/i;
const EN_SPORT_BIG = /world cup|champion|title|record|gold medal|olympic/i;
const EN_ENT_KEYS = /\b(film|movie|song|album|concert|fashion|celebrity|actress|actor|singer|drama serial)\b/i;

function enCategory(cand, forced, text) {
  const u = cand.url.toLowerCase();
  if (u.includes("/opinion/editorial")) return "Editorial";
  if (u.includes("/opinion/")) return "Analysis";
  if (forced === "auto-opinion") return "Analysis";
  if (forced) return forced;
  if (/\/(education|campus)\//.test(u)) return "Education";
  if (/\/business\/economy\//.test(u) || /\/economy\//.test(u)) return "Economy";
  if (/\/business\//.test(u)) return "Business";
  if (/\/(world|international|asia|global)\//.test(u)) return "International";
  if (/\/(tech|technology|science|gadgets)\//.test(u)) return "Technology";
  const t = `${cand.title} ${(text || "").slice(0, 500)}`;
  if (/\b(exam|admission|university|students?|education|school|college|BCS|PSC|SSC|HSC|scholarship|curriculum|teachers?)\b/i.test(t)) return "Education";
  if (/\b(stock market|shares?|trade|exports?|imports?|garments?|business|company|market|tariff|entrepreneur)\b/i.test(t)) return "Business";
  if (/\b(bank|inflation|budget|GDP|remittance|economy|economic|revenue|monetary|fiscal|IMF|World Bank)\b/i.test(t)) return "Economy";
  if (/\b(technology|software|artificial intelligence|internet|digital|satellite|cyber|smartphone)\b/i.test(t)) return "Technology";
  if (/\b(United Nations|summit|treaty|climate conference)\b/i.test(t)) return "International";
  return "National";
}

// Bangla studyScoreFor-এর English প্রতিরূপ (০–৩): strong category = ২/৩, অপরাধ/বিনোদন = ০, খেলা = বড় অর্জন হলেই ২
function enStudyScore(title, text, category) {
  const t = `${title} ${(text || "").slice(0, 600)}`;
  const strong = ["Education", "Economy", "Business", "International", "Technology", "Editorial", "Analysis"].includes(category);
  if (EN_SCORE0_KEYS.test(t) && !EN_SCORE3_KEYS.test(t)) return strong ? 1 : 0;
  if (EN_ENT_KEYS.test(t) && !EN_SCORE3_KEYS.test(t)) return 0;
  if (EN_SPORT_KEYS.test(t) && !EN_SCORE3_KEYS.test(t)) return EN_SPORT_BIG.test(t) ? 2 : 1;
  if (strong) return EN_SCORE3_KEYS.test(t) || category === "Education" ? 3 : 2;
  if (EN_SCORE3_KEYS.test(t)) return 2;
  return 1;
}

const EN_BOILERPLATE = /copyright|unauthori[sz]ed use|all rights reserved|reproduction of .* content|click to (read|view)|advertisement|subscribe to/i;
function extractiveSummaryEn(text, title, targetWords = 55, capWords = 70) {
  const body = clean(text);
  const sentences = body.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length >= 30 && /[a-zA-Z]/.test(s) && !EN_BOILERPLATE.test(s));
  let out = "";
  for (const s of sentences) {
    if (s === title) continue;
    if (out && out.split(/\s+/).length >= targetWords) break;
    out = out ? `${out} ${s}` : s;
    if (out.split(/\s+/).length >= targetWords + 15) break;
  }
  if (!out) out = body.split(/\s+/).slice(0, 60).join(" ");
  const words = out.split(/\s+/);
  if (words.length > capWords) out = words.slice(0, capWords).join(" ") + "…";
  return out;
}

async function collectEnglish() {
  const existingEn = read(EN_OUT).filter((x) => x && x.url && x.title);
  const knownUrls = new Set(existingEn.map((x) => x.url));
  const knownTitles = new Set(existingEn.map((x) => normTitle(x.title)));
  const fresh = [];
  for (const src of EN_SOURCES) {
    let added = 0, examined = 0;
    const candGroups = [];
    for (const sec of src.sections || []) {
      try {
        const items = parseRss(await get(sec.u));
        if (items.length) candGroups.push({ items, cat: sec.cat });
      } catch (e) { console.warn(`  en section fail (${src.name}):`, e.message); }
    }
    if (!candGroups.length && src.channels) {
      const items = await collectCandidates(src);
      if (items.length) candGroups.push({ items, cat: null });
    }
    for (const g of candGroups) {
      for (const cand of g.items) {
        if (added >= EN_PER_SOURCE || examined >= EN_EXAMINE_CAP) break;
        if (!cand.title || knownUrls.has(cand.url) || knownTitles.has(normTitle(cand.title))) continue;
        if (EN_SKIP_URL.test(cand.url)) continue;
        if (cand.pubDate && !isNaN(cand.pubDate) && diffDays(today, dhakaDate(cand.pubDate)) > EN_FRESH_DAYS) continue;
        examined++;
        const text = await articleText(cand);
        if (!text || text.length < 120) continue;
        const category = enCategory(cand, g.cat, text);
        const studyScore = enStudyScore(cand.title, text, category);
        if (studyScore < 2) continue; // পড়াশোনা-কেন্দ্রিক: threshold-এর নিচের item এই ফিডে যাবে না
        const summary = extractiveSummaryEn(text, cand.title);
        if (!summary || summary.length < 40) continue;
        const ts = cand.pubDate && !isNaN(cand.pubDate) ? cand.pubDate : new Date();
        fresh.push({
          id: idOf(cand.url), date: dhakaDate(ts), ts: ts.toISOString(),
          title: cand.title, summary, category, studyScore, source: src.name, url: cand.url,
          ...(cand.img ? { img: cand.img } : {}),
        });
        knownUrls.add(cand.url); knownTitles.add(normTitle(cand.title));
        added++;
      }
      if (added >= EN_PER_SOURCE) break;
    }
    console.log(`${src.name} (EN): +${added} new`);
  }
  const cutoff = addDays(today, -KEEP_DAYS);
  const seen = new Set();
  const all = [...fresh, ...existingEn]
    .filter((x) => x.date >= cutoff && !seen.has(x.id) && seen.add(x.id))
    .sort((a, b) => (a.ts < b.ts ? 1 : -1))
    .slice(0, 300);
  fs.writeFileSync(EN_OUT, JSON.stringify(all, null, 2));
  console.log(`news-en.json: ${all.length} items (${fresh.length} new this run)`);
  return all;
}

async function main() {
  const existing = read(OUT).filter((x) => x && x.url && x.title);
  // বাণিজ্য category চালুর backfill: অর্থনীতি/অন্যান্য/সাধারণ-এ পড়ে থাকা পরিষ্কার বাণিজ্য/ব্যবসা item
  // বাণিজ্য-তে সরাও — শুধু category বদলায়, অন্য field অস্পৃষ্ট। "পরিষ্কার" শর্ত: categorizer বাণিজ্য বললেই
  // হবে না — শক্তিশালী বাণিজ্য keyword (title+সারাংশে) অথবা শিরোনামেই বাণিজ্য-শব্দ থাকতে হবে; নাহলে
  // সারাংশে আকস্মিকভাবে আসা ব্যবসা/কোম্পানি/বাজার শব্দে অপরাধ/দুর্ঘটনার খবরও সরে যেত।
  const TRADE_STRONG = /বাণিজ্য|আমদানি|রপ্তানি|শেয়ারবাজার|পুঁজিবাজার|বাজারদর|শুল্ক|ঋণপত্র|এলসি|গার্মেন্টস|তৈরি পোশাক/;
  const TRADE_TITLE = /বাণিজ্য|আমদানি|রপ্তানি|শেয়ারবাজার|পুঁজিবাজার|বাজারদর|বাজার|ব্যবসায়ী|ব্যবসা|কোম্পানি|মেলা|শুল্ক|ঋণপত্র/;
  let moved = 0, fixed = 0;
  for (const x of existing) { const fc = fixCategory(x.title, x.summary, x.category); if (fc !== x.category) { x.category = fc; fixed++; } }
  if (fixed) console.log(`backfill: ${fixed}টি item-এর ভুল category ঠিক করা হলো`);
  for (const x of existing) {
    if (x.category === "অর্থনীতি" || x.category === "অন্যান্য" || x.category === "সাধারণ") {
      if (PROTEST_KEYS.test(String(x.title))) continue;
      if (guessCategory(x.title, x.summary) !== "বাণিজ্য") continue;
      const inTitle = TRADE_TITLE.test(String(x.title).replace(/কক্সবাজার/g, ""));
      if (TRADE_STRONG.test(`${x.title} ${x.summary || ""}`) || inTitle) { x.category = "বাণিজ্য"; moved++; }
    }
  }
  if (moved) console.log(`backfill: ${moved}টি item বাণিজ্য category-তে সরানো হলো`);
  // পুরনো item-এ studyScore না থাকলে heuristic দিয়ে ভরো — score-cap আর app-এর ranking পুরো ফাইলে কাজ করবে
  for (const x of existing) if (typeof x.studyScore !== "number") x.studyScore = studyScoreFor(x.title, x.summary, x.category);
  const knownUrls = new Set(existing.map((x) => x.url));
  const knownTitles = new Set(existing.map((x) => normTitle(x.title)));
  const fresh = [];
  let aiUsed = 0, aiTried = 0;

  for (const src of SOURCES) {
    if (src.lang === "en" && !HAS_AI) { console.log(`${src.name}: skip — English source, AI key নেই (Bangla সারাংশ হবে না)`); continue; }
    const cands = await collectCandidates(src);
    const suffix = (src.channels.find((c) => c.suffix) || {}).suffix || null;
    let added = 0, examined = 0;
    for (const cand of cands) {
      if (added >= PER_SOURCE || examined >= EXAMINE_CAP) break;
      if (knownUrls.has(cand.url)) continue;
      if (cand.title && knownTitles.has(normTitle(cand.title))) continue;
      if (cand.pubDate && !isNaN(cand.pubDate) && diffDays(today, dhakaDate(cand.pubDate)) > FRESH_DAYS) continue;
      examined++;
      let title = cand.title, text = "", pageImg = "";
      if (!title || title.length < 12) {
        const page = await articlePage(cand, suffix);
        title = page.title; text = page.text; pageImg = page.img || "";
        if (!title || title.length < 12) continue;
        if (knownTitles.has(normTitle(title))) continue;
      } else {
        text = await articleText(cand);
      }
      if (!text || text.length < 120) continue;
      aiTried++;
      const ai = await summarizeWithAI(title, text, src.lang || "bn");
      let summary, category, studyScore;
      if (ai) { summary = ai.summary; category = ai.category; studyScore = ai.score; aiUsed++; }
      else if (src.lang === "en") continue; // ইংরেজি item-এর extractive fallback নেই — বাংলা সারাংশ ছাড়া নেওয়া হয় না
      else { summary = extractiveSummary(text, title); category = guessCategory(title, text); studyScore = studyScoreFor(title, text, category); }
      if (!summary || summary.length < 40) continue;
      const ts = cand.pubDate && !isNaN(cand.pubDate) ? cand.pubDate : new Date();
      const mainImg = cand.img || pageImg || "";
      fresh.push({
        id: idOf(cand.url), date: dhakaDate(ts), ts: ts.toISOString(),
        title, summary, category, studyScore, source: src.name, url: cand.url,
        ...(mainImg ? { img: mainImg } : {}),
      });
      knownUrls.add(cand.url); knownTitles.add(normTitle(title));
      added++;
    }
    console.log(`${src.name}: +${added} new`);
  }

  // পড়াশোনা-প্রথম trim (cap-এর বেশি intake হলে খেলা/অন্যান্য আগে ঝরে)
  const kept = trimFresh(fresh);
  if (kept.length !== fresh.length) console.log(`intake trim: ${fresh.length} -> ${kept.length}`);

  // সম্পাদকীয় / বিশ্লেষণ pass (আলাদা cap; news-এর MAX_NEW-এর সঙ্গে ভাগাভাগি নয়)
  const edFresh = await collectEditorial(knownUrls, knownTitles);

  const cutoff = addDays(today, -KEEP_DAYS);
  const seen = new Set();
  let all = [...kept, ...edFresh, ...existing]
    .filter((x) => x.date >= cutoff && !seen.has(x.id) && seen.add(x.id))
    .sort((a, b) => (a.ts < b.ts ? 1 : -1));
  const beforeBalance = all.length;
  all = applyBalance(all);
  if (all.length !== beforeBalance) console.log(`balance trim: ${beforeBalance} -> ${all.length}`);
  const beforeCap = all.length;
  all = applyScoreCap(all);
  if (all.length !== beforeCap) console.log(`score-0 cap: ${beforeCap} -> ${all.length}`);
  fs.writeFileSync(OUT, JSON.stringify(all, null, 2));
  console.log(`news.json: ${all.length} items (${kept.length} new news + ${edFresh.length} new সম্পাদকীয়/বিশ্লেষণ this run; AI summaries ${aiUsed}/${aiTried})`);

  // English Newspapers ফিড (আলাদা ফাইল public/news-en.json) — fail হলেও Bangla run ঠিক থাকে
  try { await collectEnglish(); } catch (e) { console.warn("news-en pass failed:", e.message); }
}

// EN_ONLY=1 দিলে শুধু English ফিড তৈরি হয় (লোকাল first-generation / যাচাইয়ের জন্য)
if (process.env.EN_ONLY) {
  collectEnglish().catch((e) => { console.error("scrape-news-en failed:", e.message); process.exit(0); });
} else {
  main().catch((e) => { console.error("scrape-news failed:", e.message); process.exit(0); });
}
