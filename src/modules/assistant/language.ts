// Guest-language detection for reply drafts. Deterministic and conservative: Spanish is the
// default; English is chosen only when English function words clearly dominate.
import type { Language } from "./types";

const EN = new Set(
  (
    "the a an is are was were do does did you your we our i my me have has can could would " +
    "will what when where which how is there any please thanks thank hello hi room rooms " +
    "night nights available availability price book booking check from to for with and of " +
    "it this that be bring dog pets parking airport tour tours cancel cancellation stay"
  ).split(" "),
);
const ES = new Set(
  (
    "el la los las un una es son está están hay de del al para por con y o que qué cuándo " +
    "dónde cómo cuál cuánto cuesta tienen tiene puedo podemos quiero queremos gracias hola " +
    "buenas buenos días tardes noches habitación habitaciones noche disponible disponibilidad " +
    "precio reservar reserva entrada salida mascota perro parqueo aeropuerto tours cancelar " +
    "llegar llegamos nuestra nuestro mi mis su sus favor"
  ).split(" "),
);

/** Detects the language of untrusted guest text; Spanish unless English clearly dominates. */
export function detectLanguage(text: string): Language {
  const words = text
    .toLowerCase()
    .normalize("NFC")
    .split(/[^a-záéíóúüñ']+/u)
    .filter(Boolean);
  let en = 0;
  let es = 0;
  for (const word of words) {
    if (EN.has(word)) en += 1;
    if (ES.has(word)) es += 1;
  }
  if (/[ñáéíóú¿¡]/u.test(text)) es += 2;
  return en >= 2 && en > es * 1.5 ? "en" : "es";
}

export const LANGUAGE_LABELS: Record<Language, string> = { es: "español", en: "inglés" };
