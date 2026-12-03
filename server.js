const express = require("express");
const cors = require("cors");
const { ImapFlow } = require("imapflow");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

const ACCOUNTS = {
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
  if (keywordMatch) {
    return keywordMatch[1];
  }

  // 2. Prioridad media: código de 4 a 6 dígitos en el asunto
  const subjectMatch = subject.match(/\b(\d{4,6})\b/);
  if (subjectMatch) {
    return subjectMatch[1];
  }

  // 3. Respaldo: primer número de 4 a 6 dígitos en el cuerpo (ignorando años 2020-2029)
  const allMatches = cleanBody.match(/\b\d{4,6}\b/g) || [];
  const validCode = allMatches.find((num) => !/^202[0-9]$/.test(num));
  return validCode || null;
}

async function getLatestCodeFromGmail(email, appPassword) {
  const client = new ImapFlow({
    host: "imap.gmail.com",
    port: 993,
    secure: true,
    auth: {
      user: email,
      pass: appPassword,
    },
    logger: false,
  });

  await client.connect();
  const lock = await client.getMailboxLock("INBOX");

  try {
    const totalMessages = client.mailbox.exists;
    if (totalMessages === 0) return null;

    // Revisa los últimos 6 correos, del más reciente al más antiguo
    const startSeq = Math.max(1, totalMessages - 5);
    const messages = [];

    for await (const msg of client.fetch(`${startSeq}:*`, {
      envelope: true,
      source: true,
    })) {
      messages.push(msg);
    }

    messages.reverse();

    for (const msg of messages) {
      const subject = msg.envelope?.subject || "";
      const rawBody = msg.source ? msg.source.toString("utf8") : "";
      const code = extractVerificationCode(subject, rawBody);

      if (code) {
        return {
          code,
          subject,
          from: msg.envelope?.from?.[0]?.address || "Desconocido",
          date: msg.envelope?.date,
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

app.post("/api/get-code", async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();

  if (!email || !ACCOUNTS.hasOwnProperty(email)) {
    return res.status(400).json({
      error: "Correo no registrado en el sistema.",
    });
  }

  const appPassword = ACCOUNTS[email];
  if (!appPassword) {
    return res.status(500).json({
      error: `Falta configurar la Contraseña de Aplicación para ${email} en Render.`,
    });
  }

  try {
    const result = await getLatestCodeFromGmail(email, appPassword);

    if (!result) {
      return res.status(404).json({
        ok: false,
        message: "No se encontraron códigos recientes de 4 a 6 dígitos.",
      });
    }

    return res.json({
      ok: true,
      email,
      code: result.code,
      subject: result.subject,
      from: result.from,
      date: result.date,
    });
  } catch (err) {
    console.error(`Error leyendo ${email}:`, err.message);
    return res.status(500).json({
      error: "No se pudo leer el correo. Revisá IMAP y la Contraseña de Aplicación en Render.",
    });
  }
});

app.listen(PORT, () => {
  console.log(`Servidor escuchando en puerto ${PORT}`);
});
