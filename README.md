# pharmaGuard (INTERACTX)

Biological drug-drug interaction explorer with:
- Interactive Cytoscape target/enzyme/pathway network
- Peer-reviewed literature retrieval (RxNorm, Europe PMC, Crossref)
- Bilingual beginner-friendly biological explanations + English research-oriented explanations (Gemini / OpenAI)
- User authentication and private analysis history (SQLite)

## Quick Start

1. Ensure **Python 3.12+** is installed.
2. Configure `back end/.env` (set `GEMINI_API_KEY` or `OPENAI_API_KEY`, `AI_PROVIDER`, and `AI_MODEL`).
3. Double-click `start-interactx.bat`, or run:
   ```powershell
   python "back end\server.py"
   ```
4. Open `http://localhost:3000` in your browser.
