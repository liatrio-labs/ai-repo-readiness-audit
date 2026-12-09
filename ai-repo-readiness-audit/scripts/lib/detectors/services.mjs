export const ENV_READ_RES = [
  /\bprocess\.env\.([A-Za-z_]\w*)/g,
  /\bprocess\.env\[\s*["'`]([A-Za-z_]\w*)["'`]\s*\]/g,
  /\bimport\.meta\.env\.([A-Za-z_]\w*)/g,
  /\bDeno\.env\.get\(\s*["']([A-Za-z_]\w*)["']/g,
  /\bos\.environ(?:\.get)?\s*[[(]\s*["']([A-Za-z_]\w*)["']/g,
  /\bos\.getenv\(\s*["']([A-Za-z_]\w*)["']/g,
  /\bos\.(?:Getenv|LookupEnv)\(\s*"([A-Za-z_]\w*)"/g,
  /\bSystem\.getenv\(\s*"([A-Za-z_]\w*)"/g,
  /\bENV(?:\.fetch\(|\[)\s*["']([A-Za-z_]\w*)["']/g,
  /\b(?:std::)?env::var(?:_os)?\(\s*"([A-Za-z_]\w*)"/g,
  /\benv!\(\s*"([A-Za-z_]\w*)"/g,
  /\bEnvironment\.GetEnvironmentVariable\(\s*"([A-Za-z_]\w*)"/g,
  /(?<![.\w])getenv\(\s*['"]([A-Za-z_]\w*)['"]/g,
  /\$_ENV\[\s*['"]([A-Za-z_]\w*)['"]/g,
];
export const SERVICE_ENV = [
  [/^DATABASE_URL$/, "sql"],
  [/^(POSTGRES_\w+|PG(HOST|USER|PASSWORD|DATABASE|PORT))$/, "postgres"],
  [/^MYSQL_\w+$/, "mysql"],
  [/^REDIS_\w+$/, "redis"],
  [/^MONGO(DB)?_\w+$/, "mongodb"],
  [/^KAFKA_\w+$/, "kafka"],
  [/^(AMQP|RABBITMQ)_\w+$/, "rabbitmq"],
];
export const IMAGE_SERVICE = [
  [/(^|\/)(postgres|postgis|pgvector|timescaledb)/, "postgres"],
  [/(^|\/)(mysql|mariadb)/, "mysql"],
  [/(^|\/)(redis|valkey)/, "redis"],
  [/(^|\/)mongo/, "mongodb"],
  [/(^|\/)(kafka|cp-kafka|redpanda)/, "kafka"],
  [/(^|\/)rabbitmq/, "rabbitmq"],
];
