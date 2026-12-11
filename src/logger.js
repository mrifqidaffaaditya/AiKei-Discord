/**
 * Timestamped console logger for clear PM2 / terminal observability.
 */
function ts() {
  return new Date().toISOString();
}

export function logInfo(scope, message, meta) {
  if (meta !== undefined) {
    console.log(`[${ts()}] [INFO] [${scope}] ${message}`, meta);
  } else {
    console.log(`[${ts()}] [INFO] [${scope}] ${message}`);
  }
}

export function logWarn(scope, message, meta) {
  if (meta !== undefined) {
    console.warn(`[${ts()}] [WARN] [${scope}] ${message}`, meta);
  } else {
    console.warn(`[${ts()}] [WARN] [${scope}] ${message}`);
  }
}

export function logError(scope, message, err) {
  if (err !== undefined) {
    console.error(`[${ts()}] [ERROR] [${scope}] ${message}`, err);
  } else {
    console.error(`[${ts()}] [ERROR] [${scope}] ${message}`);
  }
}
