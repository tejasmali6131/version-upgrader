import chalk from "chalk";

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

const LEVEL_COLORS: Record<LogLevel, (s: string) => string> = {
  debug: chalk.gray,
  info: chalk.blue,
  warn: chalk.yellow,
  error: chalk.red,
};

const LEVEL_LABELS: Record<LogLevel, string> = {
  debug: "DBG",
  info: "INF",
  warn: "WRN",
  error: "ERR",
};

let minLevel: LogLevel = "info";

export function setLogLevel(level: LogLevel): void {
  minLevel = level;
}

function shouldLog(level: LogLevel): boolean {
  return LEVEL_ORDER[level] >= LEVEL_ORDER[minLevel];
}

function formatTimestamp(): string {
  return new Date().toISOString();
}

/**
 * Structured log entry written to stderr.
 * All user-facing output goes through this logger.
 */
function log(level: LogLevel, module: string, message: string, data?: Record<string, unknown>): void {
  if (!shouldLog(level)) return;

  const color = LEVEL_COLORS[level];
  const label = LEVEL_LABELS[level];
  const ts = formatTimestamp();
  const prefix = `${chalk.dim(ts)} ${color(label)} ${chalk.cyan(`[${module}]`)}`;

  const line = data
    ? `${prefix} ${message} ${chalk.dim(JSON.stringify(data))}`
    : `${prefix} ${message}`;

  // Use stderr so stdout is clean for JSON output / piping
  console.error(line);
}

/**
 * Create a scoped logger for a specific module.
 *
 * @example
 * const log = createLogger("detect-pm");
 * log.info("Detected package manager", { pm: "pnpm" });
 */
export function createLogger(module: string) {
  return {
    debug: (msg: string, data?: Record<string, unknown>) => log("debug", module, msg, data),
    info: (msg: string, data?: Record<string, unknown>) => log("info", module, msg, data),
    warn: (msg: string, data?: Record<string, unknown>) => log("warn", module, msg, data),
    error: (msg: string, data?: Record<string, unknown>) => log("error", module, msg, data),
  };
}
