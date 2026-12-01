import test from "node:test";
import assert from "node:assert/strict";
import { createState } from "../src/lib/planner.ts";
import { freeSlots } from "../src/lib/study.ts";
import { applyPlan, missedBlocks, parsePlan, phases, planStudy, planText, rateTopic, shortName } from "../src/lib/learnplan.ts";

const text = `Klausur: Verteilte Systeme | 15.12.2026 | 20 h
- Einführung & Geschichte | Teil 1 S. 1–17 | 30
- Herausforderungen & Transparenz | Teil 1 S. 18–41 | 60
- DOS vs. NOS vs. Middleware | Teil 1 S. 55–83 | 60
- Sockets: UDP vs. TCP | Teil 3 S. 10–28 | 1 h
- RPC: Stubs/Parameter/IDL | Teil 4 S. 1–19 | 60 min
- RMI: Referenzen & Aufrufsemantik | Teil 4 S. 20–39 | 90

Klausur: Maschinelles Lernen | 16.12. | 25 h
- Kap 2: Korrelation | Kap 2 S. 1–31 + Mitschrieb | 75
- Kap 4: MAP/ML | 90
- Kap 5: SVM | Kap 5 S. 17–38
`;
const now = new Date("2026-12-01T14:00:00");
const base = () => ({ ...createState("2026-11-01"), tasks: [], workouts: [] });
const setup = (state = base()) => applyPlan(state, parsePlan(text, "2026-12-01").drafts);

test("the plan text is read", () => {
  const { drafts, errors } = parsePlan(text + "\nquatsch\n- ohne", "2026-12-01");
  assert.equal(errors.length, 1, errors.join());
  assert.deepEqual(drafts.map((d) => [d.title, d.date, d.hours, d.topics.length]), [
    ["Verteilte Systeme", "2026-12-15", 20, 7 - 1],
    ["Maschinelles Lernen", "2026-12-16", 25, 3 + 1],
  ]);
  assert.deepEqual(drafts[0].topics[3], { title: "Sockets: UDP vs. TCP", slides: "Teil 3 S. 10–28", minutes: 60 });
  assert.deepEqual(drafts[1].topics[1], { title: "Kap 4: MAP/ML", slides: "", minutes: 90 });
  assert.equal(drafts[1].topics[2].minutes, undefined);
  assert.equal(parsePlan("Klausur: X | 03.01.", "2026-12-01").drafts[0].date, "2027-01-03", "no year: the next one");
  assert.match(parsePlan("Klausur: X | 20 h", "2026-12-01").errors[0], /Datum fehlt/);
  assert.equal(shortName("Verteilte Systeme"), "VS");
});

test("the text survives a round trip and progress is kept", () => {
  const { state } = setup();
  const again = parsePlan(planText(state.exams), "2026-12-01").drafts;
  assert.deepEqual(again.map((d) => [d.title, d.date, d.hours, d.topics.length]), [["Verteilte Systeme", "2026-12-15", 20, 6], ["Maschinelles Lernen", "2026-12-16", 25, 3]]);
  const vs = state.exams[0];
  const rated = rateTopic(state, vs.id, vs.topics[0].id, "ok", "2026-12-01");
  const updated = applyPlan(rated, again).state;
  assert.equal(updated.exams.length, 2, "same names update instead of duplicating");
  assert.equal(updated.exams[0].id, vs.id);
  assert.equal(updated.exams[0].topics[0].level, "ok");
  assert.equal(updated.exams[0].topics[0].id, vs.topics[0].id);
});

test("blocks: learn first, then practice, final review the day before", () => {
  const { state } = setup();
  const r = planStudy(state, now);
  assert.deepEqual(r.missing, {});
  const [vs, ml] = r.state.exams;
  const of = (id, kind) => r.created.filter((t) => t.study.examId === id && (!kind || t.study.kind === kind));
  for (const e of [vs, ml]) {
    const learn = of(e.id, "learn").map((t) => t.date);
    const practice = of(e.id, "practice").concat(of(e.id, "mock")).map((t) => t.date);
    assert.ok(learn.length && practice.length);
    assert.ok(learn.every((d) => d <= practice.reduce((a, b) => (a < b ? a : b))), e.title + ": learned before practice");
    assert.ok(of(e.id).every((t) => t.date < e.date), "nothing on or after the exam");
    assert.deepEqual(of(e.id, "final").map((t) => t.date), [e.date.slice(0, 8) + String(Number(e.date.slice(8)) - 1)]);
    // Every topic is in the plan once (long ones in parts).
    assert.deepEqual([...new Set(of(e.id, "learn").map((t) => t.study.topicId))].sort(), e.topics.map((t) => t.id).sort());
    const total = of(e.id).reduce((n, t) => n + t.duration, 0);
    assert.ok(Math.abs(total - e.hours * 60) <= 90, e.title + " " + total + " min for " + e.hours + " h");
  }
  // The day before VS belongs to VS, ML's review comes after the VS exam.
  assert.ok(!r.created.some((t) => t.date === "2026-12-14" && t.study.examId === ml.id));
  assert.ok(r.created.filter((t) => t.date === "2026-12-15").every((t) => t.study.examId === ml.id && t.time >= "15:00"));
  // Today only after now, nothing before 9:00 or after 21:30, no overlaps.
  assert.ok(r.created.filter((t) => t.date === "2026-12-01").every((t) => t.time >= "14:15"));
  for (const t of r.created) {
    const [h, m] = t.time.split(":").map(Number);
    assert.ok(h * 60 + m >= 9 * 60 && h * 60 + m + t.duration <= 21 * 60 + 30, t.date + " " + t.time);
  }
  const byDay = Map.groupBy(r.created, (t) => t.date);
  for (const list of byDay.values()) {
    const sorted = list.map((t) => [Number(t.time.slice(0, 2)) * 60 + Number(t.time.slice(3)), t.duration]).sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i][0] >= sorted[i - 1][0] + sorted[i - 1][1], "no overlap");
  }
});

test("planning again replaces the open blocks instead of adding more", () => {
  const { state } = setup();
  const first = planStudy(state, now);
  const second = planStudy(first.state, now);
  const count = (s) => s.tasks.filter((t) => t.study).length;
  assert.equal(count(second.state), count(first.state));
  // A block that is done stays.
  const block = first.created[0];
  const done = { ...first.state, done: { [block.id + ":" + block.date]: true } };
  assert.ok(planStudy(done, new Date("2026-12-02T08:00:00")).state.tasks.some((t) => t.id === block.id));
});

test("ratings: shaky comes back as a recall, ok drops out, no is learned again", () => {
  const { state } = setup();
  const planned = planStudy(state, now).state;
  const vs = planned.exams[0];
  const [a, b, c] = vs.topics;
  let s = rateTopic(planned, vs.id, a.id, "shaky", "2026-12-01");
  s = rateTopic(s, vs.id, b.id, "ok", "2026-12-01");
  s = rateTopic(s, vs.id, c.id, "no", "2026-12-01");
  const r = planStudy(s, now);
  const blocks = (id) => r.state.tasks.filter((t) => t.study?.topicId === id && t.date >= "2026-12-01" && !r.state.done[t.id + ":" + t.date]);
  assert.deepEqual(blocks(a.id).map((t) => [t.study.kind, t.duration]), [["recall", 20]]);
  assert.ok(blocks(a.id)[0].date >= "2026-12-03", "recall two days later");
  assert.deepEqual(blocks(b.id), []);
  assert.deepEqual(blocks(c.id).map((t) => [t.study.kind, t.duration]), [["learn", 30]]);
  assert.equal(r.state.exams[0].topics[1].done, true);
});

test("missed days are planned anew, focus time counts", () => {
  const { state } = setup();
  const planned = planStudy(state, now).state;
  const later = "2026-12-04";
  const missed = missedBlocks(planned, later);
  assert.ok(missed.length > 0);
  const focused = { ...planned, focus: [{ id: "f1", date: missed[0].date, start: "10:00", minutes: 50, examId: missed[0].study.examId, label: "" }] };
  assert.ok(missedBlocks(focused, later).length < missed.length, "a day with focus time is not missed");
  const again = planStudy(planned, new Date(later + "T08:00:00"));
  assert.deepEqual(again.missing, {});
  const vs = again.state.exams[0];
  // Topics of the missed days are in the new plan again.
  for (const t of missed.filter((t) => t.study.examId === vs.id && t.study.topicId))
    assert.ok(again.created.some((c) => c.study.topicId === t.study.topicId && c.date >= later), t.title);
  assert.ok(phases(again.state, vs.id, later).learn >= later);
});

test("training slots stay free for studying", () => {
  const state = { ...base(), workouts: [{ id: "w", name: "Push", weekdays: [2], time: "17:00", duration: 75, exercises: [] }] };
  const slots = freeSlots(state, "2026-12-01", 9 * 60, 22 * 60);
  assert.ok(!slots.some((s) => s.start < 18 * 60 + 15 && s.end > 17 * 60), JSON.stringify(slots));
});
