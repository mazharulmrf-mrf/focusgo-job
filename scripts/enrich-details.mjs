// Job detail enrichment: প্রতিটা job-এর source page থেকে বিস্তারিত তথ্য
// (summary table, পদভিত্তিক যোগ্যতা/অভিজ্ঞতা, official notice-এর ছবি,
// আসল apply link / আবেদনের পদ্ধতি) তুলে public/details.json-এ রাখে।
// App-এর Jobs detail page এই file পড়ে post-টা নিজের মতো করে দেখায় —
// user-কে source website-এ গিয়ে খুঁজতে হয় না।
// Generic extractor: যেকোনো website-এর article page-এ কাজ করার চেষ্টা করে।
import fs from "node:fs";
import * as cheerio from "cheerio";
import { todayDhaka, diffDays } from "./lib.mjs";

async function fetchText(url, opts = {}) {
  try {
    const r = await fetch(url, { redirect: "follow", ...opts });
    if (!r.ok) return null;
    return await r.text();
  } catch { return null; }
}

const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const MAX_FETCH = Number(process.env.ENRICH_LIMIT || 80);
const ONLY = process.env.ENRICH_ONLY || "";
const REFRESH_DAYS = 14;

const clean = (t) => String(t || "").replace(/\s+/g, " ").trim();

const FIELD_LABELS = [
  ["qualification", ["শিক্ষাগত যোগ্যতা", "যোগ্যতা", "educational qualification", "education"]],
  ["experience", ["অভিজ্ঞতা", "experience"]],
  ["salary", ["বেতন ও সুযোগ-সুবিধা", "বেতন", "salary"]],
  ["age", ["বয়সসীমা", "বয়স", "age"]],
  ["vacancy", ["পদ সংখ্যা", "পদের সংখ্যা", "শূন্যপদ", "vacancy"]],
  ["extra", ["অন্যান্য যোগ্যতা", "অন্যান্য দক্ষতা", "দক্ষতা"]],
  ["duty", ["মূল দায়িত্বসমূহ", "মূল দায়িত্ব", "দায়িত্ব ও কর্তব্য", "দায়িত্ব"]],
];
function fieldOf(line) {
  const m = line.match(/^([^:：]{2,40})\s*[:：]\s*(.+)$/);
  if (!m) return null;
  const label = clean(m[1]).toLowerCase();
  for (const [key, labels] of FIELD_LABELS) {
    if (labels.some((l) => label === l || label.startsWith(l))) return { key, value: clean(m[2]) };
  }
  return null;
}

const SUMMARY_LABELS = [
  "প্রতিষ্ঠান", "প্রতিষ্ঠানের নাম", "পদের নাম", "পদের ক্যাটাগরি", "মোট শূন্যপদ", "পদ সংখ্যা",
  "শিক্ষাগত যোগ্যতা", "যোগ্যতা", "অভিজ্ঞতা", "বয়সসীমা", "বয়স", "বেতন", "চাকরির ধরন",
  "কর্মস্থল", "লোকেশন", "আবেদন পদ্ধতি", "আবেদনের মাধ্যম", "বিজ্ঞপ্তির সোর্স", "প্রকাশের তারিখ",
  "আবেদন শুরুর তারিখ", "আবেদনের শেষ তারিখ", "organization", "location", "salary", "experience",
  "education", "published", "deadline", "application deadline", "job type", "vacancy",
];

function pickScope($) {
  const candidates = ["article", ".entry-content", ".post-content", ".post_content", "main", "#content", ".content"];
  let best = null, bestLen = 0;
  for (const sel of candidates) {
    $(sel).each((_, el) => {
      const len = $(el).text().length;
      if (len > bestLen) { bestLen = len; best = $(el); }
    });
  }
  return best && bestLen > 400 ? best : $("body");
}

function extract(html, pageUrl) {
  const $ = cheerio.load(html);
  $("script, style, noscript, iframe, nav, footer, .sharedaddy, .jp-relatedposts").remove();
  const scope = pickScope($);
  const out = {};

  // ---- summary: 2-column tables first ----
  const summary = [], seenK = new Set();
  scope.find("table").each((_, tbl) => {
    $(tbl).find("tr").each((_, tr) => {
      const cells = $(tr).find("td, th").map((_, c) => clean($(c).text())).get();
      if (cells.length === 2) {
        const [k, v] = cells;
        if (k.length >= 2 && k.length <= 42 && v.length >= 1 && v.length <= 320 && !seenK.has(k) && !/share|comment|author/i.test(k)) {
          seenK.add(k); summary.push([k, v]);
        }
      }
    });
  });
  // ---- summary fallback: labeled lines ----
  if (summary.length < 3) {
    scope.find("p, li").each((_, el) => {
      if (summary.length >= 12) return;
      const line = clean($(el).text());
      const m = line.match(/^([^:：]{2,34})\s*[:：]\s*(.{2,300})$/);
      if (!m) return;
      const k = clean(m[1]);
      if (SUMMARY_LABELS.some((l) => k.toLowerCase() === l || k.toLowerCase().startsWith(l)) && !seenK.has(k)) {
        seenK.add(k); summary.push([k, clean(m[2])]);
      }
    });
  }
  if (summary.length) out.summary = summary.slice(0, 14);

  // ---- posts (structured): <details> blocks with summary title + labeled rows ----
  const dPosts = [];
  scope.find("details").each((_, det) => {
    const $det = $(det);
    const $sum = $det.find("summary").first();
    if (!$sum.length) return;
    let title = clean($sum.find("span, b, strong").first().text()) || clean($sum.text());
    let vacancy = "";
    const badgeM = clean($sum.text()).match(/পদ\s*[:：]\s*([^\s][^·|]*)/);
    if (badgeM) vacancy = clean(badgeM[1]).slice(0, 30);
    title = clean(title.replace(/^[০-৯0-9]+[.।)]\s*/, "")).slice(0, 95);
    if (title.length < 3) return;
    const post = { name: title };
    if (vacancy) post.vacancy = vacancy;
    const marked = new Set();
    const cands = $det.find("div, p, li, tr").toArray()
      .sort((a, b) => $(b).parents().length - $(a).parents().length); // deepest first
    for (const el of cands) {
      const $e = $(el);
      if ($e.find("*").toArray().some((c) => marked.has(c))) continue; // ancestor of a matched block
      const t = clean($e.text());
      const f = t.length <= 700 ? fieldOf(t) : null;
      if (f) {
        marked.add(el);
        if (f.key === "duty" || f.key === "extra") post.extra = clean(((post.extra || "") + " " + f.value)).slice(0, 420);
        else if (!post[f.key]) post[f.key] = f.value.slice(0, 320);
      }
    }
    $det.find("div, p, li").each((_, el) => {
      if (marked.has(el)) return;
      const $e = $(el);
      if ($e.find("*").toArray().some((c) => marked.has(c))) return;
      if ($e.parents().toArray().some((p) => marked.has(p))) return;
      if ($e.closest("summary").length) return;
      let t = clean($e.text());
      if (t.length < 15 || t.length > 700 || fieldOf(t)) return;
      const lm = t.match(/^([^:：]{2,40})[:：]\s*(.+)$/);
      if (lm && FIELD_LABELS.some(([, labels]) => labels.some((l) => clean(lm[1]).toLowerCase().startsWith(l)))) t = lm[2];
      if ((post.extra || "").includes(t.slice(0, 30))) return;
      post.extra = clean(((post.extra || "") + " " + t)).slice(0, 420);
    });
    if (post.qualification || post.experience || post.salary || post.vacancy) dPosts.push(post);
  });
  if (dPosts.length >= 2) out.posts = dPosts.slice(0, 40);

  // ---- posts (generic fallback): numbered/heading blocks + labeled lines ----
  const posts = [];
  let cur = null;
  const blocks = scope.find("h2, h3, h4, h5, p, li").toArray();
  for (const el of blocks) {
    const $el = $(el);
    if ($el.closest("table").length) continue;
    const text = clean($el.text());
    if (!text) continue;
    if (/সম্পর্কিত|আরও পড়ুন|related (post|job)|share this/i.test(text)) break;
    const tag = el.tagName.toLowerCase();
    const numM = text.match(/^[০-৯0-9]+[.।)]\s*(.{3,90})$/);
    const strongText = clean($el.find("strong, b").first().text());
    const isTitle = (tag.startsWith("h") && text.length >= 3 && text.length <= 95 && !fieldOf(text)) ||
      (numM && strongText.length >= text.length * 0.6 && !fieldOf(text));
    if (isTitle) {
      const name = clean(numM ? numM[1] : text).replace(/[:：]$/, "");
      if (name.length >= 3 && !/^(আবেদন|সারসংক্ষেপ|summary|how to apply|বিস্তারিত)/i.test(name)) {
        cur = { name };
        posts.push(cur);
        continue;
      }
    }
    if (!cur) continue;
    const f = fieldOf(text);
    if (f) {
      if (f.key === "duty" || f.key === "extra") cur.extra = clean(((cur.extra || "") + " " + f.value)).slice(0, 420);
      else if (!cur[f.key]) cur[f.key] = f.value.slice(0, 320);
    } else if (text.length >= 12 && text !== cur.name) {
      cur.extra = clean(((cur.extra || "") + " " + text)).slice(0, 420);
    }
    if (posts.length >= 40) break;
  }
  if (!out.posts && posts.length >= 2) {
    const hasField = (p) => p.qualification || p.experience || p.salary || p.vacancy;
    const withFields = posts.filter(hasField);
    // একটা post-এরও structured field না থাকলে ওগুলো আসলে page-এর section heading (bdjobslive ধরনের) — posts হিসেবে রাখা যাবে না
    if (withFields.length >= 2) out.posts = posts.filter((p) => hasField(p) || (p.extra || "").length >= 40);
    else if (withFields.length === 1) out.posts = withFields;
  }

  // ---- official notice images ----
  const imgs = [], seenI = new Set();
  scope.find("img").each((_, img) => {
    if (imgs.length >= 6) return;
    const raw = $(img).attr("src") || $(img).attr("data-src") || $(img).attr("data-lazy-src");
    if (!raw) return;
    let u;
    try { u = new URL(raw, pageUrl).href; } catch { return; }
    if (!/\.(jpe?g|png)(\?|#|$)/i.test(u)) return;
    if (/logo|icon|avatar|sprite|banner|advert|placeholder|gravatar/i.test(u)) return;
    const w = Number($(img).attr("width") || 0);
    if (w && w < 320) return;
    if (seenI.has(u)) return;
    seenI.add(u); imgs.push(u);
  });
  if (imgs.length) out.images = imgs;

  // ---- real apply links (off-site) ----
  let host = "";
  try { host = new URL(pageUrl).hostname.replace(/^www\./, ""); } catch { /* ignore */ }
  const links = [], seenL = new Set();
  scope.find("a").each((_, a) => {
    if (links.length >= 4) return;
    const href = $(a).attr("href");
    if (!href) return;
    let u;
    try { u = new URL(href, pageUrl); } catch { return; }
    if (!/^https?:$/.test(u.protocol)) return;
    const h = u.hostname.replace(/^www\./, "");
    if (h === host || /facebook\.|twitter\.|youtube\.|linkedin\.|instagram\.|t\.me|wa\.me|share/i.test(h)) return;
    const label = clean($(a).text());
    const isApply = /আবেদন|apply/i.test(label) || h.includes("teletalk.com.bd") || /official|অফিসিয়াল/i.test(label);
    if (!isApply || seenL.has(u.href)) return;
    seenL.add(u.href);
    links.push({ label: label.slice(0, 44) || h, url: u.href });
  });
  if (links.length) out.applyLinks = links;

  // ---- how-to-apply note ----
  let note = "";
  const methodRow = (out.summary || []).find(([k]) => /আবেদন পদ্ধতি|আবেদনের মাধ্যম|আবেদনের নিয়ম/.test(k));
  if (methodRow) note = methodRow[1].slice(0, 320);
  const allBlocks = scope.find("h2, h3, h4, p").toArray();
  for (let i = 0; i < allBlocks.length && !note; i++) {
    const t = clean($(allBlocks[i]).text());
    if (/^(আবেদন পদ্ধতি|আবেদনের নিয়ম|যেভাবে আবেদন|how to apply)/i.test(t)) {
      const parts = [];
      for (let j = i + 1; j < Math.min(i + 4, allBlocks.length); j++) {
        const nt = clean($(allBlocks[j]).text());
        if (nt.length >= 15) parts.push(nt);
        if (parts.join(" ").length > 420) break;
      }
      const joined = parts.join(" ").slice(0, 480);
      if (joined.length >= 25) note = joined;
    }
  }
  if (!note) {
    for (const el of allBlocks) {
      const t = clean($(el).text());
      if (/আবেদনপত্র/.test(t) && /(ডাকযোগে|ই-?মেইল|ইমেইল|সরাসরি)/.test(t) && t.length <= 520) { note = t; break; }
    }
  }
  if (note) out.applyNote = note;

  return out;
}

function readJson(path, fallback) {
  try { return JSON.parse(fs.readFileSync(path, "utf8")); } catch { return fallback; }
}

async function main() {
  const jobsRaw = readJson("public/jobs.json", []);
  const privRaw = readJson("public/private.json", []);
  const jobs = Array.isArray(jobsRaw) ? jobsRaw : jobsRaw.items || [];
  const priv = Array.isArray(privRaw) ? privRaw : privRaw.items || [];
  const all = [...jobs, ...priv];
  const details = readJson("public/details.json", {});
  const today = todayDhaka();
  let fetched = 0, added = 0, synthesized = 0;

  const alive = all.filter((j) => j && j.id && (!j.deadline || diffDays(j.deadline, today) >= -1));
  alive.sort((a, b) => String(b.posted || "").localeCompare(String(a.posted || "")));

  for (const job of alive) {
    const prev = details[job.id];
    const fresh = prev && prev.fetchedAt && diffDays(today, prev.fetchedAt) <= REFRESH_DAYS;
    if (ONLY && !job.id.includes(ONLY)) continue;

    // Teletalk: page is a JS app — no fetch; the API's application_site IS the direct apply link.
    if (job.source === "teletalk") {
      if (!fresh && job.applySite) {
        details[job.id] = { applyLinks: [{ label: "Application Site", url: job.applySite }], fetchedAt: today };
        synthesized++;
      }
      continue;
    }
    if (fresh || fetched >= MAX_FETCH) continue;
    const url = job.sourceUrl || job.applyUrl;
    if (!url || !/^https?:\/\//.test(url)) continue;
    fetched++;
    try {
      const html = await fetchText(url, { headers: { "User-Agent": BROWSER_UA }, signal: AbortSignal.timeout(30000) });
      if (!html) { details[job.id] = { fetchedAt: today }; continue; }
      const d = extract(html, url);
      details[job.id] = { ...d, fetchedAt: today };
      if (d.summary || d.posts || d.images || d.applyNote) added++;
      console.log("enriched", job.id, "posts:", (d.posts || []).length, "summary:", (d.summary || []).length, "imgs:", (d.images || []).length, "links:", (d.applyLinks || []).length);
    } catch (e) {
      console.log("enrich failed", job.id, String(e && e.message || e).slice(0, 90));
      details[job.id] = { fetchedAt: today };
    }
  }

  // prune details of jobs no longer in the feed
  const aliveIds = new Set(all.map((j) => j.id));
  for (const id of Object.keys(details)) if (!aliveIds.has(id)) delete details[id];

  fs.writeFileSync("public/details.json", JSON.stringify(details));
  console.log(`details.json: ${Object.keys(details).length} entries | fetched ${fetched} | with-content ${added} | teletalk-synthesized ${synthesized}`);
}
main();
