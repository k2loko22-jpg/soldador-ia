# Soldador IA — Servidor HTTPS (Node.js + Gemini)

Backend pronto para deploy na nuvem (**Render**, **Railway** ou **Google Cloud Run**). A chave `GEMINI_API_KEY` fica **somente** no servidor — nunca dentro do aplicativo Android.

## 1. Gerar sua chave gratuita do Gemini
1. Acesse [Google AI Studio](https://aistudio.google.com/apikey).
2. Clique em **Create API key** e copie a chave gerada.

## 2. Publicar grátis no Render (mais simples)
1. Suba esta pasta (`SoldadorIA`) para um repositório no GitHub (o `.gitignore` já protege `keystore.properties`, `*.jks` e `.env`).
2. Acesse [render.com](https://render.com) → **New + → Blueprint** (ou **Web Service** apontando `Root Directory` para `server`).
3. Em **Environment Variables**, preencha:
   - `GEMINI_API_KEY`: sua chave do Google AI Studio
   - `GEMINI_MODEL`: `gemini-3.8-flash` (padrão)
   - `APP_TOKEN` *(opcional)*: uma senha aleatória para restringir chamadas ao seu app
4. Finalize o deploy e copie a URL HTTPS gerada (ex.: `https://soldador-ia-server.onrender.com`).
5. Teste abrindo no navegador: `https://SUA-URL/health` → deve responder `"status": "ok"` e `"configured": true`.

## 3. Publicar no Google Cloud Run (usando Dockerfile)
```bash
gcloud run deploy soldador-ia-server \
  --source ./server \
  --region southamerica-east1 \
  --allow-unauthenticated \
  --set-env-vars GEMINI_MODEL=gemini-3.8-flash \
  --set-env-vars GEMINI_API_KEY=SUA_CHAVE
```

## 4. Conectar ao aplicativo Android
Você tem duas formas:
- **Sem recompilar (teste rápido no celular):** abra o app **Soldador IA**, toque no badge **`CONFIG. IA`** (ou **`IA ONLINE`**) no topo direito, cole sua URL `https://...` (e `APP_TOKEN`, se definiu) e toque em **Testar e salvar**.
- **Padrão embutido no APK/AAB (para Play Store):** crie o arquivo `ai.properties` na raiz do projeto (ignorado pelo Git):
  ```properties
  AI_SERVER_URL=https://soldador-ia-server.onrender.com
  AI_APP_TOKEN=
  ```
  e gere novamente `:app:assembleRelease :app:bundleRelease`.

## Endpoints disponíveis
- `GET /health` — verifica se o servidor e a chave estão configurados.
- `POST /api/chat` — `{ "question": "...", "context": "..." }` → `{ "answer": "...", "model": "..." }`.
- `POST /api/analyze-weld` — `{ "imageBase64": "...", "mimeType": "image/jpeg", "notes": "..." }` → `{ "analysis": "...", "model": "..." }`.

## Rodar localmente (opcional, requer Node.js 20+)
```bash
cd server
cp .env.example .env
# preencha GEMINI_API_KEY no .env
npm install
npm start
```

> **Segurança para escala pública:** para publicação com muitos usuários na Play Store, recomenda-se adicionar autenticação por usuário (ex.: Firebase Authentication) e proteção contra abuso (ex.: Play Integrity API) no servidor.
