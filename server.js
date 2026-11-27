const express = require("express");
const cors = require("cors");
const nodemailer = require("nodemailer");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

const GMAIL_USER = process.env.GMAIL_USER || "ffbdistribuciones@gmail.com";
const GMAIL_PASS = process.env.GMAIL_APP_PASSWORD || process.env.APP_PASSWORD;

const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: GMAIL_USER,
    pass: GMAIL_PASS,
  },
});

app.get("/", (req, res) => {
  res.send("Backend FB Distribucion activo");
});

app.post("/api/send-code", async (req, res) => {
  const email = String(req.body?.email || "").trim();

  if (!email || !email.includes("@")) {
    return res.status(400).json({ error: "Ingresá un correo válido." });
  }

  if (!GMAIL_PASS) {
    return res.status(500).json({
      error: "Falta configurar GMAIL_APP_PASSWORD en Render.",
    });
  }

  const code = String(Math.floor(100000 + Math.random() * 900000));

  try {
    await transporter.sendMail({
      from: `"FB DISTRIBUCION" <${GMAIL_USER}>`,
      to: email,
      subject: `Tu código de verificación: ${code}`,
      text: `Hola,\n\nTu código de verificación de 6 dígitos es: ${code}\n\nSi no lo solicitaste, ignorá este mensaje.`,
    });

    return res.json({
      ok: true,
      message: `Enviamos un código de 6 dígitos a ${email}.`,
      code,
    });
  } catch (err) {
    console.error("Error enviando correo:", err);
    return res.status(500).json({
      error: "No se pudo enviar el correo. Revisá la Contraseña de Aplicación en Render.",
    });
  }
});

app.listen(PORT, () => {
  console.log(`Servidor escuchando en puerto ${PORT}`);
});
