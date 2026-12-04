FROM python:3.11-alpine3.24

RUN --mount=type=secret,id=registry_ca \
    if [ -f /run/secrets/registry_ca ]; then export SSL_CERT_FILE=/run/secrets/registry_ca; fi \
    && apk upgrade --no-cache

WORKDIR /app

ARG PIP_INDEX_URL=
ARG PIP_EXTRA_INDEX_URL=

# Security: Create non-root user
RUN addgroup -g 1000 appuser && adduser -D -u 1000 -G appuser appuser

# Install dependencies
COPY requirements.txt .
RUN --mount=type=secret,id=registry_ca \
    if [ -f /run/secrets/registry_ca ]; then export PIP_CERT=/run/secrets/registry_ca; fi \
    && pip install --no-cache-dir --upgrade pip setuptools wheel \
        ${PIP_INDEX_URL:+--index-url $PIP_INDEX_URL} \
        ${PIP_EXTRA_INDEX_URL:+--extra-index-url $PIP_EXTRA_INDEX_URL} \
    && python -m pip install --no-cache-dir \
        ${PIP_INDEX_URL:+--index-url $PIP_INDEX_URL} \
        ${PIP_EXTRA_INDEX_URL:+--extra-index-url $PIP_EXTRA_INDEX_URL} \
        -r requirements.txt \
    && python -m pip uninstall --yes setuptools wheel pip

# Copy application code
COPY app/ ./app/

# Security: Switch to non-root user
USER appuser

# Expose port
EXPOSE 8000

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:8000/api/health')" || exit 1

# Run application
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
