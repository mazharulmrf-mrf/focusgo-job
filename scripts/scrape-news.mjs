// চালান: node scripts/scrape-news.mjs
// ফল: public/news.json — StudyPlano Current Affairs ফিড: [{id, date, ts, title, summary, category, source, url}]
// প্রতিটা বড় বাংলা পত্রিকার RSS (না পেলে হোমপেজ) থেকে সর্বশেষ headline সংগ্রহ করে,
// article পড়ে ~৬০ শব্দের সারাংশ বানায় (ANTHROPIC_API_KEY থাকলে Claude, নাহলে extractive fallback)।
// এরপর আলাদা editorial pass-এ পত্রিকাগুলোর সম্পাদকীয় (category "সম্পাদকীয়") ও মতামত/বিশ্লেষণ
// (category "বিশ্লেষণ") পাতা থেকে আরও কিছু লেখা একই ফাইলে যোগ হয় — সারাংশে মূল বক্তব্য/যুক্তি থাকে।
// কোনো source fail করলে শুধু ওইটা skip — script কখনো crash করে না।
import fs from "node:fs";
import crypto from "node:crypto";
import * as cheerio from "cheerio";
import { todayDhaka, addDays, diffDays } from "./lib.mjs";

const OUT = "public/news.json";
const MAX_NEW = 35;        // প্রতি run-এ সর্বোচ্চ নতুন আইটেম
const PER_SOURCE = 12;     // প্রতি পত্রিকা থেকে সর্বোচ্চ
const KEEP_DAYS = 45;      // এত দিনের পুরনো খবর ফাইলে থাকবে
const FRESH_DAYS = 4;      // feed-এ এর চেয়ে পুরনো item নেবে না
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const CATEGORIES = ["জাতীয়", "আন্তর্জাতিক", "অর্থনীতি", "খেলা", "প্রযুক্তি", "স্বাস্থ্য", "চাকরি", "অন্যান্য"];
const today = todayDhaka();

const SOURCES = [
  { name: "প্রথম আলো", rss: ["https://www.prothomalo.com/feed"], home: "https://www.prothomalo.com/" },
  { name: "বিডিনিউজ টোয়েন্টিফোর", rss: ["https://bangla.bdnews24.com/rss.xml"], home: "https://bangla.bdnews24.com/" },
  { name: "যুগান্তর", rss: ["https://www.jugantor.com/rss.xml"], home: "https://www.jugantor.com/" },
  { name: "ইত্তেফাক", rss: ["https://www.ittefaq.com.bd/rss.xml"], home: "https://www.ittefaq.com.bd/" },
  { name: "কালের কণ্ঠ", rss: ["https://www.kalerkantho.com/rss.xml"], home: "https://www.kalerkantho.com/" },
  { name: "বাংলাদেশ প্রতিদিন", rss: ["https://www.bd-pratidin.com/rss.xml"], home: "https://www.bd-pratidin.com/" },
];

// --- সম্পাদকীয় / বিশ্লেষণ pass-এর config ---
// cat: "সম্পাদকীয়" = পত্রিকার নিজের (স্বাক্ষরবিহীন) সম্পাদকীয়; "বিশ্লেষণ" = স্বাক্ষরিত কলাম/মতামত/বিশ্লেষণ;
// "auto" = article-এর byline দেখে ঠিক হবে (byline-এ "সম্পাদকীয়" থাকলে সম্পাদকীয়, নাহলে বিশ্লেষণ)।
// via: "pa" = প্রথম আলোর পাতার embedded JSON (headline/slug/last-published-at); "links" = section পাতার <a> link।
// path থাকলে শুধু ওই path-যুক্ত article link নেবে। যেসব host এই VM থেকে 403 দেয়, সেগুলো Actions-এ চলতে পারে — fail হলে silent skip।
const ED_MAX_NEW = 6;      // প্রতি run-এ সম্পাদকীয়+বিশ্লেষণ মিলিয়ে সর্বোচ্চ নতুন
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
];

const read = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return []; } };
const idOf = (url) => crypto.createHash("sha1").update(url).digest("hex").slice(0, 12);
const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
const stripTags = (s) => clean(cheerio.load(`<div>${s || ""}</div>`)("div").text());
const normTitle = (t) => clean(t).toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
const dhakaDate = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });

async function get(url) {
  const r = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.text();
}

// --- প্রার্থী সংগ্রহ: RSS আগে, না হলে হোমপেজের headline link ---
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
    if (title.length >= 12 && /^https?:\/\//.test(link)) out.push({ title, url: link, pubDate: pub ? new Date(pub) : null, rssText: stripTags(body) });
  });
  if (!out.length) { // Atom
    $("entry").each((_, el) => {
      const $el = $(el);
      const title = clean($el.find("title").first().text());
      const link = $el.find("link[rel=alternate]").attr("href") || $el.find("link").attr("href") || "";
      const pub = $el.find("published, updated").first().text();
      const body = $el.find("content, summary").first().text() || "";
      if (title.length >= 12 && /^https?:\/\//.test(link)) out.push({ title, url: link, pubDate: pub ? new Date(pub) : null, rssText: stripTags(body) });
    });
  }
  return out;
}

async function fromHome(src) {
  const html = await get(src.home);
  const $ = cheerio.load(html);
  const host = new URL(src.home).hostname.replace(/^www\./, "");
  const seen = new Set(), out = [];
  $("a[href]").each((_, a) => {
    const title = clean($(a).text());
    if (title.length < 25 || title.length > 180) return;
    let href; try { href = new URL($(a).attr("href"), src.home).href; } catch { return; }
    if (!href.includes(host) || seen.has(href)) return;
    if (/\/(video|photo|live|tag|topic|author|category|archive|search)/i.test(href)) return;
    seen.add(href);
    out.push({ title, url: href, pubDate: null, rssText: "" });
  });
  return out.slice(0, 30);
}

async function collectCandidates(src) {
  for (const u of src.rss) {
    try { const items = parseRss(await get(u)); if (items.length) return items; } catch (e) { console.warn(`  rss fail (${src.name}):`, e.message); }
  }
  try { return await fromHome(src); } catch (e) { console.warn(`  home fail (${src.name}):`, e.message); return []; }
}

// --- article-এর মূল লেখা ---
async function articleText(cand) {
  if (cand.rssText && cand.rssText.length >= 500) return cand.rssText.slice(0, 6000);
  try {
    const $ = cheerio.load(await get(cand.url));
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

// --- সারাংশ: Claude (scrape-jobs.mjs-এর extractWithAI প্যাটার্ন), নাহলে extractive ---
async function summarizeWithAI(title, text) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key || !text) return null;
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 500, messages: [{ role: "user", content:
        `নিচের বাংলা সংবাদের শুধু মূল পয়েন্টগুলো দিয়ে ৫০–৭০ শব্দের একটি সারাংশ লিখুন (বাংলায়, নিজের ভাষায়, কোনো ভূমিকা/মন্তব্য নয় — শুধু তথ্য: কী ঘটেছে, কোথায়, কারা জড়িত, কেন গুরুত্বপূর্ণ)।\n` +
        `শিরোনাম: ${title}\nলেখা:\n${text.slice(0, 5000)}\n` +
        `শুধু JSON দিন (অন্য কিছু নয়): {"summary": "...", "category": "..."} — category অবশ্যই এই তালিকার একটি হবে: ${CATEGORIES.join(" / ")}` }] }),
      signal: AbortSignal.timeout(45000),
    });
    if (!r.ok) { console.warn("AI error", r.status); return null; }
    const j = await r.json();
    const raw = j.content?.map((c) => c.text || "").join("") || "";
    const parsed = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
    if (!parsed.summary || parsed.summary.length < 40) return null;
    return { summary: clean(parsed.summary), category: CATEGORIES.includes(parsed.category) ? parsed.category : guessCategory(title, text) };
  } catch { return null; }
}

const CAT_KEYS = [
  ["খেলা", /ক্রিকেট|ফুটবল|ম্যাচ|টুর্নামেন্ট|আইপিএল|বিপিএল|খেলোয়াড়|গোল|উইকেট|সাকিব|তামিম|মেসি|রোনালদো|হকি|টেনিস|অলিম্পিক/i],
  ["অর্থনীতি", /ব্যাংক|বাজার|শেয়ার|টাকা|ডলার|রপ্তানি|আমদানি|বাণিজ্য|মূল্যস্ফীতি|বাজেট|অর্থনীতি|বিনিয়োগ|রেমিট্যান্স|প্রবৃদ্ধি/i],
  ["প্রযুক্তি", /রোবট|কৃত্রিম বুদ্ধিমত্তা|এআই|মোবাইল|ইন্টারনেট|সফটওয়্যার|প্রযুক্তি|স্মার্টফোন|অ্যাপ|সাইবার|ডিজিটাল|উপগ্রহ/i],
  ["স্বাস্থ্য", /হাসপাতাল|রোগী|চিকিৎসা|ভাইরাস|রোগ|স্বাস্থ্য|ডেঙ্গু|এমপক্স|মাঙ্কিপক্স|টিকা|ঔষধ|ওষুধ|আইসোলেশন/i],
  ["চাকরি", /নিয়োগ|বিজ্ঞপ্তি|চাকরি|আবেদন|পরীক্ষা|বিসিএস|প্রার্থী|পদে|জনবল/i],
  ["আন্তর্জাতিক", /যুক্তরাষ্ট্র|চীন|ভারত|পাকিস্তান|রাশিয়া|ইউক্রেন|জাতিসংঘ|মিয়ানমার|ইসরায়েল|গাজা|ট্রাম্প|বিশ্ব|আন্তর্জাতিক|যুক্তরাজ্য|জাপান/i],
];
function guessCategory(title, text) {
  const t = `${title} ${(text || "").slice(0, 800)}`;
  let best = "জাতীয়", score = 0;
  for (const [cat, re] of CAT_KEYS) { const n = (t.match(re) || []).length; if (n > score) { score = n; best = cat; } }
  return best;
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
  return out;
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
    $("script, style, nav, header, footer, aside, form, iframe, noscript").remove();
    const paras = [];
    $("article p, main p, .content p, p").each((_, p) => {
      const t = clean($(p).text());
      if (t.length >= 40 && !paras.includes(t)) paras.push(t);
    });
    return { text: paras.join("\n").slice(0, 6000), pubDate: pub ? new Date(pub) : null, author };
  } catch { return { text: "", pubDate: null, author: "" }; }
}

// --- সম্পাদকীয়/বিশ্লেষণের সারাংশ: মূল বক্তব্য/যুক্তি ধরা হয় ---
async function summarizeOpinionAI(title, text) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key || !text) return null;
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 500, messages: [{ role: "user", content:
        `নিচের বাংলা সম্পাদকীয়/বিশ্লেষণধর্মী লেখাটির মূল বক্তব্য ৬০–৮০ শব্দে বাংলায় সারাংশ করুন — লেখক কী দাবি বা বক্তব্য রাখছেন, কেন (কোন যুক্তি/তথ্যে), এবং শেষে কী প্রস্তাব বা সিদ্ধান্ত দিচ্ছেন তা ধরুন। নিরপেক্ষ ভাষায় সরাসরি পয়েন্টগুলো লিখুন; "লেখক বলেছেন" জাতীয় ভূমিকা নয়। বিশ্লেষণ হলে মূল তথ্য ও তার তাৎপর্য ধরুন।\n` +
        `শিরোনাম: ${title}\nলেখা:\n${text.slice(0, 5000)}\n` +
        `শুধু JSON দিন (অন্য কিছু নয়): {"summary": "..."}` }] }),
      signal: AbortSignal.timeout(45000),
    });
    if (!r.ok) { console.warn("AI error", r.status); return null; }
    const j = await r.json();
    const raw = j.content?.map((c) => c.text || "").join("") || "";
    const parsed = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
    if (!parsed.summary || parsed.summary.length < 40) return null;
    return clean(parsed.summary);
  } catch { return null; }
}

async function collectEditorial(knownUrls, knownTitles) {
  const items = [];
  const perBucket = new Map(); // `${পত্রিকা}|${bucket}` -> কয়টা নেওয়া হয়েছে (সম্পাদকীয় আর বিশ্লেষণ আলাদা bucket, যাতে একটা অন্যটাকে ঠেকিয়ে না রাখে)
  const bucketOf = (sec) => (sec.cat === "সম্পাদকীয়" ? "সম্পাদকীয়" : "বিশ্লেষণ");
  const bucketFull = (name, bucket) => (perBucket.get(`${name}|${bucket}`) || 0) >= ED_PER_SOURCE;
  for (const src of ED_SOURCES) {
    if (items.length >= ED_MAX_NEW) break;
    let added = 0;
    for (const sec of src.sections) {
      if (items.length >= ED_MAX_NEW) break;
      const bucket = bucketOf(sec);
      if (bucketFull(src.name, bucket)) continue;
      let cands = [];
      try {
        cands = sec.via === "pa" ? paStories(await get(sec.url), sec.prefix) : await sectionLinks(sec);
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
          ? (/সম্পাদকীয়/.test(full.author || "") ? "সম্পাদকীয়" : "বিশ্লেষণ")
          : sec.cat;
        let summary = await summarizeOpinionAI(cand.title, text);
        if (!summary) summary = extractiveSummary(text, cand.title, 68, 85);
        if (!summary || summary.length < 40) continue;
        const ts = pubDate && !isNaN(pubDate) ? pubDate : new Date();
        items.push({
          id: idOf(cand.url), date: dhakaDate(ts), ts: ts.toISOString(),
          title: cand.title, summary, category, source: src.name, url: cand.url,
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

async function main() {
  const existing = read(OUT).filter((x) => x && x.url && x.title);
  const knownUrls = new Set(existing.map((x) => x.url));
  const knownTitles = new Set(existing.map((x) => normTitle(x.title)));
  const fresh = [];
  let aiUsed = 0, aiTried = 0;

  for (const src of SOURCES) {
    if (fresh.length >= MAX_NEW) break;
    const cands = await collectCandidates(src);
    let added = 0;
    for (const cand of cands) {
      if (fresh.length >= MAX_NEW || added >= PER_SOURCE) break;
      if (knownUrls.has(cand.url) || knownTitles.has(normTitle(cand.title))) continue;
      if (cand.pubDate && !isNaN(cand.pubDate) && diffDays(today, dhakaDate(cand.pubDate)) > FRESH_DAYS) continue;
      const text = await articleText(cand);
      if (!text || text.length < 120) continue;
      aiTried++;
      const ai = await summarizeWithAI(cand.title, text);
      let summary, category;
      if (ai) { summary = ai.summary; category = ai.category; aiUsed++; }
      else { summary = extractiveSummary(text, cand.title); category = guessCategory(cand.title, text); }
      if (!summary || summary.length < 40) continue;
      const ts = cand.pubDate && !isNaN(cand.pubDate) ? cand.pubDate : new Date();
      fresh.push({
        id: idOf(cand.url), date: dhakaDate(ts), ts: ts.toISOString(),
        title: cand.title, summary, category, source: src.name, url: cand.url,
      });
      knownUrls.add(cand.url); knownTitles.add(normTitle(cand.title));
      added++;
    }
    console.log(`${src.name}: +${added} new`);
  }

  // সম্পাদকীয় / বিশ্লেষণ pass (আলাদা cap; news-এর MAX_NEW-এর সঙ্গে ভাগাভাগি নয়)
  const edFresh = await collectEditorial(knownUrls, knownTitles);

  const cutoff = addDays(today, -KEEP_DAYS);
  const seen = new Set();
  const all = [...fresh, ...edFresh, ...existing]
    .filter((x) => x.date >= cutoff && !seen.has(x.id) && seen.add(x.id))
    .sort((a, b) => (a.ts < b.ts ? 1 : -1));
  fs.writeFileSync(OUT, JSON.stringify(all, null, 2));
  console.log(`news.json: ${all.length} items (${fresh.length} new news + ${edFresh.length} new সম্পাদকীয়/বিশ্লেষণ this run; AI summaries ${aiUsed}/${aiTried})`);
}

main().catch((e) => { console.error("scrape-news failed:", e.message); process.exit(0); });
