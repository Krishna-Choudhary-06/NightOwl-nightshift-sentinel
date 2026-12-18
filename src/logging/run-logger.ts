export class Logger {
  info(message: string, context?: any) {
    console.log(`[INFO] ${new Date().toISOString()} - ${message}`, context ? context : '');
  }

  error(message: string, error?: any) {
    console.error(`[ERROR] ${new Date().toISOString()} - ${message}`, error ? error : '');
  }
}

export const logger = new Logger();
