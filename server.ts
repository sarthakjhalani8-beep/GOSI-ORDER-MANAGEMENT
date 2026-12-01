import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { performDailyBackupSnapshot, seedInitialData } from './server/db.ts';
import { createApiRouter } from './server/routes.ts';

const PORT = 3000;
const UPLOAD_DIR = path.resolve(process.cwd(), 'uploads');

async function startServer() {
  seedInitialData();
  performDailyBackupSnapshot();

  // Check daily backup every 6 hours
  const backupInterval = setInterval(() => {
    try {
      performDailyBackupSnapshot();
    } catch {
      // Non-fatal background snapshot
    }
  }, 6 * 60 * 60 * 1000);
  backupInterval.unref();

  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  app.use(express.json({ limit: '20mb' }));

  // Serve uploaded design images safely
  app.use('/uploads', express.static(UPLOAD_DIR, { fallthrough: true }));

  // Mount API routes with strict no-cache headers
  app.use(
    '/api',
    (_req, res, next) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      next();
    },
    createApiRouter(),
  );

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);

    // Ensure uploads directory is reachable and SPA fallback works cleanly
    if (!fs.existsSync(UPLOAD_DIR)) {
      fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Gosi Jewels Order System listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
