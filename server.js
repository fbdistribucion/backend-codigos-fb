const express = require("express");
const cors = require("cors");
const { ImapFlow } = require("imapflow");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

const ACCOUNTS = {
  "ffbdistribuciones@gmail.com":
    process.env.GMAIL_PASS || process.env.GMAIL_APP_PASSWORD || process.env.APP_PASSWORD,
  "facundobservicios@gmail.com":
    process.env.FACUNDO_PASS || process.env.PASS_FACUNDO,
  "nahiaraservicios@gmail.com":
    process.env.NAHIARA_PASS || process.env.PASS_NAHIARA,
  "bligeguneysu0@gmail.com":
    process.env.BLIGE_PASS || process.env.PASS_BLIGE,
};

const LINK_ONLY_ACCOUNTS = new Set(["facundobservicios@gmail.com"]);

function getRawDecodedHtml(rawSource) {
  const splitIndex = rawSource.indexOf("\r\n\r\n");
  let body = splitIndex !== -1 ? rawSource.slice(splitIndex + 4) : rawSource;

  body = body
    .replace(/=\r?\n/g, "")
    .replace(/=([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

  body = body.replace(/Content-Transfer-Encoding:\s*base64\s*\r?\n\r?\n([A-Za-z0-9+/=\r\n]+)/gi, (_, b64) => {
    try {
      return Buffer.from(b64.replace(/\s+/g, ""), "base64").toString("utf8");
    } catch {
      return "";
    }
  });

  return body;
}

function decodeMimeBody(rawSource) {
  const body = getRawDecodedHtml(rawSource);
  return body
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isYearLike(value) {
  return /^(?:19\d\d|20\d\d)$/.test(value);
}

function extractVerificationCode(subject, rawSource) {
  const cleanBody = decodeMimeBody(rawSource);
  const fullText = `${subject} ${cleanBody}`;

  const exactPattern = "(?:\\d{6}|\\d{4})";
  const boundaryPattern = `(?<!\\d)${exactPattern}(?!\\d)`;

  const keywordRegex = new RegExp(
    `(?:c[oó]digo|code|verificaci[oó]n|verification|pin|otp|seguridad|security|acceso|clave|token|ingres[aá]|enter)[^\\d]{0,45}${boundaryPattern}`,
    "i"
  );
  const keywordMatches = fullText.match(new RegExp(keywordRegex.source, "gi")) || [];
  for (const chunk of keywordMatches) {
    const codeMatch = chunk.match(new RegExp(boundaryPattern));
    if (codeMatch && !isYearLike(codeMatch[0])) {
      return codeMatch[0];
    }
  }

  const subjectMatches = subject.match(new RegExp(boundaryPattern, "g")) || [];
  const validSubjectCode = subjectMatches.find((num) => !isYearLike(num));
  if (validSubjectCode) return validSubjectCode;

  const allMatches = cleanBody.match(new RegExp(boundaryPattern, "g")) || [];
  return allMatches.find((num) => !isYearLike(num)) || null;
}

function extractClaudeLoginLink(fromAddress, subject, rawSource) {
  const isClaude =
    /anthropic|claude/i.test(fromAddress) ||
    /claude|anthropic/i.test(subject);

  if (!isClaude) return null;

  const html = getRawDecodedHtml(rawSource).replace(/&amp;/gi, "&");

  const claudeLinkMatch = html.match(
    /https?:\/\/(?:[a-z0-9-]+\.)?claude\.ai\/(?:magic-link|login|api\/auth)[^\s"'<>]*/i
  );
  if (claudeLinkMatch) return claudeLinkMatch[0];

  const genericAuthMatch = html.match(
    /https?:\/\/[^\s"'<>]*(?:magic|login|verify|token=)[^\s"'<>]*/i
  );
  return genericAuthMatch ? genericAuthMatch[0] : null;
}

async function searchFolderForCode(client, folderName, cutoffTime, linkOnly) {
  let lock;
  try {
    lock = await client.getMailboxLock(folderName);
  } catch {
    return null;
  }

  try {
    const totalMessages = client.mailbox.exists;
    if (totalMessages === 0) return null;

    const startSeq = Math.max(1, totalMessages - 14);
    const messages = [];

    for await (const msg of client.fetch(`${startSeq}:*`, {
      envelope: true,
      source: true,
    })) {
      messages.push(msg);
    }

    messages.reverse();

    for (const msg of messages) {
      const msgDate = msg.envelope?.date ? new Date(msg.envelope.date).getTime() : 0;
      if (msgDate && msgDate < cutoffTime) continue;

      const subject = msg.envelope?.subject || "";
      const from = msg.envelope?.from?.[0]?.address || "Desconocido";
      const rawSource = msg.source ? msg.source.toString("utf8") : "";

      const loginLink = extractClaudeLoginLink(from, subject, rawSource);
      const code = linkOnly ? null : extractVerificationCode(subject, rawSource);

      if (linkOnly ? loginLink : (code || loginLink)) {
        return {
          code: linkOnly ? null : (code || null),
          loginLink: loginLink || null,
          subject,
          from,
          date: msgDate,
        };
      }
    }

    return null;
  } finally {
    if (lock) lock.release();
  }
}

async function checkRecentCode(email, appPassword, maxAgeMinutes = 30, linkOnly = false) {
  const client = new ImapFlow({
    host: "imap.gmail.com",
    port: 993,
    secure: true,
    auth: { user: email, pass: appPassword },
    logger: false,
  });

  await client.connect();

  try {
    const cutoffTime = Date.now() - maxAgeMinutes * 60 * 1000;
    const folders = ["[Gmail]/Todos", "[Gmail]/All Mail", "INBOX", "[Gmail]/Spam"];
    let newestMatch = null;

    for (const folder of folders) {
      const match = await searchFolderForCode(client, folder, cutoffTime, linkOnly);
      if (match && (!newestMatch || match.date > newestMatch.date)) {
        newestMatch = match;
      }
      if (newestMatch && (folder === "[Gmail]/Todos" || folder === "[Gmail]/All Mail")) {
        break;
      }
    }

    return newestMatch;
  } finally {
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

  const linkOnly = LINK_ONLY_ACCOUNTS.has(email);

  let closed = false;
  req.on("close", () => {
    closed = true;
  });

  sendEvent("status", {
    message: linkOnly
      ? `Buscando enlace de ingreso en ${email}...`
      : `Revisando bandeja de ${email}...`,
  });

  const maxAttempts = 24;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (closed) return;

    try {
      const found = await checkRecentCode(email, appPassword, 10, linkOnly);
      if (found) {
        const safeCode =
          linkOnly || !found.code || isYearLike(found.code) ? null : found.code;
        sendEvent("code", {
          code: safeCode,
          loginLink: found.loginLink,
          subject: found.subject,
          from: found.from,
        });
        return res.end();
      }
    } catch (err) {
      console.error(`Error leyendo ${email}:`, err.message);
      sendEvent("timeout", {
        message: `Error de Gmail en ${email}: ${err.message}`,
      });
      return res.end();
    }

    if (attempt < maxAttempts && !closed) {
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }

  if (!closed) {
    sendEvent("timeout", {
      message: linkOnly
        ? "No llegó ningún enlace de ingreso en los últimos 2 minutos. Intentá de nuevo."
        : "No llegó ningún código en los últimos 2 minutos. Intentá de nuevo.",
    });
    res.end();
  }
});

app.listen(PORT, () => {
  console.log(`Servidor escuchando en puerto ${PORT}`);
});
