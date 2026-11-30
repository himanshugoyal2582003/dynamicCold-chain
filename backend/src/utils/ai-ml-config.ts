export function getAiMlBaseUrl(): string {
  const configured = process.env.AI_ML_API_URL?.trim() || 'http://localhost:8000';
  const withScheme = /^https?:\/\//i.test(configured)
    ? configured
    : `${/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(configured) ? 'http' : 'https'}://${configured}`;

  return withScheme.replace(/\/+$/, '');
}

export function getAiMlServiceToken(): string {
  return process.env.AIML_SERVICE_TOKEN?.trim()
    || process.env.AI_ML_SERVICE_TOKEN?.trim()
    || '';
}
