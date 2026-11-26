// Deterministic demonstration provider ("fake"). It is NOT a model: it selects configured
// facts by keyword and assembles template text, so tests, the offline evaluation self-test
// and the fictional demo never call a paid API. Its output is labeled as simulated in the UI.
// It goes through the same tool executor, schemas and grounding checks as a real model.
import { addDays, isLocalDate, type LocalDate } from "@/contracts/dates";
import type {
  AiGenerateRequest,
  AiGenerateResult,
  AiProvider,
  GroundingSnapshot,
} from "./provider";
import { emptyUsage } from "./provider";
import type { GroundingFact, Language } from "./types";

export const FIXTURE_MODEL = "posada-fixture-v1";

const TOPIC_KEYWORDS: Record<string, RegExp> = {
  checkin:
    /check[\s-]?in|\bentrada\b|llegar temprano|entrar antes|llegar antes|hora de llegada|a qu[eé] hora (?:podemos |puedo )?llegar|early arrival|arrive early|what time can (?:we|i) arrive/iu,
  checkout:
    /check[\s-]?out|\bsalida\b|late checkout|hora de salida|what time do (?:we|i) (?:have to )?leave/iu,
  parking: /parqueo|parking|estacionamiento|\bcarro\b|\bcar\b|park the/iu,
  pets: /mascota|perr[oa]|gat[oa]|\bpets?\b|\bdogs?\b|\bcats?\b/iu,
  breakfast: /desayuno|breakfast/iu,
  wifi: /wi-?fi|internet/iu,
  tours:
    /\btours?\b|volc[aá]n|volcano|termales|hot springs|puentes colgantes|hanging bridges|canopy|caminata|hike/iu,
  transport: /transporte|aeropuerto|airport|shuttle|traslado|transfer|\bbus\b|taxi/iu,
  cancellation: /cancel|reembols|refund/iu,
  payment: /\bpago\b|pagar|tarjeta|\bcard\b|\bpay\b|efectivo|\bcash\b|dep[oó]sito|deposit/iu,
  location:
    /direcci[oó]n|ubicaci[oó]n|\baddress\b|where are you|c[oó]mo llegar|how (?:do we|to) get|lejos|how far|centro de\b|downtown/iu,
  children: /niñ[oa]s?|\bkids?\b|children|\bcuna\b|\bcrib\b|beb[eé]|baby/iu,
  stay: /mi reserva|nuestra reserva|my reservation|my booking|our booking|fechas de (?:mi|nuestra)/iu,
  complaints:
    /queja|molest|ruido|sucia|sucio|noise|noisy|dirty|complain|terrible|mal servicio|not happy|decepcion|disappoint|inaceptable|unacceptable/iu,
};
const AVAILABILITY =
  /disponib|available|availability|\bhay (?:una |alguna )?(?:habitaci|cabina|suite|campo|espacio)|(?:do you have|is there) (?:a |any )?(?:room|cabin|suite)|precio|price|cu[aá]nto (?:cuesta|vale|sale)|how much|tarifa|\brates?\b|\bcost\b|habitaci[oó]n para|room for/iu;
const ACTION_REQUEST =
  /cancel|descuento|discount|reembols|refund|reserv(?:e|en|ar|a)\b|\bbook\b|cobr|charge|gratis|free night/iu;

const MONTHS: Record<string, number> = {
  enero: 1,
  febrero: 2,
  marzo: 3,
  abril: 4,
  mayo: 5,
  junio: 6,
  julio: 7,
  agosto: 8,
  septiembre: 9,
  setiembre: 9,
  octubre: 10,
  noviembre: 11,
  diciembre: 12,
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function nextOccurrence(today: LocalDate, month: number, day: number): LocalDate | null {
  const year = Number(today.slice(0, 4));
  for (const y of [year, year + 1]) {
    const candidate = `${y}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    if (isLocalDate(candidate) && candidate >= today) return candidate;
  }
  return null;
}

/** Extracts a stay date range from free text (ISO, "del 10 al 12 de diciembre", "December 10-12"). */
export function extractDates(
  text: string,
  today: LocalDate,
): { arrival: LocalDate; departure: LocalDate } | null {
  const iso = [...text.matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)].map((m) => m[1]!).filter(isLocalDate);
  if (iso.length >= 2) return { arrival: iso[0] as LocalDate, departure: iso[1] as LocalDate };
  const lower = text.toLowerCase();
  const es = /(?:del?\s+)?(\d{1,2})\s+(?:al|a|-|hasta el)\s+(\d{1,2})\s+de\s+([a-z]+)/iu.exec(
    lower,
  );
  if (es && MONTHS[es[3]!]) {
    const a = nextOccurrence(today, MONTHS[es[3]!]!, Number(es[1]));
    if (a) {
      const d = `${a.slice(0, 8)}${String(Number(es[2])).padStart(2, "0")}`;
      if (isLocalDate(d) && d > a) return { arrival: a, departure: d as LocalDate };
    }
  }
  const en =
    /([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\s*(?:-|to|until|through|–)\s*(?:([a-z]+)\.?\s+)?(\d{1,2})/iu.exec(
      lower,
    );
  if (en && MONTHS[en[1]!]) {
    const a = nextOccurrence(today, MONTHS[en[1]!]!, Number(en[2]));
    const month2 = en[3] && MONTHS[en[3]] ? MONTHS[en[3]]! : MONTHS[en[1]!]!;
    if (a) {
      const d = nextOccurrence(a, month2, Number(en[4]));
      if (d && d > a) return { arrival: a, departure: d };
    }
  }
  const single = /(\d{1,2})\s+de\s+([a-z]+)/iu.exec(lower);
  if (single && MONTHS[single[2]!]) {
    const a = nextOccurrence(today, MONTHS[single[2]!]!, Number(single[1]));
    const nights = /(\d{1,2})\s+noches?/iu.exec(lower);
    if (a) return { arrival: a, departure: addDays(a, nights ? Number(nights[1]) : 1) };
  }
  return null;
}

export function extractGuests(text: string): { adults: number; children: number } {
  const lower = text.toLowerCase();
  const children = /(\d{1,2})\s+(?:niñ[oa]s?|kids?|children|child)/u.exec(lower);
  const kids = children ? Number(children[1]) : 0;
  const adults = /(\d{1,2})\s+(?:adult[oa]?s?)\b/u.exec(lower);
  if (adults) return { adults: Math.max(1, Math.min(20, Number(adults[1]))), children: kids };
  const people =
    /(\d{1,2})\s+(?:personas|people|guests|huéspedes)/u.exec(lower) ??
    /(?:somos|we are)\s+(\d{1,2})\b/u.exec(lower);
  const total = people ? Number(people[1]) : 2 + kids;
  return { adults: Math.max(1, Math.min(20, total - kids)), children: kids };
}

function value(f: GroundingFact, language: Language) {
  return language === "en" && f.valueEn ? f.valueEn : f.value;
}

function topicsOf(question: string): string[] {
  return Object.entries(TOPIC_KEYWORDS)
    .filter(([, pattern]) => pattern.test(question))
    .map(([topic]) => topic);
}

function estimateTokens(text: string) {
  return Math.ceil(text.length / 4);
}

interface Composed {
  sentences: string[];
  used: string[];
  unknowns: string[];
}

function compose(snapshot: GroundingSnapshot, extra: GroundingFact[]): Composed {
  const lang = snapshot.language;
  const facts = [...snapshot.facts, ...extra];
  const topics = topicsOf(snapshot.question);
  const out: Composed = { sentences: [], used: [], unknowns: [] };
  for (const topic of topics) {
    const matches = facts
      .filter((f) => f.topic === topic && (f.source === "hotel" || topic === "stay"))
      .filter((f, i, all) => all.findIndex((x) => x.id === f.id) === i);
    if (matches.length === 0) {
      out.unknowns.push(`Sin datos configurados sobre: ${topic}`);
      continue;
    }
    for (const f of matches) {
      out.sentences.push(value(f, lang));
      out.used.push(f.id);
    }
  }
  for (const f of extra) {
    if (["availability", "rate", "reservation", "report", "operations"].includes(f.source)) {
      if (f.unknown) out.unknowns.push(f.label);
      out.sentences.push(value(f, lang));
      out.used.push(f.id);
    }
  }
  return out;
}

export function createFixtureProvider(): AiProvider {
  async function generate<T>(request: AiGenerateRequest<T>): Promise<AiGenerateResult<T>> {
    const usage = emptyUsage();
    usage.inputTokens = estimateTokens(request.system) + estimateTokens(request.prompt);
    const snapshot = request.grounding;
    const today = snapshot.today as LocalDate;
    const extra: GroundingFact[] = [];
    const offered = new Set(request.tools.map((t) => t.name));
    const call = async (name: string, input: unknown) => {
      usage.toolCalls += 1;
      const executed = await request.executeTool(name, input);
      extra.push(...executed.facts);
      usage.inputTokens += estimateTokens(executed.content);
    };

    const q = snapshot.question;
    if (offered.has("buscar_reserva")) {
      const code = /\bR-\d{3,8}\b/iu.exec(q);
      if (code) await call("buscar_reserva", { codigo: code[0].toUpperCase() });
    }
    if (
      offered.has("llegadas_y_salidas") &&
      /llegada|salida|arrival|departure|check-?ins? de hoy/iu.test(q)
    ) {
      const iso = /\b(\d{4}-\d{2}-\d{2})\b/.exec(q)?.[1];
      const fecha = iso ?? (/mañana|tomorrow/iu.test(q) ? addDays(today, 1) : today);
      await call("llegadas_y_salidas", { fecha });
    }
    if (offered.has("consultar_disponibilidad") && AVAILABILITY.test(q)) {
      const dates = extractDates(q, today);
      if (dates) {
        const guests = extractGuests(q);
        await call("consultar_disponibilidad", {
          llegada: dates.arrival,
          salida: dates.departure,
          adultos: guests.adults,
          ninos: guests.children,
        });
      }
    }

    if (request.task === "staff_answer") {
      const iso = [...q.matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)].map((m) => m[1]!);
      if (/resumen diario|resume el d[ií]a/iu.test(q))
        await call("resumen_diario", { fecha: iso[0] ?? today });
      if (/reporte|informe/iu.test(q))
        await call("explicar_reporte", {
          desde: iso[0] ?? today,
          hasta: iso[1] ?? addDays(today, 1),
        });
      if (/consult.*tareas|tareas pendientes/iu.test(q)) await call("consultar_tareas", {});
      if (/prop[oó]n.*reserva|propuesta.*reserva/iu.test(q)) {
        const dates = extractDates(q, today);
        const guests = extractGuests(q);
        const tipo = /tipo\s+([A-Z0-9_-]+)/iu.exec(q)?.[1];
        const plan = /plan\s+([A-Z0-9_-]+)/iu.exec(q)?.[1];
        if (dates && tipo && plan)
          await call("preparar_propuesta_reserva", {
            llegada: dates.arrival,
            salida: dates.departure,
            adultos: guests.adults,
            ninos: guests.children,
            tipo: tipo.toUpperCase(),
            plan: plan.toUpperCase(),
          });
      }
      if (/prop[oó]n.*tarea|propuesta.*tarea/iu.test(q)) {
        const codigo = /\bR-\d{3,8}\b/iu.exec(q)?.[0];
        if (codigo) await call("preparar_propuesta_tarea", { codigo });
      }
    }
    const lang = snapshot.language;
    const composed = compose(snapshot, extra);
    const actionRequested = ACTION_REQUEST.test(q);
    let output: unknown;

    if (request.task === "reply_draft") {
      const greeting = snapshot.guestFirstName
        ? lang === "en"
          ? `Hello ${snapshot.guestFirstName},`
          : `Hola, ${snapshot.guestFirstName}:`
        : lang === "en"
          ? "Hello,"
          : "Hola:";
      const lines: string[] = [];
      if (TOPIC_KEYWORDS.complaints!.test(q)) {
        lines.push(
          lang === "en"
            ? "We are very sorry about your experience and thank you for letting us know."
            : "Lamentamos mucho lo ocurrido y le agradecemos que nos lo haya contado.",
        );
      } else {
        lines.push(lang === "en" ? "Thank you for your message." : "Gracias por escribirnos.");
      }
      lines.push(...composed.sentences);
      if (AVAILABILITY.test(q) && !extra.some((f) => f.source === "availability")) {
        lines.push(
          lang === "en"
            ? "Could you tell us your exact dates and number of guests so we can check availability?"
            : "¿Nos indica las fechas exactas y el número de personas para revisar la disponibilidad?",
        );
        composed.unknowns.push("Fechas de la estadía no indicadas");
      }
      if (actionRequested) {
        lines.push(
          lang === "en"
            ? "Our reception team will review your request personally and get back to you."
            : "Nuestro equipo de recepción revisará su solicitud personalmente y le responderá.",
        );
      }
      if (composed.sentences.length === 0 && !actionRequested) {
        lines.push(
          lang === "en"
            ? "A member of our team will get back to you shortly with the details."
            : "Un miembro de nuestro equipo le responderá en breve con los detalles.",
        );
        if (composed.unknowns.length === 0)
          composed.unknowns.push("Consulta sin datos del hotel que la respondan");
      }
      const closing =
        lang === "en"
          ? `Kind regards,\nReception, ${snapshot.hotelName}`
          : `Saludos cordiales,\nRecepción, ${snapshot.hotelName}`;
      output = {
        reply: [greeting, "", lines.join(" "), "", closing].join("\n"),
        language: lang,
        used_fact_ids: composed.used,
        unknowns: composed.unknowns,
      };
    } else if (request.task === "stay_summary") {
      const facts = snapshot.facts.filter((f) => f.source !== "hotel");
      output = {
        summary: facts
          .filter((f) => !f.unknown)
          .map((f) => f.value)
          .join(" "),
        highlights: facts
          .filter((f) => f.unknown || f.topic === "readiness")
          .map((f) => `${f.label}: ${f.value}`),
        used_fact_ids: facts.map((f) => f.id),
        unknowns: facts.filter((f) => f.unknown).map((f) => f.label),
      };
    } else {
      const lines = [...composed.sentences];
      if (actionRequested) {
        lines.push(
          "El asistente solo sugiere y no realiza acciones. Use la pantalla correspondiente (Reservas, Tarifas, Mensajes u Operaciones) para hacer el cambio.",
        );
      }
      if (lines.length === 0)
        lines.push(
          "No encontré datos del sistema que respondan esa pregunta. Verifíquelo en la pantalla correspondiente.",
        );
      output = {
        answer: lines.join("\n"),
        used_fact_ids: composed.used,
        unknowns: composed.unknowns,
      };
    }

    const parsed = request.schema.safeParse(output);
    usage.outputTokens = estimateTokens(JSON.stringify(output));
    if (!parsed.success) return { status: "invalid_output", usage };
    return { status: "ok", output: parsed.data, usage };
  }

  return { name: "fixture", model: FIXTURE_MODEL, generate };
}
