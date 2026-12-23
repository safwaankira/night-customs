import {
  COPY,
  controlLabel,
  costFields,
  githubUrl,
  restartText,
  resumedText,
  seizureFields,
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
    ...fieldLines([["Parcel", parcel.id], ["Repository", parcel.repo || "not recorded"], ...fields]),
    link(parcel.url),
  ].join("\n");
}

const seizedNotice = (parcel) => notice(parcel, "Seizure notice", seizureFields(parcel));

const heldNotice = (parcel) =>
  notice(parcel, "Held", [["Reason", parcel.reason || "no reason recorded"]]);

function restNotice(parcel) {
  if (parcel.outcome === "DECLARED") {
    return notice(parcel, "Declared", [
      ["Goods declared", parcel.claim?.changedBehaviour || "not recorded"],
      ["What the traveller declared", parcel.quote || "not recorded"],
    ]);
  }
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
    `${controls.correct} of ${controls.total} controls judged correctly.`,
    orElse(controls.items.map(controlNotice), COPY.noControls),
  ].join("\n\n");
  const restartBody = [restartText(restarts.count), bullets(restarts.resumed.map(resumedText))];
  const header = fieldLines([
    ["Form number", meta.shiftId],
    ["Mode", meta.mode],
    ["Shift length (hours)", meta.hours],
    ["Clocked out", meta.finishedReason],
  ]).join("\n");
  const blocks = [
    `# ${COPY.title}: ${COPY.subtitle}`,
    meta.recorded ? `> **${COPY.recorded}**` : "",
    header,
    `**${escapeMd(model.verdict)}**`,
    section(COPY.needs, orElse(needs, COPY.noNeeds)),
    section(COPY.wrong, wrong.length > 0 ? bullets(wrong) : COPY.noWrong),
    section(COPY.rest, orElse(rest.map(restNotice), COPY.noRest)),
    section(COPY.controls, controlBody),
    section(COPY.cost, fieldLines(costFields(cost)).join("\n")),
    section(COPY.restarts, restartBody.filter(Boolean).join("\n\n")),
  ];
  return `${blocks.filter(Boolean).join("\n\n")}\n`;
}
