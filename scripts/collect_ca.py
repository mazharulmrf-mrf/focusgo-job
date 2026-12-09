#!/usr/bin/env python3
"""Daily Current-Affairs candidate collector for StudyPlano (HYBRID pipeline, stage 1).

Zero-AI collector: pulls RSS feeds from major Bangladeshi + international
news outlets, dedupes near-identical stories, scores them for exam
relevance with a transparent keyword list, and writes the top ~20 to
public/ca-candidates.json. An AI stage (the daily cron) then picks 5-7,
verifies the facts, and writes the final question+answer set to
public/ca.json. This script never touches ca.json.

Deps: Python 3 stdlib + feedparser only.
Run:  python3 scripts/collect_ca.py
"""

import json
import re
import sys
import unicodedata
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

import feedparser

# --------------------------------------------------------------------------
# Config — edit feeds here. Each entry: (display name, RSS URL).
# A dead/slow feed is skipped, never fatal.
#
# Notes (verified 2026-12-10):
# - Dhaka Tribune needs the trailing slash (/feed/); /feed is a 404 page.
# - Daily Star /rss.xml and TBS /rss.xml are served but STALE upstream
#   (months/years-old items only), so they currently contribute 0 items;
#   the 48h window filters the fossils out. Kept in the list — they will
#   start contributing again if the outlets fix their feeds. (TBS /feed
#   is a plain 404, so /rss.xml is used instead.)
# - bdnews24 (bangla.bdnews24.com/feed) no longer serves RSS — every feed
#   path returns the HTML homepage. Dropped until they restore one.
# - Ittefaq (ittefaq.com.bd/feed) and Jugantor (jugantor.com/feed/rss.xml)
#   sit behind a Cloudflare JS challenge that no plain HTTP client can
#   pass. Dropped; re-add here if they ever serve an open feed.
# --------------------------------------------------------------------------
FEEDS = [
    ("Prothom Alo", "https://www.prothomalo.com/feed"),
    ("Daily Star", "https://www.thedailystar.net/rss.xml"),
    ("Dhaka Tribune", "https://www.dhakatribune.com/feed/"),
    ("TBS", "https://www.tbsnews.net/rss.xml"),
    ("Al Jazeera", "https://www.aljazeera.com/xml/rss/all.xml"),
]

USER_AGENT = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
              "(KHTML, like Gecko) Chrome/120.0 Safari/537.36")

FETCH_TIMEOUT = 20          # seconds per feed
WINDOW_HOURS = 48           # only items from the last ~48h
TOP_N = 20                  # candidates written to the file
SUMMARY_MAX = 300           # chars
DHAKA = timezone(timedelta(hours=6))

# Exam-relevance boost keywords (Bangla + English). Each hit adds points.
BOOST_KEYWORDS = [
    "অর্থনীতি", "জিডিপি", "প্রবৃদ্ধি", "মূল্যস্ফীতি", "বাজেট", "এডিবি",
    "বিশ্ব ব্যাংক", "আইএমএফ", "একনেক", "প্রকল্প", "মন্ত্রিসভা", "নিয়োগ",
    "পদত্যাগ", "রাষ্ট্রপতি", "প্রধান উপদেষ্টা", "নির্বাচন কমিশন", "সংবিধান",
    "প্রতিবেদন", "সূচক", "জরিপ", "নোবেল", "পুরস্কার", "বিশ্বকাপ", "রেকর্ড",
    "চুক্তি", "সম্মেলন", "জলবায়ু", "নদী", "সীমান্ত",
    "GDP", "budget", "inflation", "ADB", "World Bank", "IMF", "ECNEC",
    "Nobel", "award", "summit", "election commission", "report", "index",
    "treaty",
]

# Penalised topics — party-politics noise, crime/court, accidents, weather,
# daily market moves, entertainment, routine match reports. Sports
# records/awards stay allowed via the boost list (রেকর্ড, পুরস্কার, বিশ্বকাপ).
PENALTY_KEYWORDS = [
    "সমাবেশ", "বিক্ষোভ", "মিছিল", "হরতাল", "অবরোধ", "কর্মসূচি ঘোষণা",
    "মামলা", "গ্রেপ্তার", "আটক", "রিমান্ড", "জামিন", "দুর্ঘটনা", "নিহত",
    "আহত", "অগ্নিকাণ্ড", "আবহাওয়া", "বৃষ্টির সম্ভাবনা", "তাপমাত্রা",
    "শেয়ারবাজার", "লেনদেন", "সিনেমা", "চলচ্চিত্র", "নাটক", "গান",
    "অভিনেতা", "অভিনেত্রী", "বিনোদন",
    "rally", "protest march", "arrested", "lawsuit", "court case",
    "accident", "killed in", "weather forecast", "stock market today",
    "movie", "film star", "celebrity",
]


# --------------------------------------------------------------------------
# Helpers
# --------------------------------------------------------------------------
def strip_html(text: str) -> str:
    text = re.sub(r"<[^>]+>", " ", text or "")
    text = unicodedata.normalize("NFC", text)
    return re.sub(r"\s+", " ", text).strip()


def entry_time(entry) -> datetime | None:
    for attr in ("published_parsed", "updated_parsed"):
        t = getattr(entry, attr, None)
        if t:
            try:
                return datetime(*t[:6], tzinfo=timezone.utc)
            except (TypeError, ValueError):
                pass
    return None


# Several BD feeds embed HTML named entities (&nbsp;, &rsquo;, ...) that are
# undefined in XML and make strict parsers truncate the feed. Strip any named
# entity that XML itself does not define before parsing.
_NAMED_ENTITY = re.compile(r"&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)[A-Za-z][A-Za-z0-9]+;")


def download(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=FETCH_TIMEOUT) as resp:
        raw = resp.read()
    return _NAMED_ENTITY.sub("", raw.decode("utf-8", errors="replace"))


def fetch_feed(name: str, url: str, cutoff: datetime) -> list[dict]:
    """Fetch one feed; any failure returns [] (never raises)."""
    try:
        parsed = feedparser.parse(download(url))
        if not parsed.entries:
            print(f"[warn] {name}: no entries parsed "
                  f"(bozo={getattr(parsed, 'bozo', '?')})", file=sys.stderr)
            return []
    except Exception as exc:  # noqa: BLE001 — one dead feed must not kill the run
        print(f"[warn] {name}: fetch failed ({exc})", file=sys.stderr)
        return []

    items = []
    for e in parsed.entries:
        title = strip_html(getattr(e, "title", ""))
        if not title:
            continue
        when = entry_time(e)
        if when is not None and when < cutoff:
            continue
        summary = strip_html(
            getattr(e, "summary", "") or getattr(e, "description", "")
        )[:SUMMARY_MAX]
        items.append({
            "title": title,
            "summary": summary,
            "source": name,
            "url": getattr(e, "link", ""),
            "published": when.astimezone(DHAKA).isoformat() if when else None,
        })
    print(f"[ok] {name}: {len(items)} items in window")
    return items


_PUNCT = re.compile(r"[^\w\s]", re.UNICODE)
_STOP = {"the", "a", "an", "of", "in", "on", "to", "and", "ও", "এবং", "এর"}


def title_tokens(title: str) -> set[str]:
    cleaned = _PUNCT.sub(" ", title.lower())
    return {t for t in cleaned.split() if t and t not in _STOP}


def dedupe(items: list[dict]) -> list[dict]:
    """Drop near-duplicate titles (Jaccard token overlap >= 0.6).

    Among duplicates keep the one with the longest summary.
    """
    kept: list[dict] = []
    kept_tokens: list[set[str]] = []
    for item in sorted(items, key=lambda x: -len(x["summary"])):
        toks = title_tokens(item["title"])
        dup = False
        for i, kt in enumerate(kept_tokens):
            if not toks or not kt:
                continue
            sim = len(toks & kt) / len(toks | kt)
            if sim >= 0.6:
                dup = True
                break
        if not dup:
            kept.append(item)
            kept_tokens.append(toks)
    return kept


def score(item: dict) -> float:
    text = item["title"] + " " + item["summary"]
    low = text.lower()
    s = 0.0
    for kw in BOOST_KEYWORDS:
        if kw.lower() in low:
            # title hits weigh more than summary hits
            s += 3.0 if kw.lower() in item["title"].lower() else 1.5
    for kw in PENALTY_KEYWORDS:
        if kw.lower() in low:
            s -= 4.0
    # mild recency bonus: newer is slightly better
    if item["published"]:
        try:
            age_h = (datetime.now(DHAKA)
                     - datetime.fromisoformat(item["published"])).total_seconds() / 3600
            s += max(0.0, 1.0 - age_h / WINDOW_HOURS)
        except ValueError:
            pass
    return s


def main() -> int:
    now_dhaka = datetime.now(DHAKA)
    cutoff = datetime.now(timezone.utc) - timedelta(hours=WINDOW_HOURS)

    all_items: list[dict] = []
    for name, url in FEEDS:
        all_items.extend(fetch_feed(name, url, cutoff))
    print(f"total collected: {len(all_items)}")

    unique = dedupe(all_items)
    print(f"after dedupe: {len(unique)}")

    for it in unique:
        it["score"] = round(score(it), 2)
    unique.sort(key=lambda x: (-x["score"], x["published"] or ""))
    top = unique[:TOP_N]

    out = {
        "date": now_dhaka.strftime("%Y-%m-%d"),
        "generatedAt": now_dhaka.isoformat(),
        "items": [
            {k: it[k] for k in ("title", "summary", "source", "url",
                                "published", "score")}
            for it in top
        ],
    }

    out_path = Path(__file__).resolve().parent.parent / "public" / "ca-candidates.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(
        json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(f"wrote {out_path} with {len(top)} candidates for {out['date']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
