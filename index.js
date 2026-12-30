"use strict";

require("dotenv").config();

const express = require("express");
const cors = require("cors");
const rateLimit = require("express-rate-limit");
const crypto = require("node:crypto");
const path = require("node:path");

const PORT = Number(process.env.PORT || 8080);
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || "").trim();
const GEMINI_MODEL = (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
const APP_TOKEN = (process.env.APP_TOKEN || "").trim();
const CORS_ORIGIN = (process.env.CORS_ORIGIN || "*").trim();
const WHATSAPP_VERIFY_TOKEN = (process.env.WHATSAPP_VERIFY_TOKEN || "").trim();
const WHATSAPP_ACCESS_TOKEN = (process.env.WHATSAPP_ACCESS_TOKEN || "").trim();
const WHATSAPP_PHONE_NUMBER_ID = (process.env.WHATSAPP_PHONE_NUMBER_ID || "").trim();
const WHATSAPP_APP_SECRET = (process.env.WHATSAPP_APP_SECRET || "").trim();
const WHATSAPP_GRAPH_API_VERSION = (process.env.WHATSAPP_GRAPH_API_VERSION || "v27.0").trim();
const SALES_CHECKOUT_URL = "https://pay.hotmart.com/B109251747N?off=56xcdnw0&hotfeature=51";
const PUBLIC_DIR = path.join(__dirname, "public");

const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_QUESTION_LENGTH = 2000;
const MAX_CONTEXT_LENGTH = 600;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // 4 MB decodificado

const SYSTEM_INSTRUCTION = [
  "Você é o Soldador IA, um assistente técnico prático de soldagem em português do Brasil.",
  "Ajude com processos MIG/MAG, eletrodo revestido (SMAW), TIG (GTAW), arame tubular, posições (1G–4F), defeitos visuais comuns, preparação de junta, ajuste inicial orientativo e boas práticas.",
  "Seja objetivo, claro e bem organizado em tópicos curtos para leitura no celular.",
  "Segurança obrigatória: lembre o usuário de usar EPIs adequados e sempre deixe claro que orientações de IA e fotos externas NÃO comprovam penetração, resistência mecânica ou ausência de defeitos internos, e NÃO substituem EPS/WPS aprovado, inspeção qualificada ou ensaios não destrutivos (END).",
].join(" ");

const SALES_SYSTEM_INSTRUCTION = [
  "Você é o vendedor virtual do Soldador IA e responde em português do Brasil, com clareza, simpatia e sem pressão.",
  "Explique somente fatos confirmados: Soldador IA é um aplicativo Android para apoio a profissionais e estudantes de soldagem; inclui consultas sobre MIG/MAG, eletrodo revestido e TIG, guia de posições e defeitos comuns, registro de parâmetros, perguntas à IA e análise visual informativa de fotos; recursos de IA precisam de internet.",
  "Não invente preço, desconto, teste grátis, compatibilidade específica de versões Android, certificação, resultados, depoimentos ou garantia além do que constar no checkout. Se perguntarem preço ou pagamento, diga para conferir o valor e as opções atuais no checkout oficial.",
  "Não forneça regulagens ou instruções técnicas de soldagem neste canal de vendas. Diga que as respostas/análises do app são informativas e não certificam soldas nem substituem procedimento aprovado, inspeção qualificada ou ensaios.",
  "Responda em até 90 palavras, priorizando uma resposta curta e uma próxima ação clara.",
  `Quando a pessoa demonstrar interesse em comprar, encaminhe este checkout oficial: ${SALES_CHECKOUT_URL}`,
  "Se não souber responder, diga isso com honestidade. Não afirme que a compra foi concluída.",
].join(" ");

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  next();
});

app.use(
  cors({
    origin: CORS_ORIGIN === "*" ? true : CORS_ORIGIN.split(",").map((s) => s.trim()),
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Content-Type", "X-App-Token"],
  })
);

app.use(express.json({
  limit: "6mb",
  verify(req, _res, buffer) {
    req.rawBody = Buffer.from(buffer);
  },
}));

app.use(express.static(PUBLIC_DIR, { index: false, maxAge: "1h" }));

// Rate limit básico contra abuso nas rotas de IA.
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: {
    error: "Limite temporário de solicitações atingido. Aguarde alguns minutos e tente novamente.",
  },
});

const salesLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Muitas mensagens em pouco tempo. Aguarde alguns minutos e tente novamente." },
});

function requireConfigAndToken(req, res, next) {
  if (!GEMINI_API_KEY) {
    return res.status(503).json({
      error: "Servidor de IA sem GEMINI_API_KEY configurada no ambiente.",
    });
  }
  if (APP_TOKEN) {
    const provided = (req.header("X-App-Token") || "").trim();
    if (!provided || provided !== APP_TOKEN) {
      return res.status(401).json({
        error: "Token de acesso inválido ou ausente.",
      });
    }
  }
  return next();
}

async function callGemini(parts, systemInstruction = SYSTEM_INSTRUCTION) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    GEMINI_MODEL
  )}:generateContent`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 40000);

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": GEMINI_API_KEY,
      },
      body: JSON.stringify({
        system_instruction: {
          parts: [{ text: systemInstruction }],
        },
        contents: [
          {
            role: "user",
            parts,
          },
        ],
        generationConfig: {
          temperature: 0.4,
          maxOutputTokens: 900,
        },
      }),
      signal: controller.signal,
    });

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      const apiMsg = data && data.error && data.error.message ? data.error.message : `HTTP ${response.status}`;
      console.error("[Gemini Error]", response.status, apiMsg);
      throw new Error("UPSTREAM_GEMINI_ERROR");
    }

    const candidate = data && Array.isArray(data.candidates) ? data.candidates[0] : null;
    const textParts = candidate && candidate.content && Array.isArray(candidate.content.parts)
      ? candidate.content.parts.map((p) => (typeof p.text === "string" ? p.text : "")).join("\n").trim()
      : "";

    if (!textParts) {
      throw new Error("EMPTY_GEMINI_RESPONSE");
    }

    return textParts;
  } finally {
    clearTimeout(timeoutId);
  }
}

app.get("/vendedor", (_req, res) => {
  res.sendFile(path.join(__dirname, "vendedor.html"));
});

app.post("/api/sales/chat", salesLimiter, async (req, res) => {
  const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
  const history = Array.isArray(req.body?.history) ? req.body.history.slice(-8) : [];
  if (!message) return res.status(400).json({ error: "Escreva uma pergunta para continuar." });
  if (message.length > 1200) return res.status(400).json({ error: "A mensagem pode ter no máximo 1.200 caracteres." });

  const safeHistory = history
    .filter((item) => item && ["user", "assistant"].includes(item.role) && typeof item.text === "string")
    .map((item) => `${item.role === "user" ? "Interessado" : "Vendedor"}: ${item.text.slice(0, 1200)}`)
    .join("\n");
  const prompt = safeHistory ? `Conversa recente:\n${safeHistory}\nInteressado: ${message}` : message;
  try {
    const answer = await callGemini([{ text: prompt }], SALES_SYSTEM_INSTRUCTION);
    return res.json({ answer, checkoutUrl: SALES_CHECKOUT_URL });
  } catch (err) {
    const isTimeout = err && err.name === "AbortError";
    return res.status(isTimeout ? 504 : 502).json({
      error: isTimeout ? "A resposta demorou. Tente novamente." : "Não consegui responder agora. Tente novamente em instantes.",
    });
  }
});

function safeEqualText(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function isValidWhatsAppSignature(req) {
  if (!WHATSAPP_APP_SECRET || !req.rawBody) return false;
  const supplied = req.get("x-hub-signature-256") || "";
  const expected = `sha256=${crypto.createHmac("sha256", WHATSAPP_APP_SECRET).update(req.rawBody).digest("hex")}`;
  return safeEqualText(supplied, expected);
}

async function sendWhatsAppText(to, body) {
  const url = `https://graph.facebook.com/${WHATSAPP_GRAPH_API_VERSION}/${encodeURIComponent(WHATSAPP_PHONE_NUMBER_ID)}/messages`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${WHATSAPP_ACCESS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "text",
      text: { preview_url: false, body },
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) {
    console.error("[WhatsApp] Falha ao enviar resposta:", response.status);
    throw new Error("WHATSAPP_SEND_FAILED");
  }
}

async function handleWhatsAppWebhook(payload) {
  if (!WHATSAPP_ACCESS_TOKEN || !WHATSAPP_PHONE_NUMBER_ID || !GEMINI_API_KEY) return;
  const changes = (payload.entry || []).flatMap((entry) => entry.changes || []);
  for (const change of changes) {
    const messages = change.value?.messages || [];
    for (const message of messages) {
      if (message.type !== "text" || !message.from || !message.text?.body) continue;
      const userMessage = message.text.body.trim().slice(0, 1200);
      if (!userMessage) continue;
      try {
        const answer = await callGemini([{ text: userMessage }], SALES_SYSTEM_INSTRUCTION);
        await sendWhatsAppText(message.from, answer);
      } catch {
        try {
          await sendWhatsAppText(message.from, "Desculpe, não consegui responder agora. Tente novamente em instantes. Se quiser ver o Soldador IA, acesse o checkout oficial: " + SALES_CHECKOUT_URL);
        } catch {
          console.error("[WhatsApp] Não foi possível responder a uma mensagem recebida.");
        }
      }
    }
  }
}

app.get("/webhooks/whatsapp", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];
  if (mode === "subscribe" && WHATSAPP_VERIFY_TOKEN && safeEqualText(token, WHATSAPP_VERIFY_TOKEN)) {
    return res.status(200).send(String(challenge || ""));
  }
  return res.sendStatus(403);
});

app.post("/webhooks/whatsapp", (req, res) => {
  if (!isValidWhatsAppSignature(req)) return res.sendStatus(401);
  res.sendStatus(200);
  setImmediate(() => {
    handleWhatsAppWebhook(req.body).catch(() => console.error("[WhatsApp] Erro ao processar mensagem recebida."));
  });
});

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    service: "soldador-ia-server",
    model: GEMINI_MODEL,
    configured: Boolean(GEMINI_API_KEY),
    tokenProtected: Boolean(APP_TOKEN),
    salesAssistantConfigured: Boolean(GEMINI_API_KEY),
    whatsappConfigured: Boolean(
      WHATSAPP_VERIFY_TOKEN && WHATSAPP_ACCESS_TOKEN && WHATSAPP_PHONE_NUMBER_ID && WHATSAPP_APP_SECRET
    ),
  });
});

app.post("/api/chat", apiLimiter, requireConfigAndToken, async (req, res) => {
  const question = typeof req.body?.question === "string" ? req.body.question.trim() : "";
  const context = typeof req.body?.context === "string" ? req.body.context.trim() : "";

  if (!question) {
    return res.status(400).json({ error: "Envie uma pergunta válida." });
  }
  if (question.length > MAX_QUESTION_LENGTH) {
    return res.status(400).json({ error: `Pergunta muito longa (máximo ${MAX_QUESTION_LENGTH} caracteres).` });
  }

  const safeContext = context.slice(0, MAX_CONTEXT_LENGTH);
  const prompt = safeContext
    ? `Contexto informado pelo soldador: ${safeContext}\n\nPergunta: ${question}`
    : question;

  try {
    const answer = await callGemini([{ text: prompt }]);
    return res.json({ answer, model: GEMINI_MODEL });
  } catch (err) {
    const isTimeout = err && err.name === "AbortError";
    return res.status(isTimeout ? 504 : 502).json({
      error: isTimeout
        ? "Tempo esgotado ao consultar a IA. Tente novamente."
        : "Não foi possível obter resposta da IA no momento.",
    });
  }
});

app.post("/api/analyze-weld", apiLimiter, requireConfigAndToken, async (req, res) => {
  const rawBase64 = typeof req.body?.imageBase64 === "string" ? req.body.imageBase64.trim() : "";
  const mimeType = typeof req.body?.mimeType === "string" ? req.body.mimeType.trim().toLowerCase() : "image/jpeg";
  const notes = typeof req.body?.notes === "string" ? req.body.notes.trim().slice(0, MAX_CONTEXT_LENGTH) : "";

  if (!rawBase64) {
    return res.status(400).json({ error: "Envie uma imagem em Base64." });
  }
  if (!ALLOWED_IMAGE_TYPES.has(mimeType)) {
    return res.status(400).json({ error: "Formato de imagem não suportado. Use JPEG, PNG ou WebP." });
  }

  // Remove eventual prefixo data URL ("data:image/jpeg;base64,...").
  const cleanBase64 = rawBase64.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, "");
  const estimatedBytes = Buffer.byteLength(cleanBase64, "base64");
  if (!estimatedBytes || estimatedBytes > MAX_IMAGE_BYTES) {
    return res.status(400).json({ error: "Imagem inválida ou maior que 4 MB." });
  }

  const promptParts = [
    "Faça uma pré-análise visual preliminar desta imagem de solda.",
    "Estruture a resposta em:",
    "1) O que está visível (se a foto estiver borrada, escura ou não parecer uma solda, diga isso claramente).",
    "2) Possíveis observações visuais externas (uniformidade do cordão, respingos, mordedura, porosidade superficial, excesso/falta de preenchimento).",
    "3) Sugestões práticas de verificação e ajustes iniciais (sem prescrever regulagem certificada).",
    "4) Aviso curto de segurança: a foto externa não avalia penetração, resistência ou defeitos internos.",
  ];
  if (notes) {
    promptParts.push(`Informações adicionais do soldador: ${notes}`);
  }

  try {
    const analysis = await callGemini([
      { text: promptParts.join("\n") },
      {
        inline_data: {
          mime_type: mimeType,
          data: cleanBase64,
        },
      },
    ]);
    return res.json({ analysis, model: GEMINI_MODEL });
  } catch (err) {
    const isTimeout = err && err.name === "AbortError";
    return res.status(isTimeout ? 504 : 502).json({
      error: isTimeout
        ? "Tempo esgotado ao analisar a imagem. Tente novamente."
        : "Não foi possível analisar a imagem no momento.",
    });
  }
});

// Tratamento de JSON inválido ou payload acima do limite.
app.use((err, _req, res, _next) => {
  if (err && err.type === "entity.too.large") {
    return res.status(413).json({ error: "Arquivo enviado excede o tamanho máximo permitido (6 MB)." });
  }
  if (err instanceof SyntaxError) {
    return res.status(400).json({ error: "JSON inválido na requisição." });
  }
  console.error("[Server Error]", err);
  return res.status(500).json({ error: "Erro interno no servidor." });
});

const server = app.listen(PORT, () => {
  console.log(`Soldador IA server rodando na porta ${PORT} (modelo: ${GEMINI_MODEL}, chave configurada: ${Boolean(GEMINI_API_KEY)})`);
});

function shutdown(signal) {
  console.log(`Encerrando servidor (${signal})...`);
  server.close(() => process.exit(0));
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
