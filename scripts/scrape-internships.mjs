// চালান: node scripts/scrape-internships.mjs
// ফল: public/internships.json — MGTLink অ্যাপের Internship অংশের feed (সরকারি jobs.json থেকে সম্পূর্ণ আলাদা,
// তাই StudyPlano-র সরকারি-only feed-এ কোনো প্রভাব পড়ে না)।
// সোর্স: (১) bdjobslive-এর BDJobs internship category পেজ, (২) data/manual-internships.json-এর
// হাতে-দেওয়া entry (manual:true — যেমন BRAC BRIDGE, bKash bnext; scraper এগুলো কখনো মোছে না)।
import fs from "node:fs";
import crypto from "node:crypto";
import * as cheerio from "cheerio";
import { findDate, findDeadline, todayDhaka } from "./lib.mjs";

const OUT = "public/internships.json", MANUAL = "data/manual-internships.json";
const UA = "Mozilla/5.0 (compatible; FocusGoJobsBot/1.0)";
const today = todayDhaka();

const read = (p, d) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return d; } };
const idOf = (url) => crypto.createHash("sha1").update(url).digest("hex").slice(0, 12);
const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();

// bdjobslive তারিখ দেয় US ফরম্যাটে ("Dec 15, 2026") — lib.mjs-এর findDate এটা ধরে না, তাই আলাদা parser।
const US_MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function usDate(text) {
  const m = String(text || "").match(/(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2}),\s*(\d{4})/i);
  if (!m) return null;
  const mo = US_MONTHS[m[1].slice(0, 3).toLowerCase()];
  const d = +m[2], y = +m[3];
  if (!mo || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

async function get(url) {
  const r = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(25000) });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.text();
}

// bdjobslive internship category: প্রতিটি কার্ড একটা <a href="/bdjobs-details/...">,
// ভেতরে <h3>-তে title, তার পরের <span>-এ প্রতিষ্ঠান, আর text-এর ভেতর "Deadline: <date>"।
async function fromBdjobsLive(prev) {
  const html = await get("https://bdjobslive.com/bdjobs-circular/internship-opportunity");
  const $ = cheerio.load(html);
  const seen = new Set(), out = [];
  $('a[href*="/bdjobs-details/"]').each((_, a) => {
    const href = $(a).attr("href");
    if (!href) return;
    let url; try { url = new URL(href, "https://bdjobslive.com").href; } catch { return; }
    if (seen.has(url)) return; seen.add(url);
    const h3 = $(a).find("h3").first();
    const title = clean(h3.text());
    if (!title) return;
    const org = clean(h3.next("span").text()) || null;
    const text = clean($(a).text());
    const deadline = findDeadline(text) || usDate(text) || findDate(text);
    if (deadline && deadline < today) return; // মেয়াদ শেষ — বাদ
    const id = idOf(url);
    const posted = (prev[id] && prev[id].posted) || today; // আগের run-এ থাকলে posted date অপরিবর্তিত
    out.push({
      id, org, title, positions: null, posted, startDate: posted, deadline,
      eligibility: null, applyMode: "অনলাইন", applyUrl: url, pdfUrl: null,
      sourceUrl: url, applySite: null, orgWebsite: null, source: "bdjobslive",
      priority: null, summary: null,
    });
  });
  return out;
}

const prev = {};
for (const x of read(OUT, [])) if (x && x.id) prev[x.id] = x;

let scraped = [];
try { scraped = await fromBdjobsLive(prev); }
catch (e) { console.warn("bdjobslive failed:", e.message); }

// সোর্স থেকে কিছুই না এলে পুরনো ফাইল অপরিবর্তিত রাখা হয় — সাইটের সাময়িক সমস্যায় feed মুছে যাবে না।
if (!scraped.length) { console.warn("No internships scraped — keeping previous file untouched."); process.exit(0); }

const manual = read(MANUAL, []).filter((x) => x && (!x.deadline || x.deadline >= today));
const mIds = new Set(manual.map((x) => x.id));
const merged = [...manual, ...scraped.filter((x) => !mIds.has(x.id))]
  .sort((a, b) => (a.deadline || "9999").localeCompare(b.deadline || "9999"));

fs.writeFileSync(OUT, JSON.stringify(merged, null, 2));
console.log(`internships.json: ${merged.length} items (${manual.length} manual, ${merged.length - manual.length} scraped)`);
