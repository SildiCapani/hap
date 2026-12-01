import {
  dateKey,
  newId,
  parseDate,
  shiftDay,
  validDate,
  type Exam,
  type ExamKind,
  type PlannerState,
  type StudyKind,
  type Task,
  type Topic,
  type TopicLevel,
} from "./planner.ts";
import { clock, freeSlots, studiedMinutes } from "./study.ts";
import { minutes as toMinutes } from "./rapla.ts";

// Study plan: every topic of an exam gets concrete blocks in free time.
// First everything is worked through once (Erarbeiten), then practised
// (Üben, ending with a mock exam), and the day before the exam is a final
// review (Endspurt). Topics rated "wackelig" come back as a short recall
// two days later, "noch nicht" is learned again.

// ---------------------------------------------------------------- import

export type PlanDraft = {
  title: string;
  kind: ExamKind;
  date: string;
  time: string;
  hours: number;
  topics: { title: string; slides: string; minutes?: number }[];
};

const kinds: Record<string, ExamKind> = {
  klausur: "exam",
  prüfung: "exam",
  abgabe: "assignment",
  präsentation: "presentation",
  vortrag: "presentation",
};

function readDate(value: string, today: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return validDate(value) ? value : null;
  const m = value.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})?$/);
  if (!m) return null;
  const pad = (n: string) => n.padStart(2, "0");
  const year = m[3] ? (m[3].length === 2 ? "20" + m[3] : m[3]) : today.slice(0, 4);
  let date = year + "-" + pad(m[2]) + "-" + pad(m[1]);
  // Without a year the next such date is meant.
  if (!m[3] && date < today) date = String(Number(year) + 1) + date.slice(4);
  return validDate(date) ? date : null;
}

// "90", "90 min", "1,5 h" → minutes
function readMinutes(value: string, plain: "min" | "h"): number | null {
  const m = value.match(/^(\d+(?:[.,]\d+)?)\s*(h|std\.?|stunden|min\.?|minuten)?$/i);
  if (!m) return null;
  const n = Number(m[1].replace(",", "."));
  const unit = m[2] ? (/^(h|std|stunden)/i.test(m[2]) ? "h" : "min") : plain;
  const result = Math.round(unit === "h" ? n * 60 : n);
  return result > 0 && result <= 60 * 500 ? result : null;
}

// Format (one exam per header, one topic per "-" line):
//   Klausur: Verteilte Systeme | 15.12.2026 | 20 h
//   - RPC: Stubs und IDL | Teil 4 S. 1–20 | 60 min
export function parsePlan(text: string, today = dateKey()) {
  const drafts: PlanDraft[] = [];
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const head = line.match(/^(klausur|prüfung|abgabe|präsentation|vortrag)\s*:\s*(.+)$/i);
    if (head) {
      const [title, ...rest] = head[2].split("|").map((p) => p.trim());
      const draft: PlanDraft = { title: title.slice(0, 80), kind: kinds[head[1].toLowerCase()], date: "", time: "", hours: 0, topics: [] };
      for (const part of rest) {
        const date = readDate(part, today);
        if (date) draft.date = date;
        else if (/^([01]?\d|2[0-3]):[0-5]\d$/.test(part)) draft.time = part.padStart(5, "0");
        else {
          const mins = readMinutes(part, "h");
          if (mins) draft.hours = Math.round((mins / 60) * 10) / 10;
          else errors.push("Zeile " + (i + 1) + ": „" + part + "“ ist weder Datum noch Stunden.");
        }
      }
      if (!title) errors.push("Zeile " + (i + 1) + ": Name fehlt.");
      else if (!draft.date) errors.push("Zeile " + (i + 1) + ": Datum fehlt (z. B. 15.12.2026).");
      else drafts.push(draft);
      return;
    }
    const topic = line.match(/^[-•*–]\s*(.+)$/);
    const current = drafts[drafts.length - 1];
    if (topic && current) {
      const [title, ...rest] = topic[1].split("|").map((p) => p.trim());
      let slides = "";
      let mins: number | undefined;
      for (const part of rest) {
        const m = readMinutes(part, "min");
        if (m) mins = m;
        else if (part) slides = part.slice(0, 60);
      }
      if (title) current.topics.push({ title: title.slice(0, 80), slides, ...(mins ? { minutes: mins } : {}) });
      return;
    }
    errors.push("Zeile " + (i + 1) + (topic ? ": Thema ohne Klausur darüber." : ": nicht verstanden."));
  });
  // Without hours: the topics are the first pass, practice comes on top.
  for (const d of drafts)
    if (!d.hours) {
      const sum = d.topics.reduce((n, t) => n + (t.minutes || 60), 0);
      d.hours = Math.max(1, Math.round(sum / 0.6 / 60));
    }
  return { drafts, errors };
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// Creates the exams or updates those with the same name. Progress on topics
// with the same title is kept.
export function applyPlan(state: PlannerState, drafts: PlanDraft[]) {
  let exams = state.exams;
  const ids: string[] = [];
  for (const d of drafts) {
    const old = exams.find((e) => same(e.title, d.title));
    const topics: Topic[] = d.topics.map((t) => {
      const before = old?.topics.find((x) => same(x.title, t.title));
      const next: Topic = { ...(before || { id: newId("topic"), done: false }), title: t.title };
      if (t.slides) next.slides = t.slides;
      else delete next.slides;
      if (t.minutes) next.minutes = t.minutes;
      else delete next.minutes;
      return next;
    });
    const exam: Exam = {
      ...(old || { id: newId("exam"), note: "" }),
      title: d.title,
      kind: d.kind,
      date: d.date,
      time: d.time || old?.time || "",
      hours: d.hours,
      topics,
      plan: true,
    };
    ids.push(exam.id);
    exams = old ? exams.map((e) => (e.id === old.id ? exam : e)) : [...exams, exam];
  }
  return { state: { ...state, exams }, ids };
}

// "Verteilte Systeme" → "VS", "Statistik" → "Statistik"
export function shortName(title: string) {
  const words = title.split(/\s+/).filter((w) => /^[A-ZÄÖÜ]/.test(w));
  return words.length >= 2 ? words.slice(0, 3).map((w) => w[0]).join("") : title.slice(0, 14);
}

// ---------------------------------------------------------------- units

export const studyKinds: Record<StudyKind, { label: string; method: string }> = {
  learn: {
    label: "Erarbeiten",
    method: "25–30 min Folien durcharbeiten. Dann Folien zu: aufschreiben oder laut erklären, was du noch weißt. Danach vergleichen und Lücken als Frage notieren.",
  },
  recall: {
    label: "Abfragen",
    method: "Ohne Folien aufschreiben, was du zu dem Thema weißt. Dann prüfen und nur nachlesen, was gefehlt hat.",
  },
  practice: {
    label: "Üben",
    method: "Aufgaben rechnen oder Fragen beantworten, ohne in die Folien zu schauen. Erst danach nachsehen und Fehler markieren.",
  },
  mock: {
    label: "Probeklausur",
    method: "Wie in der Klausur: auf Zeit und ohne Hilfsmittel. Danach auswerten, was noch fehlt.",
  },
  final: {
    label: "Endspurt",
    method: "Nichts Neues mehr: Zusammenfassung und deine notierten Fragen durchgehen. Früh schlafen.",
  },
};

type Unit = { examId: string; topicId?: string; kind: StudyKind; label: string; minutes: number; slides?: string; earliest?: string; topics?: string[] };

const round15 = (n: number) => Math.max(15, Math.round(n / 15) * 15);
const up15 = (n: number) => Math.ceil(n / 15) * 15;

export function topicSize(exam: Exam) {
  const fallback = Math.max(30, round15((exam.hours * 60 * 0.6) / Math.max(1, exam.topics.length)));
  return (t: Topic) => t.minutes || fallback;
}

const studiedTopic = (state: PlannerState, topicId: string) =>
  state.focus.filter((f) => f.topicId === topicId).reduce((n, f) => n + f.minutes, 0);

function unitsFor(state: PlannerState, exam: Exam, today: string) {
  const size = topicSize(exam);
  const learn: Unit[] = [];
  const recall: Unit[] = [];
  for (const t of exam.topics) {
    if (t.done || t.level === "ok") continue;
    if (t.level === "shaky") {
      recall.push({ examId: exam.id, topicId: t.id, kind: "recall", label: "Abfragen: " + t.title, minutes: 20, earliest: shiftDay(t.rated || today, 2) });
      continue;
    }
    // "Noch nicht": the second pass is shorter than the first.
    const left = t.level === "no" ? Math.max(30, round15(size(t) / 2)) : size(t) - studiedTopic(state, t.id);
    if (left < 20) continue;
    const parts = Math.ceil(left / 90);
    for (let i = 0; i < parts; i++)
      learn.push({
        examId: exam.id,
        topicId: t.id,
        kind: "learn",
        label: t.title + (parts > 1 ? " (" + (i + 1) + "/" + parts + ")" : ""),
        minutes: round15(left / parts),
        slides: t.slides,
      });
  }
  const final: Unit = { examId: exam.id, kind: "final", label: "Endspurt: alles wiederholen", minutes: Math.min(180, Math.max(60, round15(exam.hours * 6))) };
  const sum = (list: Unit[]) => list.reduce((n, u) => n + u.minutes, 0);
  const budget = Math.max(0, exam.hours * 60 - studiedMinutes(state, exam.id));
  const rest = budget - sum(learn) - sum(recall) - final.minutes;
  const practice: Unit[] = [];
  if (rest >= 30 && exam.topics.length) {
    const mock = rest >= 240 ? 120 : 0;
    const count = Math.max(1, Math.round((rest - mock) / 75));
    const each = round15((rest - mock) / count);
    const n = exam.topics.length;
    for (let i = 0; i < count; i++) {
      const group = n >= count ? exam.topics.slice(Math.floor((i * n) / count), Math.floor(((i + 1) * n) / count)) : [exam.topics[i % n]];
      const names = [...new Set(group.map((t) => t.title.split(/[:(]/)[0].trim()))];
      practice.push({
        examId: exam.id,
        kind: "practice",
        label: "Üben: " + names.slice(0, 3).join(" · ") + (names.length > 3 ? " …" : ""),
        minutes: each,
        topics: group.map((t) => t.title),
      });
    }
    if (mock) practice.push({ examId: exam.id, kind: "mock", label: "Probeklausur", minutes: mock });
  }
  return { learn, recall, practice, final };
}

// ---------------------------------------------------------------- days

const isPlanned = (state: PlannerState, today: string) => state.exams.filter((e) => e.plan && e.date > today);

// The day before an exam and the exam day itself belong to that exam –
// unless the day is also the day before this exam.
function allowed(day: string, exam: Exam, exams: Exam[]) {
  if (day >= exam.date) return false;
  const eve = shiftDay(exam.date, -1);
  if (day === eve) return true;
  return !exams.some((y) => y.id !== exam.id && (y.date === day || shiftDay(y.date, -1) === day));
}

const DAY_START = 9 * 60;
const DAY_END = 21 * 60 + 30;
const DAY_CAP = 6 * 60;

function weight(day: string, today: string, nowMin: number) {
  const weekday = parseDate(day).getDay();
  const base = weekday === 0 || weekday === 6 ? 1.6 : 1;
  if (day !== today) return base;
  return base * Math.min(1, Math.max(0, (DAY_END - Math.max(DAY_START, nowMin)) / (DAY_END - DAY_START)));
}

// Spreads the units in order over the days, proportional to each day's weight.
function spread(units: Unit[], days: string[], w: (d: string) => number, into: Map<string, Unit[]>) {
  if (!units.length || !days.length) return;
  const total = units.reduce((n, u) => n + u.minutes, 0);
  const all = days.reduce((n, d) => n + w(d), 0);
  let acc = 0;
  for (const u of units) {
    const mid = (acc + u.minutes / 2) / total;
    acc += u.minutes;
    let cw = 0;
    let pick = days[days.length - 1];
    if (all > 0)
      for (const d of days) {
        cw += w(d);
        if (cw / all >= mid) {
          pick = d;
          break;
        }
      }
    else pick = days[0];
    into.set(pick, [...(into.get(pick) || []), u]);
  }
}

const isDone = (state: PlannerState, t: Task) => !!state.done[t.id + ":" + t.date];

// ---------------------------------------------------------------- plan

export function planStudy(state: PlannerState, now = new Date()) {
  const today = dateKey(now);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  // Done blocks and the past stay; a block running right now stays too.
  const keep = (t: Task) =>
    !t.study ||
    t.date < today ||
    isDone(state, t) ||
    (t.date === today && toMinutes(t.time) <= nowMin && nowMin < toMinutes(t.time) + t.duration);
  let working: PlannerState = { ...state, tasks: state.tasks.filter(keep) };
  const exams = isPlanned(state, today).sort((a, b) => a.date.localeCompare(b.date));
  const byDay = new Map<string, Map<string, Unit[]>>();
  const w = (d: string) => weight(d, today, nowMin);

  for (const exam of exams) {
    const { learn, recall, practice, final } = unitsFor(working, exam, today);
    const days: string[] = [];
    for (let d = today; d < exam.date; d = shiftDay(d, 1)) if (allowed(d, exam, exams)) days.push(d);
    if (!days.length) continue;
    const eve = shiftDay(exam.date, -1);
    const normal = days.filter((d) => d !== eve).length ? days.filter((d) => d !== eve) : days;
    const map = new Map<string, Unit[]>();
    const learnMin = learn.reduce((n, u) => n + u.minutes, 0);
    const practiceMin = practice.reduce((n, u) => n + u.minutes, 0);
    if (learn.length && practice.length && normal.length > 1) {
      const share = Math.min(0.7, Math.max(0.35, learnMin / (learnMin + practiceMin)));
      const cut = Math.min(normal.length - 1, Math.max(1, Math.round(normal.length * share)));
      spread(learn, normal.slice(0, cut), w, map);
      spread(practice, normal.slice(cut), w, map);
    } else spread([...learn, ...practice], normal, w, map);
    for (const u of recall) {
      const day = normal.find((d) => d >= (u.earliest || today)) || normal[normal.length - 1];
      map.set(day, [u, ...(map.get(day) || [])]);
    }
    if (days.includes(eve)) map.set(eve, [...(map.get(eve) || []), final]);
    for (const [day, units] of map) {
      if (!byDay.has(day)) byDay.set(day, new Map());
      byDay.get(day)!.set(exam.id, units);
    }
  }

  const created: Task[] = [];
  const carry = new Map<string, Unit[]>();
  const last = exams.length ? shiftDay(exams[exams.length - 1].date, -1) : today;
  for (let day = today; day <= last; day = shiftDay(day, 1)) {
    // Both subjects take turns; the exam that comes first starts.
    const queues = exams
      .filter((e) => allowed(day, e, exams))
      .map((e) => [...(carry.get(e.id) || []), ...(byDay.get(day)?.get(e.id) || [])]);
    for (const e of exams) if (allowed(day, e, exams)) carry.set(e.id, []);
    const order: Unit[] = [];
    for (let i = 0; queues.some((q) => i < q.length); i++) for (const q of queues) if (i < q.length) order.push(q[i]);
    let after = day === today ? up15(nowMin + 15) : DAY_START;
    // On the day of another exam: only after it (3 h incl. the way home).
    for (const e of state.exams)
      if (e.date === day) after = Math.max(after, e.time ? toMinutes(e.time) + 180 : 15 * 60);
    let used = 0;
    for (const unit of order) {
      const later = () => carry.set(unit.examId, [...(carry.get(unit.examId) || []), unit]);
      // The final review is only worth something on the day before.
      if (used >= DAY_CAP && unit.kind !== "final") {
        later();
        continue;
      }
      const slot = freeSlots(working, day, Math.max(DAY_START, after), DAY_END).find((s) => s.end - up15(Math.max(s.start, after)) >= Math.min(unit.minutes, 30));
      if (!slot) {
        later();
        continue;
      }
      const start = up15(Math.max(slot.start, after));
      const length = Math.min(unit.minutes, Math.floor((slot.end - start) / 15) * 15);
      if (length < unit.minutes && unit.minutes - length >= 15)
        carry.set(unit.examId, [...(carry.get(unit.examId) || []), { ...unit, minutes: unit.minutes - length }]);
      const exam = exams.find((e) => e.id === unit.examId)!;
      const task: Task = {
        id: newId("study"),
        title: (shortName(exam.title) + " · " + unit.label).slice(0, 80),
        note:
          (unit.slides ? "Folien: " + unit.slides + "\n" : "") +
          (unit.topics ? "Themen: " + unit.topics.join(" · ") + "\n" : "") +
          studyKinds[unit.kind].method,
        date: day,
        time: clock(start),
        duration: length,
        category: "uni",
        icon: unit.kind === "learn" ? "book" : "brain",
        repeat: "none",
        skipped: [],
        study: { examId: unit.examId, kind: unit.kind, ...(unit.topicId ? { topicId: unit.topicId } : {}) },
      };
      created.push(task);
      working = { ...working, tasks: [...working.tasks, task] };
      after = start + length + 25;
      used += length;
    }
  }
  const missing: Record<string, number> = {};
  for (const [id, units] of carry) {
    const sum = units.reduce((n, u) => n + u.minutes, 0);
    if (sum) missing[id] = sum;
  }
  return { state: working, created, missing };
}

// ---------------------------------------------------------------- status

export function rateTopic(state: PlannerState, examId: string, topicId: string, level: TopicLevel, today = dateKey()): PlannerState {
  const done = { ...state.done };
  for (const t of state.tasks)
    if (t.study?.topicId === topicId && t.date === today) done[t.id + ":" + t.date] = true;
  return {
    ...state,
    done,
    exams: state.exams.map((e) =>
      e.id !== examId ? e : { ...e, topics: e.topics.map((t) => (t.id === topicId ? { ...t, level, rated: today, done: level === "ok" } : t)) },
    ),
  };
}

export const studyBlocks = (state: PlannerState, day: string) =>
  state.tasks.filter((t) => t.study && t.date === day).sort((a, b) => a.time.localeCompare(b.time));

// Blocks of past days that were neither ticked off nor used for focus time.
export function missedBlocks(state: PlannerState, today = dateKey()) {
  const upcoming = new Set(isPlanned(state, today).map((e) => e.id));
  return state.tasks.filter(
    (t) =>
      t.study &&
      upcoming.has(t.study.examId) &&
      t.date < today &&
      t.date >= shiftDay(today, -7) &&
      !isDone(state, t) &&
      !state.focus.some((f) => f.date === t.date && f.examId === t.study?.examId),
  );
}

// When each phase ends, read from the planned blocks.
export function phases(state: PlannerState, examId: string, today = dateKey()) {
  const blocks = state.tasks.filter((t) => t.study?.examId === examId && t.date >= today);
  const lastOf = (kinds: StudyKind[]) =>
    blocks.filter((b) => kinds.includes(b.study!.kind)).reduce((m, b) => (b.date > m ? b.date : m), "");
  return {
    learn: lastOf(["learn"]),
    practice: lastOf(["practice", "mock"]),
    final: lastOf(["final"]),
    planned: blocks.filter((b) => !isDone(state, b)).reduce((n, b) => n + b.duration, 0),
  };
}

export function topicCounts(exam: Exam) {
  const count = (l: TopicLevel) => exam.topics.filter((t) => t.level === l).length;
  return { total: exam.topics.length, ok: exam.topics.filter((t) => t.done || t.level === "ok").length, shaky: count("shaky"), no: count("no") };
}

// Focus minutes for a block: the timer modes of the focus screen.
export const focusMinutes = (duration: number) => (duration <= 30 ? 25 : duration <= 75 ? 50 : 90);

// Writes exams back in the import format, so the plan can be edited as text.
export function planText(exams: Exam[]) {
  const word: Record<ExamKind, string> = { exam: "Klausur", assignment: "Abgabe", presentation: "Präsentation" };
  const de = (d: string) => d.slice(8, 10) + "." + d.slice(5, 7) + "." + d.slice(0, 4);
  return exams
    .map((e) =>
      [
        word[e.kind] + ": " + [e.title, de(e.date), ...(e.time ? [e.time] : []), String(e.hours).replace(".", ",") + " h"].join(" | "),
        ...e.topics.map((t) => "- " + [t.title, ...(t.slides ? [t.slides] : []), ...(t.minutes ? [t.minutes + " min"] : [])].join(" | ")),
      ].join("\n"),
    )
    .join("\n\n");
}

// A stable color per planned subject.
const palette = ["#92B9DB", "#C4A3EF", "#98C5A9", "#E5B073", "#F07B83"];
export function subjectColor(exams: Exam[], examId: string) {
  const i = exams.filter((e) => e.plan).findIndex((e) => e.id === examId);
  return palette[Math.max(0, i) % palette.length];
}
