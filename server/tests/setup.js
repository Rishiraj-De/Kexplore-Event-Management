// Imported first by the tests. Fake settings, so the tests need no database, no keys and no internet.
Object.assign(process.env, {
  MONGODB_URI: 'mongodb://test',
  JWT_SECRET: 'test',
  GOOGLE_CLIENT_ID: 'test',
  ANTHROPIC_API_KEY: 'test',
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:4999',
});
