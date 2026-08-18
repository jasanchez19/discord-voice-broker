const LEVELS = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

function createLogger(levelName = "info") {
  const threshold = LEVELS[levelName] ?? LEVELS.info;

  function emit(level, message, meta) {
    if ((LEVELS[level] ?? LEVELS.info) < threshold) {
      return;
    }

    const timestamp = new Date().toISOString();
    const suffix = meta ? ` ${JSON.stringify(meta)}` : "";
    const line = `${timestamp} ${level.toUpperCase()} ${message}${suffix}`;

    if (level === "error") {
      console.error(line);
      return;
    }

    console.log(line);
  }

  return {
    debug(message, meta) {
      emit("debug", message, meta);
    },
    info(message, meta) {
      emit("info", message, meta);
    },
    warn(message, meta) {
      emit("warn", message, meta);
    },
    error(message, meta) {
      emit("error", message, meta);
    },
  };
}

module.exports = {
  createLogger,
};
