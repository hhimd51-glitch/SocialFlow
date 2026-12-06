/**
 * Scripts run outside Next.js, which is what normally reads the .env files.
 * Load them here, the same ones in the same order of precedence: values that
 * are already set in the environment win, then .env.local, then .env.
 */
for (const file of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(file);
  } catch {
    // The file does not exist; that is fine.
  }
}
