import { createRequire as __drillmasterRequire } from 'node:module'; const require = __drillmasterRequire(import.meta.url);
import {
  CONDITION_KEYWORDS,
  DotDrillmasterResolver,
  LABEL_NAME,
  MEASURE_COLORS,
  MIGRATION_STAGE_GUID,
  MIGRATION_STEP_GUID,
  NodeWaitingHooks,
  OWNER_FRICTION,
  SEMVER,
  UPGRADE_SKILL,
  UPGRADE_WAIT_MS,
  VERSION,
  WAITING_PRESENCE_FOLDER,
  addBuckets,
  buildOf,
  compareVersions,
  conditionText,
  currentMeasureName,
  drillmasterHome,
  drillmasterServerAt,
  foldState,
  guidFromSeed,
  heldBecause,
  isOldMeasureName,
  isStagingEvent,
  keepLocalPin,
  localPin,
  markWhenFree,
  ownBuild,
  pinStanding,
  projectServerInfoFile,
  projectToServe,
  readProjectServerInfo,
  refOfGuid,
  refusesPinMove,
  runningProjectServerOf,
  stepName,
  stepRef,
  toSemver,
  upgradeEnded,
  wayForward,
  workflowOfWorkItem,
  writtenBeforeMeasuresWereJudged
} from "./chunk-2OR7AP63.js";

// src/projectServer.ts
import { spawn as spawn3 } from "node:child_process";
import { createRequire } from "node:module";
import os3 from "node:os";
import path9 from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// src/adapters/repositoryPublisher.ts
import path2 from "node:path";

// src/core/repositoryLayout.ts
import { createHash } from "node:crypto";
var LAYOUT = 3;
var FIRST_VERSION_OF_LAYOUT = "0.30.0";
var itemBranch = (workItemId) => `drillmaster/${workItemId}`;
var pinFile = (folder) => `${folder}/drillmaster.json`;
var versionsFolder = (folder) => `${folder}/workflows`;
var versionFile = (folder, version) => `${versionsFolder(folder)}/${toSemver(version)}.json`;
var layoutOneWorkflowFile = (folder) => `${folder}/workflow.json`;
var itemFolder = (folder, workItemId) => `${folder}/items/${workItemId}`;
var artifactFile = (folder, workItemId, name) => `${itemFolder(folder, workItemId)}/artifacts/${name}`;
var workflowJson = (workflow) => JSON.stringify(workflow, null, 2) + "\n";
var gitBlobId = (content) => {
  const bytes = typeof content === "string" ? Buffer.from(content, "utf8") : content;
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
};
var versionOfFile = (folder, filePath) => {
  const prefix = `${versionsFolder(folder)}/`;
  if (!filePath.startsWith(prefix) || !filePath.endsWith(".json")) return void 0;
  const version = filePath.slice(prefix.length, -".json".length);
  return /^\d+\.\d+\.\d+$/.test(version) ? version : void 0;
};
var highestVersion = (folder, paths) => paths.map((filePath) => versionOfFile(folder, filePath)).filter((version) => version !== void 0).sort(compareVersions).at(-1);
var RETROSPECTIVE_TYPES = /* @__PURE__ */ new Set(["retrospective_ran", "retrospective_noted", "retrospective_planned", "plan_decided", "owner_decided"]);
var OWNER_TYPES = /* @__PURE__ */ new Set(["owner_asked", "owner_commented", "owner_words_judged"]);
var workItemOf = (event) => "work_item_id" in event && event.work_item_id ? event.work_item_id : void 0;
var dayOf = (at) => {
  const time = new Date(at);
  return Number.isNaN(time.getTime()) ? at.slice(0, 10) : time.toISOString().slice(0, 10);
};
function eventFolder(event) {
  const workItemId = workItemOf(event);
  if (workItemId) return `items/${workItemId}/${event.type === "work_trace" ? "traces" : "events"}`;
  if (isStagingEvent(event)) return "staged";
  if (event.type === "project_initialized" || event.type === "workflow_changed") return "workflow";
  if (RETROSPECTIVE_TYPES.has(event.type) && "retro_id" in event && event.retro_id) return `retrospectives/${event.retro_id}`;
  if (OWNER_TYPES.has(event.type)) return "owner";
  if (event.type === "session_registered" || event.type === "session_transcript") return "sessions";
  if (event.type === "work_trace") return `traces/${dayOf(event.at)}`;
  return "drillmaster";
}
var eventFile = (folder, writer, event) => `${folder}/${eventFolder(event)}/${writer}.jsonl`;
var isComplete = (item, deliveredBeforeJudging = /* @__PURE__ */ new Set()) => item.status !== "active" && item.post_mortems.includes("agent") && (item.status === "abandoned" || item.measures_judged || deliveredBeforeJudging.has(item.work_item_id));
var deliveredBeforeJudgingOf = (events) => new Set(events.flatMap((event) => event.type === "work_item_delivered" && writtenBeforeMeasuresWereJudged(event.drillmaster_version) ? [event.work_item_id] : []));
var toJsonl = (lines) => lines.map((line) => JSON.stringify(line)).join("\n") + (lines.length ? "\n" : "");
var holdsWorkflow = (event) => (event.type === "project_initialized" || event.type === "workflow_changed") && Boolean(event.workflow);
function versionFilesOf(events, folder, versionBlobs) {
  const files = {};
  for (const event of events) {
    if (!holdsWorkflow(event)) continue;
    const filePath = versionFile(folder, event.workflow.version);
    if (!versionBlobs.has(filePath) && !(filePath in files)) files[filePath] = workflowJson(event.workflow);
  }
  return files;
}
function filesOfWriter(events, state, folder, writer, versionBlobs = /* @__PURE__ */ new Map()) {
  const ours = events.filter((event) => (event.writer ?? writer) === writer);
  const versions = versionFilesOf(events, folder, versionBlobs);
  const blobOfVersion = (filePath) => versionBlobs.get(filePath) ?? (versions[filePath] === void 0 ? void 0 : gitBlobId(versions[filePath]));
  const lineOf = (event) => {
    if (!holdsWorkflow(event)) return event;
    const filePath = versionFile(folder, event.workflow.version);
    if (blobOfVersion(filePath) !== gitBlobId(workflowJson(event.workflow))) return event;
    const { workflow: _workflow, ...rest } = event;
    return { ...rest, workflow_file: filePath.slice(folder.length + 1) };
  };
  const linesByFile = /* @__PURE__ */ new Map();
  for (const event of ours) {
    const filePath = eventFile(folder, writer, event);
    linesByFile.set(filePath, [...linesByFile.get(filePath) ?? [], lineOf(event)]);
  }
  const filesUnder = (prefix) => Object.fromEntries([...linesByFile].filter(([filePath]) => filePath.startsWith(prefix)).map(([filePath, lines]) => [filePath, toJsonl(lines)]));
  const project = Object.fromEntries([...linesByFile].filter(([filePath]) => !filePath.startsWith(`${folder}/items/`)).map(([filePath, lines]) => [filePath, toJsonl(lines)]));
  const deliveredBeforeJudging = deliveredBeforeJudgingOf(events);
  const items = Object.values(state.workItems).map((item) => ({
    item,
    branch: itemBranch(item.work_item_id),
    folder: itemFolder(folder, item.work_item_id),
    files: filesUnder(`${itemFolder(folder, item.work_item_id)}/`),
    artifacts: artifactsOf(ours, item.work_item_id),
    complete: isComplete(item, deliveredBeforeJudging)
  }));
  return { project, versions, items: items.filter((entry) => Object.keys(entry.files).length > 0) };
}
var isStaleOnMain = (folder, writer, made) => (filePath) => filePath === layoutOneWorkflowFile(folder) || filePath.startsWith(`${folder}/`) && !filePath.startsWith(`${folder}/items/`) && filePath.endsWith(`/${writer}.jsonl`) && !(filePath in made);
var isStaleInItem = (itemFolderPath, writer, made) => (filePath) => filePath.startsWith(`${itemFolderPath}/`) && filePath.endsWith(`/${writer}.jsonl`) && !(filePath in made);
var layoutOfPin = (pinText) => {
  if (!pinText) return void 0;
  const layout = JSON.parse(pinText).layout;
  return typeof layout === "number" ? layout : 1;
};
function isPublishMoment(event) {
  switch (event.type) {
    case "gate_verdict":
    case "step_skip_decided":
      return event.accepted && (event.redo === true || event.done || event.next.stage !== event.stage);
    case "project_initialized":
    case "workflow_changed":
    case "retrospective_ran":
    case "work_item_delivered":
    case "work_item_abandoned":
    case "work_item_stopped":
    case "post_mortem_written":
    case "measures_judged":
    case "retrospective_noted":
    case "stage_noted":
    case "stage_advised":
    case "work_item_updated":
    case "redo_queued":
    case "work_item_goto":
    case "work_item_edited":
    case "change_staged":
    case "stage_rebased":
    case "stage_handed_in":
    case "stage_decided":
    case "stage_dropped":
    // Another machine goes on from them (round 39, D9, D12).
    case "stage_hand_in_refused":
    case "stage_overruled":
      return true;
    default:
      return false;
  }
}
var mergeMessage = (state, item) => item.status === "abandoned" ? `${item.work_item_id} (${item.issue}): abandoned ${abandonedWhere(state, item)} on workflow ${item.workflow_version}: ${(item.abandoned?.why ?? "").trim().split("\n")[0].trim()}` : `${item.work_item_id} (${item.issue}): delivered ${item.pr ? `as ${item.pr} ` : ""}on workflow ${item.workflow_version}, ${item.rejections} gate rejection${item.rejections === 1 ? "" : "s"}`;
var abandonedWhere = (state, item) => item.abandoned?.stage == null ? "past its last step" : `at ${stepRef(workflowOfWorkItem(state, item), item.abandoned)}`;
var artifactsOf = (events, workItemId) => events.flatMap(
  (event) => (event.type === "work_reported" || event.type === "gate_submitted" || event.type === "work_item_delivered") && event.work_item_id === workItemId ? event.artifacts ?? [] : []
);

// src/core/deprecated/inputs.ts
var isYesNoInput = (input) => input.options.length === 2 && input.options.some((option) => option.value === "yes") && input.options.some((option) => option.value === "no");
var optionLabelGuid = (inputGuid, option) => guidFromSeed(`label:${inputGuid}:${option}`);
var validName = (text) => {
  const name = text.replace(/[^\w-]+/g, "_").replace(/^[^A-Za-z_]/, "_$&");
  return LABEL_NAME.test(name) ? name : `_${name}`;
};
var asSentence = (text) => /[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`;
var optionLabelDescription = (optionDescription, instruction, options) => [asSentence(optionDescription), instruction.trim(), `One of: ${options.join(", ")}.`].filter(Boolean).join(" ");
function labelsOfInputs(inputs, earlier = [], listed = []) {
  const taken = /* @__PURE__ */ new Set([...CONDITION_KEYWORDS, ...listed.map((label) => label.name), ...inputs.filter(isYesNoInput).map((input) => input.name)]);
  const optionCounts = /* @__PURE__ */ new Map();
  for (const input of inputs.filter((candidate) => !isYesNoInput(candidate))) for (const option of input.options) optionCounts.set(option.value, (optionCounts.get(option.value) ?? 0) + 1);
  const earlierName = (origin) => earlier.find((label) => label.from_input?.guid === origin.guid && label.from_input.option === origin.option)?.name;
  return inputs.flatMap((input) => {
    if (isYesNoInput(input)) {
      return [{ guid: input.guid, name: input.name, description: input.instruction, from_input: { guid: input.guid, name: input.name } }];
    }
    const values = input.options.map((option) => option.value);
    return input.options.map((option) => {
      const origin = { guid: input.guid, name: input.name, option: option.value, option_description: option.description, instruction: input.instruction };
      const plain = LABEL_NAME.test(option.value) && !taken.has(option.value) && optionCounts.get(option.value) === 1 ? option.value : validName(`${input.name}-${option.value}`);
      const kept = earlierName(origin);
      const name = kept !== void 0 && !taken.has(kept) ? kept : plain;
      taken.add(name);
      return { guid: optionLabelGuid(input.guid, option.value), name, description: optionLabelDescription(option.description, input.instruction, values), from_input: origin };
    });
  });
}

// src/core/deprecated/oldConditions.ts
var InvalidCondition = class extends Error {
};
var SYMBOLS = ["==", "!=", "&&", "||", "!", "(", ")", "[", "]", ","];
function tokenize(text) {
  const tokens = [];
  let at = 0;
  while (at < text.length) {
    const rest = text.slice(at);
    const space = /^\s+/.exec(rest);
    if (space) {
      at += space[0].length;
      continue;
    }
    const name = /^[A-Za-z_][\w-]*/.exec(rest);
    if (name) {
      tokens.push({ type: "name", text: name[0], at });
      at += name[0].length;
      continue;
    }
    const quoted = /^'([^']*)'|^"([^"]*)"/.exec(rest);
    if (quoted) {
      tokens.push({ type: "string", text: quoted[1] ?? quoted[2], at });
      at += quoted[0].length;
      continue;
    }
    const symbol = SYMBOLS.find((candidate) => rest.startsWith(candidate));
    if (!symbol) throw new InvalidCondition(`"${text}": unexpected "${rest[0]}" at ${at + 1}.`);
    tokens.push({ type: "symbol", text: symbol, at });
    at += symbol.length;
  }
  return tokens;
}
function parseOldCondition(text) {
  const tokens = tokenize(text);
  let index = 0;
  const fail = (expected) => {
    const token = tokens[index];
    throw new InvalidCondition(`"${text}": expected ${expected} ${token ? `at "${token.text}" (${token.at + 1})` : "at the end"}.`);
  };
  const peekSymbol = (symbol) => tokens[index]?.type === "symbol" && tokens[index].text === symbol;
  const takeSymbol = (symbol) => peekSymbol(symbol) ? (index++, true) : false;
  const takeString = () => tokens[index]?.type === "string" ? tokens[index++].text : fail("a quoted value");
  const parseOr = () => {
    let left = parseAnd();
    while (takeSymbol("||")) left = { kind: "or", left, right: parseAnd() };
    return left;
  };
  const parseAnd = () => {
    let left = parseUnary();
    while (takeSymbol("&&")) left = { kind: "and", left, right: parseUnary() };
    return left;
  };
  const parseUnary = () => {
    if (takeSymbol("!")) return { kind: "not", operand: parseUnary() };
    if (takeSymbol("(")) {
      const inner = parseOr();
      if (!takeSymbol(")")) fail('")"');
      return inner;
    }
    return parseComparison();
  };
  const parseComparison = () => {
    const input = tokens[index]?.type === "name" ? tokens[index++].text : fail("an input name");
    if (takeSymbol("==")) return { kind: "compare", input, op: "==", values: [takeString()] };
    if (takeSymbol("!=")) return { kind: "compare", input, op: "!=", values: [takeString()] };
    if (tokens[index]?.type === "name" && tokens[index].text === "in") {
      index++;
      if (!takeSymbol("[")) fail('"["');
      const values = [takeString()];
      while (takeSymbol(",")) values.push(takeString());
      if (!takeSymbol("]")) fail('"]"');
      return { kind: "compare", input, op: "in", values };
    }
    return fail("==, != or in");
  };
  if (tokens.length === 0) throw new InvalidCondition("A condition is empty.");
  const condition = parseOr();
  if (index < tokens.length) fail("&&, || or the end");
  return condition;
}

// src/core/deprecated/conditionLabels.ts
function literalOf(labels, input, value) {
  const yesNo = labels.find((label) => (label.from_input?.name ?? label.name) === input && label.from_input?.option === void 0);
  if (yesNo) return value === "yes" ? { kind: "label", name: yesNo.name } : { kind: "not", operand: { kind: "label", name: yesNo.name } };
  const option = labels.find((label) => label.from_input?.name === input && label.from_input.option === value);
  return { kind: "label", name: option?.name ?? validName(`${input}-${value}`) };
}
var negate = (condition) => condition.kind === "not" ? condition.operand : { kind: "not", operand: condition };
function convert(old, labels) {
  switch (old.kind) {
    case "compare": {
      const literals = old.values.map((value) => literalOf(labels, old.input, value));
      const any = literals.slice(1).reduce((left, right) => ({ kind: "or", left, right }), literals[0]);
      return old.op === "!=" ? negate(any) : any;
    }
    case "not":
      return negate(convert(old.operand, labels));
    default:
      return { kind: old.kind, left: convert(old.left, labels), right: convert(old.right, labels) };
  }
}
var isOldCondition = (text) => {
  try {
    parseOldCondition(text);
    return true;
  } catch {
    return false;
  }
};
var labelConditionOf = (text, labels) => conditionText(convert(parseOldCondition(text), labels));

// src/core/deprecated/workflow.ts
var shortNameOf = (name) => name.split(/[\s_]+/).filter((word) => word && word !== "per").map((word) => word[0].toUpperCase()).join("").replace(/[^A-Z0-9]/g, "").slice(0, 3) || "M";
var namesOf = (list) => Array.isArray(list) ? list.map((name) => ({ name })) : list;
function migrateWorkflow(raw, previous, report) {
  const parts = (list, what, convert2) => {
    if (list === void 0 || list === null) return [];
    if (!Array.isArray(list)) {
      if (!report) throw new Error(`The ${what}s are not a list.`);
      report(`its ${what}s are not a list, so they are left out`);
      return [];
    }
    return list.flatMap((part, index) => {
      try {
        if (!part || typeof part !== "object") throw new Error("it is not an object");
        return [convert2(part, index)];
      } catch (error) {
        if (!report) throw error;
        report(`${what} ${index + 1} could not be converted (${error instanceof Error ? error.message : String(error)}), so it is left out`);
        return [];
      }
    });
  };
  const { storage: _storage, metrics: oldMetrics, inputs: oldInputs, ...document } = structuredClone(raw);
  const version = toSemver(document.version);
  const used = /* @__PURE__ */ new Set();
  const guidFor = (existing, earlier, seed) => {
    let guid = typeof existing === "string" && existing ? existing : earlier && !used.has(earlier) ? earlier : guidFromSeed(seed);
    for (let attempt = 1; used.has(guid); attempt++) guid = guidFromSeed(`${seed}#${attempt}`);
    used.add(guid);
    return guid;
  };
  const earlierStage = (name) => previous?.stages.find((stage) => stage.name === name);
  const earlierStep = (stageName, name) => earlierStage(stageName)?.steps.find((step) => step.name === name) ?? previous?.stages.flatMap((stage) => stage.steps).find((step) => step.name === name);
  const earlierPolicy = (name) => previous?.policies.find((policy) => policy.name === name);
  const named = (name) => {
    if (typeof name !== "string") throw new Error("it has no name");
    return name;
  };
  const objectiveMeasures = parts(namesOf(document.objective?.measures), "measure of the objective", ({ name }) => currentMeasureName(named(name)));
  const measures = parts(document.measures, "measure", (measure) => ({ ...measure, name: named(measure.name) }));
  const experiments = parts(document.experiments, "experiment", (experiment) => ({ ...experiment, measure: currentMeasureName(named(experiment.measure)), ...isOldMeasureName(experiment.measure) ? { rebaseline: true } : {} }));
  const labels = labelsOfDocument(document, oldInputs ?? oldMetrics, previous, guidFor, parts);
  const labelCondition = (text) => typeof text === "string" && isOldCondition(text) ? labelConditionOf(text, labels.converted) : text;
  const namesOwnerFriction = [...objectiveMeasures, ...experiments.map((experiment) => experiment.measure)].includes(OWNER_FRICTION.name);
  return {
    ...document,
    version,
    ...document.objective ? { objective: { ...document.objective, measures: objectiveMeasures } } : {},
    measures: (namesOwnerFriction && !measures.some((measure) => measure.name === OWNER_FRICTION.name) ? [...measures, { ...OWNER_FRICTION }] : measures).map((measure, index) => ({
      short: shortNameOf(measure.name),
      color: MEASURE_COLORS[index % MEASURE_COLORS.length],
      ...measure
    })),
    stages: parts(document.stages, "stage", (stage) => ({
      ...stage,
      ...stage.if ? { if: labelCondition(stage.if) } : {},
      guid: guidFor(stage.guid, earlierStage(stage.name)?.guid, `stage:${stage.name}`),
      purpose: stage.purpose ?? "",
      steps: parts(stage.steps, `stage ${stage.n ?? stage.name}, step`, ({ update: _update, ...step }) => ({
        ...step,
        ...step.if ? { if: labelCondition(step.if) } : {},
        guid: guidFor(step.guid, earlierStep(stage.name, step.name)?.guid, `step:${stage.name}/${step.name}`),
        instruction: step.instruction ?? "",
        rules: (step.rules ?? []).map((ruleRef) => ruleRef.replace(/^rule\s+/, ""))
      }))
    })),
    policies: parts(document.policies, "policy", (policy) => ({
      ...policy,
      guid: guidFor(policy.guid, earlierPolicy(policy.name)?.guid, `policy:${policy.name}`),
      rules: parts(policy.rules, `policy ${policy.name}, rule`, (rule) => ({
        ...rule,
        guid: guidFor(rule.guid, earlierPolicy(policy.name)?.rules.find((candidate) => candidate.id === rule.id)?.guid, `rule:${policy.name} ${rule.id}`)
      }))
    })),
    labels: labels.all,
    tool_captures: parts(document.tool_captures, "tool capture", (capture) => ({
      ...capture,
      guid: guidFor(capture.guid, previous?.tool_captures.find((candidate) => candidate.name === capture.name)?.guid, `capture:${capture.name}`)
    })),
    experiments: experiments.map((experiment) => ({ hypothesis: "", null_hypothesis: "", baseline_sd: 0, target: null, judge_after: 3, version, ...experiment }))
  };
}
function labelsOfDocument(document, oldInputs, previous, guidFor, parts) {
  if (Array.isArray(document.labels)) {
    const all = parts(document.labels, "label", ({ set_at: _setAt, by: _by, ...label }) => {
      const guid = guidFor(label.guid, previous?.labels.find((candidate) => candidate.name === label.name)?.guid, `label:${label.name}`);
      return { ...label, guid, ...label.from_input ? { from_input: optionOriginOf(label, previous?.labels.find((candidate) => candidate.guid === guid)) } : {} };
    });
    return { all, converted: all.flatMap((label) => label.from_input ? [{ ...label, from_input: label.from_input }] : []) };
  }
  const inputs = parts(oldInputs, "input", ({ at: _at, at_step: _atStep, set_at: _setAt, by: _by, categories, ...input }) => ({
    ...input,
    guid: guidFor(input.guid, previous?.labels.find((label) => label.from_input?.name === input.name)?.from_input?.guid, `metric:${input.name}`),
    options: input.options ?? categories,
    instruction: input.instruction ?? ""
  }));
  const converted = labelsOfInputs(inputs, previous?.labels).map((label) => label.guid === label.from_input.guid ? label : { ...label, guid: guidFor(label.guid, void 0, label.guid) });
  return { all: converted, converted };
}
function optionOriginOf(label, earlier) {
  const origin = label.from_input;
  if (origin.option === void 0 || origin.option_description !== void 0 && origin.instruction !== void 0) return origin;
  const kept = earlier?.from_input;
  if (kept?.guid === origin.guid && kept.option === origin.option && kept.option_description !== void 0 && kept.instruction !== void 0) {
    return { ...origin, option_description: origin.option_description ?? kept.option_description, instruction: origin.instruction ?? kept.instruction };
  }
  const told = label.description.replace(/\s*One of: [^]*$/, "");
  const end = told.search(/[.!?](\s|$)/);
  const [optionDescription, instruction] = end < 0 ? [told, ""] : [told.slice(0, told[end] === "." ? end : end + 1), told.slice(end + 1).trim()];
  return { ...origin, option_description: origin.option_description ?? optionDescription.trim(), instruction: origin.instruction ?? instruction };
}

// src/core/deprecated/before029.ts
var before029 = {
  release: "0.29.0",
  workflow: migrateWorkflow,
  event(event) {
    switch (event.type) {
      case "post_mortem_written":
        return postMortem(event);
      default:
        return event;
    }
  }
};
var asFeedbackList = (value) => {
  if (Array.isArray(value)) return value;
  return typeof value === "string" && value.trim() ? [{ refs: [], text: value }] : [];
};
var inputRefs = (entries) => entries.map((entry) => ({ ...entry, refs: (entry.refs ?? []).map((mention) => mention.ref.startsWith("metric ") ? { ...mention, ref: `input ${mention.ref.slice("metric ".length)}` } : mention) }));
function postMortem(event) {
  const { keep, change, free_text: freeText, experiment_reflections: _reflections, author, measured, judged_through: judgedThrough, ...rest } = event;
  if (author === "drillmaster") {
    return { ...rest, type: "measures_judged", measured: measured ?? [], ...judgedThrough ? { judged_through: judgedThrough } : {} };
  }
  return { ...rest, author, keep: inputRefs(asFeedbackList(keep)), change: inputRefs([...asFeedbackList(change), ...asFeedbackList(freeText)]) };
}

// src/core/deprecated/before031.ts
var before031 = {
  release: "0.31.0",
  workflow: namedWorkflow,
  event(event, versions) {
    if (isStagingEvent(event)) return void 0;
    const before = versions.before(event.workflow_version);
    const after = versions.after(event.workflow_version);
    const ruleGuids = (named) => named.split(", ").map((name) => ruleOf(before, name)?.guid ?? name).join(", ");
    const stepNamed = (number) => {
      const [stage, step] = number.split(".").map(Number);
      return after?.stages.some((candidate) => candidate.n === stage && candidate.steps.some((each) => each.n === step)) ? stepName(after, stage, step) : number;
    };
    const labelNamed = (label) => ({ ...label, name: after?.labels.find((candidate) => candidate.guid === label.guid)?.name ?? label.name });
    switch (event.type) {
      case "gate_verdict":
        return { ...event, ...event.rule ? { rule: ruleGuids(event.rule) } : {}, ...event.missing_redo ? { missing_redo: event.missing_redo.map(stepNamed) } : {} };
      case "gate_submitted":
        return { ...event, self_check: event.self_check.map((check) => ({ ...check, rule: ruleGuids(check.rule) })) };
      case "redo_queued":
        return event.not_queued ? { ...event, not_queued: event.not_queued.map((entry) => ({ ...entry, step: stepNamed(entry.step) })) } : event;
      case "labels_reported":
      case "labels_checked":
        return { ...event, labels: event.labels.map(labelNamed) };
      case "labels_needed": {
        const needer = after && refOfGuid(after, event.needed_by.guid);
        return { ...event, labels: event.labels.map(labelNamed), needed_by: { ...event.needed_by, name: needer?.title ?? event.needed_by.name } };
      }
      default:
        return event;
    }
  }
};
var ruleOf = (workflow, named) => {
  const name = named.trim().replace(/^rule\s+/, "");
  return workflow?.policies.flatMap((policy) => policy.rules.map((rule) => ({ guid: rule.guid, name: `${policy.name} ${rule.id}` }))).find((rule) => rule.name === name);
};
var plainText = (text) => text.replaceAll("{{", "\\{{");
var oneLine = (name) => name.replace(/\s*[\n\r\u2028\u2029]+\s*/g, " ").trim() || "unnamed";
function distinctNames(names) {
  const wanted = names.map(oneLine);
  const given = /* @__PURE__ */ new Set();
  return wanted.map((name) => {
    let free = name;
    for (let count2 = 2; given.has(free) || free !== name && wanted.includes(free); count2++) free = `${name} (${count2})`;
    given.add(free);
    return free;
  });
}
var LABEL_NEVER = /(?<![\w-])never(?![\w-])/g;
function freeNameForNever(labels) {
  let free = "never_";
  for (let count2 = 2; labels.some((label) => label.name === free); count2++) free = `never_${count2}`;
  return free;
}
function namedWorkflow(document, _previous, report) {
  const old = structuredClone(document);
  const neverName = old.labels.some((label) => label.name === "never") ? freeNameForNever(old.labels) : void 0;
  const condition = (text) => text === void 0 ? {} : { if: neverName ? text.replace(LABEL_NEVER, neverName) : text };
  const listed = /* @__PURE__ */ new Set();
  const instructionOf = (step) => {
    const rules = (step.rules ?? []).flatMap((named) => {
      const rule = ruleOf(old, named);
      if (!rule) {
        report(`step "${step.name}" lists rule ${named}, which no policy has, so it is left out`);
        return [];
      }
      listed.add(rule.guid);
      return [`{{${rule.guid}}}`];
    });
    const text = plainText(step.instruction);
    return rules.length ? `${text}${text ? "\n\n" : ""}Policies to follow: ${rules.join(", ")}` : text;
  };
  const stageNames = distinctNames(old.stages.map((stage) => stage.name));
  const stages = old.stages.map((stage, index) => {
    const stepNames = distinctNames(stage.steps.map((step) => step.name));
    return {
      ...stage,
      name: stageNames[index],
      purpose: plainText(stage.purpose),
      ...condition(stage.if),
      steps: stage.steps.map((step, stepIndex) => {
        const { rules: _rules, ...rest } = step;
        return { ...rest, name: stepNames[stepIndex], instruction: instructionOf(step), ...condition(step.if) };
      })
    };
  });
  const policyNames = distinctNames(old.policies.map((policy) => policy.name));
  const policies = old.policies.map((policy, index) => {
    const ruleNames = distinctNames(policy.rules.map((rule) => rule.id));
    return {
      ...policy,
      name: policyNames[index],
      rules: policy.rules.map(({ id: _id, ...rule }, ruleIndex) => ({ ...rule, name: ruleNames[ruleIndex], rule: plainText(rule.rule), verified_by: plainText(rule.verified_by) }))
    };
  });
  const needsMigration = stages.length > 0 && old.policies.some((policy) => policy.rules.length > 0);
  return {
    ...document,
    labels: old.labels.map((label) => label.name === "never" ? { ...label, name: neverName } : label),
    stages: needsMigration ? [...stages, migrationStage(old, listed, stageNames)] : stages,
    policies
  };
}
function migrationStage(old, listed, stageNames) {
  const names = distinctNames([...stageNames, "migration (please delete)"]);
  const rules = old.policies.flatMap((policy) => policy.rules.map((rule) => `- ${plainText(oneLine(`${policy.name} ${rule.id}`))}: {{${rule.guid}}}${listed.has(rule.guid) ? "" : " (used by no other step)"}`));
  const steps = old.stages.flatMap((stage) => stage.steps.map((step) => `- ${stage.n}.${step.n}: {{${step.guid}}}`));
  return {
    guid: MIGRATION_STAGE_GUID,
    n: old.stages.length + 1,
    name: names.at(-1),
    purpose: "A list from the upgrade to Drillmaster 0.31.0. No work item does this stage. Delete it when the list is used.",
    if: "never",
    steps: [
      {
        guid: MIGRATION_STEP_GUID,
        n: 1,
        name: "replace old references",
        instruction: [
          "Do nothing in this step. It lists the old numbers, so that you can replace them in the other texts",
          "with references. Move each rule that no other step uses to where it belongs, or remove it. Then",
          "delete this stage.",
          "",
          "policies:",
          ...rules,
          ...steps.length ? ["", "steps:", ...steps] : []
        ].join("\n"),
        gate: "self",
        report: []
      }
    ]
  };
}

// src/core/deprecated/before037.ts
var LAST_EVENTS_JUDGED = 200;
var before037 = {
  release: "0.37.0",
  event(event) {
    if (event.type !== "measures_judged" || !event.measured?.length) return event;
    return { ...event, last_events: LAST_EVENTS_JUDGED };
  }
};

// src/core/deprecated/index.ts
var CONVERSIONS = [before029, before031, before037];
var TYPES = {
  project_initialized: true,
  workflow_changed: true,
  session_registered: true,
  session_transcript: true,
  tokens_used: true,
  reviewer_used: true,
  work_item_started: true,
  work_item_resumed: true,
  work_item_updated: true,
  work_item_update_told: true,
  redo_queued: true,
  work_item_goto: true,
  step_skip_requested: true,
  step_skip_decided: true,
  session_bound: true,
  work_trace: true,
  work_reported: true,
  gate_submitted: true,
  gate_verdict: true,
  review_failed: true,
  work_item_delivered: true,
  work_item_abandoned: true,
  work_item_stopped: true,
  take_up_refused: true,
  work_item_edited: true,
  labels_reported: true,
  labels_checked: true,
  labels_needed: true,
  post_mortem_written: true,
  measures_judged: true,
  retrospective_noted: true,
  retrospective_ran: true,
  owner_asked: true,
  owner_commented: true,
  owner_words_judged: true,
  change_staged: true,
  stage_rebased: true,
  stage_handed_in: true,
  stage_decided: true,
  stage_dropped: true,
  stage_noted: true,
  stage_advised: true,
  stage_asked: true,
  stage_ask_answered: true,
  stage_hand_in_refused: true,
  stage_overruled: true,
  deprecated: true
};
function deprecate(written) {
  const text = (value) => typeof value === "string" ? value : void 0;
  const old = written;
  const about = Object.fromEntries(
    Object.entries({ work_item_id: text(old.work_item_id), session_id: text(old.session_id), workflow_version: text(old.workflow_version) }).filter(([, value]) => value !== void 0)
  );
  return { id: written.id, at: written.at, ...written.writer !== void 0 ? { writer: written.writer } : {}, type: "deprecated", was: String(old.type), about, written: old };
}
var SEMVER2 = /^\d+\.\d+\.\d+$/;
var isWorkflowEvent = (event) => event.type === "project_initialized" || event.type === "workflow_changed";
var writtenBefore = (event, release) => !event.drillmaster_version || !SEMVER2.test(event.drillmaster_version) || compareVersions(event.drillmaster_version, release) < 0;
var LogConverter = class {
  constructor(conversions = CONVERSIONS) {
    this.conversions = conversions;
  }
  conversions;
  /** The staging events with no form now, and those made on them, each with the version whose conversion ended it. */
  endedStaging = /* @__PURE__ */ new Map();
  versionsOf = [];
  /** The parts of workflow documents that no conversion could read, for Owner. */
  problems = [];
  all(written) {
    this.versionsOf = [/* @__PURE__ */ new Map(), ...this.conversions.map(() => /* @__PURE__ */ new Map())];
    this.problems = [];
    this.endedStaging.clear();
    const latest = this.conversions.map(() => void 0);
    const documents = /* @__PURE__ */ new Map();
    for (const event of written) {
      if (!isWorkflowEvent(event) || !event.workflow) continue;
      let document = event.workflow;
      const keep = (stage) => {
        const version = versionOf(document);
        if (version !== void 0 && !this.versionsOf[stage].has(version)) this.versionsOf[stage].set(version, document);
      };
      keep(0);
      this.conversions.forEach((conversion, index) => {
        let readable = true;
        if (conversion.workflow && writtenBefore(event, conversion.release)) {
          const converted = this.converted(conversion, document, latest[index]);
          readable = converted !== void 0;
          document = converted ?? document;
        }
        if (readable) latest[index] = document;
        keep(index + 1);
      });
      if (document !== event.workflow) documents.set(event.id, document);
    }
    const convertAll = () => written.map((event) => documents.has(event.id) ? { ...event, workflow: documents.get(event.id) } : this.next(event));
    for (; ; ) {
      const ended = this.endedStaging.size;
      const converted = convertAll();
      if (this.endedStaging.size === ended) return converted;
    }
  }
  /** Whether an event, arriving, changes what others convert to: the log is then converted again as a whole. */
  changesOthers(written) {
    return isWorkflowEvent(written) || isStagingEvent(written) && this.next(written).type === "deprecated";
  }
  next(written) {
    if (isWorkflowEvent(written)) return written;
    if (this.madeOnEnded(written)) return deprecate(written);
    let event = written;
    for (const [index, conversion] of this.conversions.entries()) {
      if (!conversion.event || !writtenBefore(written, conversion.release)) continue;
      try {
        event = conversion.event(event, {
          before: (version) => this.version(index, version),
          after: (version) => this.version(index + 1, version)
        });
      } catch {
        event = void 0;
      }
      if (!event) {
        if (isStagingEvent(written) && written.type !== "stage_dropped") this.endedStaging.set(written.id, conversion.since ?? conversion.release);
        return deprecate(written);
      }
    }
    return Object.hasOwn(TYPES, event.type) ? event : deprecate(written);
  }
  /**
   * Whether a staging event continues a staged change of which a part has no form now. The staged
   * change is dropped as a whole, also what was added to it, its hand-in and Owner's yes to it: that
   * was a yes to all of it. A drop ends it, and so does what is staged after the upgrade.
   */
  madeOnEnded(event) {
    if (!isStagingEvent(event) || event.type === "stage_dropped" || !event.base) return false;
    const since = this.endedStaging.get(event.base);
    if (since === void 0 || !writtenBefore(event, since)) return false;
    this.endedStaging.set(event.id, since);
    return true;
  }
  version(stage, version) {
    return version === void 0 ? void 0 : this.versionsOf[stage]?.get(toSemver(version));
  }
  converted(conversion, document, previous) {
    const report = (problem) => {
      this.problems.push(`workflow ${versionOf(document) ?? "(no version)"}: ${problem}`);
    };
    try {
      return conversion.workflow(document, previous, report);
    } catch (error) {
      report(`it could not be read in the form of ${conversion.release}, so it is used as it was written: ${error instanceof Error ? error.message : String(error)}`);
      return void 0;
    }
  }
};
var versionOf = (document) => document.version === void 0 || document.version === null ? void 0 : toSemver(document.version);
var convertLog = (written) => new LogConverter().all(written);

// src/adapters/gitRepository.ts
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
var GIT_TIMEOUT_MS = 6e4;
var MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
var FETCH_RETRY_MS = 500;
var LOCK_FILE_EXISTS = /Unable to create '(.+\.lock)': File exists/;
var REF_LOCKED = new RegExp(`cannot lock ref|${LOCK_FILE_EXISTS.source}`);
var NO_DETACHED_HOUSEKEEPING = ["-c", "gc.autoDetach=false", "-c", "maintenance.autoDetach=false"];
var NO_HOUSEKEEPING = ["-c", "maintenance.auto=false", "-c", "gc.auto=0"];
var PUSH_ATTEMPTS = 3;
var MAIN = "main";
var MISSING_REF = "0".repeat(40);
var GitError = class extends Error {
};
var BatchReader = class {
  pending = Buffer.alloc(0);
  blobs = [];
  push(chunk) {
    this.pending = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    for (; ; ) {
      const newline = this.pending.indexOf(10);
      if (newline < 0) return;
      const header = this.pending.subarray(0, newline).toString("utf8");
      if (header.endsWith(" missing")) {
        this.blobs.push(void 0);
        this.pending = this.pending.subarray(newline + 1);
        continue;
      }
      const size = Number(header.split(" ")[2]);
      if (!Number.isInteger(size)) throw new GitError(`git cat-file --batch gave an unexpected header: ${header}`);
      if (this.pending.length < newline + 1 + size + 1) return;
      this.blobs.push(Buffer.from(this.pending.subarray(newline + 1, newline + 1 + size)));
      this.pending = this.pending.subarray(newline + 1 + size + 1);
    }
  }
};
var startGit = (args, options) => spawn("git", [...NO_DETACHED_HOUSEKEEPING, ...args], { ...options, env: { ...options.env, LC_ALL: "C", LANGUAGE: "C" }, windowsHide: true });
function gitErrorOf(command, message) {
  const lock = LOCK_FILE_EXISTS.exec(message)?.[1];
  const word = lock ? ` ${path.normalize(lock)} is a lock file. If no Drillmaster server and no git runs for this project, it is left from a git that was ended (a crash, Task Manager, a shutdown): delete it, and the next command works.` : "";
  return new GitError(`${command}: ${message}${word}`);
}
var GitRepository = class {
  constructor(cloneDir, remote, options = {}) {
    this.cloneDir = cloneDir;
    this.remote = remote;
    this.options = options;
  }
  cloneDir;
  remote;
  options;
  gitEnv(env) {
    return { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_AUTHOR_NAME: "Drillmaster", GIT_AUTHOR_EMAIL: "drillmaster@localhost", GIT_COMMITTER_NAME: "Drillmaster", GIT_COMMITTER_EMAIL: "drillmaster@localhost", ...env };
  }
  /** Whether the clone is there. */
  hasClone() {
    return existsSync(path.join(this.cloneDir, "HEAD"));
  }
  git({ args, input, env, allowFailure }) {
    return new Promise((resolve, reject) => {
      const command = `git ${args.join(" ")}`;
      const child = startGit(args, { cwd: existsSync(this.cloneDir) ? this.cloneDir : void 0, env: this.gitEnv(env) });
      const stdout = [];
      const stderr = [];
      let size = 0;
      let failure;
      let settled = false;
      const settle = (ok, why) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const out = { ok, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") };
        if (!ok && !allowFailure) reject(gitErrorOf(command, (out.stderr || why || "").trim()));
        else resolve(out);
      };
      const end = (why) => {
        failure ??= why;
        child.kill();
      };
      const timer = setTimeout(() => end(`timed out after ${(this.options.timeoutMs ?? GIT_TIMEOUT_MS) / 1e3}s`), this.options.timeoutMs ?? GIT_TIMEOUT_MS);
      const collect = (into) => (chunk) => {
        size += chunk.length;
        if (size > MAX_OUTPUT_BYTES) return end(`its output passed ${MAX_OUTPUT_BYTES} bytes`);
        into.push(chunk);
      };
      child.stdout.on("data", collect(stdout));
      child.stderr.on("data", collect(stderr));
      child.on("error", (error) => settle(false, error.message));
      child.on("exit", () => failure && settle(false, failure));
      child.on("close", (code, signal) => settle(code === 0 && !failure, failure ?? `exit ${signal ?? `code ${code}`}`));
      child.stdin.on("error", () => {
      });
      child.stdin.end(input);
    });
  }
  /**
   * Fetches main without writing any ref, so it takes no lock: only into `FETCH_HEAD`, and with no
   * housekeeping. For the pin read at a session's start, in a process Claude Code may end at once.
   * Returns main's commit as that file names it, or undefined when it names none (another fetch in
   * the clone overwrote it meanwhile, or it is torn).
   */
  async fetchMainWithoutLock() {
    await this.git({ args: [...NO_HOUSEKEEPING, "fetch", "--quiet", "--no-prune", "--no-tags", "--refmap=", "origin", `refs/heads/${MAIN}`] });
    await this.options.afterLocklessFetch?.();
    const fetchHead = await readFile(path.join(this.cloneDir, "FETCH_HEAD"), "utf8").catch(() => "");
    const commit = fetchHead.split("\n").find((line) => line.includes(`	branch '${MAIN}' of `))?.split("	")[0];
    if (!commit || !/^[0-9a-f]{40,64}$/.test(commit)) return void 0;
    return await this.tip(commit) ?? void 0;
  }
  /** Clones beside the clone's place and moves it there, so processes that clone at once don't break each other. */
  async ensureClone() {
    if (existsSync(path.join(this.cloneDir, "HEAD"))) return;
    await mkdir(path.dirname(this.cloneDir), { recursive: true });
    const aside = `${this.cloneDir}.${process.pid}-${Math.random().toString(36).slice(2)}`;
    try {
      await this.git({ args: ["clone", "--bare", "--quiet", this.remote, aside] });
      await rename(aside, this.cloneDir).catch((error) => {
        if (!existsSync(path.join(this.cloneDir, "HEAD"))) throw error;
      });
    } finally {
      await rm(aside, { recursive: true, force: true });
    }
  }
  async tip(ref) {
    const { ok, stdout } = await this.git({ args: ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], allowFailure: true });
    return ok ? stdout.trim() : null;
  }
  async treeOf(commit) {
    return (await this.git({ args: ["rev-parse", `${commit}^{tree}`] })).stdout.trim();
  }
  /**
   * The tree of `base` with `entries` written and `removed` taken out: one git call for the whole
   * index, however many files.
   */
  async buildTree(base, entries, removed = []) {
    const indexFile = path.join(os.tmpdir(), `drillmaster-index-${process.pid}-${Math.random().toString(36).slice(2)}`);
    const env = { GIT_INDEX_FILE: indexFile };
    try {
      await this.git({ args: base ? ["read-tree", base] : ["read-tree", "--empty"], env });
      const lines = [...removed.map((filePath) => `0 ${MISSING_REF}	${filePath}`), ...entries.map((entry) => `100644 ${entry.blob}	${entry.path}`)];
      if (lines.length) await this.git({ args: ["update-index", "--index-info"], input: lines.join("\n") + "\n", env });
      return (await this.git({ args: ["write-tree"], env })).stdout.trim();
    } finally {
      await rm(indexFile, { force: true });
    }
  }
  /** Commits the tree on the branch, only if the branch is still where it was (or still missing). */
  async commit(branch, tree, parent, message) {
    const commit = (await this.git({ args: ["commit-tree", tree, ...parent ? ["-p", parent] : [], "-m", message] })).stdout.trim();
    const branchTip = await this.tip(`refs/heads/${branch}`);
    await this.git({ args: ["update-ref", `refs/heads/${branch}`, commit, branchTip ?? MISSING_REF] });
    return commit;
  }
  /**
   * The blobs of these contents, with ids computed here: only contents git doesn't have yet are
   * handed to it, all in one call.
   */
  async blobsOf(contents) {
    const ids = contents.map((content) => gitBlobId(content));
    const unique = [...new Set(ids)];
    if (unique.length === 0) return ids;
    const { stdout } = await this.git({ args: ["cat-file", "--batch-check"], input: unique.join("\n") + "\n" });
    const missing = new Set(stdout.split("\n").filter((line) => line.endsWith(" missing")).map((line) => line.split(" ")[0]));
    if (missing.size === 0) return ids;
    const folder = await mkdtemp(path.join(os.tmpdir(), "drillmaster-blobs-"));
    try {
      const files = [];
      for (const [index, id] of ids.entries()) {
        if (!missing.has(id)) continue;
        missing.delete(id);
        const file = path.join(folder, id);
        await writeFile(file, contents[index]);
        files.push(file);
      }
      await this.git({ args: ["hash-object", "-w", "--no-filters", "--stdin-paths"], input: files.join("\n") + "\n" });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
    return ids;
  }
  /**
   * Writes files on a branch (new branches start from main), and deletes the branch's files under
   * `under` that `stale` matches and that aren't written. Returns false when nothing changed.
   */
  async writeFiles(branch, files, message, deleting) {
    const branchTip = await this.tip(`refs/heads/${branch}`);
    const parent = branchTip ?? await this.tip(`refs/heads/${MAIN}`);
    const paths = Object.keys(files);
    const blobs = await this.blobsOf(Object.values(files));
    const entries = paths.map((filePath, index) => ({ path: filePath, blob: blobs[index] }));
    const removed = deleting && parent ? (await this.filesUnder(parent, deleting.under)).map((file) => file.path).filter((filePath) => deleting.stale(filePath) && !(filePath in files)) : [];
    const tree = await this.buildTree(parent, entries, removed);
    if (parent && branchTip && tree === await this.treeOf(parent)) return false;
    await this.commit(branch, tree, parent, message);
    return true;
  }
  /** The files under `folder` on a ref (all of them without a folder), with their blob ids. */
  async filesUnder(ref, folder) {
    const { stdout } = await this.git({ args: ["ls-tree", "-r", ref, ...folder ? ["--", folder] : []] });
    return stdout.split("\n").filter(Boolean).map((line) => {
      const [meta, filePath] = line.split("	");
      return { path: filePath, blob: meta.split(" ")[2] };
    });
  }
  /** One commit on main that adds the branch's `folder`, as it is on the branch. */
  async squashMerge(branch, folder, message) {
    const branchTip = await this.tip(`refs/heads/${branch}`);
    if (!branchTip) throw new GitError(`There is no branch ${branch} to merge.`);
    const mainTip = await this.tip(`refs/heads/${MAIN}`);
    const tree = await this.buildTree(mainTip, await this.filesUnder(branchTip, folder));
    if (mainTip && tree === await this.treeOf(mainTip)) return;
    await this.commit(MAIN, tree, mainTip, message);
  }
  /** Pushes a branch as it is: false when the remote refused it, because it moved on. */
  async tryPush(branch) {
    const pushed = await this.git({ args: ["push", "--quiet", "origin", `refs/heads/${branch}:refs/heads/${branch}`], allowFailure: true });
    return pushed.ok;
  }
  /**
   * Pushes a branch. When the remote moved on (another machine pushed), the files this writer owns
   * are laid on top of the remote's branch and pushed again: writers never share an event file, so
   * this never conflicts. Files `addOnly` matches (version files, which writers share) are added
   * only where the remote lacks them; the remote's files that `stale` matches and this branch no
   * longer has are deleted. `afterFetch` runs once the remote's branch is fetched again, before
   * anything is laid on it: what it throws stops the push.
   */
  async push(branch, ownsFile, { afterFetch, ...onTop } = {}) {
    for (let attempt = 1; attempt <= PUSH_ATTEMPTS; attempt++) {
      const pushed = await this.git({ args: ["push", "--quiet", "origin", `refs/heads/${branch}:refs/heads/${branch}`], allowFailure: true });
      if (pushed.ok) return;
      const fetched = await this.git({ args: ["fetch", "--quiet", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`], allowFailure: true });
      if (!fetched.ok || !await this.tip(`refs/remotes/origin/${branch}`) || !await this.tip(`refs/heads/${branch}`)) throw new GitError(`Could not push ${branch}: ${pushed.stderr.trim()}`);
      await afterFetch?.();
      if (!await this.layOnTop(branch, ownsFile, onTop)) return;
    }
    throw new GitError(`Could not push ${branch} after ${PUSH_ATTEMPTS} attempts.`);
  }
  /**
   * Makes the local branch the fetched remote one with this writer's own files on top, as `push`
   * says, and pushes nothing. False when the remote has them all: the local branch is then the remote's.
   */
  async layOnTop(branch, ownsFile, { addOnly, stale } = {}) {
    const remoteTip = await this.tip(`refs/remotes/origin/${branch}`);
    const localTip = await this.tip(`refs/heads/${branch}`);
    if (!remoteTip || !localTip) throw new GitError(`There is no fetched and local ${branch} to bring together.`);
    const local = await this.filesUnder(localTip);
    const localPaths = new Set(local.map((file) => file.path));
    const remotePaths = new Set((await this.filesUnder(remoteTip)).map((file) => file.path));
    const ours = local.filter((file) => ownsFile(file.path) || addOnly?.(file.path) && !remotePaths.has(file.path));
    const removed = stale ? [...remotePaths].filter((filePath) => stale(filePath) && !localPaths.has(filePath)) : [];
    const tree = await this.buildTree(remoteTip, ours, removed);
    const missing = tree !== await this.treeOf(remoteTip);
    const commit = missing ? (await this.git({ args: ["commit-tree", tree, "-p", remoteTip, "-m", `Drillmaster: ${branch} on top of the remote`] })).stdout.trim() : remoteTip;
    await this.git({ args: ["update-ref", `refs/heads/${branch}`, commit] });
    return missing;
  }
  async deleteBranch(branch) {
    await this.git({ args: ["update-ref", "-d", `refs/heads/${branch}`], allowFailure: true });
    await this.git({ args: ["push", "--quiet", "origin", "--delete", branch], allowFailure: true });
  }
  /**
   * Fetches every branch. A fetch that met a ref another git process held (two fetches in one clone,
   * or a stopped server's git still finishing its write) is tried once more, a moment later.
   */
  async fetch() {
    const fetch2 = () => this.git({ args: ["fetch", "--quiet", "--prune", "origin", "+refs/heads/*:refs/remotes/origin/*"] });
    try {
      await fetch2();
    } catch (error) {
      if (!(error instanceof GitError) || !REF_LOCKED.test(error.message)) throw error;
      await this.options.beforeFetchRetry?.();
      await new Promise((resolve) => setTimeout(resolve, FETCH_RETRY_MS));
      await fetch2();
    }
  }
  /** The text of every `.jsonl` file under `folder`, on every local and fetched branch. */
  async readJsonlFiles(folder) {
    return (await this.readJsonlEntries(folder)).map((entry) => entry.text);
  }
  /**
   * Every `.jsonl` file under `folder`, with its path and text, on every local and fetched branch
   * (only the fetched ones with `remoteOnly`), each blob once. The refs are listed once with their
   * commit ids and read by id, so a ref a fetch prunes meanwhile doesn't break the read. `strict`:
   * any git error throws, instead of skipping that ref (issue #68).
   */
  async readJsonlEntries(folder, { strict = false, remoteOnly = false } = {}) {
    const files = (await this.filesOfRefs(folder, { strict, remoteOnly })).filter((file) => file.path.endsWith(".jsonl"));
    const unique = [...new Map(files.map((file) => [file.blob, file])).values()];
    const blobs = await this.readBlobs(unique.map((file) => file.blob));
    return unique.map((file, index) => {
      const bytes = blobs[index];
      if (!bytes) throw new GitError(`The clone lacks the blob ${file.blob} of ${file.path} on ${file.ref}.`);
      return { path: file.path, text: bytes.toString("utf8") };
    });
  }
  /** The refs of the clone, with the commit each names: local branches and fetched ones. */
  async refs({ remoteOnly = false } = {}) {
    const { stdout } = await this.git({ args: ["for-each-ref", "--format=%(objectname) %(refname)", ...remoteOnly ? [] : ["refs/heads"], "refs/remotes/origin"] });
    return stdout.split("\n").filter(Boolean).map((line) => {
      const [commit, ref] = line.split(" ");
      return { ref, commit };
    }).filter((entry) => entry.ref !== "refs/remotes/origin/HEAD");
  }
  /** The files under `folder` on every ref, read by commit id. */
  async filesOfRefs(folder, { strict = false, remoteOnly = false } = {}) {
    const files = [];
    for (const { ref, commit } of await this.refs({ remoteOnly })) {
      const listed = await this.filesUnder(commit, folder).catch((error) => {
        if (strict) throw error;
        return [];
      });
      for (const file of listed) files.push({ ref, ...file });
    }
    return files;
  }
  /** The bytes of these blobs, in order (undefined for one the clone lacks), through one `cat-file --batch`. */
  readBlobs(ids) {
    if (ids.length === 0) return Promise.resolve([]);
    return new Promise((resolve, reject) => {
      const child = startGit(["cat-file", "--batch"], { cwd: this.cloneDir, env: this.gitEnv() });
      const reader = new BatchReader();
      const errors = [];
      let failed;
      const timer = setTimeout(() => child.kill(), GIT_TIMEOUT_MS * 5);
      child.stdout.on("data", (chunk) => {
        try {
          reader.push(chunk);
        } catch (error) {
          failed = error;
          child.kill();
        }
      });
      child.stderr.on("data", (chunk) => errors.push(chunk));
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(new GitError(`git cat-file --batch: ${error.message}`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (failed) return reject(failed);
        if (code !== 0 || reader.blobs.length !== ids.length) return reject(gitErrorOf("git cat-file --batch", `${Buffer.concat(errors).toString("utf8").trim() || `exit ${code}, ${reader.blobs.length} of ${ids.length} objects read`}`));
        resolve(reader.blobs);
      });
      child.stdin.end(ids.join("\n") + "\n");
    });
  }
  /** A file's bytes on a ref, binary safe; undefined when the ref or the file isn't there. */
  async readBytes(ref, filePath) {
    if (!await this.tip(ref)) return void 0;
    const listed = await this.filesUnder(ref, filePath).catch(() => []);
    const file = listed.find((entry) => entry.path === filePath);
    if (!file) return void 0;
    return (await this.readBlobs([file.blob]))[0];
  }
  /** Whether `ancestor` is `descendant` or one of its ancestors. */
  async isAncestor(ancestor, descendant) {
    return (await this.git({ args: ["merge-base", "--is-ancestor", ancestor, descendant], allowFailure: true })).ok;
  }
  async readFile(ref, filePath) {
    const { ok, stdout } = await this.git({ args: ["cat-file", "blob", `${ref}:${filePath}`], allowFailure: true });
    return ok ? stdout : void 0;
  }
  /** Moves the local branch up to the fetched remote one, when the local one has nothing of its own. */
  async adoptRemote(branch) {
    const remoteTip = await this.tip(`refs/remotes/origin/${branch}`);
    if (!remoteTip) return;
    const localTip = await this.tip(`refs/heads/${branch}`);
    if (localTip) {
      const behind = await this.git({ args: ["merge-base", "--is-ancestor", localTip, remoteTip], allowFailure: true });
      if (!behind.ok) return;
    }
    await this.git({ args: ["update-ref", `refs/heads/${branch}`, remoteTip] });
  }
  /** Whether a branch (`main`) or a full ref (`refs/remotes/origin/main`) has the path. */
  async hasPath(ref, filePath) {
    const fullRef = ref.startsWith("refs/") ? ref : `refs/heads/${ref}`;
    if (!await this.tip(fullRef)) return false;
    const { stdout } = await this.git({ args: ["ls-tree", fullRef, "--", filePath] });
    return stdout.trim() !== "";
  }
  async branches() {
    const { stdout } = await this.git({ args: ["for-each-ref", "--format=%(refname:short)", "refs/heads"] });
    return stdout.split("\n").filter(Boolean);
  }
};

// src/adapters/repositoryPublisher.ts
var MAIN2 = "main";
var REMOTE_MAIN = `refs/remotes/origin/${MAIN2}`;
var PIN_ATTEMPTS = 3;
var WORKFLOW_ATTEMPTS = 3;
var RepositoryConflict = class extends Error {
};
var RepositoryLayoutTooNew = class extends RepositoryConflict {
};
var PinnedToAnotherVersion = class extends RepositoryConflict {
  constructor(pin) {
    super(`Drillmaster leaves the Drillmaster repository as it is: ${heldBecause(pin) ?? `the project is pinned to Drillmaster ${pin}`}.`);
    this.pin = pin;
  }
  pin;
};
var NoClone = class extends Error {
};
var pinJson = (pin) => JSON.stringify(pin, null, 2) + "\n";
var versionOf2 = (pin) => typeof pin?.drillmaster_version === "string" ? pin.drillmaster_version : void 0;
var RepositoryPublisher = class _RepositoryPublisher {
  constructor(cloneDir, place, writer, { version = VERSION, ...gitOptions } = {}) {
    this.place = place;
    this.writer = writer;
    this.version = version;
    this.git = new GitRepository(cloneDir, place.url, gitOptions);
  }
  place;
  writer;
  git;
  version;
  static forProject(projectsRoot, projectKey, place, writer) {
    return new _RepositoryPublisher(path2.join(projectsRoot, projectKey, "repository.git"), place, writer);
  }
  /** The writer's own event files and the artifacts of the items it delivered, which a push lays on top of the remote. */
  ownsEventFile = (filePath) => filePath.startsWith(`${this.place.folder}/`) && (filePath.endsWith(`/${this.writer}.jsonl`) || filePath.includes("/artifacts/"));
  /** Version files are shared by every writer: added where the remote lacks them, never replaced. */
  isVersionFile = (filePath) => versionOfFile(this.place.folder, filePath) !== void 0;
  async mainAsTheRemoteHasIt() {
    await this.git.ensureClone();
    await this.git.fetch();
    await this.git.adoptRemote(MAIN2);
  }
  async remoteFiles() {
    if (!await this.git.tip(REMOTE_MAIN)) return [];
    return this.git.filesUnder(REMOTE_MAIN, this.place.folder);
  }
  async remotePin() {
    const text = await this.git.readFile(REMOTE_MAIN, pinFile(this.place.folder));
    return text ? JSON.parse(text) : void 0;
  }
  refuseNewer(layout) {
    if (layout !== void 0 && layout > LAYOUT) {
      throw new RepositoryLayoutTooNew(
        `Folder "${this.place.folder}" of ${this.place.url} is in layout ${layout}, newer than layout ${LAYOUT} this Drillmaster knows, so it writes nothing there and reads nothing from it; the events stay on this machine. Upgrade Drillmaster to the version the repository pins.`
      );
    }
  }
  /** Refuses to write under a pin of another version. A repository with no pin holds nothing back. */
  refuseOtherPin(pin) {
    const pinned = versionOf2(pin);
    if (pinned !== void 0 && compareVersions(pinned, this.version) !== 0) throw new PinnedToAnotherVersion(pinned);
  }
  /** The one check before a write, on the pin as just fetched (round 34, D5); returns that pin. */
  async fence() {
    const pin = await this.remotePin();
    this.refuseOtherPin(pin);
    this.refuseNewer(layoutOfPin(pin && pinJson(pin)));
    return pin;
  }
  afterFetch = async () => void await this.fence();
  /** The same when only an item's branch was fetched again: the pin is on main. */
  fetchMainAndFence = async () => {
    await this.git.fetch();
    await this.fence();
  };
  /** The check before a read: a newer pin's data may be in a form this build doesn't know. Returns the pin. */
  refuseToReadNewer(pinText) {
    const pinned = pinText ? versionOf2(JSON.parse(pinText)) : void 0;
    if (pinned !== void 0 && compareVersions(pinned, this.version) > 0) throw new PinnedToAnotherVersion(pinned);
    this.refuseNewer(layoutOfPin(pinText));
    return pinned;
  }
  /**
   * Changes the pin file by setting only this change's fields in the file main has. `check` refuses
   * the pin each attempt fetched. When another machine pushed first, its pin stands, and the change
   * is checked and made again on top of it.
   */
  async changePin(check, change, message) {
    for (let attempt = 1; attempt <= PIN_ATTEMPTS; attempt++) {
      await this.mainAsTheRemoteHasIt();
      const pin = await this.remotePin() ?? {};
      check(pin);
      const next = change(pin);
      if (pinJson(next) === pinJson(pin)) return;
      const onLocalMain = await this.git.readFile(`refs/heads/${MAIN2}`, pinFile(this.place.folder));
      if (onLocalMain === pinJson(next) && await this.git.tryPush(MAIN2)) return;
      await this.git.writeFiles(MAIN2, { [pinFile(this.place.folder)]: pinJson(next) }, message);
      if (await this.git.tryPush(MAIN2)) return;
      await this.git.fetch();
      await this.git.layOnTop(MAIN2, this.ownsEventFile, { addOnly: this.isVersionFile });
    }
    throw new RepositoryConflict(`The pin of folder "${this.place.folder}" kept changing on another machine; try again.`);
  }
  /**
   * Checks the fence and moves a repository in an older layout to this one's mark, before anything
   * else is written. Returns false when main has no pin yet (no setup).
   */
  async layoutKnown() {
    const pin = await this.fence();
    if (!pin) return false;
    if (layoutOfPin(pinJson(pin)) < LAYOUT) await this.changePin((current) => this.refuseOtherPin(current), (current) => ({ ...current, layout: LAYOUT }), `${this.place.folder}: layout ${LAYOUT}`);
    return true;
  }
  /** Starts the project's folder on main with the pin and its first workflow version, refusing a folder that has a project already. */
  async setUp(workflow, drillmasterVersion) {
    await this.mainAsTheRemoteHasIt();
    const folder = this.place.folder;
    const files = await this.remoteFiles();
    const ownFile2 = versionFile(folder, workflow.version);
    const versionFiles = files.filter((file) => this.isVersionFile(file.path));
    const layoutOne = files.find((file) => file.path === layoutOneWorkflowFile(folder));
    if (versionFiles.length || layoutOne) {
      const noHistory = !files.some((file) => file.path.endsWith(".jsonl"));
      const thisWorkflow = gitBlobId(workflowJson(workflow));
      const unfinished = layoutOne ? layoutOne.blob === thisWorkflow && !versionFiles.length : versionFiles.length === 1 && versionFiles[0].path === ownFile2 && versionFiles[0].blob === thisWorkflow;
      if (unfinished && noHistory) return;
      throw new RepositoryConflict(`Folder "${folder}" of ${this.place.url} already holds a Drillmaster project. Pick another folder.`);
    }
    await this.git.writeFiles(
      MAIN2,
      { [pinFile(folder)]: pinJson({ drillmaster_version: drillmasterVersion, layout: LAYOUT }), [ownFile2]: workflowJson(workflow) },
      `${folder}: set up, workflow ${workflow.version}`
    );
    await this.git.push(MAIN2, (filePath) => this.ownsEventFile(filePath) || filePath === pinFile(folder), { addOnly: this.isVersionFile });
  }
  /**
   * Pushes the next workflow version's file to main, before it applies anywhere. Refuses when main's
   * highest version is no longer `current`, or has `next` already, because another machine changed
   * the workflow first.
   */
  async pushWorkflow(current, next, message) {
    const folder = this.place.folder;
    const nextFile = versionFile(folder, next.version);
    for (let attempt = 1; attempt <= WORKFLOW_ATTEMPTS; attempt++) {
      await this.mainAsTheRemoteHasIt();
      await this.layoutKnown();
      const paths = (await this.remoteFiles()).map((file) => file.path);
      const layoutOne = paths.includes(layoutOneWorkflowFile(folder)) ? await this.git.readFile(REMOTE_MAIN, layoutOneWorkflowFile(folder)) : void 0;
      const onMain = highestVersion(folder, paths) ?? (layoutOne === void 0 ? void 0 : toSemver(JSON.parse(layoutOne).version));
      if (onMain !== void 0 && compareVersions(onMain, toSemver(current.version)) !== 0 || paths.includes(nextFile)) {
        throw new RepositoryConflict(`The workflow on main is version ${onMain}, not ${current.version}: another machine changed it first.`);
      }
      await this.git.writeFiles(MAIN2, { [nextFile]: workflowJson(next) }, message);
      if (await this.git.tryPush(MAIN2)) return;
      await this.git.fetch();
      await this.git.layOnTop(MAIN2, this.ownsEventFile, { addOnly: (filePath) => this.isVersionFile(filePath) && filePath !== nextFile });
    }
    throw new RepositoryConflict(`Main kept moving on another machine while workflow ${next.version} was pushed; try again.`);
  }
  /** Refuses a move of `pin` that goes back, one to a version too old for the layout, and a repository in a newer layout. */
  refuseMove(pin, to) {
    const layout = layoutOfPin(pinJson(pin));
    this.refuseNewer(layout);
    if (compareVersions(to, FIRST_VERSION_OF_LAYOUT) < 0) {
      throw new RepositoryConflict(`Drillmaster ${to} doesn't know layout ${LAYOUT} of folder "${this.place.folder}": pin ${FIRST_VERSION_OF_LAYOUT} or later.`);
    }
    const back = refusesPinMove(versionOf2(pin), to);
    if (back) throw new RepositoryConflict(back);
  }
  /** Checks the pin may move to this version, from a fetch that worked, writing nothing; returns the pin it saw. */
  async checkPin(drillmasterVersion) {
    await this.git.ensureClone();
    await this.git.fetch();
    const pin = await this.remotePin() ?? {};
    this.refuseMove(pin, drillmasterVersion);
    return versionOf2(pin);
  }
  /**
   * The upgrade (round 34, D7): pins a Drillmaster version and marks its layout, in one commit. The
   * move is checked on the pin each attempt fetched, so of two at the same time the higher one stays.
   */
  async pushPin(drillmasterVersion) {
    await this.changePin((pin) => this.refuseMove(pin, drillmasterVersion), (pin) => ({ ...pin, drillmaster_version: drillmasterVersion, layout: LAYOUT }), `${this.place.folder}: Drillmaster ${drillmasterVersion}`);
  }
  /** The pin on the remote's main: fetched now, or as last fetched when the remote can't be reached. */
  async readPin() {
    await this.git.ensureClone();
    await this.git.fetch().catch(() => {
    });
    return versionOf2(await this.remotePin());
  }
  /**
   * The pin on the remote's main, read without taking any lock: main is fetched only into
   * `FETCH_HEAD` (round 30, D5h). For the pin reads at a session's start, which the hook and the MCP
   * shim make in processes Claude Code may end at once. Not `strict`: when the fetch fails, or names
   * no main, it is the pin as last fetched. `strict`: a failed fetch throws, and a fetch that names
   * no main (another fetch overwrote `FETCH_HEAD` meanwhile) is run once more first.
   */
  async readPinWithoutLock({ strict = false } = {}) {
    await this.git.ensureClone();
    let commit;
    try {
      commit = await this.git.fetchMainWithoutLock() ?? (strict ? await this.git.fetchMainWithoutLock() : void 0);
    } catch (error) {
      if (strict) throw error;
    }
    if (!commit && strict) throw new GitError(`A fetch of main from ${this.place.url} worked, but named no commit of main, twice.`);
    const text = await this.git.readFile(commit ?? REMOTE_MAIN, pinFile(this.place.folder));
    return text ? versionOf2(JSON.parse(text)) : void 0;
  }
  /**
   * The version files the remote's main has, by path, with their blob ids. Only the remote's count:
   * a version file that never reached it may differ from one another machine pushed there.
   */
  async versionBlobs() {
    if (!await this.git.tip(REMOTE_MAIN)) return /* @__PURE__ */ new Map();
    return new Map((await this.git.filesUnder(REMOTE_MAIN, versionsFolder(this.place.folder))).map((file) => [file.path, file.blob]));
  }
  /**
   * Writes this writer's events in the repository's layout, with the version files main lacks. A
   * repository in layout 1 is marked first, then this writer's old files go in the same commit as
   * its new ones. A failed fetch throws, and nothing is written: without it nothing tells whether the
   * pin moved (round 34, D5).
   * `events` are the events as they were written, so old ones stay as they are (round 34, D10);
   * `state` is the state the log folds from them in the forms of now.
   */
  async publish(events, readArtifact = async () => void 0, state = foldState(convertLog(events))) {
    await this.git.ensureClone();
    await this.git.fetch();
    if (!await this.layoutKnown()) return;
    const folder = this.place.folder;
    const files = filesOfWriter(events, state, folder, this.writer, await this.versionBlobs());
    const treePaths = /* @__PURE__ */ new Map();
    const pathsOn = async (ref) => {
      if (!treePaths.has(ref)) treePaths.set(ref, await this.git.tip(ref) ? new Set((await this.git.filesUnder(ref, `${folder}/items`)).map((file) => file.path)) : /* @__PURE__ */ new Set());
      return treePaths.get(ref);
    };
    const itemFilesOf = async (entry, branch) => {
      const itemFiles = { ...entry.files };
      const has = await this.git.tip(`refs/heads/${branch}`) ? await pathsOn(`refs/heads/${branch}`) : await pathsOn(`refs/heads/${MAIN2}`);
      for (const artifact of entry.artifacts) {
        const filePath = artifactFile(folder, entry.item.work_item_id, artifact.name);
        if (has.has(filePath)) continue;
        const bytes = await readArtifact(entry.item.work_item_id, artifact.name);
        if (bytes) itemFiles[filePath] = bytes;
      }
      return itemFiles;
    };
    const merged = [];
    for (const entry of files.items) if (await this.git.hasPath(MAIN2, entry.folder) || await this.git.hasPath(REMOTE_MAIN, entry.folder)) merged.push(entry);
    const onMain = { ...files.project, ...files.versions };
    for (const entry of merged) Object.assign(onMain, await itemFilesOf(entry, MAIN2));
    const staleOfItem = merged.map((entry) => isStaleInItem(entry.folder, this.writer, entry.files));
    const staleOfProject = isStaleOnMain(folder, this.writer, files.project);
    const staleOnMain = (filePath) => staleOfProject(filePath) || staleOfItem.some((stale) => stale(filePath));
    const moving = await this.git.tip(`refs/heads/${MAIN2}`) !== null && (await this.git.filesUnder(`refs/heads/${MAIN2}`, folder)).some((file) => staleOnMain(file.path));
    const message = moving ? `Drillmaster: project events, moved to layout ${LAYOUT}` : "Drillmaster: project events";
    await this.git.writeFiles(MAIN2, onMain, message, { under: folder, stale: staleOnMain });
    if (await this.isAhead(MAIN2)) await this.git.push(MAIN2, this.ownsEventFile, { addOnly: this.isVersionFile, stale: staleOnMain, afterFetch: this.afterFetch });
    for (const entry of merged) if (entry.complete && await this.git.tip(`refs/heads/${entry.branch}`)) await this.git.deleteBranch(entry.branch);
    for (const entry of files.items) {
      if (merged.includes(entry)) continue;
      const workItemId = entry.item.work_item_id;
      const itemFiles = await itemFilesOf(entry, entry.branch);
      const stale = isStaleInItem(entry.folder, this.writer, entry.files);
      const where = entry.item.stage === null ? "past its last work step" : `at work ${stepRef(workflowOfWorkItem(state, entry.item), entry.item)}`;
      await this.git.writeFiles(entry.branch, itemFiles, `${workItemId} (${entry.item.issue}) ${where}`, { under: entry.folder, stale });
      if (await this.isAhead(entry.branch)) await this.git.push(entry.branch, this.ownsEventFile, { stale, afterFetch: this.fetchMainAndFence });
      if (!entry.complete) continue;
      await this.git.squashMerge(entry.branch, entry.folder, mergeMessage(state, entry.item));
      await this.git.push(MAIN2, this.ownsEventFile, { addOnly: this.isVersionFile, afterFetch: this.afterFetch });
      await this.git.deleteBranch(entry.branch);
    }
  }
  /** Whether the local branch has commits the fetched remote one lacks (or the remote has no such branch). */
  async isAhead(branch) {
    const local = await this.git.tip(`refs/heads/${branch}`);
    if (!local) return false;
    const remote = await this.git.tip(`refs/remotes/origin/${branch}`);
    return !remote || !await this.git.isAncestor(local, remote);
  }
  /**
   * Every event in the repository, in either layout. A workflow event that names its version file
   * gets its workflow back from it; while that file can't be read yet, the event and every later
   * event of the same writer wait for the next import, so each writer's events still come in order.
   */
  async importEvents() {
    return (await this.importKeyedEvents()).events.map((keyed) => keyed.event);
  }
  /** The import, with where each event sits in the repository, and the pin the fetch brought. A newer pin throws. */
  async importKeyedEvents() {
    await this.git.ensureClone();
    await this.git.fetch();
    const pin = this.refuseToReadNewer(await this.git.readFile(REMOTE_MAIN, pinFile(this.place.folder)));
    const read = await this.eventsOf(await this.git.readJsonlEntries(this.place.folder));
    this.waitingFor = read.waitingFor;
    return { ...read, pin };
  }
  /**
   * Every event of the clone as it is, without network: local branches and fetched ones (issue
   * #68). Any git error throws, as does a clone that isn't there or a layout this Drillmaster
   * doesn't know. A newer pin doesn't: what was fetched before it moved still loads, for the reads
   * that work under any pin. Events of this writer's own files that wait for a version file are reported.
   */
  async localEvents() {
    if (!this.git.hasClone()) throw new NoClone(`There is no clone of ${this.place.url} on this machine yet.`);
    const pinText = await this.git.readFile(REMOTE_MAIN, pinFile(this.place.folder)) ?? await this.git.readFile(`refs/heads/${MAIN2}`, pinFile(this.place.folder));
    this.refuseNewer(layoutOfPin(pinText));
    const read = await this.eventsOf(await this.git.readJsonlEntries(this.place.folder, { strict: true }));
    return { ...read, pin: pinText ? versionOf2(JSON.parse(pinText)) : void 0 };
  }
  /** Clones the repository when this machine has no clone of it yet. */
  ensureClone() {
    return this.git.ensureClone();
  }
  async eventsOf(entries) {
    const folder = this.place.folder;
    const workflows = /* @__PURE__ */ new Map();
    const workflowIn = async (workflowFile) => {
      if (!workflows.has(workflowFile)) {
        const filePath = `${folder}/${workflowFile}`;
        const text = await this.git.readFile(REMOTE_MAIN, filePath) ?? await this.git.readFile(`refs/heads/${MAIN2}`, filePath);
        workflows.set(workflowFile, text === void 0 ? void 0 : JSON.parse(text));
      }
      return workflows.get(workflowFile);
    };
    const keyed = [];
    const waitFromByWriter = /* @__PURE__ */ new Map();
    const waitingFor = /* @__PURE__ */ new Set();
    const ownWaitingFor = /* @__PURE__ */ new Set();
    for (const entry of entries) {
      const relative = entry.path.startsWith(`${folder}/`) ? entry.path.slice(folder.length + 1) : entry.path;
      const writer = path2.posix.basename(relative, ".jsonl");
      const lines = entry.text.split("\n").filter((line) => line.trim() !== "");
      for (const [line, text] of lines.entries()) {
        const parsed = JSON.parse(text);
        const key = { writer, path: relative, line };
        if (parsed.workflow_file === void 0) {
          keyed.push({ event: parsed, key });
          continue;
        }
        const { workflow_file: workflowFile, ...event } = parsed;
        const workflow = await workflowIn(workflowFile);
        if (workflow) keyed.push({ event: { ...event, workflow }, key });
        else {
          waitingFor.add(workflowFile);
          if (writer === this.writer) ownWaitingFor.add(workflowFile);
          const from = waitFromByWriter.get(writer);
          if (from === void 0 || parsed.at < from) waitFromByWriter.set(writer, parsed.at);
        }
      }
    }
    const events = keyed.filter(({ event, key }) => {
      const from = waitFromByWriter.get(key.writer);
      return from === void 0 || event.at < from;
    });
    return { events, waitingFor: [...waitingFor].sort(), ownWaitingFor: [...ownWaitingFor].sort() };
  }
  /**
   * After a fetch, what the remote has of these events and artifacts (issue #68): each event is
   * looked for in the file it belongs to, on the remote's main and, for a work item's event, on
   * its fetched branch. One listing per ref, one read of the files' contents. A failed fetch throws.
   */
  async checkRemote(events, artifacts = []) {
    await this.git.ensureClone();
    await this.git.fetch();
    const folder = this.place.folder;
    const pinText = await this.git.readFile(REMOTE_MAIN, pinFile(folder));
    const pin = pinText ? versionOf2(JSON.parse(pinText)) : void 0;
    const refsOf = (workItemId) => [REMOTE_MAIN, ...workItemId ? [`refs/remotes/origin/${itemBranch(workItemId)}`] : []];
    const commits = new Map((await this.git.refs({ remoteOnly: true })).map(({ ref, commit }) => [ref, commit]));
    const listings = /* @__PURE__ */ new Map();
    const listing = async (ref) => {
      if (!listings.has(ref)) {
        const commit = commits.get(ref);
        listings.set(ref, commit ? new Map((await this.git.filesUnder(commit, folder)).map((file) => [file.path, file.blob])) : /* @__PURE__ */ new Map());
      }
      return listings.get(ref);
    };
    const wanted = /* @__PURE__ */ new Set();
    for (const event of events) {
      const workItemId = "work_item_id" in event && typeof event.work_item_id === "string" ? event.work_item_id : void 0;
      const filePath = eventFile(folder, event.writer ?? this.writer, event);
      for (const ref of refsOf(workItemId)) {
        const blob = (await listing(ref)).get(filePath);
        if (blob) wanted.add(blob);
      }
    }
    const blobs = [...wanted];
    const ids = /* @__PURE__ */ new Set();
    for (const bytes of await this.git.readBlobs(blobs)) {
      if (!bytes) continue;
      for (const line of bytes.toString("utf8").split("\n")) {
        if (line.trim() === "") continue;
        const id = JSON.parse(line).id;
        if (typeof id === "string") ids.add(id);
      }
    }
    const artifactBlobs = /* @__PURE__ */ new Map();
    for (const { workItemId, name } of artifacts) {
      const found = /* @__PURE__ */ new Set();
      for (const ref of refsOf(workItemId)) {
        const blob = (await listing(ref)).get(artifactFile(folder, workItemId, name));
        if (blob) found.add(blob);
      }
      artifactBlobs.set(`${workItemId}/${name}`, found);
    }
    return { pin, ids, artifactBlobs };
  }
  /** An artifact's bytes from the clone: main, then the remote's, then the item's branch, local and fetched. */
  async readArtifact(workItemId, name) {
    const filePath = artifactFile(this.place.folder, workItemId, name);
    for (const ref of [`refs/heads/${MAIN2}`, REMOTE_MAIN, `refs/heads/${itemBranch(workItemId)}`, `refs/remotes/origin/${itemBranch(workItemId)}`]) {
      const bytes = await this.git.readBytes(ref, filePath);
      if (bytes) return bytes;
    }
    return void 0;
  }
  /** The version files the last import waited for: the events from the first that names one on wait. */
  waitingFor = [];
};

// src/daemon/claim.ts
import path3 from "node:path";
var CLAIM_OPTIONS = {
  emptyWaitMs: 2e3,
  emptyPollMs: 50,
  busyWaitMs: 5e3,
  busyPollMs: 500,
  maxRounds: 10,
  transientTries: 5,
  transientDelayMs: 50,
  leftoverAgeMs: 6e4
};
var parseInfo = (content) => {
  try {
    const info = JSON.parse(content);
    return typeof info?.pid === "number" ? info : void 0;
  } catch {
    return void 0;
  }
};
var codeOf = (error) => error?.code;
var TRANSIENT = /* @__PURE__ */ new Set(["EBUSY", "EACCES", "EPERM"]);
var sameFile = (a, b) => a.content === b.content && a.identity.ino === b.identity.ino && a.identity.size === b.identity.size && a.identity.mtimeNs === b.identity.mtimeNs;
var ownFile = (infoFile, pid, kind) => `${infoFile}.${pid}.${kind}`;
var Claim = class {
  constructor(infoFile, pid, ports, options) {
    this.infoFile = infoFile;
    this.pid = pid;
    this.ports = ports;
    this.options = options;
    this.note = options.note ?? (() => {
    });
  }
  infoFile;
  pid;
  ports;
  options;
  note;
  async retrying(call) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await call();
      } catch (error) {
        if (!TRANSIENT.has(codeOf(error) ?? "") || attempt >= this.options.transientTries) throw error;
        await this.ports.sleep(this.options.transientDelayMs);
      }
    }
  }
  async remove(file) {
    try {
      await this.retrying(() => this.ports.unlink(file));
    } catch (error) {
      if (codeOf(error) !== "ENOENT") throw error;
    }
  }
  /** Creates the file with this content, failing with EEXIST when it exists: by a link, or where links don't work, by create-then-write. */
  async place(from, content) {
    if (from !== void 0) return this.retrying(() => this.ports.link(from, this.infoFile));
    const handle = await this.retrying(() => this.ports.openExclusive(this.infoFile));
    try {
      await this.ports.writeHandle(handle, content);
    } finally {
      await this.ports.closeHandle(handle);
    }
  }
  /**
   * Whether hard links work in this folder (not on FAT, exFAT, some network or synced folders). Their
   * errors there can't be told from a moment's refusal on Windows, so a probe decides, not the claim.
   */
  async linksWork() {
    const probe = ownFile(this.infoFile, this.pid, "probe");
    const probeLink = ownFile(this.infoFile, this.pid, "probe-link");
    await this.ports.writeFile(probe, "");
    try {
      await this.retrying(() => this.ports.link(probe, probeLink));
      return true;
    } catch (error) {
      return codeOf(error) === "EEXIST";
    } finally {
      await this.remove(probeLink);
      await this.remove(probe);
    }
  }
  /** Removes what processes that are gone left beside daemon.json, once it is a minute old. */
  async removeLeftovers() {
    const dir = path3.dirname(this.infoFile);
    const pattern = new RegExp(`^${path3.basename(this.infoFile).replace(/[.]/g, "\\.")}\\.(\\d+)\\.(tmp|stale|probe|probe-link)$`);
    for (const name of await this.ports.list(dir)) {
      const pid = Number(pattern.exec(name)?.[1]);
      if (!pid || pid === this.pid) continue;
      const file = path3.join(dir, name);
      const read = await this.ports.read(file);
      if (!read || this.ports.now() - Number(read.identity.mtimeNs / 1000000n) < this.options.leftoverAgeMs) continue;
      if (await this.ports.isProcess(pid)) continue;
      await this.remove(file).catch(() => {
      });
    }
  }
  /** Removes the files of a claim of `pid` beside daemon.json, once that process is gone (never daemon.json). */
  async removeOwnFilesOf(pid) {
    if (await this.ports.isProcess(pid)) return;
    const dir = path3.dirname(this.infoFile);
    const kinds = ["tmp", "stale", "probe", "probe-link"];
    const names = new Set(await this.ports.list(dir));
    for (const kind of kinds) {
      const file = ownFile(this.infoFile, pid, kind);
      if (names.has(path3.basename(file))) await this.remove(file).catch(() => {
      });
    }
  }
  /** What the daemon.json there now is: gone, a server that answers, or dead (with what was read, to take it over). */
  async judge() {
    let judged;
    let since = 0;
    for (; ; ) {
      const file = await this.retrying(() => this.ports.read(this.infoFile));
      if (!file) return { kind: "gone" };
      if (!judged || !sameFile(judged, file)) {
        judged = file;
        since = this.ports.now();
      }
      const waited = this.ports.now() - since;
      const info = parseInfo(file.content);
      if (!info) {
        if (waited >= this.options.emptyWaitMs) return { kind: "dead", file };
        await this.ports.sleep(this.options.emptyPollMs);
        continue;
      }
      if (info.pid === this.pid) return { kind: "dead", file };
      if (await this.ports.answers(info)) return { kind: "alive" };
      if (!await this.ports.isProcess(info.pid)) return { kind: "dead", file };
      if (waited >= this.options.busyWaitMs) return { kind: "dead", file };
      await this.ports.sleep(this.options.busyPollMs);
    }
  }
  /**
   * Moves daemon.json to this process's .stale name and removes it, when it is still `expected`. Only
   * one rename gets each file; one that got another file (a claim made meanwhile) puts it back.
   */
  async removeIfStill(expected) {
    const stale = ownFile(this.infoFile, this.pid, "stale");
    try {
      await this.retrying(() => this.ports.rename(this.infoFile, stale));
    } catch (error) {
      if (codeOf(error) === "ENOENT") return false;
      throw error;
    }
    const moved = await this.retrying(() => this.ports.read(stale));
    const removed = moved !== void 0 && sameFile(moved, expected);
    if (moved && !removed) {
      this.note("moved another");
      await this.putBack(stale, moved);
    }
    await this.remove(stale);
    return removed;
  }
  /** Puts back a file moved by mistake, by a link (the same file), or where links don't work, as a copy. */
  async putBack(stale, moved) {
    try {
      try {
        await this.place(stale, moved.content);
      } catch (error) {
        if (codeOf(error) === "EEXIST") throw error;
        await this.place(void 0, moved.content);
      }
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error;
      this.note("put-back lost");
    }
  }
  async claim(ownInfo) {
    const links = await this.linksWork();
    if (!links) this.note("no links");
    await this.removeLeftovers();
    const content = JSON.stringify(ownInfo);
    const tmp = ownFile(this.infoFile, this.pid, "tmp");
    if (links) {
      await this.remove(tmp);
      await this.ports.writeFile(tmp, content);
    }
    try {
      for (let round = 0; round < this.options.maxRounds; round++) {
        try {
          await this.place(links ? tmp : void 0, content);
          return "won";
        } catch (error) {
          if (codeOf(error) !== "EEXIST") throw error;
        }
        const judged = await this.judge();
        if (judged.kind === "alive") return "lost";
        if (judged.kind === "dead" && await this.removeIfStill(judged.file)) this.note("took over");
      }
      return { failed: `${this.infoFile} was still taken after ${this.options.maxRounds} tries` };
    } finally {
      if (links) await this.remove(tmp);
    }
  }
};
function claimInfoFile(infoFile, ownInfo, ports, options = CLAIM_OPTIONS) {
  return new Claim(infoFile, ownInfo.pid, ports, options).claim(ownInfo);
}
function removeOwnFilesOf(infoFile, pid, ports, options = CLAIM_OPTIONS) {
  return new Claim(infoFile, process.pid, ports, options).removeOwnFilesOf(pid);
}
async function removeInfoFileOf(infoFile, pid, ports, removerPid, options = CLAIM_OPTIONS) {
  const claim = new Claim(infoFile, removerPid, ports, options);
  const file = await claim.retrying(() => ports.read(infoFile));
  if (!file || parseInfo(file.content)?.pid !== pid) return false;
  return claim.removeIfStill(file);
}
async function checkClaim(infoFile, ownPid, ports) {
  try {
    const read = await ports.read(infoFile);
    const info = read && parseInfo(read.content);
    return info && info.pid !== ownPid ? "lost" : "kept";
  } catch {
    return "kept";
  }
}
var CLAIM_READ_EVERY_MS = 3e4;
function watchClaim(infoFile, ownPid, ports, watchPorts, onLost) {
  let stopped = false;
  let reading = false;
  let again = false;
  let watcher;
  const stop = () => {
    stopped = true;
    watcher?.close();
    watcher = void 0;
    timer.clear();
  };
  const check = async () => {
    if (stopped) return;
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
      do {
        again = false;
        if (await checkClaim(infoFile, ownPid, ports) === "lost" && !stopped) {
          stop();
          onLost();
          return;
        }
      } while (again && !stopped);
    } finally {
      reading = false;
    }
  };
  const timer = watchPorts.every(CLAIM_READ_EVERY_MS, () => void check());
  try {
    watcher = watchPorts.watch(
      path3.dirname(infoFile),
      () => void check(),
      () => {
        watcher?.close();
        watcher = void 0;
      }
    );
  } catch {
  }
  return stop;
}

// src/daemon/claimPorts.ts
import { watch } from "node:fs";
import { link, open, readdir, rename as rename2, unlink, writeFile as writeFile2 } from "node:fs/promises";
function nodeClaimPorts(projectKeyOfServer) {
  return {
    // Owner only: daemon.json holds the stop token (round 30).
    openExclusive: (file) => open(file, "wx", 384),
    writeHandle: async (handle, content) => {
      await handle.writeFile(content);
    },
    closeHandle: (handle) => handle.close(),
    writeFile: (file, content) => writeFile2(file, content, { mode: 384 }),
    link: (existing, newPath) => link(existing, newPath),
    rename: (from, to) => rename2(from, to),
    unlink: (file) => unlink(file),
    read: async (file) => {
      let handle;
      try {
        handle = await open(file, "r");
      } catch (error) {
        if (error.code === "ENOENT") return void 0;
        throw error;
      }
      try {
        const stats = await handle.stat({ bigint: true });
        const content = await handle.readFile("utf8");
        return { identity: { ino: stats.ino, size: stats.size, mtimeNs: stats.mtimeNs }, content };
      } finally {
        await handle.close();
      }
    },
    list: (dir) => readdir(dir),
    answers: async (info) => {
      const health = await drillmasterServerAt(info.url);
      return health?.project === projectKeyOfServer && health.pid === info.pid;
    },
    isProcess: async (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        return error.code === "EPERM";
      }
    },
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  };
}
var nodeWatchPorts = {
  watch: (dir, onEvent, onError) => {
    const watcher = watch(dir, { persistent: false }, () => onEvent());
    watcher.on("error", onError);
    return { close: () => watcher.close() };
  },
  every: (ms, fire) => {
    const timer = setInterval(fire, ms);
    timer.unref();
    return { clear: () => clearInterval(timer) };
  }
};

// src/claudeProgram.ts
function claudeProgram(env) {
  const name = env.DRILLMASTER_CLAUDE ?? "claude";
  return /\.m?js$/.test(name) ? { name, command: process.execPath, prefixArgs: [name] } : { name, command: name, prefixArgs: [] };
}

// src/env.ts
import { randomUUID as randomUUID2 } from "node:crypto";
import { mkdirSync, readFileSync as readFileSync3, writeFileSync } from "node:fs";
import path7 from "node:path";

// src/adapters/claudeReviewer.ts
import { spawn as spawn2 } from "node:child_process";
import os2 from "node:os";

// src/ports.ts
var ReviewerFailure = class extends Error {
  constructor(message, usage, unknownAttempts) {
    super(message);
    this.usage = usage;
    this.unknownAttempts = unknownAttempts;
  }
  usage;
  unknownAttempts;
};

// src/adapters/claudeReviewer.ts
var DEFAULT_TIMEOUT_PER_ATTEMPT_MS = 9e4;
var DEFAULT_ATTEMPTS = 2;
var MAX_STDERR_IN_ERROR = 300;
var MAX_ERROR_LENGTH = 500;
var ClaudeReviewer = class {
  constructor(options = {}) {
    this.options = options;
  }
  options;
  async review(request) {
    const attempts = this.options.attempts ?? DEFAULT_ATTEMPTS;
    const errors = [];
    let usage = [];
    let unknownAttempts = 0;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const result = await this.runClaudeOnce(request);
        return { answer: result.answer, usage: addBuckets(usage, result.usage), unknownAttempts };
      } catch (error) {
        if (error instanceof AttemptFailed && error.usage) usage = addBuckets(usage, error.usage);
        else unknownAttempts++;
        errors.push(`attempt ${attempt}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    throw new ReviewerFailure(errors.join(" | "), usage, unknownAttempts);
  }
  runClaudeOnce(request) {
    const { command = "claude", prefixArgs = [], model } = this.options;
    const timeoutMs = Math.max(this.options.timeoutPerAttemptMs ?? DEFAULT_TIMEOUT_PER_ATTEMPT_MS, request.minTimeoutMs ?? 0);
    const args = [
      ...prefixArgs,
      "-p",
      "--output-format",
      "json",
      "--tools",
      "",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--disable-slash-commands",
      ...model ? ["--model", model] : []
    ];
    return new Promise((resolve, reject) => {
      const env = { ...process.env, CLAUDE_PROJECT_DIR: os2.tmpdir(), DISABLE_PROMPT_CACHING: "1", CLAUDE_CODE_DISABLE_TERMINAL_TITLE: "1" };
      const child = spawn2(command, args, { cwd: os2.tmpdir(), windowsHide: true, env });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill();
        const stderrTail = stderr.trim().slice(-MAX_STDERR_IN_ERROR);
        reject(new Error(`The reviewer did not answer within ${timeoutMs / 1e3}s.${stderrTail ? ` stderr: ${stderrTail}` : ""}`));
      }, timeoutMs);
      child.stdout.on("data", (chunk) => stdout += chunk);
      child.stderr.on("data", (chunk) => stderr += chunk);
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(new Error(`Could not run the reviewer (${command}): ${error.message}`));
      });
      child.on("close", (exitCode) => {
        clearTimeout(timer);
        let usage;
        try {
          const claudeOutput = JSON.parse(stdout);
          usage = usageOfModelUsage(claudeOutput.modelUsage, claudeOutput.usage?.speed);
          if (exitCode !== 0 || claudeOutput.is_error) throw new Error(String(claudeOutput.result ?? stderr ?? `exit ${exitCode}`));
          resolve({ answer: claudeOutput.result, usage: usage ?? [] });
        } catch (error) {
          reject(new AttemptFailed(`The reviewer failed (exit ${exitCode}): ${error instanceof Error ? error.message : stderr}`.slice(0, MAX_ERROR_LENGTH), usage));
        }
      });
      child.stdin.end(request.prompt);
    });
  }
};
var AttemptFailed = class extends Error {
  constructor(message, usage) {
    super(message);
    this.usage = usage;
  }
  usage;
};
var count = (value) => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
function usageOfModelUsage(modelUsage, speed) {
  if (!modelUsage || typeof modelUsage !== "object") return void 0;
  return Object.entries(modelUsage).map(([model, used]) => {
    const written = count(used.cacheCreationInputTokens);
    const oneHour = count(used.cacheCreationEphemeral1hInputTokens);
    const fiveMinutes = used.cacheCreationEphemeral5mInputTokens === void 0 ? written - oneHour : count(used.cacheCreationEphemeral5mInputTokens);
    return {
      model,
      speed: speed === "fast" ? "fast" : "standard",
      input: count(used.inputTokens),
      output: count(used.outputTokens),
      cache_write_5m: Math.max(0, fiveMinutes),
      cache_write_1h: oneHour,
      cache_read: count(used.cacheReadInputTokens),
      web_search_requests: count(used.webSearchRequests),
      replies: 1
    };
  });
}

// src/adapters/clocks.ts
import { randomBytes, randomUUID } from "node:crypto";
var STEP_MS = 1e3;
var systemClock = { now: () => (/* @__PURE__ */ new Date()).toISOString() };
function steppingClock(startAt) {
  let currentMs = Date.parse(startAt);
  if (Number.isNaN(currentMs)) throw new Error(`Not a valid time for the stepping clock: ${startAt}`);
  return {
    now: () => {
      const timestamp = new Date(currentMs).toISOString();
      currentMs += STEP_MS;
      return timestamp;
    }
  };
}
var randomIds = {
  next: (prefix) => `${prefix}_${randomUUID().slice(0, 8)}`,
  secret: () => randomBytes(24).toString("base64url")
};

// src/adapters/reviewers.ts
import { readFileSync } from "node:fs";
var ScriptedReviewer = class _ScriptedReviewer {
  requests = [];
  answersByKind;
  constructor(answersByKind) {
    this.answersByKind = new Map(Object.entries(answersByKind).map(([kind, answers]) => [kind, [...answers]]));
  }
  enqueue(kind, ...answers) {
    this.answersByKind.set(kind, [...this.answersByKind.get(kind) ?? [], ...answers]);
  }
  static fromFile(scriptFile) {
    return new _ScriptedReviewer(JSON.parse(readFileSync(scriptFile, "utf8")));
  }
  async review(request) {
    this.requests.push(request);
    const answers = this.answersByKind.get(request.kind);
    if (!answers || answers.length === 0) {
      throw new ReviewerFailure(`The scripted reviewer has no answer left for "${request.kind}".`, [], 0);
    }
    return { answer: answers.shift(), usage: [] };
  }
};
var UnavailableReviewer = class {
  async review(request) {
    throw new ReviewerFailure(`No reviewer is configured to judge "${request.kind}".`, [], 0);
  }
};

// src/adapters/artifacts.ts
import { execFile } from "node:child_process";
import { mkdir as mkdir2, readdir as readdir2, readFile as readFile2, realpath, rm as rm2, rmdir, stat, writeFile as writeFile3 } from "node:fs/promises";
import path4 from "node:path";
var MAX_ARTIFACT_BYTES = 5 * 1024 * 1024;
var IMAGE_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml"
};
var TEXT_TYPES = {
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".log": "text/plain",
  ".csv": "text/csv",
  ".json": "application/json",
  ".html": "text/html",
  ".diff": "text/x-diff",
  ".patch": "text/x-diff"
};
var SOURCE_EXTENSIONS = [".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".go", ".rs", ".java", ".kt", ".rb", ".php", ".cs", ".c", ".h", ".cpp", ".swift", ".sh", ".ps1", ".sql", ".css", ".scss", ".yaml", ".yml", ".toml", ".xml"];
var MEDIA_TYPES = { ...IMAGE_TYPES, ...TEXT_TYPES, ...Object.fromEntries(SOURCE_EXTENSIONS.map((extension) => [extension, "text/plain"])) };
var ACCEPTED_ARTIFACTS = `images (${Object.keys(IMAGE_TYPES).join(" ")}), text (${Object.keys(TEXT_TYPES).join(" ")}) and source or test files (${SOURCE_EXTENSIONS.join(" ")})`;
var InvalidArtifact = class extends Error {
};
var isGitIgnored = (projectDir, file) => new Promise((resolve) => {
  execFile("git", ["check-ignore", "-q", file], { cwd: projectDir, windowsHide: true }, (error) => resolve(error === null));
});
async function readArtifactFromWorkFolder(projectDir, requestedPath) {
  const workFolder = await realpath(projectDir);
  const file = await realpath(path4.resolve(workFolder, requestedPath)).catch(() => {
    throw new InvalidArtifact(`Artifact ${requestedPath} does not exist.`);
  });
  const relative = path4.relative(workFolder, file);
  if (relative.startsWith("..") || path4.isAbsolute(relative)) throw new InvalidArtifact(`Artifact ${requestedPath} is outside the work folder.`);
  const mediaType = MEDIA_TYPES[path4.extname(file).toLowerCase()];
  if (!mediaType) throw new InvalidArtifact(`Artifact ${requestedPath} is none of the files Drillmaster keeps: ${ACCEPTED_ARTIFACTS}. Leave it out, or hand it in as one of those.`);
  const { size } = await stat(file);
  if (size > MAX_ARTIFACT_BYTES) throw new InvalidArtifact(`Artifact ${requestedPath} is ${size} bytes; the limit is ${MAX_ARTIFACT_BYTES}.`);
  if (await isGitIgnored(workFolder, relative)) throw new InvalidArtifact(`Artifact ${requestedPath} is ignored by git, so it may hold secrets.`);
  return { relativePath: relative.split(path4.sep).join("/"), mediaType, bytes: await readFile2(file) };
}
var artifactName = (relativePath) => relativePath.replace(/[^a-zA-Z0-9._-]/g, "_");
var isArtifactName = (name) => name !== "" && name === artifactName(name) && name !== "." && name !== "..";
var FileArtifactStore = class {
  constructor(projectsRoot) {
    this.projectsRoot = projectsRoot;
  }
  projectsRoot;
  file(projectId, workItemId, name) {
    return path4.join(this.projectsRoot, projectId, "artifacts", workItemId, name);
  }
  async save(projectId, workItemId, artifact, eventId) {
    const name = artifactName(`${eventId}-${artifact.relativePath}`);
    const file = this.file(projectId, workItemId, name);
    await mkdir2(path4.dirname(file), { recursive: true });
    await writeFile3(file, artifact.bytes);
    return { name, path: artifact.relativePath, media_type: artifact.mediaType, bytes: artifact.bytes.length };
  }
  async read(projectId, workItemId, name) {
    if (!isArtifactName(name) || !isArtifactName(workItemId)) return void 0;
    return readFile2(this.file(projectId, workItemId, name)).catch(() => void 0);
  }
  async list(projectId) {
    const root = path4.join(this.projectsRoot, projectId, "artifacts");
    const found = [];
    for (const workItemId of await readdir2(root).catch(() => [])) {
      for (const name of await readdir2(path4.join(root, workItemId)).catch(() => [])) found.push({ workItemId, name });
    }
    return found;
  }
  /** Deletes the file, then its item's folder with a plain rmdir, which leaves a folder that isn't empty. */
  async remove(projectId, workItemId, name) {
    if (!isArtifactName(name) || !isArtifactName(workItemId)) return;
    const file = this.file(projectId, workItemId, name);
    await rm2(file, { force: true });
    await rmdir(path4.dirname(file)).catch(() => {
    });
  }
};

// src/adapters/presenceStore.ts
import { readFileSync as readFileSync2 } from "node:fs";
import { mkdir as mkdir4, writeFile as writeFile5 } from "node:fs/promises";
import path6 from "node:path";

// src/adapters/stores.ts
import { appendFile, mkdir as mkdir3, open as open2, readdir as readdir3, readFile as readFile3, rename as rename3, rm as rm3, stat as stat2, writeFile as writeFile4 } from "node:fs/promises";
import path5 from "node:path";
var inTimeOrder = (events) => events.sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0);
async function renameWithRetry(from, to, renameFile = rename3) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await renameFile(from, to);
    } catch (error) {
      const code = error.code;
      if (attempt >= RENAME_ATTEMPTS || code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") {
        await rm3(from, { force: true });
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, RENAME_PAUSE_MS * attempt));
    }
  }
}
var RENAME_ATTEMPTS = 5;
var RENAME_PAUSE_MS = 50;
var idOfLine = (line) => {
  const fast = /^\{"id":"([^"\\]+)"/.exec(line);
  if (fast) return fast[1];
  try {
    const id = JSON.parse(line).id;
    return typeof id === "string" ? id : void 0;
  } catch {
    return void 0;
  }
};
var JsonlStore = class {
  constructor(projectsRoot) {
    this.projectsRoot = projectsRoot;
  }
  projectsRoot;
  appendQueueByProject = /* @__PURE__ */ new Map();
  readsJson = true;
  /** For tests: awaited before each write, to hold an append in flight. */
  beforeWrite;
  /** For tests: the rename that replaces the log, to make it fail. */
  renameFile = rename3;
  /** For tests: runs once the temp file is written, before the last look for appends. */
  beforeRename = async () => {
  };
  eventsFile(projectId) {
    return path5.join(this.projectsRoot, projectId, "events.jsonl");
  }
  /** Runs `work` after every append asked for before it, and before every one asked for after. */
  inQueue(projectId, work) {
    const previous = this.appendQueueByProject.get(projectId) ?? Promise.resolve();
    const run = previous.then(work);
    this.appendQueueByProject.set(projectId, run.catch(() => {
    }));
    return run;
  }
  append(projectId, event) {
    return this.inQueue(projectId, async () => {
      await mkdir3(path5.dirname(this.eventsFile(projectId)), { recursive: true });
      await this.beforeWrite?.();
      await appendFile(this.eventsFile(projectId), JSON.stringify(event) + "\n", "utf8");
    });
  }
  async read(projectId) {
    await this.appendQueueByProject.get(projectId);
    let jsonl;
    try {
      jsonl = await readFile3(this.eventsFile(projectId), "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
    return inTimeOrder(
      jsonl.split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line))
    );
  }
  async projectIds() {
    try {
      return await readdir3(this.projectsRoot);
    } catch {
      return [];
    }
  }
  async size(projectId) {
    return (await this.statOf(projectId))?.size ?? 0;
  }
  sizeOf(event) {
    return Buffer.byteLength(JSON.stringify(event) + "\n", "utf8");
  }
  async identity(projectId) {
    return (await this.statOf(projectId))?.id ?? "";
  }
  async statOf(projectId) {
    try {
      const stats = await stat2(this.eventsFile(projectId), { bigint: true });
      return { size: Number(stats.size), id: `${stats.dev}:${stats.ino}` };
    } catch (error) {
      if (error.code === "ENOENT") return void 0;
      throw error;
    }
  }
  async bytesOf(file, from, to) {
    const handle = await open2(file, "r");
    try {
      const bytes = Buffer.alloc(to - from);
      let done = 0;
      while (done < bytes.length) {
        const { bytesRead } = await handle.read(bytes, done, bytes.length - done, from + done);
        if (bytesRead === 0) break;
        done += bytesRead;
      }
      return bytes.subarray(0, done);
    } finally {
      await handle.close();
    }
  }
  /**
   * Takes the events out in two steps, so a long log never holds appends up (issue #68): the kept
   * lines are worked out from the file as it is, outside the append queue; in the queue, the lines
   * appended since are added to them, and the file is replaced by a rename. A file another process
   * rewrote meanwhile (another id, or shorter) stops the removal.
   */
  async remove(projectId, ids) {
    if (ids.size === 0) return;
    const file = this.eventsFile(projectId);
    const before = await this.statOf(projectId);
    if (!before) return;
    const head = await this.bytesOf(file, 0, before.size);
    const cut = head.lastIndexOf(10) + 1;
    const lines = head.subarray(0, cut).toString("utf8").split("\n").filter((line) => line.trim() !== "");
    const kept = lines.filter((line) => !ids.has(idOfLine(line) ?? ""));
    if (kept.length === lines.length) return;
    await this.inQueue(projectId, async () => {
      const now = await this.statOf(projectId);
      if (!now || now.id !== before.id || now.size < before.size) return;
      const aside = `${file}.tmp`;
      await writeFile4(aside, Buffer.concat([Buffer.from(kept.map((line) => line + "\n").join(""), "utf8"), await this.bytesOf(file, cut, now.size)]));
      let copied = now.size;
      await this.beforeRename();
      for (; ; ) {
        const latest = await this.statOf(projectId);
        if (!latest || latest.id !== before.id || latest.size < copied) {
          await rm3(aside, { force: true });
          return;
        }
        if (latest.size === copied) break;
        await appendFile(aside, await this.bytesOf(file, copied, latest.size));
        copied = latest.size;
      }
      await renameWithRetry(aside, file, this.renameFile);
    });
  }
};

// src/adapters/presenceStore.ts
var PRESENCE_FORMAT = 1;
var FilePresenceStore = class {
  constructor(projectsRoot) {
    this.projectsRoot = projectsRoot;
  }
  projectsRoot;
  fileOf(projectKey) {
    return path6.join(this.projectsRoot, projectKey, "presence.json");
  }
  load(projectKey) {
    try {
      const { format, sessions, connected, applied } = JSON.parse(readFileSync2(this.fileOf(projectKey), "utf8"));
      if (format !== PRESENCE_FORMAT || typeof sessions !== "object" || sessions === null || !Array.isArray(connected) || !Array.isArray(applied)) return void 0;
      return { sessions, connected, applied };
    } catch {
      return void 0;
    }
  }
  async save(projectKey, saved) {
    const file = this.fileOf(projectKey);
    const unfinished = `${file}.${process.pid}.tmp`;
    await mkdir4(path6.dirname(file), { recursive: true });
    await writeFile5(unfinished, JSON.stringify({ format: PRESENCE_FORMAT, ...saved }), { mode: 384 });
    await renameWithRetry(unfinished, file);
  }
};

// src/env.ts
function repositoryOptionsFromEnv(env = process.env) {
  const home = drillmasterHome(env);
  const writerFile = path7.join(home, "writer.json");
  let writer;
  try {
    writer = JSON.parse(readFileSync3(writerFile, "utf8")).writer;
  } catch {
    writer = `w_${randomUUID2().slice(0, 8)}`;
    mkdirSync(home, { recursive: true });
    writeFileSync(writerFile, JSON.stringify({ writer }) + "\n");
  }
  return { writer, projectsRoot: path7.join(home, "projects") };
}
var DEFAULT_TOOL_CALL_CHARACTERS = 200;
var MOST_TOOL_CALL_CHARACTERS = 2e3;
function measureToolCharactersFromEnv(env = process.env) {
  if (env.DRILLMASTER_MEASURE_USE_TOOL_CALLS?.trim().toLowerCase() !== "true") return 0;
  const characters = env.DRILLMASTER_MEASURE_TOOL_CALL_CHARACTERS?.trim() ?? "";
  return /^\d+$/.test(characters) && Number(characters) > 0 ? Math.min(Number(characters), MOST_TOOL_CALL_CHARACTERS) : DEFAULT_TOOL_CALL_CHARACTERS;
}
var secondsToMs = (seconds) => seconds ? Number(seconds) * 1e3 : void 0;
function portsFromEnv(env = process.env) {
  const clockSetting = env.DRILLMASTER_CLOCK ?? "system";
  const reviewerSetting = env.DRILLMASTER_REVIEWER ?? "claude";
  return {
    store: new JsonlStore(path7.join(drillmasterHome(env), "projects")),
    artifacts: new FileArtifactStore(path7.join(drillmasterHome(env), "projects")),
    clock: clockSetting.startsWith("fixed:") ? steppingClock(clockSetting.slice("fixed:".length)) : systemClock,
    ids: randomIds,
    reviewer: reviewerSetting.startsWith("scripted:") ? ScriptedReviewer.fromFile(reviewerSetting.slice("scripted:".length)) : reviewerSetting === "claude" ? new ClaudeReviewer({
      ...claudeProgram(env),
      model: env.DRILLMASTER_REVIEW_MODEL,
      timeoutPerAttemptMs: secondsToMs(env.DRILLMASTER_REVIEW_TIMEOUT),
      attempts: env.DRILLMASTER_REVIEW_ATTEMPTS ? Number(env.DRILLMASTER_REVIEW_ATTEMPTS) : void 0
    }) : new UnavailableReviewer(),
    projects: new DotDrillmasterResolver(),
    waitingHooks: new NodeWaitingHooks(path7.join(drillmasterHome(env), "projects")),
    waitingPresence: new NodeWaitingHooks(path7.join(drillmasterHome(env), "projects"), WAITING_PRESENCE_FOLDER),
    presence: new FilePresenceStore(path7.join(drillmasterHome(env), "projects"))
  };
}

// src/sessionBuild.ts
import path8 from "node:path";
var PIN_READ_MS = 1e4;
var projectsRootOf = (env = process.env) => path8.join(drillmasterHome(env), "projects");
async function buildForSession(project, env = process.env, { first = false } = {}) {
  const own = ownBuild();
  if (!project) return own;
  const known = localPin(projectsRootOf(env), project.key);
  if (first) {
    const running = await runningProjectServerOf(project.key, env);
    if (!running || !known && running.version !== own.version) await readPinInTime(project, env);
  }
  const pin = localPin(projectsRootOf(env), project.key);
  return pin && buildOf(pin, own) || own;
}
async function readPinInTime(project, env) {
  let timer;
  const late = new Promise((resolve) => timer = setTimeout(resolve, PIN_READ_MS));
  await Promise.race([pinnedVersion(project.key, project.place, env).then(() => {
  }, () => {
  }), late]);
  clearTimeout(timer);
}
function newerWaitsNotice(build, own = ownBuild()) {
  if (compareVersions(build.version, own.version) >= 0) return void 0;
  return `Drillmaster ${own.version} is installed here, and this project is on ${build.version}. Work goes on with ${build.version}. To move the project and its open sessions to ${own.version}, Owner types /drillmaster:upgrade in any session.`;
}

// src/projectServer.ts
var CannotServeProject = class extends Error {
};
var START_POLL_MS = 150;
var START_TIMEOUT_MS = 15e3;
var OWN_SERVER_EXIT_WAIT_MS = 5e3;
var STOP_TIMEOUT_MS = 1e4;
var STOP_REQUEST_MS = 2e3;
var AFTER_EXIT_GRACE_MS = 3e3;
var FIRST_PROJECT_SERVER_VERSION = "0.3.0";
var majorOf = (version) => version.split(".")[0];
var ownBuildServes = (pinnedVersion2) => SEMVER.test(pinnedVersion2) && majorOf(pinnedVersion2) === majorOf(VERSION) && compareVersions(pinnedVersion2, VERSION) <= 0;
function ownCliCommand() {
  const thisModule = fileURLToPath(import.meta.url);
  return path9.join(path9.dirname(thisModule), `cli${path9.extname(thisModule)}`);
}
function cannotServeReason(version) {
  if (!SEMVER.test(version)) return `The pinned Drillmaster version "${version}" is not a version (major.minor.patch).`;
  if (compareVersions(version, FIRST_PROJECT_SERVER_VERSION) < 0) {
    return `Drillmaster ${version} is pinned, but it can't run as the server of one project; ${FIRST_PROJECT_SERVER_VERSION} is the first that can. Move the pin to this plugin's ${VERSION}: node "${ownCliCommand()}" upgrade --project <work folder>.`;
  }
  const standing = pinStanding(version);
  if (standing === "newer") {
    return `This project is pinned to Drillmaster ${version}, newer than this plugin's ${VERSION}: a session on a newer plugin moved it. ${wayForward(version)}`;
  }
  if (standing === "other major") {
    return `This project is pinned to Drillmaster ${version}, another major version than this plugin's ${VERSION}, which can't serve it; ${UPGRADE_SKILL} doesn't move it either. Move it from a terminal: node "${ownCliCommand()}" upgrade --project <work folder>.`;
  }
  return void 0;
}
function serverCommandFor(version, projectKeyOfServer) {
  const reason = cannotServeReason(version);
  if (reason) throw new CannotServeProject(reason);
  return { command: process.execPath, args: [...process.execArgv, ownCliCommand(), "daemon", "--key", projectKeyOfServer] };
}
async function pinnedVersion(key, place, env, { strict = false } = {}) {
  const { writer, projectsRoot } = repositoryOptionsFromEnv(env);
  const pin = await RepositoryPublisher.forProject(projectsRoot, key, place, writer).readPinWithoutLock({ strict });
  if (pin) keepLocalPin(projectsRoot, key, pin);
  return pin ?? VERSION;
}
var isPathLike = (value) => value.startsWith(".") || path9.isAbsolute(value);
var URL_FLAGS = /* @__PURE__ */ new Set(["--import", "--loader", "--experimental-loader"]);
var PATH_FLAGS = /* @__PURE__ */ new Set(["--require", "-r", "--env-file"]);
function nodeArgsFrom(args, from) {
  const asUrl = (value) => isPathLike(value) ? pathToFileURL(path9.resolve(from, value)).href : /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : import.meta.resolve(value);
  const asPath = (flag, value) => flag === "--env-file" || isPathLike(value) ? path9.resolve(from, value) : createRequire(path9.join(from, "noop.js")).resolve(value);
  const resolved = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (!arg.startsWith("-")) return [...resolved, ...args.slice(index)];
    const [flag, inline] = arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, void 0];
    const resolve = URL_FLAGS.has(flag) ? asUrl : PATH_FLAGS.has(flag) ? (value) => asPath(flag, value) : void 0;
    if (!resolve) resolved.push(arg);
    else if (inline !== void 0) resolved.push(`${flag}=${resolve(inline)}`);
    else if (index + 1 < args.length) resolved.push(flag, resolve(args[++index]));
    else resolved.push(arg);
  }
  return resolved;
}
async function findOrStartProjectServer(project, env = process.env, startCommand = serverCommandFor) {
  await upgradeEnded(path9.join(drillmasterHome(env), "projects"), project.key);
  const running = await runningProjectServerOf(project.key, env);
  if (running?.version === VERSION) return running.url;
  const version = await pinnedVersion(project.key, project.place, env);
  const { command, args } = startCommand(version, project.key);
  if (running) await stopProjectServer(project.key, env, running.pid);
  const server = spawn3(command, command === process.execPath ? nodeArgsFrom(args, process.cwd()) : args, {
    cwd: os3.tmpdir(),
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: { ...env, DRILLMASTER_HOME: drillmasterHome(env) }
  });
  let ended;
  server.on("error", (error) => ended = error.message);
  server.on("exit", (code, signal) => ended = `it exited (${signal ?? `code ${code}`})`);
  server.unref();
  const exit = new Promise((resolve) => server.once("exit", () => resolve()));
  const stopOwnServer = async () => {
    const pid = server.pid;
    if (pid === void 0 || server.exitCode !== null || server.signalCode !== null) return;
    try {
      process.kill(pid);
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
    const exited = await Promise.race([exit.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), OWN_SERVER_EXIT_WAIT_MS).unref())]);
    if (exited) await removeOwnFilesOf(projectServerInfoFile(project.key, env), pid, nodeClaimPorts(project.key)).catch(() => {
    });
  };
  let deadline = Date.now() + START_TIMEOUT_MS;
  let endedAt;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, START_POLL_MS));
    const started = await runningProjectServerOf(project.key, env);
    if (started) {
      if (started.pid !== server.pid) await stopOwnServer();
      return started.url;
    }
    if (ended && endedAt === void 0) {
      endedAt = Date.now();
      deadline = Math.min(deadline, endedAt + AFTER_EXIT_GRACE_MS);
    }
  }
  if (ended) throw new CannotServeProject(`Drillmaster ${VERSION} could not start as the server of this project (${[command, ...args].join(" ")}): ${ended}.`);
  await stopOwnServer();
  throw new CannotServeProject(`Drillmaster ${VERSION} did not start as the server of this project within ${START_TIMEOUT_MS / 1e3}s (${[command, ...args].join(" ")}).`);
}
var processRuns = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
async function requestStop(info) {
  let response;
  try {
    response = await fetch(`${info.url}/stop`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: info.stopToken }), signal: AbortSignal.timeout(STOP_REQUEST_MS) });
  } catch {
    return "unreached";
  }
  const text = await response.text().catch(() => "");
  return response.status === 202 ? "taken" : `${response.status} ${text}`.trim();
}
async function stopProjectServer(projectKeyOfServer, env = process.env, onlyPid, { exitWithinMs = STOP_TIMEOUT_MS, waitForSilent = false } = {}) {
  const deadline = Date.now() + exitWithinMs;
  const info = await readProjectServerInfo(projectKeyOfServer, env);
  if (!info || onlyPid !== void 0 && info.pid !== onlyPid) return { stopped: false, exited: true };
  const answersNow = async () => (await runningProjectServerOf(projectKeyOfServer, env))?.pid === info.pid;
  const answers = await answersNow();
  const token = typeof info.stopToken === "string" ? info.stopToken : void 0;
  const stillStopping = !answers && processRuns(info.pid) && (onlyPid === info.pid || waitForSilent && (process.platform !== "win32" || token !== void 0));
  let unreached = false;
  if (answers && token !== void 0) {
    const answer = await requestStop({ ...info, stopToken: token });
    if (answer !== "taken" && answer !== "unreached") return { stopped: false, exited: false, pid: info.pid, refused: answer };
    unreached = answer === "unreached";
  } else if (answers) {
    try {
      process.kill(info.pid);
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  }
  const stopped = answers || stillStopping;
  while (stopped && Date.now() < deadline && processRuns(info.pid)) {
    await new Promise((resolve) => setTimeout(resolve, START_POLL_MS));
    if (unreached && token !== void 0 && await answersNow()) unreached = await requestStop({ ...info, stopToken: token }) !== "taken";
  }
  const exited = !processRuns(info.pid);
  if (exited) await removeInfoFileOf(projectServerInfoFile(projectKeyOfServer, env), info.pid, nodeClaimPorts(projectKeyOfServer), process.pid);
  return { stopped, exited, pid: info.pid };
}
async function upgradeProject(projectDir, env = process.env, { exitWithinMs = UPGRADE_WAIT_MS } = {}) {
  const project = projectToServe(projectDir);
  if (!project) throw new CannotServeProject(`${projectDir} is not a Drillmaster project: it has no .drillmaster file.`);
  const { writer, projectsRoot } = repositoryOptionsFromEnv(env);
  const publisher = RepositoryPublisher.forProject(projectsRoot, project.key, project.place, writer);
  const checkedPin = () => publisher.checkPin(VERSION).catch((error) => {
    if (error instanceof RepositoryConflict) throw new CannotServeProject(`${error.message} This plugin is ${VERSION}: update it as the Drillmaster README says ("Upgrading").`);
    throw new CannotServeProject(`${messageOf(error)} Nothing moved.`);
  });
  let from = await checkedPin();
  await checkLogReads(publisher);
  const { unmark, waited } = await markWhenFree(projectsRoot, project.key).catch((error) => {
    throw new CannotServeProject(`${messageOf(error)} Nothing moved.`);
  });
  try {
    if (waited || from !== VERSION && localPin(projectsRoot, project.key) !== from) {
      const before = from;
      from = await checkedPin();
      if (from === VERSION) {
        keepLocalPin(projectsRoot, project.key, VERSION);
        return { project, from: before ?? null, version: VERSION, stopped: false };
      }
    }
    const stopped = await stopEveryServer(project.key, env, exitWithinMs);
    await publisher.pushPin(VERSION);
    keepLocalPin(projectsRoot, project.key, VERSION);
    return { project, from: from ?? null, version: VERSION, stopped };
  } finally {
    unmark();
  }
}
var messageOf = (error) => error instanceof Error ? error.message : String(error);
async function checkLogReads(publisher) {
  const unreadable = await publisher.localEvents().then(
    ({ ownWaitingFor }) => ownWaitingFor.length ? `this machine's own events there name ${ownWaitingFor.join(", ")}, which main doesn't have` : void 0,
    messageOf
  );
  if (unreadable) throw new CannotServeProject(`Drillmaster ${VERSION} can't read this project's clone of its Drillmaster repository: ${unreadable}. Nothing moved.`);
}
async function stopEveryServer(key, env, exitWithinMs) {
  const deadline = Date.now() + exitWithinMs;
  const infoFile = projectServerInfoFile(key, env);
  let any = false;
  for (; ; ) {
    const { stopped, exited, pid, refused } = await stopProjectServer(key, env, void 0, { exitWithinMs: Math.max(0, deadline - Date.now()), waitForSilent: true });
    if (refused !== void 0) throw new CannotServeProject(`The project's server (pid ${pid}, named in ${infoFile}) refused to stop: ${refused}. Nothing moved.`);
    any ||= stopped;
    const now = await readProjectServerInfo(key, env);
    const another = now && now.pid !== pid && processRuns(now.pid);
    if (!another && (exited || !stopped)) return any;
    if (Date.now() >= deadline) {
      const running = another ? now.pid : pid;
      throw new CannotServeProject(
        `The project's server (pid ${running}, named in ${infoFile}) has not exited; it may still be finishing its work (a gate review, a publish, or measures being judged). Nothing moved. Upgrade again in a few minutes. If pid ${running} is not a Drillmaster server (one that crashed leaves its daemon.json, and another program may get its pid), remove that daemon.json first.`
      );
    }
  }
}

export {
  MAX_ARTIFACT_BYTES,
  ACCEPTED_ARTIFACTS,
  InvalidArtifact,
  readArtifactFromWorkFolder,
  isArtifactName,
  gitBlobId,
  eventFolder,
  isPublishMoment,
  CONVERSIONS,
  isWorkflowEvent,
  LogConverter,
  RepositoryConflict,
  PinnedToAnotherVersion,
  RepositoryPublisher,
  ReviewerFailure,
  UnavailableReviewer,
  claudeProgram,
  repositoryOptionsFromEnv,
  measureToolCharactersFromEnv,
  portsFromEnv,
  claimInfoFile,
  removeInfoFileOf,
  watchClaim,
  nodeClaimPorts,
  nodeWatchPorts,
  projectsRootOf,
  buildForSession,
  newerWaitsNotice,
  CannotServeProject,
  FIRST_PROJECT_SERVER_VERSION,
  ownBuildServes,
  ownCliCommand,
  cannotServeReason,
  serverCommandFor,
  pinnedVersion,
  nodeArgsFrom,
  findOrStartProjectServer,
  stopProjectServer,
  upgradeProject
};
