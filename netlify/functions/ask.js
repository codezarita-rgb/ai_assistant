// Netlify serverless version of the /ask endpoint from server.js.
// The key comes from the GROQ_API_KEY environment variable set in the Netlify dashboard.

const MODELS = ['canopylabs/orpheus-v1-english', 'allam-2-7b', 'meta-llama/llama-prompt-guard-2-22m', 'openai/gpt-oss-safeguard-20b'];

const SYSTEM = `You are a voice assistant shown on a tiny OLED screen.
Answer in plain text only, in under 100 characters when possible and never more than 200.
No markdown, no emojis, no special symbols. Be direct and helpful.`;

function cleanForOled(s) {
  return s
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const reply = (statusCode, obj) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(obj)
});

async function callGroq(apiKey, model, messages) {
  const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [{ role: 'system', content: SYSTEM }, ...messages],
      max_tokens: 300,
      temperature: 0.5
    }),
    signal: AbortSignal.timeout(6000)   // serverless functions have a short time limit
  });
  const data = await r.json();
  return { ok: r.ok, status: r.status, data };
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return reply(405, { error: 'POST only' });

  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) return reply(500, { error: 'GROQ_API_KEY is not set in Netlify' });

  let body;
  try { body = JSON.parse(event.body || '{}'); }
  catch { return reply(400, { error: 'Bad request' }); }

  const question = String(body.question || '').slice(0, 500);
  if (!question) return reply(400, { error: 'No question' });

  // Functions don't remember anything between calls, so the page sends recent turns
  const past = (Array.isArray(body.history) ? body.history : [])
    .slice(-6)
    .filter(m => m && typeof m.content === 'string')
    .map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content.slice(0, 500) }));
  const messages = [...past, { role: 'user', content: question }];

  let lastError = 'Unknown error';
  for (const model of MODELS) {
    try {
      const { ok, status, data } = await callGroq(apiKey, model, messages);
      if (ok) {
        const raw = data.choices?.[0]?.message?.content || '';
        if (!raw) { lastError = 'Empty response, try rephrasing'; continue; }
        return reply(200, { answer: cleanForOled(raw), spoken: raw });
      }
      lastError = data.error?.message || 'API error';
      console.log(`[${model}] failed (${status}): ${lastError}`);
      if (status === 401) break;   // bad key: no point trying another model
    } catch (e) {
      lastError = e.message;
      console.log(`[${model}] error: ${lastError}`);
    }
  }
  return reply(500, { error: lastError });
};
