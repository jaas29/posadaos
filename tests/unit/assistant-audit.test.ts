import { describe, expect, it, vi } from "vitest";
import { createEvalWorld, EVAL_NOW, EVAL_THREAD_ID, EVAL_TODAY } from "../../evals/assistant/world";
import { createAssistantService } from "@/modules/assistant/service";
import { createFixtureProvider } from "@/modules/assistant/fixture-provider";
import { emptyUsage, type AiProvider } from "@/modules/assistant/provider";
import { checkGrounding, amountToMinor } from "@/modules/assistant/verify";
import { executeTool } from "@/modules/assistant/tools";
import type { GroundingFact } from "@/modules/assistant/types";

const fact = (id: string, value: string, unknown = false): GroundingFact => ({
  id,
  value,
  unknown,
  source: "finance",
  topic: "balance",
  label: id,
});
const service = (
  w: ReturnType<typeof createEvalWorld>,
  provider: AiProvider = createFixtureProvider(),
) => createAssistantService({ ...w, provider, now: () => EVAL_NOW });
const flags = (text: string, facts: GroundingFact[], ids = facts.map((f) => f.id)) =>
  checkGrounding({ text, facts, usedFactIds: ids }).map((f) => f.code);

describe("audit B money regression", () => {
  it("requires exact currency, cited known facts and matching reservation", () => {
    expect(flags("Saldo CRC 50.00", [fact("finanzas:R-000001:USD", "USD 50.00")])).toContain(
      "unverified_amount",
    );
    expect(flags("Saldo USD 50.00", [fact("f", "USD 50.00")], [])).toContain("unverified_amount");
    expect(
      flags("R-000001 debe USD 50.00", [
        fact("finanzas:R-000002:USD", "USD 50.00"),
        fact("finanzas:R-000001:USD", "USD 90.00"),
      ]),
    ).toContain("unverified_amount");
    expect(flags("Saldo USD 50.00", [fact("f", "USD 50.00", true)])).toContain("unverified_amount");
    expect(flags("Saldo $50", [fact("f", "$50")])).toContain("unverified_amount");
  });
  it("cannot swap amounts between two cited reservations in one answer or borrow irrelevant facts", () => {
    const facts = [
      fact("finanzas:R-000001:USD", "USD 90.00"),
      fact("finanzas:R-000002:USD", "USD 50.00"),
    ];
    expect(
      flags("R-000001 debe USD 50.00; R-000002 debe USD 90.00", facts).filter(
        (c) => c === "unverified_amount",
      ),
    ).toHaveLength(2);
    expect(flags("R-000001 debe USD 90.00; R-000002 debe USD 50.00", facts)).toEqual([]);
    expect(
      flags("Saldo usd 50.00", [
        { ...fact("hotel:checkin", "USD 50.00"), source: "hotel", topic: "checkin" },
      ]),
    ).toContain("unverified_amount");
    expect(flags("Saldo usd 50,00", [fact("f", "USD 50.00")])).toEqual([]);
  });
  it.each([
    ["USD", "1,234.56", "123456"],
    ["CRC", "1 234,56", "123456"],
    ["USD", "-50.00", "-5000"],
    ["JPY", "123", "123"],
    ["KWD", "50.123", "50123"],
    ["USD", "9007199254740993.01", "900719925474099301"],
    ["USD", "12.3456", null],
    ["JPY", "1.23", null],
    ["USD", "1,23,400", null],
  ])("parses %s %s exactly", (currency, raw, minor) =>
    expect(amountToMinor(raw, currency)).toBe(minor),
  );
  it("rejects negative substitution and accepts decimal conventions/currency scales", () => {
    expect(flags("USD -50.00", [fact("f", "USD 50.00")])).toContain("unverified_amount");
    expect(
      flags("CRC 1.234,56; JPY 123; KWD 50.123", [fact("f", "CRC 1,234.56; JPY 123; KWD 50,123")]),
    ).toEqual([]);
  });
});

describe("durable quota service", () => {
  it("admits one of 32 concurrent final-slot requests before calling the provider", async () => {
    const world = createEvalWorld({ guestMessages: ["¿Hay wifi?"], dailyLimit: 1 });
    const fixture = createFixtureProvider();
    const generate = vi.fn();
    const results = await Promise.all(
      Array.from({ length: 32 }, () =>
        service(world, {
          ...fixture,
          generate: (request) => {
            generate();
            return fixture.generate(request);
          },
        }).suggestReply(EVAL_THREAD_ID),
      ),
    );
    expect(generate).toHaveBeenCalledTimes(1);
    expect(results.filter((r) => r.status === "ok")).toHaveLength(1);
    expect(results.filter((r) => r.status === "unavailable")).toHaveLength(31);
  });
  it("keeps failed-provider and failed-audit attempts counted", async () => {
    for (const auditFails of [false, true]) {
      const world = createEvalWorld({ guestMessages: ["Hola"], dailyLimit: 1 });
      if (auditFails)
        world.store.record = async () => ({
          status: "retryable_failure",
          code: "audit_down",
          message: "Error de registro",
          correlationId: "fixture",
        });
      const generate = vi.fn(async () => ({
        status: "provider_error" as const,
        usage: emptyUsage(),
      }));
      const svc = service(world, { name: "fixture", model: "test", generate });
      expect(await svc.suggestReply(EVAL_THREAD_ID)).toMatchObject({
        status: "failed",
        code: auditFails ? "audit_failed" : "provider_error",
      });
      expect(await svc.suggestReply(EVAL_THREAD_ID)).toMatchObject({
        status: "unavailable",
        code: "limit_reached",
      });
      expect(generate).toHaveBeenCalledTimes(1);
    }
  });
  it("discards a successful result when final audit fails; never calls provider on reservation failure", async () => {
    const world = createEvalWorld({ guestMessages: ["Hola"] });
    world.store.record = async () => ({
      status: "retryable_failure",
      code: "audit_down",
      message: "Error",
      correlationId: "fixture",
    });
    expect(await service(world).suggestReply(EVAL_THREAD_ID)).toMatchObject({
      status: "failed",
      code: "audit_failed",
    });
    world.store.reserve = async () => ({
      status: "denied",
      code: "permission_denied",
      message: "Acceso revocado",
    });
    const generate = vi.fn();
    expect(
      await service(world, {
        ...createFixtureProvider(),
        generate: (request) => {
          generate();
          return createFixtureProvider().generate(request);
        },
      }).suggestReply(EVAL_THREAD_ID),
    ).toMatchObject({ status: "denied" });
    expect(generate).not.toHaveBeenCalled();
  });
});

const booking = {
  llegada: "2026-12-10",
  salida: "2026-12-12",
  adultos: 2,
  ninos: 0,
  tipo: "STD",
  plan: "FLEX",
};
describe("requested public reads and proposal workflows", () => {
  it("propagates authoritative companion availability failure even if the model invents success", async () => {
    const w = createEvalWorld({ guestMessages: ["Disponibilidad del 2026-12-10 al 2026-12-12"] });
    w.ports.getCalendar = async () => ({
      status: "provider_pending",
      code: "cloudbeds_authoritative",
      message: "Cloudbeds es la fuente autorizada; disponibilidad local no disponible.",
    });
    const generate: AiProvider["generate"] = async (request) => {
      await request.executeTool("consultar_disponibilidad", booking);
      return {
        status: "ok",
        output: request.schema.parse({
          reply: "Hay habitaciones disponibles.",
          language: "es",
          used_fact_ids: [],
          unknowns: [],
        }),
        usage: emptyUsage(),
      };
    };
    expect(
      await service(w, { name: "fixture", model: "test", generate }).suggestReply(EVAL_THREAD_ID),
    ).toMatchObject({
      status: "failed",
      code: "read_failed",
      message: expect.stringContaining("Cloudbeds"),
    });
    const ctx = { ports: w.ports, today: EVAL_TODAY, permissions: w.actor.permissions };
    expect(
      (await executeTool("staff_answer", "preparar_propuesta_reserva", booking, ctx)).proposals,
    ).toBeUndefined();
  });
  it("prepares grounded booking fields and rejects stale inventory without a proposal", async () => {
    const w = createEvalWorld({});
    const plans = await w.ports.listRatePlans();
    if (plans.status !== "ok") throw Error("fixture");
    const input = {
      ...booking,
      plan: plans.data.find((p) => p.chargesStatus === "configured")!.code,
    };
    const ctx = { ports: w.ports, today: EVAL_TODAY, permissions: w.actor.permissions };
    const r = await executeTool("staff_answer", "preparar_propuesta_reserva", input, ctx);
    expect(r.isError).toBe(false);
    expect(r.proposals?.[0]).toMatchObject({
      kind: "booking",
      href: expect.stringContaining("/reservas/nueva?"),
      fields: { llegada: input.llegada, salida: input.salida },
    });
    const original = w.ports.getCalendar;
    w.ports.getCalendar = async (range) => {
      const c = await original(range);
      if (c.status === "ok")
        for (const t of c.data.roomTypes) for (const n of c.data.nights) t.availability[n] = 0;
      return c;
    };
    expect(
      (await executeTool("staff_answer", "preparar_propuesta_reserva", input, ctx)).isError,
    ).toBe(true);
    expect(w.audit).toEqual([]);
  });
  it("proposes cleaning only for an authorized confirmed dirty assigned room", async () => {
    const w = createEvalWorld({});
    const old = w.ports.getStayStatus;
    w.ports.getStayStatus = async (id) => {
      const s = await old(id);
      if (s.status === "ok")
        s.data.rooms[0] = { ...s.data.rooms[0]!, roomId: "fictional-room", readiness: "dirty" };
      return s;
    };
    const ctx = { ports: w.ports, today: EVAL_TODAY, permissions: w.actor.permissions };
    const r = await executeTool(
      "staff_answer",
      "preparar_propuesta_tarea",
      { codigo: "R-000042" },
      ctx,
    );
    expect(r.proposals?.[0]).toMatchObject({
      kind: "task",
      fields: { tipo: "cleaning", habitacion: "fictional-room" },
    });
    expect(
      (
        await executeTool(
          "staff_answer",
          "preparar_propuesta_tarea",
          { codigo: "R-000042" },
          { ...ctx, permissions: new Set() },
        )
      ).isError,
    ).toBe(true);
  });
  it("keeps report permissions and missing readers explicit; labels capped tasks partial", async () => {
    const w = createEvalWorld({});
    const ctx = { ports: w.ports, today: EVAL_TODAY, permissions: w.actor.permissions };
    expect(
      (
        await executeTool(
          "staff_answer",
          "explicar_reporte",
          { desde: "2026-11-01", hasta: "2026-11-02" },
          ctx,
        )
      ).content,
    ).toMatch(/rol/);
    delete w.ports.listTasks;
    expect((await executeTool("staff_answer", "consultar_tareas", {}, ctx)).isError).toBe(true);
    w.ports.listTasks = async () => ({ status: "ok", data: [] });
    expect((await executeTool("staff_answer", "consultar_tareas", {}, ctx)).content).toMatch(
      /0 tareas/,
    );
    w.ports.listTasks = async () => ({
      status: "retryable_failure",
      code: "down",
      message: "Base de datos no disponible",
      correlationId: "fixture",
    });
    expect((await executeTool("staff_answer", "consultar_tareas", {}, ctx)).content).toMatch(
      /no disponible/,
    );
  });
});
