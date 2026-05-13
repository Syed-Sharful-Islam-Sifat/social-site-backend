import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { logger } from './lib/logger';
import { apiRateLimit } from './middleware/rateLimit.middleware';
import { errorHandler } from './middleware/error.middleware';

import authRoutes from './routes/v1/auth.routes';
import postRoutes from './routes/v1/post.routes';
import commentRoutes from './routes/v1/comment.routes';
import likeRoutes from './routes/v1/like.routes';

const app = express();

app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (req.url === '/health') return next();
  const start = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - start;
    const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
    const meta: Record<string, unknown> = { status: res.statusCode, ms };
    if (res.locals.errorMessage) meta.error = res.locals.errorMessage;
    logger[level](meta, `${req.method} ${req.url}`);
  });
  next();
});

app.set('trust proxy', 1); // trust nginx
app.use(helmet());
app.use(
  cors({
    origin: process.env.FRONTEND_URL ?? 'http://localhost:3000',
    credentials: true, // allow cookies cross-origin
  }),
);

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());

app.use('/api/', apiRateLimit);

app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/posts', postRoutes);
app.use('/api/v1/comments', commentRoutes);
app.use('/api/v1', likeRoutes); // handles /replies/:id and reply likes

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.use((_req, res) => {
  res.status(404).json({ success: false, message: 'Route not found' });
});

app.use(errorHandler);

export default app;
