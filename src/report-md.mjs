import {
  COPY,
  controlLabel,
  controlSummary,
  costFields,
  declaredFields,
  failureFields,
  githubUrl,
  parcelFields,
  restartText,
  resumedText,
  seizureFields,
  timeFields,
} from "./report-model.mjs";

// One value becomes one line of inert text: no markup, table cells, HTML or bare-URL autolinks.
export function escapeMd(value) {
  return String(value ?? "")
    .replaceAll(/[\r\n\u2028\u2029]+/g, " ")
    .replaceAll(/[\\`*_{}[\]()#|~!&@]/g, "\\$&")
    // Entities rather than backslashes, so no raw tag is left even for a naive reader.
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("://", "\\://")
    .replaceAll(/www\./gi, (match) => `${match.slice(0, 3)}\\.`)
    .replace(/^(\s{0,3}\d{1,9})([.)])/, "$1\\$2")
    .replace(/^(\s{0,3})([-+=])/, "$1\\$2");
}

const fieldLines = (fields) => fields.map(([label, value]) => `- ${label}: ${escapeMd(value)}`);

function link(url) {
  const href = githubUrl(url);
  if (!href) return "- PR: no GitHub link on file";
  const target = href.replaceAll("(", "%28").replaceAll(")", "%29");
  return `- [Open the PR](${target})`;
}

function notice(parcel, kind, fields) {
  return [
    `### ${escapeMd(kind)}: ${escapeMd(parcel.title || parcel.id)}`,
    "",
    `**${escapeMd(parcel.outcome)}**`,
    "",
    ...fieldLines([...parcelFields(parcel), ...fields]),
    link(parcel.url),
  ].join("\n");
}

const seizedNotice = (parcel) => notice(parcel, COPY.seized, seizureFields(parcel));

// Nothing inside a fence is markup, as long as the fence is longer than any run of backticks in the text.
function codeBlock(text) {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}text\n${text}\n${fence}`;
}

function heldNotice(parcel) {
  const { failure } = parcel;
  const fields = [["Reason", parcel.reason || "no reason recorded"], ...(failure ? failureFields(failure) : [])];
  const text = notice(parcel, "Held", fields);
  return failure?.tail ? `${text}\n\n${codeBlock(failure.tail)}` : text;
}

function restNotice(parcel) {
  if (parcel.outcome === "DECLARED") return notice(parcel, "Declared", declaredFields(parcel));
  return notice(parcel, "Passed", [["Result", "nothing found"]]);
}

const controlNotice = (item) => notice(item, controlLabel(item), []);

const orElse = (items, empty) => (items.length > 0 ? items.join("\n\n") : empty);

const bullets = (items) => items.map((item) => `- ${escapeMd(item)}`).join("\n");

const section = (heading, body) => `## ${heading}\n\n${body}`;

export function renderMarkdown(model) {
  const { meta, seized, held, wrong, rest, controls, cost, restarts } = model;
  const needs = [...seized.map(seizedNotice), ...held.map(heldNotice)];
  const controlBody = [
    COPY.controlsNote,
    controlSummary(controls),
    orElse(controls.items.map(controlNotice), COPY.noControls),
  ].join("\n\n");
  const restartBody = [restartText(restarts.count), bullets(restarts.resumed.map(resumedText))];
  const header = fieldLines([
    ["Form number", meta.shiftId],
    ["Mode", meta.mode],
    ["Shift length (hours)", meta.hours],
    ["Clocked out", meta.finishedReason],
    ...timeFields(model.time),
  ]).join("\n");
  const blocks = [
    `# ${COPY.title}: ${COPY.subtitle}`,
    meta.recorded ? `> **${COPY.recorded}**` : "",
    header,
    model.time.paced ? COPY.paced : "",
    `**${escapeMd(model.verdict)}**`,
    section(COPY.needs, `${COPY.openQuestions}\n\n${orElse(needs, COPY.noNeeds)}`),
    section(COPY.wrong, wrong.length > 0 ? bullets(wrong) : COPY.noWrong),
    section(COPY.rest, orElse(rest.map(restNotice), COPY.noRest)),
    section(COPY.controls, controlBody),
    section(COPY.cost, fieldLines(costFields(cost)).join("\n")),
    section(COPY.restarts, restartBody.filter(Boolean).join("\n\n")),
  ];
  return `${blocks.filter(Boolean).join("\n\n")}\n`;
}
