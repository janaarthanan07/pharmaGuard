#!/usr/bin/env python3
"""
INTERACTX Backend Server (Python 3.12 stdlib + SQLite)
Serves both the static frontend and the /api/* endpoints on http://localhost:3000.
Provides persistent user registration/login, scrypt password hashing, server-side
sessions, biological interaction analysis, Europe PMC/RxNorm/Crossref research
retrieval, Gemini/OpenAI explanations, and private per-user analysis history.
"""

from __future__ import annotations

import base64
import concurrent.futures
import datetime as dt
import hashlib
import hmac
import http.cookies
import http.server
import json
import mimetypes
import os
import re
import secrets
import sqlite3
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parent
FRONTEND_DIR = (
    (BASE_DIR / "front end").resolve()
    if (BASE_DIR / "front end" / "data.js").is_file()
    else (BASE_DIR / ".." / "front end").resolve()
)
DATA_JS_PATH = FRONTEND_DIR / "data.js"
DB_PATH = Path(tempfile.gettempdir()) / "interactx.db" if os.environ.get("VERCEL") else BASE_DIR / "interactx.db"
ENV_PATH = BASE_DIR / ".env"

THIRTY_DAYS_SECONDS = 30 * 24 * 60 * 60
EUROPE_PMC_URL = "https://www.ebi.ac.uk/europepmc/webservices/rest/search"
RXNORM_URL = "https://rxnav.nlm.nih.gov/REST"
CROSSREF_URL = "https://api.crossref.org/works"
OPENAI_URL = "https://api.openai.com/v1/chat/completions"
GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models"

DB_LOCK = threading.Lock()


def load_dotenv(path: Path) -> None:
    if not path.exists():
        return
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


def utc_now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")


def new_id(prefix: str = "id") -> str:
    return f"{prefix}_{secrets.token_hex(12)}"


def _session_secret_bytes() -> bytes:
    secret = os.environ.get("SESSION_SECRET", "").strip()
    if not secret:
        secret = "interactx-ephemeral-dev-secret"
    return secret.encode("utf-8")


def _sign_session_token(user_id: str | None, email: str | None, csrf_token: str, expires_at: int) -> str:
    payload = json.dumps(
        {"uid": user_id, "email": email, "csrf": csrf_token, "exp": expires_at, "n": secrets.token_hex(8)},
        separators=(",", ":"),
    ).encode("utf-8")
    b64 = base64.urlsafe_b64encode(payload).decode("ascii").rstrip("=")
    sig = hmac.new(_session_secret_bytes(), b64.encode("ascii"), hashlib.sha256).digest()
    sig_b64 = base64.urlsafe_b64encode(sig).decode("ascii").rstrip("=")
    return f"{b64}.{sig_b64}"


def _verify_session_token(token: str, now: int) -> dict[str, Any] | None:
    if "." not in token:
        return None
    try:
        b64, sig_b64 = token.split(".", 1)
        expected = hmac.new(_session_secret_bytes(), b64.encode("ascii"), hashlib.sha256).digest()
        expected_b64 = base64.urlsafe_b64encode(expected).decode("ascii").rstrip("=")
        if not hmac.compare_digest(sig_b64, expected_b64):
            return None
        padded = b64 + "=" * (-len(b64) % 4)
        data = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
        if int(data.get("exp", 0)) <= now:
            return None
        csrf = data.get("csrf")
        if not isinstance(csrf, str) or not csrf:
            return None
        return {
            "sid": token,
            "user_id": data.get("uid"),
            "email": data.get("email"),
            "csrf_token": csrf,
            "is_new": False,
        }
    except Exception:
        return None


def load_drugs_from_js(path: Path) -> list[dict[str, Any]]:
    source = path.read_text(encoding="utf-8")
    # Strip single-line comments
    no_comments = re.sub(r"//.*", "", source)
    match = re.search(r"const\s+database\s*=\s*(\[[\s\S]*?\])\s*;", no_comments)
    if not match:
        raise RuntimeError(f"Could not locate database array in {path}")
    arr_text = match.group(1)
    # Quote unquoted JS object keys (id, name, class, targets, enzymes, pathways, role)
    arr_text = re.sub(r'([{\[,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:', r'\1"\2":', arr_text)
    # Remove trailing commas before ] or }
    arr_text = re.sub(r",\s*([\]}])", r"\1", arr_text)
    drugs = json.loads(arr_text)
    return drugs


DRUGS: list[dict[str, Any]] = load_drugs_from_js(DATA_JS_PATH)
DRUGS_BY_ID: dict[str, dict[str, Any]] = {d["id"]: d for d in DRUGS}


def get_db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


def init_db() -> None:
    with DB_LOCK:
        conn = get_db()
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id TEXT PRIMARY KEY,
                    email TEXT UNIQUE NOT NULL,
                    password_hash TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS user_sessions (
                    sid TEXT PRIMARY KEY,
                    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
                    csrf_token TEXT NOT NULL,
                    expires_at INTEGER NOT NULL,
                    created_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_sessions_expire ON user_sessions(expires_at);

                CREATE TABLE IF NOT EXISTS research_cache (
                    id TEXT PRIMARY KEY,
                    pair_key TEXT UNIQUE NOT NULL,
                    normalized_drugs TEXT NOT NULL,
                    status TEXT NOT NULL,
                    warnings TEXT NOT NULL,
                    fetched_at TEXT NOT NULL,
                    expires_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS research_papers (
                    id TEXT PRIMARY KEY,
                    cache_id TEXT NOT NULL REFERENCES research_cache(id) ON DELETE CASCADE,
                    source TEXT NOT NULL,
                    source_id TEXT NOT NULL,
                    pmid TEXT,
                    pmcid TEXT,
                    doi TEXT,
                    title TEXT NOT NULL,
                    authors TEXT NOT NULL,
                    journal TEXT,
                    year INTEGER,
                    abstract TEXT,
                    link TEXT NOT NULL,
                    coverage TEXT NOT NULL,
                    rank INTEGER NOT NULL,
                    crossref TEXT
                );

                CREATE TABLE IF NOT EXISTS ai_explanation_cache (
                    id TEXT PRIMARY KEY,
                    research_cache_id TEXT NOT NULL REFERENCES research_cache(id) ON DELETE CASCADE,
                    provider TEXT NOT NULL,
                    model TEXT NOT NULL,
                    input_hash TEXT NOT NULL,
                    explanation TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    UNIQUE(research_cache_id, provider, model, input_hash)
                );

                CREATE TABLE IF NOT EXISTS analysis_history (
                    id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    drug_a_id TEXT NOT NULL,
                    drug_b_id TEXT NOT NULL,
                    drug_a_name TEXT NOT NULL,
                    drug_b_name TEXT NOT NULL,
                    risk_level TEXT NOT NULL,
                    risk_label TEXT NOT NULL,
                    analysis_data TEXT NOT NULL,
                    research_data TEXT NOT NULL,
                    ai_explanation TEXT,
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_history_user ON analysis_history(user_id, created_at);
                """
            )
            conn.commit()
        finally:
            conn.close()


# --- Password Hashing (scrypt) ---

def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    n, r, p = 16384, 8, 1
    derived = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=n, r=r, p=p, dklen=64)
    return f"scrypt${n}${r}${p}${salt.hex()}${derived.hex()}"


def verify_password(stored_hash: str, password: str) -> bool:
    try:
        scheme, n_s, r_s, p_s, salt_hex, hash_hex = stored_hash.split("$")
        if scheme != "scrypt":
            return False
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(hash_hex)
        derived = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=int(n_s),
            r=int(r_s),
            p=int(p_s),
            dklen=len(expected),
        )
        return hmac.compare_digest(derived, expected)
    except Exception:
        return False


EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def validate_credentials(body: Any) -> tuple[str, str] | tuple[None, None]:
    if not isinstance(body, dict):
        return None, None
    email = str(body.get("email") or "").strip().lower()
    password = body.get("password")
    if not email or len(email) > 254 or not EMAIL_RE.match(email):
        return None, None
    if not isinstance(password, str) or len(password) < 12 or len(password) > 128:
        return None, None
    return email, password


# --- Biological Interaction Analysis ---

def safe_id(value: str) -> str:
    return re.sub(r"(^-|-$)", "", re.sub(r"[^a-z0-9]+", "-", value.lower()))


def has_inhibitor(role: str) -> bool:
    return bool(re.search(r"inhibitor", role, re.I))


def has_inducer(role: str) -> bool:
    return bool(re.search(r"inducer", role, re.I))


def is_processed_by(role: str) -> bool:
    return bool(re.search(r"substrate|metabolized by|requires activation", role, re.I))


def analyze_interaction(drug_a: dict[str, Any], drug_b: dict[str, Any]) -> dict[str, Any]:
    shared_targets = list(dict.fromkeys(t for t in drug_a["targets"] if t in set(drug_b["targets"])))
    shared_pathways = list(dict.fromkeys(p for p in drug_a["pathways"] if p in set(drug_b["pathways"])))

    enzyme_map: dict[str, dict[str, Any]] = {}
    for ea in drug_a["enzymes"]:
        for eb in drug_b["enzymes"]:
            if ea["name"] != eb["name"]:
                continue
            a_alters_b = (has_inhibitor(ea["role"]) or has_inducer(ea["role"])) and is_processed_by(eb["role"])
            b_alters_a = (has_inhibitor(eb["role"]) or has_inducer(eb["role"])) and is_processed_by(ea["role"])
            kind = "potential-pharmacokinetic" if (a_alters_b or b_alters_a) else "shared-enzyme"
            direction = None
            if a_alters_b:
                direction = f"{drug_a['name']} may alter {drug_b['name']} processing"
            elif b_alters_a:
                direction = f"{drug_b['name']} may alter {drug_a['name']} processing"
            if ea["name"] not in enzyme_map:
                enzyme_map[ea["name"]] = {
                    "enzyme": ea["name"],
                    "drugARole": ea["role"],
                    "drugBRole": eb["role"],
                    "kind": kind,
                    "potentiallyActionable": a_alters_b or b_alters_a,
                    "direction": direction,
                }
    enzyme_interactions = list(enzyme_map.values())

    if any(item["potentiallyActionable"] for item in enzyme_interactions):
        summary = {
            "level": "high",
            "label": "Potential pharmacokinetic interaction",
            "reason": "An inhibitor or inducer shares an enzyme with a medicine processed by that enzyme.",
        }
    elif shared_targets or shared_pathways:
        summary = {
            "level": "moderate",
            "label": "Potential pharmacodynamic relationship",
            "reason": "The medicines share biological targets or pathways in the demo dataset.",
        }
    else:
        summary = {
            "level": "unknown",
            "label": "No direct overlap in this dataset",
            "reason": "No shared primary targets, enzymes, or pathways were identified in the demo dataset.",
        }

    nodes: dict[str, dict[str, Any]] = {}
    edges: list[dict[str, Any]] = []

    def add_node(node_id: str, name: str, node_type: str) -> None:
        if node_id not in nodes:
            nodes[node_id] = {"data": {"id": node_id, "name": name, "type": node_type}}

    def add_attrs(drug: dict[str, Any], attr_type: str, attrs: list[Any], default_label: str) -> None:
        for attr in attrs:
            name = attr if isinstance(attr, str) else attr["name"]
            label = default_label if isinstance(attr, str) else attr["role"]
            nid = f"{attr_type}-{safe_id(name)}"
            add_node(nid, name, attr_type)
            edges.append({"data": {"id": f"{drug['id']}-{nid}", "source": drug["id"], "target": nid, "label": label}})

    add_node(drug_a["id"], drug_a["name"], "drug")
    add_node(drug_b["id"], drug_b["name"], "drug")
    for drug in (drug_a, drug_b):
        add_attrs(drug, "target", drug["targets"], "targets")
        add_attrs(drug, "enzyme", drug["enzymes"], "")
        add_attrs(drug, "pathway", drug["pathways"], "affects")

    return {
        "analyzedAt": utc_now_iso(),
        "disclaimer": "Educational prototype only. This result is not medical advice and must not be used for prescribing or changing medication.",
        "drugs": [drug_a, drug_b],
        "sharedTargets": shared_targets,
        "sharedPathways": shared_pathways,
        "enzymeInteractions": enzyme_interactions,
        "network": {"nodes": list(nodes.values()), "edges": edges},
        "summary": summary,
    }


# --- Research Retrieval (RxNorm + Europe PMC + Crossref) ---

def http_get_json(url: str, headers: dict[str, str] | None = None, timeout_sec: float = 10.0) -> Any:
    req = urllib.request.Request(url, headers={"Accept": "application/json", **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
        return json.loads(resp.read().decode("utf-8"))


def source_terms(name: str) -> list[str]:
    parenthetical = [part.strip() for m in re.findall(r"\(([^)]+)\)", name) for part in re.split(r"[;,/]", m)]
    base = re.sub(r"\s+", " ", re.sub(r"\s*\([^)]*\)", "", name)).strip()
    seen: list[str] = []
    for item in [base, *parenthetical]:
        if item and item not in seen:
            seen.append(item)
    return seen[:4]


def clean_term(term: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r'["\\]', " ", term)).strip()[:100]


def quoted_or(terms: list[str]) -> str:
    cleaned = list(dict.fromkeys(clean_term(t) for t in terms if clean_term(t)))
    if len(cleaned) == 1:
        return f'"{cleaned[0]}"'
    return "(" + " OR ".join(f'"{t}"' for t in cleaned) + ")"


def normalize_drug(drug: dict[str, Any], timeout_sec: float) -> dict[str, Any]:
    aliases = source_terms(drug["name"])
    normalized = {
        "id": drug["id"],
        "inputName": drug["name"],
        "canonicalName": aliases[0] if aliases else drug["name"],
        "rxcui": None,
        "aliases": aliases,
    }
    for term in aliases:
        try:
            qs = urllib.parse.urlencode({"term": term, "maxEntries": "1", "option": "1"})
            approx = http_get_json(f"{RXNORM_URL}/approximateTerm.json?{qs}", timeout_sec=timeout_sec)
            cand = (approx.get("approximateGroup") or {}).get("candidate") or []
            if not cand or not cand[0].get("rxcui"):
                continue
            rxcui = cand[0]["rxcui"]
            props = http_get_json(f"{RXNORM_URL}/rxcui/{urllib.parse.quote(str(rxcui))}/properties.json", timeout_sec=timeout_sec)
            canonical = (props.get("properties") or {}).get("name") or term
            merged = list(dict.fromkeys([canonical, *aliases]))
            return {**normalized, "canonicalName": canonical, "rxcui": rxcui, "aliases": merged}
        except Exception:
            continue
    return normalized


def strip_markup(val: Any) -> str:
    if not isinstance(val, str):
        return ""
    return re.sub(r"\s+", " ", re.sub(r"<[^>]*>", " ", val)).strip()


def paper_from_europe_pmc(record: dict[str, Any]) -> dict[str, Any]:
    source = record.get("source") or "MED"
    source_id = str(record.get("id") or record.get("pmid") or record.get("pmcid") or "")
    pmid = record.get("pmid") or (source_id if source == "MED" else None)
    doi = record.get("doi")
    if doi:
        doi = re.sub(r"^https?://doi\.org/", "", str(doi), flags=re.I)
    pub_year = str(record.get("pubYear") or "")
    year = int(pub_year) if re.match(r"^\d{4}$", pub_year) else None
    authors_raw = record.get("authorString") or ""
    authors = [a.strip() for a in re.split(r";\s*", authors_raw) if a.strip()] if isinstance(authors_raw, str) else []
    return {
        "source": "EUROPE_PMC",
        "sourceId": source_id,
        "pmid": str(pmid) if pmid else None,
        "pmcid": record.get("pmcid") or (source_id if source == "PMC" else None),
        "doi": doi,
        "title": strip_markup(record.get("title")) or "Untitled publication",
        "authors": authors,
        "journal": strip_markup(record.get("journalTitle")) or None,
        "year": year,
        "abstract": strip_markup(record.get("abstractText")) or None,
        "link": f"https://europepmc.org/article/{urllib.parse.quote(source)}/{urllib.parse.quote(source_id)}",
    }


def classify_coverage(paper: dict[str, Any], terms_a: list[str], terms_b: list[str]) -> str:
    text = f"{paper['title']} {paper.get('abstract') or ''}".lower()
    has_a = any(t.lower() in text for t in terms_a)
    has_b = any(t.lower() in text for t in terms_b)
    if has_a and has_b:
        return "specific-drug-pair"
    if has_a or has_b:
        return "single-drug"
    return "general-mechanism"


def enrich_crossref(paper: dict[str, Any], timeout_sec: float) -> dict[str, Any]:
    doi = paper.get("doi")
    if not doi:
        return paper
    mailto = os.environ.get("CROSSREF_MAILTO", "")
    ua = f"INTERACTX/1.0 (mailto:{mailto})" if mailto else "INTERACTX/1.0"
    try:
        res = http_get_json(f"{CROSSREF_URL}/{urllib.parse.quote(doi)}", headers={"User-Agent": ua}, timeout_sec=timeout_sec)
        msg = (res or {}).get("message")
        if not msg:
            return paper
        authors = paper["authors"]
        if isinstance(msg.get("author"), list):
            parsed = [" ".join(p for p in [a.get("given"), a.get("family")] if p) for a in msg["author"]]
            if any(parsed):
                authors = [p for p in parsed if p]
        year = paper["year"]
        dp = (msg.get("published") or {}).get("date-parts") or (msg.get("issued") or {}).get("date-parts")
        if dp and dp[0] and isinstance(dp[0][0], int):
            year = dp[0][0]
        return {
            **paper,
            "title": (msg.get("title") or [paper["title"]])[0],
            "authors": authors,
            "journal": (msg.get("container-title") or [paper["journal"]])[0],
            "year": year,
            "doi": msg.get("DOI") or doi,
            "crossref": {"checked": True, "url": msg.get("URL") or f"https://doi.org/{doi}"},
        }
    except Exception:
        return {**paper, "crossref": {"checked": False}}


def get_research_for_pair(drug_a: dict[str, Any], drug_b: dict[str, Any], detection: dict[str, Any]) -> dict[str, Any]:
    key = ":".join(sorted([drug_a["id"], drug_b["id"]]))
    now_epoch = int(time.time())

    with DB_LOCK:
        conn = get_db()
        try:
            row = conn.execute("SELECT * FROM research_cache WHERE pair_key = ?", (key,)).fetchone()
            if row and row["status"] == "ready" and row["expires_at"] > now_epoch:
                papers_rows = conn.execute(
                    "SELECT * FROM research_papers WHERE cache_id = ? ORDER BY rank ASC", (row["id"],)
                ).fetchall()
                return {
                    "cacheId": row["id"],
                    "status": row["status"],
                    "cached": True,
                    "fetchedAt": row["fetched_at"],
                    "expiresAt": dt.datetime.fromtimestamp(row["expires_at"], dt.timezone.utc).isoformat().replace("+00:00", "Z"),
                    "normalizedDrugs": json.loads(row["normalized_drugs"]),
                    "warnings": json.loads(row["warnings"]),
                    "papers": [
                        {
                            "id": p["id"],
                            "source": p["source"],
                            "pmid": p["pmid"],
                            "pmcid": p["pmcid"],
                            "doi": p["doi"],
                            "title": p["title"],
                            "authors": json.loads(p["authors"]),
                            "journal": p["journal"],
                            "year": p["year"],
                            "abstract": p["abstract"],
                            "link": p["link"],
                            "coverage": p["coverage"],
                            "rank": p["rank"],
                            "crossref": json.loads(p["crossref"]) if p["crossref"] else None,
                        }
                        for p in papers_rows
                    ],
                }
        finally:
            conn.close()

    timeout_sec = max(2.0, min(30.0, int(os.environ.get("RESEARCH_TIMEOUT_MS", "10000")) / 1000.0))
    ttl_days = max(1, min(30, int(os.environ.get("RESEARCH_CACHE_TTL_DAYS", "7"))))
    warnings: list[str] = []

    try:
        norm_a = normalize_drug(drug_a, timeout_sec)
        norm_b = normalize_drug(drug_b, timeout_sec)
        if not norm_a["rxcui"] or not norm_b["rxcui"]:
            warnings.append("One or more medicine names could not be confirmed with RxNorm; the dataset name was used for the search.")

        pair_query = f"{quoted_or(norm_a['aliases'])} AND {quoted_or(norm_b['aliases'])}"
        mech_terms = list(
            dict.fromkeys(
                [e["enzyme"] for e in detection["enzymeInteractions"]]
                + detection["sharedTargets"]
                + detection["sharedPathways"]
                + ["drug interaction"]
            )
        )
        mech_query = f"({quoted_or([norm_a['canonicalName'], norm_b['canonicalName']])}) AND {quoted_or(mech_terms[:6])}"

        def search_epmc(q: str, size: int) -> list[dict[str, Any]]:
            qs = urllib.parse.urlencode({"query": q, "format": "json", "resultType": "core", "pageSize": str(size), "synonym": "true"})
            data = http_get_json(f"{EUROPE_PMC_URL}?{qs}", timeout_sec=timeout_sec)
            return (data.get("resultList") or {}).get("result") or []

        pair_res = search_epmc(pair_query, 15)
        mech_res = search_epmc(mech_query, 10)
        raw_papers = [paper_from_europe_pmc(r) for r in pair_res + mech_res]

        priorities = {"specific-drug-pair": 0, "single-drug": 1, "general-mechanism": 2}
        seen_keys: set[str] = set()
        ranked: list[dict[str, Any]] = []
        for p in raw_papers:
            dedup_key = (p["doi"] or "").lower() or p["pmid"] or f"{p['title'].lower()}-{p['year'] or ''}"
            if not dedup_key or dedup_key in seen_keys:
                continue
            seen_keys.add(dedup_key)
            p["coverage"] = classify_coverage(p, norm_a["aliases"], norm_b["aliases"])
            ranked.append(p)

        ranked.sort(key=lambda p: (priorities[p["coverage"]], -(p["year"] or 0)))
        ranked = ranked[:15]
        papers = [enrich_crossref({**p, "rank": idx + 1}, timeout_sec) for idx, p in enumerate(ranked)]
        if not papers:
            warnings.append("No matching publications were returned by Europe PMC for this search.")
    except Exception as exc:
        warnings.append(f"Research retrieval encountered a network issue: {exc}")
        norm_a = {"id": drug_a["id"], "inputName": drug_a["name"], "canonicalName": drug_a["name"], "rxcui": None, "aliases": [drug_a["name"]]}
        norm_b = {"id": drug_b["id"], "inputName": drug_b["name"], "canonicalName": drug_b["name"], "rxcui": None, "aliases": [drug_b["name"]]}
        papers = []

    cache_id = new_id("rc")
    fetched_at = utc_now_iso()
    expires_at = now_epoch + ttl_days * 24 * 60 * 60
    with DB_LOCK:
        conn = get_db()
        try:
            existing = conn.execute("SELECT id FROM research_cache WHERE pair_key = ?", (key,)).fetchone()
            if existing:
                cache_id = existing["id"]
                conn.execute(
                    "UPDATE research_cache SET normalized_drugs=?, status=?, warnings=?, fetched_at=?, expires_at=? WHERE id=?",
                    (json.dumps([norm_a, norm_b]), "ready", json.dumps(warnings), fetched_at, expires_at, cache_id),
                )
                conn.execute("DELETE FROM research_papers WHERE cache_id = ?", (cache_id,))
            else:
                conn.execute(
                    "INSERT INTO research_cache (id, pair_key, normalized_drugs, status, warnings, fetched_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (cache_id, key, json.dumps([norm_a, norm_b]), "ready", json.dumps(warnings), fetched_at, expires_at),
                )
            for p in papers:
                pid = new_id("rp")
                p["id"] = pid
                conn.execute(
                    """INSERT INTO research_papers
                    (id, cache_id, source, source_id, pmid, pmcid, doi, title, authors, journal, year, abstract, link, coverage, rank, crossref)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        pid, cache_id, p["source"], p["sourceId"], p.get("pmid"), p.get("pmcid"), p.get("doi"),
                        p["title"], json.dumps(p["authors"]), p.get("journal"), p.get("year"), p.get("abstract"),
                        p["link"], p["coverage"], p["rank"], json.dumps(p.get("crossref")) if p.get("crossref") else None,
                    ),
                )
            conn.commit()
        finally:
            conn.close()

    return {
        "cacheId": cache_id,
        "status": "ready",
        "cached": False,
        "fetchedAt": fetched_at,
        "expiresAt": dt.datetime.fromtimestamp(expires_at, dt.timezone.utc).isoformat().replace("+00:00", "Z"),
        "normalizedDrugs": [norm_a, norm_b],
        "warnings": warnings,
        "papers": papers,
    }


# --- AI Biological Explanation (OpenAI / Gemini) ---

def resolve_ai_config() -> dict[str, Any]:
    explicit = os.environ.get("AI_PROVIDER", "").strip().lower()
    has_openai = bool(os.environ.get("OPENAI_API_KEY", "").strip())
    has_gemini = bool(os.environ.get("GEMINI_API_KEY", "").strip())
    provider = explicit if explicit in ("openai", "gemini") else ("gemini" if (has_gemini and not has_openai) else "openai")
    default_model = "gemini-3.5-flash-lite" if provider == "gemini" else "gpt-4.1-mini"
    model = os.environ.get("AI_MODEL", "").strip() or default_model
    api_key = os.environ.get("GEMINI_API_KEY", "").strip() if provider == "gemini" else os.environ.get("OPENAI_API_KEY", "").strip()
    timeout_sec = max(5.0, min(120.0, int(os.environ.get("AI_TIMEOUT_MS", "30000")) / 1000.0))
    return {"provider": provider, "model": model, "apiKey": api_key, "timeoutSec": timeout_sec}


SUPPORTED_LANGUAGES = {
    "Tamil",
    "Hindi",
    "Spanish",
    "French",
    "German",
    "Arabic",
    "Telugu",
    "Malayalam",
    "Kannada",
    "Bengali",
    "Mandarin Chinese",
    "Portuguese",
    "Japanese",
}


def normalize_language(lang: Any) -> str:
    if isinstance(lang, str):
        cleaned = lang.strip()
        for supported in SUPPORTED_LANGUAGES:
            if supported.lower() == cleaned.lower():
                return supported
    return "Tamil"


def _build_ai_payload(analysis: dict[str, Any], research: dict[str, Any]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    papers = (research.get("papers") or [])[:8]
    payload = {
        "drugs": [
            {k: d[k] for k in ("id", "name", "class", "targets", "enzymes", "pathways")}
            for d in analysis["drugs"]
        ],
        "sharedTargets": analysis["sharedTargets"],
        "sharedPathways": analysis["sharedPathways"],
        "enzymeInteractions": analysis["enzymeInteractions"],
        "summary": analysis["summary"],
        "papers": [
            {
                "index": idx + 1,
                "title": p["title"],
                "authors": (p.get("authors") or [])[:5],
                "journal": p.get("journal"),
                "year": p.get("year"),
                "pmid": p.get("pmid"),
                "doi": p.get("doi"),
                "coverage": p.get("coverage"),
                "abstract": (p.get("abstract") or "")[:600] or None,
            }
            for idx, p in enumerate(papers)
        ],
    }
    return payload, papers


def _call_ai_json(cfg: dict[str, Any], system_prompt: str, user_prompt: str) -> dict[str, Any]:
    last_err: Exception | None = None
    for attempt in range(2):
        try:
            if cfg["provider"] == "gemini":
                url = f"{GEMINI_BASE_URL}/{urllib.parse.quote(cfg['model'])}:generateContent?key={urllib.parse.quote(cfg['apiKey'])}"
                body = json.dumps(
                    {
                        "systemInstruction": {"parts": [{"text": system_prompt}]},
                        "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
                        "generationConfig": {"temperature": 0.2, "responseMimeType": "application/json"},
                    }
                ).encode("utf-8")
                req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"}, method="POST")
                with urllib.request.urlopen(req, timeout=cfg["timeoutSec"]) as resp:
                    raw = json.loads(resp.read().decode("utf-8"))
                text = "".join(p.get("text", "") for p in raw["candidates"][0]["content"]["parts"])
            else:
                body = json.dumps(
                    {
                        "model": cfg["model"],
                        "temperature": 0.2,
                        "response_format": {"type": "json_object"},
                        "messages": [{"role": "system", "content": system_prompt}, {"role": "user", "content": user_prompt}],
                    }
                ).encode("utf-8")
                req = urllib.request.Request(
                    OPENAI_URL,
                    data=body,
                    headers={"Content-Type": "application/json", "Authorization": f"Bearer {cfg['apiKey']}"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=cfg["timeoutSec"]) as resp:
                    raw = json.loads(resp.read().decode("utf-8"))
                text = raw["choices"][0]["message"]["content"]

            text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip(), flags=re.I)
            return json.loads(text)
        except urllib.error.HTTPError as exc:
            last_err = exc
            if exc.code in (429, 500, 502, 503, 504) and attempt == 0:
                time.sleep(1.5)
                continue
            raise
    raise last_err  # type: ignore[misc]


def _get_cached_ai(rc_id: str | None, cache_provider: str, model: str, input_hash: str) -> dict[str, Any] | None:
    if not rc_id:
        return None
    with DB_LOCK:
        conn = get_db()
        try:
            cached = conn.execute(
                "SELECT * FROM ai_explanation_cache WHERE research_cache_id=? AND provider=? AND model=? AND input_hash=?",
                (rc_id, cache_provider, model, input_hash),
            ).fetchone()
            if cached:
                return {"createdAt": cached["created_at"], **json.loads(cached["explanation"])}
        finally:
            conn.close()
    return None


def _save_cached_ai(rc_id: str | None, cache_provider: str, model: str, input_hash: str, explanation: dict[str, Any]) -> str:
    created_at = utc_now_iso()
    if rc_id:
        with DB_LOCK:
            conn = get_db()
            try:
                conn.execute(
                    """INSERT OR REPLACE INTO ai_explanation_cache
                    (id, research_cache_id, provider, model, input_hash, explanation, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)""",
                    (new_id("ai"), rc_id, cache_provider, model, input_hash, json.dumps(explanation), created_at),
                )
                conn.commit()
            finally:
                conn.close()
    return created_at


def generate_easy_explanation(analysis: dict[str, Any], research: dict[str, Any], target_language: str = "Tamil") -> dict[str, Any]:
    cfg = resolve_ai_config()
    language = normalize_language(target_language)
    if not cfg["apiKey"]:
        env_var = "GEMINI_API_KEY" if cfg["provider"] == "gemini" else "OPENAI_API_KEY"
        return {
            "status": "unconfigured",
            "mode": "easy",
            "language": language,
            "provider": cfg["provider"],
            "model": cfg["model"],
            "cached": False,
            "message": f"Easy AI explanation requires {env_var} in back end/.env.",
        }

    payload, _ = _build_ai_payload(analysis, research)
    input_hash = hashlib.sha256(json.dumps({"mode": "easy", "language": language, **payload}, sort_keys=True).encode("utf-8")).hexdigest()
    rc_id = research.get("cacheId")
    cache_provider = f"{cfg['provider']}:easy:{language}"

    cached = _get_cached_ai(rc_id, cache_provider, cfg["model"], input_hash)
    if cached:
        return {"status": "ready", "mode": "easy", "language": language, "provider": cfg["provider"], "model": cfg["model"], "cached": True, **cached}

    system_prompt = (
        f"You are a friendly science communicator explaining pharmacology to a beginner with no medical background.\n"
        f"Generate a clear, accurate, beginner-friendly explanation in BOTH English AND {language}.\n"
        "Explain: (1) what happens when the two drugs are taken together, (2) why this happens, "
        "(3) which biological processes are involved, (4) how it affects the human body, and "
        "(5) a simple everyday analogy (e.g., traffic jam, lock-and-key, assembly line).\n"
        "Maintain scientific accuracy—do NOT invent mechanisms not supported by the dataset or papers. "
        "If no direct overlap exists in the dataset, clearly explain that each medicine works on separate pathways.\n"
        "Return ONLY valid JSON with this exact structure:\n"
        "{\n"
        '  "english": {\n'
        '    "whatHappens": "...",\n'
        '    "whyItOccurs": "...",\n'
        '    "biologicalProcesses": "...",\n'
        '    "bodyEffect": "...",\n'
        '    "analogy": "..."\n'
        "  },\n"
        '  "translated": {\n'
        f'    "language": "{language}",\n'
        '    "whatHappens": "...",\n'
        '    "whyItOccurs": "...",\n'
        '    "biologicalProcesses": "...",\n'
        '    "bodyEffect": "...",\n'
        '    "analogy": "..."\n'
        "  }\n"
        "}"
    )
    user_prompt = f"Explain this drug combination in simple English and {language}:\n\n{json.dumps(payload, indent=2)}"

    try:
        parsed = _call_ai_json(cfg, system_prompt, user_prompt)
        eng = parsed.get("english") or {}
        trans = parsed.get("translated") or {}
        explanation = {
            "english": {
                "whatHappens": str(eng.get("whatHappens") or ""),
                "whyItOccurs": str(eng.get("whyItOccurs") or ""),
                "biologicalProcesses": str(eng.get("biologicalProcesses") or ""),
                "bodyEffect": str(eng.get("bodyEffect") or ""),
                "analogy": str(eng.get("analogy") or ""),
            },
            "translated": {
                "language": language,
                "whatHappens": str(trans.get("whatHappens") or ""),
                "whyItOccurs": str(trans.get("whyItOccurs") or ""),
                "biologicalProcesses": str(trans.get("biologicalProcesses") or ""),
                "bodyEffect": str(trans.get("bodyEffect") or ""),
                "analogy": str(trans.get("analogy") or ""),
            },
        }
        created_at = _save_cached_ai(rc_id, cache_provider, cfg["model"], input_hash, explanation)
        return {"status": "ready", "mode": "easy", "language": language, "provider": cfg["provider"], "model": cfg["model"], "cached": False, "createdAt": created_at, **explanation}
    except Exception as exc:
        return {
            "status": "error",
            "mode": "easy",
            "language": language,
            "provider": cfg["provider"],
            "model": cfg["model"],
            "cached": False,
            "message": f"Easy explanation could not be generated: {exc}",
        }


def generate_research_explanation(analysis: dict[str, Any], research: dict[str, Any]) -> dict[str, Any]:
    cfg = resolve_ai_config()
    if not cfg["apiKey"]:
        env_var = "GEMINI_API_KEY" if cfg["provider"] == "gemini" else "OPENAI_API_KEY"
        return {
            "status": "unconfigured",
            "mode": "research",
            "provider": cfg["provider"],
            "model": cfg["model"],
            "cached": False,
            "message": f"Research AI explanation requires {env_var} in back end/.env.",
        }

    payload, papers = _build_ai_payload(analysis, research)
    input_hash = hashlib.sha256(json.dumps({"mode": "research", **payload}, sort_keys=True).encode("utf-8")).hexdigest()
    rc_id = research.get("cacheId")
    cache_provider = f"{cfg['provider']}:research:en"

    cached = _get_cached_ai(rc_id, cache_provider, cfg["model"], input_hash)
    if cached:
        return {"status": "ready", "mode": "research", "provider": cfg["provider"], "model": cfg["model"], "cached": True, **cached}

    system_prompt = (
        "You are a senior pharmacology, biochemistry, and molecular biology researcher writing exclusively in English.\n"
        "Generate a brief, precise, scientifically detailed explanation for biotechnology students and researchers.\n"
        "Focus on molecular mechanisms, biochemical pathways, enzyme inhibition/induction, ADME pharmacokinetics, "
        "pharmacodynamic interactions, and relevant receptors/transporters.\n"
        "Avoid introductory fluff and repetition. Ground every claim in the dataset and provided papers. "
        "Clearly distinguish established scientific evidence from theoretical or uncertain mechanisms. "
        "Do NOT fabricate citations, DOIs, PMIDs, or authors. Only reference papers by 1-based index in citedPaperIndices.\n"
        "Return ONLY valid JSON with keys:\n"
        "- interactionType (string, e.g. 'Pharmacokinetic (CYP2C19 Inhibition)' or 'No Direct Dataset Overlap')\n"
        "- summary (string, concise 1-2 sentence technical summary)\n"
        "- molecularMechanism (string, precise molecular & biochemical mechanism citing [1], [2] where applicable)\n"
        "- pharmacokineticsAdme (string, ADME / CYP / transporter analysis)\n"
        "- pharmacodynamics (string, receptor / downstream pathway interaction)\n"
        "- molecularPathways (array of {name, role, mechanism})\n"
        "- evidenceDistinction (string, explicitly separating established evidence from theoretical/uncertain gaps)\n"
        "- citedPaperIndices (array of ints)"
    )
    user_prompt = f"Provide a concise, research-oriented biological explanation in English:\n\n{json.dumps(payload, indent=2)}"

    try:
        parsed = _call_ai_json(cfg, system_prompt, user_prompt)
        cited_indices = []
        for i in parsed.get("citedPaperIndices") or []:
            if isinstance(i, int) and 1 <= i <= len(papers) and i not in cited_indices:
                cited_indices.append(i)

        explanation = {
            "interactionType": str(parsed.get("interactionType") or "Biological Interaction"),
            "summary": str(parsed.get("summary") or ""),
            "molecularMechanism": str(parsed.get("molecularMechanism") or ""),
            "pharmacokineticsAdme": str(parsed.get("pharmacokineticsAdme") or ""),
            "pharmacodynamics": str(parsed.get("pharmacodynamics") or ""),
            "molecularPathways": parsed.get("molecularPathways") or [],
            "evidenceDistinction": str(parsed.get("evidenceDistinction") or ""),
            "citedPapers": [
                {
                    "index": idx,
                    "title": papers[idx - 1]["title"],
                    "authors": papers[idx - 1].get("authors") or [],
                    "journal": papers[idx - 1].get("journal"),
                    "year": papers[idx - 1].get("year"),
                    "pmid": papers[idx - 1].get("pmid"),
                    "doi": papers[idx - 1].get("doi"),
                    "link": papers[idx - 1]["link"],
                    "doiUrl": f"https://doi.org/{papers[idx - 1]['doi']}" if papers[idx - 1].get("doi") else None,
                    "coverage": papers[idx - 1].get("coverage"),
                }
                for idx in cited_indices
            ],
        }

        created_at = _save_cached_ai(rc_id, cache_provider, cfg["model"], input_hash, explanation)
        return {"status": "ready", "mode": "research", "provider": cfg["provider"], "model": cfg["model"], "cached": False, "createdAt": created_at, **explanation}
    except Exception as exc:
        return {
            "status": "error",
            "mode": "research",
            "provider": cfg["provider"],
            "model": cfg["model"],
            "cached": False,
            "message": f"Research explanation could not be generated: {exc}",
        }


# --- HTTP Handler ---

ALLOWED_ORIGINS = {
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:5500",
    "http://127.0.0.1:5500",
}


class InteractxHandler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        sys.stdout.write(f"[INTERACTX] {self.address_string()} - {format % args}\n")
        sys.stdout.flush()

    def _cors_headers(self) -> dict[str, str]:
        origin = self.headers.get("Origin")
        extra = {o.strip() for o in os.environ.get("ALLOWED_ORIGINS", "").split(",") if o.strip()}
        allowed = ALLOWED_ORIGINS | extra
        headers: dict[str, str] = {}
        if origin and (origin in allowed or origin == "null"):
            headers["Access-Control-Allow-Origin"] = origin
            headers["Vary"] = "Origin"
            headers["Access-Control-Allow-Credentials"] = "true"
            headers["Access-Control-Allow-Headers"] = "Content-Type, X-CSRF-Token, X-Session-Id"
            headers["Access-Control-Allow-Methods"] = "GET, POST, DELETE, OPTIONS"
        return headers

    def _send_json(self, status: int, payload: Any, extra_headers: dict[str, str] | None = None) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in self._cors_headers().items():
            self.send_header(k, v)
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _send_empty(self, status: int, extra_headers: dict[str, str] | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Length", "0")
        for k, v in self._cors_headers().items():
            self.send_header(k, v)
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()

    def _read_json_body(self) -> Any:
        length = int(self.headers.get("Content-Length") or "0")
        if length <= 0:
            return None
        if length > 65536:
            # Drain oversized body or close connection
            self.rfile.read(min(length, 65536))
            self.close_connection = True
            return None
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def _get_cookie_sid(self) -> str | None:
        raw_cookie = self.headers.get("Cookie")
        if raw_cookie:
            jar = http.cookies.SimpleCookie()
            jar.load(raw_cookie)
            morsel = jar.get("interactx.sid")
            if morsel and morsel.value:
                return morsel.value
        header_sid = self.headers.get("X-Session-Id")
        return header_sid.strip() if header_sid and header_sid.strip() else None

    def _load_or_create_session(self, create_if_missing: bool = False) -> dict[str, Any] | None:
        sid = self._get_cookie_sid()
        now = int(time.time())
        with DB_LOCK:
            conn = get_db()
            try:
                if sid:
                    row = conn.execute("SELECT * FROM user_sessions WHERE sid = ? AND expires_at > ?", (sid, now)).fetchone()
                    if row:
                        new_exp = now + THIRTY_DAYS_SECONDS
                        conn.execute("UPDATE user_sessions SET expires_at = ? WHERE sid = ?", (new_exp, sid))
                        conn.commit()
                        return {"sid": row["sid"], "user_id": row["user_id"], "csrf_token": row["csrf_token"], "is_new": False}
                    stateless = _verify_session_token(sid, now)
                    if stateless:
                        return stateless
                if not create_if_missing:
                    return None
                csrf = secrets.token_urlsafe(32)
                exp = now + THIRTY_DAYS_SECONDS
                new_sid = _sign_session_token(None, None, csrf, exp)
                conn.execute(
                    "INSERT INTO user_sessions (sid, user_id, csrf_token, expires_at, created_at) VALUES (?, NULL, ?, ?, ?)",
                    (new_sid, csrf, exp, now),
                )
                conn.commit()
                return {"sid": new_sid, "user_id": None, "csrf_token": csrf, "is_new": True}
            finally:
                conn.close()

    def _session_cookie_header(self, sid: str, max_age: int = THIRTY_DAYS_SECONDS) -> dict[str, str]:
        secure = "; Secure" if os.environ.get("VERCEL") else ""
        return {"Set-Cookie": f"interactx.sid={sid}; HttpOnly; Path=/; SameSite=Lax; Max-Age={max_age}{secure}"}

    def _require_csrf(self, sess: dict[str, Any] | None) -> bool:
        token = self.headers.get("X-CSRF-Token") or self.headers.get("x-csrf-token")
        if not sess or not token:
            return False
        return hmac.compare_digest(token, sess["csrf_token"])

    def _serve_static(self, rel_path: str) -> None:
        clean = rel_path.lstrip("/") or "index.html"
        target = (FRONTEND_DIR / clean).resolve()
        if not str(target).startswith(str(FRONTEND_DIR)) or not target.is_file():
            self._send_json(404, {"error": {"code": "NOT_FOUND", "message": "File not found."}})
            return
        ctype, _ = mimetypes.guess_type(str(target))
        data = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self) -> None:
        self._send_empty(204)

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        if not path.startswith("/api/"):
            self._serve_static(path)
            return

        if path == "/api/health":
            self._send_json(200, {"status": "ok", "service": "interactx-api", "database": "sqlite"})
            return

        if path == "/api/auth/csrf":
            sess = self._load_or_create_session(create_if_missing=True)
            headers = self._session_cookie_header(sess["sid"])
            self._send_json(200, {"csrfToken": sess["csrf_token"], "sessionId": sess["sid"]}, extra_headers=headers)
            return

        if path == "/api/auth/me":
            sess = self._load_or_create_session(create_if_missing=False)
            if not sess or not sess["user_id"]:
                self._send_json(401, {"error": {"code": "AUTH_REQUIRED", "message": "Please sign in to continue."}})
                return
            with DB_LOCK:
                conn = get_db()
                try:
                    user = conn.execute("SELECT id, email, created_at FROM users WHERE id = ?", (sess["user_id"],)).fetchone()
                finally:
                    conn.close()
            if not user:
                if sess.get("email"):
                    self._send_json(
                        200,
                        {"data": {"user": {"id": sess["user_id"], "email": sess["email"], "createdAt": utc_now_iso()}}},
                        extra_headers=self._session_cookie_header(sess["sid"]),
                    )
                    return
                self._send_json(401, {"error": {"code": "AUTH_REQUIRED", "message": "Please sign in to continue."}})
                return
            self._send_json(
                200,
                {"data": {"user": {"id": user["id"], "email": user["email"], "createdAt": user["created_at"]}}},
                extra_headers=self._session_cookie_header(sess["sid"]),
            )
            return

        if path == "/api/stats":
            targets = {t for d in DRUGS for t in d["targets"]}
            pathways = {p for d in DRUGS for p in d["pathways"]}
            self._send_json(200, {
                "drugCount": len(DRUGS),
                "targetCount": len(targets),
                "pathwayCount": len(pathways),
                "disclaimer": "Counts are based only on the bundled demo dataset.",
            })
            return

        if path == "/api/drugs":
            term = (query.get("query", [""])[0] or "").strip().lower()
            limit_raw = query.get("limit", ["50"])[0] or "50"
            try:
                limit = max(1, min(100, int(limit_raw)))
            except ValueError:
                limit = 50
            results = [d for d in DRUGS if not term or term in f"{d['name']} {d['class']}".lower()][:limit]
            self._send_json(200, {"data": results, "total": len(results)})
            return

        if path.startswith("/api/drugs/"):
            drug_id = path.split("/", 3)[3]
            drug = DRUGS_BY_ID.get(drug_id)
            if not drug:
                self._send_json(404, {"error": {"code": "NOT_FOUND", "message": "Drug not found."}})
                return
            self._send_json(200, {"data": drug})
            return

        if path == "/api/history":
            sess = self._load_or_create_session(create_if_missing=False)
            if not sess or not sess["user_id"]:
                self._send_json(401, {"error": {"code": "AUTH_REQUIRED", "message": "Please sign in to continue."}})
                return
            limit_raw = query.get("limit", ["50"])[0] or "50"
            try:
                limit = max(1, min(100, int(limit_raw)))
            except ValueError:
                limit = 50
            with DB_LOCK:
                conn = get_db()
                try:
                    rows = conn.execute(
                        "SELECT * FROM analysis_history WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
                        (sess["user_id"], limit),
                    ).fetchall()
                finally:
                    conn.close()
            items = []
            for r in rows:
                res_data = json.loads(r["research_data"])
                ai_raw = json.loads(r["ai_explanation"]) if r["ai_explanation"] else {}
                res_ai = ai_raw.get("research") if ("research" in ai_raw or "easy" in ai_raw) else ai_raw
                items.append({
                    "id": r["id"],
                    "drugAId": r["drug_a_id"],
                    "drugBId": r["drug_b_id"],
                    "drugAName": r["drug_a_name"],
                    "drugBName": r["drug_b_name"],
                    "riskLevel": r["risk_level"],
                    "riskLabel": r["risk_label"],
                    "createdAt": r["created_at"],
                    "paperCount": len(res_data.get("papers") or []),
                    "aiStatus": (res_ai or {}).get("status") or "unavailable",
                    "aiSummary": (res_ai or {}).get("summary"),
                })
            self._send_json(200, {"data": items, "total": len(items)})
            return

        if path.startswith("/api/history/"):
            sess = self._load_or_create_session(create_if_missing=False)
            if not sess or not sess["user_id"]:
                self._send_json(401, {"error": {"code": "AUTH_REQUIRED", "message": "Please sign in to continue."}})
                return
            hist_id = path.split("/", 3)[3]
            with DB_LOCK:
                conn = get_db()
                try:
                    row = conn.execute(
                        "SELECT * FROM analysis_history WHERE id = ? AND user_id = ?", (hist_id, sess["user_id"])
                    ).fetchone()
                finally:
                    conn.close()
            if not row:
                self._send_json(404, {"error": {"code": "NOT_FOUND", "message": "Analysis history entry not found."}})
                return
            analysis_data = json.loads(row["analysis_data"])
            research_data = json.loads(row["research_data"])
            ai_data = json.loads(row["ai_explanation"]) if row["ai_explanation"] else None
            easy_ai = ai_data.get("easy") if isinstance(ai_data, dict) and ("easy" in ai_data or "research" in ai_data) else None
            research_ai = ai_data.get("research") if isinstance(ai_data, dict) and ("easy" in ai_data or "research" in ai_data) else ai_data
            self._send_json(200, {
                "data": {
                    "historyId": row["id"],
                    "createdAt": row["created_at"],
                    **analysis_data,
                    "research": research_data,
                    "easyExplanation": easy_ai,
                    "researchExplanation": research_ai,
                    "aiExplanation": research_ai,
                }
            })
            return

        self._send_json(404, {"error": {"code": "NOT_FOUND", "message": "Route not found."}})

    def do_POST(self) -> None:
        path = urllib.parse.urlparse(self.path).path
        try:
            body = self._read_json_body()
        except Exception:
            self.close_connection = True
            self._send_json(400, {"error": {"code": "BAD_REQUEST", "message": "Invalid JSON body."}})
            return

        sess = self._load_or_create_session(create_if_missing=False)
        if not self._require_csrf(sess):
            self._send_json(403, {"error": {"code": "CSRF_INVALID", "message": "A valid CSRF token is required."}})
            return

        if path == "/api/auth/register":
            email, password = validate_credentials(body)
            if not email or not password:
                self._send_json(400, {"error": {"code": "BAD_REQUEST", "message": "Enter a valid email and a password of at least 12 characters."}})
                return
            now_iso = utc_now_iso()
            user_id = new_id("usr")
            pw_hash = hash_password(password)
            new_csrf = secrets.token_urlsafe(32)
            now_epoch = int(time.time())
            new_sid = _sign_session_token(user_id, email, new_csrf, now_epoch + THIRTY_DAYS_SECONDS)
            with DB_LOCK:
                conn = get_db()
                try:
                    if conn.execute("SELECT 1 FROM users WHERE email = ?", (email,)).fetchone():
                        self._send_json(409, {"error": {"code": "EMAIL_IN_USE", "message": "An account already exists for this email."}})
                        return
                    conn.execute(
                        "INSERT INTO users (id, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                        (user_id, email, pw_hash, now_iso, now_iso),
                    )
                    conn.execute("DELETE FROM user_sessions WHERE sid = ?", (sess["sid"],))
                    conn.execute(
                        "INSERT INTO user_sessions (sid, user_id, csrf_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
                        (new_sid, user_id, new_csrf, now_epoch + THIRTY_DAYS_SECONDS, now_epoch),
                    )
                    conn.commit()
                finally:
                    conn.close()
            self._send_json(
                201,
                {"data": {"user": {"id": user_id, "email": email, "createdAt": now_iso}, "csrfToken": new_csrf, "sessionId": new_sid}},
                extra_headers=self._session_cookie_header(new_sid),
            )
            return

        if path == "/api/auth/login":
            email, password = validate_credentials(body)
            if not email or not password:
                self._send_json(400, {"error": {"code": "BAD_REQUEST", "message": "Enter a valid email and a password of at least 12 characters."}})
                return
            with DB_LOCK:
                conn = get_db()
                try:
                    user = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
                    if not user or not verify_password(user["password_hash"], password):
                        self._send_json(401, {"error": {"code": "INVALID_CREDENTIALS", "message": "Email or password is incorrect."}})
                        return
                    new_csrf = secrets.token_urlsafe(32)
                    now_epoch = int(time.time())
                    new_sid = _sign_session_token(user["id"], user["email"], new_csrf, now_epoch + THIRTY_DAYS_SECONDS)
                    conn.execute("DELETE FROM user_sessions WHERE sid = ?", (sess["sid"],))
                    conn.execute(
                        "INSERT INTO user_sessions (sid, user_id, csrf_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
                        (new_sid, user["id"], new_csrf, now_epoch + THIRTY_DAYS_SECONDS, now_epoch),
                    )
                    conn.commit()
                finally:
                    conn.close()
            self._send_json(
                200,
                {"data": {"user": {"id": user["id"], "email": user["email"], "createdAt": user["created_at"]}, "csrfToken": new_csrf, "sessionId": new_sid}},
                extra_headers=self._session_cookie_header(new_sid),
            )
            return

        if path == "/api/auth/logout":
            with DB_LOCK:
                conn = get_db()
                try:
                    if sess.get("email"):
                        conn.execute(
                            "INSERT OR IGNORE INTO users (id, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                            (sess["user_id"], sess["email"], "stateless", created_at, created_at),
                        )
                    conn.execute("DELETE FROM user_sessions WHERE sid = ?", (sess["sid"],))
                    conn.commit()
                finally:
                    conn.close()
            self._send_empty(204, extra_headers=self._session_cookie_header("", max_age=0))
            return

        if path == "/api/interactions/analyze":
            if not sess["user_id"]:
                self._send_json(401, {"error": {"code": "AUTH_REQUIRED", "message": "Please sign in to continue."}})
                return
            if not isinstance(body, dict):
                self._send_json(400, {"error": {"code": "BAD_REQUEST", "message": "Invalid analysis request."}})
                return
            drug_a_id = str(body.get("drugAId") or "").strip()
            drug_b_id = str(body.get("drugBId") or "").strip()
            if not drug_a_id or not drug_b_id or drug_a_id == drug_b_id:
                self._send_json(400, {"error": {"code": "BAD_REQUEST", "message": "Select two different medicines."}})
                return
            drug_a = DRUGS_BY_ID.get(drug_a_id)
            drug_b = DRUGS_BY_ID.get(drug_b_id)
            if not drug_a or not drug_b:
                self._send_json(404, {"error": {"code": "NOT_FOUND", "message": "One or both drug IDs do not exist."}})
                return

            language = normalize_language(body.get("language"))
            analysis = analyze_interaction(drug_a, drug_b)
            research = get_research_for_pair(drug_a, drug_b, analysis)

            with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
                easy_future = pool.submit(generate_easy_explanation, analysis, research, language)
                research_future = pool.submit(generate_research_explanation, analysis, research)
                easy_explanation = easy_future.result()
                research_explanation = research_future.result()

            ai_bundle = {"easy": easy_explanation, "research": research_explanation}
            history_id = new_id("hist")
            created_at = utc_now_iso()

            with DB_LOCK:
                conn = get_db()
                try:
                    if sess.get("email"):
                        conn.execute(
                            "INSERT OR IGNORE INTO users (id, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                            (sess["user_id"], sess["email"], "stateless", created_at, created_at),
                        )
                    conn.execute(
                        """INSERT INTO analysis_history
                        (id, user_id, drug_a_id, drug_b_id, drug_a_name, drug_b_name, risk_level, risk_label, analysis_data, research_data, ai_explanation, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                        (
                            history_id, sess["user_id"], drug_a["id"], drug_b["id"], drug_a["name"], drug_b["name"],
                            analysis["summary"]["level"], analysis["summary"]["label"],
                            json.dumps(analysis), json.dumps(research), json.dumps(ai_bundle), created_at,
                        ),
                    )
                    conn.commit()
                finally:
                    conn.close()

            self._send_json(200, {
                "data": {
                    **analysis,
                    "research": research,
                    "easyExplanation": easy_explanation,
                    "researchExplanation": research_explanation,
                    "aiExplanation": research_explanation,
                    "historyId": history_id,
                }
            })
            return

        if path == "/api/ai/easy-explanation":
            if not sess["user_id"]:
                self._send_json(401, {"error": {"code": "AUTH_REQUIRED", "message": "Please sign in to continue."}})
                return
            if not isinstance(body, dict):
                self._send_json(400, {"error": {"code": "BAD_REQUEST", "message": "Invalid request."}})
                return
            drug_a_id = str(body.get("drugAId") or "").strip()
            drug_b_id = str(body.get("drugBId") or "").strip()
            drug_a = DRUGS_BY_ID.get(drug_a_id)
            drug_b = DRUGS_BY_ID.get(drug_b_id)
            if not drug_a or not drug_b or drug_a_id == drug_b_id:
                self._send_json(400, {"error": {"code": "BAD_REQUEST", "message": "Valid drug IDs are required."}})
                return

            language = normalize_language(body.get("language"))
            analysis = analyze_interaction(drug_a, drug_b)
            research = get_research_for_pair(drug_a, drug_b, analysis)
            easy_explanation = generate_easy_explanation(analysis, research, language)

            history_id = str(body.get("historyId") or "").strip()
            if history_id:
                with DB_LOCK:
                    conn = get_db()
                    try:
                        row = conn.execute(
                            "SELECT ai_explanation FROM analysis_history WHERE id = ? AND user_id = ?",
                            (history_id, sess["user_id"]),
                        ).fetchone()
                        if row:
                            existing_ai = json.loads(row["ai_explanation"]) if row["ai_explanation"] else {}
                            if not isinstance(existing_ai, dict) or ("easy" not in existing_ai and "research" not in existing_ai):
                                existing_ai = {"research": existing_ai}
                            existing_ai["easy"] = easy_explanation
                            conn.execute(
                                "UPDATE analysis_history SET ai_explanation = ? WHERE id = ? AND user_id = ?",
                                (json.dumps(existing_ai), history_id, sess["user_id"]),
                            )
                            conn.commit()
                    finally:
                        conn.close()

            self._send_json(200, {"data": easy_explanation})
            return

        self._send_json(404, {"error": {"code": "NOT_FOUND", "message": "Route not found."}})

    def do_DELETE(self) -> None:
        path = urllib.parse.urlparse(self.path).path
        sess = self._load_or_create_session(create_if_missing=False)
        if not self._require_csrf(sess):
            self._send_json(403, {"error": {"code": "CSRF_INVALID", "message": "A valid CSRF token is required."}})
            return
        if not sess or not sess["user_id"]:
            self._send_json(401, {"error": {"code": "AUTH_REQUIRED", "message": "Please sign in to continue."}})
            return
        if path.startswith("/api/history/"):
            hist_id = path.split("/", 3)[3]
            with DB_LOCK:
                conn = get_db()
                try:
                    cur = conn.execute("DELETE FROM analysis_history WHERE id = ? AND user_id = ?", (hist_id, sess["user_id"]))
                    conn.commit()
                    deleted = cur.rowcount
                finally:
                    conn.close()
            if not deleted:
                self._send_json(404, {"error": {"code": "NOT_FOUND", "message": "Analysis history entry not found."}})
                return
            self._send_empty(204)
            return
        self._send_json(404, {"error": {"code": "NOT_FOUND", "message": "Route not found."}})


if os.environ.get("VERCEL"):
    load_dotenv(ENV_PATH)
    init_db()


class handler(InteractxHandler):
    """Vercel Python serverless entrypoint."""
    pass


def main() -> None:
    load_dotenv(ENV_PATH)
    init_db()
    port = int(os.environ.get("PORT", "3000"))
    class ReusableThreadingHTTPServer(http.server.ThreadingHTTPServer):
        allow_reuse_address = True

    server = ReusableThreadingHTTPServer(("0.0.0.0", port), InteractxHandler)
    print(f"INTERACTX server listening on http://localhost:{port}")
    print(f"Serving frontend from: {FRONTEND_DIR}")
    print(f"SQLite database: {DB_PATH}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down INTERACTX server.")
        server.server_close()


if __name__ == "__main__":
    main()
