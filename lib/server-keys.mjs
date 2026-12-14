/* Khadimi 1.5.0 personal mode: optional provider keys held ONLY in server
 * environment variables (hosting secrets). Values never reach the browser,
 * health endpoint, logs, or repo. One key per provider; automatic switching
 * tries each configured provider once on 429/5xx or a missing key — it does
 * not circumvent any provider limit. */
export const SERVER_PROVIDER_ORDER = ['gemini', 'groq', 'mistral', 'openrouter', 'together'];

export const SERVER_KEY_ENV = {
  gemini: 'GEMINI_API_KEY',
  groq: 'GROQ_API_KEY',
  mistral: 'MISTRAL_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  together: 'TOGETHER_API_KEY',
};

/* Same defaults the UI offers first for each provider. */
export const SERVER_DEFAULT_MODELS = {
  gemini: 'gemini-2.5-pro',
  groq: 'llama-3.3-70b-versatile',
  mistral: 'mistral-large-latest',
  openrouter: 'meta-llama/llama-3.3-70b-instruct:free',
  together: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
};

export function serverKeyFor(env, providerId) {
  const name = SERVER_KEY_ENV[providerId];
  if (!name) return '';
  return String(env?.[name] || '').trim();
}

/* Provider ids only — never values. Safe for health / auth-me payloads. */
export function configuredServerProviders(env) {
  return SERVER_PROVIDER_ORDER.filter((id) => serverKeyFor(env, id));
}

/* Ready-to-try selections for configured server providers, in fixed order. */
export function serverSelections(env, exclude = new Set()) {
  return configuredServerProviders(env)
    .filter((id) => !exclude.has(id))
    .map((id) => ({
      providerId: id,
      model: SERVER_DEFAULT_MODELS[id],
      apiKey: serverKeyFor(env, id),
      keySource: 'server',
    }));
}
