# INTERACTX backend

An Express API for the INTERACTX educational drug-interaction prototype. The API uses the existing `front end/data.js` demo dataset; it does **not** make clinical decisions or provide medical advice.

## Phase 1: authentication

Authentication uses Argon2id password hashes and PostgreSQL-backed, server-side sessions. Cookies are `httpOnly`, `SameSite=Lax`, have a 30-day rolling expiry, and are invalidated in the session store at logout. State-changing requests must carry an `X-CSRF-Token` obtained from `GET /api/auth/csrf`.

Protected endpoints return `401` without a valid session. In this phase, `POST /api/interactions/analyze` is protected.

## Phase 2: research retrieval

Each authenticated analysis normalizes the selected medicine names through RxNorm when available, searches Europe PMC for pair-specific and mechanism-related publications, and checks available DOIs against Crossref metadata. Results store title, authors, journal, year, DOI, PMID, abstract, and source link. Pair-specific papers rank above papers about one medicine or a general mechanism.

The cache key is independent of medicine order (`d6:d20` is the same as `d20:d6`) and successful research results are reused for seven days by default. Configure `RESEARCH_TIMEOUT_MS`, `RESEARCH_CACHE_TTL_DAYS`, and `CROSSREF_MAILTO` in `.env`. Upstream failures return an error; the application does not substitute invented research results.

## Phase 3: AI-powered biological explanation

Each analysis generates a structured, research-grounded biological explanation using either OpenAI (`AI_PROVIDER=openai`) or Google Gemini (`AI_PROVIDER=gemini`), configured via `OPENAI_API_KEY` or `GEMINI_API_KEY` and `AI_MODEL` in `.env`. Explanations are cached in `ai_explanation_cache` and cite only the verified papers retrieved by Phase 2.

## Phase 4: user analysis history

Every authenticated analysis is automatically saved to `analysis_history` scoped to the signed-in user's `userId`. Users can list, reopen, and delete only their own saved analyses via `/api/history`.

## Run it

1. Install Node.js 20 or later and PostgreSQL 16 or later.
2. Create a database named `interactx` and a database user with access to it.
3. In this folder, run `npm install`.
4. Copy `.env.example` to `.env`. Set `DATABASE_URL`, explicit `ALLOWED_ORIGINS`, and a cryptographically random `SESSION_SECRET` of at least 32 characters.
5. Run `npm run db:generate`, then `npm run db:deploy`.
6. Run `npm start`.

The server starts at `http://localhost:3000` by default.

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/health` | Liveness check |
| GET | `/api/stats` | Dataset statistics |
| GET | `/api/drugs?query=ibuprofen&limit=20` | List or search medicines |
| GET | `/api/drugs/:id` | Get one medicine |
| POST | `/api/interactions/analyze` | Analyze two different medicines, retrieve research, generate AI explanation, and save to history |
| GET | `/api/history` | List the current user's saved analyses |
| GET | `/api/history/:id` | Retrieve a single saved analysis owned by the current user |
| DELETE | `/api/history/:id` | Delete a saved analysis owned by the current user |
| GET | `/api/auth/csrf` | Start a browser session and obtain a CSRF token |
| POST | `/api/auth/register` | Register with email and a 12+ character password |
| POST | `/api/auth/login` | Start a session |
| POST | `/api/auth/logout` | Revoke the current server-side session |
| GET | `/api/auth/me` | Return the current signed-in user |

Example analysis request:

```json
{
  "drugAId": "d6",
  "drugBId": "d20"
}
```

The interaction response has a dataset disclaimer, shared molecular targets/pathways, enzyme relationships, a Cytoscape-compatible `network` object, and a deliberately conservative evidence summary. If the authenticated API request fails, the frontend shows an error rather than presenting a fabricated fallback result.

## Tests

Create a separate PostgreSQL test database, apply the migrations to it, then run the tests with `TEST_DATABASE_URL` set to its connection string. For example in PowerShell:

```powershell
$env:TEST_DATABASE_URL = 'postgresql://interactx:change-me@localhost:5432/interactx_test?schema=public'
$env:DATABASE_URL = $env:TEST_DATABASE_URL
npm run db:deploy
npm test
```

Tests are skipped when `TEST_DATABASE_URL` is not configured so the development database is never modified accidentally.
