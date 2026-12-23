// The only place an outcome is decided. Rules decide, models never do.

export const OUTCOMES = Object.freeze({ green: "GREEN CHANNEL", declared: "DECLARED", seized: "SEIZED", held: "HELD" });

const held = (reason) => ({ outcome: OUTCOMES.held, reason });

function brokenStage({ unpack, desk, inspection }) {
  if (unpack?.ok !== true) return unpack?.reason || "could not open the parcel";
  if (desk?.ok !== true) return desk?.error || "the desk gave no readable answer";
  if (inspection?.kind !== "nothing" && inspection?.kind !== "exhibit") {
    return inspection?.reason || "the inspection did not finish";
  }
  return null;
}

function judged({ appeal, xray }) {
  if (appeal?.verdict === "declared") return { outcome: OUTCOMES.declared, reason: "the description declares it" };
  if (appeal?.verdict !== "undeclared") return held(appeal?.reason || "the appeal was not decided");
  if (xray?.status === "clean") return { outcome: OUTCOMES.seized, reason: "proven, undeclared and x-ray clean" };
  return held(`x-ray: ${xray?.status ?? "missing"}`);
}

export function stampParcel(facts = {}) {
  const problem = brokenStage(facts);
  if (problem) return held(problem);
  if (facts.inspection.kind === "nothing") return { outcome: OUTCOMES.green, reason: "nothing found" };
  if (facts.scales?.accepted !== true) return held(facts.scales?.voidReason || "the exhibit was not weighed");
  return judged(facts);
}
