# SmartXWeb GenAI — Real-Time RAG & Stream Telemetry Platform

A re-architected **3-microservice** platform combining real-time operational stream phase telemetry over WebSockets with grounded Retrieval-Augmented Generation (RAG) across enterprise documents (PDF, DOCX, TXT, Markdown) and live external data sources.

---

## Architecture Overview (3-Microservice Isolation)

- **`frontend/` (Port `5173`)** — React 19 + Vite + Lucide UI. Communicates **only** with the Node.js Gateway (`:5000`) via `/api/*` and `ws://localhost:5000/ws/stream` (proxied in dev via Vite). Never calls `ai-service` (`:8000`) directly.
- **`backend/` (Port `5000` + MongoDB `27017`)** — Node.js ESM + Express + `ws` + Mongoose API Gateway. Owns MongoDB persistence (`smartxweb_ai`), document upload storage (`backend/uploads/`), session & stream log tracking, background live-source polling, and the 1-to-1 `AiFrameTunnel` WebSocket relay (`ws://127.0.0.1:8000/ws/analyze`) with double in-flight locking.
- **`ai-service/` (Port `8000`)** — Stateless Python FastAPI + Uvicorn ML/RAG inference engine (no SQLite). Owns ChromaDB (`ai-service/data/chroma`), document parsing/chunking/embedding, vector search, PromptBrain + multi-provider LLM synthesis (Gemini, OpenAI, Ollama, Smart Local), and Stage 1 / Stage 2 stream phase classification executed in `run_in_threadpool` with thread locks.

```mermaid
flowchart LR
    subgraph Browser["Frontend — React 19 + Vite (:5173)"]
        UI_Telemetry["Live Telemetry Dashboard & 10-Category Canvas"]
        UI_RAG["Documents, Grounded Chat, Search & Settings"]
    end

    subgraph Gateway["Backend Gateway — Node.js ESM + Express + ws (:5000)"]
        REST_GW["REST API (/api/*)"]
        WS_Relay["WS Relay (/ws/stream) + AiFrameTunnel"]
        Poller["Live Source Poller (5s)"]
        Uploads[("File Uploads (backend/uploads)")]
    end

    subgraph Persistence["MongoDB (:27017)"]
        Mongo[("smartxweb_ai: Sessions, StreamLogs, Documents, Chunks, Conversations, Messages, Settings, LiveSources, LiveEvents")]
    end

    subgraph AIService["AI Service — FastAPI + Uvicorn (:8000)"]
        WS_Analyze["WS /ws/analyze (Stage 1 Preprocessor + Stage 2 Phase Classifier)"]
        Internal_API["Internal REST (/internal/* & /health)"]
        RAG_Core["Parser, Chunker, Embedder, Retriever & PromptBrain/LLM"]
        Chroma[("ChromaDB Vector Store (ai-service/data/chroma)")]
    end

    Browser -->|"HTTP /api/* (Vite Proxy)"| REST_GW
    Browser <-->|"WS /ws/stream (200ms Binary Frames)"| WS_Relay
    REST_GW <--> Mongo
    WS_Relay <--> Mongo
    Poller <--> Mongo
    REST_GW --> Uploads
    REST_GW -->|"Internal HTTP /internal/*"| Internal_API
    Poller -->|"POST /internal/stream/fetch-source"| Internal_API
    WS_Relay <-->|"WS /ws/analyze (1-in-flight Binary Tunnel)"| WS_Analyze
    Internal_API --> RAG_Core
    WS_Analyze --> Chroma
    RAG_Core --> Chroma
```

---

## Canonical Stream Domain Constants

Shared across `ai-service`, `backend`, and `frontend`:

- **Operational Phases (`STREAM_PHASES`)**:
  - `STEADY_PHASE`
  - `SPIKE_PHASE`
  - `INVERSION_PHASE`
  - `RANDOM_SCATTER_PHASE`
- **Tracked Categories (`PRODUCT_CATEGORIES`, 10)**:
  `Smartphones & Tablets`, `Laptops & Workstations`, `Audio & Headphones`, `Gaming Consoles & Gear`, `Casual Wear & Apparel`, `Footwear & Sneakers`, `Home Decor & Lighting`, `Kitchenware & Appliances`, `Fitness & Outdoor Equipment`, `Books & Stationery`

---

## Directory Structure

```text
SmartXWeb-genAi/
├── ai-service/                        # Python FastAPI ML & RAG Inference Service (:8000)
│   ├── app/
│   │   ├── main.py                    # FastAPI lifespan, /health, /ws/analyze, /internal/*
│   │   ├── config.py                  # Pydantic Settings (.env)
│   │   ├── schemas.py                 # Canonical snake_case request/response schemas
│   │   ├── stream_preprocessor.py     # Stage 1: DocumentParser, TextChunker, StreamFeaturePreprocessor
│   │   └── intelligence_engine.py     # Stage 2: VectorStore, Embeddings, Retrieval, PromptBrain, LLM, PhaseClassifier
│   ├── data/chroma/                   # Persistent ChromaDB vector store
│   ├── models/                        # Reserved model assets directory
│   ├── tests/test_ai_service.py       # Pytest suite for AI service endpoints & WS
│   ├── rag_stream_exploration.ipynb   # Diagnostic notebook & 10-frame WS latency benchmark
│   ├── requirements.txt
│   └── .env.example
├── backend/                           # Node.js ESM API Gateway & MongoDB Service (:5000)
│   ├── src/
│   │   ├── config/                    # env.js, db.js (Mongoose)
│   │   ├── constants/                 # streamPhases.js
│   │   ├── middleware/                # errorHandler.js
│   │   ├── models/                    # Session, StreamLog, Document, DocumentChunk, Conversation, Message, SystemSetting, LiveDataSource, LiveEvent
│   │   ├── services/                  # aiClient.js (AiFrameTunnel), telemetryService.js, ragService.js, streamCoordinator.js
│   │   ├── controllers/               # health, session, stream, documents, chat, search, dashboard, settings
│   │   ├── routes/index.js            # /api router
│   │   ├── ws/streamGateway.js        # /ws/stream WebSocket server
│   │   ├── app.js                     # createApp() Express app factory
│   │   └── server.js                  # HTTP + WS server & graceful shutdown
│   ├── tests/gateway.test.js          # Node built-in test runner suite (node:test)
│   ├── uploads/                       # Persisted uploaded documents
│   ├── package.json
│   └── .env.example
├── frontend/                          # React 19 + Vite UI (:5173)
│   ├── src/
│   │   ├── constants/streamPhases.js  # Canonical phases, metadata, and 10 categories
│   │   ├── services/api.js            # REST & WS gateway client (:5000 only)
│   │   ├── hooks/useLiveTelemetryStream.js # 200ms binary WS loop w/ client in-flight lock & canvas renderer
│   │   ├── components/                # Telemetry 4-panel + Knowledge views (Dashboard, Documents, Chat, Search, Settings)
│   │   ├── styles/index.css           # Obsidian telemetry pure CSS design system
│   │   ├── App.jsx
│   │   └── main.jsx
│   ├── vite.config.js                 # Proxies /api and /ws to http://localhost:5000
│   ├── package.json
│   └── .env.example
├── data/
│   ├── sample_documents/              # Ready-to-use PDF, DOCX, TXT, MD test documents
│   └── legacy/                        # Archived SQLite database backup (gitignored)
├── start_app.py                       # Unified 3-service Python launcher w/ health waits
├── start.bat                          # Windows double-click launcher
├── .gitignore
└── README.md
```

---

## Environment Setup (`.env`)

Each service has its own `.env.example` template. Copy them to `.env` before running manually (note: `.env` files are gitignored).

### 1. `ai-service/.env`
```env
PORT=8000
HOST=0.0.0.0
TORCH_DEVICE=cpu
CORS_ORIGINS=http://localhost:5000,http://127.0.0.1:5000,http://localhost:5173
CHROMA_SUBDIR=data/chroma
MODELS_SUBDIR=models
DEFAULT_LLM_PROVIDER=smart_local
DEFAULT_LLM_MODEL=gemini-2.5-flash
DEFAULT_EMBEDDING_PROVIDER=chroma_default
DEFAULT_EMBEDDING_MODEL=text-embedding-004
OLLAMA_BASE_URL=http://localhost:11434
# Optional external provider keys (can also be configured in the Settings UI)
# GEMINI_API_KEY=
# OPENAI_API_KEY=
```

### 2. `backend/.env`
```env
PORT=5000
NODE_ENV=development
MONGO_URI=mongodb://127.0.0.1:27017/smartxweb_ai
AI_SERVICE_URL=http://127.0.0.1:8000
AI_SERVICE_WS_URL=ws://127.0.0.1:8000/ws/analyze
AI_SERVICE_TIMEOUT_MS=30000
CORS_ORIGIN=http://localhost:5173
MAX_FRAME_SIZE_MB=5
MAX_UPLOAD_SIZE_MB=50
```

### 3. `frontend/.env`
```env
VITE_API_BASE_URL=http://localhost:5000/api
VITE_WS_URL=ws://localhost:5000/ws/stream
VITE_CAPTURE_INTERVAL_MS=200
VITE_JPEG_QUALITY=0.7
```

---

## Installation & Startup

### Prerequisites
- **Python 3.11+** (tested with Python 3.13)
- **Node.js 20+** and **npm** (tested with Node 24)
- **MongoDB** running locally on `mongodb://127.0.0.1:27017` (database: `smartxweb_ai`)

### Install Dependencies (First-Time Setup)

```bash
# 1. AI Service (Python)
cd ai-service
python -m venv venv
# Windows: venv\Scripts\activate   |   macOS/Linux: source venv/bin/activate
pip install -r requirements.txt
cd ..

# 2. Backend Gateway (Node.js)
cd backend
npm install
cd ..

# 3. Frontend (Vite + React 19)
cd frontend
npm install
cd ..
```

### Option A: Unified One-Command Launcher (Recommended)

From the repository root:
```bash
python start_app.py
```
*(Or double-click `start.bat` on Windows.)*

`start_app.py` starts services in dependency order with health readiness checks:
1. Starts `ai-service` (`uvicorn app.main:app --host 0.0.0.0 --port 8000`) and waits for `http://127.0.0.1:8000/health` (`status: "ok"`).
2. Starts `backend` (`node src/server.js` on `:5000`) and waits for `http://127.0.0.1:5000/api/health`.
3. Starts `frontend` (`npm run dev` on `:5173`) and waits for `http://localhost:5173`.
4. Pressing `Ctrl+C` gracefully terminates all 3 service process trees in reverse order.

### Option B: Run Each Service Manually (3 Terminals)

**Terminal 1 — AI Service (`:8000`)**:
```bash
cd ai-service
# Activate ai-service/venv (or fallback venv)
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

**Terminal 2 — Node.js Backend Gateway (`:5000`)**:
```bash
cd backend
npm start
# Or for watch-mode development:
npm run dev
```

**Terminal 3 — Vite Frontend (`:5173`)**:
```bash
cd frontend
npm run dev
```

### Service Endpoints
- **Web App**: `http://localhost:5173`
- **Node Gateway Composite Health**: `http://localhost:5000/api/health`
- **Node Gateway WebSocket**: `ws://localhost:5000/ws/stream`
- **AI Service Health**: `http://127.0.0.1:8000/health`
- **AI Service Swagger Docs**: `http://127.0.0.1:8000/docs`

---

## API & WebSocket Summary

### Backend Gateway REST API (`/api/*`, Port `5000`)

| Area | Endpoints | Notes |
|---|---|---|
| **Health** | `GET /api/health` | Returns `200` (`status: "ok"`) when Express, MongoDB, and AI Service are ready; `503` (`status: "degraded"`) otherwise |
| **Telemetry Sessions & History** | `POST /api/sessions`, `GET /api/sessions`, `GET /api/sessions/:sessionId`, `PATCH /api/sessions/:sessionId/end`, `DELETE /api/sessions/:sessionId`, `GET /api/streams/history`, `DELETE /api/streams/history` | Session lifecycle, cascade deletion of `StreamLog`s, `$group` phase distribution & paginated history |
| **Documents** | `POST /api/documents/upload`, `GET /api/documents`, `GET /api/documents/:documentId`, `DELETE /api/documents/:documentId`, `POST /api/documents/:documentId/reprocess`, `GET /api/documents/:documentId/status` | Multipart upload (`.pdf`, `.docx`, `.txt`, `.md` up to 50MB), chunk inspection, cascade delete |
| **RAG Chat** | `POST /api/chat/ask`, `GET /api/chat/conversations`, `GET /api/chat/conversations/:conversationId`, `POST /api/chat/conversations`, `DELETE /api/chat/conversations/:conversationId`, `DELETE /api/chat/conversations` | Grounded Q&A with citations, `source_type_filter`, conversation threads |
| **Vector Search** | `POST /api/search` | Top-K and similarity threshold semantic search |
| **Dashboard & Settings** | `GET /api/dashboard/stats`, `GET /api/settings`, `PUT /api/settings`, `GET /api/settings/ollama-models` | Masked API keys (`has_gemini_key` / `has_openai_key`), RAG hyperparameters, Ollama discovery |
| **Stream Control & Live Data** | `POST /api/stream/start`, `POST /api/stream/pause`, `POST /api/stream/resume`, `POST /api/stream/reset`, `GET /api/stream/status`, `GET /api/stream/metrics`, `GET /api/stream/categories`, `POST /api/stream/trigger-spike`, `POST /api/stream/ingest`, `GET /api/stream/events`, `GET /api/stream/sources`, `POST /api/stream/sources`, `PATCH /api/stream/sources/:sourceId`, `POST /api/stream/sources/:sourceId/sync`, `DELETE /api/stream/sources/:sourceId`, `POST /api/stream/ask` | Simulator control, deduplicated live event ingestion, `api_poll`/`file_watch` connectors, live-stream Q&A |

### WebSocket Stream Protocol (`ws://localhost:5000/ws/stream` -> `ws://127.0.0.1:8000/ws/analyze`)

- **Query parameters**: `?sessionId=<uuid>&persist=true|false`
- **Text control frames**:
  - `{"type":"ping"}` -> `{"type":"pong","timestamp":...}`
  - `{"type":"session","sessionId":"..."}` -> `{"type":"session_ack","sessionId":"..."}`
- **Binary telemetry frames (every `200ms`)**:
  - Client sends UTF-8 JSON binary frame (`{"command":"tick"|"spike"|"analyze","speed":1.0,"auto_cycle_phases":false,"categories":[],"metrics_snapshot":{...}}`) guarded by `isInFlightRef`.
  - Backend enforces a double in-flight lock (`inFlight` per client + `AiFrameTunnel` 1-in-flight `429` protection), forwards raw binary to `ai-service /ws/analyze`, normalizes `snake_case` -> `camelCase`, atomically updates `Session` stats and creates `StreamLog`, and returns `{"type":"prediction", ...}`.

### AI Service Internal Endpoints (Port `8000`, called by Backend only)

- `GET /health`
- `WS /ws/analyze`
- `POST /internal/documents/ingest`
- `DELETE /internal/vectors/document/{document_id}`, `DELETE /internal/vectors/stream`, `DELETE /internal/vectors/source/{source_id}`
- `POST /internal/search`
- `POST /internal/rag/answer`
- `POST /internal/stream/embed-batch`
- `POST /internal/stream/control`
- `POST /internal/stream/fetch-source`
- `GET /internal/ollama/models`

---

## Pre-Generated Sample Documents

Four enterprise test files live in `data/sample_documents/`:
1. `Deep_Learning_Architectures.pdf`
2. `Quantum_Computing_Principles.docx`
3. `Mars_Exploration_Rover_Mission.txt`
4. `Enterprise_Cloud_Security_Policy.md`

---

## Running Tests & Verification

### 1. Backend Gateway Tests (Node.js built-in test runner, isolated from production DB)
```bash
cd backend
npm test
# equivalent: node --test tests/*.test.js
```

### 2. AI Service Tests (`pytest`)
```bash
cd ai-service
# Using ai-service venv (or backend/venv if shared locally)
pytest tests/ -v
```

### 3. Frontend Production Build & Lint
```bash
cd frontend
npm run lint
npm run build
```
