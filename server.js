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

function decodeMimeBody(rawSource) {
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

  return body
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractVerificationCode(subject, rawSource) {
  const cleanBody = decodeMimeBody(rawSource);
  const fullText = `${subject} ${cleanBody}`;

  const keywordRegex =
    /(?:c[oó]digo|code|verificaci[oó]n|verification|pin|otp|seguridad|security|acceso|clave|token|ingres[aá]|enter)[^\d]{0,45}\b(\d{4,6})\b/i;
  const keywordMatch = fullText.match(keywordRegex);
  if (keywordMatch) return keywordMatch[1];

  const subjectMatch = subject.match(/\b(\d{4,6})\b/);
  if (subjectMatch) return subjectMatch[1];

  const allMatches = cleanBody.match(/\b\d{4,6}\b/g) || [];
  const validCode = allMatches.find((num) => !/^202[0-9]$/.test(num));
  return validCode || null;
}

async function searchFolderForCode(client, folderName, cutoffTime) {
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
      if (msg
