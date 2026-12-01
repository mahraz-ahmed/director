// Lists Gemini models available to your key, so you can set GEMINI_MODEL correctly.
const key = process.env.GEMINI_API_KEY;
if (!key) { console.error('GEMINI_API_KEY not set (put it in .dev.vars)'); process.exit(1); }
const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {
  headers: { 'x-goog-api-key': key },
});
const json = await res.json();
if (!res.ok) { console.error(json); process.exit(1); }
for (const m of json.models ?? []) {
  if (m.supportedGenerationMethods?.includes('generateContent')) console.log(m.name.replace('models/', ''));
}
