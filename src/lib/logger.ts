import pino from 'pino';
import { config } from '../config/env.js';

const pretty = config.NODE_ENV === 'development';

export const logger = pino({
  level: config.NODE_ENV === 'test' ? 'silent' : config.LOG_LEVEL,
  base: { app: 'clutchify' },
  redact: {
    paths: ['token', '*.token', 'DISCORD_TOKEN', 'API_TOKEN', 'headers.authorization', 'headers.Authorization', '*.apiKey', '*.password'],
    censor: '[redacted]',
  },
  ...(pretty ? { transport: { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss' } } } : {}),
});

export type Logger = typeof logger;
