function required(name: string, fallbackInDev?: string): string {
  const value = process.env[name];
  if (value) return value;
  if (process.env.NODE_ENV !== 'production' && fallbackInDev !== undefined) return fallbackInDev;
  throw new Error(`Missing required environment variable ${name}`);
}

export const config = {
  get isProduction() {
    return process.env.NODE_ENV === 'production';
  },
  get port() {
    return Number(process.env.PORT ?? 3000);
  },
  /** How many proxies sit in front of the API. Used to find the visitor's address for rate limits. */
  get trustProxy() {
    return Number(process.env.TRUST_PROXY ?? 1);
  },
  get corsOrigins() {
    return (process.env.CORS_ORIGINS ?? 'http://localhost:5173').split(',').map((s) => s.trim()).filter(Boolean);
  },
  get publicSiteUrl() {
    return (process.env.PUBLIC_SITE_URL ?? 'http://localhost:5173').replace(/\/$/, '');
  },
  get publicApiUrl() {
    return (process.env.PUBLIC_API_URL ?? `http://localhost:${this.port}`).replace(/\/$/, '');
  },
  get jwtSecret() {
    const secret = required('JWT_SECRET', 'dev-only-insecure-secret-change-me');
    if (this.isProduction && secret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
    return secret;
  },
  /** Telegram bot (optional). Without a token, Telegram delivery is switched off. */
  telegram: {
    get token() {
      return process.env.TELEGRAM_BOT_TOKEN ?? '';
    },
    /** Bot username without @. Looked up from Telegram when not set. */
    get username() {
      return (process.env.TELEGRAM_BOT_USERNAME ?? '').replace(/^@/, '');
    },
    /** When set, Telegram sends updates to /api/v1/telegram/webhook/<secret> instead of the API polling for them. */
    get webhookSecret() {
      return process.env.TELEGRAM_WEBHOOK_SECRET ?? '';
    },
  },
  get sessionHours() {
    return Number(process.env.SESSION_HOURS ?? 12);
  },
  get dataEncryptionKey(): Buffer {
    // Development fallback key is deterministic so local data stays readable between restarts.
    const raw = required('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 7).toString('base64'));
    const key = Buffer.from(raw, 'base64');
    if (key.length !== 32) throw new Error('DATA_ENCRYPTION_KEY must be 32 bytes, base64 encoded');
    return key;
  },
  // S3-compatible object storage. MINIO_* variables (MinIO style) are accepted as an alternative to S3_*.
  storage: {
    get bucket() {
      return this.onDisk ? '' : process.env.S3_BUCKET || process.env.MINIO_BUCKET || '';
    },
    get region() {
      return process.env.S3_REGION || process.env.MINIO_REGION || 'us-east-1';
    },
    get endpoint() {
      if (process.env.S3_ENDPOINT) return process.env.S3_ENDPOINT;
      const host = process.env.MINIO_ENDPOINT;
      if (!host) return undefined;
      if (/^https?:\/\//.test(host)) return host;
      const ssl = (process.env.MINIO_USE_SSL ?? 'true') !== 'false';
      const port = process.env.MINIO_PORT;
      const defaultPort = ssl ? '443' : '80';
      return `${ssl ? 'https' : 'http'}://${host}${port && port !== defaultPort ? `:${port}` : ''}`;
    },
    get accessKeyId() {
      return process.env.S3_ACCESS_KEY_ID || process.env.MINIO_ACCESS_KEY || '';
    },
    get secretAccessKey() {
      return process.env.S3_SECRET_ACCESS_KEY || process.env.MINIO_SECRET_KEY || '';
    },
    /** Public base URL of the bucket. MINIO_PUBLIC_URL is the server address; the bucket name is appended. */
    get publicUrl() {
      if (process.env.S3_PUBLIC_URL) return process.env.S3_PUBLIC_URL.replace(/\/$/, '');
      const base = (process.env.MINIO_PUBLIC_URL ?? '').replace(/\/$/, '');
      if (!base) return this.endpoint ? `${this.endpoint.replace(/\/$/, '')}/${this.bucket}` : '';
      return base.endsWith(`/${this.bucket}`) ? base : `${base}/${this.bucket}`;
    },
    /** Keep uploads on this machine's disk in production too. Only for a server whose disk is permanent and backed up. */
    get onDisk() {
      return process.env.STORAGE_DRIVER === 'disk';
    },
    get uploadDir() {
      return process.env.UPLOAD_DIR ?? 'uploads';
    },
    get maxUploadBytes() {
      return Number(process.env.MAX_UPLOAD_MB ?? 50) * 1024 * 1024;
    },
  },
  payments: {
    get provider() {
      return (process.env.PAYMENT_PROVIDER ?? 'manual').toLowerCase();
    },
    get chapaSecretKey() {
      return process.env.CHAPA_SECRET_KEY ?? '';
    },
    get chapaWebhookSecret() {
      return process.env.CHAPA_WEBHOOK_SECRET ?? '';
    },
  },
};
