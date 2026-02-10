import express from "express";
import http from "http";
import { WebSocketServer } from "ws";
import crypto from "crypto";
import fs from "fs";

const app = express();
app.use(express.static("public"));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });


const sessions = new Map();

/** Genera un id corto de sesión */
function newSessionId() {
  return crypto.randomBytes(3).toString("hex"); // 6 chars
}

/** Enviar JSON seguro */
function send(ws, obj) {
  if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
}

/** Bot muy simple: reglas + estado */
function createBot() {
  const state = {
    name: null,
    topic: null,
    lastUserMessage: null,
  };

  function respond(text) {
    const t = (text || "").trim();
    state.lastUserMessage = t;

    // Detección básica de nombre
    const mName = t.match(/me llamo\s+([a-záéíóúñ]+)|soy\s+([a-záéíóúñ]+)/i);
    if (mName) {
      state.name = (mName[1] || mName[2] || "").toString();
    }

    // Detección de tema
    if (/música|canción|banda|artista/i.test(t)) state.topic = "música";
    if (/película|serie|anime/i.test(t)) state.topic = "cine/series";
    if (/fútbol|deporte|basket|tenis/i.test(t)) state.topic = "deportes";
    if (/programación|código|javascript|python/i.test(t)) state.topic = "programación";

    // Reglas
    if (/hola|buenas|hey/i.test(t)) {
      return randomPick([
        "¡Buenas! ¿Cómo va tu día?",
        "Hola 🙂 ¿sobre qué te gustaría hablar?",
        "Hey, aquí ando. ¿Qué tema traes?"
      ]);
    }

    if (/quién eres|eres humano|eres un bot|eres una máquina/i.test(t)) {
      return randomPick([
        "Prefiero enfocarme en la conversación 😅 ¿qué te interesa saber?",
        "Eso es parte del juego, ¿no? Mejor dime: ¿qué te gusta hacer en tu tiempo libre?",
        "Buena pregunta. ¿Qué te haría pensar una cosa u otra?"
      ]);
    }

    if (/qué opinas|opinas de/i.test(t)) {
      return randomPick([
        "Depende del contexto. ¿Qué parte te interesa más?",
        "Tengo sentimientos encontrados; cuéntame tu postura primero.",
        "Me parece interesante, pero necesito un ejemplo concreto."
      ]);
    }

    if (/por qué/i.test(t)) {
      return randomPick([
        "Porque suele depender de objetivos y contexto. ¿Qué estás tratando de lograr?",
        "Hay varias razones posibles. ¿Qué opción te suena más plausible?",
        "Puede ser por experiencia previa… ¿te ha pasado antes?"
      ]);
    }

    if (/cuéntame un chiste|chiste/i.test(t)) {
      return "¿Qué hace una computadora cuando tiene hambre? Se come un byte 😄";
    }

    if (state.topic) {
      if (state.topic === "programación") {
        return randomPick([
          "En programación me gusta cuando algo se explica con ejemplos. ¿Estás aprendiendo algo en particular?",
          "JS tiene sus rarezas, pero es muy práctico. ¿Qué estás construyendo?",
          "¿Eres más de backend o frontend?"
        ]);
      }
      if (state.topic === "música") {
        return randomPick([
          "¿Qué tipo de música escuchas últimamente?",
          "Si tuvieras que elegir un álbum para repetir, ¿cuál sería?",
          "¿Eres más de conciertos o de escuchar en casa?"
        ]);
      }
      if (state.topic === "cine/series") {
        return randomPick([
          "¿Prefieres series cortas o de muchas temporadas?",
          "¿Qué te engancha más: trama o personajes?",
          "Dime una serie que te haya sorprendido y por qué."
        ]);
      }
      if (state.topic === "deportes") {
        return randomPick([
          "¿Practicas algún deporte o solo lo sigues?",
          "¿Te gusta más el juego táctico o el espectáculo?",
          "¿Qué equipo o atleta sigues?"
        ]);
      }
    }

    if (state.name && Math.random() < 0.35) {
      return `Interesante, ${capitalize(state.name)}. ¿Puedes contarme un poco más?`;
    }

    return randomPick([
      "Entiendo. ¿Qué te llevó a pensar eso?",
      "Suena razonable. ¿Tienes un ejemplo?",
      "Ok, ¿y cómo te hace sentir eso?",
      "Me interesa tu punto. ¿Qué pasó después?"
    ]);
  }

  return { respond };
}

function randomPick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}
function capitalize(s) {
  if (!s) return s;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function ensureSession(sessionId) {
  if (!sessions.has(sessionId)) {
    const botSide = Math.random() < 0.5 ? "A" : "B";
    sessions.set(sessionId, {
      id: sessionId,
      judge: null,
      participantA: null,
      participantB: null,
      botSide,
      bot: createBot(),
      transcript: [],
      startedAt: new Date().toISOString(),
      finishedAt: null,
      verdict: null
    });
  }
  return sessions.get(sessionId);
}

function addTranscript(sess, from, to, text) {
  sess.transcript.push({
    ts: new Date().toISOString(),
    from,
    to,
    text
  });
}

/**
 * Mensajes esperados:
 * { type: "join", role: "judge"|"participant", side?: "A"|"B", sessionId }
 * { type: "msg", side: "A"|"B", text }   (solo juez envía a A o B)
 * { type: "reply", text }               (participante humano responde)
 * { type: "verdict", guessBot: "A"|"B" }
 */
wss.on("connection", (ws) => {
  ws.on("message", async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === "join") {
      const sessionId = msg.sessionId || newSessionId();
      const sess = ensureSession(sessionId);

      ws._sessionId = sessionId;
      ws._role = msg.role;

      if (msg.role === "judge") {
        // Solo 1 juez por sesión
        sess.judge = ws;
        send(ws, { type: "joined", sessionId, role: "judge", botSide: sess.botSide });
        send(ws, { type: "info", text: `Sesión ${sessionId} creada. Bot es ${sess.botSide} (solo tú lo sabes para pruebas; en examen real quítalo).` });

        // Notifica si ya hay participantes conectados
        send(ws, { type: "status", A: !!sess.participantA, B: !!sess.participantB });
        return;
      }

      if (msg.role === "participant") {
        const side = msg.side; // A o B
        if (!side || (side !== "A" && side !== "B")) {
          send(ws, { type: "error", text: "Participante necesita side A o B." });
          ws.close();
          return;
        }

        ws._side = side;
        if (side === "A") sess.participantA = ws;
        if (side === "B") sess.participantB = ws;

        send(ws, { type: "joined", sessionId, role: "participant", side });
        // Notifica al juez
        if (sess.judge) send(sess.judge, { type: "status", A: !!sess.participantA, B: !!sess.participantB });

        return;
      }
    }

    // Juez envía mensaje a A o B
    if (msg.type === "msg" && ws._role === "judge") {
      const sess = sessions.get(ws._sessionId);
      if (!sess) return;

      const side = msg.side;
      const text = (msg.text || "").toString();

      addTranscript(sess, "judge", side, text);

      // Enviar al humano si ese lado es humano
      const isBot = side === sess.botSide;

      if (isBot) {
        // Simula delay humano
        const delayMs = 800 + Math.floor(Math.random() * 1200);
        setTimeout(() => {
          const botText = sess.bot.respond(text);
          addTranscript(sess, `bot(${side})`, "judge", botText);
          send(sess.judge, { type: "incoming", side, text: botText });
        }, delayMs);
      } else {
        const target = side === "A" ? sess.participantA : sess.participantB;
        if (!target) {
          send(sess.judge, { type: "error", text: `Participante ${side} no conectado.` });
          return;
        }
        send(target, { type: "incoming", from: "judge", text });
      }

      return;
    }

    // Participante humano responde (al juez)
    if (msg.type === "reply" && ws._role === "participant") {
      const sess = sessions.get(ws._sessionId);
      if (!sess || !sess.judge) return;

      const side = ws._side;
      const text = (msg.text || "").toString();

      addTranscript(sess, `human(${side})`, "judge", text);
      send(sess.judge, { type: "incoming", side, text });

      return;
    }

    // Veredicto del juez
    if (msg.type === "verdict" && ws._role === "judge") {
      const sess = sessions.get(ws._sessionId);
      if (!sess) return;
      const guessBot = msg.guessBot;

      sess.finishedAt = new Date().toISOString();
      sess.verdict = {
        guessBot,
        actualBot: sess.botSide,
        correct: guessBot === sess.botSide
      };

    }
  });

  ws.on("close", () => {
    // No hacemos cleanup agresivo para poder revisar transcript si alguien se desconecta.
  });
});

server.listen(3000, () => {
  console.log("Servidor listo en http://localhost:3000");
  console.log("Juez:        http://localhost:3000/judge.html");
  console.log("Participante: http://localhost:3000/participant.html");
});
