import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import { BookOpen, Check, ClipboardPaste, Play, RefreshCw } from "lucide-react-native";
import { parseDate, shiftDay, type Exam, type Task, type TopicLevel } from "@/lib/planner";
import {
  applyPlan,
  focusMinutes,
  missedBlocks,
  parsePlan,
  phases,
  planStudy,
  planText,
  rateTopic,
  studyBlocks,
  studyKinds,
  subjectColor,
  topicCounts,
} from "@/lib/learnplan";
import { daysUntil, hoursLabel } from "@/lib/study";
import { usePlanner } from "@/lib/store";
import { tap } from "@/lib/notify";
import { Button, C, Sheet, s, useToday } from "./planner-ui";

const day = (d: string) => parseDate(d).toLocaleDateString("de-DE", { weekday: "short", day: "numeric", month: "numeric" });
const slidesOf = (t: Task) => t.note.match(/^Folien: (.+)$/m)?.[1] || "";
const isDone = (done: Record<string, boolean>, t: Task) => !!done[t.id + ":" + t.date];

export function focusLink(t: Task) {
  if (!t.study) return "/focus";
  return "/focus?exam=" + t.study.examId + (t.study.topicId ? "&topic=" + t.study.topicId : "") + "&min=" + focusMinutes(t.duration);
}

const example = `Klausur: Verteilte Systeme | 15.12.2026 | 20 h
- RPC: Stubs/Parameter/IDL | Teil 4 S. 1–19 | 60 min
- RMI: Referenzen & Aufrufsemantik | Teil 4 S. 20–39 | 60 min`;

// Paste a plan (e.g. made by Claude from the lecture slides) or edit the
// current one as text. Same topic names keep their progress.
export function PlanImportSheet({ close }: { close: () => void }) {
  const { state, update } = usePlanner();
  const today = useToday();
  const planned = state.exams.filter((e) => e.plan && e.date >= today);
  const [text, setText] = useState(() => (planned.length ? planText(planned) : ""));
  const { drafts, errors } = parsePlan(text, today);
  const topics = drafts.reduce((n, d) => n + d.topics.length, 0);
  function save() {
    if (!drafts.length) return;
    tap("success");
    update((prev) => planStudy(applyPlan(prev, drafts).state).state);
    close();
  }
  return (
    <Sheet
      title={planned.length ? "Lernplan bearbeiten" : "Lernplan einfügen"}
      subtitle="Klausuren mit ihren Themen. Hap verteilt daraus Lernblöcke in deine freie Zeit."
      close={close}
      width={680}
      footer={
        <>
          <Button quiet onPress={close}>Abbrechen</Button>
          <Button icon={Check} disabled={!drafts.length} onPress={save}>
            {drafts.length ? "Übernehmen und planen" : "Plan fehlt noch"}
          </Button>
        </>
      }
    >
      <View>
        <Text style={s.label}>Plan</Text>
        <TextInput
          accessibilityLabel="Plan"
          value={text}
          onChangeText={setText}
          multiline
          autoCapitalize="none"
          autoCorrect={false}
          placeholder={example}
          placeholderTextColor="#928B9A"
          style={[s.input, { minHeight: 240, textAlignVertical: "top", fontSize: 13, lineHeight: 19 }]}
        />
      </View>
      {drafts.length > 0 && (
        <View style={{ gap: 6 }}>
          {drafts.map((d) => (
            <Text key={d.title} style={[s.micro, { color: C.ink }]}>
              {d.title} · {day(d.date)} · {String(d.hours).replace(".", ",")} h · {d.topics.length} Themen
            </Text>
          ))}
          <Text style={s.micro}>{topics} Themen. Hap plant Erarbeiten, Üben mit Probeklausur und den Endspurt am Vortag.</Text>
        </View>
      )}
      {errors.slice(0, 4).map((e) => (
        <Text key={e} style={s.formError}>{e}</Text>
      ))}
      <Text style={[s.micro, { lineHeight: 18 }]}>
        Aufbau: „Klausur: Name | Datum | Stunden“, darunter je Thema „- Thema | Folien | Minuten“. Folien und Minuten sind optional. Fortschritt bleibt erhalten, solange der Themenname gleich bleibt.
      </Text>
    </Sheet>
  );
}

// Lernen screen: the plan at a glance – phases, progress, the next days.
export function StudyPlanCard() {
  const { state, update } = usePlanner();
  const today = useToday();
  const [editing, setEditing] = useState(false);
  const exams = state.exams.filter((e) => e.plan && e.date >= today).sort((a, b) => a.date.localeCompare(b.date));
  const missed = missedBlocks(state, today);
  const replan = () => {
    tap("success");
    update((prev) => planStudy(prev).state);
  };
  const sheet = editing ? <PlanImportSheet close={() => setEditing(false)} /> : null;
  if (!exams.length)
    return (
      <View style={[s.card, { padding: 22, gap: 12 }]}>
        <View style={s.row}>
          <BookOpen size={18} color="#C4A3EF" />
          <Text style={[s.h3, { flex: 1 }]}>Lernplan</Text>
        </View>
        <Text style={[s.micro, { lineHeight: 18 }]}>
          Füg deine Klausuren mit Themen ein. Hap legt jedes Thema als Block in deine freie Zeit: erst erarbeiten, dann üben, am Vortag der Endspurt.
        </Text>
        <View style={s.row}>
          <Button icon={ClipboardPaste} onPress={() => setEditing(true)}>Lernplan einfügen</Button>
        </View>
        {sheet}
      </View>
    );
  const next = [0, 1, 2].map((i) => shiftDay(today, i)).map((d) => ({ date: d, blocks: studyBlocks(state, d) })).filter((d) => d.blocks.length);
  return (
    <View style={[s.card, { padding: 22, gap: 16 }]}>
      <View style={s.sectionHeading}>
        <View style={s.row}>
          <BookOpen size={18} color="#C4A3EF" />
          <Text style={s.h2}>Lernplan</Text>
        </View>
        <Pressable accessibilityRole="button" onPress={() => setEditing(true)} hitSlop={6}>
          <Text style={s.link}>Bearbeiten</Text>
        </Pressable>
      </View>
      {missed.length > 0 && (
        <View style={[s.row, { padding: 12, borderRadius: 12, backgroundColor: "#2A2418", gap: 10 }]}>
          <Text style={[s.micro, { flex: 1, color: "#F3D79B", lineHeight: 17 }]}>
            {missed.length} {missed.length === 1 ? "Block" : "Blöcke"} verpasst. Hap verteilt den Rest neu bis zur Klausur.
          </Text>
          <Pressable accessibilityRole="button" onPress={replan} hitSlop={6}>
            <Text style={[s.link, { color: "#F3D79B" }]}>Neu verteilen</Text>
          </Pressable>
        </View>
      )}
      {exams.map((e) => (
        <ExamPlan key={e.id} exam={e} color={subjectColor(state.exams, e.id)} today={today} />
      ))}
      {next.length > 0 && (
        <View style={{ gap: 10 }}>
          <Text style={s.eyebrow}>NÄCHSTE TAGE</Text>
          {next.map((d) => (
            <View key={d.date} style={{ gap: 4 }}>
              <Text style={[s.micro, { color: C.ink }]}>{d.date === today ? "Heute" : day(d.date)}</Text>
              {d.blocks.map((b) => (
                <View key={b.id} style={[s.row, { gap: 8, opacity: isDone(state.done, b) ? 0.5 : 1 }]}>
                  <View style={{ width: 3, height: 14, borderRadius: 2, backgroundColor: subjectColor(state.exams, b.study!.examId) }} />
                  <Text style={[s.micro, { width: 42, fontVariant: ["tabular-nums"] }]}>{b.time}</Text>
                  <Text style={[s.micro, { flex: 1, color: C.ink }]} numberOfLines={1}>{b.title}</Text>
                  <Text style={s.micro}>{b.duration}′</Text>
                </View>
              ))}
            </View>
          ))}
        </View>
      )}
      <View style={s.row}>
        <Button quiet icon={RefreshCw} onPress={replan}>Neu planen</Button>
      </View>
      {sheet}
    </View>
  );
}

function ExamPlan({ exam, color, today }: { exam: Exam; color: string; today: string }) {
  const { state } = usePlanner();
  const p = phases(state, exam.id, today);
  const c = topicCounts(exam);
  const days = daysUntil(exam.date, today);
  const steps = [
    p.learn && "Erarbeiten bis " + day(p.learn),
    p.practice && "Üben bis " + day(p.practice),
    p.final && "Endspurt " + day(p.final),
  ].filter(Boolean);
  return (
    <View style={{ gap: 6, paddingLeft: 12, borderLeftWidth: 3, borderLeftColor: color }}>
      <View style={[s.row, { justifyContent: "space-between" }]}>
        <Text style={[s.h3, { flex: 1 }]} numberOfLines={1}>{exam.title}</Text>
        <Text style={s.micro}>{days === 0 ? "heute" : days === 1 ? "morgen" : "in " + days + " T."}</Text>
      </View>
      <Text style={s.micro}>{steps.join(" · ") || "Keine Blöcke geplant – „Neu planen“ drücken."}</Text>
      <View style={{ height: 5, borderRadius: 3, backgroundColor: "#24242A", overflow: "hidden" }}>
        <View style={{ width: `${c.total ? Math.round((c.ok / c.total) * 100) : 0}%`, height: 5, backgroundColor: color }} />
      </View>
      <Text style={s.micro}>
        {c.ok}/{c.total} Themen sitzen{c.shaky ? " · " + c.shaky + " wackelig" : ""}{c.no ? " · " + c.no + " noch nicht" : ""} · {hoursLabel(p.planned)} eingeplant
      </Text>
    </View>
  );
}

// Home: today's study blocks with a start button and how to work on them.
export function StudyTodayCard() {
  const { state } = usePlanner();
  const today = useToday();
  const blocks = studyBlocks(state, today);
  const missed = missedBlocks(state, today);
  if (!blocks.length && !missed.length) return null;
  const open = blocks.filter((b) => !isDone(state.done, b));
  const next = open[0];
  return (
    <View style={[s.card, { padding: 16, marginBottom: 16, gap: 12 }]}>
      <View style={s.row}>
        <BookOpen size={18} color="#C4A3EF" />
        <Text style={[s.eyebrow, { color: "#C4A3EF", flex: 1 }]}>HEUTE LERNEN</Text>
        {open.length > 0 && <Text style={s.micro}>noch {hoursLabel(open.reduce((n, b) => n + b.duration, 0))}</Text>}
      </View>
      {blocks.map((b) => {
        const done = isDone(state.done, b);
        const slides = slidesOf(b);
        return (
          <View key={b.id} style={[s.row, { gap: 10, opacity: done ? 0.5 : 1 }]}>
            <View style={{ width: 3, alignSelf: "stretch", borderRadius: 2, backgroundColor: subjectColor(state.exams, b.study!.examId) }} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[s.h3, { fontSize: 14 }]} numberOfLines={2}>{b.title}</Text>
              <Text style={[s.micro, { marginTop: 2 }]} numberOfLines={1}>
                {b.time} · {b.duration} Min. · {studyKinds[b.study!.kind].label}{slides ? " · " + slides : ""}
              </Text>
            </View>
            {done ? (
              <Check size={18} color="#98C5A9" />
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={"Fokus starten: " + b.title}
                onPress={() => router.push(focusLink(b) as "/")}
                style={[s.filter, { backgroundColor: C.button, borderColor: C.button }]}
              >
                <Play size={14} color={C.onAccent} />
              </Pressable>
            )}
          </View>
        );
      })}
      {next?.study && (
        <View style={{ padding: 12, borderRadius: 12, backgroundColor: "#1A1514" }}>
          <Text style={[s.eyebrow, { color: "#FFD0C8", fontSize: 10 }]}>SO GEHST DU VOR</Text>
          <Text style={[s.micro, { marginTop: 4, color: "#D8CFCC", lineHeight: 18 }]}>{studyKinds[next.study.kind].method}</Text>
        </View>
      )}
      {missed.length > 0 && (
        <Pressable accessibilityRole="button" onPress={() => router.push("/study" as "/")}>
          <Text style={[s.link, { color: "#F3D79B" }]}>
            {missed.length} {missed.length === 1 ? "Block" : "Blöcke"} verpasst · im Lernplan neu verteilen
          </Text>
        </Pressable>
      )}
    </View>
  );
}

const levels: { level: TopicLevel; label: string; text: string; color: string }[] = [
  { level: "ok", label: "Sitzt", text: "Kommt erst beim Üben wieder.", color: "#98C5A9" },
  { level: "shaky", label: "Wackelig", text: "In 2 Tagen als kurze Abfrage.", color: "#E5B073" },
  { level: "no", label: "Noch nicht", text: "Hap plant es noch einmal ein.", color: "#F07B83" },
];

// After a focus round on a topic: how well does it sit? Plans the rest anew.
export function TopicRating({ examId, topicId, close }: { examId: string; topicId: string; close: (message: string) => void }) {
  const { state, update } = usePlanner();
  const today = useToday();
  const topic = state.exams.find((e) => e.id === examId)?.topics.find((t) => t.id === topicId);
  if (!topic) return null;
  return (
    <View style={[s.card, { padding: 18, gap: 10, marginTop: 18, width: "100%", maxWidth: 420 }]}>
      <Text style={s.h3}>Wie gut sitzt „{topic.title}“?</Text>
      <Text style={s.micro}>Folien zu und kurz aus dem Kopf erklären. Dann ehrlich einschätzen.</Text>
      {levels.map((l) => (
        <Pressable
          key={l.level}
          accessibilityRole="button"
          onPress={() => {
            tap(l.level === "ok" ? "success" : "light");
            update((prev) => planStudy(rateTopic(prev, examId, topicId, l.level, today)).state);
            close(l.label + ": " + l.text);
          }}
          style={{ padding: 12, borderRadius: 12, borderWidth: 1, borderColor: l.color + "66", backgroundColor: "#141417" }}
        >
          <Text style={{ color: l.color, fontWeight: "700", fontSize: 14 }}>{l.label}</Text>
          <Text style={[s.micro, { marginTop: 2 }]}>{l.text}</Text>
        </Pressable>
      ))}
      <Pressable accessibilityRole="button" onPress={() => close("")} hitSlop={6}>
        <Text style={[s.link, { color: C.muted }]}>Später</Text>
      </Pressable>
    </View>
  );
}
