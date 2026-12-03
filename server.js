const express = require("express");
const cors = require("cors");
const { ImapFlow } = require("imapflow");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

const ACCOUNTS = {
  "ffbdistribuciones@gmail.com": process.env.GMAIL_APP_PASSWORD || process.env.APP_PASSWORD,
  "facundobservicios@gmail.com": process.env.PASS_FACUNDO,
  "nahiaraservicios@gmail.com": process.env.PASS_NAHIARA,
  "bligeguneysu0@gmail.com": process.env.PASS_BLIGE,
};

function extractVerificationCode(subject, body) {
  const cleanBody = body.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  const fullText = `${subject} ${cleanBody}`;

  // 1. Prioridad alta: número de 4 a 6 dígitos junto a palabras clave de verificación
  const keywordRegex =
    /(?:c[oó]digo|code|verificaci[oó]n|verification|pin|otp|seguridad|security|acceso|clave|token)[^\d]{0,35}\b(\d{4,6})\b/i;
  const keywordMatch = fullText.match(keywordRegex);
  if (keywordMatch) return keywordMatch[1];

  // 2. Prioridad media: código de 4 a 6 dígitos en el asunto
  const subjectMatch = subject.match(/\b(\d{4,6})\b/);
  if (subjectMatch) return subjectMatch[1];

  // 3. Respaldo: primer número de 4 a 6 dígitos en el cuerpo (ignorando años 2020-2029)
  const allMatches = cleanBody.match(/\b\d{4,6}\b/g) || [];
  const validCode = allMatches.find((num) => !/^202[0-9]$/.test(num));
  return validCode || null;
}

async function checkRecentCode(email, appPassword, maxAgeMinutes = 10) {
  const client = new ImapFlow({
    host: "imap.gmail.com",
    port: 993,
    secure: true,
    auth: { user: email, pass: appPassword },
    logger: false,
  });

  await client.connect();
  const lock = await client.getMailboxLock("INBOX");

  try {
    const totalMessages = client.mailbox.exists;
    if (totalMessages === 0) return null;

    const startSeq = Math.max(1, totalMessages - 4);
    const messages = [];

    for await (const msg of client.fetch(`${startSeq}:*`, {
      envelope: true,
      source: true,
    })) {
      messages.push(msg);
    }

    messages.reverse();
    const cutoffTime = Date.now() - maxAgeMinutes * 60 * 1000;

    for (const msg of messages) {
      const msgDate = msg.envelope?.date ? new Date(msg.envelope.date).getTime() : 0;
      if (msgDate && msgDate < cutoffTime) continue;

      const subject = msg.envelope?.subject || "";
      const rawBody = msg.source ? msg.source.toString("utf8") : "";
      const code = extractVerificationCode(subject, rawBody);

      if (code) {
        return {
          code,
          subject,
          from: msg.envelope?.from?.[0]?.address || "Desconocido",
        };
      }
    }

    return null;
  } finally {
    lock.release();
    await client.logout();
  }
}

app.get("/", (req, res) => {
  res.send("Backend FB Distribucion activo");
});

app.get("/api/watch-code", async (req, res) => {
  const email = String(req.query?.email || "").trim().toLowerCase();

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  const sendEvent = (event, data) => {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  if (!email || !ACCOUNTS.hasOwnProperty(email)) {
    sendEvent("timeout", {
      message: "Este correo no está habilitado en el sistema.",
    });
    return res.end();
  }

  const appPassword = ACCOUNTS[email];
  if (!appPassword) {
    sendEvent("timeout", {
      message: `Falta configurar la contraseña de ${email} en Render.`,
    });
    return res.end();
  }

  let closed = false;
  req.on("close", () => {
    closed = true;
  });

  sendEvent("status", {
    message: `Revisando bandeja de ${email}...`,
  });

  const maxAttempts = 24;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (closed) return;

    try {
      const found = await checkRecentCode(email, appPassword, 10);
      if (found) {
        sendEvent("code", {
          code: found.code,
          subject: found.subject,
          from: found.from,
        });
        return res.end();
      }
    } catch (err) {
      console.error(`Error leyendo ${email}:`, err.message);
      sendEvent("timeout", {
        message: "Error al conectar con Gmail. Revisá IMAP y la contraseña en Render.",
      });
      return res.end();
    }

    if (attempt < maxAttempts && !closed) {
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }

  if (!closed) {
    sendEvent("timeout", {
      message: "No llegó ningún código en los últimos 2 minutos. Intentá de nuevo.",
    });
    res.end();
  }
});

app.listen(PORT, () => {
  console.log(`Servidor escuchando en puerto ${PORT}`);
});
