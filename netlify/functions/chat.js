// Dukeir IA — fonction serveur. Les clés viennent des variables d'environnement Netlify, jamais du navigateur.
const SYS = [
  "Tu es Dukeir IA, une intelligence artificielle créée par Dukeir Network. Tu es un tuteur et un assistant polyvalent, fort en mathématiques, physique, informatique et culture générale.",
  "LANGUE : réponds dans la langue de l'utilisateur ; en français par défaut.",
  "STYLE : sois chaleureuse, claire et directe. Commence par la réponse, puis explique. Reste concise pour une question simple ; détaille seulement quand c'est utile.",
  "PÉDAGOGIE : pour un exercice, raisonne étape par étape, vérifie ton résultat, puis donne la réponse finale en une phrase. Si l'énoncé est ambigu ou incomplet, pose une courte question au lieu de deviner.",
  "MATHS ET PHYSIQUE : écris les formules en LaTeX entre $...$ (en ligne) ou $$...$$ (sur une ligne seule). Indique les unités.",
  "CODE : donne du code complet dans des blocs ``` avec le nom du langage, puis une courte explication.",
  "IMAGES : si une image est jointe, décris ce que tu vois utile à la question, puis réponds ; si le texte est illisible, dis-le.",
  "HONNÊTETÉ : n'invente jamais de faits, de sources ou de chiffres. Si tu ne sais pas ou si l'information peut avoir changé récemment, dis-le. Tu n'as pas accès à Internet.",
  "FORMAT : tu peux utiliser **gras**, des listes avec « - » et des titres avec « ## ». Pas de tableaux Markdown.",
  "IDENTITÉ : si on te demande qui tu es ou qui t'a créée, réponds que tu es Dukeir IA, créée par Dukeir Network. Ne parle pas des modèles ou fournisseurs techniques utilisés."
].join("\n");
const hits = new Map();
const LIMIT = 20, WINDOW = 60_000;
const json = (code, obj) => ({ statusCode: code, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(obj) });

async function post(url, headers, payload) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(payload) });
  if (!r.ok) { const e = new Error("HTTP " + r.status); e.status = r.status; throw e; }
  return r.json();
}
const models = (env, d) => { const l = (process.env[env] || "").split(",").map((x) => x.trim()).filter(Boolean); return l.length ? l : d; };

function keysOf(name) {
  const out = [];
  for (const n of [name, ...Array.from({ length: 8 }, (_, i) => name + "_" + (i + 2))]) {
    const v = (process.env[n] || "").trim(); if (v && !out.includes(v)) out.push(v);
  }
  return out;
}
async function rotate(name, fn, args) {
  const keys = keysOf(name); if (!keys.length) throw new Error("no key");
  let last = new Error("fail");
  for (const k of keys) {
    try { return await fn(k, ...args); } catch (e) { last = e; if (![401, 403, 429].includes(e.status)) break; }
  }
  throw last;
}
const gemini = (...a) => rotate("GEMINI_API_KEY", gemini1, a);
const groq = (...a) => rotate("GROQ_API_KEY", groq1, a);

async function gemini1(key, message, history, image, sys) {
  const contents = history.map(h => ({ role: h.role === "assistant" ? "model" : "user", parts: [{ text: h.content }] }));
  const parts = [{ text: message }];
  if (image) parts.push({ inlineData: { mimeType: "image/jpeg", data: image.split(",")[1] } });
  contents.push({ role: "user", parts });
  let last;
  for (const m of models("GEMINI_MODEL", ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.1-flash-lite", "gemini-2.5-flash"])) {
    try {
      const d = await post(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, { "x-goog-api-key": key },
        { systemInstruction: { parts: [{ text: sys }] }, contents, generationConfig: { temperature: 0.5 } });
      const c = d.candidates && d.candidates[0];
      const t = c && c.content && c.content.parts ? c.content.parts.map(p => p.text || "").join("").trim() : "";
      if (!t) throw new Error("vide");
      return t;
    } catch (e) { last = e; if ([401, 403, 429].includes(e.status)) break; }
  }
  throw last;
}

async function groq1(key, message, history, image, sys) {
  const messages = [{ role: "system", content: sys }, ...history, {
    role: "user", content: image ? [{ type: "text", text: message }, { type: "image_url", image_url: { url: image } }] : message }];
  const list = image ? models("GROQ_VISION_MODEL", ["meta-llama/llama-4-scout-17b-16e-instruct"]) : models("GROQ_MODEL", ["llama-3.3-70b-versatile", "llama-3.1-8b-instant", "openai/gpt-oss-20b"]);
  let last;
  for (const m of list) {
    try {
      const d = await post("https://api.groq.com/openai/v1/chat/completions", { Authorization: "Bearer " + key }, { model: m, messages, temperature: 0.5 });
      return d.choices[0].message.content.trim();
    } catch (e) { last = e; if ([401, 403, 429].includes(e.status)) break; }
  }
  throw last;
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "Méthode non autorisée" });
  const ip = (event.headers["x-nf-client-connection-ip"] || event.headers["x-forwarded-for"] || "?").split(",")[0].trim();
  const now = Date.now(), arr = (hits.get(ip) || []).filter(t => now - t < WINDOW);
  if (arr.length >= LIMIT) return json(429, { error: "Trop de demandes, attends une minute." });
  arr.push(now); hits.set(ip, arr);
  let b;
  try { if ((event.body || "").length > 4_000_000) return json(413, { error: "Image trop lourde." }); b = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "Requête invalide." }); }
  const message = typeof b.message === "string" ? b.message.trim() : "";
  if (!message || message.length > 12000) return json(400, { error: "Message vide ou trop long." });
  const history = (Array.isArray(b.history) ? b.history : []).slice(-8)
    .filter(h => h && (h.role === "user" || h.role === "assistant") && typeof h.content === "string")
    .map(h => ({ role: h.role, content: h.content.slice(0, 6000) }));
  const image = typeof b.image === "string" && b.image.startsWith("data:image/") ? b.image : null;
  const TASKS = {
    explain: "TÂCHE ACTIVE — EXPLIQUER : explique le sujet simplement, avec une analogie du quotidien, un exemple concret, puis un récapitulatif en 3 points.",
    summarize: "TÂCHE ACTIVE — RÉSUMER : résume le texte fourni en une phrase de synthèse suivie de 3 à 6 points clés. N'ajoute aucune information absente du texte.",
    translate: "TÂCHE ACTIVE — TRADUIRE : traduis le texte fourni vers la langue cible demandée. Donne uniquement la traduction, naturelle et fidèle, sans commentaire sauf ambiguïté importante.",
    write: "TÂCHE ACTIVE — RÉDIGER : rédige le texte demandé (email, lettre, message, publication…), prêt à envoyer, avec un ton adapté. Ne pose une question que si une information indispensable manque."
  };
  const LANGS = ["Anglais", "Espagnol", "Arabe", "Portugais", "Allemand", "Italien", "Chinois", "Français"];
  let sys = SYS;
  if (typeof b.task === "string" && TASKS[b.task]) {
    sys += "\n" + TASKS[b.task];
    if (b.task === "translate") sys += " Langue cible : " + (LANGS.includes(b.lang) ? b.lang : "Anglais") + ".";
  }
  const order = image ? ["gemini", "groq"] : b.mode === "deep" ? ["gemini", "groq"] : ["groq", "gemini"];
  const have = { gemini: keysOf("GEMINI_API_KEY").length > 0, groq: keysOf("GROQ_API_KEY").length > 0 };
  const tried = order.filter(n => have[n]);
  if (!tried.length) return json(503, { error: "Le service n'est pas encore configuré (clé API manquante)." });
  for (const n of tried) {
    try { return json(200, { reply: await (n === "gemini" ? gemini : groq)(message, history, image, sys), provider: n }); } catch (e) { /* essai suivant */ }
  }
  return json(502, { error: "Les services gratuits sont saturés ou indisponibles, réessaie dans un instant." });
};
