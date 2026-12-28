"use strict";

require("dotenv").config();

const express = require("express");
const cors = require("cors");
const rateLimit = require("express-rate-limit");

const PORT = Number(process.env.PORT || 8080);
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || "").trim();
const GEMINI_MODEL = (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
const APP_TOKEN = (process.env.APP_TOKEN || "").trim();
const CORS_ORIGIN = (process.env.CORS_ORIGIN || "*").trim();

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

app.use(express.json({ limit: "6mb" }));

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

async function callGemini(parts) {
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
          parts: [{ text: SYSTEM_INSTRUCTION }],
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

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    service: "soldador-ia-server",
    model: GEMINI_MODEL,
    configured: Boolean(GEMINI_API_KEY),
    tokenProtected: Boolean(APP_TOKEN),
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
