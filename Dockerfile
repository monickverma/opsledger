# Stage 1: Build React + TypeScript + Tailwind frontend into frontend/dist
FROM node:22-slim AS frontend-builder

WORKDIR /build/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/index.html frontend/tsconfig*.json frontend/vite.config.ts ./
COPY frontend/src/ ./src/
RUN npm run build

# Stage 2: Production Python 3.13 + uv runtime serving FastAPI + static SPA
FROM python:3.13-slim AS runtime

COPY --from=ghcr.io/astral-sh/uv:0.6.14 /uv /uvx /bin/

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    PATH="/app/.venv/bin:$PATH" \
    FASTEMBED_CACHE_PATH="/app/.cache/fastembed" \
    WORKSPACES_DIR="/tmp/opsledger_workspaces" \
    SIMULATION_NOW="2026-12-30T12:00:00Z" \
    PYDANTIC_AI_NO_BANNER="1" \
    PYDANTIC_AI_NO_VERSION_CHECK="1"

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates libgomp1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install Python dependencies first for clean Docker layer caching
COPY pyproject.toml uv.lock* ./
RUN if [ -f uv.lock ]; then uv sync --frozen --no-dev --no-install-project; else uv sync --no-dev --no-install-project; fi

# Copy backend code, knowledge base, evals, and built SPA bundle
COPY app/ ./app/
COPY kb/ ./kb/
COPY evals/ ./evals/
COPY --from=frontend-builder /build/frontend/dist ./frontend/dist

# Pre-warm fastembed ONNX model cache and ensure UID 1000 (HF Spaces / non-root) write permissions
RUN mkdir -p /app/.cache/fastembed /tmp/opsledger_workspaces \
    && (python -c "from fastembed import TextEmbedding; list(TextEmbedding('BAAI/bge-small-en-v1.5', cache_dir='/app/.cache/fastembed').embed(['warmup']))" \
        || echo "Warning: fastembed warmup skipped (will load cached vectors.npz at runtime)") \
    && chmod -R a+rwX /app/.cache/fastembed /tmp/opsledger_workspaces

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD python -c "import os, urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"PORT\", \"8000\")}/api/health')"

CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips='*'"]
