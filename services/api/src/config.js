/**
 * Every setting the api reads from the environment, validated once at boot.
 * Failing here, loudly, beats failing on the first request.
 */
export function loadConfig(env = process.env) {
  const problems = [];
  const jwtSecret = env.JWT_SECRET || "";
  const internalKey = env.INTERNAL_KEY || "";
  if (jwtSecret.length < 32) problems.push("JWT_SECRET must be set and at least 32 characters");
  if (internalKey.length < 16) problems.push("INTERNAL_KEY must be set and at least 16 characters");
  if (problems.length) throw new Error(problems.join("; ") + ". See .env.example.");

  return {
    port: Number(env.PORT || 8080),
    jwtSecret,
    internalKey,
    tokenTtl: env.TOKEN_TTL || "30d",
    bcryptRounds: Number(env.BCRYPT_ROUNDS || 12),
    tutorUrl: env.TUTOR_URL || "http://tutor:8083",
    // Hops of trusted proxy in front of the api (nginx = 1; ALB + nginx = 2). Decides which
    // X-Forwarded-For entry is the real client IP, which the login rate limit is keyed on.
    trustProxy: Number(env.TRUST_PROXY || 1)
  };
}
