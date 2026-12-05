import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { createDatabase, seedSampleIndoreData } from './server/db.ts';
import { createApiRouter } from './server/app.ts';

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT) || 3000;

  const db = createDatabase();
  seedSampleIndoreData(db);

  app.use('/api', createApiRouter(db));

  const distDir = path.resolve(process.cwd(), 'dist');
  const isProduction = process.env.NODE_ENV === 'production' && fs.existsSync(distDir);

  if (isProduction) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`FoodCompare server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start FoodCompare server:', err);
  process.exit(1);
});
