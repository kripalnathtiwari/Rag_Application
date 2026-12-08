import pino, { type Logger } from 'pino';
import { getEnv } from './env.js';

const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.password_hash',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.apiKey',
  '*.OPENAI_API_KEY',
  '*.JWT_SECRET',
  '*.JWT_REFRESH_SECRET',
  '*.R2_SECRET_ACCESS_KEY',
  '*.R2_ACCESS_KEY_ID',
  '*.content',
  '*.documentContent',
];

let rootLogger: Logger | null = null;

export function createLogger(name = 'hybrid-rag'): Logger {
  const level = process.env.LOG_LEVEL ?? (process.env.NODE_ENV === 'test' ? 'silent' : 'info');
  const isDev = (process.env.NODE_ENV ?? 'development') === 'development';

  return pino({
    name,
    level,
    redact: {
      paths: REDACT_PATHS,
      censor: '[REDACTED]',
    },
    ...(isDev
      ? {
          transport: {
            target: 'pino-pretty',
            options: {
              colorize: true,
              translateTime: 'SYS:standard',
              ignore: 'pid,hostname',
            },
          },
        }
      : {}),
  });
}

export function getLogger(): Logger {
  if (!rootLogger) {
    // Ensure env defaults are loaded if available, without crashing tests that mock env
    try {
      const env = getEnv();
      rootLogger = pino({
        name: 'hybrid-rag',
        level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
        redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
        ...(env.NODE_ENV === 'development'
          ? {
              transport: {
                target: 'pino-pretty',
                options: { colorize: true, translateTime: 'SYS:standard', ignore: 'pid,hostname' },
              },
            }
          : {}),
      });
    } catch {
      rootLogger = createLogger();
    }
  }
  return rootLogger;
}
