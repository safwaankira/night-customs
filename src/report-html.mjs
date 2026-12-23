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

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export const escapeHtml = (value) => String(value ?? "").replaceAll(/[&<>"']/g, (c) => ENTITIES[c]);

const INK = {
  SEIZED: "#9b1c1c",
  HELD: "#7d4a00",
  "GREEN CHANNEL": "#1f5c2e",
  DECLARED: "#3d5468",
};

const CSS = `
*{box-sizing:border-box}
body{margin:0;padding:12px;background:#b9b9b6;color:#1f1d1a;font-family:ui-monospace,"Courier New",Courier,monospace;font-size:15px;line-height:1.45;overflow-wrap:anywhere}
.paper{max-width:820px;margin:0 auto;padding:16px;background:#fbf7ec;border:1px solid #6f6a60;box-shadow:0 1px 4px rgba(0,0,0,.35)}
h1,h2,h3{font-family:Georgia,"Times New Roman",serif;line-height:1.2}
h1{margin:0;font-size:26px;letter-spacing:.08em}
h2{margin:28px 0 8px;font-size:20px;border-bottom:2px solid #1f1d1a}
h3{margin:0 0 8px;font-size:17px}
.sub{margin:2px 0 12px;font-family:Georgia,"Times New Roman",serif;font-style:italic}
.boxes{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr));margin:0;border-top:1px solid #1f1d1a;border-left:1px solid #1f1d1a}
.boxes div{padding:4px 8px;border-right:1px solid #1f1d1a;border-bottom:1px solid #1f1d1a}
dt{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#4f4a43}
dd{margin:0;white-space:pre-wrap}
pre{margin:8px 0;padding:8px;border:1px solid #6f6a60;white-space:pre-wrap;font-size:12px}
.verdict{margin:16px 0;padding:10px;border:3px double #1f1d1a;font-size:19px;font-family:Georgia,"Times New Roman",serif}
.recorded{margin:0 0 12px;padding:8px;border:3px solid #9b1c1c;color:#9b1c1c;font-weight:bold}
.notice{margin:0 0 16px;padding:10px;border:1px solid #1f1d1a}
.stamp{display:block;max-width:100%;margin:0 0 8px auto;transform:rotate(-4deg)}
a{color:#174a86}
@page{size:A4;margin:12mm}
@media print{body{background:#fff;padding:0;font-size:11pt}.paper{max-width:none;border:0;box-shadow:none;padding:0}.notice{break-inside:avoid}h2,h3{break-after:avoid}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
`;

function stamp(outcome) {
  const ink = INK[outcome] ?? INK.HELD;
  const label = escapeHtml(outcome);
  return `<svg class="stamp" width="180" height="56" viewBox="0 0 180 56" role="img" aria-label="Stamp: ${label}">
<g fill="none" stroke="${ink}"><rect x="2" y="2" width="176" height="52" rx="4" stroke-width="3"/><rect x="8" y="8" width="164" height="40" rx="2" stroke-width="1"/></g>
<text x="90" y="35" text-anchor="middle" fill="${ink}" font-family="ui-monospace,Courier,monospace" font-size="19" font-weight="bold">${label}</text></svg>`;
}

const boxes = (fields) =>
  `<dl class="boxes">${fields
    .map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`)
    .join("")}</dl>`;

function link(url) {
  const href = githubUrl(url);
  return href
    ? `<p><a href="${escapeHtml(href)}">Open the PR</a></p>`
    : "<p>No GitHub link on file.</p>";
}

function notice(parcel, kind, body) {
  return `<article class="notice">${stamp(parcel.outcome)}
<h3>${escapeHtml(kind)}: ${escapeHtml(parcel.title || parcel.id)}</h3>
${boxes(parcelFields(parcel))}
${body}${link(parcel.url)}</article>`;
}

const seizedNotice = (parcel) => notice(parcel, COPY.seized, boxes(seizureFields(parcel)));

function heldNotice(parcel) {
  const { failure } = parcel;
  const fields = [["Reason", parcel.reason || "no reason recorded"], ...(failure ? failureFields(failure) : [])];
  const tail = failure?.tail ? `<pre><code>${escapeHtml(failure.tail)}</code></pre>` : "";
  return notice(parcel, "Held", `${boxes(fields)}${tail}`);
}

function restNotice(parcel) {
  if (parcel.outcome === "DECLARED") return notice(parcel, "Declared", boxes(declaredFields(parcel)));
  return notice(parcel, "Passed", "<p>nothing found</p>");
}

const controlNotice = (item) => notice(item, controlLabel(item), "");

const orElse = (items, empty) => (items.length > 0 ? items.join("\n") : `<p>${escapeHtml(empty)}</p>`);

const bullets = (items) => items.map((item) => `<li>${escapeHtml(item)}</li>`).join("");

const section = (id, heading, body) =>
  `<section aria-labelledby="${id}"><h2 id="${id}">${escapeHtml(heading)}</h2>\n${body}</section>`;

function sections(model) {
  const { seized, held, wrong, rest, controls, cost, restarts } = model;
  const needs = [...seized.map(seizedNotice), ...held.map(heldNotice)];
  const wrongBody = wrong.length > 0 ? `<ul>${bullets(wrong)}</ul>` : `<p>${COPY.noWrong}</p>`;
  const controlBody = `<p>${COPY.controlsNote}</p>
<p>${controlSummary(controls)}</p>
${orElse(controls.items.map(controlNotice), COPY.noControls)}`;
  const restartBody = `<p>${restartText(restarts.count)}</p><ul>${bullets(restarts.resumed.map(resumedText))}</ul>`;
  return [
    section("needs", COPY.needs, `<p>${escapeHtml(COPY.openQuestions)}</p>\n${orElse(needs, COPY.noNeeds)}`),
    section("wrong", COPY.wrong, wrongBody),
    section("rest", COPY.rest, orElse(rest.map(restNotice), COPY.noRest)),
    section("controls", COPY.controls, controlBody),
    section("cost", COPY.cost, boxes(costFields(cost))),
    section("restarts", COPY.restarts, restartBody),
  ].join("\n");
}

export function renderHtml(model) {
  const { meta } = model;
  const banner = meta.recorded ? `<p class="recorded">${COPY.recorded}</p>\n` : "";
  const header = boxes([
    ["Form number", meta.shiftId],
    ["Mode", meta.mode],
    ["Shift length (hours)", meta.hours],
    ["Clocked out", meta.finishedReason],
    ...timeFields(model.time),
  ]);
  const paced = model.time.paced ? `\n<p>${COPY.paced}</p>` : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${COPY.title}: ${escapeHtml(meta.shiftId)}</title>
<style>${CSS}</style>
</head>
<body>
<div class="paper">
<header>
${banner}<h1>${COPY.title}</h1>
<p class="sub">${COPY.subtitle}</p>
${header}${paced}
</header>
<main>
<p class="verdict">${escapeHtml(model.verdict)}</p>
${sections(model)}
</main>
</div>
</body>
</html>
`;
}
