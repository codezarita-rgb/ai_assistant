require('dotenv').config();
console.log('Key loaded:', process.env.GROQ_API_KEY ? process.env.GROQ_API_KEY.slice(0, 6) + '...' : 'NO');
const express = require('express');
const path = require('path');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const API_KEY = process.env.GROQ_API_KEY;

// Tried in order. If one fails or is busy, the next is used.
const MODELS = ['canopylabs/orpheus-v1-english', 'allam-2-7b', 'meta-llama/llama-prompt-guard-2-22m', 'openai/gpt-oss-safeguard-20b'];

const SYSTEM = `You are a voice assistant shown on a tiny OLED screen.
Answer in plain text only, in under 100 characters when possible and never more than 200.
No markdown, no emojis, no special symbols. Be direct and helpful.`;

let history = [];

function cleanForOled(s) {
  return s
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function callGroq(model, messages) {
  const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + API_KEY,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model,
      messages: [{ role: 'system', content: SYSTEM }, ...messages],
      max_tokens: 300,
      temperature: 0.5
    })
  });
  const data = await r.json();
  return { ok: r.ok, status: r.status, data };
}

async function askWithRetry(messages) {
  let lastError = 'Unknown error';
  for (const model of MODELS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const { ok, status, data } = await callGroq(model, messages);
      if (ok) return data;
      lastError = data.error?.message || 'API error';
      console.log(`[${model}] attempt ${attempt + 1} failed (${status}): ${lastError}`);
      if (status === 401) throw new Error(lastError);       // bad key: stop
      if (status === 404 || status === 400) break;          // bad model: try the next one
      await sleep(1000 * (attempt + 1));
    }
  }
  throw new Error(lastError);
}

app.post('/ask', async (req, res) => {
  try {
    const question = (req.body.question || '').slice(0, 500);
    if (!question) return res.status(400).json({ error: 'No question' });
    if (!API_KEY) return res.status(500).json({ error: 'GROQ_API_KEY not set' });

    history.push({ role: 'user', content: question });
    history = history.slice(-8);

    let data;
    try {
      data = await askWithRetry(history);
    } catch (e) {
      history.pop();
      return res.status(500).json({ error: e.message });
    }

    const raw = data.choices?.[0]?.message?.content || '';
    if (!raw) {
      history.pop();
      return res.status(500).json({ error: 'Empty response, try rephrasing' });
    }

    history.push({ role: 'assistant', content: raw });
    res.json({ answer: cleanForOled(raw), spoken: raw });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// On startup, print the models your key can use (helps if a model name is rejected)
(async () => {
  if (!API_KEY) return console.log('GROQ_API_KEY is not set');
  try {
    const r = await fetch('https://api.groq.com/openai/v1/models', {
      headers: { Authorization: 'Bearer ' + API_KEY }
    });
    const d = await r.json();
    console.log('Available models:', (d.data || []).map(m => m.id).join(', '));
  } catch (e) { console.log('Could not list models:', e.message); }
})();

app.listen(3000, () => console.log('Open http://localhost:3000'));

