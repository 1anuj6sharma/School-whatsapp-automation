FROM python:3.11-slim-bookworm

ENV DEBIAN_FRONTEND=noninteractive \
    ACCEPT_EULA=Y \
    PYTHONUNBUFFERED=1

WORKDIR /app

# Install system build tools, PostgreSQL client (PGDG for newer server compatibility), unixODBC, FreeTDS, and Microsoft ODBC Driver 18
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    curl \
    gnupg2 \
    ca-certificates \
    unixodbc \
    unixodbc-dev \
    freetds-dev \
    freetds-bin \
    tdsodbc \
    && mkdir -p /etc/apt/keyrings \
    && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc | gpg --dearmor -o /etc/apt/keyrings/postgresql.gpg \
    && echo "deb [signed-by=/etc/apt/keyrings/postgresql.gpg] http://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
    && curl -fsSL https://packages.microsoft.com/keys/microsoft.asc | gpg --dearmor -o /etc/apt/keyrings/microsoft-prod.gpg \
    && echo "deb [arch=amd64,arm64,armhf signed-by=/etc/apt/keyrings/microsoft-prod.gpg] https://packages.microsoft.com/debian/12/prod bookworm main" > /etc/apt/sources.list.d/mssql-release.list \
    && apt-get update \
    && (apt-get install -y --no-install-recommends postgresql-client-18 || apt-get install -y --no-install-recommends postgresql-client-17 || apt-get install -y --no-install-recommends postgresql-client) \
    && apt-get install -y --no-install-recommends msodbcsql18 || true \
    && rm -rf /var/lib/apt/lists/*

# Copy requirements and install
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Copy application source code
COPY . .

# Expose backend port
EXPOSE 3010

# Run database migrations and start server
CMD ["sh", "-c", "python manage.py migrate && python -m uvicorn school_whatsapp.asgi:application --host 0.0.0.0 --port 3010 --lifespan off"]
