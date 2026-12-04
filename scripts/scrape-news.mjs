// চালান: node scripts/scrape-news.mjs
// ফল: public/news.json — StudyPlano Current Affairs ফিড: [{id, date, ts, title, summary, category, source, url}]
// প্রতিটা বড় বাংলা পত্রিকার RSS (না পেলে হোমপেজ) থেকে সর্বশেষ headline সংগ্রহ করে,
// article পড়ে ~৬০ শব্দের সারাংশ বানায় (ANTHROPIC_API_KEY থাকলে Claude, নাহলে extractive fallback)।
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

function extractiveSummary(text, title) {
  const body = clean(text).replace(/^(বাংলাদেশ|ঢাকা)\s*[:|]\s*/i, "");
  const sentences = body.split(/(?<=।)\s+|(?<=\.)\s+/).map((s) => s.trim()).filter((s) => s.length >= 25);
  let out = "";
  for (const s of sentences) {
    if (out && out.split(/\s+/).length >= 55) break;
    if (s === title) continue;
    out = out ? `${out} ${s}` : s;
    if (out.split(/\s+/).length >= 65) break;
  }
  if (!out) out = body.split(/\s+/).slice(0, 60).join(" ");
  const words = out.split(/\s+/);
  if (words.length > 70) out = words.slice(0, 70).join(" ") + "…";
  return out;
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

  const cutoff = addDays(today, -KEEP_DAYS);
  const seen = new Set();
  const all = [...fresh, ...existing]
    .filter((x) => x.date >= cutoff && !seen.has(x.id) && seen.add(x.id))
    .sort((a, b) => (a.ts < b.ts ? 1 : -1));
  fs.writeFileSync(OUT, JSON.stringify(all, null, 2));
  console.log(`news.json: ${all.length} items (${fresh.length} new this run; AI summaries ${aiUsed}/${aiTried})`);
}

main().catch((e) => { console.error("scrape-news failed:", e.message); process.exit(0); });
