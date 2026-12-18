// Runs in GitHub Actions right after the scrape commit. If the new jobs.json
// contains circulars that the previous commit did not have, it asks the
// StudyPlano Vercel function (/api/notify) to send ONE batched push about them.
// Without the NOTIFY_SECRET repo secret it quietly does nothing.
import { execSync } from "node:child_process";

const secret = process.env.NOTIFY_SECRET;
if (!secret) { console.log("NOTIFY_SECRET not set — skipping push."); process.exit(0); }

const readAt = (rev) => {
  try {
    const raw = execSync(`git show ${rev}:public/jobs.json`, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    const d = JSON.parse(raw);
    return Array.isArray(d) ? d : (d.jobs || []);
  } catch (e) { return null; }
};

const cur = readAt("HEAD");
const prev = readAt("HEAD~1");
if (!cur || !prev) { console.log("Could not read both jobs.json versions — skipping."); process.exit(0); }

const prevIds = new Set(prev.map((j) => String(j && j.id)));
const fresh = cur.filter((j) => j && j.id != null && !prevIds.has(String(j.id)));
console.log(`New circulars: ${fresh.length}`);
if (!fresh.length) process.exit(0);
if (fresh.length > 30) {
  console.log("Too many new at once (likely a re-scrape or id change) — skipping push to avoid spam.");
  process.exit(0);
}

const first = fresh[0];
const firstLabel = [first.title, first.org].filter(Boolean).join(" — ");
const body = fresh.length === 1
  ? (firstLabel || "একটা নতুন সার্কুলার এসেছে")
  : `${fresh.length}টা নতুন সার্কুলার এসেছে${firstLabel ? ` — যেমন: ${firstLabel}` : ""}`;

const res = await fetch("https://studyplano.vercel.app/api/notify", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ secret, title: "📋 নতুন সরকারি চাকরির সার্কুলার", body }),
});
console.log("notify →", res.status, (await res.text()).slice(0, 300));
