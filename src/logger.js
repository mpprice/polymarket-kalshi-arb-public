import winston from 'winston';
import { join } from 'path';

export function createLogger(level = 'info', dataDir = './data') {
    return winston.createLogger({
        level,
        format: winston.format.combine(
            winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
            winston.format.printf(({ timestamp, level, message }) => `${timestamp} [${level.toUpperCase()}] ${message}`)
        ),
        transports: [
            new winston.transports.Console(),
            new winston.transports.File({
                filename: join(dataDir, 'bot.log'),
                maxsize: 5 * 1024 * 1024, // 5MB
                maxFiles: 3,
            }),
        ],
    });
}
