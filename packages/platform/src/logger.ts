import pino, { type DestinationStream, type Logger } from 'pino';

/** Đường dẫn bị che trong log (SEC-13). Mở rộng khi thêm trường nhạy cảm mới. */
export const REDACT_PATHS = [
  'authorization',
  'headers.authorization',
  'headers.cookie',
  'password',
  'token',
  'secret',
  'apiKey',
  'credential',
  'DATABASE_URL',
  '*.password',
  '*.token',
  '*.secret',
  '*.apiKey',
  '*.credential',
  '*.DATABASE_URL',
];

export interface LoggerOptions {
  service: string;
  version: string;
  level: string;
  /** Chỉ dùng trong test để thu log; mặc định stdout. */
  destination?: DestinationStream;
}

export function createLogger(opts: LoggerOptions): Logger {
  return pino(
    {
      level: opts.level,
      base: { service: opts.service, version: opts.version },
      timestamp: pino.stdTimeFunctions.isoTime,
      messageKey: 'msg',
      redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    },
    opts.destination,
  );
}
