function required(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
}

module.exports = {
  port: Number(process.env.PORT) || 3000,
  databaseUrl: required("DATABASE_URL"),
  jwtSecret: required("JWT_SECRET"),
  jwtIssuer: process.env.JWT_ISSUER || "projects-api",
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "1h",
  internalApiKey: required("INTERNAL_API_KEY"),
};
