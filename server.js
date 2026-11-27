const express = require("express");
const cors = require("cors");
const { ImapFlow } = require("imapflow");
const { simpleParser } = require("mailparser");

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 3000;

const IMAP_CONFIG = {
  host: "imap.gmail.com",
  port: 993,
  secure: true,
  auth: {
    user: process.env.GMAIL_USER || "ffbdistribuciones@gmail.com",
    pass: process.env.GMAIL_APP_PASSWORD
  },
  logger: false
};

function extraerCodigo6Digitos(texto) {
  if (!texto) return null;

  const conContexto = texto.match(
    /(?:c[oó]digo|code|verificaci[oó]n|verification|login|acceso)[^0-9\n]{0,35}\b(\d{6})\b/i
  );
  if (conContexto && conContexto[1]) {
    return conContexto[1];
  }

  const candidatos = [...texto.matchAll(/(?<![\d.-])(\d{6})(?![\d.-])/g)].map(
    (m) => m[1]
  );

  for (const codigo of candidatos) {
    if (/^(19|20)\d{4}$/.test(codigo)) continue;
    return codigo;
  }

  return null;
}

async function buscarCodigoReciente(correoIngresado, desdeHora) {
  const client = new ImapFlow(IMAP_CONFIG);
  await client.connect();

  const lock = await client.getMailboxLock("INBOX");
  try {
    const estado = await client.status("INBOX", { messages: true });
    const total = estado.messages || 0;
    if (total === 0) return null;

    const inicio = Math.max(1, total - 15);
    const filtroCorreo = (correoIngresado || "").trim().toLowerCase();
    const encontrados = [];

    for await (const msg of client.fetch(`${inicio}:*`, {
      envelope: true,
      source: true
    })) {
      const fechaMsg = msg.envelope?.date ? new Date(msg.envelope.date).getTime() : 0;
      if (desdeHora && fechaMsg < desdeHora - 20000) {
        continue;
      }

      const parsed = await simpleParser(msg.source);
      const asunto = parsed.subject || "";
      const textoPlano = parsed.text || "";
      const textoHtml = (parsed.html || "").replace(/<[^>]+>/g, " ");
      const de = parsed.from?.text || "";
      const para = parsed.to?.text || "";

      const todoElTexto = `${de} ${para} ${asunto} ${textoPlano} ${textoHtml}`.toLowerCase();
      const coincideUsuario = filtroCorreo ? todoElTexto.includes(filtroCorreo) : true;
      const codigo = extraerCodigo6Digitos(`${asunto}\n${textoPlano}\n${textoHtml}`);

      if (codigo) {
        encontrados.push({
          codigo,
          asunto,
          fechaMsg,
          coincideUsuario
        });
      }
    }

    encontrados.sort((a, b) => {
      if (a.coincideUsuario !== b.coincideUsuario) {
        return a.coincideUsuario ? -1 : 1;
      }
      return b.fechaMsg - a.fechaMsg;
    });

    return encontrados[0] || null;
  } finally {
    lock.release();
    await client.logout();
  }
}

app.get("/api/watch-code", async (req, res) => {
  const email = (req.query.email || "").trim().toLowerCase();

  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  const enviarEvento = (evento, datos) => {
    res.write(`event: ${evento}\n`);
    res.write(`data: ${JSON.stringify(datos)}\n\n`);
  };

  const inicioEspera = Date.now();
  const tiempoMaximo = 2 * 60 * 1000;
  let cerrado = false;

  req.on("close", () => {
    cerrado = true;
  });

  enviarEvento("status", {
    message: "Revisando ffbdistribuciones@gmail.com... Solicitá el código ahora."
  });

  const intervalo = setInterval(async () => {
    if (cerrado) {
      clearInterval(intervalo);
      return;
    }

    if (Date.now() - inicioEspera > tiempoMaximo) {
      clearInterval(intervalo);
      enviarEvento("timeout", {
        message: "Se terminó el tiempo de espera. Volvé a tocar el botón para intentar de nuevo."
      });
      res.end();
      return;
    }

    try {
      const resultado = await buscarCodigoReciente(email, inicioEspera);
      if (resultado && !cerrado) {
        clearInterval(intervalo);
        enviarEvento("code", {
          code: resultado.codigo,
          subject: resultado.asunto
        });
        res.end();
      }
    } catch (error) {
      if (!cerrado) {
        enviarEvento("error", {
          message: "Error al revisar Gmail: " + error.message
        });
      }
    }
  }, 3000);
});

app.get("/", (req, res) => {
  res.send("Backend activo");
});

app.listen(PORT, () => {
  console.log(`Servidor corriendo en puerto ${PORT}`);
});
