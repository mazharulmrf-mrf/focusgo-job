// Private jobs (শুধু MGTLink-এর জন্য): BDJobs-এর বেসরকারি চাকরি — bdjobslive category page থেকে।
// সরকারি jobs.json-এ এগুলো যায় না; আলাদা public/private.json-এ থাকে, StudyPlano এটা পড়ে না।
// এই script fail করলেও workflow-এর বাকি কাজ থামবে না (শেষে catch — exit code সবসময় 0)।
import fs from "node:fs";
import * as cheerio from "cheerio";
import crypto from "node:crypto";
import { findDeadline, findDate, findPositions, todayDhaka, diffDays } from "./lib.mjs";

const OUT = "public/private.json";
const today = todayDhaka();
const read = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return []; } };
const idOf = (url) => crypto.createHash("sha1").update(url).digest("hex").slice(0, 12);
const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
async function getBrowser(url) {
  const r = await fetch(url, { headers: { "User-Agent": BROWSER_UA }, signal: AbortSignal.timeout(25000) });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.text();
}
// Management Studies-এর ছাত্রদের জন্য প্রাসঙ্গিক BDJobs category-গুলো (প্রাসঙ্গিকতা অনুযায়ী সাজানো)
const CATS = [
  "general-management-admin-jobs",
  "ngo-development-jobs", // NGO/উন্নয়ন সংস্থা (NGO Forum-সহ; ওদের নিজের সাইট fetch হয় না, Bdjobs-এই পোস্ট হয়)
  "accounting-finance-jobs",
  "bank-financial-institution-jobs",
  "commercial-jobs",
  "e-commerce-digital-marketing-jobs",
  "fresher-jobs",
  "hot-jobs",
];
const MAX_DETAIL = 60;

async function main() {
  const prev = read(OUT);
  const byId = new Map(prev.map((j) => [j.id, j]));
  const links = [];
  const seen = new Set();
  for (const c of CATS) {
    try {
      const html = await getBrowser(`https://bdjobslive.com/bdjobs-circular/${c}`);
      const $l = cheerio.load(html);
      $l('a[href*="/bdjobs-details/"]').each((_, a) => {
        try { const u = new URL($l(a).attr("href"), "https://bdjobslive.com").href; if (!seen.has(u)) { seen.add(u); links.push(u); } } catch {}
      });
    } catch (e) { console.warn("category fail:", c, e.message); }
  }
  console.log(`Private: category-গুলোতে মোট ${links.length}টি post`);
  let fresh = 0;
  for (const url of links.slice(0, MAX_DETAIL)) {
    try {
      const html = await getBrowser(url);
      const $ = cheerio.load(html);
      const pageText = clean($("body").text());
      const titleTag = clean($("title").text()); // "Job Title | Company - BDJobs Live"
      const parts = titleTag.split("|").map((x) => x.trim());
      const title = (clean($("h1").first().text()) || parts[0] || "").replace(/⭐/g, "").replace(/\s*Featured Job\s*$/i, "").trim();
      const org = (parts[1] || "").replace(/\s*-\s*BDJobs Live.*$/i, "").trim();
      if (!title || title.length < 3) continue;
      if (/intern|ইন্টার্ন/i.test(title)) continue; // internship আলাদা feed-এ আছে
      const deadline = findDeadline(pageText);
      const pubM = pageText.match(/Published\s*:?\s*(\d{1,2}\s+[A-Za-z]+\s+\d{4})/i);
      const posted = pubM ? findDate(pubM[1]) : null;
      const locM = pageText.match(/Location\s*:?\s*([^|]{2,60}?)(?=\s+Salary\s*:|\s+Experience\s*:|$)/i);
      const item = {
        id: "prv-" + idOf(url), title, org,
        location: locM ? clean(locM[1]) : null,
        positions: (() => { const v = findPositions(pageText); return v && /\d/.test(v) ? v.replace(/,+$/, "") : null; })(),
        posted, deadline, applyUrl: url, source: "bdjobs", priv: true,
      };
      byId.set(item.id, item); fresh++;
    } catch (e) { console.warn("  private detail fail:", e.message); }
  }
  if (!fresh && !prev.length) { console.log("কিছুই পাওয়া যায়নি — ফাইল লেখা হলো না"); return; }
  // একই post দুই category/URL-এ এলে একটাই থাকবে (শিরোনাম+প্রতিষ্ঠান মিলিয়ে, punctuation উপেক্ষা করে)
  const dedup = new Map();
  for (const j of byId.values()) {
    const k = clean(`${j.title}|${j.org}`).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    if (!dedup.has(k)) dedup.set(k, j);
  }
  const list = [...dedup.values()]
    .filter((j) => !/intern|ইন্টার্ন/i.test(j.title || ""))
    .filter((j) => (j.deadline ? diffDays(j.deadline, today) >= 0 : j.posted ? diffDays(today, j.posted) <= 30 : false))
    .sort((a, b) => ((a.deadline || "9999") < (b.deadline || "9999") ? -1 : 1));
  fs.writeFileSync(OUT, JSON.stringify(list, null, 2));
  console.log(`✔ private=${list.length} (নতুন scrape ${fresh}টি)`);
}
main().catch((e) => console.error("private scrape fail:", e.message));
